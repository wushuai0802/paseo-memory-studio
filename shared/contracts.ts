import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { isValidQueryStore, isValidWritableStore } from "./workspace-map.js";

export const WritableStoreSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isValidWritableStore, "Store must be lowercase alphanumeric/hyphens and not 'all'");

export const QueryStoreSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isValidQueryStore, "Store must be 'all' or lowercase alphanumeric/hyphens");

export const StorageModeSchema = z.enum(["local", "self-hosted", "cloud"]);
export type StorageMode = z.infer<typeof StorageModeSchema>;

export const LocaleSchema = z.enum(["en", "zh-CN"]);

export const memoryStudioSettingsSchema = z.object({
  // Storage & Routing
  storageMode: StorageModeSchema.default("local"),
  selfHostedEndpoint: z.string().default(""),
  allowToolCredentialProbe: z.boolean().default(false),
  projectRegistryPath: z.string().default(""),
  cloudEndpoint: z.string().default(""),
  // Context Injection
  injectOnOpen: z.boolean().default(true),
  injectClaude: z.boolean().default(true),
  injectCodex: z.boolean().default(true),
  injectAntigravity: z.boolean().default(true),
  maxInjectChars: z.number().int().min(400).max(4000).default(1800),
  injectTimeoutMs: z.number().int().min(500).max(8000).default(2500),
  defaultStore: QueryStoreSchema.default("all"),
  agentToolsEnabled: z.boolean().default(true),
  // Context Guard & Handoff
  handoffGuardEnabled: z.boolean().default(true),
  guardContextPctThreshold: z.number().int().min(20).max(90).default(45),
  guardContextTokensThreshold: z.number().int().min(0).max(600000).default(0),
  guardCompactionThreshold: z.number().int().min(0).max(10).default(1),
  guardCumulativeTokensThreshold: z.number().int().min(0).max(100000000).default(25000000),
  guardTurnCountThreshold: z.number().int().min(0).max(200).default(40),
  guardCooldownTurns: z.number().int().min(3).max(50).default(10),
  guardEscalationPct: z.number().int().min(5).max(50).default(15),
  guardEscalationTokens: z.number().int().min(20000).max(300000).default(100000),
  guardCriticalPct: z.number().int().min(35).max(98).default(80),
  guardCriticalTokens: z.number().int().min(0).max(900000).default(0),
  guardCriticalTiers: z
    .array(z.number().int().min(35).max(99))
    .min(1)
    .max(5)
    .default([80, 88, 93]),
  handoffAutoMode: z.enum(["ask", "critical", "auto"]).default("ask"),
  handoffMaxAutoRelayRounds: z.number().int().min(1).max(30).default(12),
  handoffMinRelayIntervalSteps: z.number().int().min(1).max(20).default(3),
  handoffAutoStandbyOnSoftStop: z.boolean().default(false),
  handoffTimelineGuardAlerts: z.boolean().default(true),
  handoffNotifyOnWarning: z.boolean().default(false),
  handoffArchiveSourceDefault: z.boolean().default(true),
  handoffNotifyOnCritical: z.boolean().default(true),
  handoffRetentionDays: z.number().int().min(1).max(365).default(30),
  handoffMaxArchiveFiles: z.number().int().min(5).max(500).default(50),
  // Web Studio & Optional Integrations
  webConsoleEnabled: z.boolean().default(true),
  webConsolePort: z.number().int().min(1024).max(65535).default(6768),
  webConsoleBindPrivateNet: z.boolean().default(false),
  enableBotsIntegration: z.boolean().default(false),
  enableQuotaRadarUsageSource: z.boolean().default(false),
  locale: LocaleSchema.default("en"),
});

export type MemoryStudioSettingsValues = z.infer<typeof memoryStudioSettingsSchema>;

export const memoryStudioSettings = defineSettings({
  id: "general",
  scope: "host",
  version: 1,
  schema: memoryStudioSettingsSchema,
  migrate: (values) => {
    const raw =
      values && typeof values === "object" && !Array.isArray(values)
        ? { ...(values as Record<string, unknown>) }
        : {};
    return memoryStudioSettingsSchema.parse(raw);
  },
});

