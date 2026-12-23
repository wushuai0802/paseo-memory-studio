import type { StudioLocale } from "./i18n.js";
import type { MemoryProjectRegistry } from "./project-registry.js";
import { resolveWorkspaceMemoryScope, type WorkspaceMemoryScope } from "./workspace-map.js";

export type HandoffAction = "save" | "load" | "inject";

export interface ParsedHandoffArgs {
  action: HandoffAction;
  topic: string;
}

export function parseHandoffCommandArgs(rawArgs: string): ParsedHandoffArgs {
  const trimmed = rawArgs.trim();
  if (!trimmed) {
    return { action: "save", topic: "" };
  }
  const match = /^(save|load|inject)\b(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) {
    return { action: "save", topic: trimmed };
  }
  return {
    action: match[1].toLowerCase() as HandoffAction,
    topic: (match[2] ?? "").trim(),
  };
}

export function buildSaveHandoffPrompt(input: {
  cwd: string;
  topic?: string;
  agentProvider?: string | null;
  registry?: MemoryProjectRegistry;
  locale?: StudioLocale;
}): string {
  const locale = input.locale ?? "en";
  const scope = resolveWorkspaceMemoryScope(input.cwd, input.registry);
  const agentTag = input.agentProvider ? `agent:${input.agentProvider}` : "agent:paseo";

  if (locale === "zh-CN") {
    const topicNote = input.topic
      ? `本次交接主题/槽位聚焦：${input.topic}`
      : `建议检索或更新主槽位 ${scope.slotPrefix}master`;
    return [
      "请整理当前会话的工作交接并写入共享记忆（严禁包含任何密钥、Token 或完整 .env）。",
      "",
      `- 目标域与标签：store="${scope.store}"，tags=["${scope.projectTag}","${scope.projectSlug}","handoff","${agentTag}"]`,
      `- ${topicNote}`,
      "- 如需更新既有交接槽位，请先定位旧版本并以版本升级方式更新，保留历史审计链。",
      "- 交接内容请简洁覆盖：1) 本轮已完成改动与运行状态；2) 关键文件与命令实证结果；3) 尚未完成项与避坑注意事项。",
    ].join("\n");
  }

  const topicNote = input.topic
    ? `Focus topic/slot for this handoff: ${input.topic}`
    : `Prefer reading or updating the primary slot ${scope.slotPrefix}master`;
  return [
    "Save a clean, redacted handoff summary for this session into shared memory (never include API keys, tokens, passwords, or raw .env contents).",
    "",
    `- Target store & tags: store="${scope.store}", tags=["${scope.projectTag}","${scope.projectSlug}","handoff","${agentTag}"]`,
    `- ${topicNote}`,
    "- When updating an existing slot, supersede or update the existing record so history stays tidy.",
    "- Cover concisely: 1) completed changes & live state; 2) verified file paths & command outputs; 3) pending items & pitfalls.",
  ].join("\n");
}

export function buildInjectHandoffPrompt(input: {
  scope: WorkspaceMemoryScope;
  summaryMarkdown: string;
  topic?: string;
  locale?: StudioLocale;
}): string {
  const locale = input.locale ?? "en";
  if (locale === "zh-CN") {
    const header = input.topic
      ? `以下为从共享记忆实时拉取的工作区上下文（主题：${input.topic}，映射域 store="${input.scope.store}"，标签 "${input.scope.projectTag}"）：`
      : `以下为从共享记忆实时拉取的工作区上下文（映射域 store="${input.scope.store}"，标签 "${input.scope.projectTag}"）：`;
    return [
      header,
      "",
      input.summaryMarkdown,
      "",
      "请先核对以上事实并据此衔接后续工作；如发现细节缺失，可继续按标签或语义检索补充。",
    ].join("\n");
  }

  const header = input.topic
    ? `Workspace context retrieved from shared memory (topic: ${input.topic}, store="${input.scope.store}", tag "${input.scope.projectTag}"):`
    : `Workspace context retrieved from shared memory (store="${input.scope.store}", tag "${input.scope.projectTag}"):`;
  return [
    header,
    "",
    input.summaryMarkdown,
    "",
    "Verify these facts against the current workspace disk/git state and continue cleanly from here.",
  ].join("\n");
}

