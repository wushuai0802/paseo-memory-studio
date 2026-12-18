import { hostname } from "node:os";
import type { MemoryItem } from "../../shared/contracts.js";
import {
  BUILTIN_WRITABLE_STORES,
  detectSecretPattern,
  type MemoryStore,
  type WritableStore,
} from "../../shared/workspace-map.js";
import type { MemoryCredentials } from "../credentials.js";
import {
  isProtectedMemoryItem,
  type ConsolidationCandidatesResult,
  type MemoryStorageProvider,
  type StorageHealthSnapshot,
  type StorageWriteResult,
} from "./types.js";

function authHeaders(apiKey: string): Record<string, string> {
  return {
    "X-API-Key": apiKey,
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

function asString(val: unknown): string | null {
  return typeof val === "string" && val.length > 0 ? val : null;
}

function asNumber(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

function normalizeMemoryRow(raw: unknown, fallbackStore?: string | null): MemoryItem | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const mem = (obj.memory && typeof obj.memory === "object"
    ? obj.memory
    : obj) as Record<string, unknown>;

  const contentHash = asString(mem.content_hash);
  const content = typeof mem.content === "string" ? mem.content : null;
  if (!contentHash || content === null) return null;

  const meta =
    mem.metadata && typeof mem.metadata === "object"
      ? (mem.metadata as Record<string, unknown>)
      : {};

  const tags = Array.isArray(mem.tags)
    ? mem.tags.filter((t): t is string => typeof t === "string")
    : [];

  return {
    contentHash,
    content,
    tags,
    memoryType: asString(mem.memory_type),
    store: asString(mem.store) ?? asString(meta.store) ?? fallbackStore ?? null,
    similarityScore: asNumber(obj.similarity_score),
    qualityScore: asNumber(mem.quality_score) ?? asNumber(meta.quality_score),
    createdAtIso: asString(mem.created_at_iso),
    updatedAtIso: asString(mem.updated_at_iso),
  };
}

async function fetchJson(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<{ status: number; ok: boolean; data: unknown; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    text = await res.text();
  } finally {
    clearTimeout(timer);
  }
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return { status: res.status, ok: res.ok, data, text };
}

export class SelfHostedMemoryStorageProvider implements MemoryStorageProvider {
  readonly mode = "self-hosted" as const;
  readonly label: string;
  private readonly creds: MemoryCredentials | null;
  private readonly defaultTimeoutMs: number;

  constructor(creds: MemoryCredentials | null, defaultTimeoutMs = 4000) {
    this.creds = creds;
    this.defaultTimeoutMs = defaultTimeoutMs;
    this.label = creds ? `self-hosted:${creds.source}` : "self-hosted:unconfigured";
  }

  private requireCreds(): MemoryCredentials {
    if (!this.creds) {
      throw new Error(
        "Self-hosted mode requires MCP_MEMORY_API_KEY and a valid endpoint URL.",
      );
    }
    return this.creds;
  }

  async getHealth(timeoutMs = 3500): Promise<StorageHealthSnapshot> {
    if (!this.creds) {
      return {
        ok: false,
        storageMode: "self-hosted",
        version: null,
        status: "unconfigured",
        totalMemories: null,
        databaseSizeMb: null,
        consolidationRunning: null,
        nextWeekly: null,
        endpoint: null,
        credentialSource: "none",
        latencyMs: 0,
        error:
          "Self-hosted endpoint or MCP_MEMORY_API_KEY is not configured on the daemon host.",
      };
    }

    const started = Date.now();
    try {
      const [detailRes, consRes] = await Promise.all([
        fetchJson(
          `${this.creds.endpoint}/api/health/detailed`,
          { method: "GET", headers: authHeaders(this.creds.apiKey) },
          timeoutMs,
        ),
        fetchJson(
          `${this.creds.endpoint}/api/consolidation/status`,
          { method: "GET", headers: authHeaders(this.creds.apiKey) },
          timeoutMs,
        ).catch(() => null),
      ]);

      const latencyMs = Date.now() - started;
      if (!detailRes.ok) {
        return {
          ok: false,
          storageMode: "self-hosted",
          version: null,
          status: `HTTP ${detailRes.status}`,
          totalMemories: null,
          databaseSizeMb: null,
          consolidationRunning: null,
          nextWeekly: null,
          endpoint: this.creds.endpoint,
          credentialSource: this.creds.source,
          latencyMs,
          error: `Health endpoint returned HTTP ${detailRes.status}`,
        };
      }

      const detail = (detailRes.data ?? {}) as Record<string, unknown>;
      const stats = (detail.statistics ?? {}) as Record<string, unknown>;
      const cons = (consRes?.ok ? consRes.data : {}) as Record<string, unknown>;

      return {
        ok: detail.status === "healthy",
        storageMode: "self-hosted",
        version: asString(detail.version),
        status: asString(detail.status) ?? "unknown",
        totalMemories: asNumber(stats.total_memories),
        databaseSizeMb: asNumber(stats.database_size_mb),
        consolidationRunning: typeof cons.running === "boolean" ? cons.running : null,
        nextWeekly: asString(cons.next_weekly),
        endpoint: this.creds.endpoint,
        credentialSource: this.creds.source,
        latencyMs,
        error: null,
      };
    } catch (err) {
      return {
        ok: false,
        storageMode: "self-hosted",
        version: null,
        status: "unreachable",
        totalMemories: null,
        databaseSizeMb: null,
        consolidationRunning: null,
        nextWeekly: null,
        endpoint: this.creds.endpoint,
        credentialSource: this.creds.source,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message : "Health request failed",
      };
    }
  }

  async searchSemantic(input: {
    query: string;
    store: MemoryStore;
    nResults: number;
    timeoutMs?: number;
  }): Promise<MemoryItem[]> {
    const creds = this.requireCreds();
    const timeoutMs = input.timeoutMs ?? this.defaultTimeoutMs;
    const fallbackStore = input.store === "all" ? null : input.store;
    const res = await fetchJson(
      `${creds.endpoint}/api/search`,
      {
        method: "POST",
        headers: authHeaders(creds.apiKey),
        body: JSON.stringify({
          query: input.query,
          n_results: input.nResults,
          store: input.store,
          include_superseded: false,
        }),
      },
      timeoutMs,
    );
    if (!res.ok) {
      throw new Error(`Search failed (HTTP ${res.status})`);
    }
    const obj = (res.data ?? {}) as Record<string, unknown>;
    const rows = Array.isArray(obj.results) ? obj.results : [];
    return rows
      .map((r) => normalizeMemoryRow(r, fallbackStore))
      .filter((item): item is MemoryItem => item !== null);
  }

  async searchByTags(input: {
    tags: string[];
    matchAll?: boolean;
    store: MemoryStore;
    limit?: number;
    timeoutMs?: number;
  }): Promise<MemoryItem[]> {
    const creds = this.requireCreds();
    const timeoutMs = input.timeoutMs ?? this.defaultTimeoutMs;
    const fallbackStore = input.store === "all" ? null : input.store;
    const res = await fetchJson(
      `${creds.endpoint}/api/search/by-tag`,
      {
        method: "POST",
        headers: authHeaders(creds.apiKey),
        body: JSON.stringify({
          tags: input.tags,
          match_all: Boolean(input.matchAll),
          store: input.store,
          limit: input.limit ?? 12,
        }),
      },
      timeoutMs,
    );
    if (!res.ok) {
      throw new Error(`Tag search failed (HTTP ${res.status})`);
    }
    const obj = (res.data ?? {}) as Record<string, unknown>;
    const rows = Array.isArray(obj.results) ? obj.results : [];
    return rows
      .map((r) => normalizeMemoryRow(r, fallbackStore))
      .filter((item): item is MemoryItem => item !== null);
  }

  async listMemoriesPage(input: {
    store: MemoryStore;
    page?: number;
    pageSize?: number;
    tags?: string[];
    tagMatch?: "any" | "all";
    memoryType?: string;
    timeoutMs?: number;
  }): Promise<{ items: MemoryItem[]; total: number; hasMore: boolean }> {
    const creds = this.requireCreds();
    const timeoutMs = input.timeoutMs ?? Math.max(this.defaultTimeoutMs, 4500);
    const page = Math.max(input.page ?? 1, 1);
    const pageSize = Math.min(Math.max(input.pageSize ?? 20, 1), 100);
    const fallbackStore = input.store === "all" ? null : input.store;
    const params = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
      store: input.store,
    });
    if (input.tags && input.tags.length > 0) {
      params.set("tag", input.tags.join(","));
      params.set("tag_match", input.tagMatch ?? "any");
    }
    if (input.memoryType) {
      params.set("memory_type", input.memoryType);
    }
    const res = await fetchJson(
      `${creds.endpoint}/api/memories?${params.toString()}`,
      { method: "GET", headers: authHeaders(creds.apiKey) },
      timeoutMs,
    );
    if (!res.ok) {
      throw new Error(`List memories failed (HTTP ${res.status})`);
    }
    const obj = (res.data ?? {}) as Record<string, unknown>;
    const rows = Array.isArray(obj.memories) ? obj.memories : [];
    const items = rows
      .map((r) => normalizeMemoryRow(r, fallbackStore))
      .filter((item): item is MemoryItem => item !== null);
    return {
      items,
      total: typeof obj.total === "number" ? obj.total : items.length,
      hasMore: Boolean(obj.has_more),
    };
  }

  async listRecentMemories(input: {
    store: MemoryStore;
    limit?: number;
    timeoutMs?: number;
  }): Promise<MemoryItem[]> {
    const page = await this.listMemoriesPage({
      store: input.store,
      page: 1,
      pageSize: Math.min(Math.max(input.limit ?? 10, 1), 50),
      timeoutMs: input.timeoutMs,
    });
    return page.items;
  }

  async getMemoryByHash(input: {
    contentHash: string;
    store?: MemoryStore;
    timeoutMs?: number;
  }): Promise<MemoryItem | null> {
    const creds = this.requireCreds();
    const store = input.store ?? "all";
    const res = await fetchJson(
      `${creds.endpoint}/api/memories/${encodeURIComponent(input.contentHash)}?store=${encodeURIComponent(store)}`,
      { method: "GET", headers: authHeaders(creds.apiKey) },
      input.timeoutMs ?? this.defaultTimeoutMs,
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`Get memory failed (HTTP ${res.status})`);
    }
    return normalizeMemoryRow(res.data, store === "all" ? null : store);
  }

  async storeMemory(input: {
    content: string;
    store: WritableStore;
    memoryType: string;
    tags: string[];
    metadata?: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<StorageWriteResult> {
    const secretHit = detectSecretPattern(input.content);
    if (secretHit) {
      return {
        ok: false,
        contentHash: null,
        message: `Blocked write: potential credential detected (${secretHit}).`,
        secretLabel: secretHit,
      };
    }

    const creds = this.requireCreds();
    const res = await fetchJson(
      `${creds.endpoint}/api/memories`,
      {
        method: "POST",
        headers: authHeaders(creds.apiKey),
        body: JSON.stringify({
          content: input.content,
          store: input.store,
          memory_type: input.memoryType,
          tags: input.tags,
          metadata: {
            client_host: hostname(),
            ...(input.metadata ?? { source: "paseo-memory-studio" }),
          },
        }),
      },
      input.timeoutMs ?? 6000,
    );

    const data = (res.data ?? {}) as Record<string, unknown>;
    if (res.ok && data.success === true) {
      return {
        ok: true,
        contentHash: asString(data.content_hash),
        message: asString(data.message) ?? "Stored successfully",
      };
    }
    const detailMsg =
      typeof data.detail === "string"
        ? data.detail
        : asString(data.message) ?? `Store failed (HTTP ${res.status})`;
    return {
      ok: false,
      contentHash: asString(data.content_hash),
      message: detailMsg,
    };
  }

  async updateMemory(input: {
    contentHash: string;
    content: string;
    store?: WritableStore;
    tags?: string[];
    memoryType?: string;
    metadata?: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<StorageWriteResult> {
    const secretHit = detectSecretPattern(input.content);
    if (secretHit) {
      return {
        ok: false,
        contentHash: null,
        message: `Blocked update: potential credential detected (${secretHit}).`,
        secretLabel: secretHit,
      };
    }

    const creds = this.requireCreds();
    const payload: Record<string, unknown> = { content: input.content };
    if (input.tags !== undefined) payload.tags = input.tags;
    if (input.memoryType !== undefined) payload.memory_type = input.memoryType;
    if (input.metadata !== undefined) {
      payload.metadata = { client_host: hostname(), ...input.metadata };
    }
    const timeoutMs = input.timeoutMs ?? 6000;

    const candidates: WritableStore[] = input.store
      ? [input.store]
      : ["default", ...BUILTIN_WRITABLE_STORES.filter((s) => s !== "default")];

    let lastStatus = 0;
    let lastMessage = "Memory hash not found";

    for (const store of candidates) {
      const res = await fetchJson(
        `${creds.endpoint}/api/memories/${encodeURIComponent(input.contentHash)}?store=${encodeURIComponent(store)}`,
        {
          method: "PUT",
          headers: authHeaders(creds.apiKey),
          body: JSON.stringify(payload),
        },
        timeoutMs,
      );
      lastStatus = res.status;
      const data = (res.data ?? {}) as Record<string, unknown>;
      if (res.ok && data.success === true) {
        return {
          ok: true,
          contentHash: asString(data.content_hash) ?? input.contentHash,
          message: asString(data.message) ?? `Updated (store=${store})`,
        };
      }
      lastMessage =
        typeof data.detail === "string"
          ? data.detail
          : asString(data.message) ?? `Update failed (HTTP ${res.status})`;
      if (res.status !== 404) {
        break;
      }
    }

    return {
      ok: false,
      contentHash: null,
      message: lastStatus ? `${lastMessage} (HTTP ${lastStatus})` : lastMessage,
    };
  }

  async archiveMemory(input: {
    contentHash: string;
    store: WritableStore;
    timeoutMs?: number;
  }): Promise<{ ok: boolean; message: string }> {
    const creds = this.requireCreds();
    const timeoutMs = input.timeoutMs ?? 5000;
    const existing = await this.getMemoryByHash({
      contentHash: input.contentHash,
      store: input.store,
      timeoutMs,
    });
    if (!existing) {
      return {
        ok: false,
        message: `Memory #${input.contentHash.slice(0, 8)} not found in store="${input.store}"`,
      };
    }

    const protectedReason = isProtectedMemoryItem(existing);
    if (protectedReason) {
      return {
        ok: false,
        message: `Archive blocked: item has ${protectedReason}.`,
      };
    }

    const res = await fetchJson(
      `${creds.endpoint}/api/memories/${encodeURIComponent(input.contentHash)}?store=${encodeURIComponent(input.store)}`,
      { method: "DELETE", headers: authHeaders(creds.apiKey) },
      timeoutMs,
    );
    const data = (res.data ?? {}) as Record<string, unknown>;
    if (res.ok && data.success !== false) {
      return {
        ok: true,
        message: `Archived #${input.contentHash.slice(0, 8)} (store=${input.store})`,
      };
    }
    const detail =
      typeof data.detail === "string"
        ? data.detail
        : asString(data.message) ?? `Archive failed (HTTP ${res.status})`;
    return { ok: false, message: detail };
  }

  async listConsolidationCandidates(input: {
    store: WritableStore;
    minAgeDays?: number;
    limit?: number;
    batch?: number;
    order?: "oldest" | "newest";
    timeoutMs?: number;
  }): Promise<ConsolidationCandidatesResult> {
    const minAgeDays = input.minAgeDays ?? 14;
    const limit = Math.min(Math.max(input.limit ?? 15, 1), 20);
    const timeoutMs = input.timeoutMs ?? 12000;
    const order = input.order === "newest" ? "newest" : "oldest";
    const cutoffMs = Date.now() - minAgeDays * 86_400_000;

    const metaRes = await this.listMemoriesPage({
      store: input.store,
      page: 1,
      pageSize: 1,
      timeoutMs,
    });

    const effectiveTotal = metaRes.total > 0 ? metaRes.total : metaRes.items.length;
    if (effectiveTotal === 0) {
      return {
        items: [],
        total: 0,
        batch: 1,
        totalBatches: 1,
        scanned: 0,
        protectedSkipped: 0,
      };
    }

    const pageSize = effectiveTotal <= 20 ? 20 : Math.min(Math.max(limit, 10), 20);
    const totalBatches = Math.max(1, Math.ceil(effectiveTotal / pageSize));
    const batch = Math.min(Math.max(Math.trunc(input.batch ?? 1), 1), totalBatches);
    const targetPage = order === "oldest" ? Math.max(1, totalBatches - (batch - 1)) : batch;

    const pageRes = await this.listMemoriesPage({
      store: input.store,
      page: targetPage,
      pageSize,
      timeoutMs,
    });

    const candidates: MemoryItem[] = [];
    let scanned = 0;
    let protectedSkipped = 0;

    for (const item of pageRes.items) {
      scanned += 1;
      const prot = isProtectedMemoryItem(item);
      if (prot || (item.qualityScore !== null && item.qualityScore >= 0.8)) {
        protectedSkipped += 1;
        continue;
      }
      if (minAgeDays > 0 && item.createdAtIso) {
        const ts = Date.parse(item.createdAtIso);
        if (Number.isFinite(ts) && ts > cutoffMs) {
          continue;
        }
      }
      candidates.push(item);
    }

    candidates.sort((a, b) => {
      const ta = a.createdAtIso ? Date.parse(a.createdAtIso) : Number.MAX_SAFE_INTEGER;
      const tb = b.createdAtIso ? Date.parse(b.createdAtIso) : Number.MAX_SAFE_INTEGER;
      return order === "oldest" ? ta - tb : tb - ta;
    });

    return {
      items: candidates.slice(0, limit),
      total: effectiveTotal,
      batch,
      totalBatches,
      scanned,
      protectedSkipped,
    };
  }
}
