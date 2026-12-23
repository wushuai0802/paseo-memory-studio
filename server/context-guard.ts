import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { PluginHookContext, PluginHookEvents, PluginNotifications } from "@getpaseo/plugin/server";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  GUARD_ALERT_TIMELINE_KIND,
  GUARD_ALERT_TIMELINE_VERSION,
  type AgentGuardStatus,
  type GuardAlertTimelineData,
  type HandoffChainAnchor,
  type HandoffLinkInfo,
  type HandoffTargetRef,
  type MemoryStudioSettingsValues,
  type PendingHandoff,
  type TimelineCardAction,
  type UsageMetricsSnapshot,
} from "../shared/contracts.js";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import {
  normalizeCriticalTiers,
  resolveCrossedCriticalTier,
} from "../shared/handoff-intelligence.js";
import { t, type StudioLocale } from "../shared/i18n.js";
import {
  buildAgentDeepLink,
  buildMobileConsoleHandoffUrl,
  resolveHostServerId,
} from "./host-identity.js";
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
  notifiedWarning?: boolean;
  notifiedCritical: boolean;
  lastNotifiedCriticalTier?: number | null;
  lastTimelineAlertKey?: string | null;
  lastTimelineAlertTurn?: number | null;
  lastTitle?: string | null;
  lastProvider?: string | null;
  lastCwd?: string | null;
  lastMetrics: UsageMetricsSnapshot | null;
  seenCompactionSeqs: number[];
  lastUserSeq: number;
  pendingHandoff: PendingHandoff | null;
  handedOff: HandoffLinkInfo | null;
  handoffFrom: HandoffLineageLink | null;
  chainAnchor?: HandoffChainAnchor | null;
  pendingArchive?: boolean;
  archivedByHandoff?: boolean;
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
    notifiedWarning: false,
    notifiedCritical: false,
    lastNotifiedCriticalTier: null,
    lastTimelineAlertKey: null,
    lastTimelineAlertTurn: null,
    lastTitle: null,
    lastProvider: null,
    lastCwd: null,
    lastMetrics: null,
    seenCompactionSeqs: [],
    lastUserSeq: 0,
    pendingHandoff: null,
    handedOff: null,
    handoffFrom: null,
    chainAnchor: null,
    pendingArchive: false,
    archivedByHandoff: false,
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
  private readonly getWebConsoleBaseUrl?: () => string | null;
  private readonly deferredArchivePollMs: number;
  private readonly deferredArchiveRequiredIdlePolls: number;
  private readonly deferredArchiveMaxPolls: number;
  private readonly deferredArchiveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly listeners = new Map<string, Set<(status: AgentGuardStatus) => void>>();
  private state: GuardStateFile;

  constructor(options: {
    dataDir?: string;
    getSettings: () => Promise<MemoryStudioSettingsValues>;
    notifications?: PluginNotifications;
    getWebConsoleBaseUrl?: () => string | null;
    deferredArchivePollMs?: number;
    deferredArchiveRequiredIdlePolls?: number;
    deferredArchiveMaxPolls?: number;
  }) {
    const dir = options.dataDir ?? resolvePluginDataDir();
    this.statePath = join(dir, "guard-state.json");
    this.getSettings = options.getSettings;
    this.notifications = options.notifications;
    this.getWebConsoleBaseUrl = options.getWebConsoleBaseUrl;
    this.deferredArchivePollMs = Math.max(10, options.deferredArchivePollMs ?? 2000);
    this.deferredArchiveRequiredIdlePolls = Math.max(
      1,
      options.deferredArchiveRequiredIdlePolls ?? 2,
    );
    this.deferredArchiveMaxPolls = Math.max(2, options.deferredArchiveMaxPolls ?? 20);
    this.state = this.loadState();
  }

  public cancelDeferredArchive(agentId: string): void {
    const timer = this.deferredArchiveTimers.get(agentId);
    if (timer) {
      clearTimeout(timer);
      this.deferredArchiveTimers.delete(agentId);
    }
  }

  public dispose(): void {
    for (const timer of this.deferredArchiveTimers.values()) {
      clearTimeout(timer);
    }
    this.deferredArchiveTimers.clear();
  }

  /**
   * Background short-polling deferred archiver: waits until a handed-off source agent
   * settles into a non-running state across consecutive polls, then archives it once.
   */
  public scheduleDeferredArchive(paseo: PaseoApi, agentId: string): void {
    this.cancelDeferredArchive(agentId);
    let idlePolls = 0;
    let totalPolls = 0;

    const scheduleNext = () => {
      const timer = setTimeout(() => {
        void poll();
      }, this.deferredArchivePollMs);
      timer.unref?.();
      this.deferredArchiveTimers.set(agentId, timer);
    };

    const poll = async () => {
      this.deferredArchiveTimers.delete(agentId);
      const initialRec = this.state.records[agentId];
      if (!initialRec?.handedOff || !initialRec.pendingArchive) return;

      totalPolls += 1;
      const refreshed = await paseo.agents.ref(agentId).refresh().catch(() => null);
      const liveAgent = refreshed?.agent ?? null;

      const rec = this.state.records[agentId];
      if (!rec?.handedOff || !rec.pendingArchive) return;

      const settings = await this.getSettings();
      if (liveAgent && (liveAgent as { archivedAt?: string | null }).archivedAt) {
        rec.pendingArchive = false;
        rec.archivedByHandoff = true;
        rec.updatedAt = new Date().toISOString();
        this.state.records[agentId] = rec;
        this.saveState(settings.handoffRetentionDays);
        this.emit(
          evaluateGuardStatus({
            agentId,
            metrics: rec.lastMetrics,
            record: rec,
            settings,
            latestTarget: this.resolveLatestHandoffTarget(agentId),
          }),
        );
        return;
      }

      const liveStatus = (liveAgent as { status?: string } | null | undefined)?.status;
      if (liveStatus && liveStatus !== "running" && liveStatus !== "initializing") {
        idlePolls += 1;
      } else {
        idlePolls = 0;
      }

      if (idlePolls >= this.deferredArchiveRequiredIdlePolls) {
        const preArchiveRec = this.state.records[agentId];
        if (!preArchiveRec?.handedOff || !preArchiveRec.pendingArchive) return;
        try {
          await paseo.agents.ref(agentId).archive();
          const postRec = this.state.records[agentId];
          if (postRec?.handedOff) {
            postRec.pendingArchive = false;
            postRec.archivedByHandoff = true;
            postRec.updatedAt = new Date().toISOString();
            this.state.records[agentId] = postRec;
            this.saveState(settings.handoffRetentionDays);
            this.emit(
              evaluateGuardStatus({
                agentId,
                metrics: postRec.lastMetrics,
                record: postRec,
                settings,
                latestTarget: this.resolveLatestHandoffTarget(agentId),
              }),
            );
          }
          return;
        } catch {
          idlePolls = 0;
        }
      }

      if (totalPolls < this.deferredArchiveMaxPolls) {
        scheduleNext();
      }
    };

    scheduleNext();
  }

  public async getCachedStatus(agentId: string): Promise<AgentGuardStatus> {
    const settings = await this.getSettings();
    const rec = this.state.records[agentId] ?? null;
    return evaluateGuardStatus({
      agentId,
      metrics: rec?.lastMetrics ?? null,
      record: rec,
      settings,
      latestTarget: this.resolveLatestHandoffTarget(agentId),
    });
  }

  public async listTrackedAgentSummaries(limit = 50): Promise<
    Array<{
      agentId: string;
      title: string;
      provider: string | null;
      cwd: string | null;
      updatedAt: string;
      status: AgentGuardStatus;
    }>
  > {
    const settings = await this.getSettings();
    const records = Object.values(this.state.records)
      .filter((r): r is StoredAgentGuardRecord => Boolean(r && typeof r === "object" && r.agentId))
      .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""))
      .slice(0, Math.max(1, limit));

    return records.map((rec) => ({
      agentId: rec.agentId,
      title: rec.lastTitle?.trim() || rec.handedOff?.toTitle || rec.handoffFrom?.fromTitle || rec.agentId,
      provider: rec.lastProvider ?? rec.lastMetrics?.provider ?? null,
      cwd: rec.lastCwd ?? null,
      updatedAt: rec.updatedAt || new Date().toISOString(),
      status: evaluateGuardStatus({
        agentId: rec.agentId,
        metrics: rec.lastMetrics ?? null,
        record: rec,
        settings,
        latestTarget: this.resolveLatestHandoffTarget(rec.agentId),
      }),
    }));
  }

  public async markArchivedByHandoff(agentId: string, archived: boolean): Promise<void> {
    const settings = await this.getSettings();
    const rec = this.state.records[agentId];
    if (!rec) return;
    rec.archivedByHandoff = archived;
    rec.updatedAt = new Date().toISOString();
    this.state.records[agentId] = rec;
    this.saveState(settings.handoffRetentionDays);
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
          lastTitle: probed.snapshot.title ?? rec?.lastTitle ?? null,
          lastProvider: probed.snapshot.provider ?? rec?.lastProvider ?? null,
          lastCwd: probed.snapshot.cwd ?? rec?.lastCwd ?? null,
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
    srcRec.lastTitle = input.sourceTitle || srcRec.lastTitle || null;
    if (input.chainAnchor !== undefined) {
      srcRec.chainAnchor = input.chainAnchor;
    }
    srcRec.updatedAt = new Date().toISOString();
    this.state.records[input.sourceAgentId] = srcRec;

    const dstRec = { ...(this.state.records[input.newAgentId] ?? emptyRecord(input.newAgentId)) };
    dstRec.lastTitle = input.link.toTitle || dstRec.lastTitle || null;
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
    paseo: PaseoApi | null,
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
      rec.lastTimelineAlertKey = null;
      rec.lastTimelineAlertTurn = null;
      rec.notifiedWarning = false;
    } else if (action === "cancel_pending") {
      rec.pendingHandoff = null;
    } else if (action === "unlock") {
      this.cancelDeferredArchive(agentId);
      rec.handedOff = null;
      rec.pendingArchive = false;
      rec.archivedByHandoff = false;
      if (paseo) {
        try {
          await paseo.agents.ref(agentId).setMetadata({ "memoryStudio.handedOff": null });
        } catch {
          // ignore if metadata clear fails on closed agent
        }
      }
    }

    rec.updatedAt = new Date().toISOString();
    this.state.records[agentId] = rec;
    this.saveState(settings.handoffRetentionDays);

    const locale: StudioLocale = settings.locale ?? "en";
    const status = evaluateGuardStatus({
      agentId,
      metrics: rec.lastMetrics,
      record: rec,
      settings,
      latestTarget: this.resolveLatestHandoffTarget(agentId),
    });
    const messageByAction: Record<typeof action, string> = {
      snooze: t(
        locale,
        `Guard alert snoozed until turn ${rec.snoozedUntilTurn}.`,
        `已暂缓护栏提醒（延后至第 ${rec.snoozedUntilTurn} 轮后再评估）。`,
      ),
      mute: t(
        locale,
        "Guard alerts muted for this session.",
        "已开启本会话护栏免打扰，可随时在控制台恢复。",
      ),
      unmute: t(
        locale,
        "Guard alerts resumed for this session.",
        "已恢复本会话护栏提醒。",
      ),
      unlock: t(
        locale,
        "Session handoff lock cleared.",
        "已解除本会话交接锁定。",
      ),
      cancel_pending: t(
        locale,
        "Pending refined handoff cancelled.",
        "已取消待执行的精炼交接。",
      ),
    };
    const result: AgentGuardStatus = {
      ...status,
      message: messageByAction[action],
    };
    this.emit(result);
    return result;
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

    // Complete deferred archiving or re-archive a handed-off locked session woken by a stray message.
    if (rec?.handedOff && (rec.pendingArchive || rec.archivedByHandoff)) {
      this.cancelDeferredArchive(agent.id);
      let archivedOk = false;
      try {
        await context.paseo.agents.ref(agent.id).archive();
        archivedOk = true;
      } catch {
        // non-fatal if user already archived or closed the agent
      }
      if (rec.pendingArchive) {
        if (archivedOk) {
          await this.markArchivedByHandoff(agent.id, true);
        }
        await this.setPendingArchive(agent.id, false);
      }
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
      lastTitle: probed.snapshot.title ?? rec?.lastTitle ?? null,
      lastProvider: probed.snapshot.provider ?? rec?.lastProvider ?? null,
      lastCwd: probed.snapshot.cwd ?? rec?.lastCwd ?? null,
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
    const shouldNotifyCritical =
      settings.handoffNotifyOnCritical &&
      status.shouldPrompt &&
      status.level === "critical" &&
      (enteredHigherTier || (!nextRec.notifiedCritical && crossedTier === null)) &&
      Boolean(this.notifications);
    const shouldNotifyWarning =
      settings.handoffNotifyOnWarning &&
      status.shouldPrompt &&
      status.level === "warning" &&
      !nextRec.notifiedWarning &&
      Boolean(this.notifications);

    if (shouldNotifyCritical) {
      nextRec.notifiedCritical = true;
      if (crossedTier !== null) {
        nextRec.lastNotifiedCriticalTier = crossedTier;
      }
    } else if (status.level !== "critical") {
      nextRec.notifiedCritical = false;
      nextRec.lastNotifiedCriticalTier = null;
    }
    if (shouldNotifyWarning) {
      nextRec.notifiedWarning = true;
    } else if (status.level === "ok") {
      nextRec.notifiedWarning = false;
      nextRec.lastTimelineAlertKey = null;
      nextRec.lastTimelineAlertTurn = null;
    }
    this.state.records[agent.id] = nextRec;
    this.saveState(settings.handoffRetentionDays);
    this.emit(status);

    if (shouldNotifyCritical && this.notifications) {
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
    } else if (shouldNotifyWarning && this.notifications) {
      try {
        await this.notifications.send({
          title: t(
            locale,
            `Context guard reminder · ${probed.snapshot.title || "Current session"}`,
            `上下文护栏提醒 · ${probed.snapshot.title || "当前会话"}`,
          ),
          body: t(
            locale,
            `${status.reasons.slice(0, 2).join("; ")}. Consider preparing a relay handoff.`,
            `${status.reasons.slice(0, 2).join("；")}。可在适当时机整理交接。`,
          ),
          key: "context-warning",
          open: { type: "agent", agentId: agent.id },
        });
      } catch {
        // notification failure is non-fatal
      }
    }

    const autoEligible =
      settings.handoffAutoMode === "auto" ||
      (settings.handoffAutoMode === "critical" && status.level === "critical");
    if (
      autoEligible &&
      onAutoHandoffCandidate &&
      status.shouldPrompt &&
      !nextRec.handedOff &&
      !nextRec.pendingHandoff
    ) {
      const isRelayedSession = Boolean(
        nextRec.handoffFrom || (nextRec.chainAnchor?.consecutiveAutoRounds ?? 0) > 0,
      );
      const intervalBlocked =
        isRelayedSession && probed.metrics.turnCount < settings.handoffMinRelayIntervalSteps;
      const autoRounds = nextRec.chainAnchor?.consecutiveAutoRounds ?? 0;
      if (!intervalBlocked) {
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
        } else {
          await onAutoHandoffCandidate(agent.id, status, probed.snapshot);
        }
      }
    }

    // Orbit Android native fallback card (desktop hides it via addTimelineRenderer returning null).
    const postAutoRec = this.state.records[agent.id] ?? nextRec;
    if (
      settings.handoffTimelineGuardAlerts &&
      status.shouldPrompt &&
      (status.level === "warning" || status.level === "critical") &&
      !postAutoRec.muted &&
      !postAutoRec.handedOff &&
      !postAutoRec.pendingHandoff
    ) {
      const alertKey =
        status.level === "critical" ? `critical:${status.criticalTier ?? "base"}` : "warning";
      const cooldownTurns = Math.max(1, settings.guardCooldownTurns);
      const sameAlertInCooldown =
        postAutoRec.lastTimelineAlertKey === alertKey &&
        typeof postAutoRec.lastTimelineAlertTurn === "number" &&
        probed.metrics.turnCount - postAutoRec.lastTimelineAlertTurn < cooldownTurns;

      if (!sameAlertInCooldown) {
        const consoleUrl = buildMobileConsoleHandoffUrl(
          this.getWebConsoleBaseUrl?.() ?? null,
          agent.id,
        );
        const pctLabel =
          probed.metrics.contextWindowMaxTokens > 0
            ? `${probed.metrics.contextPct.toFixed(1)}%`
            : t(locale, "n/a", "未知占比");
        const winLabel =
          probed.metrics.contextWindowMaxTokens > 0
            ? formatCompactTokens(probed.metrics.contextWindowMaxTokens)
            : "?";
        const metricsLine = t(
          locale,
          `Context ${pctLabel} (${formatCompactTokens(probed.metrics.contextTokens)}/${winLabel}) · Total ${formatCompactTokens(probed.metrics.cumulativeTokens)} · Compactions ${probed.metrics.compactionCount} · Turn ${probed.metrics.turnCount}`,
          `水位 ${pctLabel}（${formatCompactTokens(probed.metrics.contextTokens)}/${winLabel}） · 累计 ${formatCompactTokens(probed.metrics.cumulativeTokens)} · 压缩 ${probed.metrics.compactionCount} 次 · 第 ${probed.metrics.turnCount} 轮`,
        );

        const nowMs = Date.now();
        const expiresAt = new Date(nowMs + 72 * 3600_000).toISOString();
        const actions: TimelineCardAction[] =
          status.level === "critical"
            ? [
                {
                  type: "rpc",
                  label: t(locale, "Fast Handoff (0-Token)", "零额度快切开新窗"),
                  method: "handoff.execute",
                  params: { sourceAgentId: agent.id, mode: "fast" },
                  style: "primary",
                  confirmMessage: t(
                    locale,
                    "Context is near the limit. Extract a fast summary to shared memory and open a new window immediately (zero extra LLM tokens).",
                    "上下文已接近上限，将立即快速提取摘要写入共享记忆并创建新窗口（零额外模型额度）。",
                  ),
                },
                {
                  type: "rpc",
                  label: t(locale, "Refined Relay", "精炼交接开新窗"),
                  method: "handoff.execute",
                  params: { sourceAgentId: agent.id, mode: "refine" },
                  style: "secondary",
                  confirmMessage: t(
                    locale,
                    "Ask this session to generate a refined handoff summary, then save it and open a new window.",
                    "将先由当前会话生成精炼交接摘要，完成后自动入库并创建新窗口。",
                  ),
                },
                {
                  type: "rpc",
                  label: t(locale, "Snooze", "暂缓"),
                  method: "guard.action",
                  params: { agentId: agent.id, action: "snooze" },
                  style: "secondary",
                  confirmMessage: t(
                    locale,
                    "Snooze context guard alerts for this session for several turns.",
                    "将暂缓本会话上下文护栏提醒，延后数轮后再评估。",
                  ),
                },
              ]
            : [
                {
                  type: "rpc",
                  label: t(locale, "Refined Relay", "精炼交接开新窗"),
                  method: "handoff.execute",
                  params: { sourceAgentId: agent.id, mode: "refine" },
                  style: "primary",
                  confirmMessage: t(
                    locale,
                    "Ask this session to write a refined summary to shared memory and open a new relay window.",
                    "将让当前会话整理精炼摘要写入共享记忆并自动创建新窗口。",
                  ),
                },
                {
                  type: "rpc",
                  label: t(locale, "Snooze", "暂缓"),
                  method: "guard.action",
                  params: { agentId: agent.id, action: "snooze" },
                  style: "secondary",
                  confirmMessage: t(
                    locale,
                    "Snooze context guard alerts for this session for several turns.",
                    "将暂缓本会话上下文护栏提醒，延后数轮后再评估。",
                  ),
                },
                {
                  type: "rpc",
                  label: t(locale, "Mute Session", "本会话免打扰"),
                  method: "guard.action",
                  params: { agentId: agent.id, action: "mute" },
                  style: "secondary",
                  confirmMessage: t(
                    locale,
                    "Disable further context guard alerts for this session (can be re-enabled anytime in Console).",
                    "将关闭本会话后续上下文护栏提醒（可随时在控制台恢复）。",
                  ),
                },
              ];

        const alertData: GuardAlertTimelineData = {
          severity: status.level === "critical" ? "error" : "warning",
          level: status.level,
          criticalTier: status.criticalTier ?? null,
          agentId: agent.id,
          title:
            status.level === "critical"
              ? t(
                  locale,
                  `Critical context threshold${status.criticalTier ? ` (${status.criticalTier}% tier)` : ""}: hand off now`,
                  `上下文已达危险线${status.criticalTier ? `（${status.criticalTier}% 档）` : ""}：建议立即交接开新窗`,
                )
              : t(
                  locale,
                  "Context guard reminder: consider handing off soon",
                  "上下文护栏提醒：建议适时交接开新窗",
                ),
          summary: metricsLine,
          bullets: status.reasons,
          url: consoleUrl,
          linkLabel: consoleUrl
            ? t(
                locale,
                "Manage handoff / snooze / mute in Mobile Console",
                "在手机控制台整理交接 / 暂缓 / 免打扰",
              )
            : undefined,
          contextPct: probed.metrics.contextPct,
          contextTokens: probed.metrics.contextTokens,
          turnCount: probed.metrics.turnCount,
          at: new Date(nowMs).toISOString(),
          expiresAt,
          actions,
        };

        try {
          await context.paseo.agents.ref(agent.id).timeline.append({
            id: `guard-alert-${agent.id}-${alertKey.replace(/[^a-zA-Z0-9_-]/g, "_")}-t${probed.metrics.turnCount}`,
            type: "plugin",
            kind: GUARD_ALERT_TIMELINE_KIND,
            version: GUARD_ALERT_TIMELINE_VERSION,
            data: alertData as unknown as JsonValue,
          });
          postAutoRec.lastTimelineAlertKey = alertKey;
          postAutoRec.lastTimelineAlertTurn = probed.metrics.turnCount;
          postAutoRec.updatedAt = new Date().toISOString();
          this.state.records[agent.id] = postAutoRec;
          this.saveState(settings.handoffRetentionDays);
        } catch {
          // timeline append failure is non-fatal
        }
      }
    }
  }

  public async onArchiveAfter(agentId: string): Promise<void> {
    this.cancelDeferredArchive(agentId);
    const rec = this.state.records[agentId];
    if (!rec) return;
    if (rec.handedOff && rec.pendingArchive) {
      rec.pendingArchive = false;
      rec.archivedByHandoff = true;
      rec.updatedAt = new Date().toISOString();
      this.state.records[agentId] = rec;
      const settings = await this.getSettings();
      this.saveState(settings.handoffRetentionDays);
    }
    if (rec.pendingHandoff) {
      await this.setPendingHandoff(agentId, null);
    }
  }

  /**
   * Appends an on-demand guard/handoff action card to the session timeline (for example,
   * triggered by the memory_studio_guard_status native agent tool on mobile Orbit clients).
   * Does not mutate cooldown tracking keys and never executes handoffs or archives directly.
   */
  public async emitOnDemandActionCard(
    paseo: PaseoApi,
    agentId: string,
    status: AgentGuardStatus,
  ): Promise<{
    cardAppended: boolean;
    data: GuardAlertTimelineData | null;
    deepLink: string | null;
  }> {
    const settings = await this.getSettings();
    const locale: StudioLocale = settings.locale ?? "en";
    const consoleUrl = buildMobileConsoleHandoffUrl(
      this.getWebConsoleBaseUrl?.() ?? null,
      agentId,
    );
    const nowMs = Date.now();
    const expiresAt = new Date(nowMs + 72 * 3600_000).toISOString();
    const m = status.metrics;
    const summary = m
      ? (() => {
          const pctLabel =
            m.contextWindowMaxTokens > 0
              ? `${m.contextPct.toFixed(1)}%`
              : t(locale, "n/a", "未知占比");
          const winLabel =
            m.contextWindowMaxTokens > 0 ? formatCompactTokens(m.contextWindowMaxTokens) : "?";
          return t(
            locale,
            `Context ${pctLabel} (${formatCompactTokens(m.contextTokens)}/${winLabel}) · Total ${formatCompactTokens(m.cumulativeTokens)} · Compactions ${m.compactionCount} · Turn ${m.turnCount}`,
            `水位 ${pctLabel}（${formatCompactTokens(m.contextTokens)}/${winLabel}） · 累计 ${formatCompactTokens(m.cumulativeTokens)} · 压缩 ${m.compactionCount} 次 · 第 ${m.turnCount} 轮`,
          );
        })()
      : t(
          locale,
          "No usage metrics sampled yet for this session.",
          "当前会话暂未采集到用量快照。",
        );

    let alertData: GuardAlertTimelineData;
    let deepLink: string | null = null;

    if (status.handedOff) {
      const targetId = status.latestTarget?.agentId ?? status.handedOff.toAgentId;
      const targetTitle = status.latestTarget?.title ?? status.handedOff.toTitle;
      const targetRound = status.latestTarget?.relayRound ?? status.handedOff.relayRound;
      const serverId = await resolveHostServerId(paseo);
      deepLink = buildAgentDeepLink(serverId, targetId);
      const openLatestLabel = t(locale, "Open Latest Session", "打开最新接力会话");
      const actions: TimelineCardAction[] = [];
      if (deepLink) {
        actions.push({
          type: "link",
          label: openLatestLabel,
          url: deepLink,
          style: "primary",
        });
      }
      actions.push({
        type: "rpc",
        label: t(locale, "Unlock Session", "解除交接锁定"),
        method: "guard.action",
        params: { agentId, action: "unlock" },
        style: deepLink ? "secondary" : "primary",
        confirmMessage: t(
          locale,
          "Clear the handoff lock on this session so it can accept new edits or be handed off again.",
          "将解除本会话的交接锁定，恢复正常对话与后续交接能力。",
        ),
      });

      alertData = {
        severity: "info",
        level: "ok",
        criticalTier: status.criticalTier ?? null,
        agentId,
        title: t(
          locale,
          `Session locked · Relayed to Round ${targetRound} (${targetTitle})`,
          `会话已锁定 · 已接力至第 ${targetRound} 轮（${targetTitle}）`,
        ),
        summary,
        bullets: status.reasons.length > 0 ? status.reasons : undefined,
        url: deepLink ?? consoleUrl,
        linkLabel: deepLink
          ? openLatestLabel
          : consoleUrl
            ? t(locale, "Manage in Mobile Console", "在手机控制台查看")
            : undefined,
        contextPct: m?.contextPct ?? null,
        contextTokens: m?.contextTokens ?? null,
        turnCount: m?.turnCount ?? null,
        at: new Date(nowMs).toISOString(),
        expiresAt,
        onDemand: true,
        actions,
      };
    } else {
      const severity: GuardAlertTimelineData["severity"] =
        status.level === "critical" ? "error" : status.level === "warning" ? "warning" : "info";
      const actions: TimelineCardAction[] =
        status.level === "critical"
          ? [
              {
                type: "rpc",
                label: t(locale, "Fast Handoff (0-Token)", "零额度快切开新窗"),
                method: "handoff.execute",
                params: { sourceAgentId: agentId, mode: "fast" },
                style: "primary",
                confirmMessage: t(
                  locale,
                  "Context is near the limit. Extract a fast summary to shared memory and open a new window immediately (zero extra LLM tokens).",
                  "上下文已接近上限，将立即快速提取摘要写入共享记忆并创建新窗口（零额外模型额度）。",
                ),
              },
              {
                type: "rpc",
                label: t(locale, "Refined Relay", "精炼交接开新窗"),
                method: "handoff.execute",
                params: { sourceAgentId: agentId, mode: "refine" },
                style: "secondary",
                confirmMessage: t(
                  locale,
                  "Ask this session to generate a refined handoff summary, then save it and open a new window.",
                  "将先由当前会话生成精炼交接摘要，完成后自动入库并创建新窗口。",
                ),
              },
              {
                type: "rpc",
                label: t(locale, "Snooze", "暂缓"),
                method: "guard.action",
                params: { agentId, action: "snooze" },
                style: "secondary",
                confirmMessage: t(
                  locale,
                  "Snooze context guard alerts for this session for several turns.",
                  "将暂缓本会话上下文护栏提醒，延后数轮后再评估。",
                ),
              },
            ]
          : [
              {
                type: "rpc",
                label: t(locale, "Refined Relay", "精炼交接开新窗"),
                method: "handoff.execute",
                params: { sourceAgentId: agentId, mode: "refine" },
                style: "primary",
                confirmMessage: t(
                  locale,
                  "Ask this session to write a refined summary to shared memory and open a new relay window.",
                  "将让当前会话整理精炼摘要写入共享记忆并自动创建新窗口。",
                ),
              },
              {
                type: "rpc",
                label: t(locale, "Fast Handoff (0-Token)", "零额度快切开新窗"),
                method: "handoff.execute",
                params: { sourceAgentId: agentId, mode: "fast" },
                style: "secondary",
                confirmMessage: t(
                  locale,
                  "Extract a fast summary to shared memory and open a new window immediately (zero extra LLM tokens).",
                  "将立即快速提取摘要写入共享记忆并创建新窗口（零额外模型额度）。",
                ),
              },
              status.muted
                ? {
                    type: "rpc",
                    label: t(locale, "Resume Alerts", "恢复护栏提醒"),
                    method: "guard.action",
                    params: { agentId, action: "unmute" },
                    style: "secondary",
                    confirmMessage: t(
                      locale,
                      "Re-enable context guard alerts for this session.",
                      "将恢复本会话后续上下文护栏提醒。",
                    ),
                  }
                : {
                    type: "rpc",
                    label: t(locale, "Snooze", "暂缓"),
                    method: "guard.action",
                    params: { agentId, action: "snooze" },
                    style: "secondary",
                    confirmMessage: t(
                      locale,
                      "Snooze context guard alerts for this session for several turns.",
                      "将暂缓本会话上下文护栏提醒，延后数轮后再评估。",
                    ),
                  },
            ];

      const title =
        status.level === "critical"
          ? t(
              locale,
              `Critical context status${status.criticalTier ? ` (${status.criticalTier}% tier)` : ""}: hand off now`,
              `上下文已达危险线${status.criticalTier ? `（${status.criticalTier}% 档）` : ""}：建议立即交接开新窗`,
            )
          : status.level === "warning"
            ? t(
                locale,
                "Context guard status: consider handing off soon",
                "上下文护栏状态：建议适时交接开新窗",
              )
            : t(
                locale,
                "Memory Studio status & quick handoff",
                "Memory Studio 水位状态与快捷交接",
              );

      const cardLevel: GuardAlertTimelineData["level"] =
        status.level === "critical"
          ? "critical"
          : status.level === "warning"
            ? "warning"
            : "ok";
      alertData = {
        severity,
        level: cardLevel,
        criticalTier: status.criticalTier ?? null,
        agentId,
        title,
        summary,
        bullets: status.reasons.length > 0 ? status.reasons : undefined,
        url: consoleUrl,
        linkLabel: consoleUrl
          ? t(
              locale,
              "Manage handoff / snooze / mute in Mobile Console",
              "在手机控制台整理交接 / 暂缓 / 免打扰",
            )
          : undefined,
        contextPct: m?.contextPct ?? null,
        contextTokens: m?.contextTokens ?? null,
        turnCount: m?.turnCount ?? null,
        at: new Date(nowMs).toISOString(),
        expiresAt,
        onDemand: true,
        actions,
      };
    }

    try {
      await paseo.agents.ref(agentId).timeline.append({
        id: `guard-card-${agentId}-${nowMs}`,
        type: "plugin",
        kind: GUARD_ALERT_TIMELINE_KIND,
        version: GUARD_ALERT_TIMELINE_VERSION,
        data: alertData as unknown as JsonValue,
      });
      return { cardAppended: true, data: alertData, deepLink };
    } catch {
      return { cardAppended: false, data: alertData, deepLink };
    }
  }
}
