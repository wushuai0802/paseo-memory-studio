import type { MemoryItem } from "./contracts.js";
import type { StudioLocale } from "./i18n.js";

export const QUOTA_RADAR_TAG = "quota-radar";
export const QUOTA_RADAR_SLOT = "slot:global:quota-radar";

export type QuotaRadarTone = "default" | "ok" | "warning" | "danger";

export interface QuotaRadarEntryDetail {
  id: string;
  providerLabel: string;
  confidence: string;
  confidenceKey: "official" | "cross_checked" | "unverified" | "advisory";
  summary: string;
  label: string;
  value: string;
  tone: QuotaRadarTone;
  expiresIso: string;
  updatedIso: string | null;
}

/**
 * Returns true if the tags or slot identify a temporary TTL Quota & Advisory Radar record.
 */
export function isQuotaRadarTags(tags: readonly string[], slot?: string | null): boolean {
  if (typeof slot === "string" && slot.trim().toLowerCase() === QUOTA_RADAR_SLOT) {
    return true;
  }
  for (const rawTag of tags) {
    const tag = rawTag.trim().toLowerCase();
    if (tag === QUOTA_RADAR_TAG || tag === QUOTA_RADAR_SLOT) {
      return true;
    }
  }
  return false;
}

export function isQuotaRadarItem(
  item: Pick<MemoryItem, "tags"> & { memoryType?: string | null },
): boolean {
  if (item.memoryType?.toLowerCase() === "quota_radar") {
    return true;
  }
  return isQuotaRadarTags(item.tags);
}

/**
 * Strictly parses ISO-8601 date or timestamp (date-only defaults to 23:59:59Z).
 * Invalid dates fail closed and return null.
 */
export function parseIsoTimestampMs(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const probe = new Date(Date.UTC(year, month - 1, day));
    if (
      probe.getUTCFullYear() !== year ||
      probe.getUTCMonth() !== month - 1 ||
      probe.getUTCDate() !== day
    ) {
      return null;
    }
    const ts = Date.parse(`${trimmed}T23:59:59Z`);
    return Number.isFinite(ts) ? ts : null;
  }

  const dtMatch =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(
      trimmed,
    );
  if (!dtMatch) return null;

  const year = Number(dtMatch[1]);
  const month = Number(dtMatch[2]);
  const day = Number(dtMatch[3]);
  const hour = Number(dtMatch[4]);
  const minute = Number(dtMatch[5]);
  const second = dtMatch[6] !== undefined ? Number(dtMatch[6]) : 0;
  const msPart = dtMatch[7] !== undefined ? `.${dtMatch[7].padEnd(3, "0")}` : "";
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }

  let tz = dtMatch[8] ?? "Z";
  if (/^[+-]\d{4}$/.test(tz)) {
    tz = `${tz.slice(0, 3)}:${tz.slice(3)}`;
  } else if (/^[+-]\d{2}:\d{2}$/.test(tz)) {
    const tzHour = Number(tz.slice(1, 3));
    const tzMin = Number(tz.slice(4, 6));
    if (tzHour > 23 || tzMin > 59) return null;
  }

  const normalized = `${dtMatch[1]}-${dtMatch[2]}-${dtMatch[3]}T${dtMatch[4]}:${dtMatch[5]}:${String(second).padStart(2, "0")}${msPart}${tz.toUpperCase() === "Z" ? "Z" : tz}`;
  const ts = Date.parse(normalized);
  return Number.isFinite(ts) ? ts : null;
}

export function parseQuotaRadarExpiresMs(content: string): number | null {
  const match = /\bexpires\s*:\s*([^\s|\]]+)/i.exec(content);
  if (!match?.[1]) return null;
  return parseIsoTimestampMs(match[1]);
}

export function resolveQuotaRadarTimestampMs(
  item: Pick<MemoryItem, "content" | "updatedAtIso" | "createdAtIso">,
): number {
  const updatedMatch = /\bupdated\s*:\s*([^\s|\]]+)/i.exec(item.content);
  if (updatedMatch?.[1]) {
    const parsed = parseIsoTimestampMs(updatedMatch[1]);
    if (parsed !== null) return parsed;
  }
  if (item.updatedAtIso) {
    const ts = Date.parse(item.updatedAtIso);
    if (Number.isFinite(ts)) return ts;
  }
  if (item.createdAtIso) {
    const ts = Date.parse(item.createdAtIso);
    if (Number.isFinite(ts)) return ts;
  }
  return 0;
}