const RELAY_PREFIX_RE =
  /^\s*(?:[\[【(（]?\s*(?:接力|Relay)\s*(?:#|第|R)?\s*\d*\s*(?:轮|棒)?\s*[\]】)）]?\s*[：:·\-—|]?\s*)+/i;
const ANCHOR_RELAY_TITLE_RE = /^(.+?)\s*[·•]\s*(?:接力|Relay)\s*(?:#|第|R)?\s*\d+/i;
const TRAILING_RELAY_SEGMENT_RE = /\s*[·•]\s*(?:接力|Relay)\s*(?:#|第|R)?\s*\d+(?:\s*[：:·\-—|].*)?$/i;

export const HANDOFF_SUMMARY_START = "<!-- HANDOFF_SUMMARY_START -->";
export const HANDOFF_SUMMARY_END = "<!-- HANDOFF_SUMMARY_END -->";

/**
 * Extracts a pinned anchor identity title from "<anchorTitle> · Relay #N: ..." or "<anchorTitle> · 接力#N：...".
 */
export function extractAnchorTitleFromTitle(title: string | null | undefined): string {
  const clean = (title ?? "").trim();
  const m = ANCHOR_RELAY_TITLE_RE.exec(clean);
  return m?.[1]?.trim() ?? "";
}

/**
 * Strips any existing relay prefix ("Relay #N: ..." / "接力#N：...") so titles do not stack.
 */
export function stripRelayPrefix(title: string, locale: StudioLocale = "en"): string {
  const raw = title.trim();
  const stripped = raw.replace(RELAY_PREFIX_RE, "").trim();
  return stripped || raw || (locale === "zh-CN" ? "阶段交接" : "Session Handoff");
}

/**
 * Formats a handoff conversation title with leading relay round so sidebar truncation keeps the round visible.
 * When anchorTitle is provided, preserves "<anchorTitle> · Relay #N: <stage>" without nesting.
 */
export function formatRelayTitle(
  title: string,
  round: number,
  locale: StudioLocale = "en",
  anchorTitle?: string | null,
): string {
  const safeRound = Number.isInteger(round) && round > 0 ? round : 1;
  const cleanAnchor = (anchorTitle ?? "").trim();
  if (!cleanAnchor) {
    const cleanTitle = stripRelayPrefix(title, locale);
    return locale === "zh-CN" ? `接力#${safeRound}：${cleanTitle}` : `Relay #${safeRound}: ${cleanTitle}`;
  }
  let stage = title.trim();
  if (stage.startsWith(cleanAnchor)) {
    stage = stage
      .slice(cleanAnchor.length)
      .replace(/^[\s·•:：\-—|]+/, "")
      .trim();
  }
  stage = stage.replace(TRAILING_RELAY_SEGMENT_RE, "").trim();
  stage = stage.replace(RELAY_PREFIX_RE, "").trim();
  if (!stage || stage === cleanAnchor) {
    return locale === "zh-CN"
      ? `${cleanAnchor} · 接力#${safeRound}`
      : `${cleanAnchor} · Relay #${safeRound}`;
  }
  return locale === "zh-CN"
    ? `${cleanAnchor} · 接力#${safeRound}：${stage}`
    : `${cleanAnchor} · Relay #${safeRound}: ${stage}`;
}

/**
 * Formats outgoing handoff card title without duplicating relay round when title already contains Relay #N / 接力#N.
 */
export function formatOutgoingHandoffTitle(
  relayRound: number,
  title: string,
  locale: StudioLocale = "en",
): string {
  const trimmed = title.trim();
  const hasRoundTag = /(?:^|[·•|]\s*)(?:接力|Relay)\s*#\s*\d+/i.test(trimmed);
  if (locale === "zh-CN") {
    return hasRoundTag ? `已交接 · ${trimmed}` : `已交接至第 ${relayRound} 轮 · ${trimmed}`;
  }
  return hasRoundTag ? `Handed off · ${trimmed}` : `Handed off to Round ${relayRound} · ${trimmed}`;
}

/**
 * Builds the strict summary-only prompt sent to the source agent in Mode A ("refine").
 */
export function buildRefineHandoffInstruction(input: {
  cwd: string;
  topic?: string;
  slot: string;
  store: string;
  projectTag: string;
  projectSlug: string;
  provider?: string | null;
  locale?: StudioLocale;
  originRequest?: string | null;
  pinnedConstraints?: ReadonlyArray<string>;
  anchorTitle?: string | null;
  roleCharter?: string | null;
  startMode?: "auto" | "standby" | "continue";
}): string {
  const locale = input.locale ?? "en";
  const agentTag = input.provider ? `agent:${input.provider}` : "agent:paseo";
  const constraints = (input.pinnedConstraints ?? []).filter(Boolean).slice(0, 12);
  const cleanAnchorTitle = (input.anchorTitle ?? "").trim();
  const cleanRoleCharter = (input.roleCharter ?? "").trim();

  if (locale === "zh-CN") {
    const focusLine = input.topic?.trim()
      ? `本次聚焦主题：${input.topic.trim()}`
      : "总结当前整体任务进度";
    const anchorBlock =
      cleanAnchorTitle || cleanRoleCharter || input.originRequest || constraints.length > 0
        ? [
            "",
            "链级锚定上下文（请勿丢失）：",
            ...(cleanAnchorTitle
              ? [`- 固定身份标题（交接后自动保留，只需描述本阶段简短进展）：${cleanAnchorTitle}`]
              : []),
            ...(cleanRoleCharter
              ? [`- 永久角色宪章（服务端已锁定完整原文跨轮透传，第 5 节仍须保留核心角色与红线）`]
              : []),
            ...(input.originRequest &&
            (!cleanRoleCharter || !cleanRoleCharter.includes(input.originRequest.slice(0, 60)))
              ? [`- 原始目标：${input.originRequest}`]
              : []),
            ...constraints.map((c) => `- 红线/约束：${c}`),
          ]
        : [];
    const standbyNote =
      input.startMode === "standby"
        ? ["- 若当前停留在待拍板选项，请完整保留每个选项编号、差异、参数与推荐标识。"]
        : [];
    return [
      "【仅整理交接模式｜严禁再改动项目】",
      "用户已触发阶段交接准备开启新会话。本回合你**禁止修改任何文件、禁止执行构建/部署/提交命令、禁止继续推进业务步骤**。",
      `工作目录：${input.cwd} ｜ ${focusLine}`,
      ...anchorBlock,
      "",
      "请严格完成以下事项：",
      "在回复正文中使用下述精确标记包裹 800–2500 字弹性高密度 6 段式交接摘要（不注水，不删关键选项、ID 或命令结果；严禁包含任何 API Key、Token、Cookie、密码或私钥）：",
      ...standbyNote,
      HANDOFF_SUMMARY_START,
      "## 1. 目标与背景",
      "- 本次任务核心目标与当前阶段",
      "## 2. 已完成成果与关键文件",
      "- 已落地改动、关键文件绝对路径及配置变更",
      "## 3. 真实验证结果",
      "- 实际运行过的命令、测试与读回证据（标注未覆盖部分）",
      "## 4. 未完成事项与阻塞点",
      "- 剩余待办清单（按优先级）与已知阻塞",
      "## 5. 关键约束与避坑",
      "- 本次踩坑、不可改动项或环境红线",
      "## 6. 新会话第一步动作",
      "- 新会话接手后应立即执行的第一个具体步骤",
      HANDOFF_SUMMARY_END,
      `备注：插件将自动把脱敏摘要持久化到共享记忆（store="${input.store}", tags=["${input.projectTag}","${input.projectSlug}","handoff","${input.slot}","${agentTag}"]）并写入本地交接归档。`,
    ].join("\n");
  }

  const focusLine = input.topic?.trim()
    ? `Focus topic: ${input.topic.trim()}`
    : "Summarize overall task progress";
  const anchorBlock =
    cleanAnchorTitle || cleanRoleCharter || input.originRequest || constraints.length > 0
      ? [
          "",
          "Chain-anchored context (preserve faithfully):",
          ...(cleanAnchorTitle
            ? [`- Fixed identity title (preserved automatically across relays): ${cleanAnchorTitle}`]
            : []),
          ...(cleanRoleCharter
            ? [`- Persistent role charter (carried verbatim by the server; keep key rules in section 5)`]
            : []),
          ...(input.originRequest &&
          (!cleanRoleCharter || !cleanRoleCharter.includes(input.originRequest.slice(0, 60)))
            ? [`- Origin goal: ${input.originRequest}`]
            : []),
          ...constraints.map((c) => `- Constraint: ${c}`),
        ]
      : [];
  const standbyNote =
    input.startMode === "standby"
      ? ["- If waiting on user options, preserve every option number, trade-off, parameter, and recommendation."]
      : [];
  return [
    "[HANDOFF SUMMARY MODE | READ-ONLY — DO NOT MODIFY PROJECT FILES]",
    "The user triggered a session relay handoff. In this turn you **MUST NOT edit files, run build/deploy/commit commands, or advance task steps**.",
    `Workspace: ${input.cwd} | ${focusLine}`,
    ...anchorBlock,
    "",
    "Wrap a dense, factual 6-section handoff summary (roughly 800-2500 chars; no fluff, never drop option IDs, commit hashes, or verification results; never include API keys, tokens, cookies, passwords, or private keys) inside these exact markers:",
    ...standbyNote,
    HANDOFF_SUMMARY_START,
    "## 1. Goal & Context",
    "- Core objective and current milestone",
    "## 2. Completed Work & Key Files",
    "- Landed changes, exact file paths, and configuration updates",
    "## 3. Verified Results",
    "- Commands, tests, and read-back checks actually executed (note any uncovered scope)",
    "## 4. Remaining Work & Blockers",
    "- Prioritized remaining tasks and known blockers",
    "## 5. Constraints & Pitfalls",
    "- Hard constraints, invariants, or pitfalls discovered",
    "## 6. Next Step for New Session",
    "- The exact first concrete step to run upon handoff",
    HANDOFF_SUMMARY_END,
    `Note: Memory Studio will automatically redact and store this summary (store="${input.store}", tags=["${input.projectTag}","${input.projectSlug}","handoff","${input.slot}","${agentTag}"]) plus a local markdown archive.`,
  ].join("\n");
}

/**
 * Extracts the structured summary inside HANDOFF_SUMMARY_START..END markers if present.
 */
export function extractMarkedSummary(text: string, maxChars = 6000): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const startIdx = trimmed.indexOf(HANDOFF_SUMMARY_START);
  if (startIdx >= 0) {
    const afterStart = trimmed.slice(startIdx + HANDOFF_SUMMARY_START.length);
    const endIdx = afterStart.indexOf(HANDOFF_SUMMARY_END);
    const body = (endIdx >= 0 ? afterStart.slice(0, endIdx) : afterStart).trim();
    if (body) {
      return body.length > maxChars ? `${body.slice(0, maxChars - 1).trimEnd()}…` : body;
    }
  }
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars - 1).trimEnd()}…` : trimmed;
}

/**
 * Builds the concise initial prompt delivered to the newly created sibling agent.
 */
export function buildNewAgentBootstrapPrompt(input: {
  title: string;
  relayRound: number;
  sourceAgentId: string;
  sourceTitle?: string | null;
  mode: "refine" | "fast";
  startMode?: "standby" | "continue";
  summaryMarkdown: string;
  memoryHash?: string | null;
  slot?: string | null;
  store?: string | null;
  archivePath?: string | null;
  originRequest?: string | null;
  pinnedConstraints?: ReadonlyArray<string>;
  anchorTitle?: string | null;
  roleCharter?: string | null;
  tailOptionsExcerpt?: string | null;
  gitBranch?: string | null;
  worktreePath?: string | null;
  locale?: StudioLocale;
}): string {
  const locale = input.locale ?? "en";
  const startMode = input.startMode ?? "continue";
  const constraints = (input.pinnedConstraints ?? []).filter(Boolean).slice(0, 16);
  const cleanRoleCharter = (input.roleCharter ?? "").trim();
  const showOriginRequest =
    Boolean(input.originRequest) &&
    (!cleanRoleCharter || !cleanRoleCharter.includes((input.originRequest ?? "").slice(0, 60)));

  if (locale === "zh-CN") {
    const modeLabel = input.mode === "refine" ? "精炼接力（Mode A）" : "零额度快切提取（Mode B）";
    const startLabel = startMode === "standby" ? "待命接收卡片（standby）" : "立即接续（continue）";
    const lines = [
      `# ${input.title}`,
      "",
      `- **接力轮次**: 第 ${input.relayRound} 轮（${modeLabel} · ${startLabel}）`,
      `- **来源会话**: ${input.sourceTitle?.trim() || input.sourceAgentId} (\`${input.sourceAgentId}\`)`,
    ];
    if (input.gitBranch || input.worktreePath) {
      lines.push(
        `- **Git 快照**: branch=\`${input.gitBranch ?? "detached"}\`${
          input.worktreePath ? ` · worktree=\`${input.worktreePath}\`` : ""
        }`,
      );
    }
    if (input.store || input.slot || input.memoryHash) {
      lines.push(
        `- **共享记忆定位**: store=\`${input.store ?? "default"}\` ｜ slot=\`${input.slot ?? "-"}\` ｜ hash=\`${input.memoryHash ? `#${input.memoryHash.slice(0, 8)}` : "未入库(已保留本地备份)"}\``,
      );
    }
    if (input.archivePath) {
      lines.push(
        `- **本地交接归档**: \`${input.archivePath}\`（归档正文已完整内联于下方，非查阅更早轮次原文请勿重复读取该文件）`,
      );
    }
    if (cleanRoleCharter) {
      lines.push("", "## 固定身份与代理宪章（跨轮永久生效）", "", cleanRoleCharter);
    }
    if (showOriginRequest || constraints.length > 0) {
      lines.push("", "### 链级锚定目标与红线");
      if (showOriginRequest && input.originRequest) {
        lines.push(`- **原始目标**: ${input.originRequest}`);
      }
      for (const c of constraints) {
        lines.push(`- **红线约束**: ${c}`);
      }
    }
    lines.push("", "---", "", input.summaryMarkdown.trim());

    if (startMode === "standby") {
      if (input.tailOptionsExcerpt?.trim()) {
        lines.push(
          "",
          "---",
          "",
          "### 来源会话末尾待拍板选项（无损摘录）",
          input.tailOptionsExcerpt.trim(),
        );
      }
      lines.push(
        "",
        "---",
        "",
        "【Standby 待命接收指令】当前来源会话正停在等待用户确认/收口阶段。",
        "1. 本回合**严禁调用任何工具、严禁修改文件、严禁执行命令**。",
        "2. 请仅输出一张 6–10 行极简「交接接收卡片」：一句话现状 + 完整无损保留全部待选选项/编号/关键 ID/推荐标识 + 上述归档指针，然后停下来等待用户指示。",
      );
      return lines.join("\n");
    }

    lines.push(
      "",
      "---",
      "",
      "请先核对工作区磁盘/Git 实况与上述交接内容是否一致（如有出入以当前磁盘实况为准）；确认无误后直接从「新会话第一步动作」开始推进。",
    );
    return lines.join("\n");
  }

  const modeLabel =
    input.mode === "refine" ? "Refined Summary (Mode A)" : "Zero-Token Fast Extract (Mode B)";
  const startLabel = startMode === "standby" ? "standby card" : "continue";
  const lines = [
    `# ${input.title}`,
    "",
    `- **Relay Round**: Round ${input.relayRound} (${modeLabel} | ${startLabel})`,
    `- **Source Session**: ${input.sourceTitle?.trim() || input.sourceAgentId} (\`${input.sourceAgentId}\`)`,
  ];
  if (input.gitBranch || input.worktreePath) {
    lines.push(
      `- **Git Snapshot**: branch=\`${input.gitBranch ?? "detached"}\`${
        input.worktreePath ? ` | worktree=\`${input.worktreePath}\`` : ""
      }`,
    );
  }
  if (input.store || input.slot || input.memoryHash) {
    lines.push(
      `- **Memory Pointer**: store=\`${input.store ?? "default"}\` | slot=\`${input.slot ?? "-"}\` | hash=\`${input.memoryHash ? `#${input.memoryHash.slice(0, 8)}` : "local-archive-only"}\``,
    );
  }
  if (input.archivePath) {
    lines.push(
      `- **Local Archive**: \`${input.archivePath}\` (full archive body is already inlined below; do not re-read this file unless checking earlier rounds)`,
    );
  }
  if (cleanRoleCharter) {
    lines.push("", "## Fixed Identity & Role Charter (Persistent Across Relays)", "", cleanRoleCharter);
  }
  if (showOriginRequest || constraints.length > 0) {
    lines.push("", "### Chain-Anchored Goal & Constraints");
    if (showOriginRequest && input.originRequest) {
      lines.push(`- **Origin Goal**: ${input.originRequest}`);
    }
    for (const c of constraints) {
      lines.push(`- **Constraint**: ${c}`);
    }
  }
  lines.push("", "---", "", input.summaryMarkdown.trim());

  if (startMode === "standby") {
    if (input.tailOptionsExcerpt?.trim()) {
      lines.push(
        "",
        "---",
        "",
        "### Source Session Trailing Options (Lossless Excerpt)",
        input.tailOptionsExcerpt.trim(),
      );
    }
    lines.push(
      "",
      "---",
      "",
      "[STANDBY MODE] The source session stopped while awaiting user confirmation or next direction.",
      "1. Do **NOT** call tools, modify files, or run commands in this turn.",
      "2. Reply with a compact 6-10 line handoff receipt card: one-line status + all pending options/IDs/parameters/recommendations preserved verbatim + the archive path above, then wait for the user.",
    );
    return lines.join("\n");
  }

  lines.push(
    "",
    "---",
    "",
    "First verify that the workspace disk and git state match this handoff (prefer live disk state if anything drifted), then execute the first step in Next Step for New Session.",
  );
  return lines.join("\n");
}

