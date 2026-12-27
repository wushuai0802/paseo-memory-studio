export type StorageMode = "local" | "self-hosted" | "cloud";
export type WebLocale = "en" | "zh-CN";
export type FontDensity = "compact" | "comfortable" | "large";
export type MainView = "hub" | "projects" | "habits" | "cleanup" | "handoff";
export type ThoughtIntent = "todo" | "habit" | "mistake" | "baseline" | "progress";

export interface MemoryItem {
  contentHash: string;
  content: string;
  tags: string[];
  memoryType: string | null;
  store: string | null;
  similarityScore: number | null;
  qualityScore: number | null;
  createdAtIso: string | null;
  updatedAtIso: string | null;
}

export interface StatusResponse {
  health: {
    ok: boolean;
    storageMode: StorageMode;
    version: string | null;
    status: string;
    totalMemories: number | null;
    databaseSizeMb: number | null;
    consolidationRunning: boolean | null;
    nextWeekly: string | null;
    latencyMs: number;
    error: string | null;
  };
  webInfo: {
    enabled: boolean;
    running: boolean;
    port: number;
    localUrl: string | null;
    privateNetUrl: string | null;
    privateNetInterface?: string | null;
    privateNetAuthRequired?: boolean;
    bindAddresses: string[];
    storageMode: StorageMode;
    lastError: string | null;
  };
  locale: WebLocale;
  botsEnabled: boolean;
  pluginVersion: string;
}

export interface AuthStatusResponse {
  authenticated: boolean;
  authRequired: boolean;
  isLoopback: boolean;
  locale: WebLocale;
  pluginVersion: string;
}

export interface ProjectRegistryEntry {
  projectSlug: string;
  label: string;
  store: string;
  slotPrefix: string;
  pathPatterns: string[];
  legacyTags: string[];
}

export interface MemoryProjectRegistry {
  version: number;
  updatedAt: string;
  projects: ProjectRegistryEntry[];
  sensitivePathPatterns: string[];
  lowSignalExact: string[];
}

export interface WorkspaceMemoryScope {
  store: string;
  projectSlug: string;
  projectTag: string;
  legacyTags: string[];
  slotPrefix: string;
  label: string;
  sensitiveBlocked: boolean;
  sensitiveReason: string | null;
  matchedRule: string;
}

export interface ResolvedScopeResponse {
  scope: WorkspaceMemoryScope;
  registrySource: string;
}

export interface BotRosterEntry {
  id: string;
  name: string;
  title: string;
  description: string;
  provider: string;
  model: string | null;
  pinned: boolean;
  contactBots: string;
  chatWorkspace: "background" | "visible";
}

export interface BotsResponse {
  enabled: boolean;
  available: boolean;
  teamName: string;
  leadId: string | null;
  paseoConnected: boolean;
  bots: BotRosterEntry[];
}

export interface AnalyzedThought {
  rawText: string;
  secretWarning: string | null;
  redactedPreview: string;
  intent: ThoughtIntent;
  intentLabel: string;
  projectSlug: string | null;
  projectTitle: string;
  store: string;
  kind: "note" | "preference" | "mistake" | "memory";
  memoryType: string;
  tags: string[];
  qualityScore: number;
  why: string;
  suggestedTitle: string;
}

export interface BotRecommendation {
  primaryBot: BotRosterEntry | null;
  delegateBot: BotRosterEntry | null;
  secondaryBot: BotRosterEntry | null;
  reason: string;
  whyHoldFormalWrite: string;
}

export interface AnalyzeThoughtResponse {
  analysis: AnalyzedThought;
  steps: string[];
  botRecommendation: BotRecommendation;
}

