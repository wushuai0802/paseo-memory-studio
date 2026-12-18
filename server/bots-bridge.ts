import type { PaseoApi } from "@getpaseo/client";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { t, type StudioLocale } from "../shared/i18n.js";
import type { MemoryProjectRegistry } from "../shared/project-registry.js";
import { detectSecretPattern, type WritableStore } from "../shared/workspace-map.js";
import type { AnalyzedThought, ThoughtIntent } from "./insights-engine.js";
import { resolvePluginDataDir } from "./usage-probe.js";

export interface BotRosterEntry {
  id: string;
  name: string;
  title: string;
  description: string;
  provider: string;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  soul: string;
  pinned: boolean;
  contactBots: string;
  cwd: string | null;
  chatWorkspace: "background" | "visible";
}

export interface BotsSnapshot {
  enabled: boolean;
  available: boolean;
  sourcePath: string;
  teamName: string;
  leadId: string | null;
  teamInstructions: string;
  bots: BotRosterEntry[];
}

export interface BotRecommendation {
  primaryBot: BotRosterEntry | null;
  delegateBot: BotRosterEntry | null;
  secondaryBot: BotRosterEntry | null;
  reason: string;
  whyHoldFormalWrite: string;
}

export interface TriageDraft {
  id: string;
  text: string;
  projectSlug: string | null;
  projectLabel: string;
  store: WritableStore;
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

export interface DispatchBotResult {
  ok: boolean;
  agentId?: string;
  workspaceId?: string;
  botId?: string;
  botName?: string;
  title?: string;
  error?: string;
  canStageDraft?: boolean;
}

const MAX_DRAFTS = 120;

let cachedBots: {
  path: string;
  mtimeMs: number;
  snapshot: BotsSnapshot;
} | null = null;

export function clearBotsSnapshotCache(): void {
  cachedBots = null;
}

export function resolveDefaultBotsConfigPath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
): string {
  const paseoHome = (env.PASEO_HOME || "").trim() || join(homeDir, ".paseo");
  return join(paseoHome, "plugin-settings", "paseo-bots", "bots.json");
}

export function resolveDefaultDraftsPath(
  env: NodeJS.ProcessEnv = process.env,
  homeDir: string = homedir(),
): string {
  return join(resolvePluginDataDir(env, homeDir), "triage-drafts.json");
}

/**
 * Optionally reads `paseo-bots` configuration ONLY when `enabled` is true.
 * Never reads or forwards sensitive credential fields (`apps`, `appRules`, tokens, keys).
 */
