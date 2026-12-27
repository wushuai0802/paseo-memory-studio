import type { MemoryItem } from "../shared/contracts.js";
import { t, type StudioLocale } from "../shared/i18n.js";
import {
  formatQuotaRadarSection,
  isQuotaRadarItem,
  pickLatestActiveQuotaRadar,
  QUOTA_RADAR_TAG,
} from "../shared/quota-radar.js";
import type { WorkspaceMemoryScope } from "../shared/workspace-map.js";
import { resolveLiveWorkspaceScope } from "./registry-loader.js";
import type { MemoryStorageProvider } from "./storage/types.js";

export interface WorkspaceContextBundle {
  scope: WorkspaceMemoryScope;
  openNotes: MemoryItem[];
  canonicalItems: MemoryItem[];
  preferenceItems: MemoryItem[];
  mistakeItems: MemoryItem[];
  recentItems: MemoryItem[];
  quotaRadarItems: MemoryItem[];
  summaryMarkdown: string;
  systemPromptBlock: string;
  latencyMs: number;
}

const CONTEXT_CACHE_TTL_MS = 45_000;
const MAX_CACHE_ENTRIES = 32;
const contextCache = new Map<string, { expiresAt: number; bundle: WorkspaceContextBundle }>();

export function invalidateContextCache(): void {
  contextCache.clear();
}

export function getContextCacheSize(): number {
  return contextCache.size;
}

function pruneExpiredCache(now: number): void {
  for (const [key, entry] of contextCache) {
    if (entry.expiresAt <= now) {
      contextCache.delete(key);
    }
  }
  while (contextCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = contextCache.keys().next().value;
    if (oldestKey === undefined) break;
    contextCache.delete(oldestKey);
  }
}

function shorten(text: string, maxLen: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, Math.max(12, maxLen - 1)).trimEnd()}…`;
}

export function scoreScopeRelevance(item: MemoryItem, scope: WorkspaceMemoryScope): number {
  const lowerTags = item.tags.map((tag) => tag.toLowerCase());
  if (lowerTags.includes(scope.projectTag.toLowerCase())) return 4;
  if (lowerTags.includes(scope.projectSlug.toLowerCase())) return 3;
  for (const legacy of scope.legacyTags) {
    if (lowerTags.includes(legacy.toLowerCase())) return 3;
  }
  const haystack = `${lowerTags.join(" ")} ${item.content}`.toLowerCase();
  if (haystack.includes(scope.projectSlug.toLowerCase())) return 2;
  for (const legacy of scope.legacyTags) {
    if (haystack.includes(legacy.toLowerCase())) return 2;
  }
  if (item.store && item.store.toLowerCase() === scope.store.toLowerCase()) return 1;
  return 0;
}

function isOpenNoteForScope(item: MemoryItem, scope: WorkspaceMemoryScope): boolean {
  const lowerTags = item.tags.map((tag) => tag.toLowerCase());
  if (lowerTags.includes("global") || lowerTags.includes("project:global")) {
    return true;
  }
  const projectTags = lowerTags.filter((tag) => tag.startsWith("project:"));
  const matchSet = new Set(
    [
      scope.projectTag.toLowerCase(),
      scope.projectSlug.toLowerCase(),
      ...scope.legacyTags.map((tag) => tag.toLowerCase()),
    ].filter(Boolean),
  );
  if (lowerTags.some((tag) => matchSet.has(tag))) {
    return true;
  }
  if (projectTags.length > 0) {
    return false;
  }
  return scoreScopeRelevance(item, scope) >= 2;
}

function sortByScopeRelevance(
  items: MemoryItem[],
  scope: WorkspaceMemoryScope,
): MemoryItem[] {
  return items
    .map((item, idx) => ({ item, idx, rel: scoreScopeRelevance(item, scope) }))
    .sort((a, b) => b.rel - a.rel || a.idx - b.idx)
    .map((entry) => entry.item);
}

function buildSection(title: string, items: MemoryItem[], itemLimitLen: number): string {
  if (items.length === 0) return "";
  const lines = items.map((item) => {
    const hash = item.contentHash.slice(0, 8);
    const kind = item.memoryType ?? "memory";
    const store = item.store ? `[${item.store}] ` : "";
    return `- ${store}(${kind}, #${hash}) ${shorten(item.content, itemLimitLen)}`;
  });
  return `### ${title}\n${lines.join("\n")}`;
}