/**
 * Builds the system prompt lock injected into a handed-off source agent when reopened.
 */
export function buildLockedSystemPrompt(input: {
  sourceAgentId: string;
  toAgentId: string;
  toTitle: string;
  relayRound: number;
  handedOffAt: string;
  latestTargetAgentId?: string | null;
  latestTargetTitle?: string | null;
  latestRelayRound?: number | null;
  locale?: StudioLocale;
}): string {
  const locale = input.locale ?? "en";
  const hasNewerTip =
    Boolean(input.latestTargetAgentId) && input.latestTargetAgentId !== input.toAgentId;
  const targetId = hasNewerTip ? input.latestTargetAgentId! : input.toAgentId;
  const targetTitle = hasNewerTip ? input.latestTargetTitle || targetId : input.toTitle;
  const targetRound = hasNewerTip ? input.latestRelayRound ?? input.relayRound : input.relayRound;

  if (locale === "zh-CN") {
    const chainNote = hasNewerTip
      ? `（直接下一跳为「${input.toTitle}」，当前接力链最新终点为第 ${targetRound} 轮「${targetTitle}」\`${targetId}\`）`
      : `（第 ${targetRound} 轮「${targetTitle}」\`${targetId}\`）`;
    return [
      "<session-handoff-locked>",
      `当前会话 (${input.sourceAgentId}) 已于 ${input.handedOffAt} 交接并处于锁定保护状态${chainNote}。`,
      "执行红线：",
      "1. 严禁继续在当前会话修改文件、执行命令、提交代码或推进原任务，防止与新会话产生状态分叉。",
      `2. 若收到交接前排队或补充的用户指令，请简洁复述其核心意图并引导用户前往最新终点会话「${targetTitle}」(${targetId}) 继续；严禁在当前旧窗擅自执行改动（除非用户已在 Paseo 面板点击「解除锁定」）。`,
      "</session-handoff-locked>",
    ].join("\n");
  }

  const chainNote = hasNewerTip
    ? ` (direct hop: "${input.toTitle}", latest relay tip: Round ${targetRound} "${targetTitle}" \`${targetId}\`)`
    : ` (Round ${targetRound} "${targetTitle}" \`${targetId}\`)`;
  return [
    "<session-handoff-locked>",
    `This session (${input.sourceAgentId}) was handed off at ${input.handedOffAt} and is now read-only locked${chainNote}.`,
    "Guardrails:",
    "1. Do NOT modify files, run commands, commit changes, or advance work in this locked session.",
    `2. Concisely summarize any queued or follow-up user instruction and direct the user to the latest relay session "${targetTitle}" (${targetId}); do NOT execute changes in this locked session unless they explicitly unlock it in Memory Studio.`,
    "</session-handoff-locked>",
  ].join("\n");
}
