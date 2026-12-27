import type { UsageReport } from "@getpaseo/plugin/server/usage";
import type { MemoryItem } from "../shared/contracts.js";
import type { StudioLocale } from "../shared/i18n.js";
import {
  formatQuotaRadarSection,
  formatRadarExpiryLabel,
  isQuotaRadarExpired,
  isQuotaRadarItem,
  parseQuotaRadarEntries,
  parseQuotaRadarExpiresMs,
  pickLatestActiveQuotaRadar,
  QUOTA_RADAR_SLOT,
  QUOTA_RADAR_TAG,
  resolveQuotaRadarTimestampMs,
  type QuotaRadarEntryDetail,
} from "../shared/quota-radar.js";
import type { WritableStore } from "../shared/workspace-map.js";
import { isProtectedMemoryItem, type MemoryStorageProvider } from "./storage/types.js";

export interface QuotaRadarHistoryItem {
  contentHash: string;
  content: string;
  updatedAtIso: string | null;
  expiresIso: string | null;
  expired: boolean;
  isActive: boolean;
}

export interface QuotaRadarSnapshot {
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

export async function archiveSupersededQuotaRadar(
  provider: MemoryStorageProvider,
  input: {
    keepContentHash: string;
    store?: WritableStore;
    slot?: string;
    timeoutMs?: number;
  },
): Promise<{ archivedCount: number; archivedHashes: string[]; errors: string[] }> {
  const store: WritableStore = input.store ?? "global";
  const slot = (input.slot ?? QUOTA_RADAR_SLOT).trim().toLowerCase();
  const timeoutMs = input.timeoutMs ?? 6000;
  const archivedHashes: string[] = [];
  const errors: string[] = [];

  let rows: MemoryItem[];
  try {
    rows = await provider.searchByTags({
      tags: [slot, QUOTA_RADAR_TAG],
      matchAll: false,
      store,
      limit: 20,
      timeoutMs,
    });
  } catch (err) {
    return {
      archivedCount: 0,
      archivedHashes: [],
      errors: [err instanceof Error ? err.message : "Failed to query superseded radar items"],
    };
  }

  const seen = new Set<string>();
  for (const item of rows) {
    if (seen.has(item.contentHash)) continue;
    seen.add(item.contentHash);
    if (item.contentHash === input.keepContentHash) continue;
    if (!isQuotaRadarItem(item)) continue;
    if (isProtectedMemoryItem(item) !== null) continue;
    try {
      const res = await provider.archiveMemory({
        contentHash: item.contentHash,
        store,
        timeoutMs,
      });
      if (res.ok) {
        archivedHashes.push(item.contentHash);
      } else {
        errors.push(`#${item.contentHash.slice(0, 8)}: ${res.message}`);
      }
    } catch (err) {
      errors.push(
        `#${item.contentHash.slice(0, 8)}: ${err instanceof Error ? err.message : "archive error"}`,
      );
    }
  }

  return { archivedCount: archivedHashes.length, archivedHashes, errors };
}

export async function cleanupExpiredQuotaRadar(
  provider: MemoryStorageProvider,
  input: {
    store?: WritableStore;
    nowMs?: number;
    timeoutMs?: number;
  } = {},
): Promise<{ archivedCount: number; archivedHashes: string[]; errors: string[] }> {
  const store: WritableStore = input.store ?? "global";
  const nowMs = input.nowMs ?? Date.now();
  const timeoutMs = input.timeoutMs ?? 6000;
  const archivedHashes: string[] = [];
  const errors: string[] = [];

  let rows: MemoryItem[];
  try {
    rows = await provider.searchByTags({
      tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
      matchAll: false,
      store,
      limit: 20,
      timeoutMs,
    });
  } catch (err) {
    return {
      archivedCount: 0,
      archivedHashes: [],
      errors: [err instanceof Error ? err.message : "Failed to query expired radar items"],
    };
  }

  const seen = new Set<string>();
  for (const item of rows) {
    if (seen.has(item.contentHash)) continue;
    seen.add(item.contentHash);
    if (!isQuotaRadarItem(item)) continue;
    if (!isQuotaRadarExpired(item, nowMs)) continue;
    if (isProtectedMemoryItem(item) !== null) continue;
    try {
      const res = await provider.archiveMemory({
        contentHash: item.contentHash,
        store,
        timeoutMs,
      });
      if (res.ok) {
        archivedHashes.push(item.contentHash);
      } else {
        errors.push(`#${item.contentHash.slice(0, 8)}: ${res.message}`);
      }
    } catch (err) {
      errors.push(
        `#${item.contentHash.slice(0, 8)}: ${err instanceof Error ? err.message : "archive error"}`,
      );
    }
  }

  return { archivedCount: archivedHashes.length, archivedHashes, errors };
}

export async function buildQuotaRadarSnapshot(
  provider: MemoryStorageProvider,
  options: {
    locale?: StudioLocale;
    nowMs?: number;
    timeoutMs?: number;
    usageSourceEnabled?: boolean;
  } = {},
): Promise<QuotaRadarSnapshot> {
  const locale: StudioLocale = options.locale ?? "en";
  const nowMs = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? 4500;

  let rows: MemoryItem[] = [];
  try {
    rows = await provider.searchByTags({
      tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
      matchAll: false,
      store: "global",
      limit: 20,
      timeoutMs,
    });
  } catch {
    rows = [];
  }

  const seen = new Set<string>();
  const radarRows = rows.filter((item) => {
    if (seen.has(item.contentHash)) return false;
    seen.add(item.contentHash);
    return isQuotaRadarItem(item);
  });

  const activeList = pickLatestActiveQuotaRadar(radarRows, nowMs);
  const active = activeList.length > 0 ? activeList[0] : null;
  const activeHash = active?.contentHash ?? null;
  const details = active ? parseQuotaRadarEntries(active, locale, nowMs) : [];
  const activeExpiresMs = active ? parseQuotaRadarExpiresMs(active.content) : null;
  const activeUpdatedMs = active ? resolveQuotaRadarTimestampMs(active) : 0;

  const expiresIso = activeExpiresMs !== null ? new Date(activeExpiresMs).toISOString() : null;
  const updatedIso =
    details[0]?.updatedIso ??
    (activeUpdatedMs > 0 ? new Date(activeUpdatedMs).toISOString() : active?.updatedAtIso ?? null);
  const injectionPreview = active ? formatQuotaRadarSection([active], locale, 180) : "";

  const sortedHistory = [...radarRows].sort(
    (a, b) => resolveQuotaRadarTimestampMs(b) - resolveQuotaRadarTimestampMs(a),
  );
  const recentItems: QuotaRadarHistoryItem[] = sortedHistory.slice(0, 10).map((item) => {
    const itemExpMs = parseQuotaRadarExpiresMs(item.content);
    const itemUpdMs = resolveQuotaRadarTimestampMs(item);
    return {
      contentHash: item.contentHash,
      content: item.content,
      updatedAtIso:
        itemUpdMs > 0 ? new Date(itemUpdMs).toISOString() : item.updatedAtIso ?? item.createdAtIso,
      expiresIso: itemExpMs !== null ? new Date(itemExpMs).toISOString() : null,
      expired: isQuotaRadarExpired(item, nowMs),
      isActive: item.contentHash === activeHash,
    };
  });

  return {
    active,
    details,
    expiresIso,
    updatedIso,
    expired: !active && recentItems.length > 0,
    injectionPreview,
    usageSourceEnabled: Boolean(options.usageSourceEnabled),
    usagePreview: {
      planLabel:
        activeExpiresMs !== null
          ? formatRadarExpiryLabel(activeExpiresMs, locale)
          : locale === "zh-CN"
            ? "常规监测"
            : "Idle",
      details,
    },
    recentItems,
  };
}

export async function buildQuotaRadarUsageReport(
  provider: MemoryStorageProvider,
  options: {
    locale?: StudioLocale;
    nowMs?: number;
    timeoutMs?: number;
  } = {},
): Promise<UsageReport> {
  const locale: StudioLocale = options.locale ?? "en";
  const nowMs = options.nowMs ?? Date.now();
  const timeoutMs = options.timeoutMs ?? 3500;

  let rows: MemoryItem[];
  try {
    rows = await provider.searchByTags({
      tags: [QUOTA_RADAR_TAG],
      matchAll: false,
      store: "global",
      limit: 5,
      timeoutMs,
    });
  } catch {
    return {
      status: "error",
      error: locale === "zh-CN" ? "记忆存储暂不可达" : "Memory storage temporarily unreachable",
      retryAt: new Date(nowMs + 60_000).toISOString(),
    };
  }

  const active = pickLatestActiveQuotaRadar(rows, nowMs);
  const parsed = active.length > 0 ? parseQuotaRadarEntries(active[0], locale, nowMs) : [];

  if (parsed.length > 0) {
    const expiresMs = parseQuotaRadarExpiresMs(active[0].content);
    return {
      status: "available",
      planLabel:
        expiresMs !== null
          ? formatRadarExpiryLabel(expiresMs, locale)
          : locale === "zh-CN"
            ? "TTL 雷达"
            : "TTL Radar",
      observedAt: parsed[0].updatedIso ?? undefined,
      windows: [],
      balances: [],
      details: parsed.map(({ id, label, value, tone }) => ({ id, label, value, tone })),
    };
  }

  return {
    status: "available",
    planLabel: locale === "zh-CN" ? "常规监测" : "Idle",
    windows: [],
    balances: [],
    details: [
      {
        id: "quota_radar_idle",
        label: locale === "zh-CN" ? "状态" : "Status",
        value:
          locale === "zh-CN"
            ? "暂无活跃的临时额度或重置提醒"
            : "No active quota reset or advisory notes",
        tone: "default",
      },
    ],
  };
}
