export type StorageMode = "local" | "self-hosted" | "cloud";
export type WebLocale = "en" | "zh-CN";
export type FontDensity = "compact" | "comfortable" | "large";
export type MainView = "hub" | "projects" | "habits" | "cleanup";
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
