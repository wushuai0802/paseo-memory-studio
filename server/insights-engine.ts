import type { MemoryItem } from "../shared/contracts.js";
import { t, type StudioLocale } from "../shared/i18n.js";
import type { MemoryProjectRegistry } from "../shared/project-registry.js";
import {
  BUILTIN_WRITABLE_STORES,
  canonicalProjectSlug,
  detectSecretPattern,
  redactSecrets,
  type WritableStore,
} from "../shared/workspace-map.js";
import type { AuditEntry } from "./audit-log.js";
import type { MemoryStorageProvider } from "./storage/types.js";

export type ThoughtIntent = "todo" | "habit" | "mistake" | "baseline" | "progress";

export interface AnalyzedThought {
  rawText: string;
  secretWarning: string | null;
  redactedPreview: string;
  intent: ThoughtIntent;
  intentLabel: string;
  projectSlug: string | null;
  projectTitle: string;
  store: WritableStore;
  kind: "note" | "preference" | "mistake" | "memory";
  memoryType: string;
  tags: string[];
  qualityScore: number;
  why: string;
  suggestedTitle: string;
}

export interface ProjectPulse {
  slug: string;
  label: string;
  store: WritableStore;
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
  store: WritableStore;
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

const INSIGHTS_CACHE_TTL_MS = 20_000;

let cachedInsights: {
  key: string;
  expiresAtMs: number;
  bundle: WorkspaceInsightsBundle;
} | null = null;

export function invalidateInsightsCache(): void {
  cachedInsights = null;
}

const INTENT_RULES: Array<{
  intent: ThoughtIntent;
  enLabel: string;
  zhLabel: string;
  pattern: RegExp;
  kind: "note" | "preference" | "mistake" | "memory";
  memoryType: string;
  baseTags: string[];
  qualityScore: number;
  enReason: string;
  zhReason: string;
}> = [
  {
    intent: "habit",
    enLabel: "Preference (global)",
    zhLabel: "习惯偏好 (global)",
    pattern:
      /(?:always|never forget|prefer|my habit|default to|from now on|以后|每次|总是|千万别|记住我喜欢|我的习惯|默认用|统一用|偏好|风格|先备份|不要自动|提醒我每次)/i,
    kind: "preference",
    memoryType: "user_preference",
    baseTags: ["user-preference", "preference", "global"],
    qualityScore: 0.9,
    enReason: "Detected a general workflow preference; routing to the global layer applies across all projects.",
    zhReason: "检测到通用合作习惯或偏好约束，建议写入 global 永久层，所有项目都会长期生效。",
  },
  {
    intent: "mistake",
    enLabel: "Pitfall / Mistake",
    zhLabel: "避坑红线 (mistake)",
    pattern:
      /(?:pitfall|gotcha|lesson|regression|crashed|hung|timeout|never run|do not directly|wrong:|mistake|root cause|踩坑|报错|翻车|教训|挂了|崩了|卡死|超时|不要直接|禁止|根因|异常)/i,
    kind: "mistake",
    memoryType: "mistake",
    baseTags: ["mistake-note", "error-replay", "mistake"],
    qualityScore: 0.85,
    enReason: "Detected a root cause or guardrail lesson; tagged as mistake-note so agents avoid repeating it.",
    zhReason: "检测到排障教训或禁止项，归类为避坑笔记 (mistake-note)，AI 下次遇到同场景时会自动规避。",
  },
  {
    intent: "baseline",
    enLabel: "Canonical Baseline",
    zhLabel: "项目基线 (canonical)",
    pattern:
      /(?:architecture|contract|spec|baseline|decision|decided|canonical|port is|schema|定版|架构|规范|契约|基线|结论|决定了|选型|端口是|路径在|最终方案|配置定为)/i,
    kind: "memory",
    memoryType: "decision",
    baseTags: ["canonical", "decision"],
    qualityScore: 0.85,
    enReason: "Detected an architectural decision or baseline truth suitable for long-term canonical retention.",
    zhReason: "检测到明确的定版决策或环境事实，适合存为项目权威基线（高权重长期保留）。",
  },
  {
    intent: "progress",
    enLabel: "Milestone",
    zhLabel: "阶段进展 (milestone)",
    pattern:
      /(?:completed|finished|fixed|deployed|verified|shipped|milestone|summary|完成了|搞定了|已修复|已上线|刚部署|做好了|验证通过|里程碑|阶段总结)/i,
    kind: "memory",
    memoryType: "milestone",
    baseTags: ["milestone", "progress"],
    qualityScore: 0.75,
    enReason: "Detected a completed milestone or progress update useful for future recaps.",
    zhReason: "检测到已完成事项或里程碑结论，存为阶段进展，可用于后续工作复盘汇总。",
  },
];

const DEFAULT_TODO_RULE = {
  intent: "todo" as ThoughtIntent,
  enLabel: "Todo / Idea (open)",
  zhLabel: "待办 / 想法 (open)",
  kind: "note" as const,
  memoryType: "pending_note",
  baseTags: ["pending-note", "status:open"],
  qualityScore: 0.7,
  enReason: "Classified as an actionable todo/idea; injected automatically when this workspace opens.",
  zhReason: "归类为项目待办/灵感备忘，下次打开对应项目会话时会自动推送给 AI 跟进。",
};

function findBestProject(text: string, registry: MemoryProjectRegistry) {
  const lower = text.toLowerCase();
  for (const proj of registry.projects) {
    const pathNames = proj.pathPatterns
      .map((p) => p.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "")
      .filter((s) => s.length >= 2);
    const candidates = [
      proj.projectSlug,
      proj.label,
      ...(proj.legacyTags ?? []),
      ...pathNames,
    ];
    if (candidates.some((c) => c && c.length >= 2 && lower.includes(c.toLowerCase()))) {
      return proj;
    }
  }
  return null;
}

function buildSuggestedTitle(text: string, locale: StudioLocale): string {
  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? "";
  if (firstLine.length <= 42) {
    return firstLine || t(locale, "Untitled Memory", "未命名记录");
  }
  return `${firstLine.slice(0, 41)}…`;
}

export function analyzeThought(
  rawText: string,
  registry: MemoryProjectRegistry,
  locale: StudioLocale = "en",
): AnalyzedThought {
  const trimmed = rawText.trim();
  const secretWarning = detectSecretPattern(trimmed);
  const { text: redactedPreview } = redactSecrets(trimmed);

  const matchedRule =
    INTENT_RULES.find((r) => r.pattern.test(trimmed)) ?? DEFAULT_TODO_RULE;

  const matchedProject = findBestProject(trimmed, registry);

  const store: WritableStore =
    matchedRule.intent === "habit"
      ? "global"
      : matchedProject?.store ?? "default";

  const projectSlug = matchedProject ? canonicalProjectSlug(matchedProject.projectSlug) : null;
  const projectTitle =
    matchedRule.intent === "habit"
      ? t(locale, "Global Preferences (Cross-project)", "全局个人偏好 (跨项目)")
      : matchedProject?.label ?? t(locale, "General Workspace (default)", "通用跨项目 (default)");

  const tagSet = new Set<string>(matchedRule.baseTags.map((tag) => tag.toLowerCase()));
  if (matchedRule.intent === "habit") {
    tagSet.add("global");
    if (projectSlug) {
      tagSet.add(`project:${projectSlug}`);
    }
  } else if (matchedProject) {
    tagSet.add(`project:${projectSlug}`);
    tagSet.add(projectSlug!);
    for (const rawTag of matchedProject.legacyTags ?? []) {
      const clean = rawTag.trim().toLowerCase();
      if (clean && !clean.startsWith("slot:")) {
        tagSet.add(clean);
      }
    }
  }

  const whyParts = [locale === "zh-CN" ? matchedRule.zhReason : matchedRule.enReason];
  if (matchedRule.intent === "habit") {
    whyParts.push(
      t(locale, "Target store locked to global.", "目标库锁定为 global（最高通用优先级）。"),
    );
  } else if (matchedProject) {
    whyParts.push(
      t(
        locale,
        `Matched project "${matchedProject.label}" -> store "${store}".`,
        `已识别关联项目「${matchedProject.label}」，目标库设为 ${store}。`,
      ),
    );
  } else {
    whyParts.push(
      t(
        locale,
        "No project matched; defaulted to 'default' store (you can override manually).",
        "未点名具体项目，暂归入 default 通用工作区，你也可以手动指定归属项目。",
      ),
    );
  }
  if (secretWarning) {
    whyParts.unshift(
      t(
        locale,
        `Secret detected (${secretWarning}); blocked until redacted.`,
        `⚠️ ${secretWarning}，保存前已自动拦截/建议脱敏。`,
      ),
    );
  }

  return {
    rawText: trimmed,
    secretWarning,
    redactedPreview,
    intent: matchedRule.intent,
    intentLabel: locale === "zh-CN" ? matchedRule.zhLabel : matchedRule.enLabel,
    projectSlug,
    projectTitle,
    store,
    kind: matchedRule.kind,
    memoryType: matchedRule.memoryType,
    tags: [...tagSet],
    qualityScore: matchedRule.qualityScore,
    why: whyParts.join(" "),
    suggestedTitle: buildSuggestedTitle(redactedPreview, locale),
  };
}

function itemMatchesProject(
  item: MemoryItem,
  slug: string,
  rawSlug: string,
  extraTags: string[],
  knownStores: Set<string>,
): boolean {
  const canonical = canonicalProjectSlug(slug);
  const tagSet = new Set(item.tags.map((tag: string) => tag.toLowerCase()));
  if (
    tagSet.has(canonical.toLowerCase()) ||
    tagSet.has(rawSlug.toLowerCase()) ||
    tagSet.has(`project:${canonical.toLowerCase()}`) ||
    tagSet.has(`project:${rawSlug.toLowerCase()}`)
  ) {
    return true;
  }
  for (const tag of extraTags) {
    const clean = tag.toLowerCase();
    if (clean && !knownStores.has(clean) && tagSet.has(clean)) {
      return true;
    }
  }
  return false;
}

function isCanonicalItem(item: MemoryItem): boolean {
  if (
    item.tags.some(
      (tag: string) =>
        tag.toLowerCase() === "canonical" || tag.toLowerCase().startsWith("slot:"),
    )
  ) {
    return true;
  }
  return item.memoryType === "decision" || item.memoryType === "reference";
}

function isMistakeItem(item: MemoryItem): boolean {
  if (item.memoryType === "mistake") return true;
  return item.tags.some((tag: string) => {
    const low = tag.toLowerCase();
    return (
      low === "mistake-note" ||
      low === "error-replay" ||
      low === "mistake" ||
      low === "anti-pattern" ||
      low === "lesson"
    );
  });
}

function oneLineSnippet(content: string, maxLen = 90): string {
  const clean = content
    .replace(/^\[[^\]]+\]\s*/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

function extractHandoffNextStep(content: string): string | null {
  const match = content.match(
    /(?:下一步|Next Step(?:s)?|待续|遗留问题|待确认|Blockers|TODO)[：:]\s*([^\r\n]+)/i,
  );
  if (match?.[1]) {
    return oneLineSnippet(match[1], 110);
  }
  return null;
}

function pickBestTimestamp(items: MemoryItem[]): string | null {
  let bestIso: string | null = null;
  let bestMs = 0;
  for (const item of items) {
    const iso = item.updatedAtIso ?? item.createdAtIso;
    if (!iso) continue;
    const ms = Date.parse(iso);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      bestIso = iso;
    }
  }
  return bestIso;
}

export async function buildWorkspaceInsights(input: {
  provider: MemoryStorageProvider;
  registry: MemoryProjectRegistry;
  auditEvents: AuditEntry[];
  timeoutMs?: number;
  bypassCache?: boolean;
  locale?: StudioLocale;
}): Promise<WorkspaceInsightsBundle> {
  const locale = input.locale ?? "en";
  const cacheKey = `${input.provider.mode}::${input.provider.label}::${input.registry.projects.length}::${locale}`;
  if (
    !input.bypassCache &&
    cachedInsights &&
    cachedInsights.key === cacheKey &&
    Date.now() < cachedInsights.expiresAtMs
  ) {
    return cachedInsights.bundle;
  }

  const startedAt = Date.now();
  const timeoutMs = Math.min(Math.max(input.timeoutMs ?? 8000, 1500), 12000);
  const degradedStores: string[] = [];

  const allStores = Array.from(
    new Set<WritableStore>([
      ...BUILTIN_WRITABLE_STORES,
      ...input.registry.projects.map((p) => p.store),
    ]),
  );
  const knownStoreSet = new Set<string>(allStores);
  const nonDefaultStores = allStores.filter((s) => s !== "default");

  const storeTotals: Record<string, number> = {};
  const recentByStore = new Map<WritableStore, MemoryItem[]>();

  // Fetch non-default stores in bounded waves of <=4 concurrent requests
  for (let i = 0; i < nonDefaultStores.length; i += 4) {
    const batch = nonDefaultStores.slice(i, i + 4);
    const wave = await Promise.allSettled(
      batch.map((store) =>
        input.provider
          .listMemoriesPage({
            store,
            page: 1,
            pageSize: 50,
            timeoutMs,
          })
          .then((res) => ({ store, res })),
      ),
    );
    for (let j = 0; j < batch.length; j += 1) {
      const store = batch[j]!;
      const settled = wave[j];
      if (settled?.status === "fulfilled") {
        storeTotals[store] = settled.value.res.total;
        recentByStore.set(store, settled.value.res.items);
      } else {
        storeTotals[store] = 0;
        recentByStore.set(store, []);
        degradedStores.push(store);
      }
    }
  }

  // Second wave (<=4 concurrent): default store first page + cross-store open/done/mistake indexes
  const [defaultPageRes, openTagRes, doneTagRes, mistakeTagRes] = await Promise.allSettled([
    input.provider.listMemoriesPage({
      store: "default",
      page: 1,
      pageSize: 20,
      timeoutMs,
    }),
    input.provider.searchByTags({
      tags: ["pending-note", "status:open"],
      matchAll: true,
      store: "all",
      limit: 30,
      timeoutMs,
    }),
    input.provider.searchByTags({
      tags: ["pending-note", "status:done"],
      matchAll: true,
      store: "all",
      limit: 20,
      timeoutMs,
    }),
    input.provider.searchByTags({
      tags: ["mistake-note", "mistake"],
      matchAll: false,
      store: "all",
      limit: 25,
      timeoutMs,
    }),
  ]);

  if (defaultPageRes.status === "fulfilled") {
    storeTotals.default = defaultPageRes.value.total;
    recentByStore.set("default", defaultPageRes.value.items);
  } else {
    storeTotals.default = 0;
    recentByStore.set("default", []);
    degradedStores.push("default");
  }

  const openTodoMap = new Map<string, MemoryItem>();
  if (openTagRes.status === "fulfilled") {
    for (const item of openTagRes.value) {
      openTodoMap.set(item.contentHash, item);
    }
  }

  const doneTodoHashes = new Set<string>();
  if (doneTagRes.status === "fulfilled") {
    for (const item of doneTagRes.value) {
      doneTodoHashes.add(item.contentHash);
    }
  }

  const mistakeMap = new Map<string, MemoryItem>();
  if (mistakeTagRes.status === "fulfilled") {
    for (const item of mistakeTagRes.value) {
      mistakeMap.set(item.contentHash, item);
    }
  }

  for (const items of recentByStore.values()) {
    for (const item of items) {
      const tagSet = new Set(item.tags.map((tag: string) => tag.toLowerCase()));
      if (tagSet.has("pending-note") || item.memoryType === "pending_note") {
        if (tagSet.has("status:done")) {
          doneTodoHashes.add(item.contentHash);
        } else if (tagSet.has("status:open")) {
          openTodoMap.set(item.contentHash, item);
        }
      }
      if (isMistakeItem(item)) {
        mistakeMap.set(item.contentHash, item);
      }
    }
  }

  const openTodos = [...openTodoMap.values()];
  const doneTodoCount = doneTodoHashes.size;

  const globalItems = recentByStore.get("global") ?? [];
  const habitItems = globalItems.filter(
    (item) =>
      item.memoryType === "user_preference" ||
      item.tags.some((tag: string) => {
        const low = tag.toLowerCase();
        return low === "user-preference" || low === "preference" || low === "user_preference";
      }),
  );

  const recentMistakes = [...mistakeMap.values()].sort((a, b) => {
    const ta = Date.parse(b.updatedAtIso ?? b.createdAtIso ?? "") || 0;
    const tb = Date.parse(a.updatedAtIso ?? a.createdAtIso ?? "") || 0;
    return ta - tb;
  });

  const nowMs = Date.now();
  const sevenDaysAgo = nowMs - 7 * 86_400_000;
  let recent7dInjects = 0;
  let recent7dWrites = 0;
  for (const entry of input.auditEvents) {
    const entryMs = Date.parse(entry.ts);
    if (!Number.isFinite(entryMs) || entryMs < sevenDaysAgo) continue;
    if (entry.action === "inject") recent7dInjects += 1;
    if (
      entry.action === "store" ||
      entry.action === "note" ||
      entry.action === "preference" ||
      entry.action === "handoff"
    ) {
      recent7dWrites += 1;
    }
  }

  const projectPulse: ProjectPulse[] = input.registry.projects.map((proj) => {
    const canon = canonicalProjectSlug(proj.projectSlug);
    const pool = recentByStore.get(proj.store) ?? [];
    const matchedRecent = pool.filter((item) =>
      itemMatchesProject(item, canon, proj.projectSlug, proj.legacyTags ?? [], knownStoreSet),
    );
    const matchedOpenTodos = openTodos.filter(
      (item) =>
        item.store === proj.store &&
        itemMatchesProject(item, canon, proj.projectSlug, proj.legacyTags ?? [], knownStoreSet),
    );
    const matchedMistakes = recentMistakes.filter((item) =>
      itemMatchesProject(item, canon, proj.projectSlug, proj.legacyTags ?? [], knownStoreSet),
    );

    const hasCanonical = matchedRecent.some(isCanonicalItem);
    const lastUpdatedIso = pickBestTimestamp([...matchedOpenTodos, ...matchedRecent]);
    const latestItem = matchedOpenTodos[0] ?? matchedRecent[0] ?? null;

    let status: ProjectPulse["status"] = "idle";
    if (matchedOpenTodos.length > 0) {
      status = "pending";
    } else if (lastUpdatedIso && Date.parse(lastUpdatedIso) >= sevenDaysAgo) {
      status = "active";
    } else if (!hasCanonical && matchedRecent.length === 0) {
      status = "missing_baseline";
    }

    return {
      slug: proj.projectSlug,
      label: proj.label,
      store: proj.store,
      workspace: proj.pathPatterns[0] ?? "",
      openTodoCount: matchedOpenTodos.length,
      recentCount: matchedRecent.length,
      lastUpdatedIso,
      latestSummary: latestItem ? oneLineSnippet(latestItem.content, 88) : null,
      hasCanonical,
      mistakeCount: matchedMistakes.length,
      status,
    };
  });

  const statusRank: Record<ProjectPulse["status"], number> = {
    pending: 0,
    active: 1,
    idle: 2,
    missing_baseline: 3,
  };
  projectPulse.sort((a, b) => statusRank[a.status] - statusRank[b.status]);

  const suggestions: WorkspaceSuggestion[] = [];

  for (const todo of openTodos.slice(0, 3)) {
    const guessedProj = projectPulse.find((p) => {
      const canon = canonicalProjectSlug(p.slug);
      return todo.tags.some((tag: string) => {
        const low = tag.toLowerCase();
        return low === canon.toLowerCase() || low === `project:${canon.toLowerCase()}`;
      });
    });
    suggestions.push({
      id: `todo-${todo.contentHash.slice(0, 10)}`,
      kind: "todo",
      priority: "high",
      title: t(
        locale,
        `Open todo: ${oneLineSnippet(todo.content, 44)}`,
        `待办跟进：${oneLineSnippet(todo.content, 44)}`,
      ),
      detail: guessedProj
        ? t(
            locale,
            `Project "${guessedProj.label}" (${todo.store}). Mark done when completed to free prompt space.`,
            `归属项目「${guessedProj.label}」(${todo.store})，完成后点一下勾选即可释放上下文位置。`,
          )
        : t(
            locale,
            `Pending todo stored in '${todo.store}'.`,
            `位于 ${todo.store} 库的未完成待办。`,
          ),
      projectSlug: guessedProj?.slug ?? null,
      store: todo.store || "default",
      actionLabel: t(locale, "Open", "去处理"),
      actionType: "open_project",
      payload: { contentHash: todo.contentHash },
    });
  }

  const allRecentItems = allStores.flatMap((s) => recentByStore.get(s) ?? []);
  for (const item of allRecentItems) {
    if (suggestions.length >= 6) break;
    const isHandoff =
      item.memoryType === "milestone" ||
      item.tags.some(
        (tag: string) =>
          tag.toLowerCase().includes("handoff") || tag.toLowerCase().startsWith("slot:"),
      );
    if (!isHandoff) continue;
    const nextHint = extractHandoffNextStep(item.content);
    if (!nextHint) continue;
    const guessedProj = projectPulse.find((p) =>
      itemMatchesProject(item, canonicalProjectSlug(p.slug), p.slug, [], knownStoreSet),
    );
    suggestions.push({
      id: `handoff-${item.contentHash.slice(0, 10)}`,
      kind: "handoff_next",
      priority: "high",
      title: t(
        locale,
        `Relay next step: ${guessedProj?.label ?? item.store ?? "default"}`,
        `接力待续：${guessedProj?.label ?? item.store ?? "default"}`,
      ),
      detail: nextHint,
      projectSlug: guessedProj?.slug ?? null,
      store: item.store || "default",
      actionLabel: t(locale, "Open Project", "打开项目记忆"),
      actionType: "open_project",
    });
  }

  if (habitItems.length === 0) {
    suggestions.push({
      id: "starter-habit",
      kind: "habit",
      priority: "medium",
      title: t(locale, "No global preferences configured yet", "尚未建立通用「习惯 / 偏好」"),
      detail: t(
        locale,
        "Visit Habits & Mistakes to add 1-2 universal preferences (such as coding style or backup rules) injected into every session.",
        "建议去「习惯与避坑」一键启用 1-2 条常用习惯（例如：先备份再改配置、简洁回答），让每个 AI 会话直接懂你的风格。",
      ),
      projectSlug: null,
      store: "global",
      actionLabel: t(locale, "Configure Habits", "去配置习惯"),
      actionType: "open_habits",
    });
  }

  for (const proj of projectPulse.filter((p) => p.status === "missing_baseline").slice(0, 2)) {
    suggestions.push({
      id: `baseline-${proj.slug}`,
      kind: "baseline",
      priority: "low",
      title: t(
        locale,
        `"${proj.label}" has no canonical baseline yet`,
        `「${proj.label}」暂无核心基线`,
      ),
      detail: t(
        locale,
        `Store '${proj.store}' has no canonical card for this workspace yet. Record settled ports, paths, or conventions.`,
        `当前 ${proj.store} 库里还没有标记为 canonical 的规范记忆。遇到稳定方案或端口路径时，随手记一句定版结论。`,
      ),
      projectSlug: proj.slug,
      store: proj.store,
      actionLabel: t(locale, "Add Baseline", "去补充基线"),
      actionType: "open_project",
    });
  }

  if ((storeTotals.default ?? 0) >= 200) {
    suggestions.push({
      id: "cleanup-default",
      kind: "cleanup",
      priority: "low",
      title: t(
        locale,
        `Default store has ${storeTotals.default} memories`,
        `default 主库已有 ${storeTotals.default} 条历史积累`,
      ),
      detail: t(
        locale,
        "Review older notes in batches: promote useful knowledge to canonical or archive stale noise.",
        "已支持按批次抽检最老记录：把还用得上的老知识一键「升为基线」，过期噪音两步软删归档，检索更准更快。",
      ),
      projectSlug: null,
      store: "default",
      actionLabel: t(locale, "Review Batch", "按批梳理"),
      actionType: "open_cleanup",
    });
  }

  const totalMemories = Object.values(storeTotals).reduce((acc, n) => acc + n, 0);
  const storeBreakdown = Object.entries(storeTotals)
    .map(([k, v]) => `${k}: ${v}`)
    .join(" / ");

  const digestLines: string[] =
    locale === "zh-CN"
      ? [
          `# Memory Studio 工作台复盘简报 (${new Date().toISOString().slice(0, 10)})`,
          "",
          `- **知识库总规模**：${totalMemories} 条（${storeBreakdown}）`,
          `- **当前状态**：未完成待办 ${openTodos.length} 条｜已完成 ${doneTodoCount} 条｜通用习惯 ${habitItems.length} 条｜避坑红线 ${recentMistakes.length} 条`,
          `- **近 7 天联动**：自动注入上下文 ${recent7dInjects} 次，写库/记一笔 ${recent7dWrites} 次`,
          "",
          "## 活跃项目与重点进展",
          ...projectPulse
            .filter((p) => p.status === "pending" || p.status === "active" || p.hasCanonical)
            .slice(0, 8)
            .map(
              (p) =>
                `- **${p.label}** (${p.store})：待办 ${p.openTodoCount} 条 · 最近记录 ${p.recentCount} 条${p.latestSummary ? ` — ${p.latestSummary}` : ""}`,
            ),
          "",
          "## 下一步建议行动",
          ...suggestions.slice(0, 5).map((s) => `- [${s.priority.toUpperCase()}] ${s.title}：${s.detail}`),
        ]
      : [
          `# Memory Studio Workspace Digest (${new Date().toISOString().slice(0, 10)})`,
          "",
          `- **Total Memories**: ${totalMemories} (${storeBreakdown})`,
          `- **Current State**: ${openTodos.length} open todos | ${doneTodoCount} completed | ${habitItems.length} habits | ${recentMistakes.length} mistake notes`,
          `- **7-Day Activity**: ${recent7dInjects} context injections, ${recent7dWrites} memory writes`,
          "",
          "## Active Projects",
          ...projectPulse
            .filter((p) => p.status === "pending" || p.status === "active" || p.hasCanonical)
            .slice(0, 8)
            .map(
              (p) =>
                `- **${p.label}** (${p.store}): ${p.openTodoCount} open todos · ${p.recentCount} recent${p.latestSummary ? ` — ${p.latestSummary}` : ""}`,
            ),
          "",
          "## Suggested Next Actions",
          ...suggestions.slice(0, 5).map((s) => `- [${s.priority.toUpperCase()}] ${s.title}: ${s.detail}`),
        ];

  const digestMarkdown = digestLines.join("\n");

  const aiCoachPrompt =
    locale === "zh-CN"
      ? [
          "请以我的研发与效率顾问身份，结合以下长期记忆库真实状态，给我一份简洁可执行的工作复盘建议：",
          "1. 帮我排一下当前未完成待办的合理优先级；",
          "2. 指出哪些项目还缺少清晰的定版基线或容易遗漏交接；",
          "3. 建议我还应该补充哪 1~2 条个人工作习惯或避坑规则。",
          "",
          "--- 实时工作台数据 ---",
          digestMarkdown,
        ].join("\n")
      : [
          "Acting as my engineering productivity advisor, review this live Memory Studio digest and suggest:",
          "1. A practical priority order for open todos;",
          "2. Projects missing canonical baselines or handoff notes;",
          "3. 1-2 universal preferences or mistake notes worth adding next.",
          "",
          "--- Live Memory Studio Digest ---",
          digestMarkdown,
        ].join("\n");

  const bundle: WorkspaceInsightsBundle = {
    generatedAtIso: new Date().toISOString(),
    latencyMs: Date.now() - startedAt,
    degradedStores,
    stats: {
      totalMemories,
      storeTotals,
      openTodoCount: openTodos.length,
      doneTodoCount,
      habitCount: habitItems.length,
      mistakeCount: recentMistakes.length,
      recent7dInjects,
      recent7dWrites,
    },
    projectPulse,
    suggestions,
    recentMistakes: recentMistakes.slice(0, 12),
    digestMarkdown,
    aiCoachPrompt,
  };

  cachedInsights = {
    key: cacheKey,
    expiresAtMs: Date.now() + INSIGHTS_CACHE_TTL_MS,
    bundle,
  };

  return bundle;
}
