import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { after, describe, it } from "node:test";
import { compilePluginTestModules } from "./helpers/compile-modules.mjs";

const compiled = compilePluginTestModules();
const tempDirs = [];
after(() => {
  for (const d of tempDirs) {
    rmSync(d, { recursive: true, force: true });
  }
  compiled.cleanup();
});

const hostIdMod = await compiled.importModule("server/host-identity.ts");
const contractsMod = await compiled.importModule("shared/contracts.ts");
const handoffPromptMod = await compiled.importModule("shared/handoff-prompt.ts");
const guardMod = await compiled.importModule("server/context-guard.ts");
const orchMod = await compiled.importModule("server/handoff-orchestrator.ts");
const handlersMod = await compiled.importModule("server/handlers.ts");
const webMod = await compiled.importModule("server/web-console.ts");
const authMod = await compiled.importModule("server/web-auth.ts");
const storageMod = await compiled.importModule("server/storage/index.ts");

function makeSettings(overrides = {}) {
  return {
    ...handlersMod.makeDefaultSettings(),
    storageMode: "local",
    webConsoleEnabled: true,
    webConsoleBindPrivateNet: false,
    handoffArchiveSourceDefault: false,
    locale: "en",
    ...overrides,
  };
}

function makeAgentSnapshot(overrides = {}) {
  return {
    id: "ag-src-1",
    title: "Orbit Compatibility Task",
    provider: "codex",
    model: "gpt-5.2",
    cwd: "/tmp/demo-project",
    workspaceId: "ws-demo",
    status: "idle",
    background: false,
    parentAgentId: null,
    pendingPermissions: [],
    metadata: {},
    lastUsage: {
      inputTokens: 12000,
      cachedInputTokens: 8000,
      outputTokens: 1500,
      contextWindowUsedTokens: 120000,
      contextWindowMaxTokens: 200000,
    },
    ...overrides,
  };
}

function makeMockPaseo(options = {}) {
  let snapshot = options.snapshot ?? makeAgentSnapshot();
  const appended = [];
  const createdAgents = [];
  let seq = 0;

  const makeHandle = (id, getSnap) => ({
    id,
    current: () => getSnap(),
    refresh: async () => ({ agent: getSnap() }),
    setMetadata: async (patch) => {
      const cur = getSnap();
      if (cur) cur.metadata = { ...(cur.metadata ?? {}), ...patch };
    },
    archive: async () => {
      const cur = getSnap();
      if (cur) cur.status = "archived";
    },
    send: async () => {},
    timeline: {
      refetch: async () => ({
        entries: [
          { item: { type: "user_message", text: "Add Orbit Android compatibility cleanly." } },
          { item: { type: "assistant_message", text: "Initial review completed." } },
        ],
        hasOlder: false,
      }),
      append: async (entry) => {
        appended.push({ agentId: id, entry });
      },
    },
  });

  const api = {
    hosts: {
      list: async () => {
        if (options.hostsError) throw options.hostsError;
        return {
          self: { serverId: options.serverId ?? "srv_test_host_01", label: "Test Host" },
          hosts: [],
        };
      },
    },
    providers: { snapshot: async () => ({ entries: [] }) },
    workspaces: {
      ref: () => ({
        agents: {
          create: (createOpts) => api.agents.create(createOpts),
        },
      }),
    },
    agents: {
      list: async () => ({
        requestId: "req-1",
        entries: [{ agent: snapshot }, ...createdAgents.map((a) => ({ agent: a }))],
        pageInfo: { hasNextPage: false, endCursor: null },
      }),
      ref: (agentId) => {
        const target =
          agentId === snapshot.id
            ? () => snapshot
            : () => createdAgents.find((a) => a.id === agentId) ?? null;
        return makeHandle(agentId, target);
      },
      create: async (createOpts) => {
        seq += 1;
        const newId = `ag-new-${seq}`;
        const created = makeAgentSnapshot({
          id: newId,
          title: createOpts.title || `Relay ${seq}`,
          provider: createOpts.config?.provider || snapshot.provider,
          cwd: createOpts.cwd || snapshot.cwd,
          metadata: createOpts.metadata ?? {},
          lastUsage: {
            inputTokens: 100,
            cachedInputTokens: 0,
            outputTokens: 100,
            contextWindowUsedTokens: 1000,
            contextWindowMaxTokens: 200000,
          },
        });
        createdAgents.push(created);
        return makeHandle(newId, () => created);
      },
    },
  };

  return {
    api,
    appended,
    createdAgents,
    setSnapshot(next) {
      snapshot = next;
    },
    getSnapshot() {
      return snapshot;
    },
  };
}

