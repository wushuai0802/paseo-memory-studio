import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { MemoryItem } from "../../shared/contracts.js";
import {
  detectSecretPattern,
  normalizeQueryStore,
  normalizeWritableStore,
  type MemoryStore,
  type WritableStore,
} from "../../shared/workspace-map.js";
import {
  isProtectedMemoryItem,
  type ConsolidationCandidatesResult,
  type MemoryStorageProvider,
  type StorageHealthSnapshot,
  type StorageWriteResult,
} from "./types.js";

interface SqliteStatement {
  run(...params: unknown[]): { changes: number };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

interface SqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
  close(): void;
}

interface StoredRow {
  contentHash: string;
  content: string;
  tags: string[];
  memoryType: string | null;
  store: string;
  qualityScore: number | null;
  createdAtIso: string;
  updatedAtIso: string;
  archived: boolean;
}

interface JsonStoreFile {
  version: 1;
  records: StoredRow[];
}

interface LocalBackend {
  kind: "sqlite" | "json";
  filePath: string;
  listActive(store: MemoryStore): StoredRow[];
  getByHash(contentHash: string, store?: MemoryStore): StoredRow | null;
  upsert(row: StoredRow): void;
  markArchived(contentHash: string, store: WritableStore, updatedAtIso: string): boolean;
  countActive(): number;
  close(): void;
}

function hashContent(content: string, store: string): string {
  return createHash("sha256").update(`${store}\n${content}`).digest("hex");
}

function defaultQualityScore(memoryType: string, tags: string[]): number {
  const lowerTags = new Set(tags.map((t) => t.toLowerCase()));
  if (lowerTags.has("canonical") || lowerTags.has("mistake-note") || lowerTags.has("user-preference")) {
    return 0.9;
  }
  if (lowerTags.has("pending-note") || memoryType.toLowerCase() === "handoff") {
    return 0.7;
  }
  return 0.55;
}

function normalizeTags(tags: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tags) {
    const clean = raw.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(clean);
  }
  return out;
}

function tokenizeText(raw: string): string[] {
  const text = raw.toLowerCase();
  const tokens = new Set<string>();
  for (const word of text.match(/[a-z0-9_.:/-]{2,}/g) ?? []) {
    tokens.add(word);
  }
  const cjkRuns = text.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length; i += 1) {
      tokens.add(run[i]);
      if (i + 1 < run.length) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return Array.from(tokens);
}

function scoreRowForQuery(row: StoredRow, query: string, tokens: string[]): number {
  const lowerContent = row.content.toLowerCase();
  const lowerTags = row.tags.map((t) => t.toLowerCase());
  const tagText = lowerTags.join(" ");
  const normQuery = query.trim().toLowerCase();

  let score = 0;
  if (normQuery && lowerContent.includes(normQuery)) {
    score += 0.45;
  }
  if (normQuery && lowerTags.some((t) => t.includes(normQuery))) {
    score += 0.25;
  }

  if (tokens.length > 0) {
    let matched = 0;
    for (const tok of tokens) {
      if (lowerContent.includes(tok) || tagText.includes(tok)) {
        matched += 1;
      }
    }
    if (matched === 0 && score === 0) {
      return 0;
    }
    score += (matched / tokens.length) * 0.4;
  } else {
    score += 0.2;
  }

  if (row.qualityScore !== null) {
    score += Math.min(Math.max(row.qualityScore, 0), 1) * 0.1;
  }

  const ts = Date.parse(row.updatedAtIso || row.createdAtIso);
  if (Number.isFinite(ts)) {
    const ageDays = Math.max(0, (Date.now() - ts) / 86_400_000);
    score += Math.exp(-ageDays / 30) * 0.05;
  }

  return Math.min(1, Number(score.toFixed(4)));
}

function toMemoryItem(row: StoredRow, similarityScore: number | null = null): MemoryItem {
  return {
    contentHash: row.contentHash,
    content: row.content,
    tags: row.tags,
    memoryType: row.memoryType,
    store: row.store,
    similarityScore,
    qualityScore: row.qualityScore,
    createdAtIso: row.createdAtIso,
    updatedAtIso: row.updatedAtIso,
  };
}

