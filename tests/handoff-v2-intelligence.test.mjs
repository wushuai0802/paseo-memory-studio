import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { compilePluginTestModules, projectRoot } from "./helpers/compile-modules.mjs";

const compiled = compilePluginTestModules();
after(() => {
  compiled.cleanup();
});

const { makeDefaultSettings } = await compiled.importModule("server/handlers.ts");
const { memoryStudioSettingsSchema } = await compiled.importModule("shared/contracts.ts");
const { ContextGuardService, evaluateGuardStatus } = await compiled.importModule("server/context-guard.ts");
const {
  HandoffOrchestrator,
  isModelValidationError,
  readGitWorkspaceSnapshot,
} = await compiled.importModule("server/handoff-orchestrator.ts");
const {
  detectPendingUserDecision,
  evaluateSummaryQuality,
  extractOriginRequest,
  extractPinnedConstraintsFromSummary,
  mergePinnedConstraints,
  normalizeCriticalTiers,
  resolveCrossedCriticalTier,
  truncateSmartMarkdown,
} = await compiled.importModule("shared/handoff-intelligence.ts");
const {
  buildLockedSystemPrompt,
  buildNewAgentBootstrapPrompt,
} = await compiled.importModule("shared/handoff-prompt.ts");
const { closeLocalStorageProviders } = await compiled.importModule("server/storage/index.ts");

function makeFakePaseo(options = {}) {
  const createdCalls = [];
  const archivedIds = [];
  const metadataWrites = [];
  const timelineAppends = [];
  const entries = options.entries ?? [
    { item: { type: "user_message", text: "<USER_REQUEST>Build Handoff v2 cleanly</USER_REQUEST>" } },
    { item: { type: "assistant_message", text: "Completed step 1 cleanly." } },
  ];
  const agentMap = new Map();
  const makeAgentObj = (id, overrides = {}) => ({
    id,
    title: overrides.title ?? "Sample Task",
    cwd: overrides.cwd ?? options.cwd ?? process.cwd(),
    workspaceId: overrides.workspaceId ?? null,
    provider: overrides.provider ?? "claude",
    model: overrides.model ?? "claude-sonnet-4",
    status: overrides.status ?? "idle",
    background: false,
    parentAgentId: null,
    currentModeId: "bypassPermissions",
    effectiveThinkingOptionId: "high",
    thinkingOptionId: "high",
    options: {},
    pendingPermissions: [],
    metadata: overrides.metadata ?? {},
    runtimeInfo: { model: overrides.model ?? "claude-sonnet-4" },
    lastUsage: {
      contextWindowUsedTokens: overrides.contextTokens ?? 160_000,
      contextWindowMaxTokens: overrides.contextWindowMaxTokens ?? 200_000,
      inputTokens: overrides.cumulativeTokens ?? 500_000,
      cachedInputTokens: 0,
      outputTokens: 1000,
    },
    ...(overrides.extra ?? {}),
  });

  const source = makeAgentObj(options.sourceId ?? "agent-src", options.sourceOverrides);
  agentMap.set(source.id, source);

  const makeHandle = (id) => ({
    id,
    current: () => agentMap.get(id) ?? null,
    refresh: async () => ({ agent: agentMap.get(id) ?? null }),
    setMetadata: async (patch) => {
      metadataWrites.push({ id, patch });
      const cur = agentMap.get(id);
      if (cur) cur.metadata = { ...cur.metadata, ...patch };
    },
    archive: async () => {
      archivedIds.push(id);
      const cur = agentMap.get(id);
      if (cur) cur.status = "closed";
    },
    send: async () => {},
    timeline: {
      refetch: async () => ({ entries, hasOlder: false, startCursor: null }),
      append: async (item) => {
        timelineAppends.push({ id, item });
      },
    },
  });

  const createImpl = async (payload) => {
    createdCalls.push(payload);
    if (options.onCreate) {
      const res = await options.onCreate(payload, createdCalls.length);
      if (res?.id) {
        agentMap.set(res.id, makeAgentObj(res.id, { title: payload.title, cwd: source.cwd }));
        return makeHandle(res.id);
      }
    }
    const newId = options.createdAgentId ?? `agent-new-${createdCalls.length}`;
    agentMap.set(newId, makeAgentObj(newId, { title: payload.title, cwd: source.cwd }));
    return makeHandle(newId);
  };

  return {
    createdCalls,
    archivedIds,
    metadataWrites,
    timelineAppends,
    agentMap,
    source,
    paseo: {
      providers: { snapshot: async () => ({ entries: [] }) },
      workspaces: {
        ref: () => ({
          agents: { create: createImpl },
        }),
      },
      agents: {
        ref: (id) => makeHandle(id),
        create: createImpl,
      },
    },
  };
}

