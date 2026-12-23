import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const agentToolsMod = await compiled.importModule("server/agent-tools.ts");
const guardMod = await compiled.importModule("server/context-guard.ts");
const handlersMod = await compiled.importModule("server/handlers.ts");
const contractsMod = await compiled.importModule("shared/contracts.ts");
const hostIdMod = await compiled.importModule("server/host-identity.ts");
const storageMod = await compiled.importModule("server/storage/index.ts");
const serverEntryMod = await compiled.importModule("index.server.ts");

const TOOL_NAME_RE = /^[a-z][a-z0-9_]*$/;
const METHOD_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const SENSITIVE_KEY_RE = /token|secret|password|apikey|cookie|credential/i;

function makeSettings(overrides = {}) {
  return {
    ...handlersMod.makeDefaultSettings(),
    storageMode: "local",
    webConsoleEnabled: false,
    webConsoleBindPrivateNet: false,
    agentToolsEnabled: true,
    locale: "en",
    ...overrides,
  };
}

function makeMockPaseo(options = {}) {
  const appended = [];
  let createCalls = 0;
  let archiveCalls = 0;
  const snapshot = options.snapshot ?? {
    id: "ag-tools-1",
    title: "Agent Tools Session",
    provider: "codex",
    model: "gpt-5.2",
    cwd: options.cwd ?? "/tmp/demo-app",
    workspaceId: "ws-demo",
    status: "idle",
    background: false,
    parentAgentId: null,
    pendingPermissions: [],
    metadata: {},
    lastUsage: {
      inputTokens: 4000,
      cachedInputTokens: 0,
      outputTokens: 600,
      contextWindowUsedTokens: options.usedTokens ?? 30000,
      contextWindowMaxTokens: 200000,
    },
  };

  const api = {
    hosts: {
      list: async () => ({
        self: { serverId: options.serverId ?? "srv_tools_01", label: "Test Host" },
        hosts: [],
      }),
    },
    agents: {
      ref: (agentId) => ({
        id: agentId,
        current: () => snapshot,
        refresh: async () => ({ agent: snapshot }),
        setMetadata: async () => {},
        archive: async () => {
          archiveCalls += 1;
        },
        timeline: {
          refetch: async () => ({ entries: [], hasOlder: false }),
          append: async (entry) => {
            appended.push({ agentId, entry });
          },
        },
      }),
      create: async () => {
        createCalls += 1;
        throw new Error("Agent tool must never create agents autonomously");
      },
    },
  };

  return {
    api,
    appended,
    get createCalls() {
      return createCalls;
    },
    get archiveCalls() {
      return archiveCalls;
    },
  };
}

function makeToolContext(paseo, cwd, agentId = "ag-tools-1") {
  return {
    paseo,
    notifications: { send: async () => ({ ok: true }) },
    signal: new AbortController().signal,
    agent: {
      id: agentId,
      workspaceId: "ws-demo",
      parentAgentId: null,
      provider: "codex",
      cwd,
      title: "Agent Tools Session",
      background: false,
      metadata: {},
    },
  };
}