export function readPaseoBotsSnapshot(options?: {
  enabled?: boolean;
  customPath?: string;
}): BotsSnapshot {
  const targetPath = options?.customPath || resolveDefaultBotsConfigPath();
  if (!options?.enabled) {
    return {
      enabled: false,
      available: false,
      sourcePath: targetPath,
      teamName: "Paseo Bots",
      leadId: null,
      teamInstructions: "",
      bots: [],
    };
  }

  if (!existsSync(targetPath)) {
    return {
      enabled: true,
      available: false,
      sourcePath: targetPath,
      teamName: "Paseo Bots",
      leadId: null,
      teamInstructions: "",
      bots: [],
    };
  }

  try {
    const stat = statSync(targetPath);
    if (cachedBots && cachedBots.path === targetPath && cachedBots.mtimeMs === stat.mtimeMs) {
      return cachedBots.snapshot;
    }

    const rawText = readFileSync(targetPath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    const values =
      parsed.values && typeof parsed.values === "object"
        ? (parsed.values as Record<string, unknown>)
        : {};

    const rawBots = Array.isArray(values.bots) ? values.bots : [];
    const bots: BotRosterEntry[] = [];

    for (const item of rawBots) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      if (obj.archived === true) continue;
      const id = typeof obj.id === "string" ? obj.id.trim() : "";
      const name = typeof obj.name === "string" ? obj.name.trim() : "";
      if (!id || !name) continue;

      bots.push({
        id,
        name,
        title: typeof obj.title === "string" ? obj.title.trim() : "",
        description: typeof obj.description === "string" ? obj.description.trim() : "",
        provider: typeof obj.provider === "string" ? obj.provider.trim() : "claude",
        model: typeof obj.model === "string" && obj.model.trim() ? obj.model.trim() : null,
        modeId: typeof obj.modeId === "string" && obj.modeId.trim() ? obj.modeId.trim() : null,
        thinkingOptionId:
          typeof obj.thinkingOptionId === "string" && obj.thinkingOptionId.trim()
            ? obj.thinkingOptionId.trim()
            : null,
        soul: typeof obj.soul === "string" ? obj.soul.trim() : "",
        pinned: Boolean(obj.pinned),
        contactBots: typeof obj.contactBots === "string" ? obj.contactBots : "off",
        cwd: typeof obj.cwd === "string" && obj.cwd.trim() ? obj.cwd.trim() : null,
        chatWorkspace: obj.chatWorkspace === "visible" ? "visible" : "background",
      });
    }

    const rawGroups = Array.isArray(values.groups) ? values.groups : [];
    const firstGroup =
      rawGroups[0] && typeof rawGroups[0] === "object"
        ? (rawGroups[0] as Record<string, unknown>)
        : null;

    const leadId =
      firstGroup && typeof firstGroup.leadId === "string" && firstGroup.leadId.trim()
        ? firstGroup.leadId.trim()
        : bots.find((b) => /(?:lead|ceo|coordinator|manager|首席|主管)/i.test(`${b.name} ${b.title}`))?.id ??
          bots.find((b) => b.pinned)?.id ??
          bots[0]?.id ??
          null;

    const snapshot: BotsSnapshot = {
      enabled: true,
      available: bots.length > 0,
      sourcePath: targetPath,
      teamName:
        firstGroup && typeof firstGroup.name === "string" && firstGroup.name.trim()
          ? firstGroup.name.trim()
          : "Paseo Bots",
      leadId,
      teamInstructions:
        firstGroup && typeof firstGroup.instructions === "string"
          ? firstGroup.instructions.trim()
          : "",
      bots,
    };

    cachedBots = { path: targetPath, mtimeMs: stat.mtimeMs, snapshot };
    return snapshot;
  } catch {
    return {
      enabled: true,
      available: false,
      sourcePath: targetPath,
      teamName: "Paseo Bots",
      leadId: null,
      teamInstructions: "",
      bots: [],
    };
  }
}

/**
 * Splits natural-language notes into 1-3 short action phrases for the Mindmap Hub.
 */
export function decomposeThoughtSteps(rawText: string): string[] {
  const clean = rawText.trim();
  if (!clean) return [];

  const normalized = clean
    .replace(/(?:顺便|另外|同时|并且|以及|还要记得|还有记得|还要|顺带|再就是)/g, "|")
    .replace(/(?:,\s*and also\s+|,\s*then\s+|\s+plus\s+|;\s*)/gi, "|")
    .replace(/[\n；]+/g, "|")
    .replace(/，(?=(?:注意|别|不要|记得|顺便|查看|确认|修改|补充))/g, "|");

  const parts = normalized
    .split("|")
    .map((s) => s.replace(/^[，。、,.\s]+|[，。、,.\s]+$/g, "").trim())
    .filter((s) => s.length >= 3);

  const unique: string[] = [];
  for (const part of parts) {
    const snippet = part.length > 48 ? `${part.slice(0, 47)}…` : part;
    if (!unique.includes(snippet)) {
      unique.push(snippet);
    }
    if (unique.length >= 3) break;
  }
  return unique.length > 0 ? unique : [clean.length > 48 ? `${clean.slice(0, 47)}…` : clean];
}

function findBotByRolePattern(bots: BotRosterEntry[], pattern: RegExp): BotRosterEntry | null {
  return (
    bots.find((b) => pattern.test(`${b.name} ${b.title} ${b.description}`)) ??
    null
  );
}

/**
 * Recommends primary & delegate bots from any user-configured Paseo Bots roster.
 */
