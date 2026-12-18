import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageMetricsSnapshot } from "../shared/contracts.js";

const CLAUDE_TAIL_MAX_BYTES = 128 * 1024;
const MODEL_CATALOG_TTL_MS = 5 * 60 * 1000;

export interface ProbeHistoryHint {
  seenCompactionSeqs?: number[];
  lastUserSeq?: number;
  turnCount?: number;
}

export interface ClaudeTailProbeResult {
  contextTokens: number;
  outputTokens: number;
  model: string | null;
  compactionCount: number;
  filePath: string;
}

export interface AgentUsageProbeResult {
  snapshot: PaseoAgent;
  metrics: UsageMetricsSnapshot;
  seenCompactionSeqs: number[];
  lastUserSeq: number;
}

let modelCatalogCache: { expiresAt: number; windows: Map<string, number> } | null = null;

/**
 * Resolves the plugin-owned persistent data directory on the daemon host.
 */
export function resolvePluginDataDir(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
): string {
  const paseoHome = (env.PASEO_HOME || "").trim() || join(homeDir, ".paseo");
  return join(paseoHome, "plugin-data", "memory-studio");
}

/**
 * Returns the canonical provider family prefix ("antigravity" | "codex" | "claude" | raw).
 */
export function getProviderFamily(provider: string | null | undefined): string {
  const raw = (provider ?? "").trim().toLowerCase();
  if (!raw) return "unknown";
  const slash = raw.indexOf("/");
  return slash >= 0 ? raw.slice(0, slash) : raw;
}

/**
 * Resolves default context window size by catalog entry or provider family fallback.
 */
export function resolveDefaultContextWindow(
  provider: string,
  _model: string | null,
  catalogMaxTokens?: number | null,
): number {
  if (typeof catalogMaxTokens === "number" && Number.isFinite(catalogMaxTokens) && catalogMaxTokens > 0) {
    return Math.round(catalogMaxTokens);
  }
  const family = getProviderFamily(provider);
  if (family === "antigravity") return 1_048_576;
  if (family === "codex") return 258_400;
  return 200_000;
}

async function getModelWindowFromCatalog(
  paseo: PaseoApi,
  provider: string,
  model: string | null,
): Promise<number | null> {
  const now = Date.now();
  if (!modelCatalogCache || modelCatalogCache.expiresAt <= now) {
    const windows = new Map<string, number>();
    try {
      const snap = await paseo.providers.snapshot();
      const entries = Array.isArray(snap?.entries) ? snap.entries : [];
      for (const entry of entries) {
        const fam = getProviderFamily(entry.provider);
        const models = Array.isArray(entry.models) ? entry.models : [];
        for (const m of models) {
          if (
            typeof m.contextWindowMaxTokens === "number" &&
            Number.isFinite(m.contextWindowMaxTokens) &&
            m.contextWindowMaxTokens > 0
          ) {
            windows.set(`${fam}:${m.id.toLowerCase()}`, Math.round(m.contextWindowMaxTokens));
          }
        }
      }
      modelCatalogCache = { expiresAt: now + MODEL_CATALOG_TTL_MS, windows };
    } catch {
      return null;
    }
  }
  if (!model) return null;
  const key = `${getProviderFamily(provider)}:${model.toLowerCase()}`;
  return modelCatalogCache.windows.get(key) ?? null;
}

/**
 * Extracts normalized usage numbers from a Paseo agent snapshot's lastUsage.
 */
export function extractPaseoUsage(snapshot: PaseoAgent | null | undefined): {
  contextTokens: number;
  contextWindowMaxTokens: number;
  cumulativeTokens: number;
  outputTokens: number;
  totalCostUsd: number | null;
} {
  const u = snapshot?.lastUsage;
  const inputTokens = Math.max(0, Math.round(Number(u?.inputTokens ?? 0) || 0));
  const cachedInputTokens = Math.max(0, Math.round(Number(u?.cachedInputTokens ?? 0) || 0));
  const outputTokens = Math.max(0, Math.round(Number(u?.outputTokens ?? 0) || 0));
  const contextTokens = Math.max(0, Math.round(Number(u?.contextWindowUsedTokens ?? 0) || 0));
  const contextWindowMaxTokens = Math.max(0, Math.round(Number(u?.contextWindowMaxTokens ?? 0) || 0));
  const totalCostUsd =
    typeof u?.totalCostUsd === "number" && Number.isFinite(u.totalCostUsd) ? u.totalCostUsd : null;

  const cumulativeTokens = inputTokens + cachedInputTokens;
  return {
    contextTokens,
    contextWindowMaxTokens,
    cumulativeTokens,
    outputTokens,
    totalCostUsd,
  };
}

