import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginHookContext, PluginHookEvents, PluginNotifications } from "@getpaseo/plugin/server";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
  AgentGuardStatus,
  HandoffChainAnchor,
  HandoffLinkInfo,
  HandoffTargetRef,
  MemoryStudioSettingsValues,
  PendingHandoff,
  UsageMetricsSnapshot,
} from "../shared/contracts.js";
import {
  normalizeCriticalTiers,
  resolveCrossedCriticalTier,
} from "../shared/handoff-intelligence.js";
import { t, type StudioLocale } from "../shared/i18n.js";
import { probeAgentUsage, resolvePluginDataDir } from "./usage-probe.js";

export interface HandoffLineageLink {
  fromAgentId: string;
  fromTitle: string;
  relayRound: number;
}

export interface StoredAgentGuardRecord {
  agentId: string;
  muted: boolean;
  snoozedUntilTurn: number | null;
  baselineContextPct: number | null;
  baselineContextTokens: number | null;
  baselineCompactions: number | null;
  baselineCriticalTier?: number | null;
  notifiedCritical: boolean;
  lastNotifiedCriticalTier?: number | null;
  lastMetrics: UsageMetricsSnapshot | null;
  seenCompactionSeqs: number[];
  lastUserSeq: number;
  pendingHandoff: PendingHandoff | null;
  handedOff: HandoffLinkInfo | null;
  handoffFrom: HandoffLineageLink | null;
  chainAnchor?: HandoffChainAnchor | null;
  pendingArchive?: boolean;
  updatedAt: string;
}

interface GuardStateFile {
  version: 1;
  records: Record<string, StoredAgentGuardRecord>;
}

const MAX_STORED_RECORDS = 300;

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