export function recommendBotsForThought(
  analysis: AnalyzedThought,
  snapshot: BotsSnapshot,
  locale: StudioLocale = "en",
): BotRecommendation {
  if (!snapshot.enabled || !snapshot.available || snapshot.bots.length === 0) {
    return {
      primaryBot: null,
      delegateBot: null,
      secondaryBot: null,
      reason: t(
        locale,
        snapshot.enabled
          ? "No active Paseo Bots found. Stage a draft or store directly to memory."
          : "Paseo Bots integration is disabled (opt-in in Settings). Stage a draft or save directly to memory.",
        snapshot.enabled
          ? "尚未发现可用的 Paseo Bots，你可以先暂存草稿或直接保存到记忆库。"
          : "Paseo Bots 联动默认关闭（可在设置中按需开启），当前可直接暂存草稿或存入记忆库。",
      ),
      whyHoldFormalWrite: t(
        locale,
        "Stage rough thoughts in Drafts first so unverified assumptions do not pollute canonical cards.",
        "先将未经核实的灵感放进草稿箱，确认成结论后再写入定版说明书，保持记忆库干净。",
      ),
    };
  }

  const bots = snapshot.bots;
  const lead =
    (snapshot.leadId ? bots.find((b) => b.id === snapshot.leadId) : null) ??
    findBotByRolePattern(bots, /(?:lead|ceo|coordinator|manager|首席|总控)/i) ??
    bots.find((b) => b.pinned) ??
    bots[0];
  const assistant = findBotByRolePattern(bots, /(?:assistant|secretary|triage|inbox|秘书|助理)/i);
  const ops = findBotByRolePattern(bots, /(?:ops|infra|devops|sre|sysadmin|运维)/i);
  const dev = findBotByRolePattern(bots, /(?:dev|eng|coder|builder|architect|研发|开发|工程)/i);
  const writer = findBotByRolePattern(bots, /(?:writer|docs|content|editor|创作|文档|写作)/i);

  const text = analysis.rawText;

  if (
    analysis.intent === "habit" ||
    (/(?:schedule|reminder|tomorrow|email|meeting|personal|日程|提醒|周末|明天|会议|邮件|杂事)/i.test(
      text,
    ) &&
      !analysis.projectSlug)
  ) {
    return {
      primaryBot: assistant ?? lead,
      delegateBot: lead,
      secondaryBot: dev,
      reason: t(
        locale,
        "Looks like a personal preference, reminder, or general note — routing to an assistant keeps engineering contexts clean.",
        "属于个人习惯、日常提醒或非工程事务，交给助理型 Bot 整理最轻巧，不占用工程上下文。",
      ),
      whyHoldFormalWrite: t(
        locale,
        "Confirm the rule before promoting it permanently to the global preference layer.",
        "先整理成明确待办或习惯草案，确认无误再永久写入 global 习惯规则。",
      ),
    };
  }

  if (analysis.store === "personal" || /(?:novel|chapter|article|blog|draft|小说|章节|文章|文案)/i.test(text)) {
    return {
      primaryBot: writer ?? assistant ?? lead,
      delegateBot: assistant,
      secondaryBot: lead,
      reason: t(
        locale,
        "Matches writing or personal creative work; routing to a writer/assistant preserves tone and continuity.",
        "涉及写作或个人创作内容，优先交给写作或助理型 Bot 保持连贯性。",
      ),
      whyHoldFormalWrite: t(
        locale,
        "Review creative outlines before promoting them to canonical memory.",
        "先审核草稿细节再落库定版，避免碎片草稿覆盖主设定。",
      ),
    };
  }

  if (/(?:docker|nginx|ssh|server|deploy|proxy|vpn|network|backup|运维|部署|代理|备份)/i.test(text)) {
    return {
      primaryBot: lead ?? ops,
      delegateBot: ops ?? dev,
      secondaryBot: assistant,
      reason: t(
        locale,
        "Involves infrastructure or network changes — dispatch to an ops-capable bot to verify live state first.",
        "涉及服务部署或网络运维，建议先派单核实实况后再更新权威基线。",
      ),
      whyHoldFormalWrite: t(
        locale,
        "Verify host and config state before overwriting canonical slot records.",
        "排查类念头常混有未证实猜测；核查真实状态后再更新权威档案位 (slot)。",
      ),
    };
  }

  if (analysis.store === "work" || analysis.projectSlug) {
    return {
      primaryBot: lead ?? dev,
      delegateBot: dev ?? assistant,
      secondaryBot: assistant,
      reason: t(
        locale,
        "Scoped to an engineering project — dispatch to verify files, implement, and test before recording canonical notes.",
        "涉及明确项目工程任务，派单核验代码并实测通过后再沉淀定版结论。",
      ),
      whyHoldFormalWrite: t(
        locale,
        "Wait for verified implementation results before writing canonical project baselines.",
        "先派单确认需求范围与改动清单，实测通过再把定版结论写入项目说明书。",
      ),
    };
  }

  return {
    primaryBot: assistant ?? lead,
    delegateBot: lead,
    secondaryBot: dev,
    reason: t(
      locale,
      "Unassigned quick note — triage via your assistant or stage it as a draft first.",
      "未明确归属具体项目，建议先由助理梳理或暂存草稿箱后再决定归档位置。",
    ),
    whyHoldFormalWrite: t(
      locale,
      "Prevent unorganized notes from cluttering the default memory pool.",
      "防止随口闪念堆积进 default 历史池，先梳理再归档最省心。",
    ),
  };
}

