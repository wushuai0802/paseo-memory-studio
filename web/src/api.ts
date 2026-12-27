import type {
  AnalyzeThoughtResponse,
  AuditEntry,
  AuthStatusResponse,
  BotsResponse,
  ConsolidationCandidatesResponse,
  GlossaryTopic,
  GuardActionType,
  GuardAgentsResponse,
  GuardStatusApiResponse,
  GuideAnswerResult,
  HandoffExecuteResponse,
  HandoffMode,
  HandoffOptionsResponse,
  HandoffStartMode,
  MemoryItem,
  MemoryProjectRegistry,
  ProjectPreviewResponse,
  ProjectRegistryEntry,
  QuotaRadarSnapshotResponse,
  ResolvedScopeResponse,
  StatusResponse,
  ThoughtIntent,
  TriageDraft,
  WebLocale,
  WorkspaceInsightsBundle,
} from "./types";

export class ApiRequestError extends Error {
  status: number;
  canStageDraft: boolean;

  constructor(message: string, status: number, canStageDraft = false) {
    super(message);
    this.status = status;
    this.canStageDraft = canStageDraft;
  }
}

async function requestJson<T>(
  url: string,
  init?: RequestInit & { mutating?: boolean },
): Promise<T> {
  const headers = new Headers(init?.headers ?? {});
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (init?.mutating) {
    headers.set("X-Memory-Studio", "1");
  }
  const resp = await fetch(url, {
    credentials: "same-origin",
    ...init,
    headers,
  });
  const text = await resp.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }
  if (!resp.ok) {
    const errMsg =
      typeof data.error === "string"
        ? data.error
        : typeof data.message === "string"
          ? data.message
          : `Request failed (${resp.status})`;
    throw new ApiRequestError(errMsg, resp.status, Boolean(data.canStageDraft));
  }
  return data as T;
}

