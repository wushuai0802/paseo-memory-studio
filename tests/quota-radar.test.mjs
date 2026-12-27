import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, describe, it } from "node:test";
import { compilePluginTestModules, projectRoot } from "./helpers/compile-modules.mjs";

const compiled = compilePluginTestModules();
const tempDirs = [];
after(() => {
  closeLocalStorageProviders();
  for (const d of tempDirs) {
    rmSync(d, { recursive: true, force: true });
  }
  compiled.cleanup();
});

const {
  QUOTA_RADAR_SLOT,
  QUOTA_RADAR_TAG,
  composeQuotaRadarContent,
  isQuotaRadarExpired,
  parseIsoTimestampMs,
  parseQuotaRadarEntries,
  parseQuotaRadarExpiresMs,
  pickLatestActiveQuotaRadar,
} = await compiled.importModule("shared/quota-radar.ts");
const { isProtectedMemoryItem } = await compiled.importModule("server/storage/types.ts");
const { closeLocalStorageProviders, resolveStorageProvider } = await compiled.importModule(
  "server/storage/index.ts",
);
const { handleMemoryStore, makeDefaultSettings } = await compiled.importModule("server/handlers.ts");
const { fetchWorkspaceContext, invalidateContextCache } = await compiled.importModule(
  "server/context-builder.ts",
);
const { buildQuotaRadarUsageReport, buildQuotaRadarSnapshot } = await compiled.importModule(
  "server/quota-radar-service.ts",
);
const { MemoryWebConsoleServer } = await compiled.importModule("server/web-console.ts");
const { WebAuthManager } = await compiled.importModule("server/web-auth.ts");
const serverEntryMod = await compiled.importModule("index.server.ts");

function makeTmpDataDir(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  const dataDir = join(dir, "data");
  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}

function makeIface(address) {
  return [
    {
      address,
      netmask: "255.255.255.255",
      family: "IPv4",
      mac: "00:00:00:00:00:00",
      internal: false,
      cidr: `${address}/32`,
    },
  ];
}

async function invokeConsole(server, reqOptions) {
  const method = reqOptions.method ?? "GET";
  const bodyBuf =
    reqOptions.body !== undefined
      ? Buffer.from(
          typeof reqOptions.body === "string" ? reqOptions.body : JSON.stringify(reqOptions.body),
          "utf8",
        )
      : Buffer.alloc(0);

  const req = Readable.from(bodyBuf.length > 0 ? [bodyBuf] : []);
  req.method = method;
  req.url = reqOptions.path;
  req.headers = {
    host: reqOptions.host ?? "100.64.0.10:6768",
    ...(bodyBuf.length > 0 ? { "content-type": "application/json" } : {}),
    ...(reqOptions.headers ?? {}),
  };
  req.socket = {
    remoteAddress: reqOptions.remoteAddress,
    localAddress: reqOptions.localAddress,
  };

  let statusCode = 200;
  let headers = {};
  const chunks = [];
  const res = {
    writeHead(code, hdrs) {
      statusCode = code;
      headers = Object.fromEntries(
        Object.entries(hdrs ?? {}).map(([k, v]) => [k.toLowerCase(), v]),
      );
      return res;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
    },
  };

  await server.handleRequest(req, res);
  const text = Buffer.concat(chunks).toString("utf8");
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { statusCode, headers, text, json };
}