function readDraftsUnsafe(filePath: string): TriageDraft[] {
  if (!existsSync(filePath)) return [];
  try {
    const raw = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TriageDraft[]) : [];
  } catch {
    return [];
  }
}

function writeDraftsAtomic(filePath: string, drafts: TriageDraft[]): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const trimmed = drafts.slice(0, MAX_DRAFTS);
  const tmpPath = `${filePath}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(trimmed, null, 2), "utf8");
  renameSync(tmpPath, filePath);
}

export function listTriageDrafts(customDraftsPath?: string): TriageDraft[] {
  const filePath = customDraftsPath || resolveDefaultDraftsPath();
  return readDraftsUnsafe(filePath).sort((a, b) =>
    (b.updatedAtIso || b.createdAtIso).localeCompare(a.updatedAtIso || a.createdAtIso),
  );
}

export function createTriageDraft(
  input: {
    text: string;
    projectSlug: string | null;
    projectLabel: string;
    store: WritableStore;
    intent: ThoughtIntent;
    steps: string[];
    targetBotId: string | null;
    targetBotName: string | null;
    extraNote?: string;
    status?: TriageDraft["status"];
    dispatchedAgentId?: string | null;
  },
  customDraftsPath?: string,
): TriageDraft {
  const filePath = customDraftsPath || resolveDefaultDraftsPath();
  const now = new Date().toISOString();
  const draft: TriageDraft = {
    id: `draft_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`,
    text: input.text.trim(),
    projectSlug: input.projectSlug,
    projectLabel: input.projectLabel,
    store: input.store,
    intent: input.intent,
    steps: input.steps,
    targetBotId: input.targetBotId,
    targetBotName: input.targetBotName,
    extraNote: (input.extraNote ?? "").trim(),
    status: input.status ?? "draft",
    dispatchedAgentId: input.dispatchedAgentId ?? null,
    createdAtIso: now,
    updatedAtIso: now,
  };
  const existing = readDraftsUnsafe(filePath);
  writeDraftsAtomic(filePath, [draft, ...existing]);
  return draft;
}

export function updateTriageDraftStatus(
  draftId: string,
  patch: Partial<Pick<TriageDraft, "status" | "dispatchedAgentId" | "targetBotId" | "targetBotName">>,
  customDraftsPath?: string,
): TriageDraft | null {
  const filePath = customDraftsPath || resolveDefaultDraftsPath();
  const existing = readDraftsUnsafe(filePath);
  const idx = existing.findIndex((d) => d.id === draftId);
  if (idx < 0) return null;
  const updated: TriageDraft = {
    ...existing[idx]!,
    ...patch,
    updatedAtIso: new Date().toISOString(),
  };
  existing[idx] = updated;
  writeDraftsAtomic(filePath, existing);
  return updated;
}

export function deleteTriageDraft(draftId: string, customDraftsPath?: string): boolean {
  const filePath = customDraftsPath || resolveDefaultDraftsPath();
  const existing = readDraftsUnsafe(filePath);
  const next = existing.filter((d) => d.id !== draftId);
  if (next.length === existing.length) return false;
  writeDraftsAtomic(filePath, next);
  return true;
}

function normPath(raw: string | null | undefined): string {
  return (raw ?? "").trim().replace(/[\\/]+$/, "").toLowerCase();
}

export async function dispatchThoughtToBot(input: {
  paseo: PaseoApi | null;
  bot: BotRosterEntry;
  teamInstructions: string;
  text: string;
  registry: MemoryProjectRegistry;
  projectSlug: string | null;
  projectLabel: string;
  store: WritableStore;
  intent: ThoughtIntent;
  steps: string[];
  extraNote?: string;
  locale?: StudioLocale;
}): Promise<DispatchBotResult> {
  const locale = input.locale ?? "en";
  const secretHit = detectSecretPattern(input.text);
  if (secretHit) {
    return {
      ok: false,
      error: t(
        locale,
        `Secret breaker blocked dispatch: detected potential ${secretHit}. Redact before sending.`,
        `安全熔断拦截：输入疑似包含 ${secretHit}，禁止直接发送给外部模型对话，请先脱敏。`,
      ),
    };
  }

  if (!input.paseo) {
    return {
      ok: false,
      canStageDraft: true,
      error: t(
        locale,
        "Paseo host connection is not active yet after plugin reload. Switch any session in Paseo or save to Drafts first.",
        "Paseo 宿主实时连接尚未在当前重载后唤醒，请先在 Paseo 里切一下任意会话再试，或先点「暂存草稿」稍后派发。",
      ),
    };
  }

  const matchedProj = input.projectSlug
    ? input.registry.projects.find((p) => p.projectSlug === input.projectSlug) ?? null
    : null;
  const projectPath =
    matchedProj?.pathPatterns[0] ??
    t(locale, "No local folder bound (cross-project / general)", "未绑定具体本地路径（跨项目/通用事务）");

  const shortHeadline = input.text.replace(/\s+/g, " ").trim().slice(0, 28);
  const chatTitle =
    locale === "zh-CN"
      ? `[随手派单] ${shortHeadline}${input.text.length > 28 ? "…" : ""}`
      : `[Studio Dispatch] ${shortHeadline}${input.text.length > 28 ? "…" : ""}`;

  const promptLines =
    locale === "zh-CN"
      ? [
          "这是来自「Memory Studio · 思维导图分诊台」的统一派单任务（尚未直写正式记忆库，请按边界核实处理）：",
          "",
          `- **原始想法**：${input.text.trim()}`,
          `- **识别主题**：${input.projectLabel}（目标记忆库 \`${input.store}\` / 性质 \`${input.intent}\`）`,
          `- **参考工作目录**：${projectPath}`,
          ...(input.steps.length > 0
            ? [`- **已拆解要点**：`, ...input.steps.map((s, idx) => `  ${idx + 1}. ${s}`)]
            : []),
          ...(input.extraNote?.trim() ? [`- **补充备注**：${input.extraNote.trim()}`] : []),
          "",
          "请以你的专职角色先给出清晰的落地方案、需要核实的实况或待办整理结果；确认必要时再更新共享记忆。",
        ]
      : [
          "Dispatched from Memory Studio Mindmap Triage (not yet persisted to canonical memory; verify before committing):",
          "",
          `- **Thought**: ${input.text.trim()}`,
          `- **Topic**: ${input.projectLabel} (store \`${input.store}\` / intent \`${input.intent}\`)`,
          `- **Reference directory**: ${projectPath}`,
          ...(input.steps.length > 0
            ? [`- **Action steps**:`, ...input.steps.map((s, idx) => `  ${idx + 1}. ${s}`)]
            : []),
          ...(input.extraNote?.trim() ? [`- **Extra note**: ${input.extraNote.trim()}`] : []),
          "",
          "Evaluate this in your role, verify live workspace facts, and propose concrete next steps.",
        ];

  const systemPromptParts = [
    input.bot.soul,
    input.teamInstructions ? `Team Guidelines:\n${input.teamInstructions}` : "",
  ].filter(Boolean);

  try {
    const backgroundTarget = input.bot.chatWorkspace !== "visible";
    const { entries } = await input.paseo.workspaces.list({
      filter: { includeBackground: true },
    });

    const botCwdNorm = normPath(input.bot.cwd);
    const botIdLow = input.bot.id.toLowerCase();

    const matchedWs = entries.find((ws) => {
      const wsAny = ws as unknown as {
        background?: boolean;
        title?: string | null;
        workspaceDirectory?: string;
        projectRootPath?: string;
      };
      const isBgMatch = Boolean(wsAny.background) === backgroundTarget;
      if (!isBgMatch) return false;
      const dirNorm = normPath(wsAny.workspaceDirectory ?? wsAny.projectRootPath);
      if (botCwdNorm) {
        return dirNorm === botCwdNorm && (wsAny.title === input.bot.name || !wsAny.title);
      }
      if (dirNorm.endsWith(`/${botIdLow}`) || dirNorm.endsWith(`\\${botIdLow}`)) {
        return true;
      }
      return wsAny.title === input.bot.name;
    });

    let wsHandle;
    if (matchedWs) {
      wsHandle = input.paseo.workspaces.ref(matchedWs);
    } else {
      const paseoHome = (process.env.PASEO_HOME || "").trim() || join(homedir(), ".paseo");
      const fallbackDir =
        input.bot.cwd || join(paseoHome, "plugin-data", "paseo-bots", "shared", "Bots", input.bot.id);
      mkdirSync(fallbackDir, { recursive: true });

      let botsProjectId: string | undefined;
      if (!input.bot.cwd) {
        try {
          const botsRoot = join(paseoHome, "plugin-data", "paseo-bots", "shared", "Bots");
          mkdirSync(botsRoot, { recursive: true });
          const { projects } = await input.paseo.projects.list();
          const rootNorm = normPath(botsRoot);
          const foundProj = projects.find((p) => {
            const pAny = p as unknown as { projectId?: string; id?: string; projectRootPath?: string };
            return normPath(pAny.projectRootPath) === rootNorm;
          });
          if (foundProj) {
            const pAny = foundProj as unknown as { projectId?: string; id?: string };
            botsProjectId = pAny.projectId ?? pAny.id;
          }
        } catch {
          // fallback without projectId
        }
      }

      wsHandle = await input.paseo.workspaces.create({
        title: input.bot.name,
        background: backgroundTarget,
        source: {
          kind: "directory",
          path: fallbackDir,
          ...(botsProjectId ? { projectId: botsProjectId } : {}),
        },
      } as Parameters<PaseoApi["workspaces"]["create"]>[0]);
    }

    const providerSpec = input.bot.model
      ? input.bot.model.includes("/")
        ? input.bot.model
        : `${input.bot.provider}/${input.bot.model}`
      : input.bot.provider;

    const agentHandle = await wsHandle.agents.create({
      title: chatTitle,
      labels: {
        "paseo-bots.bot": input.bot.id,
        "memory-studio.source": "memory-studio",
      },
      config: {
        provider: providerSpec,
        ...(input.bot.modeId ? { modeId: input.bot.modeId } : {}),
        ...(input.bot.thinkingOptionId ? { thinkingOptionId: input.bot.thinkingOptionId } : {}),
        ...(systemPromptParts.length > 0 ? { systemPrompt: systemPromptParts.join("\n\n") } : {}),
      },
      prompt: promptLines.join("\n"),
    });

    return {
      ok: true,
      agentId: agentHandle.id,
      workspaceId: wsHandle.id,
      botId: input.bot.id,
      botName: input.bot.name,
      title: chatTitle,
    };
  } catch (err) {
    return {
      ok: false,
      canStageDraft: true,
      error: err instanceof Error ? err.message : "Failed to dispatch task to bot",
    };
  }
}