async function invokeSyntheticRequest(
  consoleSrv,
  { method, url, headers = {}, body = "", remoteAddress, localAddress },
) {
  const bodyBuf = body ? Buffer.from(body, "utf8") : Buffer.alloc(0);
  const req = Readable.from(bodyBuf.length > 0 ? [bodyBuf] : []);
  req.method = method;
  req.url = url;
  req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  req.socket = { remoteAddress, localAddress };

  const chunks = [];
  let statusCode = 200;
  const resHeaders = {};
  const res = {
    writeHead(code, hdrs = {}) {
      statusCode = code;
      for (const [k, v] of Object.entries(hdrs)) {
        resHeaders[k.toLowerCase()] = v;
      }
      return res;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
    },
  };
  await consoleSrv.handleRequest(req, res);
  const rawBody = Buffer.concat(chunks).toString("utf8");
  let json = null;
  try {
    json = rawBody ? JSON.parse(rawBody) : null;
  } catch {
    json = null;
  }
  return { statusCode, headers: resHeaders, rawBody, json };
}

const METHOD_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const SENSITIVE_KEY_RE = /token|secret|password|apikey|cookie|credential/i;

function assertValidCardActions(actions, expectedLength) {
  assert.ok(Array.isArray(actions), "actions must be an array");
  assert.equal(actions.length, expectedLength);
  assert.ok(actions.length <= 3, "Orbit renders at most 3 actions per card");
  for (const act of actions) {
    assert.ok(typeof act.label === "string" && act.label.length >= 1 && act.label.length <= 32);
    if (act.type === "rpc") {
      assert.match(act.method, METHOD_RE);
      assert.ok(typeof act.confirmMessage === "string" && act.confirmMessage.trim().length > 0);
      if (act.params) {
        for (const key of Object.keys(act.params)) {
          assert.equal(SENSITIVE_KEY_RE.test(key), false, `Sensitive param key detected: ${key}`);
        }
      }
    } else if (act.type === "link") {
      assert.ok(typeof act.url === "string" && act.url.length > 0);
      assert.ok(
        act.url.startsWith("http://") ||
          act.url.startsWith("https://") ||
          hostIdMod.isValidPaseoAgentDeepLink(act.url),
        `Invalid link button URL: ${act.url}`,
      );
    } else {
      assert.fail(`Unexpected action type: ${act.type}`);
    }
  }
}

