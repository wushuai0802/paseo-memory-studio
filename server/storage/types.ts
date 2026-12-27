import type { MemoryItem, StorageMode } from "../../shared/contracts.js";
import { isQuotaRadarItem, QUOTA_RADAR_SLOT } from "../../shared/quota-radar.js";
import type { MemoryStore, WritableStore } from "../../shared/workspace-map.js";

export const PROTECTED_ARCHIVE_TAGS = new Set([
  "canonical",
  "mistake-note",
  "pending-note",
  "user-preference",
]);

export function isProtectedMemoryItem(
  item: Pick<MemoryItem, "tags"> & { memoryType?: string | null },
): string | null {
  if (item.memoryType?.toLowerCase() === "consolidation-run") {
    return "consolidation-run log";
  }
  const isRadar = isQuotaRadarItem(item);
  for (const rawTag of item.tags) {
    const tag = rawTag.toLowerCase();
    if (tag === "consolidation-run") {
      return "consolidation-run tag";
    }
    if (PROTECTED_ARCHIVE_TAGS.has(tag)) {
      if (isRadar && tag === "pending-note") {
        continue;
      }
      return `protected tag (${rawTag})`;
    }
    if (tag.startsWith("slot:")) {
      if (tag === QUOTA_RADAR_SLOT || isRadar) {
        continue;
      }
      return `canonical slot (${rawTag})`;
    }
  }
  return null;
}

export interface StorageHealthSnapshot {
  ok: boolean;
  storageMode: StorageMode;
  version: string | null;
  status: string;
  totalMemories: number | null;
  databaseSizeMb: number | null;
  consolidationRunning: boolean | null;
  nextWeekly: string | null;
  endpoint: string | null;
  credentialSource: string;
  latencyMs: number;
  error: string | null;
}

export interface StorageWriteResult {
  ok: boolean;
  contentHash: string | null;
  message: string;
  secretLabel?: string;
}

export interface ConsolidationCandidatesResult {
  items: MemoryItem[];
  total: number;
  batch: number;
  totalBatches: number;
  scanned: number;
  protectedSkipped: number;
}

export interface MemoryStorageProvider {
  readonly mode: StorageMode;
  readonly label: string;
  getHealth(timeoutMs?: number): Promise<StorageHealthSnapshot>;
  searchSemantic(input: {
    query: string;
    store: MemoryStore;
    nResults: number;
    timeoutMs?: number;
  }): Promise<MemoryItem[]>;
  searchByTags(input: {
    tags: string[];
    matchAll?: boolean;
    store: MemoryStore;
    limit?: number;
    timeoutMs?: number;
  }): Promise<MemoryItem[]>;
  listMemoriesPage(input: {
    store: MemoryStore;
    page?: number;
    pageSize?: number;
    tags?: string[];
    tagMatch?: "any" | "all";
    memoryType?: string;
    timeoutMs?: number;
  }): Promise<{ items: MemoryItem[]; total: number; hasMore: boolean }>;
  listRecentMemories(input: {
    store: MemoryStore;
    limit?: number;
    timeoutMs?: number;
  }): Promise<MemoryItem[]>;
  getMemoryByHash(input: {
    contentHash: string;
    store?: MemoryStore;
    timeoutMs?: number;
  }): Promise<MemoryItem | null>;
  storeMemory(input: {
    content: string;
    store: WritableStore;
    memoryType: string;
    tags: string[];
    metadata?: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<StorageWriteResult>;
  updateMemory(input: {
    contentHash: string;
    content: string;
    store?: WritableStore;
    tags?: string[];
    memoryType?: string;
    metadata?: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<StorageWriteResult>;
  archiveMemory(input: {
    contentHash: string;
    store: WritableStore;
    timeoutMs?: number;
  }): Promise<{ ok: boolean; message: string }>;
  listConsolidationCandidates(input: {
    store: WritableStore;
    minAgeDays?: number;
    limit?: number;
    batch?: number;
    order?: "oldest" | "newest";
    timeoutMs?: number;
  }): Promise<ConsolidationCandidatesResult>;
  close?(): void;
}