/**
 * Reads only the trailing 128KB of a Claude Code session JSONL file (skipping symlinks)
 * to extract the latest token usage and compact_boundary count without loading conversation text.
 */
export function probeClaudeSessionTail(
  sessionId: string,
  claudeProjectsDir: string = join(process.env.USERPROFILE || homedir(), ".claude", "projects"),
): ClaudeTailProbeResult | null {
  const cleanId = sessionId.trim();
  if (!cleanId || !/^[a-zA-Z0-9._-]+$/.test(cleanId)) return null;
  if (!existsSync(claudeProjectsDir)) return null;

  let targetFile: string | null = null;
  try {
    const projectDirs = readdirSync(claudeProjectsDir);
    for (const dirName of projectDirs) {
      const candidate = join(claudeProjectsDir, dirName, `${cleanId}.jsonl`);
      if (!existsSync(candidate)) continue;
      const st = lstatSync(candidate);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      targetFile = candidate;
      break;
    }
  } catch {
    return null;
  }

  if (!targetFile) return null;

  let tailText = "";
  let fd: number | null = null;
  try {
    const st = lstatSync(targetFile);
    if (st.isSymbolicLink() || !st.isFile() || st.size <= 0) return null;
    const readLen = Math.min(st.size, CLAUDE_TAIL_MAX_BYTES);
    const offset = Math.max(0, st.size - readLen);
    const buf = Buffer.allocUnsafe(readLen);
    fd = openSync(targetFile, "r");
    const bytesRead = readSync(fd, buf, 0, readLen, offset);
    tailText = buf.subarray(0, bytesRead).toString("utf8");
    if (offset > 0) {
      const firstNl = tailText.indexOf("\n");
      tailText = firstNl >= 0 ? tailText.slice(firstNl + 1) : "";
    }
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }

  if (!tailText) return null;
  const lines = tailText.split(/\r?\n/);
  let compactionCount = 0;
  let contextTokens = 0;
  let outputTokens = 0;
  let model: string | null = null;
  let foundMainUsage = false;

  for (const line of lines) {
    if (line.includes("compact_boundary")) {
      try {
        const obj = JSON.parse(line) as { type?: unknown; subtype?: unknown };
        if (obj?.subtype === "compact_boundary") {
          compactionCount += 1;
        }
      } catch {
        // ignore malformed partial line
      }
    }
  }

  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!line || !line.includes('"usage"')) continue;
    try {
      const obj = JSON.parse(line) as {
        isSidechain?: unknown;
        message?: {
          model?: unknown;
          usage?: {
            input_tokens?: unknown;
            cache_read_input_tokens?: unknown;
            cache_creation_input_tokens?: unknown;
            output_tokens?: unknown;
          };
        };
      };
      if (obj?.isSidechain === true && foundMainUsage) continue;
      const usage = obj?.message?.usage;
      if (!usage || typeof usage !== "object") continue;
      const inputTok = Number(usage.input_tokens ?? 0) || 0;
      const cacheReadTok = Number(usage.cache_read_input_tokens ?? 0) || 0;
      const cacheCreateTok = Number(usage.cache_creation_input_tokens ?? 0) || 0;
      const outTok = Number(usage.output_tokens ?? 0) || 0;
      const totalCtx = Math.max(0, Math.round(inputTok + cacheReadTok + cacheCreateTok));
      if (totalCtx <= 0) continue;

      if (!obj.isSidechain || !foundMainUsage) {
        contextTokens = totalCtx;
        outputTokens = Math.max(0, Math.round(outTok));
        model = typeof obj?.message?.model === "string" ? obj.message.model : null;
        if (!obj.isSidechain) {
          foundMainUsage = true;
          break;
        }
      }
    } catch {
      // ignore parse failures
    }
  }

  return {
    contextTokens,
    outputTokens,
    model,
    compactionCount,
    filePath: targetFile,
  };
}

/**
 * Counts compaction events and user turns incrementally from timeline entries.
 */