export const MemoryItemSchema = z.object({
  contentHash: z.string(),
  content: z.string(),
  tags: z.array(z.string()),
  memoryType: z.string().nullable(),
  store: z.string().nullable(),
  similarityScore: z.number().nullable(),
  qualityScore: z.number().nullable(),
  createdAtIso: z.string().nullable(),
  updatedAtIso: z.string().nullable(),
});

export type MemoryItem = z.infer<typeof MemoryItemSchema>;

export const WorkspaceScopeSchema = z.object({
  store: WritableStoreSchema,
  projectSlug: z.string(),
  projectTag: z.string(),
  legacyTags: z.array(z.string()),
  slotPrefix: z.string(),
  label: z.string(),
  sensitiveBlocked: z.boolean().default(false),
  sensitiveReason: z.string().nullable().default(null),
  matchedRule: z.string().default("default"),
});

export const memoryHealthRpc = defineRpc({
  name: "memory.health",
  input: z.object({}).strict(),
  output: z.object({
    ok: z.boolean(),
    storageMode: StorageModeSchema,
    version: z.string().nullable(),
    status: z.string(),
    totalMemories: z.number().nullable(),
    databaseSizeMb: z.number().nullable(),
    consolidationRunning: z.boolean().nullable(),
    nextWeekly: z.string().nullable(),
    endpoint: z.string().nullable(),
    credentialSource: z.string(),
    latencyMs: z.number(),
    error: z.string().nullable(),
  }),
});

export const memorySearchRpc = defineRpc({
  name: "memory.search",
  input: z.object({
    query: z.string().optional(),
    tags: z.array(z.string()).optional(),
    matchAll: z.boolean().optional(),
    store: QueryStoreSchema.default("all"),
    limit: z.number().int().min(1).max(50).default(12),
    mode: z.enum(["semantic", "tags"]).default("semantic"),
  }),
  output: z.object({
    items: z.array(MemoryItemSchema),
    total: z.number(),
    store: QueryStoreSchema,
    latencyMs: z.number(),
    error: z.string().nullable().optional(),
  }),
});

export const memoryContextRpc = defineRpc({
  name: "memory.context",
  input: z.object({
    cwd: z.string().optional(),
    query: z.string().optional(),
    limit: z.number().int().min(1).max(12).optional(),
  }),
  output: z.object({
    scope: WorkspaceScopeSchema,
    openNotes: z.array(MemoryItemSchema).default([]),
    canonicalItems: z.array(MemoryItemSchema),
    preferenceItems: z.array(MemoryItemSchema).default([]),
    mistakeItems: z.array(MemoryItemSchema),
    recentItems: z.array(MemoryItemSchema),
    quotaRadarItems: z.array(MemoryItemSchema).default([]),
    summaryMarkdown: z.string(),
    latencyMs: z.number(),
    error: z.string().nullable().optional(),
  }),
});

export const memoryStoreRpc = defineRpc({
  name: "memory.store",
  input: z.object({
    content: z.string().trim().min(1).max(16000),
    store: WritableStoreSchema,
    memoryType: z.string().trim().min(1).default("handoff"),
    tags: z.array(z.string().trim().min(1)).default([]),
    slot: z.string().trim().optional(),
    kind: z.enum(["memory", "handoff", "mistake", "note", "preference"]).default("handoff"),
    sourceCwd: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    contentHash: z.string().nullable(),
    message: z.string(),
  }),
});

export const memoryUpdateRpc = defineRpc({
  name: "memory.update",
  input: z.object({
    contentHash: z.string().trim().min(8),
    content: z.string().trim().min(1).max(16000),
    store: WritableStoreSchema.optional(),
    tags: z.array(z.string().trim().min(1)).optional(),
    memoryType: z.string().trim().min(1).optional(),
    sourceCwd: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    contentHash: z.string().nullable(),
    message: z.string(),
  }),
});

export const memoryResolveScopeRpc = defineRpc({
  name: "memory.resolve-scope",
  input: z.object({
    cwd: z.string().optional(),
  }),
  output: z.object({
    scope: WorkspaceScopeSchema,
    registrySource: z.string(),
  }),
});