function emptyRecord(agentId: string): StoredAgentGuardRecord {
  return {
    agentId,
    muted: false,
    snoozedUntilTurn: null,
    baselineContextPct: null,
    baselineContextTokens: null,
    baselineCompactions: null,
    baselineCriticalTier: null,
    notifiedCritical: false,
    lastNotifiedCriticalTier: null,
    lastMetrics: null,
    seenCompactionSeqs: [],
    lastUserSeq: 0,
    pendingHandoff: null,
    handedOff: null,
    handoffFrom: null,
    chainAnchor: null,
    pendingArchive: false,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Pure threshold and cooldown evaluator for an agent's usage metrics and guard state.
 */
export function evaluateGuardStatus(input: {
  agentId: string;
  metrics: UsageMetricsSnapshot | null;
  record: StoredAgentGuardRecord | null;
  settings: MemoryStudioSettingsValues;
  lastError?: string | null;
  latestTarget?: HandoffTargetRef | null;
}): AgentGuardStatus {
  const { agentId, metrics, record, settings } = input;
  const locale: StudioLocale = settings.locale ?? "en";

  if (record?.handedOff) {
    return {
      agentId,
      enabled: settings.handoffGuardEnabled,
      level: "locked",
      shouldPrompt: false,
      muted: Boolean(record.muted),
      snoozedUntilTurn: record.snoozedUntilTurn ?? null,
      reasons: [],
      metrics,
      pendingHandoff: null,
      handedOff: record.handedOff,
      lastError: input.lastError ?? null,
      criticalTier: null,
      pendingArchive: Boolean(record.pendingArchive),
      chainAnchor: record.chainAnchor ?? null,
      latestTarget: input.latestTarget ?? {
        agentId: record.handedOff.toAgentId,
        title: record.handedOff.toTitle,
        relayRound: record.handedOff.relayRound,
      },
    };
  }

  if (!settings.handoffGuardEnabled || !metrics) {
    return {
      agentId,
      enabled: settings.handoffGuardEnabled,
      level: "ok",
      shouldPrompt: false,
      muted: Boolean(record?.muted),
      snoozedUntilTurn: record?.snoozedUntilTurn ?? null,
      reasons: [],
      metrics,
      pendingHandoff: record?.pendingHandoff ?? null,
      handedOff: null,
      lastError: input.lastError ?? null,
      criticalTier: null,
      pendingArchive: Boolean(record?.pendingArchive),
      chainAnchor: record?.chainAnchor ?? null,
      latestTarget: input.latestTarget ?? null,
    };
  }

  const reasons: string[] = [];
  if (metrics.contextPct >= settings.guardContextPctThreshold && metrics.contextTokens > 0) {
    reasons.push(
      t(
        locale,
        `Context usage ${metrics.contextPct.toFixed(1)}% (>= ${settings.guardContextPctThreshold}%)`,
        `上下文占比 ${metrics.contextPct.toFixed(1)}%（≥ ${settings.guardContextPctThreshold}%）`,
      ),
    );
  }
  if (
    settings.guardContextTokensThreshold > 0 &&
    metrics.contextTokens >= settings.guardContextTokensThreshold
  ) {
    reasons.push(
      t(
        locale,
        `Context tokens ${formatCompactTokens(metrics.contextTokens)} (>= ${formatCompactTokens(settings.guardContextTokensThreshold)})`,
        `上下文已达 ${formatCompactTokens(metrics.contextTokens)}（≥ ${formatCompactTokens(settings.guardContextTokensThreshold)}）`,
      ),
    );
  }
  if (
    settings.guardCompactionThreshold > 0 &&
    metrics.compactionCount >= settings.guardCompactionThreshold
  ) {
    reasons.push(
      t(
        locale,
        `Compacted ${metrics.compactionCount} time(s)`,
        `已发生 ${metrics.compactionCount} 次自动压缩`,
      ),
    );
  }
  if (
    settings.guardCumulativeTokensThreshold > 0 &&
    metrics.cumulativeTokens >= settings.guardCumulativeTokensThreshold
  ) {
    reasons.push(
      t(
        locale,
        `Cumulative ${formatCompactTokens(metrics.cumulativeTokens)} tokens (>= ${formatCompactTokens(settings.guardCumulativeTokensThreshold)})`,
        `累计消耗 ${formatCompactTokens(metrics.cumulativeTokens)} tokens（≥ ${formatCompactTokens(settings.guardCumulativeTokensThreshold)}）`,
      ),
    );
  }
  if (
    settings.guardTurnCountThreshold > 0 &&
    metrics.turnCount >= settings.guardTurnCountThreshold
  ) {
    reasons.push(
      t(
        locale,
        `${metrics.turnCount} turns (>= ${settings.guardTurnCountThreshold})`,
        `会话已进行 ${metrics.turnCount} 轮（≥ ${settings.guardTurnCountThreshold} 轮）`,
      ),
    );
  }

  const criticalTiers = normalizeCriticalTiers(
    settings.guardCriticalTiers,
    settings.guardCriticalPct,
  );
  const crossedTier =
    metrics.contextTokens > 0
      ? resolveCrossedCriticalTier(metrics.contextPct, criticalTiers)
      : null;
  const isCritical =
    crossedTier !== null ||
    (settings.guardCriticalTokens > 0 && metrics.contextTokens >= settings.guardCriticalTokens);
  const level: AgentGuardStatus["level"] = isCritical
    ? "critical"
    : reasons.length > 0
      ? "warning"
      : "ok";

  let shouldPrompt = false;
  if (!record?.pendingHandoff && reasons.length > 0 && !record?.muted) {
    const snoozedUntil = record?.snoozedUntilTurn;
    if (snoozedUntil !== null && snoozedUntil !== undefined && metrics.turnCount < snoozedUntil) {
      const basePct = record?.baselineContextPct;
      const baseTok = record?.baselineContextTokens;
      const baseComp = record?.baselineCompactions;
      const baseTier = record?.baselineCriticalTier ?? null;
      const escalatedByPct =
        basePct !== null &&
        basePct !== undefined &&
        metrics.contextPct - basePct >= settings.guardEscalationPct;
      const escalatedByTok =
        settings.guardContextTokensThreshold > 0 &&
        baseTok !== null &&
        baseTok !== undefined &&
        metrics.contextTokens - baseTok >= settings.guardEscalationTokens;
      const wasCriticalBefore =
        (basePct !== null && basePct !== undefined && basePct >= settings.guardCriticalPct) ||
        (settings.guardCriticalTokens > 0 &&
          baseTok !== null &&
          baseTok !== undefined &&
          baseTok >= settings.guardCriticalTokens);
      const crossedCritical = isCritical && !wasCriticalBefore;
      const crossedHigherTier =
        crossedTier !== null && (baseTier === null || crossedTier > baseTier);
      const newCompaction =
        baseComp !== null && baseComp !== undefined && metrics.compactionCount > baseComp;
      shouldPrompt =
        escalatedByPct || escalatedByTok || crossedCritical || crossedHigherTier || newCompaction;
    } else {
      shouldPrompt = true;
    }
  }

  return {
    agentId,
    enabled: true,
    level,
    shouldPrompt,
    muted: Boolean(record?.muted),
    snoozedUntilTurn: record?.snoozedUntilTurn ?? null,
    reasons,
    metrics,
    pendingHandoff: record?.pendingHandoff ?? null,
    handedOff: null,
    lastError: input.lastError ?? null,
    criticalTier: crossedTier,
    pendingArchive: Boolean(record?.pendingArchive),
    chainAnchor: record?.chainAnchor ?? null,
    latestTarget: input.latestTarget ?? null,
  };
}

export class ContextGuardService {
  private readonly statePath: string;
  private readonly getSettings: () => Promise<MemoryStudioSettingsValues>;
  private readonly notifications?: PluginNotifications;
  private readonly listeners = new Map<string, Set<(status: AgentGuardStatus) => void>>();
  private state: GuardStateFile;

  constructor(options: {
    dataDir?: string;
    getSettings: () => Promise<MemoryStudioSettingsValues>;
    notifications?: PluginNotifications;
  }) {
    const dir = options.dataDir ?? resolvePluginDataDir();
    this.statePath = join(dir, "guard-state.json");
    this.getSettings = options.getSettings;
    this.notifications = options.notifications;
    this.state = this.loadState();
  }

  private loadState(): GuardStateFile {
    try {
      if (!existsSync(this.statePath)) {
        return { version: 1, records: {} };
      }
      const raw = readFileSync(this.statePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<GuardStateFile>;
      if (parsed && typeof parsed === "object" && parsed.records && typeof parsed.records === "object") {
        return { version: 1, records: parsed.records };
      }
    } catch {
      // ignore corrupted file and recover cleanly
    }
    return { version: 1, records: {} };
  }

  private pruneRecords(retentionDays: number): void {
    const maxAgeMs = Math.max(90, retentionDays) * 86_400_000;
    const now = Date.now();
    const entries = Object.entries(this.state.records);
    const kept: Array<[string, StoredAgentGuardRecord]> = [];
    for (const [id, rec] of entries) {
      if (!rec || typeof rec !== "object") continue;
      const updatedMs = Date.parse(rec.updatedAt || "");
      const hasLineage = Boolean(rec.handedOff || rec.handoffFrom);
      if (Number.isFinite(updatedMs) && now - updatedMs > maxAgeMs && !hasLineage) {
        continue;
      }
      kept.push([id, rec]);
    }
    if (kept.length > MAX_STORED_RECORDS) {
      kept.sort((a, b) => Date.parse(a[1].updatedAt || "") - Date.parse(b[1].updatedAt || ""));
      kept.splice(0, kept.length - MAX_STORED_RECORDS);
    }
    this.state.records = Object.fromEntries(kept);
  }

  private saveState(retentionDays = 30): void {
    this.pruneRecords(retentionDays);
    const dir = dirname(this.statePath);
    mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.statePath}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmpPath, `${JSON.stringify(this.state, null, 2)}\n`, "utf8");
    renameSync(tmpPath, this.statePath);
  }

  public getRecord(agentId: string): StoredAgentGuardRecord | null {
    return this.state.records[agentId] ?? null;
  }

  public getLockedInfo(agentId: string): HandoffLinkInfo | null {
    return this.state.records[agentId]?.handedOff ?? null;
  }

  public getChainAnchor(agentId: string): HandoffChainAnchor | null {
    return this.state.records[agentId]?.chainAnchor ?? null;
  }

  /**
   * Walks outgoing handedOff pointers with cycle detection to locate the newest
   * tip session in a multi-hop relay chain.
   */
  public resolveLatestHandoffTarget(agentId: string): HandoffTargetRef | null {
    const start = this.state.records[agentId]?.handedOff;
    if (!start) return null;

    const visited = new Set<string>([agentId]);
    let currentLink: HandoffLinkInfo = start;
    for (let depth = 0; depth < 32; depth += 1) {
      if (visited.has(currentLink.toAgentId)) {
        break;
      }
      visited.add(currentLink.toAgentId);
      const next = this.state.records[currentLink.toAgentId]?.handedOff;
      if (!next || visited.has(next.toAgentId)) {
        break;
      }
      currentLink = next;
    }

    return {
      agentId: currentLink.toAgentId,
      title: currentLink.toTitle,
      relayRound: currentLink.relayRound,
    };
  }

  public findIncomingLineage(agentId: string): {
    fromAgentId: string;
    fromTitle: string;
    relayRound: number;
  } | null {
    const direct = this.state.records[agentId]?.handoffFrom;
    if (direct) return direct;
    for (const [sourceId, rec] of Object.entries(this.state.records)) {
      if (rec?.handedOff?.toAgentId === agentId) {
        return {
          fromAgentId: sourceId,
          fromTitle: rec.handedOff.toTitle,
          relayRound: rec.handedOff.relayRound,
        };
      }
    }
    return null;
  }

  private emit(status: AgentGuardStatus): void {
    const subs = this.listeners.get(status.agentId);
    if (!subs || subs.size === 0) return;
    for (const listener of subs) {
      try {
        listener(status);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  public subscribe(agentId: string, listener: (status: AgentGuardStatus) => void): () => void {
    let set = this.listeners.get(agentId);
    if (!set) {
      set = new Set();
      this.listeners.set(agentId, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(agentId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(agentId);
      }
    };
  }

  public async getStatus(
    paseo: PaseoApi,
    agentId: string,
    options: { refresh?: boolean; lastError?: string | null } = {},
  ): Promise<AgentGuardStatus> {
    const settings = await this.getSettings();
    let rec = this.state.records[agentId] ?? null;

    if (options.refresh || !rec?.lastMetrics) {
      try {
        const probed = await probeAgentUsage(paseo, agentId, {
          seenCompactionSeqs: rec?.seenCompactionSeqs,
          lastUserSeq: rec?.lastUserSeq,
          turnCount: rec?.lastMetrics?.turnCount,
        });
        const nextRec: StoredAgentGuardRecord = {
          ...(rec ?? emptyRecord(agentId)),
          lastMetrics: probed.metrics,
          seenCompactionSeqs: probed.seenCompactionSeqs,
          lastUserSeq: probed.lastUserSeq,
          updatedAt: new Date().toISOString(),
        };
        if (!nextRec.handedOff) {
          const metaLock = this.readLockFromSnapshot(probed.snapshot);
          if (metaLock) nextRec.handedOff = metaLock;
        }
        this.state.records[agentId] = nextRec;
        this.saveState(settings.handoffRetentionDays);
        rec = nextRec;
      } catch {
        // keep cached metrics if agent is unreachable/closed
      }
    }

    return evaluateGuardStatus({
      agentId,
      metrics: rec?.lastMetrics ?? null,
      record: rec,
      settings,
      lastError: options.lastError ?? null,
      latestTarget: this.resolveLatestHandoffTarget(agentId),
    });
  }

  private readLockFromSnapshot(snapshot: PaseoAgent): HandoffLinkInfo | null {
    const raw = snapshot.metadata?.["memoryStudio.handedOff"];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.toAgentId !== "string" || !obj.toAgentId) return null;
    return {
      toAgentId: obj.toAgentId,
      toTitle: typeof obj.toTitle === "string" ? obj.toTitle : obj.toAgentId,
      relayRound: typeof obj.relayRound === "number" && obj.relayRound >= 1 ? obj.relayRound : 1,
      mode: obj.mode === "fast" ? "fast" : "refine",
      memoryHash: typeof obj.memoryHash === "string" ? obj.memoryHash : null,
      archivePath: typeof obj.archivePath === "string" ? obj.archivePath : null,
      handedOffAt: typeof obj.handedOffAt === "string" ? obj.handedOffAt : new Date().toISOString(),
    };
  }

  public async setPendingHandoff(
    agentId: string,
    pending: PendingHandoff | null,
    lastError: string | null = null,
  ): Promise<AgentGuardStatus> {
    const settings = await this.getSettings();
    const rec = { ...(this.state.records[agentId] ?? emptyRecord(agentId)) };
    rec.pendingHandoff = pending;
    rec.updatedAt = new Date().toISOString();
    this.state.records[agentId] = rec;
    this.saveState(settings.handoffRetentionDays);
    const status = evaluateGuardStatus({
      agentId,
      metrics: rec.lastMetrics,
      record: rec,
      settings,
      lastError,
      latestTarget: this.resolveLatestHandoffTarget(agentId),
    });
    this.emit(status);
    return status;
  }

  public async setPendingArchive(agentId: string, pending: boolean): Promise<AgentGuardStatus> {
    const settings = await this.getSettings();
    const rec = { ...(this.state.records[agentId] ?? emptyRecord(agentId)) };
    rec.pendingArchive = pending;
    rec.updatedAt = new Date().toISOString();
    this.state.records[agentId] = rec;
    this.saveState(settings.handoffRetentionDays);
    const status = evaluateGuardStatus({
      agentId,
      metrics: rec.lastMetrics,
      record: rec,
      settings,
      latestTarget: this.resolveLatestHandoffTarget(agentId),
    });
    this.emit(status);
    return status;
  }

  public async recordHandedOff(input: {
    sourceAgentId: string;
    link: HandoffLinkInfo;
    newAgentId: string;
    sourceTitle: string;
    chainAnchor?: HandoffChainAnchor | null;
  }): Promise<AgentGuardStatus> {
    const settings = await this.getSettings();
    const srcRec = { ...(this.state.records[input.sourceAgentId] ?? emptyRecord(input.sourceAgentId)) };
    srcRec.pendingHandoff = null;
    srcRec.handedOff = input.link;
    if (input.chainAnchor !== undefined) {
      srcRec.chainAnchor = input.chainAnchor;
    }
    srcRec.updatedAt = new Date().toISOString();
    this.state.records[input.sourceAgentId] = srcRec;

    const dstRec = { ...(this.state.records[input.newAgentId] ?? emptyRecord(input.newAgentId)) };
    dstRec.handoffFrom = {
      fromAgentId: input.sourceAgentId,
      fromTitle: input.sourceTitle,
      relayRound: input.link.relayRound,
    };
    if (input.chainAnchor !== undefined) {
      dstRec.chainAnchor = input.chainAnchor;
    }
    dstRec.updatedAt = new Date().toISOString();
    this.state.records[input.newAgentId] = dstRec;

    this.saveState(settings.handoffRetentionDays);
    const status = evaluateGuardStatus({
      agentId: input.sourceAgentId,
      metrics: srcRec.lastMetrics,
      record: srcRec,
      settings,
      latestTarget: this.resolveLatestHandoffTarget(input.sourceAgentId),
    });
    this.emit(status);
    return status;
  }

  public async applyAction(
    paseo: PaseoApi,
    agentId: string,
    action: "snooze" | "mute" | "unmute" | "unlock" | "cancel_pending",
    snoozeTurns?: number,
  ): Promise<AgentGuardStatus> {
    const settings = await this.getSettings();
    const rec = { ...(this.state.records[agentId] ?? emptyRecord(agentId)) };
    const currentTurns = rec.lastMetrics?.turnCount ?? 0;

    if (action === "snooze") {
      const delta = snoozeTurns ?? settings.guardCooldownTurns;
      const tiers = normalizeCriticalTiers(
        settings.guardCriticalTiers,
        settings.guardCriticalPct,
      );
      rec.muted = false;
      rec.snoozedUntilTurn = currentTurns + delta;
      rec.baselineContextPct = rec.lastMetrics?.contextPct ?? null;
      rec.baselineContextTokens = rec.lastMetrics?.contextTokens ?? null;
      rec.baselineCompactions = rec.lastMetrics?.compactionCount ?? null;
      rec.baselineCriticalTier =
        rec.lastMetrics && rec.lastMetrics.contextTokens > 0
          ? resolveCrossedCriticalTier(rec.lastMetrics.contextPct, tiers)
          : null;
    } else if (action === "mute") {
      rec.muted = true;
    } else if (action === "unmute") {
      rec.muted = false;
      rec.snoozedUntilTurn = null;
      rec.baselineContextPct = null;
      rec.baselineContextTokens = null;
      rec.baselineCompactions = null;
      rec.baselineCriticalTier = null;
    } else if (action === "cancel_pending") {
      rec.pendingHandoff = null;
    } else if (action === "unlock") {
      rec.handedOff = null;
      rec.pendingArchive = false;
      try {
        await paseo.agents.ref(agentId).setMetadata({ "memoryStudio.handedOff": null });
      } catch {
        // ignore if metadata clear fails on closed agent
      }
    }

    rec.updatedAt = new Date().toISOString();
    this.state.records[agentId] = rec;
    this.saveState(settings.handoffRetentionDays);

    const status = evaluateGuardStatus({
      agentId,
      metrics: rec.lastMetrics,
      record: rec,
      settings,
      latestTarget: this.resolveLatestHandoffTarget(agentId),
    });
    this.emit(status);
    return status;
  }

  public async onTurnAfter(
    payload: PluginHookEvents["agent.turn.after"],
    context: PluginHookContext,
    onPendingRefineComplete: (
      agentId: string,
      pending: PendingHandoff,
      turnId: string | null,
    ) => Promise<void>,
    onAutoHandoffCandidate?: (
      agentId: string,
      status: AgentGuardStatus,
      snapshot: PaseoAgent,
    ) => Promise<void>,
  ): Promise<void> {
    const { agent, outcome, turnId } = payload;
    const settings = await this.getSettings();
    const locale: StudioLocale = settings.locale ?? "en";
    const rec = this.state.records[agent.id] ?? null;

    if (rec?.pendingHandoff) {
      const pending = rec.pendingHandoff;
      if (outcome.kind === "completed") {
        await onPendingRefineComplete(agent.id, pending, turnId);
      } else {
        await this.setPendingHandoff(
          agent.id,
          null,
          t(
            locale,
            `Refined handoff turn did not finish (${outcome.kind}). Use Fast Extract to hand off immediately.`,
            `精炼交接回合未完成（${outcome.kind}），可直接使用「零额度快切」完成交接。`,
          ),
        );
      }
      return;
    }

    // Complete deferred source archiving safely after the running turn settles.
    if (rec?.pendingArchive && rec.handedOff) {
      try {
        await context.paseo.agents.ref(agent.id).archive();
      } catch {
        // non-fatal if user already archived or closed the agent
      }
      await this.setPendingArchive(agent.id, false);
      return;
    }

    if (agent.background || agent.parentAgentId) return;
    if (outcome.kind !== "completed") return;

    let probed;
    try {
      probed = await probeAgentUsage(context.paseo, agent.id, {
        seenCompactionSeqs: rec?.seenCompactionSeqs,
        lastUserSeq: rec?.lastUserSeq,
        turnCount: rec?.lastMetrics?.turnCount,
      });
    } catch {
      return;
    }

    if (probed.snapshot.pendingPermissions.length > 0) return;

    probed.metrics.turnCount = Math.max(
      probed.metrics.turnCount,
      (rec?.lastMetrics?.turnCount ?? 0) + 1,
    );

    const nextRec: StoredAgentGuardRecord = {
      ...(rec ?? emptyRecord(agent.id)),
      lastMetrics: probed.metrics,
      seenCompactionSeqs: probed.seenCompactionSeqs,
      lastUserSeq: probed.lastUserSeq,
      updatedAt: new Date().toISOString(),
    };
    const status = evaluateGuardStatus({
      agentId: agent.id,
      metrics: probed.metrics,
      record: nextRec,
      settings,
      latestTarget: this.resolveLatestHandoffTarget(agent.id),
    });

    const crossedTier = status.criticalTier ?? null;
    const prevNotifiedTier = nextRec.lastNotifiedCriticalTier ?? null;
    const enteredHigherTier =
      crossedTier !== null && (prevNotifiedTier === null || crossedTier > prevNotifiedTier);
    const shouldNotify =
      settings.handoffNotifyOnCritical &&
      status.shouldPrompt &&
      status.level === "critical" &&
      (enteredHigherTier || (!nextRec.notifiedCritical && crossedTier === null)) &&
      Boolean(this.notifications);

    if (shouldNotify) {
      nextRec.notifiedCritical = true;
      if (crossedTier !== null) {
        nextRec.lastNotifiedCriticalTier = crossedTier;
      }
    } else if (status.level !== "critical") {
      nextRec.notifiedCritical = false;
      nextRec.lastNotifiedCriticalTier = null;
    }
    this.state.records[agent.id] = nextRec;
    this.saveState(settings.handoffRetentionDays);
    this.emit(status);

    if (shouldNotify && this.notifications) {
      try {
        const tierSuffix = crossedTier !== null ? ` (${crossedTier}% tier)` : "";
        await this.notifications.send({
          title: t(
            locale,
            `Context threshold reached${tierSuffix} · ${probed.snapshot.title || "Current session"}`,
            `上下文已达危险线${crossedTier !== null ? `（${crossedTier}% 档）` : ""} · ${probed.snapshot.title || "当前会话"}`,
          ),
          body: t(
            locale,
            `${status.reasons.slice(0, 2).join("; ")}. Consider handing off to a clean relay session.`,
            `${status.reasons.slice(0, 2).join("；")}。建议立即做阶段交接开新窗。`,
          ),
          key: `context-critical-${crossedTier ?? "base"}`,
          open: { type: "agent", agentId: agent.id },
        });
      } catch {
        // notification failure is non-fatal
      }
    }

    if (
      settings.handoffAutoMode === "auto" &&
      onAutoHandoffCandidate &&
      status.shouldPrompt &&
      !nextRec.handedOff &&
      !nextRec.pendingHandoff
    ) {
      const isRelayedSession = Boolean(
        nextRec.handoffFrom || (nextRec.chainAnchor?.consecutiveAutoRounds ?? 0) > 0,
      );
      if (isRelayedSession && probed.metrics.turnCount < settings.handoffMinRelayIntervalSteps) {
        return;
      }
      const autoRounds = nextRec.chainAnchor?.consecutiveAutoRounds ?? 0;
      if (autoRounds >= settings.handoffMaxAutoRelayRounds) {
        const cappedStatus: AgentGuardStatus = {
          ...status,
          reasons: [
            ...status.reasons,
            t(
              locale,
              `Auto-relay cap reached (${autoRounds}/${settings.handoffMaxAutoRelayRounds}); manual confirmation required`,
              `已达连续自动接力上限（${autoRounds}/${settings.handoffMaxAutoRelayRounds}），请人工确认`,
            ),
          ],
        };
        this.emit(cappedStatus);
        return;
      }
      await onAutoHandoffCandidate(agent.id, status, probed.snapshot);
    }
  }

  public async onArchiveAfter(agentId: string): Promise<void> {
    const rec = this.state.records[agentId];
    if (!rec) return;
    if (rec.pendingHandoff) {
      await this.setPendingHandoff(agentId, null);
    }
  }
}
