import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { compilePluginTestModules, projectRoot } from "./helpers/compile-modules.mjs";

const compiled = compilePluginTestModules();
after(() => {
  compiled.cleanup();
});

const { makeDefaultSettings } = await compiled.importModule("server/handlers.ts");
const { evaluateGuardStatus } = await compiled.importModule("server/context-guard.ts");
const { buildFastSummaryFromTimeline } = await compiled.importModule("server/handoff-orchestrator.ts");
const { formatRelayTitle, stripRelayPrefix } = await compiled.importModule("shared/handoff-prompt.ts");
const {
  clearRegistryLoaderCache,
  deleteProjectRegistryEntry,
  getLiveProjectRegistry,
  resolveLiveWorkspaceScope,
  upsertProjectRegistryEntry,
} = await compiled.importModule("server/registry-loader.ts");
const { readPaseoBotsSnapshot, clearBotsSnapshotCache } = await compiled.importModule("server/bots-bridge.ts");
const { MemoryWebConsoleServer } = await compiled.importModule("server/web-console.ts");
const { closeLocalStorageProviders } = await compiled.importModule("server/storage/index.ts");

describe("Context guard, handoff relay, registry isolation, optional bots, and Web Console", () => {
  it("evaluates context guard thresholds, escalations, and bilingual warnings accurately", () => {
    const baseSettings = makeDefaultSettings();
    const metricsLow = {
      contextPct: 22,
      contextTokens: 44_000,
      cumulativeTokens: 100_000,
      compactionCount: 0,
      turnCount: 6,
      userSeq: 6,
      source: "claude-jsonl",
      updatedAt: new Date().toISOString(),
    };
    const lowStatus = evaluateGuardStatus({
      agentId: "agent-1",
      metrics: metricsLow,
      record: null,
      settings: baseSettings,
    });
    assert.equal(lowStatus.level, "ok");
    assert.equal(lowStatus.shouldPrompt, false);

    const metricsWarn = { ...metricsLow, contextPct: 48, turnCount: 12, userSeq: 12 };
    const warnEn = evaluateGuardStatus({
      agentId: "agent-1",
      metrics: metricsWarn,
      record: null,
      settings: { ...baseSettings, locale: "en" },
    });
    assert.equal(warnEn.level, "warning");
    assert.equal(warnEn.shouldPrompt, true);
    assert.match(warnEn.reasons[0], /48\.0%/);

    const metricsCrit = { ...metricsLow, contextPct: 83, turnCount: 30, userSeq: 30 };
    const critZh = evaluateGuardStatus({
      agentId: "agent-1",
      metrics: metricsCrit,
      record: null,
      settings: { ...baseSettings, locale: "zh-CN" },
    });
    assert.equal(critZh.level, "critical");
    assert.equal(critZh.shouldPrompt, true);
    assert.match(critZh.reasons[0], /83\.0%/);
  });

  it("formats relay titles across rounds and builds secret-redacted fast handoff summaries", () => {
    assert.equal(stripRelayPrefix("Relay #2: Relay #1: API Refactor", "en"), "API Refactor");
    assert.equal(formatRelayTitle("Relay #1: API Refactor", 2, "en"), "Relay #2: API Refactor");
    assert.equal(formatRelayTitle("接力#1：接口重构", 3, "zh-CN"), "接力#3：接口重构");

    const fastSummary = buildFastSummaryFromTimeline({
      sourceTitle: "Relay #1: Store setup",
      cwd: "/workspace/sample-app",
      locale: "en",
      entries: [
        {
          item: {
            type: "user_message",
            text: "Implement SQLite storage and test sk-supersecretvalue1234567890abcd safety",
          },
        },
        {
          item: {
            type: "assistant_message",
            text: "Added LocalMemoryStorageProvider with atomic JSON fallback.",
          },
        },
        {
          item: {
            type: "todo",
            items: [
              { text: "Write SQLite CRUD", completed: true },
              { text: "Run full privacy audit", completed: false },
            ],
          },
        },
      ],
    });
    assert.ok(!fastSummary.includes("sk-supersecretvalue1234567890abcd"));
    assert.match(fastSummary, /\[REDACTED/);
    assert.match(fastSummary, /Run full privacy audit/);
  });

  it("manages project registry CRUD, trips sensitive path breaker, and keeps Bots disabled unless opted-in", () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "memory-studio-reg-"));
    try {
      clearRegistryLoaderCache();
      clearBotsSnapshotCache();
      const regPath = join(tmpDir, "projects.json");
      const botsPath = join(tmpDir, "bots.json");

      // Sensitive directory trips breaker cleanly
      const blockedSsh = resolveLiveWorkspaceScope("/home/demo/.ssh/keys", { filePath: regPath });
      assert.equal(blockedSsh.scope.sensitiveBlocked, true);

      // Register custom workspace project
      const { entry } = upsertProjectRegistryEntry(
        {
          label: "Demo API",
          store: "work",
          pathPatterns: ["/workspace/demo-api"],
        },
        { filePath: regPath },
      );
      assert.equal(entry.projectSlug, "demo-api");
      assert.equal(getLiveProjectRegistry({ filePath: regPath }).registry.projects.length, 1);

      const resolved = resolveLiveWorkspaceScope("/workspace/demo-api/src", { filePath: regPath });
      assert.equal(resolved.scope.sensitiveBlocked, false);
      assert.equal(resolved.scope.projectSlug, "demo-api");
      assert.equal(resolved.scope.store, "work");

      const del = deleteProjectRegistryEntry("demo-api", { filePath: regPath });
      assert.equal(del.removed, true);
      assert.equal(getLiveProjectRegistry({ filePath: regPath }).registry.projects.length, 0);

      // Bots fixture containing nested credential-like 'apps' payload
      writeFileSync(
        botsPath,
        JSON.stringify({
          values: {
            bots: [
              {
                id: "bot-eng",
                name: "Engineer",
                title: "Code Helper",
                provider: "claude",
                apps: { slack: { botToken: "xoxb-secret-should-strip" } },
              },
            ],
          },
        }),
        "utf8",
      );

      const disabledSnap = readPaseoBotsSnapshot({ enabled: false, customPath: botsPath });
      assert.equal(disabledSnap.enabled, false);
      assert.equal(disabledSnap.bots.length, 0);

      const enabledSnap = readPaseoBotsSnapshot({ enabled: true, customPath: botsPath });
      assert.equal(enabledSnap.enabled, true);
      assert.equal(enabledSnap.bots.length, 1);
      const serialized = JSON.stringify(enabledSnap);
      assert.ok(!serialized.includes("xoxb-secret"));
      assert.ok(!serialized.includes("apps"));
    } finally {
      clearRegistryLoaderCache();
      clearBotsSnapshotCache();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("serves bundled Web Console assets securely and exercises all HTTP API workflows", async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), "memory-studio-web-"));
    const dataDir = join(tmpDir, "data");
    mkdirSync(dataDir, { recursive: true });
    const regPath = join(dataDir, "projects.json");
    const botsPath = join(dataDir, "bots.json");
    const draftsPath = join(dataDir, "triage-drafts.json");
    const auditPath = join(dataDir, "audit.jsonl");

    const baseSettings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      webConsoleEnabled: true,
      webConsolePort: 0,
      webConsoleBindPrivateNet: false,
      enableBotsIntegration: false,
      locale: "en",
    };

    const webServer = new MemoryWebConsoleServer({
      getSettings: async () => baseSettings,
      webDistDir: join(projectRoot, "server", "web-dist"),
      botsConfigPath: botsPath,
      draftsFilePath: draftsPath,
      dataDir,
      registryPath: regPath,
      auditFilePath: auditPath,
    });

    try {
      const info = await webServer.applySettings(baseSettings);
      assert.equal(info.running, true);
      assert.ok(info.localUrl && info.localUrl.startsWith("http://127.0.0.1:"));
      assert.equal(info.privateNetUrl, null);
      assert.deepEqual(info.bindAddresses, ["127.0.0.1"]);

      const baseUrl = info.localUrl.replace(/\/$/, "");

      // Static HTML + bundled asset + traversal block
      const indexRes = await fetch(`${baseUrl}/`);
      assert.equal(indexRes.status, 200);
      const html = await indexRes.text();
      assert.match(html, /Memory Studio/);

      const assetMatch = /\/assets\/[a-zA-Z0-9_.-]+\.(?:js|css)/.exec(html);
      assert.ok(assetMatch, "built index.html should reference at least one local /assets/* bundle");
      const assetRes = await fetch(`${baseUrl}${assetMatch[0]}`);
      assert.equal(assetRes.status, 200);

      const travStatus = await new Promise((resolveStatus, rejectStatus) => {
        const port = new URL(baseUrl).port;
        const req = http.get(
          { hostname: "127.0.0.1", port, path: "/assets/%2e%2e/package.json" },
          (res) => {
            res.resume();
            resolveStatus(res.statusCode);
          },
        );
        req.on("error", rejectStatus);
      });
      assert.equal(travStatus, 403);

      // Mutating request without CSRF header rejected
      const csrfFail = await fetch(`${baseUrl}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: "Blocked" }),
      });
      assert.equal(csrfFail.status, 403);

      // API status, projects CRUD, resolve-cwd
      const statusData = await (await fetch(`${baseUrl}/api/status`)).json();
      assert.equal(statusData.health.ok, true);
      assert.equal(statusData.health.storageMode, "local");
      assert.equal(statusData.botsEnabled, false);

      const createProj = await fetch(`${baseUrl}/api/projects`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Memory-Studio": "1" },
        body: JSON.stringify({
          label: "Sample Workspace",
          store: "work",
          pathPatterns: ["/workspace/sample"],
        }),
      });
      assert.equal(createProj.status, 200);
      const projList = await (await fetch(`${baseUrl}/api/projects`)).json();
      assert.equal(projList.projects.length, 1);

      const resolveSensitive = await (
        await fetch(`${baseUrl}/api/resolve-cwd`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Memory-Studio": "1" },
          body: JSON.stringify({ cwd: "/home/dev/.ssh/id_ed25519" }),
        })
      ).json();
      assert.equal(resolveSensitive.scope.sensitiveBlocked, true);

      // Analyze thought + Bots disabled dispatch fallback
      const analyzed = await (
        await fetch(`${baseUrl}/api/analyze-thought`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Memory-Studio": "1" },
          body: JSON.stringify({
            text: "Remember to add unit tests for Sample Workspace",
            locale: "en",
          }),
        })
      ).json();
      assert.equal(analyzed.analysis.store, "work");

      const botsJson = await (await fetch(`${baseUrl}/api/bots`)).json();
      assert.equal(botsJson.enabled, false);
      assert.equal(botsJson.bots.length, 0);

      const directBlocked = await fetch(`${baseUrl}/api/bots/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Memory-Studio": "1" },
        body: JSON.stringify({ text: "Stage me instead", mode: "direct" }),
      });
      assert.equal(directBlocked.status, 403);
      const directErr = await directBlocked.json();
      assert.equal(directErr.canStageDraft, true);

      const draftOk = await fetch(`${baseUrl}/api/bots/dispatch`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Memory-Studio": "1" },
        body: JSON.stringify({ text: "Stage me safely", mode: "draft" }),
      });
      assert.equal(draftOk.status, 200);

      // Store memory + glossary + ask-guide + insights + candidates + archive + audit
      const storedMem = await (
        await fetch(`${baseUrl}/api/memories`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Memory-Studio": "1" },
          body: JSON.stringify({
            content: "Temporary exploration note ready for archival",
            store: "default",
            kind: "memory",
          }),
        })
      ).json();
      assert.equal(storedMem.ok, true);
      assert.ok(storedMem.contentHash);

      const glossaryEn = await (await fetch(`${baseUrl}/api/glossary?lang=en`)).json();
      assert.ok(glossaryEn.topics.length >= 5);
      const glossaryZh = await (await fetch(`${baseUrl}/api/glossary?lang=zh-CN`)).json();
      assert.ok(glossaryZh.topics.length >= 5);

      const guideAns = await (
        await fetch(`${baseUrl}/api/ask-guide`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Memory-Studio": "1" },
          body: JSON.stringify({ question: "How does secret fuse work?", locale: "en" }),
        })
      ).json();
      assert.ok(guideAns.answer.length > 10);

      const insights = await (await fetch(`${baseUrl}/api/insights?refresh=1&lang=en`)).json();
      assert.equal(insights.stats.totalMemories, 1);

      const candidates = await (
        await fetch(`${baseUrl}/api/candidates?store=default&minAgeDays=0`)
      ).json();
      assert.equal(candidates.total, 1);

      const archiveRes = await fetch(`${baseUrl}/api/memories/${storedMem.contentHash}/archive`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Memory-Studio": "1" },
        body: JSON.stringify({ store: "default", confirm: true }),
      });
      assert.equal(archiveRes.status, 200);

      const auditData = await (await fetch(`${baseUrl}/api/audit`)).json();
      assert.ok(auditData.events.length >= 2);
      assert.equal(existsSync(join(dataDir, "audit.jsonl")), true);
    } finally {
      await webServer.stop();
      closeLocalStorageProviders();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