function createJsonBackend(filePath: string): LocalBackend {
  const readAll = (): StoredRow[] => {
    if (!existsSync(filePath)) return [];
    try {
      const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw) as Partial<JsonStoreFile>;
      if (!Array.isArray(parsed.records)) return [];
      return parsed.records.filter(
        (r): r is StoredRow =>
          Boolean(r) &&
          typeof r.contentHash === "string" &&
          typeof r.content === "string" &&
          typeof r.store === "string" &&
          Array.isArray(r.tags),
      );
    } catch {
      return [];
    }
  };

  let records = readAll();

  const persist = () => {
    mkdirSync(join(filePath, ".."), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    const payload: JsonStoreFile = { version: 1, records };
    writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    renameSync(tmp, filePath);
  };

  return {
    kind: "json",
    filePath,
    listActive(store) {
      const norm = normalizeQueryStore(store);
      return records
        .filter((r) => !r.archived && (norm === "all" || r.store === norm))
        .sort((a, b) => Date.parse(b.updatedAtIso) - Date.parse(a.updatedAtIso));
    },
    getByHash(contentHash, store) {
      const norm = store ? normalizeQueryStore(store) : "all";
      return (
        records.find(
          (r) =>
            !r.archived &&
            r.contentHash === contentHash &&
            (norm === "all" || r.store === norm),
        ) ?? null
      );
    },
    upsert(row) {
      const idx = records.findIndex(
        (r) => r.contentHash === row.contentHash && r.store === row.store,
      );
      if (idx >= 0) {
        records[idx] = row;
      } else {
        records.push(row);
      }
      persist();
    },
    markArchived(contentHash, store, updatedAtIso) {
      const norm = normalizeWritableStore(store);
      const idx = records.findIndex(
        (r) => !r.archived && r.contentHash === contentHash && r.store === norm,
      );
      if (idx < 0) return false;
      records[idx] = { ...records[idx], archived: true, updatedAtIso };
      persist();
      return true;
    },
    countActive() {
      return records.filter((r) => !r.archived).length;
    },
    close() {
      // No open file handles for atomic JSON backend
    },
  };
}

function rowFromSqlite(raw: Record<string, unknown>): StoredRow {
  let tags: string[] = [];
  if (typeof raw.tags_json === "string") {
    try {
      const parsed = JSON.parse(raw.tags_json);
      if (Array.isArray(parsed)) {
        tags = parsed.filter((t): t is string => typeof t === "string");
      }
    } catch {
      tags = [];
    }
  }
  return {
    contentHash: String(raw.content_hash ?? ""),
    content: String(raw.content ?? ""),
    tags,
    memoryType: typeof raw.memory_type === "string" ? raw.memory_type : null,
    store: typeof raw.store === "string" ? raw.store : "default",
    qualityScore: typeof raw.quality_score === "number" ? raw.quality_score : null,
    createdAtIso: String(raw.created_at_iso ?? ""),
    updatedAtIso: String(raw.updated_at_iso ?? ""),
    archived: Number(raw.archived ?? 0) === 1,
  };
}