export function countTimelineMetrics(
  entries: ReadonlyArray<{ seqStart: number; item: { type: string; status?: string } }>,
  history: ProbeHistoryHint = {},
): {
  compactionCount: number;
  turnCount: number;
  seenCompactionSeqs: number[];
  lastUserSeq: number;
} {
  const compactionSet = new Set<number>(history.seenCompactionSeqs ?? []);
  let lastUserSeq = history.lastUserSeq ?? 0;
  let turnCount = history.turnCount ?? 0;

  const sorted = [...entries].sort((a, b) => a.seqStart - b.seqStart);
  for (const entry of sorted) {
    if (entry.item.type === "compaction" && entry.item.status !== "loading") {
      compactionSet.add(entry.seqStart);
    }
    if (entry.item.type === "user_message" && entry.seqStart > lastUserSeq) {
      lastUserSeq = entry.seqStart;
      turnCount += 1;
    }
  }

  const seenCompactionSeqs = Array.from(compactionSet).sort((a, b) => a - b).slice(-100);
  return {
    compactionCount: Math.max(seenCompactionSeqs.length, (history.seenCompactionSeqs ?? []).length),
    turnCount,
    seenCompactionSeqs,
    lastUserSeq,
  };
}

/**
 * Probes an agent's live context tokens, cumulative usage, compaction count, and turns.
 */
export async function probeAgentUsage(
  paseo: PaseoApi,
  agentId: string,
  history: ProbeHistoryHint = {},
): Promise<AgentUsageProbeResult> {
  const handle = paseo.agents.ref(agentId);
  const refreshed = await handle.refresh();
  const snapshot = refreshed?.agent ?? handle.current();
  if (!snapshot) {
    throw new Error(`Agent ${agentId} not found`);
  }

  const timelineLimit = history.lastUserSeq ? 25 : 80;
  let entries: ReadonlyArray<{ seqStart: number; item: { type: string; status?: string } }> = [];
  try {
    const page = await handle.timeline.refetch({
      direction: "tail",
      limit: timelineLimit,
    });
    entries = Array.isArray(page?.entries) ? page.entries : [];
  } catch {
    entries = [];
  }

  const timelineStats = countTimelineMetrics(entries, history);
  const paseoUsage = extractPaseoUsage(snapshot);
  const family = getProviderFamily(snapshot.provider);
  const model = snapshot.model ?? snapshot.runtimeInfo?.model ?? null;

  let contextTokens = paseoUsage.contextTokens;
  let outputTokens = paseoUsage.outputTokens;
  let compactionCount = timelineStats.compactionCount;
  let source: UsageMetricsSnapshot["source"] =
    contextTokens > 0 || paseoUsage.cumulativeTokens > 0 ? "paseo" : "timeline-only";

  if (family === "claude" && (contextTokens === 0 || compactionCount === 0)) {
    const sessionId = snapshot.persistence?.sessionId || snapshot.runtimeInfo?.sessionId || "";
    const tail = sessionId ? probeClaudeSessionTail(sessionId) : null;
    if (tail) {
      if (contextTokens === 0 && tail.contextTokens > 0) {
        contextTokens = tail.contextTokens;
        source = paseoUsage.cumulativeTokens > 0 ? "mixed" : "claude-tail";
      }
      if (outputTokens === 0 && tail.outputTokens > 0) {
        outputTokens = tail.outputTokens;
      }
      if (tail.compactionCount > compactionCount) {
        compactionCount = tail.compactionCount;
      }
    }
  }

  const catalogWindow =
    paseoUsage.contextWindowMaxTokens > 0
      ? paseoUsage.contextWindowMaxTokens
      : await getModelWindowFromCatalog(paseo, snapshot.provider, model);
  const contextWindowMaxTokens = resolveDefaultContextWindow(snapshot.provider, model, catalogWindow);
  const contextPct =
    contextWindowMaxTokens > 0
      ? Math.min(999, Math.round((contextTokens / contextWindowMaxTokens) * 1000) / 10)
      : 0;

  return {
    snapshot,
    metrics: {
      provider: snapshot.provider,
      model,
      source,
      contextTokens,
      contextWindowMaxTokens,
      contextPct,
      cumulativeTokens: paseoUsage.cumulativeTokens,
      outputTokens,
      totalCostUsd: paseoUsage.totalCostUsd,
      compactionCount,
      turnCount: timelineStats.turnCount,
      sampledAt: new Date().toISOString(),
    },
    seenCompactionSeqs: timelineStats.seenCompactionSeqs,
    lastUserSeq: timelineStats.lastUserSeq,
  };
}