export const api = {
  getAuthStatus(): Promise<AuthStatusResponse> {
    return requestJson<AuthStatusResponse>("/api/auth/status");
  },

  loginWithToken(token: string): Promise<{ ok: boolean; authenticated: boolean }> {
    return requestJson<{ ok: boolean; authenticated: boolean }>("/api/auth/login", {
      method: "POST",
      mutating: true,
      body: JSON.stringify({ token }),
    });
  },

  logout(): Promise<{ ok: boolean }> {
    return requestJson<{ ok: boolean }>("/api/auth/logout", {
      method: "POST",
      mutating: true,
      body: JSON.stringify({}),
    });
  },

  getStatus(): Promise<StatusResponse> {
    return requestJson<StatusResponse>("/api/status");
  },

  getRegistry(): Promise<{ registry: MemoryProjectRegistry; registrySource: string }> {
    return requestJson<{ registry: MemoryProjectRegistry; registrySource: string }>("/api/registry");
  },

  getProjects(): Promise<{ projects: ProjectRegistryEntry[]; registrySource: string }> {
    return requestJson<{ projects: ProjectRegistryEntry[]; registrySource: string }>("/api/projects");
  },

  upsertProject(input: {
    label: string;
    projectSlug?: string;
    store: string;
    pathPatterns?: string[];
    workspacePath?: string;
    legacyTags?: string[];
  }): Promise<{ ok: boolean; entry: ProjectRegistryEntry; registry: MemoryProjectRegistry }> {
    return requestJson("/api/projects", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(input),
    });
  },

  deleteProject(slug: string): Promise<{ ok: boolean; registry: MemoryProjectRegistry }> {
    return requestJson(`/api/projects/${encodeURIComponent(slug)}`, {
      method: "DELETE",
      mutating: true,
    });
  },

  getInsights(refresh = false, locale?: WebLocale): Promise<WorkspaceInsightsBundle> {
    const qs = new URLSearchParams();
    if (refresh) qs.set("refresh", "1");
    if (locale) qs.set("lang", locale);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson<WorkspaceInsightsBundle>(`/api/insights${suffix}`);
  },

  getBots(): Promise<BotsResponse> {
    return requestJson<BotsResponse>("/api/bots");
  },

  getDrafts(): Promise<{ drafts: TriageDraft[] }> {
    return requestJson<{ drafts: TriageDraft[] }>("/api/drafts");
  },

  createDraft(payload: {
    text: string;
    projectSlug?: string | null;
    projectLabel?: string;
    store?: string;
    intent?: ThoughtIntent;
    steps?: string[];
    targetBotId?: string | null;
    targetBotName?: string | null;
    extraNote?: string;
    locale?: WebLocale;
  }): Promise<{ ok: boolean; draft: TriageDraft }> {
    return requestJson("/api/drafts", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(payload),
    });
  },

  deleteDraft(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/drafts/${encodeURIComponent(id)}`, {
      method: "DELETE",
      mutating: true,
    });
  },

  dispatchToBot(payload: {
    text: string;
    mode: "direct" | "draft";
    botId?: string | null;
    projectSlug?: string | null;
    store?: string;
    intent?: ThoughtIntent;
    steps?: string[];
    draftId?: string;
    extraNote?: string;
    locale?: WebLocale;
  }): Promise<{
    ok: boolean;
    mode: "direct" | "draft";
    agentId?: string;
    workspaceId?: string;
    botId?: string;
    botName?: string;
    title?: string;
    draft: TriageDraft;
  }> {
    return requestJson("/api/bots/dispatch", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(payload),
    });
  },

  analyzeThought(text: string, locale?: WebLocale): Promise<AnalyzeThoughtResponse> {
    return requestJson("/api/analyze-thought", {
      method: "POST",
      mutating: true,
      body: JSON.stringify({ text, locale }),
    });
  },

  resolveCwd(cwd: string): Promise<ResolvedScopeResponse> {
    return requestJson("/api/resolve-cwd", {
      method: "POST",
      mutating: true,
      body: JSON.stringify({ cwd }),
    });
  },

  getGlossary(locale?: WebLocale): Promise<{ topics: GlossaryTopic[]; locale: WebLocale }> {
    const qs = locale ? `?lang=${encodeURIComponent(locale)}` : "";
    return requestJson<{ topics: GlossaryTopic[]; locale: WebLocale }>(`/api/glossary${qs}`);
  },

  askGuide(payload: {
    question?: string;
    topicId?: string;
    totalMemories?: number;
    locale?: WebLocale;
  }): Promise<GuideAnswerResult> {
    return requestJson("/api/ask-guide", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(payload),
    });
  },

  getProjectPreview(params: {
    slug?: string;
    cwd?: string;
    query?: string;
    refresh?: boolean;
    locale?: WebLocale;
  }): Promise<ProjectPreviewResponse> {
    const qs = new URLSearchParams();
    if (params.slug) qs.set("slug", params.slug);
    if (params.cwd) qs.set("cwd", params.cwd);
    if (params.query) qs.set("query", params.query);
    if (params.refresh) qs.set("refresh", "1");
    if (params.locale) qs.set("lang", params.locale);
    return requestJson(`/api/project-preview?${qs.toString()}`);
  },

  getNotes(
    status: "open" | "done" | "all",
    store = "all",
  ): Promise<{ items: MemoryItem[]; total: number }> {
    const qs = new URLSearchParams({ status, store });
    return requestJson(`/api/notes?${qs.toString()}`);
  },

  createNote(payload: {
    content: string;
    store: string;
    projectSlug?: string | null;
    extraTags?: string[];
  }): Promise<{ ok: boolean; contentHash?: string | null; message: string }> {
    return requestJson("/api/notes", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(payload),
    });
  },

  toggleNote(
    contentHash: string,
    payload: { store?: string; targetStatus: "open" | "done" },
  ): Promise<{ ok: boolean; contentHash?: string | null; message: string }> {
    return requestJson(`/api/notes/${encodeURIComponent(contentHash)}/toggle`, {
      method: "POST",
      mutating: true,
      body: JSON.stringify(payload),
    });
  },

  getPreferences(): Promise<{ items: MemoryItem[] }> {
    return requestJson("/api/preferences");
  },

  savePreference(content: string): Promise<{ ok: boolean; contentHash?: string | null; message: string }> {
    return requestJson("/api/preferences", {
      method: "POST",
      mutating: true,
      body: JSON.stringify({ content }),
    });
  },

  getMistakes(store = "all"): Promise<{ items: MemoryItem[] }> {
    return requestJson(`/api/mistakes?store=${encodeURIComponent(store)}`);
  },

  searchMemories(payload: {
    query?: string;
    tags?: string[];
    matchAll?: boolean;
    store?: string;
    mode?: "semantic" | "tags";
    limit?: number;
  }): Promise<{ items: MemoryItem[]; total: number; store: string }> {
    return requestJson("/api/search", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(payload),
    });
  },

  saveMemory(payload: {
    content: string;
    store: string;
    kind?: "memory" | "mistake" | "handoff" | "note" | "preference";
    memoryType?: string;
    tags?: string[];
  }): Promise<{ ok: boolean; contentHash?: string | null; message: string }> {
    return requestJson("/api/memories", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(payload),
    });
  },

  getCandidates(params: {
    store: string;
    minAgeDays?: number;
    limit?: number;
    batch?: number;
    order?: "oldest" | "newest";
  }): Promise<ConsolidationCandidatesResponse> {
    const qs = new URLSearchParams({
      store: params.store,
      minAgeDays: String(params.minAgeDays ?? 14),
      limit: String(params.limit ?? 15),
      batch: String(params.batch ?? 1),
      order: params.order ?? "oldest",
    });
    return requestJson(`/api/candidates?${qs.toString()}`);
  },

  archiveMemory(
    contentHash: string,
    store: string,
  ): Promise<{ ok: boolean; message: string }> {
    return requestJson(`/api/memories/${encodeURIComponent(contentHash)}/archive`, {
      method: "POST",
      mutating: true,
      body: JSON.stringify({ store, confirm: true }),
    });
  },

  promoteMemory(
    contentHash: string,
    sourceStore: string,
    targetStore: string,
  ): Promise<{ ok: boolean; contentHash?: string | null; message: string }> {
    return requestJson(`/api/memories/${encodeURIComponent(contentHash)}/promote`, {
      method: "POST",
      mutating: true,
      body: JSON.stringify({ sourceStore, targetStore }),
    });
  },

  getAudit(params?: {
    limit?: number;
    source?: string;
    action?: string;
  }): Promise<{ events: AuditEntry[] }> {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set("limit", String(params.limit));
    if (params?.source) qs.set("source", params.source);
    if (params?.action) qs.set("action", params.action);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson(`/api/audit${suffix}`);
  },

  getGuardAgents(): Promise<GuardAgentsResponse> {
    return requestJson<GuardAgentsResponse>("/api/guard/agents");
  },

  getGuardStatus(agentId: string, refresh = false): Promise<GuardStatusApiResponse> {
    const qs = new URLSearchParams({ agentId });
    if (refresh) qs.set("refresh", "1");
    return requestJson<GuardStatusApiResponse>(`/api/guard/status?${qs.toString()}`);
  },

  applyGuardAction(input: {
    agentId: string;
    action: GuardActionType;
    snoozeTurns?: number;
  }): Promise<{ ok: boolean; status: GuardStatusApiResponse["status"] }> {
    return requestJson("/api/guard/action", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(input),
    });
  },

  getHandoffOptions(agentId: string): Promise<HandoffOptionsResponse> {
    const qs = new URLSearchParams({ agentId });
    return requestJson<HandoffOptionsResponse>(`/api/handoff/options?${qs.toString()}`);
  },

  executeHandoff(input: {
    sourceAgentId: string;
    mode: HandoffMode;
    startMode?: HandoffStartMode;
    title: string;
    targetProvider?: string;
    slot?: string;
    store?: string;
    archiveSource?: boolean;
    force?: boolean;
    resetChain?: boolean;
  }): Promise<HandoffExecuteResponse> {
    return requestJson<HandoffExecuteResponse>("/api/handoff/execute", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(input),
    });
  },

  getRadar(locale?: WebLocale): Promise<QuotaRadarSnapshotResponse> {
    const qs = locale ? `?lang=${encodeURIComponent(locale)}` : "";
    return requestJson<QuotaRadarSnapshotResponse>(`/api/radar${qs}`);
  },

  publishRadar(input: {
    entries?: Array<{ provider: string; confidence?: string; summary: string }>;
    content?: string;
    expiresAtIso?: string;
    ttlHours?: number;
    locale?: WebLocale;
  }): Promise<{
    ok: boolean;
    contentHash: string | null;
    message: string;
    radar: QuotaRadarSnapshotResponse;
  }> {
    return requestJson("/api/radar", {
      method: "POST",
      mutating: true,
      body: JSON.stringify(input),
    });
  },

  clearRadar(
    mode: "all" | "expired" = "all",
    locale?: WebLocale,
  ): Promise<{
    ok: boolean;
    archivedCount: number;
    errors: string[];
    radar: QuotaRadarSnapshotResponse;
  }> {
    return requestJson("/api/radar/clear", {
      method: "POST",
      mutating: true,
      body: JSON.stringify({ mode, locale }),
    });
  },
};