function createSqliteBackend(dbPath: string, DatabaseSyncCtor: new (p: string) => SqliteDatabase): LocalBackend {
  mkdirSync(join(dbPath, ".."), { recursive: true });
  const db = new DatabaseSyncCtor(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS memories (
      content_hash TEXT NOT NULL,
      store TEXT NOT NULL,
      content TEXT NOT NULL,
      tags_json TEXT NOT NULL,
      memory_type TEXT,
      quality_score REAL,
      created_at_iso TEXT NOT NULL,
      updated_at_iso TEXT NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (content_hash, store)
    );
    CREATE INDEX IF NOT EXISTS idx_memories_store_active ON memories (store, archived, updated_at_iso DESC);
  `);

  const listAllStmt = db.prepare(
    "SELECT content_hash, store, content, tags_json, memory_type, quality_score, created_at_iso, updated_at_iso, archived FROM memories WHERE archived = 0 ORDER BY updated_at_iso DESC",
  );
  const listStoreStmt = db.prepare(
    "SELECT content_hash, store, content, tags_json, memory_type, quality_score, created_at_iso, updated_at_iso, archived FROM memories WHERE archived = 0 AND store = ? ORDER BY updated_at_iso DESC",
  );
  const getAnyStmt = db.prepare(
    "SELECT content_hash, store, content, tags_json, memory_type, quality_score, created_at_iso, updated_at_iso, archived FROM memories WHERE archived = 0 AND content_hash = ? LIMIT 1",
  );
  const getStoreStmt = db.prepare(
    "SELECT content_hash, store, content, tags_json, memory_type, quality_score, created_at_iso, updated_at_iso, archived FROM memories WHERE archived = 0 AND content_hash = ? AND store = ? LIMIT 1",
  );
  const upsertStmt = db.prepare(`
    INSERT INTO memories (content_hash, store, content, tags_json, memory_type, quality_score, created_at_iso, updated_at_iso, archived)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(content_hash, store) DO UPDATE SET
      content = excluded.content,
      tags_json = excluded.tags_json,
      memory_type = excluded.memory_type,
      quality_score = excluded.quality_score,
      updated_at_iso = excluded.updated_at_iso,
      archived = excluded.archived
  `);
  const archiveStmt = db.prepare(
    "UPDATE memories SET archived = 1, updated_at_iso = ? WHERE content_hash = ? AND store = ? AND archived = 0",
  );
  const countStmt = db.prepare("SELECT COUNT(*) AS cnt FROM memories WHERE archived = 0");

  return {
    kind: "sqlite",
    filePath: dbPath,
    listActive(store) {
      const norm = normalizeQueryStore(store);
      const rows = norm === "all" ? listAllStmt.all() : listStoreStmt.all(norm);
      return rows.map(rowFromSqlite);
    },
    getByHash(contentHash, store) {
      const norm = store ? normalizeQueryStore(store) : "all";
      const row =
        norm === "all" ? getAnyStmt.get(contentHash) : getStoreStmt.get(contentHash, norm);
      return row ? rowFromSqlite(row) : null;
    },
    upsert(row) {
      upsertStmt.run(
        row.contentHash,
        row.store,
        row.content,
        JSON.stringify(row.tags),
        row.memoryType,
        row.qualityScore,
        row.createdAtIso,
        row.updatedAtIso,
        row.archived ? 1 : 0,
      );
    },
    markArchived(contentHash, store, updatedAtIso) {
      const res = archiveStmt.run(updatedAtIso, contentHash, normalizeWritableStore(store));
      return res.changes > 0;
    },
    countActive() {
      const row = countStmt.get();
      return typeof row?.cnt === "number" ? row.cnt : Number(row?.cnt ?? 0);
    },
    close() {
      try {
        db.close();
      } catch {
        // ignore close errors
      }
    },
  };
}

export class LocalMemoryStorageProvider implements MemoryStorageProvider {
  readonly mode = "local" as const;
  private backend: LocalBackend | null = null;
  private backendPromise: Promise<LocalBackend> | null = null;
  private readonly dataDir: string;
  private readonly preferJsonFallback: boolean;

  constructor(options: { dataDir: string; preferJsonFallback?: boolean }) {
    this.dataDir = options.dataDir;
    this.preferJsonFallback = Boolean(options.preferJsonFallback);
  }

  get label(): string {
    return this.backend?.kind === "json" ? "local-json" : "local-sqlite";
  }

  private async ensureBackend(): Promise<LocalBackend> {
    if (this.backend) return this.backend;
    if (!this.backendPromise) {
      this.backendPromise = (async () => {
        if (!this.preferJsonFallback) {
          try {
            const sqliteSpecifier: string = "node:sqlite";
            const mod = (await import(sqliteSpecifier)) as unknown as {
              DatabaseSync?: new (p: string) => SqliteDatabase;
            };
            if (typeof mod.DatabaseSync === "function") {
              this.backend = createSqliteBackend(
                join(this.dataDir, "memory.sqlite"),
                mod.DatabaseSync,
              );
              return this.backend;
            }
          } catch {
            // Fall back cleanly to atomic JSON store on older Node runtimes
          }
        }
        this.backend = createJsonBackend(join(this.dataDir, "memory-store.json"));
        return this.backend;
      })();
    }
    return this.backendPromise;
  }

  async getHealth(): Promise<StorageHealthSnapshot> {
    const started = Date.now();
    const backend = await this.ensureBackend();
    let databaseSizeMb: number | null = null;
    try {
      if (existsSync(backend.filePath)) {
        databaseSizeMb = Number((statSync(backend.filePath).size / (1024 * 1024)).toFixed(3));
      }
    } catch {
      databaseSizeMb = null;
    }

    return {
      ok: true,
      storageMode: "local",
      version: backend.kind === "sqlite" ? "local-sqlite-v1" : "local-json-v1",
      status: "healthy",
      totalMemories: backend.countActive(),
      databaseSizeMb,
      consolidationRunning: false,
      nextWeekly: null,
      endpoint: backend.filePath,
      credentialSource: `local:${backend.kind}`,
      latencyMs: Date.now() - started,
      error: null,
    };
  }

  async searchSemantic(input: {
    query: string;
    store: MemoryStore;
    nResults: number;
  }): Promise<MemoryItem[]> {
    const backend = await this.ensureBackend();
    const rows = backend.listActive(input.store);
    const trimmed = input.query.trim();
    const limit = Math.min(Math.max(input.nResults, 1), 100);
    if (!trimmed) {
      return rows.slice(0, limit).map((row) => toMemoryItem(row, 1));
    }

    const tokens = tokenizeText(trimmed);
    const scored: Array<{ row: StoredRow; score: number }> = [];
    for (const row of rows) {
      const score = scoreRowForQuery(row, trimmed, tokens);
      if (score > 0) {
        scored.push({ row, score });
      }
    }

    scored.sort(
      (a, b) =>
        b.score - a.score ||
        Date.parse(b.row.updatedAtIso) - Date.parse(a.row.updatedAtIso),
    );
    return scored.slice(0, limit).map((entry) => toMemoryItem(entry.row, entry.score));
  }

  async searchByTags(input: {
    tags: string[];
    matchAll?: boolean;
    store: MemoryStore;
    limit?: number;
  }): Promise<MemoryItem[]> {
    const backend = await this.ensureBackend();
    const rows = backend.listActive(input.store);
    const wanted = input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const limit = Math.min(Math.max(input.limit ?? 12, 1), 100);

    if (wanted.length === 0) {
      return rows.slice(0, limit).map((row) => toMemoryItem(row));
    }

    const matched = rows.filter((row) => {
      const tagSet = new Set(row.tags.map((t) => t.toLowerCase()));
      return input.matchAll
        ? wanted.every((w) => tagSet.has(w))
        : wanted.some((w) => tagSet.has(w));
    });
    return matched.slice(0, limit).map((row) => toMemoryItem(row));
  }

  async listMemoriesPage(input: {
    store: MemoryStore;
    page?: number;
    pageSize?: number;
    tags?: string[];
    tagMatch?: "any" | "all";
    memoryType?: string;
  }): Promise<{ items: MemoryItem[]; total: number; hasMore: boolean }> {
    const backend = await this.ensureBackend();
    let rows = backend.listActive(input.store);

    if (input.tags && input.tags.length > 0) {
      const wanted = input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean);
      if (wanted.length > 0) {
        const matchAll = input.tagMatch === "all";
        rows = rows.filter((row) => {
          const tagSet = new Set(row.tags.map((t) => t.toLowerCase()));
          return matchAll
            ? wanted.every((w) => tagSet.has(w))
            : wanted.some((w) => tagSet.has(w));
        });
      }
    }

    if (input.memoryType?.trim()) {
      const targetType = input.memoryType.trim().toLowerCase();
      rows = rows.filter((row) => (row.memoryType ?? "").toLowerCase() === targetType);
    }

    const page = Math.max(input.page ?? 1, 1);
    const pageSize = Math.min(Math.max(input.pageSize ?? 20, 1), 100);
    const total = rows.length;
    const start = (page - 1) * pageSize;
    const slice = rows.slice(start, start + pageSize);

    return {
      items: slice.map((row) => toMemoryItem(row)),
      total,
      hasMore: start + slice.length < total,
    };
  }

  async listRecentMemories(input: {
    store: MemoryStore;
    limit?: number;
  }): Promise<MemoryItem[]> {
    const page = await this.listMemoriesPage({
      store: input.store,
      page: 1,
      pageSize: Math.min(Math.max(input.limit ?? 10, 1), 50),
    });
    return page.items;
  }

  async getMemoryByHash(input: {
    contentHash: string;
    store?: MemoryStore;
  }): Promise<MemoryItem | null> {
    const backend = await this.ensureBackend();
    const row = backend.getByHash(input.contentHash, input.store);
    return row ? toMemoryItem(row) : null;
  }

  async storeMemory(input: {
    content: string;
    store: WritableStore;
    memoryType: string;
    tags: string[];
    metadata?: Record<string, unknown>;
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

    const backend = await this.ensureBackend();
    const store = normalizeWritableStore(input.store);
    const now = new Date().toISOString();
    const contentHash = hashContent(input.content, store);
    const existing = backend.getByHash(contentHash, store);
    const tags = normalizeTags(input.tags);
    const metaScore =
      input.metadata && typeof input.metadata.quality_score === "number"
        ? input.metadata.quality_score
        : null;

    const row: StoredRow = {
      contentHash,
      content: input.content,
      tags: existing ? normalizeTags([...existing.tags, ...tags]) : tags,
      memoryType: input.memoryType || existing?.memoryType || "note",
      store,
      qualityScore:
        metaScore ?? existing?.qualityScore ?? defaultQualityScore(input.memoryType, tags),
      createdAtIso: existing?.createdAtIso || now,
      updatedAtIso: now,
      archived: false,
    };

    backend.upsert(row);
    return {
      ok: true,
      contentHash,
      message: existing ? `Updated existing local memory (store=${store})` : `Stored locally (store=${store})`,
    };
  }

  async updateMemory(input: {
    contentHash: string;
    content: string;
    store?: WritableStore;
    tags?: string[];
    memoryType?: string;
    metadata?: Record<string, unknown>;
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

    const backend = await this.ensureBackend();
    const existing = backend.getByHash(input.contentHash, input.store);
    if (!existing) {
      return {
        ok: false,
        contentHash: null,
        message: "Memory hash not found in local store",
      };
    }

    const now = new Date().toISOString();
    const nextTags = input.tags !== undefined ? normalizeTags(input.tags) : existing.tags;
    const nextType = input.memoryType !== undefined ? input.memoryType : existing.memoryType;
    const metaScore =
      input.metadata && typeof input.metadata.quality_score === "number"
        ? input.metadata.quality_score
        : existing.qualityScore;

    const row: StoredRow = {
      contentHash: existing.contentHash,
      content: input.content,
      tags: nextTags,
      memoryType: nextType,
      store: existing.store,
      qualityScore: metaScore,
      createdAtIso: existing.createdAtIso,
      updatedAtIso: now,
      archived: false,
    };

    backend.upsert(row);
    return {
      ok: true,
      contentHash: existing.contentHash,
      message: `Updated local memory (store=${existing.store})`,
    };
  }

  async archiveMemory(input: {
    contentHash: string;
    store: WritableStore;
  }): Promise<{ ok: boolean; message: string }> {
    const backend = await this.ensureBackend();
    const store = normalizeWritableStore(input.store);
    const existing = backend.getByHash(input.contentHash, store);
    if (!existing) {
      return {
        ok: false,
        message: `Memory #${input.contentHash.slice(0, 8)} not found in store="${store}"`,
      };
    }

    const protectedReason = isProtectedMemoryItem(toMemoryItem(existing));
    if (protectedReason) {
      return {
        ok: false,
        message: `Archive blocked: item has ${protectedReason}.`,
      };
    }

    const changed = backend.markArchived(input.contentHash, store, new Date().toISOString());
    return changed
      ? {
          ok: true,
          message: `Archived #${input.contentHash.slice(0, 8)} (store=${store})`,
        }
      : { ok: false, message: "Archive failed: record not found" };
  }

  async listConsolidationCandidates(input: {
    store: WritableStore;
    minAgeDays?: number;
    limit?: number;
    batch?: number;
    order?: "oldest" | "newest";
  }): Promise<ConsolidationCandidatesResult> {
    const backend = await this.ensureBackend();
    const store = normalizeWritableStore(input.store);
    const minAgeDays = input.minAgeDays ?? 14;
    const limit = Math.min(Math.max(input.limit ?? 15, 1), 20);
    const order = input.order === "newest" ? "newest" : "oldest";
    const cutoffMs = Date.now() - minAgeDays * 86_400_000;

    const allRows = backend.listActive(store).map((r) => toMemoryItem(r));
    const effectiveTotal = allRows.length;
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

    const sortedRows = [...allRows].sort((a, b) => {
      const ta = a.createdAtIso ? Date.parse(a.createdAtIso) : Number.MAX_SAFE_INTEGER;
      const tb = b.createdAtIso ? Date.parse(b.createdAtIso) : Number.MAX_SAFE_INTEGER;
      return order === "oldest" ? ta - tb : tb - ta;
    });

    const pageSize = effectiveTotal <= 20 ? 20 : Math.min(Math.max(limit, 10), 20);
    const totalBatches = Math.max(1, Math.ceil(effectiveTotal / pageSize));
    const batch = Math.min(Math.max(Math.trunc(input.batch ?? 1), 1), totalBatches);
    const start = (batch - 1) * pageSize;
    const slice = sortedRows.slice(start, start + pageSize);

    const candidates: MemoryItem[] = [];
    let scanned = 0;
    let protectedSkipped = 0;

    for (const item of slice) {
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

    return {
      items: candidates.slice(0, limit),
      total: effectiveTotal,
      batch,
      totalBatches,
      scanned,
      protectedSkipped,
    };
  }

  close(): void {
    if (this.backend) {
      this.backend.close();
      this.backend = null;
      this.backendPromise = null;
    }
  }
}