export interface TriageDraft {
  id: string;
  text: string;
  projectSlug: string | null;
  projectLabel: string;
  store: string;
  intent: ThoughtIntent;
  steps: string[];
  targetBotId: string | null;
  targetBotName: string | null;
  extraNote: string;
  status: "draft" | "dispatched" | "saved_memory";
  dispatchedAgentId: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface GlossaryFollowUp {
  q: string;
  a: string;
}

export interface GlossaryTopic {
  id: string;
  term: string;
  plainName: string;
  oneLiner: string;
  detail: string;
  realExample: string;
  keywords: string[];
  followUps: GlossaryFollowUp[];
}

export interface GuideAnswerResult {
  matchedTopicId: string;
  plainName: string;
  answer: string;
  example: string;
  followUps: GlossaryFollowUp[];
  suggestedBot: { id: string; name: string; title: string } | null;
}

export interface AuditEntry {
  ts: string;
  source: string;
  action: string;
  store: string | null;
  projectSlug: string | null;
  host: string;
  status: "ok" | "blocked" | "skipped" | "error";
  detail: string;
}

export interface ProjectPulse {
  slug: string;
  label: string;
  store: string;
  workspace: string;
  openTodoCount: number;
  recentCount: number;
  lastUpdatedIso: string | null;
  latestSummary: string | null;
  hasCanonical: boolean;
  mistakeCount: number;
  status: "active" | "pending" | "idle" | "missing_baseline";
}

export interface WorkspaceSuggestion {
  id: string;
  kind: "todo" | "handoff_next" | "habit" | "cleanup" | "baseline";
  priority: "high" | "medium" | "low";
  title: string;
  detail: string;
  projectSlug: string | null;
  store: string;
  actionLabel: string;
  actionType: "open_project" | "open_habits" | "open_cleanup" | "create_todo" | "copy_prompt";
  payload?: Record<string, unknown>;
}

export interface WorkspaceInsightsBundle {
  generatedAtIso: string;
  latencyMs: number;
  degradedStores: string[];
  stats: {
    totalMemories: number;
    storeTotals: Record<string, number>;
    openTodoCount: number;
    doneTodoCount: number;
    habitCount: number;
    mistakeCount: number;
    recent7dInjects: number;
    recent7dWrites: number;
  };
  projectPulse: ProjectPulse[];
  suggestions: WorkspaceSuggestion[];
  recentMistakes: MemoryItem[];
  digestMarkdown: string;
  aiCoachPrompt: string;
}

export interface WorkspaceContextBundle {
  scope: WorkspaceMemoryScope;
  openNotes: MemoryItem[];
  canonicalItems: MemoryItem[];
  preferenceItems: MemoryItem[];
  mistakeItems: MemoryItem[];
  recentItems: MemoryItem[];
  summaryMarkdown: string;
  systemPromptBlock: string;
  latencyMs: number;
}

export interface ProjectPreviewResponse {
  projectSlug: string;
  projectLabel: string;
  bundle: WorkspaceContextBundle;
}

export interface ConsolidationCandidatesResponse {
  items: MemoryItem[];
  total: number;
  batch: number;
  totalBatches: number;
  scanned: number;
  protectedSkipped: number;
  store: string;
}

export type GuardLevel = "ok" | "warning" | "critical" | "locked";
export type HandoffMode = "refine" | "fast";
export type HandoffStartMode = "auto" | "standby" | "continue";
export type ResolvedStartMode = "standby" | "continue";
export type GuardActionType = "snooze" | "mute" | "unmute" | "unlock" | "cancel_pending";

export interface UsageMetricsSnapshot {
  provider: string;
  model: string | null;
  source: "paseo" | "claude-tail" | "timeline-only" | "mixed";
  contextTokens: number;
  contextWindowMaxTokens: number;
  contextPct: number;
  cumulativeTokens: number;
  outputTokens: number;
  totalCostUsd: number | null;
  compactionCount: number;
  turnCount: number;
  sampledAt: string;
}

export interface HandoffLinkInfo {
  toAgentId: string;
  toTitle: string;
  relayRound: number;
  mode: HandoffMode;
  memoryHash: string | null;
  archivePath: string | null;
  handedOffAt: string;
  startMode?: ResolvedStartMode;
  chainId?: string;
}

export interface HandoffTargetRef {
  agentId: string;
  title: string;
  relayRound: number;
}

export interface HandoffChainAnchor {
  chainId: string;
  originRequest: string;
  pinnedConstraints: string[];
  consecutiveAutoRounds: number;
  anchorTitle?: string;
  roleCharter?: string;
}

export interface PendingHandoffInfo {
  title: string;
  targetProvider: string | null;
  slot: string;
  store: string;
  archiveSource: boolean;
  relayRound: number;
  startedAt: string;
  startMode?: HandoffStartMode;
  autoTriggered?: boolean;
  resetChain?: boolean;
}

export interface AgentGuardStatus {
  agentId: string;
  enabled: boolean;
  level: GuardLevel;
  shouldPrompt: boolean;
  muted: boolean;
  snoozedUntilTurn: number | null;
  reasons: string[];
  metrics: UsageMetricsSnapshot | null;
  pendingHandoff: PendingHandoffInfo | null;
  handedOff: HandoffLinkInfo | null;
  lastError: string | null;
  criticalTier?: number | null;
  pendingArchive?: boolean;
  chainAnchor?: HandoffChainAnchor | null;
  latestTarget?: HandoffTargetRef | null;
}

export interface GuardAgentSummaryItem {
  agentId: string;
  title: string;
  provider: string | null;
  cwd: string | null;
  updatedAt: string;
  liveStatus: string | null;
  status: AgentGuardStatus;
  deepLink: string | null;
  latestTargetDeepLink: string | null;
}

export interface GuardAgentsResponse {
  agents: GuardAgentSummaryItem[];
  serverId: string | null;
  paseoConnected: boolean;
}

export interface GuardStatusApiResponse {
  status: AgentGuardStatus;
  serverId: string | null;
  agentDeepLink: string | null;
  handedOffDeepLink: string | null;
  latestTargetDeepLink: string | null;
  recordMeta: {
    title: string | null;
    provider: string | null;
    cwd: string | null;
  };
  paseoConnected: boolean;
}

export interface HandoffProviderOption {
  value: string;
  label: string;
  provider: string;
  model: string | null;
  isCurrent: boolean;
}

export interface HandoffOptionsResponse {
  agentId: string;
  currentTitle: string;
  suggestedTitle: string;
  nextRelayRound: number;
  currentProvider: string;
  cwd: string;
  workspaceId: string | null;
  scope: WorkspaceMemoryScope;
  suggestedSlot: string;
  archiveSourceDefault: boolean;
  providers: HandoffProviderOption[];
  suggestedStartMode?: ResolvedStartMode;
  pendingDecisionReason?: string | null;
  chainAnchor?: HandoffChainAnchor | null;
  serverId: string | null;
  sourceAgentDeepLink: string | null;
}

export interface HandoffExecuteResponse {
  ok: boolean;
  stage: "queued_refine" | "completed" | "already_handed_off" | "error";
  newAgentId: string | null;
  newTitle: string | null;
  relayRound: number | null;
  memoryHash: string | null;
  archivePath: string | null;
  sourceArchived: boolean;
  message: string;
  resolvedStartMode?: ResolvedStartMode;
  archiveDeferred?: boolean;
  modelFallbackUsed?: boolean;
  anchorTitle?: string | null;
  hasRoleCharter?: boolean;
  serverId: string | null;
  newAgentDeepLink: string | null;
}

export interface QuotaRadarEntryDetail {
  id: string;
  providerLabel: string;
  confidence: string;
  confidenceKey: "official" | "cross_checked" | "unverified" | "advisory";
  summary: string;
  label: string;
  value: string;
  tone: "default" | "ok" | "warning" | "danger";
  expiresIso: string;
  updatedIso: string | null;
}

export interface QuotaRadarHistoryItem {
  contentHash: string;
  content: string;
  updatedAtIso: string | null;
  expiresIso: string | null;
  expired: boolean;
  isActive: boolean;
}

export interface QuotaRadarSnapshotResponse {
  active: MemoryItem | null;
  details: QuotaRadarEntryDetail[];
  expiresIso: string | null;
  updatedIso: string | null;
  expired: boolean;
  injectionPreview: string;
  usageSourceEnabled: boolean;
  usagePreview: {
    planLabel: string;
    details: QuotaRadarEntryDetail[];
  };
  recentItems: QuotaRadarHistoryItem[];
}