export const memoryArchiveRpc = defineRpc({
  name: "memory.archive",
  input: z.object({
    contentHash: z.string().trim().min(8),
    store: WritableStoreSchema,
    confirm: z.literal(true),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
  }),
});

export const memoryCandidatesRpc = defineRpc({
  name: "memory.candidates",
  input: z.object({
    store: WritableStoreSchema.default("default"),
    minAgeDays: z.number().int().min(0).max(365).default(14),
    limit: z.number().int().min(1).max(50).default(25),
  }),
  output: z.object({
    items: z.array(MemoryItemSchema),
    scanned: z.number(),
    protectedSkipped: z.number(),
    store: WritableStoreSchema,
    error: z.string().nullable().optional(),
  }),
});

export const memoryWebInfoRpc = defineRpc({
  name: "memory.web-info",
  input: z.object({}).strict(),
  output: z.object({
    enabled: z.boolean(),
    running: z.boolean(),
    port: z.number().int(),
    localUrl: z.string().nullable(),
    privateNetUrl: z.string().nullable(),
    privateNetInterface: z.string().nullable().optional(),
    privateNetAuthRequired: z.boolean().optional(),
    bindAddresses: z.array(z.string()),
    storageMode: StorageModeSchema,
    lastError: z.string().nullable(),
  }),
});

export const memoryWebTokenRpc = defineRpc({
  name: "memory.web-token",
  input: z.object({}).strict(),
  output: z.object({
    token: z.string(),
    maskedToken: z.string(),
    createdAtIso: z.string(),
    privateNetUnlockUrl: z.string().nullable(),
  }),
});

export const memoryWebTokenRotateRpc = defineRpc({
  name: "memory.web-token-rotate",
  input: z.object({}).strict(),
  output: z.object({
    token: z.string(),
    maskedToken: z.string(),
    createdAtIso: z.string(),
    privateNetUnlockUrl: z.string().nullable(),
    sessionsRevoked: z.number().int().min(0),
  }),
});

export const MEMORY_PANEL_PARAMS_SCHEMA = z.object({
  query: z.string().optional(),
  tab: z.enum(["search", "store"]).optional(),
  store: QueryStoreSchema.optional(),
});

export type MemoryPanelParams = z.infer<typeof MEMORY_PANEL_PARAMS_SCHEMA>;

// Context Guard & Handoff Contracts

export const GuardLevelSchema = z.enum(["ok", "warning", "critical", "locked"]);
export type GuardLevel = z.infer<typeof GuardLevelSchema>;

export const HandoffModeSchema = z.enum(["refine", "fast"]);
export type HandoffMode = z.infer<typeof HandoffModeSchema>;

export const HandoffStartModeSchema = z.enum(["auto", "standby", "continue"]);
export type HandoffStartMode = z.infer<typeof HandoffStartModeSchema>;

export const ResolvedStartModeSchema = z.enum(["standby", "continue"]);
export type ResolvedStartMode = z.infer<typeof ResolvedStartModeSchema>;

export const HandoffAutoModeSchema = z.enum(["ask", "critical", "auto"]);
export type HandoffAutoMode = z.infer<typeof HandoffAutoModeSchema>;

export const HandoffChainAnchorSchema = z.object({
  chainId: z.string(),
  originRequest: z.string(),
  pinnedConstraints: z.array(z.string()).default([]),
  consecutiveAutoRounds: z.number().int().min(0).default(0),
  anchorTitle: z.string().optional(),
  roleCharter: z.string().optional(),
});
export type HandoffChainAnchor = z.infer<typeof HandoffChainAnchorSchema>;

export const HandoffTargetRefSchema = z.object({
  agentId: z.string(),
  title: z.string(),
  relayRound: z.number().int().min(1),
});
export type HandoffTargetRef = z.infer<typeof HandoffTargetRefSchema>;

export const HandoffLinkInfoSchema = z.object({
  toAgentId: z.string(),
  toTitle: z.string(),
  relayRound: z.number().int().min(1),
  mode: HandoffModeSchema,
  memoryHash: z.string().nullable(),
  archivePath: z.string().nullable(),
  handedOffAt: z.string(),
  startMode: ResolvedStartModeSchema.optional(),
  chainId: z.string().optional(),
});
export type HandoffLinkInfo = z.infer<typeof HandoffLinkInfoSchema>;