function fitBudget(sections: string[], maxChars: number): string {
  let out = "";
  for (const section of sections) {
    if (!section) continue;
    const candidate = out ? `${out}\n\n${section}` : section;
    if (candidate.length <= maxChars) {
      out = candidate;
    } else if (!out) {
      out = `${section.slice(0, Math.max(120, maxChars - 1)).trimEnd()}…`;
      break;
    } else {
      const remaining = maxChars - out.length - 3;
      if (remaining > 80) {
        out = `${out}\n\n${section.slice(0, remaining).trimEnd()}…`;
      }
      break;
    }
  }
  return out;
}

export async function fetchWorkspaceContext(input: {
  provider: MemoryStorageProvider;
  cwd?: string;
  query?: string;
  maxInjectChars?: number;
  timeoutMs?: number;
  limit?: number;
  bypassCache?: boolean;
  registryPath?: string;
  locale?: StudioLocale;
}): Promise<WorkspaceContextBundle> {
  const started = Date.now();
  const timeoutMs = input.timeoutMs ?? 2500;
  const maxInjectChars = input.maxInjectChars ?? 1800;
  const limit = input.limit ?? 4;
  const locale = input.locale ?? "en";
  const { scope } = resolveLiveWorkspaceScope(input.cwd, { filePath: input.registryPath });

  if (scope.sensitiveBlocked) {
    return {
      scope,
      openNotes: [],
      canonicalItems: [],
      preferenceItems: [],
      mistakeItems: [],
      recentItems: [],
      quotaRadarItems: [],
      summaryMarkdown: t(
        locale,
        `Workspace matched sensitive path protection (${scope.sensitiveReason ?? "blocked"}). Automatic memory read/write is disabled.`,
        `当前工作区命中高敏目录保护（${scope.sensitiveReason ?? "已熔断"}），已暂停自动读取与写入共享记忆。`,
      ),
      systemPromptBlock: "",
      latencyMs: Date.now() - started,
    };
  }

  const cacheKey = JSON.stringify([
    input.provider.mode,
    input.provider.label,
    input.cwd ?? "",
    input.query?.trim() ?? "",
    maxInjectChars,
    limit,
    scope.matchedRule,
    locale,
  ]);

  if (!input.bypassCache) {
    const cached = contextCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.bundle, latencyMs: 0 };
    }
  }

  const semanticQuery =
    input.query?.trim() || `${scope.label} ${scope.projectSlug} handoff baseline`;

  const [notesRes, domainRes, globalRes, prefRes, mistakeRes, semanticRes, radarRes] =
    await Promise.allSettled([
      input.provider.searchByTags({
        tags: ["pending-note", "status:open"],
        matchAll: true,
        store: "all",
        limit: 12,
        timeoutMs,
      }),
      scope.store !== "default" && scope.store !== "global"
        ? input.provider.searchByTags({
            tags: ["canonical"],
            matchAll: false,
            store: scope.store,
            limit: 3,
            timeoutMs,
          })
        : Promise.resolve([] as MemoryItem[]),
      input.provider.searchByTags({
        tags: ["canonical"],
        matchAll: false,
        store: "global",
        limit: 2,
        timeoutMs,
      }),
      input.provider.searchByTags({
        tags: ["user-preference"],
        matchAll: false,
        store: "global",
        limit: 4,
        timeoutMs,
      }),
      input.provider.searchByTags({
        tags: ["mistake-note"],
        matchAll: false,
        store: "all",
        limit: 6,
        timeoutMs,
      }),
      input.provider.searchSemantic({
        query: semanticQuery,
        store: "all",
        nResults: Math.max(limit * 2, 6),
        timeoutMs,
      }),
      input.provider.searchByTags({
        tags: [QUOTA_RADAR_TAG],
        matchAll: false,
        store: "global",
        limit: 3,
        timeoutMs,
      }),
    ]);

  const quotaRadarItems =
    radarRes.status === "fulfilled" ? pickLatestActiveQuotaRadar(radarRes.value) : [];

  const seen = new Set<string>();
  const takeUnique = (items: MemoryItem[], cap: number): MemoryItem[] => {
    const picked: MemoryItem[] = [];
    for (const item of items) {
      if (isQuotaRadarItem(item)) continue;
      if (seen.has(item.contentHash)) continue;
      seen.add(item.contentHash);
      picked.push(item);
      if (picked.length >= cap) break;
    }
    return picked;
  };

  const rawNotes =
    notesRes.status === "fulfilled"
      ? sortByScopeRelevance(
          notesRes.value.filter((item) => isOpenNoteForScope(item, scope)),
          scope,
        )
      : [];
  const openNotes = takeUnique(rawNotes, 3);

  const domainCanonical =
    domainRes.status === "fulfilled"
      ? takeUnique(sortByScopeRelevance(domainRes.value, scope), 3)
      : [];
  const globalCanonical =
    globalRes.status === "fulfilled" ? takeUnique(globalRes.value, 2) : [];
  const canonicalItems = [...domainCanonical, ...globalCanonical];

  const preferenceItems =
    prefRes.status === "fulfilled" ? takeUnique(prefRes.value, 2) : [];

  const rawMistakes =
    mistakeRes.status === "fulfilled" ? sortByScopeRelevance(mistakeRes.value, scope) : [];
  const mistakeItems = takeUnique(rawMistakes, 2);

  const rawRecent =
    semanticRes.status === "fulfilled" ? sortByScopeRelevance(semanticRes.value, scope) : [];
  const recentItems = takeUnique(rawRecent, limit);

  const headerSection = t(
    locale,
    `Workspace scope: store="${scope.store}", tags "${scope.projectTag}" / "${scope.projectSlug}", slot prefix "${scope.slotPrefix}".`,
    `工作区域映射：store="${scope.store}"，项目标签 "${scope.projectTag}" / "${scope.projectSlug}"，交接槽前缀 "${scope.slotPrefix}"。`,
  );

  const radarSection = formatQuotaRadarSection(quotaRadarItems, locale, 180);

  const mdSections = [
    headerSection,
    buildSection(t(locale, "Open Notes", "未完待办（Open Notes）"), openNotes, 180),
    buildSection(t(locale, "Canonical Cards", "权威卡片（Canonical）"), canonicalItems, 220),
    buildSection(t(locale, "User Preferences", "用户协作偏好（Preferences）"), preferenceItems, 160),
    radarSection,
    buildSection(t(locale, "Mistake Notes", "避坑笔记（Mistake Notes）"), mistakeItems, 200),
    buildSection(t(locale, "Related Handoffs", "近期相关记忆 / 交接"), recentItems, 180),
  ];

  const summaryMarkdown = fitBudget(mdSections, Math.max(maxInjectChars, 1200));

  const promptPrefix = `[Memory Studio | ${scope.label}]\n`;
  const promptBody = fitBudget(
    [
      headerSection,
      buildSection("Open Notes", openNotes, 170),
      buildSection("Canonical Cards", canonicalItems, 200),
      buildSection("User Preferences", preferenceItems, 150),
      radarSection,
      buildSection("Mistake Notes", mistakeItems, 180),
      buildSection("Related Handoffs", recentItems, 160),
      t(
        locale,
        `Convention: store/update with store="${scope.store}" and tag "${scope.projectTag}" (search across stores with store="all"). Never write secrets or credentials.`,
        `记忆约定：写入/更新请用 store="${scope.store}" 与标签 "${scope.projectTag}"（跨域检索请传 store="all"）；绝不写入密钥或凭据。`,
      ),
    ],
    Math.max(160, maxInjectChars - promptPrefix.length),
  );

  const totalCount =
    openNotes.length +
    canonicalItems.length +
    preferenceItems.length +
    quotaRadarItems.length +
    mistakeItems.length +
    recentItems.length;

  const systemPromptBlock = totalCount > 0 ? `${promptPrefix}${promptBody}` : "";

  const bundle: WorkspaceContextBundle = {
    scope,
    openNotes,
    canonicalItems,
    preferenceItems,
    mistakeItems,
    recentItems,
    quotaRadarItems,
    summaryMarkdown:
      summaryMarkdown ||
      t(
        locale,
        "No matching canonical cards, open notes, or handoffs found yet for this workspace.",
        "当前未检索到该工作区匹配的权威、待办或相关记忆。",
      ),
    systemPromptBlock,
    latencyMs: Date.now() - started,
  };

  if (totalCount > 0) {
    const now = Date.now();
    pruneExpiredCache(now);
    contextCache.set(cacheKey, { expiresAt: now + CONTEXT_CACHE_TTL_MS, bundle });
  }

  return bundle;
}