describe("Orbit Android compatibility, card polish & authenticated guard APIs", () => {
  it("resolveHostServerId prefers SDK, falls back to server-id file, and returns null when absent", async () => {
    hostIdMod.resetHostServerIdCache();
    const fakeHome = mkdtempSync(join(tmpdir(), "ms-orbit-home-"));
    tempDirs.push(fakeHome);

    const sdkMock = makeMockPaseo({ serverId: "srv_sdk_001" });
    assert.equal(await hostIdMod.resolveHostServerId(sdkMock.api, { homeDir: fakeHome, env: {} }), "srv_sdk_001");

    const sdkMock2 = makeMockPaseo({ serverId: "srv_sdk_002" });
    assert.equal(await hostIdMod.resolveHostServerId(sdkMock2.api, { homeDir: fakeHome, env: {} }), "srv_sdk_001");

    hostIdMod.resetHostServerIdCache();
    const customHome = join(fakeHome, "custom-paseo");
    mkdirSync(customHome, { recursive: true });
    writeFileSync(join(customHome, "server-id"), "srv_file_999\nsecond\n", "utf8");
    const brokenMock = makeMockPaseo({ hostsError: new Error("unsupported") });
    assert.equal(
      await hostIdMod.resolveHostServerId(brokenMock.api, { env: { PASEO_HOME: customHome }, homeDir: fakeHome }),
      "srv_file_999",
    );

    hostIdMod.resetHostServerIdCache();
    const emptyHome = join(fakeHome, "empty-home");
    mkdirSync(emptyHome, { recursive: true });
    assert.equal(
      await hostIdMod.resolveHostServerId(brokenMock.api, { env: {}, homeDir: emptyHome, bypassCache: true }),
      null,
    );
  });

  it("validates strict 3-segment deep links and mobile handoff URLs without tokens", () => {
    const link = hostIdMod.buildAgentDeepLink("srv_abc_123", "ag-456");
    assert.equal(link, "paseo://h/srv_abc_123/agent/ag-456");
    assert.equal(hostIdMod.isValidPaseoAgentDeepLink(link), true);
    assert.equal(hostIdMod.isValidPaseoAgentDeepLink("paseo://h/srv_1/agent/ag_1?tab=1"), false);
    assert.equal(hostIdMod.isValidPaseoAgentDeepLink("paseo://h/srv_1/agent/ag_1#top"), false);
    assert.equal(hostIdMod.isValidPaseoAgentDeepLink("paseo://h/srv_1/agent/ag 1"), false);
    assert.equal(hostIdMod.buildAgentDeepLink("bad/id", "ag-1"), null);

    const url = hostIdMod.buildMobileConsoleHandoffUrl("http://100.64.0.10:6768/#token=secret", "ag-456");
    assert.equal(url, "http://100.64.0.10:6768/?tab=handoff&agentId=ag-456");
    assert.equal(url.includes("secret"), false);
    assert.equal(url.includes("#token"), false);

    // Reject loopback and unspecified hosts unreachable from mobile devices
    for (const host of ["127.0.0.1", "127.0.0.2", "localhost", "::1", "0.0.0.0", "::ffff:127.0.0.1"]) {
      assert.equal(hostIdMod.isLoopbackOrUnspecifiedHost(host), true, `Expected loopback/unspecified: ${host}`);
    }
    assert.equal(hostIdMod.isLoopbackOrUnspecifiedHost("100.64.0.10"), false);
    for (const base of [
      "http://127.0.0.1:6768/",
      "http://127.0.0.2:6768/",
      "http://localhost:6768/",
      "http://[::1]:6768/",
      "http://0.0.0.0:6768/",
      "http://[::ffff:127.0.0.1]:6768/",
    ]) {
      assert.equal(hostIdMod.buildMobileConsoleHandoffUrl(base, "ag-456"), null, `Must reject ${base}`);
    }
  });

  it("keeps timeline kinds, schema backward compatibility, and non-duplicating card titles", () => {
    assert.equal(contractsMod.GUARD_ALERT_TIMELINE_KIND, "guard-alert");
    assert.equal(contractsMod.HANDOFF_TIMELINE_KIND, "memory-studio-handoff");
    assert.equal(handoffPromptMod.formatOutgoingHandoffTitle(2, "Relay #2: Demo", "en"), "Handed off · Relay #2: Demo");
    assert.equal(handoffPromptMod.formatOutgoingHandoffTitle(2, "Plain Task", "en"), "Handed off to Round 2 · Plain Task");
    assert.equal(handoffPromptMod.formatOutgoingHandoffTitle(2, "接力#2：测试", "zh-CN"), "已交接 · 接力#2：测试");
    assert.equal(handoffPromptMod.formatOutgoingHandoffTitle(2, "普通任务", "zh-CN"), "已交接至第 2 轮 · 普通任务");

    const legacy = {
      direction: "outgoing",
      relayRound: 2,
      mode: "fast",
      peerAgentId: "ag-new-1",
      peerTitle: "Relay #2: Demo",
      store: "work",
      slot: "slot:work:demo",
      memoryHash: "abc12345",
      archivePath: null,
      at: new Date().toISOString(),
    };
    assert.equal(contractsMod.HandoffTimelineDataSchema.safeParse(legacy).success, true);
  });

  it("writes Orbit-compatible handoff cards and deduplicated guard-alert cards without duplicate reasons", async () => {
    hostIdMod.resetHostServerIdCache();
    const dataDir = mkdtempSync(join(tmpdir(), "ms-orbit-orch-"));
    tempDirs.push(dataDir);
    const settings = makeSettings({
      locale: "zh-CN",
      handoffGuardEnabled: true,
      guardContextPctThreshold: 45,
      guardCooldownTurns: 5,
      handoffTimelineGuardAlerts: true,
      handoffNotifyOnWarning: true,
      handoffAutoMode: "ask",
    });

    const notifications = [];
    const guard = new guardMod.ContextGuardService({
      dataDir,
      getSettings: async () => settings,
      notifications: { send: async (m) => notifications.push(m) },
      getWebConsoleBaseUrl: () => "http://100.64.0.9:6768/",
    });
    const orch = new orchMod.HandoffOrchestrator({
      dataDir,
      guard,
      getSettings: async () => settings,
      getWebConsoleBaseUrl: () => "http://100.64.0.9:6768/",
    });

    try {
      const mock = makeMockPaseo({
        serverId: "srv_orbit_88",
        snapshot: makeAgentSnapshot({
          id: "ag-g-1",
          lastUsage: {
            inputTokens: 10000,
            cachedInputTokens: 0,
            outputTokens: 500,
            contextWindowUsedTokens: 110000,
            contextWindowMaxTokens: 200000,
          },
        }),
      });

      await guard.onTurnAfter(
        { agent: mock.getSnapshot(), turnId: "t1", outcome: { kind: "completed" } },
        { paseo: mock.api },
        async () => {},
      );
      assert.equal(mock.appended.length, 1);
      assert.equal(mock.appended[0].entry.kind, "guard-alert");
      const alert = mock.appended[0].entry.data;
      assert.equal(contractsMod.GuardAlertTimelineDataSchema.safeParse(alert).success, true);
      assert.equal(alert.severity, "warning");
      assert.equal(alert.summary.includes("触发依据："), false);
      assert.equal(alert.summary.includes("http://"), false);
      assert.equal(alert.summary.includes("?tab=handoff"), false);
      assert.ok(Array.isArray(alert.bullets) && alert.bullets.length > 0);
      assert.match(alert.url, /\?tab=handoff&agentId=ag-g-1/);
      assert.equal(alert.linkLabel, "在手机控制台整理交接 / 暂缓 / 免打扰");
      assert.equal(notifications.length, 1);

      // Verify warning card native RPC actions and 72h expiresAt
      assertValidCardActions(alert.actions, 3);
      assert.deepEqual(
        alert.actions.map((a) => ({ label: a.label, method: a.method, style: a.style })),
        [
          { label: "精炼交接开新窗", method: "handoff.execute", style: "primary" },
          { label: "暂缓", method: "guard.action", style: "secondary" },
          { label: "本会话免打扰", method: "guard.action", style: "secondary" },
        ],
      );
      assert.deepEqual(alert.actions[0].params, { sourceAgentId: "ag-g-1", mode: "refine" });
      assert.deepEqual(alert.actions[1].params, { agentId: "ag-g-1", action: "snooze" });
      assert.deepEqual(alert.actions[2].params, { agentId: "ag-g-1", action: "mute" });
      const warnExpiryDelta = Date.parse(alert.expiresAt) - Date.parse(alert.at);
      assert.ok(Number.isFinite(Date.parse(alert.expiresAt)), "expiresAt must be valid ISO-8601");
      assert.equal(warnExpiryDelta, 72 * 3600_000);

      // Cooldown suppresses duplicate card
      await guard.onTurnAfter(
        { agent: mock.getSnapshot(), turnId: "t2", outcome: { kind: "completed" } },
        { paseo: mock.api },
        async () => {},
      );
      assert.equal(mock.appended.length, 1);

      // Verify all 5 guard.applyAction responses include concise localized message
      for (const act of ["snooze", "mute", "unmute", "cancel_pending", "unlock"]) {
        const actionRes = await guard.applyAction(mock.api, "ag-g-1", act);
        assert.equal(contractsMod.AgentGuardStatusSchema.safeParse(actionRes).success, true);
        assert.ok(
          typeof actionRes.message === "string" &&
            actionRes.message.trim().length > 0 &&
            actionRes.message.length <= 180,
          `guard.action(${act}) must return non-empty message <= 180 chars`,
        );
      }

      // Handoff emits non-duplicating outgoing title, strict 3-segment deep links, P0 link actions & clean summary
      const res = await orch.executeHandoff(mock.api, {
        sourceAgentId: "ag-g-1",
        mode: "fast",
        title: "接力#1：继续改造",
        archiveSource: false,
      });
      assert.equal(res.ok, true);
      assert.equal(hostIdMod.isValidPaseoAgentDeepLink(res.newAgentDeepLink), true);
      assert.equal(res.deepLinkLabel, "打开新对话");
      const outCard = mock.appended.find((x) => x.entry.data.direction === "outgoing")?.entry.data;
      const inCard = mock.appended.find((x) => x.entry.data.direction === "incoming")?.entry.data;
      assert.ok(outCard && inCard);
      assert.equal(contractsMod.HandoffTimelineDataSchema.safeParse(outCard).success, true);
      assert.equal(contractsMod.HandoffTimelineDataSchema.safeParse(inCard).success, true);
      assert.equal(outCard.title, "已交接 · 接力#1：继续改造");
      assert.equal(outCard.deepLink, res.newAgentDeepLink);
      assert.equal(outCard.summary.includes("["), false);
      assert.equal(outCard.summary.includes("http://"), false);
      assert.equal(outCard.summary.includes("paseo://"), false);
      assert.equal(inCard.summary.includes("["), false);
      assert.equal(inCard.summary.includes("http://"), false);
      assert.equal(inCard.summary.includes("paseo://"), false);

      assertValidCardActions(outCard.actions, 2);
      assert.deepEqual(
        outCard.actions.map((a) => ({ label: a.label, style: a.style, type: a.type })),
        [
          { label: "打开新对话", style: "primary", type: "link" },
          { label: "打开记忆控制台", style: "secondary", type: "link" },
        ],
      );
      assert.equal(outCard.actions[0].url, res.newAgentDeepLink);

      assertValidCardActions(inCard.actions, 2);
      assert.deepEqual(
        inCard.actions.map((a) => ({ label: a.label, style: a.style, type: a.type })),
        [
          { label: "回看原对话", style: "primary", type: "link" },
          { label: "打开记忆控制台", style: "secondary", type: "link" },
        ],
      );
      assert.equal(hostIdMod.isValidPaseoAgentDeepLink(inCard.actions[0].url), true);

      // already_handed_off returns strict 3-segment newAgentDeepLink and deepLinkLabel
      const dupRes = await orch.executeHandoff(mock.api, {
        sourceAgentId: "ag-g-1",
        mode: "fast",
        title: "接力#1：继续改造",
        archiveSource: false,
      });
      assert.equal(dupRes.ok, true);
      assert.equal(dupRes.stage, "already_handed_off");
      assert.equal(dupRes.newAgentDeepLink, res.newAgentDeepLink);
      assert.equal(dupRes.deepLinkLabel, "打开新对话");
    } finally {
      guard.dispose();
      storageMod.closeLocalStorageProviders();
    }
  });

  it("emits English critical guard-alert card with 3 prioritized native RPC actions", async () => {
    hostIdMod.resetHostServerIdCache();
    const dataDir = mkdtempSync(join(tmpdir(), "ms-orbit-crit-"));
    tempDirs.push(dataDir);
    const settings = makeSettings({
      locale: "en",
      handoffGuardEnabled: true,
      guardContextPctThreshold: 45,
      guardCriticalPct: 80,
      guardCriticalTiers: [80, 88, 93],
      guardCooldownTurns: 5,
      handoffTimelineGuardAlerts: true,
      handoffAutoMode: "ask",
    });

    const guard = new guardMod.ContextGuardService({
      dataDir,
      getSettings: async () => settings,
      getWebConsoleBaseUrl: () => "http://100.64.0.9:6768/",
    });
    try {
      const mock = makeMockPaseo({
        serverId: "srv_orbit_crit",
        snapshot: makeAgentSnapshot({
          id: "ag-crit-1",
          lastUsage: {
            inputTokens: 10000,
            cachedInputTokens: 0,
            outputTokens: 500,
            contextWindowUsedTokens: 170000,
            contextWindowMaxTokens: 200000,
          },
        }),
      });
      await guard.onTurnAfter(
        { agent: mock.getSnapshot(), turnId: "t1", outcome: { kind: "completed" } },
        { paseo: mock.api },
        async () => {},
      );
      assert.equal(mock.appended.length, 1);
      const alert = mock.appended[0].entry.data;
      assert.equal(contractsMod.GuardAlertTimelineDataSchema.safeParse(alert).success, true);
      assert.equal(alert.level, "critical");
      assert.equal(alert.severity, "error");
      assertValidCardActions(alert.actions, 3);
      assert.deepEqual(
        alert.actions.map((a) => ({ label: a.label, method: a.method, style: a.style })),
        [
          { label: "Fast Handoff (0-Token)", method: "handoff.execute", style: "primary" },
          { label: "Refined Relay", method: "handoff.execute", style: "secondary" },
          { label: "Snooze", method: "guard.action", style: "secondary" },
        ],
      );
      assert.deepEqual(alert.actions[0].params, { sourceAgentId: "ag-crit-1", mode: "fast" });
      assert.deepEqual(alert.actions[1].params, { sourceAgentId: "ag-crit-1", mode: "refine" });
      assert.deepEqual(alert.actions[2].params, { agentId: "ag-crit-1", action: "snooze" });
      const critExpiryDelta = Date.parse(alert.expiresAt) - Date.parse(alert.at);
      assert.equal(critExpiryDelta, 72 * 3600_000);
      assert.equal(alert.url.includes("#token"), false);

      const snoozeRes = await guard.applyAction(mock.api, "ag-crit-1", "snooze");
      assert.match(snoozeRes.message, /snoozed/i);
    } finally {
      guard.dispose();
      storageMod.closeLocalStorageProviders();
    }
  });

  it("omits loopback console URLs from guard-alert and handoff cards when private-net binding is disabled", async () => {
    for (const baseUrl of ["http://127.0.0.1:6768/", null]) {
      hostIdMod.resetHostServerIdCache();
      const dataDir = mkdtempSync(join(tmpdir(), "ms-orbit-loopback-"));
      tempDirs.push(dataDir);
      const settings = makeSettings({
        locale: "en",
        handoffGuardEnabled: true,
        guardContextPctThreshold: 45,
        guardCooldownTurns: 5,
        handoffTimelineGuardAlerts: true,
        handoffAutoMode: "ask",
      });
      const guard = new guardMod.ContextGuardService({
        dataDir,
        getSettings: async () => settings,
        getWebConsoleBaseUrl: () => baseUrl,
      });
      const orch = new orchMod.HandoffOrchestrator({
        dataDir,
        guard,
        getSettings: async () => settings,
        getWebConsoleBaseUrl: () => baseUrl,
      });
      try {
        const mock = makeMockPaseo({
          serverId: "srv_loopback_guard",
          snapshot: makeAgentSnapshot({
            id: "ag-lb-1",
            lastUsage: {
              inputTokens: 10000,
              cachedInputTokens: 0,
              outputTokens: 500,
              contextWindowUsedTokens: 110000,
              contextWindowMaxTokens: 200000,
            },
          }),
        });
        await guard.onTurnAfter(
          { agent: mock.getSnapshot(), turnId: "t1", outcome: { kind: "completed" } },
          { paseo: mock.api },
          async () => {},
        );
        const alert = mock.appended[0]?.entry?.data;
        assert.ok(alert);
        assert.equal(contractsMod.GuardAlertTimelineDataSchema.safeParse(alert).success, true);
        assert.equal(alert.url, null);
        assert.equal(alert.linkLabel, undefined);
        assertValidCardActions(alert.actions, 3);
        assert.ok(Number.isFinite(Date.parse(alert.expiresAt)));

        const res = await orch.executeHandoff(mock.api, {
          sourceAgentId: "ag-lb-1",
          mode: "fast",
          title: "Relay #1: No Loopback Link",
          archiveSource: false,
        });
        assert.equal(res.ok, true);
        const outCard = mock.appended.find((x) => x.entry.data.direction === "outgoing")?.entry.data;
        const inCard = mock.appended.find((x) => x.entry.data.direction === "incoming")?.entry.data;
        assert.ok(outCard && inCard);
        assert.equal(outCard.webUrl, null);
        assert.equal(inCard.webUrl, null);
        assertValidCardActions(outCard.actions, 1);
        assert.equal(outCard.actions[0].type, "link");
        assert.equal(outCard.actions[0].style, "primary");
        assert.equal(hostIdMod.isValidPaseoAgentDeepLink(outCard.actions[0].url), true);
        assertValidCardActions(inCard.actions, 1);
        assert.equal(inCard.actions[0].type, "link");
        assert.equal(inCard.actions[0].style, "primary");
        assert.equal(hostIdMod.isValidPaseoAgentDeepLink(inCard.actions[0].url), true);
      } finally {
        guard.dispose();
        storageMod.closeLocalStorageProviders();
      }
    }
  });

  it("enforces 401 auth on all 5 guard/handoff APIs for non-loopback requests", async () => {
    hostIdMod.resetHostServerIdCache();
    const dataDir = mkdtempSync(join(tmpdir(), "ms-orbit-auth-"));
    tempDirs.push(dataDir);
    const settings = makeSettings({
      webConsolePort: 6768,
      webConsoleBindPrivateNet: true,
    });
    const guard = new guardMod.ContextGuardService({ dataDir, getSettings: async () => settings });
    const orchestrator = new orchMod.HandoffOrchestrator({
      dataDir,
      guard,
      getSettings: async () => settings,
    });
    const mock = makeMockPaseo({ serverId: "srv_sec_01" });
    const tokenRecord = authMod.loadOrCreateWebAccessToken(dataDir);

    const consoleSrv = new webMod.MemoryWebConsoleServer({
      dataDir,
      getSettings: async () => settings,
      guard,
      orchestrator,
      getPaseoApi: () => mock.api,
      networkInterfacesProvider: () => ({
        tailscale0: [
          {
            address: "100.88.0.10",
            netmask: "255.255.255.255",
            family: "IPv4",
            mac: "00:00:00:00:00:00",
            internal: false,
            cidr: "100.88.0.10/32",
          },
        ],
      }),
      listenHost: async (_srv, port) => (port === 0 ? 6768 : port),
    });
    await consoleSrv.applySettings(settings);

    try {
      const endpoints = [
        { method: "GET", url: "/api/guard/agents" },
        { method: "GET", url: "/api/guard/status?agentId=ag-src-1" },
        {
          method: "POST",
          url: "/api/guard/action",
          headers: { "X-Memory-Studio": "1", "Content-Type": "application/json" },
          body: JSON.stringify({ agentId: "ag-src-1", action: "snooze" }),
        },
        { method: "GET", url: "/api/handoff/options?agentId=ag-src-1" },
        {
          method: "POST",
          url: "/api/handoff/execute",
          headers: { "X-Memory-Studio": "1", "Content-Type": "application/json" },
          body: JSON.stringify({
            sourceAgentId: "ag-src-1",
            mode: "fast",
            title: "Relay Test",
            archiveSource: false,
          }),
        },
      ];

      for (const ep of endpoints) {
        const unauth = await invokeSyntheticRequest(consoleSrv, {
          ...ep,
          headers: { host: "100.88.0.10:6768", ...(ep.headers ?? {}) },
          remoteAddress: "100.88.0.20",
          localAddress: "100.88.0.10",
        });
        assert.equal(unauth.statusCode, 401, `${ep.method} ${ep.url} must return 401 without auth`);
      }

      // Authenticate via POST /api/auth/login
      const login = await invokeSyntheticRequest(consoleSrv, {
        method: "POST",
        url: "/api/auth/login",
        headers: {
          host: "100.88.0.10:6768",
          "x-memory-studio": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({ token: tokenRecord.token }),
        remoteAddress: "100.88.0.20",
        localAddress: "100.88.0.10",
      });
      assert.equal(login.statusCode, 200);
      const setCookie = String(login.headers["set-cookie"] ?? "").split(";")[0];
      assert.ok(setCookie.startsWith("ms_session="));

      // Missing CSRF header still returns 403 even when authenticated
      const noCsrf = await invokeSyntheticRequest(consoleSrv, {
        method: "POST",
        url: "/api/guard/action",
        headers: {
          host: "100.88.0.10:6768",
          cookie: setCookie,
          "content-type": "application/json",
        },
        body: JSON.stringify({ agentId: "ag-src-1", action: "snooze" }),
        remoteAddress: "100.88.0.20",
        localAddress: "100.88.0.10",
      });
      assert.equal(noCsrf.statusCode, 403);

      // Authenticated GET /api/guard/agents succeeds
      const agentsOk = await invokeSyntheticRequest(consoleSrv, {
        method: "GET",
        url: "/api/guard/agents",
        headers: { host: "100.88.0.10:6768", cookie: setCookie },
        remoteAddress: "100.88.0.20",
        localAddress: "100.88.0.10",
      });
      assert.equal(agentsOk.statusCode, 200);
      assert.equal(agentsOk.json.serverId, "srv_sec_01");

      // Authenticated POST /api/handoff/execute succeeds with strict deep link
      const execOk = await invokeSyntheticRequest(consoleSrv, {
        method: "POST",
        url: "/api/handoff/execute",
        headers: {
          host: "100.88.0.10:6768",
          cookie: setCookie,
          "x-memory-studio": "1",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sourceAgentId: "ag-src-1",
          mode: "fast",
          startMode: "standby",
          title: "Remote Relay",
          archiveSource: false,
        }),
        remoteAddress: "100.88.0.20",
        localAddress: "100.88.0.10",
      });
      assert.equal(execOk.statusCode, 200);
      assert.equal(execOk.json.ok, true);
      assert.equal(hostIdMod.isValidPaseoAgentDeepLink(execOk.json.newAgentDeepLink), true);
    } finally {
      await consoleSrv.stop();
      guard.dispose();
      storageMod.closeLocalStorageProviders();
    }
  });
});