export const PendingHandoffSchema = z.object({
  title: z.string(),
  targetProvider: z.string().nullable(),
  slot: z.string(),
  store: WritableStoreSchema,
  archiveSource: z.boolean(),
  relayRound: z.number().int().min(1),
  startedAt: z.string(),
  startMode: HandoffStartModeSchema.optional(),
  autoTriggered: z.boolean().optional(),
  resetChain: z.boolean().optional(),
});
export type PendingHandoff = z.infer<typeof PendingHandoffSchema>;

export const UsageMetricsSnapshotSchema = z.object({
  provider: z.string(),
  model: z.string().nullable(),
  source: z.enum(["paseo", "claude-tail", "timeline-only", "mixed"]),
  contextTokens: z.number().int().min(0),
  contextWindowMaxTokens: z.number().int().min(0),
  contextPct: z.number().min(0),
  cumulativeTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  totalCostUsd: z.number().nullable(),
  compactionCount: z.number().int().min(0),
  turnCount: z.number().int().min(0),
  sampledAt: z.string(),
});
export type UsageMetricsSnapshot = z.infer<typeof UsageMetricsSnapshotSchema>;

export const AgentGuardStatusSchema = z.object({
  agentId: z.string(),
  enabled: z.boolean(),
  level: GuardLevelSchema,
  shouldPrompt: z.boolean(),
  muted: z.boolean(),
  snoozedUntilTurn: z.number().int().min(0).nullable(),
  reasons: z.array(z.string()),
  metrics: UsageMetricsSnapshotSchema.nullable(),
  pendingHandoff: PendingHandoffSchema.nullable(),
  handedOff: HandoffLinkInfoSchema.nullable(),
  lastError: z.string().nullable(),
  criticalTier: z.number().int().nullable().optional(),
  pendingArchive: z.boolean().optional(),
  chainAnchor: HandoffChainAnchorSchema.nullable().optional(),
  latestTarget: HandoffTargetRefSchema.nullable().optional(),
  message: z.string().optional(),
});
export type AgentGuardStatus = z.infer<typeof AgentGuardStatusSchema>;

export const guardStatusRpc = defineRpc({
  name: "guard.status",
  input: z.object({
    agentId: z.string().trim().min(1),
    refresh: z.boolean().optional(),
  }),
  output: AgentGuardStatusSchema,
});

export const guardSubscribe = defineSubscription({
  name: "guard.subscribe",
  input: z.object({
    agentId: z.string().trim().min(1),
  }),
  event: AgentGuardStatusSchema,
});

export const guardActionRpc = defineRpc({
  name: "guard.action",
  input: z.object({
    agentId: z.string().trim().min(1),
    action: z.enum(["snooze", "mute", "unmute", "unlock", "cancel_pending"]),
    snoozeTurns: z.number().int().min(1).max(100).optional(),
  }),
  output: AgentGuardStatusSchema,
});

export const HandoffProviderOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  isCurrent: z.boolean(),
});
export type HandoffProviderOption = z.infer<typeof HandoffProviderOptionSchema>;

export const handoffOptionsRpc = defineRpc({
  name: "handoff.options",
  input: z.object({
    agentId: z.string().trim().min(1),
  }),
  output: z.object({
    agentId: z.string(),
    currentTitle: z.string(),
    suggestedTitle: z.string(),
    nextRelayRound: z.number().int().min(1),
    currentProvider: z.string(),
    cwd: z.string(),
    workspaceId: z.string().nullable(),
    scope: WorkspaceScopeSchema,
    suggestedSlot: z.string(),
    archiveSourceDefault: z.boolean(),
    providers: z.array(HandoffProviderOptionSchema),
    suggestedStartMode: ResolvedStartModeSchema.optional(),
    pendingDecisionReason: z.string().nullable().optional(),
    chainAnchor: HandoffChainAnchorSchema.nullable().optional(),
  }),
});