describe("Handoff v2 intelligence, escalation, chain anchoring, and safe archiving", () => {
  it("never introduces child_process in handoff modules", () => {
    const childProcImportRe = /(?:from|require\s*\(|import\s*\()\s*["'](?:node:)?child_process["']/i;
    for (const rel of [
      "shared/handoff-intelligence.ts",
      "server/context-guard.ts",
      "server/handoff-orchestrator.ts",
    ]) {
      const src = readFileSync(join(projectRoot, rel), "utf8");
      assert.equal(childProcImportRe.test(src), false, `${rel} must not import child_process`);
    }
  });

  it("detects pending decisions accurately without code/URL/bold-status false positives", () => {
    const zh = detectPendingUserDecision(
      "方案 A：保留兼容。\n方案 B：全面重构（推荐）。\n请确认您倾向哪一种？API 密钥 sk-supersecretvalue1234567890abcd",
    );
    assert.equal(zh.isPendingDecision, true);
    assert.ok(zh.tailOptionsExcerpt);
    assert.equal(zh.tailOptionsExcerpt.includes("sk-supersecretvalue1234567890abcd"), false);
    assert.ok(zh.tailOptionsExcerpt.length <= 800);

    const en = detectPendingUserDecision("Should I proceed with Option 1 or Option 2?");
    assert.equal(en.isPendingDecision, true);

    const falsePosCode = detectPendingUserDecision(
      "Implemented null check cleanly:\n```ts\nconst x = obj?.value ?? fallback;\n```\nSee https://example.com/path?a=1&b=2\n**All tests passed**",
    );
    assert.equal(falsePosCode.isPendingDecision, false);
    assert.equal(falsePosCode.tailOptionsExcerpt, null);

    // Long options excerpt preserves tail and stays bounded at <= 800 chars
    const longReply = `${"Intro line describing completed work.\n".repeat(40)}1. Option Alpha\n2. Option Beta (Recommended)\nPlease confirm which option to run?`;
    const longRes = detectPendingUserDecision(longReply);
    assert.equal(longRes.isPendingDecision, true);
    assert.ok(longRes.tailOptionsExcerpt.length <= 800);
    assert.match(longRes.tailOptionsExcerpt, /Option Beta \(Recommended\)/);
  });

  it("smartly truncates Markdown code fences, extracts origin goals, and deduplicates constraints newest-first", () => {
    const brokenFence = "Intro text\n\n```ts\nconst a = 1;\nconst b = 2;\nconst c = 3;\nconst d = 4;\n```";
    const truncated = truncateSmartMarkdown(brokenFence, 42);
    const fenceCount = (truncated.match(/^```/gm) ?? []).length;
    assert.equal(fenceCount % 2, 0, "smart truncation must close dangling fenced code blocks");

    const origin = extractOriginRequest({
      firstUserText:
        "<USER_REQUEST>\nImplement relay v2 with sk-1234567890abcdefghij1234\n</USER_REQUEST>\n<ADDITIONAL_METADATA>ignored</ADDITIONAL_METADATA>",
    });
    assert.match(origin, /Implement relay v2/);
    assert.equal(origin.includes("ADDITIONAL_METADATA"), false);
    assert.equal(origin.includes("sk-1234567890abcdefghij1234"), false);

    const summary = [
      "## 5. 关键约束与避坑",
      "- 严禁执行 git push。",
      "- **保留兼容**：不要修改 paseo-plugin.json。",
    ].join("\n");
    const extracted = extractPinnedConstraintsFromSummary(summary);
    assert.equal(extracted.length, 2);

    const merged = mergePinnedConstraints(
      ["严禁执行 git push", "Old rule kept"],
      ["严禁执行 git push。", "New top redline!"],
    );
    assert.deepEqual(merged, ["严禁执行 git push。", "New top redline!", "Old rule kept"]);
  });

  it("evaluates summary quality gates and builds standby vs continue prompts with chain tip locking", () => {
    assert.equal(evaluateSummaryQuality("too short").ok, false);
    const templateCopy = [
      "## 1. Goal & Context",
      "- Core objective and current milestone",
      "## 2. Completed Work & Key Files",
      "- Landed changes, exact file paths, and configuration updates",
      "## 3. Verified Results",
      "- Ran checks",
      "## 4. Remaining Work & Blockers",
      "- Finish later",
      "## 5. Constraints & Pitfalls",
      "- Keep safe",
      "## 6. Next Step for New Session",
      "- The exact first concrete step to run upon handoff",
    ].join("\n");
    assert.equal(evaluateSummaryQuality(templateCopy).ok, false);

    const ungrounded = [
      "## 1. Goal & Context",
      "- Finish migrating the background handoff workflow for multi-hop conversations with clean status reporting.",
      "## 2. Completed Work & Key Files",
      "- Updated orchestration logic to pass context across consecutive windows and preserve important decisions.",
      "## 3. Verified Results",
      "- Everything looked fine during manual review and no obvious regressions were seen in basic usage.",
      "## 4. Remaining Work & Blockers",
      "- Still need to double check edge cases before publishing a future update to the repository.",
    ].join("\n");
    const ungroundedRes = evaluateSummaryQuality(ungrounded, { expectConcreteAnchors: true });
    assert.equal(ungroundedRes.hasConcreteAnchors, false);
    assert.equal(ungroundedRes.ok, false);

    const good = `${ungrounded}\n- Updated \`server/handoff-orchestrator.ts\` and ran \`npm test\` (17/17 passed, commit d0672c6).`;
    const goodRes = evaluateSummaryQuality(good, { expectConcreteAnchors: true });
    assert.equal(goodRes.hasConcreteAnchors, true);
    assert.equal(goodRes.ok, true);

    const standbyPrompt = buildNewAgentBootstrapPrompt({
      title: "Relay #2: Task",
      relayRound: 2,
      sourceAgentId: "a1",
      mode: "fast",
      startMode: "standby",
      summaryMarkdown: good,
      originRequest: "Ship v1.1 safely",
      pinnedConstraints: ["Never touch main"],
      tailOptionsExcerpt: "1. Option A\n2. Option B (Recommended)",
      gitBranch: "feat/v1.1-handoff-v2",
      locale: "en",
    });
    assert.match(standbyPrompt, /STANDBY MODE/);
    assert.match(standbyPrompt, /Option B \(Recommended\)/);
    assert.match(standbyPrompt, /feat\/v1\.1-handoff-v2/);

    const continuePrompt = buildNewAgentBootstrapPrompt({
      title: "Relay #2: Task",
      relayRound: 2,
      sourceAgentId: "a1",
      mode: "fast",
      startMode: "continue",
      summaryMarkdown: good,
      tailOptionsExcerpt: "SHOULD NOT APPEAR",
      locale: "en",
    });
    assert.equal(continuePrompt.includes("SHOULD NOT APPEAR"), false);
    assert.match(continuePrompt, /Next Step for New Session/);

    const lockedPrompt = buildLockedSystemPrompt({
      sourceAgentId: "a1",
      toAgentId: "a2",
      toTitle: "Relay #2",
      relayRound: 2,
      handedOffAt: "2026-12-22T00:00:00Z",
      latestTargetAgentId: "a4",
      latestTargetTitle: "Relay #4",
      latestRelayRound: 4,
      locale: "en",
    });
    assert.match(lockedPrompt, /Relay #4/);
    assert.match(lockedPrompt, /a4/);
  });

  it("reads standard .git/HEAD and linked worktree .git pointer without subprocesses", () => {
    const tmp = mkdtempSync(join(tmpdir(), "memory-studio-git-"));
    try {
      const repoDir = join(tmp, "repo");
      mkdirSync(join(repoDir, ".git", "worktrees", "wt-demo"), { recursive: true });
      writeFileSync(join(repoDir, ".git", "HEAD"), "ref: refs/heads/feat/v1.1-handoff-v2\n", "utf8");
      const subDir = join(repoDir, "src", "nested");
      mkdirSync(subDir, { recursive: true });

      const mainSnap = readGitWorkspaceSnapshot(subDir);
      assert.equal(mainSnap.branch, "feat/v1.1-handoff-v2");
      assert.equal(mainSnap.isWorktree, false);

      const wtDir = join(tmp, "wt-demo");
      mkdirSync(wtDir, { recursive: true });
      const wtGitDir = join(repoDir, ".git", "worktrees", "wt-demo");
      writeFileSync(join(wtGitDir, "HEAD"), "ref: refs/heads/codex/wt-branch\n", "utf8");
      writeFileSync(join(wtDir, ".git"), `gitdir: ${wtGitDir}\n`, "utf8");

      const wtSnap = readGitWorkspaceSnapshot(wtDir);
      assert.equal(wtSnap.branch, "codex/wt-branch");
      assert.equal(wtSnap.isWorktree, true);
      assert.equal(wtSnap.worktreePath, wtDir);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles critical tier escalation, multi-hop tip tracking with cycle guard, and auto-relay caps", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "memory-studio-guard-v2-"));
    const notifications = [];
    const settings = {
      ...makeDefaultSettings(),
      guardCriticalPct: 80,
      guardCriticalTiers: [80, 88, 93],
      handoffAutoMode: "auto",
      handoffMaxAutoRelayRounds: 2,
      handoffMinRelayIntervalSteps: 3,
      handoffAutoStandbyOnSoftStop: false,
      handoffNotifyOnCritical: true,
    };

    try {
      const tiers = normalizeCriticalTiers([93, 80, 88, 88, 120], 80);
      assert.deepEqual(tiers, [80, 88, 93]);
      assert.equal(resolveCrossedCriticalTier(79, tiers), null);
      assert.equal(resolveCrossedCriticalTier(81, tiers), 80);
      assert.equal(resolveCrossedCriticalTier(89, tiers), 88);
      assert.equal(resolveCrossedCriticalTier(95, tiers), 93);

      // Snooze at 80% tier wakes up when crossing 88% tier
      const evalSnoozed88 = evaluateGuardStatus({
        agentId: "a1",
        settings,
        metrics: {
          provider: "claude",
          model: null,
          source: "paseo",
          contextTokens: 178_000,
          contextWindowMaxTokens: 200_000,
          contextPct: 89,
          cumulativeTokens: 500_000,
          outputTokens: 1000,
          totalCostUsd: null,
          compactionCount: 0,
          turnCount: 12,
          sampledAt: new Date().toISOString(),
        },
        record: {
          agentId: "a1",
          muted: false,
          snoozedUntilTurn: 20,
          baselineContextPct: 81,
          baselineContextTokens: 162_000,
          baselineCompactions: 0,
          baselineCriticalTier: 80,
          notifiedCritical: true,
          lastNotifiedCriticalTier: 80,
          lastMetrics: null,
          seenCompactionSeqs: [],
          lastUserSeq: 0,
          pendingHandoff: null,
          handedOff: null,
          handoffFrom: null,
          updatedAt: new Date().toISOString(),
        },
      });
      assert.equal(evalSnoozed88.shouldPrompt, true);
      assert.equal(evalSnoozed88.criticalTier, 88);

      const guard = new ContextGuardService({
        dataDir: tmp,
        getSettings: async () => settings,
        notifications: {
          send: async (msg) => {
            notifications.push(msg);
            return { status: "sent" };
          },
        },
      });

      const mkLink = (toId, toTitle, relayRound) => ({
        toAgentId: toId,
        toTitle,
        relayRound,
        mode: "fast",
        memoryHash: null,
        archivePath: null,
        handedOffAt: new Date().toISOString(),
      });

      await guard.recordHandedOff({ sourceAgentId: "A", link: mkLink("B", "R2", 2), newAgentId: "B", sourceTitle: "R1" });
      await guard.recordHandedOff({ sourceAgentId: "B", link: mkLink("C", "R3", 3), newAgentId: "C", sourceTitle: "R2" });
      assert.deepEqual(guard.resolveLatestHandoffTarget("A"), {
        agentId: "C",
        title: "R3",
        relayRound: 3,
      });

      // Cycle A -> B -> C -> A must terminate cleanly without hanging
      await guard.recordHandedOff({ sourceAgentId: "C", link: mkLink("A", "Loop", 4), newAgentId: "A", sourceTitle: "R3" });
      const cycleTip = guard.resolveLatestHandoffTarget("A");
      assert.ok(cycleTip && ["A", "B", "C"].includes(cycleTip.agentId));

      // Tiered notifications: 80% sends notification 1, 88% sends notification 2
      let autoTriggeredCount = 0;
      const fake = makeFakePaseo({
        sourceId: "tier-agent",
        sourceOverrides: { contextTokens: 162_000, contextWindowMaxTokens: 200_000 },
      });
      await guard.onTurnAfter(
        { agent: fake.source, outcome: { kind: "completed" }, turnId: "t1" },
        { paseo: fake.paseo },
        async () => {},
        async () => {
          autoTriggeredCount += 1;
        },
      );
      assert.equal(notifications.length, 1);
      assert.match(notifications[0].title, /80% tier/);
      assert.equal(autoTriggeredCount, 1);

      fake.source.lastUsage.contextWindowUsedTokens = 178_000;
      await guard.onTurnAfter(
        { agent: fake.source, outcome: { kind: "completed" }, turnId: "t2" },
        { paseo: fake.paseo },
        async () => {},
        async () => {
          autoTriggeredCount += 1;
        },
      );
      assert.equal(notifications.length, 2);
      assert.match(notifications[1].title, /88% tier/);

      // Auto-relay cap stops auto-trigger once consecutiveAutoRounds >= 2
      const cappedFake = makeFakePaseo({
        sourceId: "capped-agent",
        sourceOverrides: { contextTokens: 162_000, contextWindowMaxTokens: 200_000 },
      });
      await guard.recordHandedOff({
        sourceAgentId: "prev-agent",
        link: mkLink("capped-agent", "R2", 2),
        newAgentId: "capped-agent",
        sourceTitle: "R1",
        chainAnchor: {
          chainId: "c-cap",
          originRequest: "Long loop",
          pinnedConstraints: [],
          consecutiveAutoRounds: 2,
        },
      });
      let cappedAutoFired = false;
      const seenStatuses = [];
      guard.subscribe("capped-agent", (s) => seenStatuses.push(s));
      await guard.onTurnAfter(
        { agent: cappedFake.source, outcome: { kind: "completed" }, turnId: "t1" },
        { paseo: cappedFake.paseo },
        async () => {},
        async () => {
          cappedAutoFired = true;
        },
      );
      // Below minRelayIntervalSteps=3 -> skipped first
      assert.equal(cappedAutoFired, false);
      // Advance past minRelayIntervalSteps
      const rec = guard.getRecord("capped-agent");
      rec.lastMetrics.turnCount = 5;
      await guard.onTurnAfter(
        { agent: cappedFake.source, outcome: { kind: "completed" }, turnId: "t2" },
        { paseo: cappedFake.paseo },
        async () => {},
        async () => {
          cappedAutoFired = true;
        },
      );
      assert.equal(cappedAutoFired, false);
      assert.ok(seenStatuses.some((s) => s.reasons.some((r) => /cap reached/i.test(r))));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles model validation fallback, self-link prevention, soft-stop standby skip, and deferred archive", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "memory-studio-orch-v2-"));
    const settings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      handoffAutoMode: "auto",
      handoffAutoStandbyOnSoftStop: false,
      handoffArchiveSourceDefault: true,
    };

    try {
      assert.equal(isModelValidationError(new Error("HTTP 404: model retired-model not found")), true);
      assert.equal(isModelValidationError(new Error("Network timeout")), false);

      // 1. Model fallback + deferred archive while source is running
      const guard = new ContextGuardService({ dataDir: tmp, getSettings: async () => settings });
      const orchestrator = new HandoffOrchestrator({
        dataDir: tmp,
        guard,
        getSettings: async () => settings,
      });

      const fake1 = makeFakePaseo({
        sourceId: "src-running",
        cwd: tmp,
        sourceOverrides: { status: "running", model: "retired-model" },
        onCreate: async (payload, attempt) => {
          if (attempt === 1) {
            throw Object.assign(new Error("model retired-model is invalid"), { status: 422 });
          }
          assert.equal(payload.config.provider, "claude");
          return { id: "dst-ok" };
        },
      });

      const res1 = await orchestrator.executeHandoff(fake1.paseo, {
        sourceAgentId: "src-running",
        mode: "fast",
        archiveSource: true,
      });
      assert.equal(res1.ok, true);
      assert.equal(res1.modelFallbackUsed, true);
      assert.equal(res1.sourceArchived, false);
      assert.equal(res1.archiveDeferred, true);
      assert.equal(fake1.archivedIds.length, 0);
      assert.equal(guard.getRecord("src-running").pendingArchive, true);

      // Unlocking cancels pendingArchive
      await guard.applyAction(fake1.paseo, "src-running", "unlock");
      assert.equal(guard.getRecord("src-running").pendingArchive, false);

      // Re-run and settle via onTurnAfter -> executes deferred archive
      const fake1b = makeFakePaseo({
        sourceId: "src-defer",
        cwd: tmp,
        sourceOverrides: { status: "running", model: "claude-sonnet-4" },
        createdAgentId: "dst-defer",
      });
      const res1b = await orchestrator.executeHandoff(fake1b.paseo, {
        sourceAgentId: "src-defer",
        mode: "fast",
        archiveSource: true,
      });
      assert.equal(res1b.archiveDeferred, true);
      assert.equal(fake1b.archivedIds.length, 0);
      await guard.onTurnAfter(
        { agent: fake1b.source, outcome: { kind: "completed" }, turnId: "t-done" },
        { paseo: fake1b.paseo },
        async () => {},
      );
      assert.deepEqual(fake1b.archivedIds, ["src-defer"]);
      assert.equal(guard.getRecord("src-defer").pendingArchive, false);

      // 2. Self-link protection aborts without locking source
      const fakeSelf = makeFakePaseo({
        sourceId: "self-agent",
        cwd: tmp,
        createdAgentId: "self-agent",
      });
      await assert.rejects(
        () => orchestrator.executeHandoff(fakeSelf.paseo, { sourceAgentId: "self-agent", mode: "fast" }),
        /Self-link handoff detected/i,
      );
      assert.equal(guard.getLockedInfo("self-agent"), null);

      // 3. Soft-stop standby auto-relay skips creating an empty tab
      const fakeStandby = makeFakePaseo({
        sourceId: "standby-agent",
        cwd: tmp,
        entries: [
          { item: { type: "assistant_message", text: "请选择方案 A 或方案 B？" } },
        ],
      });
      const skipped = await orchestrator.maybeAutoHandoff(
        fakeStandby.paseo,
        "standby-agent",
        { level: "warning", shouldPrompt: true },
        fakeStandby.source,
      );
      assert.equal(skipped, null);
      assert.equal(fakeStandby.createdCalls.length, 0);
    } finally {
      closeLocalStorageProviders();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports critical-only auto handoff, re-archiving woken locked tabs, and deferred idle polling (P0)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ms-hv2-crit-poll-"));
    const settings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      locale: "en",
      guardContextPctThreshold: 45,
      guardCriticalPct: 80,
      guardCriticalTiers: [80, 88, 93],
      handoffAutoMode: "critical",
      handoffArchiveSourceDefault: true,
      handoffNotifyOnCritical: false,
      handoffNotifyOnWarning: false,
      handoffTimelineGuardAlerts: false,
    };

    const guard = new ContextGuardService({
      dataDir: tmp,
      getSettings: async () => settings,
      deferredArchivePollMs: 25,
      deferredArchiveRequiredIdlePolls: 2,
      deferredArchiveMaxPolls: 20,
    });
    const orch = new HandoffOrchestrator({ dataDir: tmp, guard, getSettings: async () => settings });

    try {
      // 1. Warning (50%) does not auto-relay in critical mode
      const fakeWarn = makeFakePaseo({
        sourceId: "warn-1",
        cwd: tmp,
        sourceOverrides: { contextTokens: 100_000, contextWindowMaxTokens: 200_000 },
      });
      const warnHits = [];
      await guard.onTurnAfter(
        { agent: fakeWarn.source, outcome: { kind: "completed" }, turnId: "t1" },
        { paseo: fakeWarn.paseo },
        async () => {},
        async (id) => {
          warnHits.push(id);
        },
      );
      assert.equal(warnHits.length, 0);

      // 2. Critical (82%) triggers auto-relay and re-archives if woken
      const fakeCrit = makeFakePaseo({
        sourceId: "crit-1",
        cwd: tmp,
        sourceOverrides: { contextTokens: 164_000, contextWindowMaxTokens: 200_000 },
      });
      await guard.onTurnAfter(
        { agent: fakeCrit.source, outcome: { kind: "completed" }, turnId: "t1" },
        { paseo: fakeCrit.paseo },
        async () => {},
        async (id, st, snap) => {
          await orch.maybeAutoHandoff(fakeCrit.paseo, id, st, snap);
        },
      );
      assert.deepEqual(fakeCrit.archivedIds, ["crit-1"]);
      await guard.onTurnAfter(
        { agent: fakeCrit.source, outcome: { kind: "completed" }, turnId: "t2" },
        { paseo: fakeCrit.paseo },
        async () => {},
      );
      assert.deepEqual(fakeCrit.archivedIds, ["crit-1", "crit-1"]);

      // 3. Running source defers archive -> polls until idle -> auto-archives once
      const fakeRun = makeFakePaseo({
        sourceId: "defer-1",
        cwd: tmp,
        sourceOverrides: { status: "running" },
      });
      const resRun = await orch.executeHandoff(fakeRun.paseo, {
        sourceAgentId: "defer-1",
        mode: "fast",
        title: "Deferred Polling",
        archiveSource: true,
      });
      assert.equal(resRun.sourceArchived, false);
      assert.equal(resRun.archiveDeferred, true);
      await new Promise((r) => setTimeout(r, 75));
      assert.deepEqual(fakeRun.archivedIds, []);
      fakeRun.source.status = "idle";
      for (let i = 0; i < 20 && fakeRun.archivedIds.length === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.deepEqual(fakeRun.archivedIds, ["defer-1"]);
      assert.equal(guard.getRecord("defer-1")?.pendingArchive, false);
      assert.equal(guard.getRecord("defer-1")?.archivedByHandoff, true);

      // 4. Unlock cancels deferred archive timer
      const fakeUnlock = makeFakePaseo({
        sourceId: "defer-2",
        cwd: tmp,
        sourceOverrides: { status: "running" },
      });
      await orch.executeHandoff(fakeUnlock.paseo, {
        sourceAgentId: "defer-2",
        mode: "fast",
        title: "Cancel Polling",
        archiveSource: true,
      });
      await guard.applyAction(fakeUnlock.paseo, "defer-2", "unlock");
      fakeUnlock.source.status = "idle";
      await new Promise((r) => setTimeout(r, 120));
      assert.deepEqual(fakeUnlock.archivedIds, []);
    } finally {
      guard.dispose();
      closeLocalStorageProviders();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preserves pinned anchorTitle and lossless multiline roleCharter across rounds and resetChain (P1)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ms-hv2-charter-"));
    const settings = {
      ...makeDefaultSettings(),
      storageMode: "local",
      locale: "en",
      handoffArchiveSourceDefault: false,
      handoffNotifyOnCritical: false,
      handoffNotifyOnWarning: false,
      handoffTimelineGuardAlerts: false,
    };

    const charterText = [
      "<USER_REQUEST>",
      "You are the long-term maintainer for the open-source Paseo plugin Example App.",
      "Rules and constraints:",
      "- Never expose credentials or personal host paths in commits.",
      "- Must pass typecheck and full test suite before completing any change.",
      "- Reply strictly with a one-line confirmation and do not call any tool.",
      "</USER_REQUEST>",
    ].join("\n");

    const guard = new ContextGuardService({ dataDir: tmp, getSettings: async () => settings });
    const orch = new HandoffOrchestrator({ dataDir: tmp, guard, getSettings: async () => settings });

    try {
      const fake1 = makeFakePaseo({
        sourceId: "charter-r0",
        cwd: tmp,
        sourceOverrides: { title: "Example App Maintainer" },
        entries: [
          { item: { type: "user_message", text: charterText } },
          { item: { type: "assistant_message", text: "Understood, standing by." } },
        ],
      });
      const r1 = await orch.executeHandoff(fake1.paseo, {
        sourceAgentId: "charter-r0",
        mode: "fast",
        title: "Review PR Queue",
        startMode: "continue",
      });
      assert.equal(r1.hasRoleCharter, true);
      assert.equal(r1.anchorTitle, "Example App Maintainer");
      assert.equal(r1.newTitle, "Example App Maintainer · Relay #1: Review PR Queue");
      assert.match(fake1.createdCalls[0].prompt, /## Fixed Identity & Role Charter/);
      assert.match(fake1.createdCalls[0].prompt, /Never expose credentials/);
      const outCard1 = fake1.timelineAppends.find((x) => x.item.data.direction === "outgoing")?.item.data;
      assert.equal(outCard1.title, "Handed off · Example App Maintainer · Relay #1: Review PR Queue");

      fake1.agentMap.set(r1.newAgentId, {
        ...fake1.agentMap.get(r1.newAgentId),
        title: r1.newTitle,
      });
      const r2 = await orch.executeHandoff(fake1.paseo, {
        sourceAgentId: r1.newAgentId,
        mode: "fast",
        title: "Example App Maintainer · Relay #1: Phase 2",
        startMode: "continue",
      });
      assert.equal(r2.newTitle, "Example App Maintainer · Relay #2: Phase 2");

      const r3 = await orch.executeHandoff(fake1.paseo, {
        sourceAgentId: r2.newAgentId,
        mode: "fast",
        title: "Next Milestone",
        resetChain: true,
        startMode: "continue",
      });
      assert.equal(r3.anchorTitle, "Example App Maintainer");
      assert.equal(r3.hasRoleCharter, true);
      assert.equal(r3.newTitle, "Example App Maintainer · Relay #3: Next Milestone");
      const anchor3 = guard.getChainAnchor(r3.newAgentId);
      assert.ok(anchor3?.pinnedConstraints?.some((c) => c.includes("Never expose credentials")));
      assert.ok(!anchor3?.pinnedConstraints?.some((c) => c.includes("one-line confirmation")));
    } finally {
      guard.dispose();
      closeLocalStorageProviders();
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports 35% critical tier floor, preserves defaults, and adds anti-reread archive hint (v2.4.5)", () => {
    const defaults = memoryStudioSettingsSchema.parse({});
    assert.equal(defaults.guardCriticalPct, 80);
    assert.deepEqual(defaults.guardCriticalTiers, [80, 88, 93]);

    const sweetSpot = memoryStudioSettingsSchema.parse({
      guardCriticalPct: 55,
      guardCriticalTiers: [55, 70, 85],
    });
    assert.equal(sweetSpot.guardCriticalPct, 55);
    assert.deepEqual(sweetSpot.guardCriticalTiers, [55, 70, 85]);

    assert.equal(memoryStudioSettingsSchema.safeParse({ guardCriticalPct: 30 }).success, false);
    assert.deepEqual(normalizeCriticalTiers([35, 55, 70], 35), [35, 55, 70]);
    assert.deepEqual(normalizeCriticalTiers([20, 50], 20), [35, 50]);

    const zhPrompt = buildNewAgentBootstrapPrompt({
      title: "Relay #1: Demo",
      relayRound: 1,
      sourceAgentId: "src-1",
      mode: "fast",
      startMode: "continue",
      summaryMarkdown: "## 1. 目标\n已内联正文",
      archivePath: "/tmp/archive-demo.md",
      locale: "zh-CN",
    });
    assert.match(zhPrompt, /请勿重复读取该文件/);

    const enPrompt = buildNewAgentBootstrapPrompt({
      title: "Relay #1: Demo",
      relayRound: 1,
      sourceAgentId: "src-1",
      mode: "fast",
      startMode: "continue",
      summaryMarkdown: "## 1. Goal\nInlined body",
      archivePath: "/tmp/archive-demo.md",
      locale: "en",
    });
    assert.match(enPrompt, /do not re-read this file/i);
  });
});