describe("TTL Quota & Reset Radar (v1.3.0)", () => {
  it("parses ISO timestamps strictly, fails closed on invalid dates, and picks the latest active snapshot", () => {
    assert.equal(parseIsoTimestampMs("2026-12-30"), Date.parse("2026-12-30T23:59:59Z"));
    assert.equal(parseIsoTimestampMs("2026-12-30T10:30Z"), Date.parse("2026-12-30T10:30:00Z"));
    assert.equal(parseIsoTimestampMs("2026-12-30T18:30+0800"), Date.parse("2026-12-30T10:30:00Z"));
    assert.equal(parseIsoTimestampMs("2026-02-30"), null);
    assert.equal(parseIsoTimestampMs("2026-13-01T00:00:00Z"), null);
    assert.equal(parseIsoTimestampMs("not-a-date"), null);
    assert.equal(parseIsoTimestampMs("2026-12-30T25:00:00Z"), null);
    assert.equal(parseIsoTimestampMs("2026-12-30T10:00+99:00"), null);

    const nowMs = Date.parse("2026-12-28T12:00:00Z");
    const expiredItem = {
      contentHash: "hash_expired_1",
      content: "[QUOTA RADAR | updated:2026-12-27T01:00:00Z | expires:2026-12-28T11:59:59Z] Codex(official): old window",
      tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
      store: "global",
      memoryType: "note",
      createdAtIso: "2026-12-27T01:00:00Z",
      updatedAtIso: "2026-12-27T01:00:00Z",
    };
    const invalidItem = {
      ...expiredItem,
      contentHash: "hash_invalid_1",
      content: "[QUOTA RADAR | expires:2026-02-31] Codex(official): bad date",
    };
    const olderActive = {
      ...expiredItem,
      contentHash: "hash_active_old",
      content: "[QUOTA RADAR | updated:2026-12-28T08:00:00Z | expires:2026-12-31T23:59:59Z] Codex(unverified): older note",
    };
    const newerActive = {
      ...expiredItem,
      contentHash: "hash_active_new",
      content: "[QUOTA RADAR | updated:2026-12-28T11:00:00Z | expires:2026-12-30T23:59:59Z] Codex(unverified): reset window | Claude(official): 2x bonus",
    };

    assert.equal(parseQuotaRadarExpiresMs(invalidItem.content), null);
    assert.equal(isQuotaRadarExpired(expiredItem, nowMs), true);
    assert.equal(isQuotaRadarExpired(invalidItem, nowMs), true);
    assert.equal(isQuotaRadarExpired(newerActive, nowMs), false);

    const picked = pickLatestActiveQuotaRadar([expiredItem, invalidItem, olderActive, newerActive], nowMs);
    assert.equal(picked.length, 1);
    assert.equal(picked[0].contentHash, "hash_active_new");

    const entriesEn = parseQuotaRadarEntries(newerActive, "en", nowMs);
    assert.equal(entriesEn.length, 2);
    assert.equal(entriesEn[0].providerLabel, "Codex");
    assert.equal(entriesEn[0].confidence, "Unverified");
    assert.equal(entriesEn[0].tone, "warning");
    assert.equal(entriesEn[1].providerLabel, "Claude");
    assert.equal(entriesEn[1].confidence, "Official");
    assert.equal(entriesEn[1].tone, "ok");

    const entriesZh = parseQuotaRadarEntries(newerActive, "zh-CN", nowMs);
    assert.equal(entriesZh[0].confidence, "单源待证");
    assert.equal(entriesZh[1].confidence, "官方确认");
  });

  it("exempts only slot:global:quota-radar (including pending-note) from archive protection", () => {
    const radarNote = {
      contentHash: "r1",
      content: "[QUOTA RADAR | expires:2026-12-30T00:00:00Z] Codex: test",
      tags: ["pending-note", "status:open", QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
      store: "global",
      memoryType: "pending_note",
    };
    assert.equal(isProtectedMemoryItem(radarNote), null);

    const otherSlot = {
      contentHash: "s1",
      content: "Important handoff slot",
      tags: ["slot:global:contract", "decision"],
      store: "global",
      memoryType: "decision",
    };
    assert.notEqual(isProtectedMemoryItem(otherSlot), null);

    const canonical = {
      contentHash: "c1",
      content: "Canonical baseline",
      tags: ["canonical", "service-baseline"],
      store: "global",
      memoryType: "service_baseline",
    };
    assert.notEqual(isProtectedMemoryItem(canonical), null);

    const preference = {
      contentHash: "p1",
      content: "User preference rule",
      tags: ["user-preference"],
      store: "global",
      memoryType: "user_preference",
    };
    assert.notEqual(isProtectedMemoryItem(preference), null);

    const mistake = {
      contentHash: "m1",
      content: "Mistake note",
      tags: ["mistake-note"],
      store: "global",
      memoryType: "mistake",
    };
    assert.notEqual(isProtectedMemoryItem(mistake), null);
  });

  it("auto-routes radar writes to global, supersedes prior snapshots, injects single-line context, and hides after expiry", async () => {
    const dataDir = makeTmpDataDir("ms-radar-e2e-");
    const settings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      webConsoleEnabled: false,
      locale: "en",
    };
    const nowMs = Date.now();
    const futureExp1 = nowMs + 48 * 3_600_000;
    const futureExp2 = nowMs + 72 * 3_600_000;
    const pastExp = nowMs - 3_600_000;

    const firstContent = composeQuotaRadarContent({
      entries: [{ provider: "Codex", confidence: "unverified", summary: "Expected reset soon" }],
      updatedMs: nowMs - 20_000,
      expiresMs: futureExp1,
    });
    const firstRes = await handleMemoryStore(
      {
        content: firstContent,
        store: "default",
        tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT, "pending-note"],
        slot: QUOTA_RADAR_SLOT,
        kind: "memory",
      },
      async () => settings,
      "paseo-plugin",
      { dataDir },
    );
    assert.equal(firstRes.ok, true);
    assert.ok(firstRes.contentHash);

    const secondContent = composeQuotaRadarContent({
      entries: [
        { provider: "Codex", confidence: "official", summary: "Use first before reset" },
        { provider: "Claude", confidence: "official", summary: "2x bonus active" },
      ],
      updatedMs: nowMs,
      expiresMs: futureExp2,
    });
    const secondRes = await handleMemoryStore(
      {
        content: secondContent,
        store: "default",
        tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
        slot: QUOTA_RADAR_SLOT,
        kind: "memory",
      },
      async () => settings,
      "paseo-plugin",
      { dataDir },
    );
    assert.equal(secondRes.ok, true);
    assert.notEqual(secondRes.contentHash, firstRes.contentHash);

    const provider = await resolveStorageProvider(settings, { dataDir });
    const inDefault = await provider.searchByTags({
      tags: [QUOTA_RADAR_TAG],
      matchAll: false,
      store: "default",
      limit: 10,
      timeoutMs: 4000,
    });
    assert.equal(inDefault.length, 0);
    const inGlobal = await provider.searchByTags({
      tags: [QUOTA_RADAR_TAG],
      matchAll: false,
      store: "global",
      limit: 10,
      timeoutMs: 4000,
    });
    assert.equal(inGlobal.length, 1);
    assert.equal(inGlobal[0].contentHash, secondRes.contentHash);
    const snapshotAfterReplace = await buildQuotaRadarSnapshot(provider, {
      locale: "en",
      nowMs,
      usageSourceEnabled: false,
    });
    assert.equal(snapshotAfterReplace.active?.contentHash, secondRes.contentHash);
    assert.equal(snapshotAfterReplace.recentItems.length, 1);

    invalidateContextCache();
    const ctxActive = await fetchWorkspaceContext({
      provider,
      cwd: "/tmp/demo-radar-app",
      maxInjectChars: 1400,
      timeoutMs: 4000,
      limit: 4,
      locale: "en",
    });
    assert.ok(ctxActive.systemPromptBlock.includes("### Quota & Reset Radar"));
    assert.ok(ctxActive.systemPromptBlock.includes("Use first before reset"));
    assert.equal(ctxActive.quotaRadarItems.length, 1);
    assert.equal(ctxActive.quotaRadarItems[0].contentHash, secondRes.contentHash);
    assert.equal(
      ctxActive.openNotes.some((item) => item.contentHash === secondRes.contentHash),
      false,
    );
    assert.equal(
      ctxActive.canonicalItems.some((item) => item.contentHash === secondRes.contentHash),
      false,
    );
    assert.equal(
      ctxActive.preferenceItems.some((item) => item.contentHash === secondRes.contentHash),
      false,
    );
    assert.equal(
      ctxActive.mistakeItems.some((item) => item.contentHash === secondRes.contentHash),
      false,
    );
    assert.equal(
      ctxActive.recentItems.some((item) => item.contentHash === secondRes.contentHash),
      false,
    );
    const radarLines = ctxActive.systemPromptBlock
      .split("\n")
      .filter((line) => line.includes(secondRes.contentHash.slice(0, 8)));
    assert.equal(radarLines.length, 1);

    // Expired radar snapshot disappears from active context injection
    const expiredContent = composeQuotaRadarContent({
      entries: [{ provider: "Codex", confidence: "official", summary: "Already expired note" }],
      updatedMs: nowMs + 5_000,
      expiresMs: pastExp,
    });
    await handleMemoryStore(
      {
        content: expiredContent,
        store: "global",
        tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
        slot: QUOTA_RADAR_SLOT,
        kind: "memory",
      },
      async () => settings,
      "paseo-plugin",
      { dataDir },
    );

    invalidateContextCache();
    const ctxExpired = await fetchWorkspaceContext({
      provider,
      cwd: "/tmp/demo-radar-app",
      maxInjectChars: 1400,
      timeoutMs: 4000,
      limit: 4,
      locale: "en",
    });
    assert.equal(ctxExpired.quotaRadarItems.length, 0);
    assert.equal(ctxExpired.systemPromptBlock.includes("Already expired note"), false);
    assert.equal(ctxExpired.systemPromptBlock.includes("### Quota & Reset Radar"), false);
  });

  it("gates the registered quota-radar usage source behind enableQuotaRadarUsageSource (default off)", async () => {
    const tempPaseoHome = mkdtempSync(join(tmpdir(), "ms-radar-paseo-home-"));
    tempDirs.push(tempPaseoHome);
    const dataDir = join(tempPaseoHome, "plugin-data", "memory-studio");
    mkdirSync(dataDir, { recursive: true });
    const prevPaseoHome = process.env.PASEO_HOME;
    process.env.PASEO_HOME = tempPaseoHome;

    let currentSettings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      webConsoleEnabled: false,
      enableQuotaRadarUsageSource: false,
      locale: "en",
    };

    const usageSources = [];
    const fakeServer = {
      registerSettings: () => ({
        read: async () => ({ status: "ready", values: currentSettings }),
        subscribe: () => () => {},
      }),
      notifications: { send: async () => ({ ok: true }) },
      handle: () => {},
      subscribe: () => {},
      addHook: () => () => {},
      registerUsageSource: (source) => {
        usageSources.push(source);
      },
    };

    const cleanup = serverEntryMod.default(fakeServer);
    try {
      const radarSource = usageSources.find((s) => s.id === "quota-radar");
      assert.ok(radarSource);

      // Default off: discover returns []
      assert.deepEqual(await radarSource.discover({ kind: "global" }), []);
      assert.deepEqual(await radarSource.discover({ kind: "project", cwd: "/tmp/demo" }), []);

      // Opt-in enabled (en & zh-CN)
      currentSettings = { ...currentSettings, enableQuotaRadarUsageSource: true, locale: "en" };
      const itemsEn = await radarSource.discover({ kind: "global" });
      assert.equal(itemsEn.length, 1);
      assert.equal(itemsEn[0].label, "Global TTL Quota & Advisory Radar");

      currentSettings = { ...currentSettings, enableQuotaRadarUsageSource: true, locale: "zh-CN" };
      const itemsZh = await radarSource.discover({ kind: "global" });
      assert.equal(itemsZh.length, 1);
      assert.equal(itemsZh[0].label, "全局 TTL 额度与重置提醒");

      const provider = await resolveStorageProvider(currentSettings, { dataDir });
      const idleEn = await buildQuotaRadarUsageReport(provider, { locale: "en" });
      assert.equal(idleEn.status, "available");
      assert.equal(idleEn.planLabel, "Idle");

      const idleZh = await buildQuotaRadarUsageReport(provider, { locale: "zh-CN" });
      assert.equal(idleZh.status, "available");
      assert.equal(idleZh.planLabel, "常规监测");

      const activeContent = composeQuotaRadarContent({
        entries: [{ provider: "Gemini", confidence: "cross-checked", summary: "Reset rolled out" }],
        expiresMs: Date.now() + 24 * 3_600_000,
      });
      await handleMemoryStore(
        {
          content: activeContent,
          store: "global",
          tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
          slot: QUOTA_RADAR_SLOT,
          kind: "memory",
        },
        async () => currentSettings,
        "paseo-plugin",
        { dataDir },
      );

      const reportZh = await radarSource.fetch();
      assert.equal(reportZh.status, "available");
      assert.equal(reportZh.details.length, 1);
      assert.equal(reportZh.details[0].label, "Gemini");
      assert.match(reportZh.details[0].value, /^\[交叉\]/);
    } finally {
      cleanup();
      if (prevPaseoHome === undefined) {
        delete process.env.PASEO_HOME;
      } else {
        process.env.PASEO_HOME = prevPaseoHome;
      }
    }
  });

  it("enforces non-loopback 401 auth, CSRF 403, TTL validation, replace, clear(expired), and clear(all) on /api/radar*", async () => {
    const dataDir = makeTmpDataDir("ms-radar-web-");
    const settings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      webConsoleEnabled: true,
      webConsolePort: 6768,
      webConsoleBindPrivateNet: true,
      enableQuotaRadarUsageSource: false,
      locale: "en",
    };

    const server = new MemoryWebConsoleServer({
      getSettings: async () => settings,
      webDistDir: join(projectRoot, "server", "web-dist"),
      dataDir,
      registryPath: join(dataDir, "projects.json"),
      auditFilePath: join(dataDir, "audit.jsonl"),
      networkInterfacesProvider: () => ({ tailscale0: makeIface("100.64.0.10") }),
      listenHost: async (_srv, port) => (port === 0 ? 6768 : port),
      authManager: new WebAuthManager(),
    });

    try {
      const info = await server.applySettings(settings);
      assert.equal(info.running, true);
      const token = server.getAccessTokenInfo().token;
      const remoteAddr = { remoteAddress: "100.64.0.20", localAddress: "100.64.0.10" };

      // Unauthenticated non-loopback requests return 401
      for (const reqCase of [
        { method: "GET", path: "/api/radar" },
        { method: "POST", path: "/api/radar", headers: { "x-memory-studio": "1" }, body: { content: "x" } },
        { method: "POST", path: "/api/radar/clear", headers: { "x-memory-studio": "1" }, body: { mode: "all" } },
      ]) {
        const res = await invokeConsole(server, { ...reqCase, ...remoteAddr });
        assert.equal(res.statusCode, 401, `${reqCase.method} ${reqCase.path} must return 401`);
      }

      // Authenticated mutating calls without CSRF header return 403
      const authHeaders = { authorization: `Bearer ${token}` };
      const csrfPost = await invokeConsole(server, {
        method: "POST",
        path: "/api/radar",
        ...remoteAddr,
        headers: authHeaders,
        body: { ttlHours: 24, entries: [{ provider: "Codex", confidence: "official", summary: "test" }] },
      });
      assert.equal(csrfPost.statusCode, 403);

      const csrfClear = await invokeConsole(server, {
        method: "POST",
        path: "/api/radar/clear",
        ...remoteAddr,
        headers: authHeaders,
        body: { mode: "all" },
      });
      assert.equal(csrfClear.statusCode, 403);

      // Past expiresAtIso returns 400
      const mutHeaders = { ...authHeaders, "x-memory-studio": "1" };
      const pastRes = await invokeConsole(server, {
        method: "POST",
        path: "/api/radar",
        ...remoteAddr,
        headers: mutHeaders,
        body: {
          expiresAtIso: new Date(Date.now() - 60_000).toISOString(),
          entries: [{ provider: "Codex", confidence: "official", summary: "Expired test" }],
        },
      });
      assert.equal(pastRes.statusCode, 400);

      // First structured publish
      const pub1 = await invokeConsole(server, {
        method: "POST",
        path: "/api/radar",
        ...remoteAddr,
        headers: mutHeaders,
        body: {
          ttlHours: 24,
          entries: [{ provider: "Codex", confidence: "unverified", summary: "First snapshot" }],
        },
      });
      assert.equal(pub1.statusCode, 200);
      assert.equal(pub1.json.ok, true);
      assert.ok(pub1.json.contentHash);

      // Second publish replaces & auto-archives first snapshot
      const pub2 = await invokeConsole(server, {
        method: "POST",
        path: "/api/radar",
        ...remoteAddr,
        headers: mutHeaders,
        body: {
          ttlHours: 48,
          entries: [{ provider: "Claude", confidence: "official", summary: "2x bonus snapshot" }],
        },
      });
      assert.equal(pub2.statusCode, 200);
      assert.equal(pub2.json.radar.active.contentHash, pub2.json.contentHash);
      assert.equal(pub2.json.radar.recentItems.length, 1);

      // Seed an expired radar entry directly into local storage to verify clear(expired)
      const provider = await resolveStorageProvider(settings, { dataDir });
      await provider.storeMemory({
        content: composeQuotaRadarContent({
          entries: [{ provider: "Gemini", confidence: "advisory", summary: "Expired entry" }],
          updatedMs: Date.now() - 10_000,
          expiresMs: Date.now() - 5_000,
        }),
        store: "global",
        memoryType: "note",
        tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
      });

      const clearExpired = await invokeConsole(server, {
        method: "POST",
        path: "/api/radar/clear",
        ...remoteAddr,
        headers: mutHeaders,
        body: { mode: "expired" },
      });
      assert.equal(clearExpired.statusCode, 200);
      assert.equal(clearExpired.json.archivedCount, 1);
      assert.equal(clearExpired.json.radar.active.contentHash, pub2.json.contentHash);

      const getActive = await invokeConsole(server, {
        method: "GET",
        path: "/api/radar?lang=zh-CN",
        ...remoteAddr,
        headers: authHeaders,
      });
      assert.equal(getActive.statusCode, 200);
      assert.equal(getActive.json.details[0].confidence, "官方确认");

      // Clear all archives active entry
      const clearAll = await invokeConsole(server, {
        method: "POST",
        path: "/api/radar/clear",
        ...remoteAddr,
        headers: mutHeaders,
        body: { mode: "all" },
      });
      assert.equal(clearAll.statusCode, 200);
      assert.equal(clearAll.json.archivedCount, 1);
      assert.equal(clearAll.json.radar.active, null);
    } finally {
      await server.stop();
    }
  });
});