export const handoffExecuteRpc = defineRpc({
  name: "handoff.execute",
  input: z.object({
    sourceAgentId: z.string().trim().min(1),
    mode: HandoffModeSchema.default("refine"),
    title: z.string().trim().optional(),
    targetProvider: z.string().trim().optional(),
    slot: z.string().trim().optional(),
    store: WritableStoreSchema.optional(),
    archiveSource: z.boolean().optional(),
    force: z.boolean().optional(),
    startMode: HandoffStartModeSchema.optional(),
    resetChain: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    stage: z.enum(["queued_refine", "completed", "already_handed_off", "error"]),
    newAgentId: z.string().nullable(),
    newTitle: z.string().nullable(),
    relayRound: z.number().int().min(1).nullable(),
    memoryHash: z.string().nullable(),
    archivePath: z.string().nullable(),
    sourceArchived: z.boolean(),
    message: z.string(),
    resolvedStartMode: ResolvedStartModeSchema.optional(),
    archiveDeferred: z.boolean().optional(),
    modelFallbackUsed: z.boolean().optional(),
    newAgentDeepLink: z.string().nullable().optional(),
    deepLinkLabel: z.string().optional(),
    anchorTitle: z.string().nullable().optional(),
    hasRoleCharter: z.boolean().optional(),
  }),
});

export const TimelineCardLinkActionSchema = z.object({
  type: z.literal("link"),
  label: z.string().min(1).max(32),
  url: z.string().min(1),
  style: z.enum(["primary", "secondary"]).optional(),
  expiresAt: z.string().optional(),
});

export const TimelineCardRpcActionSchema = z.object({
  type: z.literal("rpc"),
  label: z.string().min(1).max(32),
  method: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/),
  params: z.record(z.string(), z.unknown()).optional(),
  confirmMessage: z.string().optional(),
  style: z.enum(["primary", "secondary"]).optional(),
  expiresAt: z.string().optional(),
});

export const TimelineCardActionSchema = z.discriminatedUnion("type", [
  TimelineCardLinkActionSchema,
  TimelineCardRpcActionSchema,
]);
export type TimelineCardAction = z.infer<typeof TimelineCardActionSchema>;

export const HANDOFF_TIMELINE_KIND = "memory-studio-handoff";
export const HANDOFF_TIMELINE_VERSION = 1;

export const HandoffTimelineDataSchema = z.object({
  direction: z.enum(["outgoing", "incoming"]),
  relayRound: z.number().int().min(1),
  mode: HandoffModeSchema,
  peerAgentId: z.string(),
  peerTitle: z.string(),
  store: z.string(),
  slot: z.string().nullable(),
  memoryHash: z.string().nullable(),
  archivePath: z.string().nullable(),
  at: z.string(),
  startMode: ResolvedStartModeSchema.optional(),
  // Optional Orbit Android fallback card fields (backward compatible)
  title: z.string().optional(),
  summary: z.string().optional(),
  bullets: z.array(z.string()).optional(),
  deepLink: z.string().optional(),
  linkLabel: z.string().optional(),
  webUrl: z.string().nullable().optional(),
  severity: z.enum(["info", "warning", "error"]).optional(),
  actions: z.array(TimelineCardActionSchema).optional(),
  expiresAt: z.string().optional(),
});
export type HandoffTimelineData = z.infer<typeof HandoffTimelineDataSchema>;

export const GUARD_ALERT_TIMELINE_KIND = "guard-alert";
export const GUARD_ALERT_TIMELINE_VERSION = 1;

export const GuardAlertTimelineDataSchema = z.object({
  severity: z.enum(["info", "warning", "error"]),
  level: z.enum(["ok", "warning", "critical"]),
  criticalTier: z.number().nullable().optional(),
  agentId: z.string(),
  title: z.string(),
  summary: z.string(),
  bullets: z.array(z.string()).optional(),
  url: z.string().nullable().optional(),
  linkLabel: z.string().optional(),
  contextPct: z.number().nullable().optional(),
  contextTokens: z.number().nullable().optional(),
  turnCount: z.number().nullable().optional(),
  at: z.string(),
  actions: z.array(TimelineCardActionSchema).optional(),
  expiresAt: z.string().optional(),
  onDemand: z.boolean().optional(),
});
export type GuardAlertTimelineData = z.infer<typeof GuardAlertTimelineDataSchema>;