export function isQuotaRadarExpired(
  item: Pick<MemoryItem, "content">,
  nowMs = Date.now(),
): boolean {
  const exp = parseQuotaRadarExpiresMs(item.content);
  return exp === null || exp <= nowMs;
}

export function pickLatestActiveQuotaRadar(
  items: MemoryItem[],
  nowMs = Date.now(),
): MemoryItem[] {
  const active = items
    .map((item, idx) => ({
      item,
      idx,
      expiresMs: parseQuotaRadarExpiresMs(item.content),
      updatedMs: resolveQuotaRadarTimestampMs(item),
    }))
    .filter(
      (entry): entry is { item: MemoryItem; idx: number; expiresMs: number; updatedMs: number } =>
        entry.expiresMs !== null && entry.expiresMs > nowMs,
    )
    .sort(
      (a, b) =>
        b.updatedMs - a.updatedMs || b.expiresMs - a.expiresMs || a.idx - b.idx,
    );

  return active.length > 0 ? [active[0].item] : [];
}

function slugKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || "entry";
}

function normalizeConfidence(
  raw: string,
  locale: StudioLocale,
): { key: QuotaRadarEntryDetail["confidenceKey"]; label: string; short: string } {
  if (/官方确认|\bofficial\b|\bconfirmed\b/i.test(raw)) {
    return {
      key: "official",
      label: locale === "zh-CN" ? "官方确认" : "Official",
      short: locale === "zh-CN" ? "[官方]" : "[OFF]",
    };
  }
  if (/单源待证|社区转述|待核实|\bunverified\b|rumor|community|single[- ]?source/i.test(raw)) {
    return {
      key: "unverified",
      label: locale === "zh-CN" ? "单源待证" : "Unverified",
      short: locale === "zh-CN" ? "[待证]" : "[UNV]",
    };
  }
  if (/多源交叉|cross[- ]?check|\bverified\b|\bcorroborated\b/i.test(raw)) {
    return {
      key: "cross_checked",
      label: locale === "zh-CN" ? "多源交叉" : "Cross-checked",
      short: locale === "zh-CN" ? "[交叉]" : "[CHK]",
    };
  }
  return {
    key: "advisory",
    label: locale === "zh-CN" ? "参考情报" : "Advisory",
    short: locale === "zh-CN" ? "[参考]" : "[ADV]",
  };
}

function inferTone(text: string): QuotaRadarTone {
  if (/异常扣减|异常|故障|outage|incident|degraded|error/i.test(text)) {
    return "danger";
  }
  const hasAction = /预计|优先用完|优先消耗|不累计|use first|burn before|expir|cap|limit|reset/i.test(
    text,
  );
  if (/常规|无活跃|暂无|normal|routine|steady|no active/i.test(text) && !hasAction) {
    return "default";
  }
  if (hasAction || /截止|deadline|before/i.test(text)) {
    return "warning";
  }
  if (/2x|双倍|加成|限免|bonus|promo|boost|free/i.test(text)) {
    return "ok";
  }
  return "default";
}

export function formatRadarExpiryLabel(expiresMs: number, locale: StudioLocale = "en"): string {
  const d = new Date(expiresMs);
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const min = String(d.getUTCMinutes()).padStart(2, "0");
  return locale === "zh-CN" ? `至${mm}-${dd} ${hh}:${min} UTC` : `until ${mm}-${dd} ${hh}:${min} UTC`;
}

/**
 * Parses a single active slot:global:quota-radar item into structured advisory rows.
 */