describe("Native Agent Tools (defineAgentTool, v1.2.0)", () => {
  it("validates tool names, gating rules, locked read-only filter, disabledTools, and merge deduplication", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ms-tools-gate-"));
    tempDirs.push(dataDir);
    const guard = new guardMod.ContextGuardService({
      dataDir,
      getSettings: async () => makeSettings(),
    });
    try {
      const factory = ({ includeWriteTools }) =>
        agentToolsMod.createMemoryStudioAgentTools({
          dataDir,
          guard,
          getSettings: async () => makeSettings(),
          includeWriteTools,
        });

      const allTools = factory({ includeWriteTools: true });
      assert.deepEqual(
        allTools.map((t) => t.name),
        agentToolsMod.MEMORY_STUDIO_TOOL_NAMES,
      );
      for (const tool of allTools) {
        assert.match(tool.name, TOOL_NAME_RE);
        assert.ok(tool.name.length <= 64);
      }

      // agentToolsEnabled: false
      assert.equal(
        agentToolsMod.resolveSessionAgentTools({
          settings: { agentToolsEnabled: false },
          capabilities: { tools: true, disabledTools: [] },
          sensitiveBlocked: false,
          locked: false,
          createTools: factory,
        }).length,
        0,
      );

      // capabilities.tools: false
      assert.equal(
        agentToolsMod.resolveSessionAgentTools({
          settings: { agentToolsEnabled: true },
          capabilities: { tools: false, disabledTools: [] },
          sensitiveBlocked: false,
          locked: false,
          createTools: factory,
        }).length,
        0,
      );

      // sensitiveBlocked: true
      assert.equal(
        agentToolsMod.resolveSessionAgentTools({
          settings: { agentToolsEnabled: true },
          capabilities: { tools: true, disabledTools: [] },
          sensitiveBlocked: true,
          locked: false,
          createTools: factory,
        }).length,
        0,
      );

      // locked: true omits memory_studio_store
      const lockedTools = agentToolsMod.resolveSessionAgentTools({
        settings: { agentToolsEnabled: true },
        capabilities: { tools: true, disabledTools: [] },
        sensitiveBlocked: false,
        locked: true,
        createTools: factory,
      });
      assert.deepEqual(
        lockedTools.map((t) => t.name),
        ["memory_studio_search", "memory_studio_context", "memory_studio_guard_status"],
      );

      // disabledTools respected
      const filteredTools = agentToolsMod.resolveSessionAgentTools({
        settings: { agentToolsEnabled: true },
        capabilities: { tools: true, disabledTools: ["memory_studio_store", "memory_studio_search"] },
        sensitiveBlocked: false,
        locked: false,
        createTools: factory,
      });
      assert.deepEqual(
        filteredTools.map((t) => t.name),
        ["memory_studio_context", "memory_studio_guard_status"],
      );

      // mergeAgentTools preserves existing entries and deduplicates by name
      const sentinel = { name: "memory_studio_search", description: "existing", input: null, execute: () => ({}) };
      const merged = agentToolsMod.mergeAgentTools([sentinel], allTools);
      assert.equal(merged.length, allTools.length);
      assert.equal(merged[0], sentinel);
    } finally {
      guard.dispose();
    }
  });

  it("supports local store/search/context end-to-end while blocking secrets and sensitive directories", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ms-tools-io-"));
    tempDirs.push(dataDir);
    const prevDataDir = process.env.PASEO_MEMORY_STUDIO_DATA_DIR;
    process.env.PASEO_MEMORY_STUDIO_DATA_DIR = dataDir;
    const settings = makeSettings({ locale: "en" });
    const guard = new guardMod.ContextGuardService({
      dataDir,
      getSettings: async () => settings,
    });
    const tools = agentToolsMod.createMemoryStudioAgentTools({
      dataDir,
      guard,
      getSettings: async () => settings,
    });
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    const mock = makeMockPaseo();
    const safeCtx = makeToolContext(mock.api, "/tmp/demo-app");
    const sensitiveCtx = makeToolContext(mock.api, "/home/demo/.ssh");

    try {
      // Valid write via memory_studio_store
      const stored = await byName.memory_studio_store.execute(
        {
          content: "Adopt strict typed RPC schemas for mobile cards.",
          kind: "note",
          tags: ["architecture"],
        },
        safeCtx,
      );
      assert.equal(Boolean(stored.isError), false);
      assert.equal(stored.structuredContent?.ok, true);

      // Search returns stored memory
      const searched = await byName.memory_studio_search.execute(
        { query: "mobile cards" },
        safeCtx,
      );
      assert.equal(Boolean(searched.isError), false);
      assert.ok(searched.structuredContent?.total >= 1);
      assert.match(searched.text, /mobile cards/i);

      // Context returns workspace summary
      const ctxRes = await byName.memory_studio_context.execute({ limit: 5 }, safeCtx);
      assert.equal(Boolean(ctxRes.isError), false);
      assert.ok(ctxRes.structuredContent?.counts?.openNotes >= 1);

      // Secret patterns rejected
      const fakeOpenAiKey = "sk-" + "abcdefghijklmnopqrstuvwxyz123456";
      const secretRes = await byName.memory_studio_store.execute(
        { content: `leak test ${fakeOpenAiKey}`, kind: "memory" },
        safeCtx,
      );
      assert.equal(secretRes.isError, true);

      const fakeGhPat = "github_pat_" + "1234567890ABCDEFGHIJKLMNOPQRSTUVWXYZ";
      const patRes = await byName.memory_studio_store.execute(
        { content: `leak test ${fakeGhPat}`, kind: "memory" },
        safeCtx,
      );
      assert.equal(patRes.isError, true);

      // Sensitive workspace blocks search, context, and store
      for (const [name, args] of [
        ["memory_studio_search", { query: "anything" }],
        ["memory_studio_context", {}],
        ["memory_studio_store", { content: "should never write", kind: "memory" }],
      ]) {
        const blocked = await byName[name].execute(args, sensitiveCtx);
        assert.equal(blocked.isError, true, `${name} must block sensitive path`);
        assert.match(blocked.text, /sensitive/i);
      }
    } finally {
      if (prevDataDir === undefined) delete process.env.PASEO_MEMORY_STUDIO_DATA_DIR;
      else process.env.PASEO_MEMORY_STUDIO_DATA_DIR = prevDataDir;
      guard.dispose();
      storageMod.closeLocalStorageProviders();
    }
  });

  it("emits on-demand Orbit cards for ok, muted, and locked sessions without autonomous handoff or archive", async () => {
    hostIdMod.resetHostServerIdCache();
    const dataDir = mkdtempSync(join(tmpdir(), "ms-tools-guard-"));
    tempDirs.push(dataDir);
    const settings = makeSettings({
      locale: "zh-CN",
      handoffGuardEnabled: true,
      guardContextPctThreshold: 45,
      handoffTimelineGuardAlerts: true,
    });
    const guard = new guardMod.ContextGuardService({
      dataDir,
      getSettings: async () => settings,
      getWebConsoleBaseUrl: () => "http://127.0.0.1:6768/",
    });
    const tools = agentToolsMod.createMemoryStudioAgentTools({
      dataDir,
      guard,
      getSettings: async () => settings,
    });
    const guardTool = tools.find((t) => t.name === "memory_studio_guard_status");
    const mock = makeMockPaseo({ serverId: "srv_on_demand_01", usedTokens: 30000 });
    const ctx = makeToolContext(mock.api, "/tmp/demo-app", "ag-tools-1");

    try {
      // Low usage (ok) emits info card with 3 RPC actions, null loopback url, and zero autonomous calls
      const okRes = await guardTool.execute({ emitCard: true, refresh: true }, ctx);
      assert.equal(Boolean(okRes.isError), false);
      assert.equal(okRes.structuredContent?.level, "ok");
      assert.equal(okRes.structuredContent?.cardAppended, true);
      assert.equal(mock.createCalls, 0);
      assert.equal(mock.archiveCalls, 0);
      assert.equal(mock.appended.length, 1);
      const okCard = mock.appended[0].entry.data;
      assert.equal(contractsMod.GuardAlertTimelineDataSchema.safeParse(okCard).success, true);
      assert.equal(okCard.severity, "info");
      assert.equal(okCard.level, "ok");
      assert.equal(okCard.onDemand, true);
      assert.equal(okCard.url, null);
      assert.equal(okCard.actions.length, 3);
      for (const act of okCard.actions) {
        assert.equal(act.type, "rpc");
        assert.match(act.method, METHOD_RE);
        assert.ok(act.label.length >= 1 && act.label.length <= 32);
        for (const k of Object.keys(act.params ?? {})) {
          assert.equal(SENSITIVE_KEY_RE.test(k), false);
        }
      }
      assert.equal(okCard.actions[2].params.action, "snooze");
      assert.equal(Date.parse(okCard.expiresAt) - Date.parse(okCard.at), 72 * 3600_000);

      // emitCard: false skips timeline append
      const quietRes = await guardTool.execute({ emitCard: false, refresh: false }, ctx);
      assert.equal(quietRes.structuredContent?.cardAppended, false);
      assert.equal(mock.appended.length, 1);

      // Muted session switches 3rd button to unmute
      await guard.applyAction(mock.api, "ag-tools-1", "mute");
      await guardTool.execute({ emitCard: true, refresh: false }, ctx);
      assert.equal(mock.appended.length, 2);
      const mutedCard = mock.appended[1].entry.data;
      assert.equal(mutedCard.actions[2].params.action, "unmute");

      // Locked session emits link button to latest deep link + unlock rpc button
      await guard.applyAction(mock.api, "ag-tools-1", "unmute");
      await guard.recordHandedOff({
        sourceAgentId: "ag-tools-1",
        newAgentId: "ag-next-2",
        sourceTitle: "Agent Tools Session",
        link: {
          toAgentId: "ag-next-2",
          toTitle: "接力#1：继续任务",
          relayRound: 1,
          mode: "fast",
          memoryHash: "abcdef12",
          archivePath: null,
          handedOffAt: new Date().toISOString(),
        },
      });
      const lockedRes = await guardTool.execute({ emitCard: true, refresh: false }, ctx);
      assert.equal(lockedRes.structuredContent?.locked, true);
      assert.equal(mock.appended.length, 3);
      const lockedCard = mock.appended[2].entry.data;
      assert.equal(contractsMod.GuardAlertTimelineDataSchema.safeParse(lockedCard).success, true);
      assert.equal(lockedCard.severity, "info");
      assert.equal(lockedCard.actions.length, 2);
      assert.equal(lockedCard.actions[0].type, "link");
      assert.equal(hostIdMod.isValidPaseoAgentDeepLink(lockedCard.actions[0].url), true);
      assert.equal(lockedCard.actions[1].type, "rpc");
      assert.equal(lockedCard.actions[1].method, "guard.action");
      assert.equal(lockedCard.actions[1].params.action, "unlock");
      assert.equal(mock.createCalls, 0);
      assert.equal(mock.archiveCalls, 0);
    } finally {
      guard.dispose();
      storageMod.closeLocalStorageProviders();
    }
  });

  it("wires index.server.ts agent.open.before hook for tool-only sessions, locked sessions, background, and sensitive paths", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ms-tools-hook-"));
    tempDirs.push(dataDir);
    const prevDataDir = process.env.PASEO_MEMORY_STUDIO_DATA_DIR;
    process.env.PASEO_MEMORY_STUDIO_DATA_DIR = dataDir;

    const hooks = new Map();
    const fakeServer = {
      registerSettings: () => ({
        read: async () => ({
          status: "ready",
          values: makeSettings({ webConsoleEnabled: false, injectOnOpen: false }),
        }),
        subscribe: () => () => {},
      }),
      notifications: { send: async () => ({ ok: true }) },
      handle: () => {},
      subscribe: () => {},
      addHook: (name, fn) => {
        hooks.set(name, fn);
        return () => hooks.delete(name);
      },
    };

    const cleanup = serverEntryMod.default(fakeServer);
    const openHook = hooks.get("agent.open.before");
    assert.equal(typeof openHook, "function");
    const mock = makeMockPaseo();
    const baseReq = {
      agentId: "ag-hook-1",
      workspaceId: "ws-demo",
      provider: "codex",
      cwd: "/tmp/demo-app",
      reason: "create",
      purpose: "interactive",
      title: "Hook Test",
      background: false,
      labels: {},
      metadata: {},
      capabilities: {
        tools: true,
        disabledTools: [],
        appendSystemPrompt: false,
        mcpServers: false,
      },
      appendSystemPrompt: [],
      tools: [],
      env: {},
      mcpServers: {},
    };

    try {
      // Attaches all 4 tools even when appendSystemPrompt is false
      const toolOnlyOut = await openHook({ request: baseReq }, { paseo: mock.api, signal: new AbortController().signal });
      assert.ok(toolOnlyOut);
      assert.equal(toolOnlyOut.tools.length, 4);

      // Skips background and history opens
      assert.equal(
        await openHook(
          { request: { ...baseReq, background: true } },
          { paseo: mock.api, signal: new AbortController().signal },
        ),
        undefined,
      );
      assert.equal(
        await openHook(
          { request: { ...baseReq, purpose: "history" } },
          { paseo: mock.api, signal: new AbortController().signal },
        ),
        undefined,
      );

      // Sensitive directory attaches zero tools
      const sensOut = await openHook(
        { request: { ...baseReq, cwd: "/home/demo/.ssh" } },
        { paseo: mock.api, signal: new AbortController().signal },
      );
      assert.equal(sensOut, undefined);

      // Locked session attaches only 3 read-only tools and still appends locked prompt when supported
      const lockedOut = await openHook(
        {
          request: {
            ...baseReq,
            capabilities: { ...baseReq.capabilities, appendSystemPrompt: true },
            metadata: {
              "memoryStudio.handedOff": {
                toAgentId: "ag-next-99",
                toTitle: "Relay #1: Next",
                relayRound: 1,
                handedOffAt: "2026-12-23T00:00:00Z",
              },
            },
          },
        },
        { paseo: mock.api, signal: new AbortController().signal },
      );
      assert.ok(lockedOut);
      assert.deepEqual(
        lockedOut.tools.map((t) => t.name),
        ["memory_studio_search", "memory_studio_context", "memory_studio_guard_status"],
      );
      assert.ok(Array.isArray(lockedOut.appendSystemPrompt) && lockedOut.appendSystemPrompt.length === 1);
    } finally {
      cleanup();
      if (prevDataDir === undefined) delete process.env.PASEO_MEMORY_STUDIO_DATA_DIR;
      else process.env.PASEO_MEMORY_STUDIO_DATA_DIR = prevDataDir;
      storageMod.closeLocalStorageProviders();
    }
  });
});