export function parseQuotaRadarEntries(
  item: Pick<MemoryItem, "content" | "updatedAtIso" | "createdAtIso">,
  locale: StudioLocale = "en",
  nowMs = Date.now(),
): QuotaRadarEntryDetail[] {
  const expiresMs = parseQuotaRadarExpiresMs(item.content);
  if (expiresMs === null || expiresMs <= nowMs) return [];

  const expiresMatch = /\bexpires\s*:\s*([^\s|\]]+)/i.exec(item.content);
  const expiresIso = expiresMatch?.[1]?.trim() || new Date(expiresMs).toISOString();
  const updatedMatch = /\bupdated\s*:\s*([^\s|\]]+)/i.exec(item.content);
  const updatedIso = updatedMatch?.[1]?.trim() || item.updatedAtIso || item.createdAtIso || null;

  const body = item.content.replace(/^\[QUOTA RADAR[^\]]*\]\s*/i, "").trim();
  if (!body) return [];

  const segments = /[｜|]/.test(body)
    ? body.split(/[｜|]+/)
    : body.split(/(?=\b(?:1\.|2\.|3\.|4\.)\s*)/);

  const out: QuotaRadarEntryDetail[] = [];
  const seen = new Set<string>();

  for (const rawSeg of segments) {
    const seg = rawSeg.replace(/\s+/g, " ").trim();
    if (!seg) continue;

    const withoutNum = seg.replace(/^\d+[.、]\s*/, "").trim();
    const m = /^([^:(（：|]+?)\s*(?:[（(]([^）)]+)[）)])?\s*[:：]\s*(.+)$/.exec(withoutNum);
    const providerLabel = (m?.[1] ?? "Advisory").trim().slice(0, 32);
    const confRaw = m?.[2] ?? withoutNum;
    const summary = (m?.[3] ?? withoutNum).replace(/\s+/g, " ").trim();
    if (!summary) continue;

    const key = slugKey(providerLabel);
    if (seen.has(key)) continue;
    seen.add(key);

    const conf = normalizeConfidence(confRaw, locale);
    const tone = inferTone(summary);
    out.push({
      id: `radar.entry.${key}`,
      providerLabel,
      confidence: conf.label,
      confidenceKey: conf.key,
      summary,
      label: providerLabel,
      value: `${conf.short} ${summary}`,
      tone,
      expiresIso,
      updatedIso,
    });
  }

  return out;
}

/**
 * Formats the single-line launch injection block for active radar context.
 */
export function formatQuotaRadarSection(
  items: MemoryItem[],
  locale: StudioLocale = "en",
  maxLineChars = 180,
): string {
  if (items.length === 0) return "";
  const item = items[0];
  const hash = item.contentHash.slice(0, 8);
  const expMs = parseQuotaRadarExpiresMs(item.content);
  const badge = expMs !== null ? formatRadarExpiryLabel(expMs, locale) : "";
  const prefix = `- (#${hash}${badge ? `, ${badge}` : ""}) `;
  const stripped = item.content.replace(/^\[QUOTA RADAR[^\]]*\]\s*/i, "").trim();
  const collapsed = (stripped || item.content).replace(/\s+/g, " ").trim();
  const bodyBudget = Math.max(24, maxLineChars - prefix.length);
  const compactBody =
    collapsed.length <= bodyBudget
      ? collapsed
      : `${collapsed.slice(0, Math.max(12, bodyBudget - 1)).trimEnd()}…`;
  const heading = locale === "zh-CN" ? "额度与重置雷达" : "Quota & Reset Radar";
  return `### ${heading}\n${prefix}${compactBody}`;
}

/**
 * Composes canonical [QUOTA RADAR | updated:... | expires:...] payload content.
 */
export function composeQuotaRadarContent(input: {
  entries?: Array<{ provider: string; confidence?: string; summary: string }>;
  content?: string;
  updatedMs?: number;
  expiresMs: number;
}): string | null {
  const updatedIso = new Date(input.updatedMs ?? Date.now()).toISOString();
  const expiresIso = new Date(input.expiresMs).toISOString();

  let bodyText = "";
  if (Array.isArray(input.entries)) {
    const parts: string[] = [];
    for (const row of input.entries) {
      const provider = (row.provider ?? "").trim();
      const confidence = (row.confidence ?? "").trim();
      const summary = (row.summary ?? "").replace(/\s+/g, " ").trim();
      if (!provider || !summary) continue;
      parts.push(`${provider}${confidence ? `(${confidence})` : ""}: ${summary}`);
    }
    bodyText = parts.join(" | ");
  }

  if (!bodyText && typeof input.content === "string") {
    bodyText = input.content.trim();
  }
  if (!bodyText) return null;

  if (/^\[QUOTA RADAR/i.test(bodyText)) {
    return bodyText;
  }
  return `[QUOTA RADAR | updated:${updatedIso} | expires:${expiresIso}] ${bodyText}`;
}
