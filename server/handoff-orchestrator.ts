import type { PaseoAgent, PaseoApi } from "@getpaseo/client";
import type { AgentTimelineItem, JsonValue } from "@getpaseo/protocol/agent-types";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  HANDOFF_TIMELINE_KIND,
  HANDOFF_TIMELINE_VERSION,
  type HandoffLinkInfo,
  type HandoffMode,
  type HandoffProviderOption,
  type HandoffTimelineData,
  type MemoryStudioSettingsValues,
  type PendingHandoff,
} from "../shared/contracts.js";
import {
  buildNewAgentBootstrapPrompt,
  buildRefineHandoffInstruction,
  extractMarkedSummary,
  formatRelayTitle,
  stripRelayPrefix,
} from "../shared/handoff-prompt.js";
import { t, type StudioLocale } from "../shared/i18n.js";
import { redactSecrets, type WritableStore } from "../shared/workspace-map.js";
import { appendAuditEvent } from "./audit-log.js";
import { invalidateContextCache } from "./context-builder.js";
import type { ContextGuardService } from "./context-guard.js";
import { buildStoreTags } from "./handlers.js";
import { resolveLiveWorkspaceScope } from "./registry-loader.js";
import { resolveStorageProvider } from "./storage/index.js";
import { getProviderFamily, resolvePluginDataDir } from "./usage-probe.js";

const LOCK_STALE_MS = 180_000;
const FAST_EXTRACT_MAX_CHARS = 4000;

function sanitizeSegment(raw: string): string {
  const cleaned = raw.trim().replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80);
  return cleaned || "unknown";
}

function formatLocalStamp(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

function slugifyTitle(title: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return cleaned || "handoff";
}

function shortenLine(text: string, maxLen: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  if (oneLine.length <= maxLen) return oneLine;
  return `${oneLine.slice(0, Math.max(12, maxLen - 1)).trimEnd()}…`;
}

function extractRelayFromTitle(title: string | null | undefined): number {
  const m = /^\s*(?:接力|Relay)\s*(?:#|第|R)?\s*(\d+)/i.exec(title ?? "");
  return m ? Number(m[1]) : 0;
}

export function splitProviderSpec(spec: string | null | undefined): {
  provider: string;
  model: string | null;
} {
  const trimmed = (spec ?? "").trim();
  if (!trimmed) return { provider: "", model: null };
  const slash = trimmed.indexOf("/");
  if (slash < 0) return { provider: trimmed, model: null };
  return {
    provider: trimmed.slice(0, slash),
    model: trimmed.slice(slash + 1) || null,
  };
}

export function formatProviderSpec(provider: string, model: string | null | undefined): string {
  const cleanProvider = provider.trim();
  const cleanModel = (model ?? "").trim();
  if (!cleanModel) return cleanProvider;
  if (cleanModel.startsWith(`${cleanProvider}/`)) return cleanModel;
  return `${cleanProvider}/${cleanModel}`;
}

export interface HandoffExecutionResult {
  ok: boolean;
  stage: "queued_refine" | "completed" | "already_handed_off" | "error";
  newAgentId: string | null;
  newTitle: string | null;
  relayRound: number | null;
  memoryHash: string | null;
  archivePath: string | null;
  sourceArchived: boolean;
  message: string;
}

/**
 * Extracts a concise, redacted 6-section handoff summary directly from Paseo timeline items
 * with zero extra LLM calls (Mode B: Fast Extract).
 */
export function buildFastSummaryFromTimeline(input: {
  entries: ReadonlyArray<{ item: AgentTimelineItem }>;
  sourceTitle: string;
  cwd: string;
  locale?: StudioLocale;
}): string {
  const locale = input.locale ?? "en";
  let firstGoal = "";
  const userMessages: string[] = [];
  const assistantMessages: string[] = [];
  let latestTodo: Array<{ text: string; completed: boolean; status?: string }> = [];
  const touchedFiles = new Set<string>();
  const recentShells: string[] = [];
  const recentErrors: string[] = [];

  for (const { item } of input.entries) {
    if (item.type === "user_message" && item.text?.trim()) {
      const cleaned = item.text.trim();
      if (!firstGoal) firstGoal = shortenLine(cleaned, 240);
      userMessages.push(shortenLine(cleaned, 240));
    } else if (item.type === "assistant_message" && item.text?.trim()) {
      assistantMessages.push(shortenLine(item.text.trim(), 280));
    } else if (item.type === "todo" && Array.isArray(item.items) && item.items.length > 0) {
      latestTodo = item.items;
    } else if (item.type === "error" && item.message?.trim()) {
      recentErrors.push(shortenLine(item.message.trim(), 180));
    } else if (item.type === "tool_call") {
      if ((item.detail.type === "edit" || item.detail.type === "write") && item.detail.filePath) {
        touchedFiles.add(item.detail.filePath);
      } else if (item.detail.type === "shell" && item.detail.command) {
        const exitStr =
          item.detail.exitCode !== undefined && item.detail.exitCode !== null
            ? `exit=${item.detail.exitCode}`
            : item.status;
        recentShells.push(`\`${shortenLine(item.detail.command, 100)}\` (${exitStr})`);
      }
    }
  }

  const completedTodos = latestTodo.filter((tItem) => tItem.completed || tItem.status === "completed");
  const pendingTodos = latestTodo.filter((tItem) => !tItem.completed && tItem.status !== "completed");

  const lines: string[] =
    locale === "zh-CN"
      ? [
          "## 1. 目标与背景",
          `- 原任务主题：${input.sourceTitle || "Paseo 会话任务"}`,
          `- 原始诉求：${firstGoal || "（未在当前窗口读取到首条消息，请结合仓库实况核对）"}`,
          `- 工作目录：\`${input.cwd}\``,
          "",
          "## 2. 已完成成果与关键文件",
        ]
      : [
          "## 1. Goal & Context",
          `- Task title: ${input.sourceTitle || "Paseo session"}`,
          `- Initial request: ${firstGoal || "(not visible in recent tail window; verify against repository state)"}`,
          `- Working directory: \`${input.cwd}\``,
          "",
          "## 2. Completed Work & Key Files",
        ];

  const fileList = Array.from(touchedFiles).slice(-12);
  if (fileList.length > 0) {
    for (const f of fileList) {
      lines.push(t(locale, `- Edited file: \`${f}\``, `- 文件改动：\`${f}\``));
    }
  } else {
    lines.push(
      t(
        locale,
        "- No file writes observed in the recent tail window (read-only/investigation turn).",
        "- 最近窗口内未检测到直接写文件记录（可能以排查/只读分析为主）",
      ),
    );
  }
  for (const done of completedTodos.slice(-6)) {
    lines.push(t(locale, `- Completed todo: ${shortenLine(done.text, 140)}`, `- 已完成待办：${shortenLine(done.text, 140)}`));
  }

  lines.push("", t(locale, "## 3. Verified Results", "## 3. 真实验证结果"));
  if (recentShells.length > 0) {
    for (const cmd of recentShells.slice(-6)) {
      lines.push(t(locale, `- Command: ${cmd}`, `- 命令：${cmd}`));
    }
  } else {
    lines.push(
      t(
        locale,
        "- No shell commands observed in the recent tail window; verify repository and tests after handoff.",
        "- 最近窗口无命令执行记录；接手后请先自行核验磁盘与测试状态。",
      ),
    );
  }

  lines.push("", t(locale, "## 4. Remaining Work & Blockers", "## 4. 未完成事项与阻塞点"));
  if (pendingTodos.length > 0) {
    for (const todo of pendingTodos.slice(0, 8)) {
      lines.push(`- [ ] ${shortenLine(todo.text, 140)}`);
    }
  }
  if (assistantMessages.length > 0) {
    lines.push(
      t(
        locale,
        `- Latest assistant message: ${assistantMessages[assistantMessages.length - 1]}`,
        `- 上轮最终回复摘要：${assistantMessages[assistantMessages.length - 1]}`,
      ),
    );
  }
  if (userMessages.length > 1) {
    lines.push(
      t(
        locale,
        `- Latest user prompt: ${userMessages[userMessages.length - 1]}`,
        `- 最近用户指令：${userMessages[userMessages.length - 1]}`,
      ),
    );
  }

  lines.push("", t(locale, "## 5. Constraints & Pitfalls", "## 5. 关键约束与避坑"));
  if (recentErrors.length > 0) {
    for (const err of recentErrors.slice(-4)) {
      lines.push(t(locale, `- Recent error: ${err}`, `- 近期报错：${err}`));
    }
  } else {
    lines.push(
      t(
        locale,
        "- Generated via Fast Extract (zero extra LLM calls). Verify git status and workspace state before editing.",
        "- 本摘要由 Fast Extract 自动提取，动手修改前请优先核对 `git status` 与关联记忆。",
      ),
    );
  }

  lines.push(
    "",
    t(locale, "## 6. Next Step for New Session", "## 6. 新会话第一步动作"),
    t(
      locale,
      "- Inspect live files and open todos above, then continue execution immediately.",
      "- 先核对工作区当前文件改动状态与上述未完成清单，确认现场后立即继续执行。",
    ),
  );

  const raw = lines.join("\n");
  const redacted = redactSecrets(raw).text;
  if (redacted.length <= FAST_EXTRACT_MAX_CHARS) return redacted;
  return `${redacted.slice(0, FAST_EXTRACT_MAX_CHARS - 1).trimEnd()}…`;
}

/**
 * Prunes expired or excess local markdown handoff archives (skipping symlinks).
 */
export function pruneLocalHandoffArchives(input: {
  handoffsDir: string;
  retentionDays: number;
  maxFiles: number;
}): number {
  if (!existsSync(input.handoffsDir)) return 0;
  const cutoffMs = Date.now() - Math.max(1, input.retentionDays) * 86_400_000;
  const maxCount = Math.max(5, input.maxFiles);
  const rows: Array<{ fullPath: string; name: string; mtimeMs: number }> = [];

  for (const name of readdirSync(input.handoffsDir)) {
    if (!name.endsWith(".md")) continue;
    const fullPath = join(input.handoffsDir, name);
    try {
      const st = lstatSync(fullPath);
      if (st.isSymbolicLink() || !st.isFile()) continue;
      rows.push({ fullPath, name, mtimeMs: st.mtimeMs });
    } catch {
      // ignore stat errors
    }
  }

  rows.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
  let removed = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (i >= maxCount || row.mtimeMs < cutoffMs) {
      try {
        unlinkSync(row.fullPath);
        removed += 1;
      } catch {
        // ignore unlink errors
      }
    }
  }
  return removed;
}

export class HandoffOrchestrator {
  private readonly dataDir: string;
  private readonly handoffsDir: string;
  private readonly locksDir: string;
  private readonly inFlight = new Set<string>();
  private readonly guard: ContextGuardService;
  private readonly getSettings: () => Promise<MemoryStudioSettingsValues>;

  constructor(options: {
    dataDir?: string;
    guard: ContextGuardService;
    getSettings: () => Promise<MemoryStudioSettingsValues>;
  }) {
    this.dataDir = options.dataDir ?? resolvePluginDataDir();
    this.handoffsDir = join(this.dataDir, "handoffs");
    this.locksDir = join(this.dataDir, "locks");
    this.guard = options.guard;
    this.getSettings = options.getSettings;
  }

  private acquireMutex(agentId: string): () => void {
    if (this.inFlight.has(agentId)) {
      throw new Error("A handoff is already in progress for this session.");
    }
    mkdirSync(this.locksDir, { recursive: true });
    const lockDir = join(this.locksDir, `${sanitizeSegment(agentId)}.lock`);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        mkdirSync(lockDir);
        writeFileSync(
          join(lockDir, "owner.json"),
          JSON.stringify({ pid: process.pid, at: new Date().toISOString() }),
          "utf8",
        );
        this.inFlight.add(agentId);
        return () => {
          this.inFlight.delete(agentId);
          try {
            rmSync(lockDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
        };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "EEXIST") throw err;
        let ageMs = LOCK_STALE_MS + 1;
        try {
          ageMs = Date.now() - statSync(lockDir).mtimeMs;
        } catch {
          ageMs = LOCK_STALE_MS + 1;
        }
        if (ageMs > LOCK_STALE_MS && attempt === 0) {
          try {
            rmSync(lockDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
          continue;
        }
        throw new Error("Session handoff lock is held; please wait a moment and retry.");
      }
    }
    throw new Error("Unable to acquire handoff mutex.");
  }

  public resolveNextRelayRound(snapshot: PaseoAgent): number {
    const lineage = this.guard.findIncomingLineage(snapshot.id);
    if (lineage && lineage.relayRound >= 1) {
      return lineage.relayRound + 1;
    }

    const metaFrom = snapshot.metadata?.["memoryStudio.handoffFrom"];
    if (metaFrom && typeof metaFrom === "object" && !Array.isArray(metaFrom)) {
      const prevRound = Number((metaFrom as Record<string, unknown>).relayRound);
      if (Number.isInteger(prevRound) && prevRound >= 1) {
        return prevRound + 1;
      }
    }

    const titleRound = extractRelayFromTitle(snapshot.title);
    if (titleRound >= 1) return titleRound + 1;
    return 1;
  }

  public async getOptions(paseo: PaseoApi, agentId: string) {
    const settings = await this.getSettings();
    const locale: StudioLocale = settings.locale ?? "en";
    const handle = paseo.agents.ref(agentId);
    const refreshed = await handle.refresh();
    const snapshot = refreshed?.agent ?? handle.current();
    if (!snapshot) {
      throw new Error(`Agent ${agentId} not found`);
    }

    const { scope } = resolveLiveWorkspaceScope(snapshot.cwd, {
      filePath: settings.projectRegistryPath || undefined,
    });
    const nextRelayRound = this.resolveNextRelayRound(snapshot);
    const baseTitle = stripRelayPrefix(snapshot.title || scope.label, locale);
    const currentProviderSpec = formatProviderSpec(
      snapshot.provider,
      snapshot.model ?? snapshot.runtimeInfo?.model ?? null,
    );

    const options: HandoffProviderOption[] = [
      {
        value: currentProviderSpec,
        label: t(locale, `Keep current (${currentProviderSpec})`, `保持当前 (${currentProviderSpec})`),
        provider: getProviderFamily(snapshot.provider),
        model: snapshot.model ?? snapshot.runtimeInfo?.model ?? null,
        isCurrent: true,
      },
    ];

    try {
      const snap = await paseo.providers.snapshot({ cwd: snapshot.cwd });
      const entries = Array.isArray(snap?.entries) ? snap.entries : [];
      const seenValues = new Set<string>([currentProviderSpec]);
      for (const entry of entries) {
        if (!entry.enabled || entry.status === "unavailable") continue;
        const models = Array.isArray(entry.models) ? entry.models : [];
        const shownOrder = Array.isArray(entry.shownModels) ? entry.shownModels : [];
        const prioritized = [
          ...models.filter((m) => shownOrder.includes(m.id)),
          ...models.filter((m) => m.isDefault && !shownOrder.includes(m.id)),
          ...models.filter((m) => !m.legacy && m.isSelectable !== false),
        ];
        const pickedModels: Array<{ id: string; label: string }> = [];
        const seenModelIds = new Set<string>();
        for (const m of prioritized) {
          if (seenModelIds.has(m.id)) continue;
          seenModelIds.add(m.id);
          pickedModels.push({ id: m.id, label: m.label || m.id });
          if (pickedModels.length >= 4) break;
        }
        if (pickedModels.length === 0) {
          const val = entry.provider;
          if (!seenValues.has(val)) {
            seenValues.add(val);
            options.push({
              value: val,
              label: entry.label || entry.provider,
              provider: entry.provider,
              model: null,
              isCurrent: false,
            });
          }
          continue;
        }
        for (const m of pickedModels) {
          const val = formatProviderSpec(entry.provider, m.id);
          if (seenValues.has(val)) continue;
          seenValues.add(val);
          options.push({
            value: val,
            label: `${entry.label || entry.provider} · ${m.label}`,
            provider: entry.provider,
            model: m.id,
            isCurrent: false,
          });
        }
      }
    } catch {
      // keep current option only if provider snapshot fails
    }

    return {
      agentId: snapshot.id,
      currentTitle: snapshot.title || scope.label,
      suggestedTitle: formatRelayTitle(baseTitle, nextRelayRound, locale),
      nextRelayRound,
      currentProvider: currentProviderSpec,
      cwd: snapshot.cwd,
      workspaceId: snapshot.workspaceId ?? null,
      scope,
      suggestedSlot: `${scope.slotPrefix}master`,
      archiveSourceDefault: settings.handoffArchiveSourceDefault,
      providers: options,
    };
  }

  public async executeHandoff(
    paseo: PaseoApi,
    input: {
      sourceAgentId: string;
      mode: HandoffMode;
      title?: string;
      targetProvider?: string;
      slot?: string;
      store?: WritableStore;
      archiveSource?: boolean;
      force?: boolean;
    },
  ): Promise<HandoffExecutionResult> {
    const settings = await this.getSettings();
    const locale: StudioLocale = settings.locale ?? "en";
    const existingLock = this.guard.getLockedInfo(input.sourceAgentId);
    if (existingLock && input.force !== true) {
      return {
        ok: true,
        stage: "already_handed_off",
        newAgentId: existingLock.toAgentId,
        newTitle: existingLock.toTitle,
        relayRound: existingLock.relayRound,
        memoryHash: existingLock.memoryHash,
        archivePath: existingLock.archivePath,
        sourceArchived: false,
        message: t(
          locale,
          `This session was already handed off to "${existingLock.toTitle}".`,
          `该会话已于此前交接至「${existingLock.toTitle}」，已直接返回既有新会话。`,
        ),
      };
    }

    const handle = paseo.agents.ref(input.sourceAgentId);
    const refreshed = await handle.refresh();
    const snapshot = refreshed?.agent ?? handle.current();
    if (!snapshot) {
      throw new Error(`Source agent ${input.sourceAgentId} not found`);
    }

    const { scope } = resolveLiveWorkspaceScope(snapshot.cwd, {
      filePath: settings.projectRegistryPath || undefined,
    });
    const relayRound = this.resolveNextRelayRound(snapshot);
    const cleanTopic = stripRelayPrefix(input.title || snapshot.title || scope.label, locale);
    const finalTitle = formatRelayTitle(cleanTopic, relayRound, locale);
    const store = input.store ?? scope.store;
    const slot = (input.slot || `${scope.slotPrefix}master`).trim();
    const archiveSource = input.archiveSource ?? settings.handoffArchiveSourceDefault;
    const targetProvider = (input.targetProvider || "").trim() || null;

    if (input.mode === "refine") {
      const pending: PendingHandoff = {
        title: finalTitle,
        targetProvider,
        slot,
        store,
        archiveSource,
        relayRound,
        startedAt: new Date().toISOString(),
      };
      await this.guard.setPendingHandoff(input.sourceAgentId, pending);
      try {
        const refinePrompt = buildRefineHandoffInstruction({
          cwd: snapshot.cwd,
          topic: cleanTopic,
          slot,
          store,
          projectTag: scope.projectTag,
          projectSlug: scope.projectSlug,
          provider: snapshot.provider,
          locale,
        });
        await handle.send(refinePrompt, { activeTurnBehavior: "queue" });
      } catch (err) {
        await this.guard.setPendingHandoff(
          input.sourceAgentId,
          null,
          err instanceof Error ? err.message : "Failed to dispatch refined handoff prompt",
        );
        throw err;
      }

      return {
        ok: true,
        stage: "queued_refine",
        newAgentId: null,
        newTitle: finalTitle,
        relayRound,
        memoryHash: null,
        archivePath: null,
        sourceArchived: false,
        message: t(
          locale,
          "Refined handoff prompt sent. A new relay session will open automatically once this summary turn finishes.",
          "已向当前会话发送精炼交接指令，本轮总结完成后将自动入库并创建新窗口。",
        ),
      };
    }

    const release = this.acquireMutex(input.sourceAgentId);
    try {
      const summary = await this.extractFastSummary(paseo, snapshot, locale);
      return await this.finalizeHandoff(paseo, {
        snapshot,
        mode: "fast",
        title: finalTitle,
        relayRound,
        store,
        slot,
        targetProvider,
        archiveSource,
        summaryMarkdown: summary,
      });
    } finally {
      release();
    }
  }

  public async completePendingRefine(
    paseo: PaseoApi,
    sourceAgentId: string,
    pending: PendingHandoff,
    turnId: string | null,
  ): Promise<HandoffExecutionResult | null> {
    const release = this.acquireMutex(sourceAgentId);
    const settings = await this.getSettings();
    const locale: StudioLocale = settings.locale ?? "en";
    try {
      const handle = paseo.agents.ref(sourceAgentId);
      const refreshed = await handle.refresh();
      const snapshot = refreshed?.agent ?? handle.current();
      if (!snapshot) {
        await this.guard.setPendingHandoff(
          sourceAgentId,
          null,
          t(locale, "Source session is no longer reachable", "来源会话已不可访问"),
        );
        return null;
      }

      let extracted = "";
      try {
        const page = await handle.timeline.refetch({
          direction: "tail",
          limit: 1,
          wholeTurns: true,
        });
        const entries = Array.isArray(page?.entries) ? page.entries : [];
        const assistantTexts: string[] = [];
        for (const entry of entries) {
          if (turnId && entry.turnId && entry.turnId !== turnId) continue;
          if (entry.item.type === "assistant_message" && entry.item.text?.trim()) {
            assistantTexts.push(entry.item.text.trim());
          }
        }
        const combined = assistantTexts.join("\n\n");
        if (combined) {
          extracted = extractMarkedSummary(combined);
        }
      } catch {
        extracted = "";
      }

      let finalMode: HandoffMode = "refine";
      if (extracted.trim().length < 80) {
        extracted = await this.extractFastSummary(paseo, snapshot, locale);
        finalMode = "fast";
      }

      return await this.finalizeHandoff(paseo, {
        snapshot,
        mode: finalMode,
        title: pending.title,
        relayRound: pending.relayRound,
        store: pending.store,
        slot: pending.slot,
        targetProvider: pending.targetProvider,
        archiveSource: pending.archiveSource,
        summaryMarkdown: extracted,
      });
    } catch (err) {
      await this.guard.setPendingHandoff(
        sourceAgentId,
        null,
        err instanceof Error
          ? err.message
          : t(
              locale,
              "Refined handoff failed; use Fast Extract instead.",
              "完成精炼交接失败，可改用零额度快切。",
            ),
      );
      return null;
    } finally {
      release();
    }
  }

  private async extractFastSummary(
    paseo: PaseoApi,
    snapshot: PaseoAgent,
    locale: StudioLocale,
  ): Promise<string> {
    const handle = paseo.agents.ref(snapshot.id);
    let entries: Array<{ item: AgentTimelineItem }> = [];
    try {
      const tailPage = await handle.timeline.refetch({ direction: "tail", limit: 60 });
      entries = Array.isArray(tailPage?.entries) ? tailPage.entries : [];
      if (tailPage?.hasOlder && tailPage.startCursor) {
        const headPage = await handle.timeline.refetch({
          direction: "before",
          cursor: tailPage.startCursor,
          limit: 10,
        });
        const older = Array.isArray(headPage?.entries) ? headPage.entries : [];
        if (older.length > 0) {
          entries = [...older, ...entries];
        }
      }
    } catch {
      entries = [];
    }
    return buildFastSummaryFromTimeline({
      entries,
      sourceTitle: snapshot.title || snapshot.id,
      cwd: snapshot.cwd,
      locale,
    });
  }

  private writeLocalArchive(input: {
    settings: MemoryStudioSettingsValues;
    title: string;
    relayRound: number;
    mode: HandoffMode;
    sourceAgentId: string;
    sourceTitle: string;
    newAgentId: string | null;
    cwd: string;
    store: WritableStore;
    slot: string;
    memoryHash: string | null;
    summaryMarkdown: string;
  }): string {
    mkdirSync(this.handoffsDir, { recursive: true });
    const stamp = formatLocalStamp();
    const filename = `${stamp}-r${input.relayRound}-${slugifyTitle(input.title)}.md`;
    const filePath = join(this.handoffsDir, filename);

    const meta = {
      title: input.title,
      relayRound: input.relayRound,
      mode: input.mode,
      sourceAgentId: input.sourceAgentId,
      sourceTitle: input.sourceTitle,
      newAgentId: input.newAgentId,
      cwd: input.cwd,
      store: input.store,
      slot: input.slot,
      memoryHash: input.memoryHash,
      createdAt: new Date().toISOString(),
    };

    const body = [
      `<!-- paseo-handoff-meta: ${JSON.stringify(meta)} -->`,
      `# ${input.title}`,
      "",
      `- **Created**: ${meta.createdAt}`,
      `- **Relay Round**: Round ${input.relayRound} (${input.mode})`,
      `- **Source Session**: ${input.sourceTitle} (\`${input.sourceAgentId}\`)`,
      ...(input.newAgentId ? [`- **New Session**: \`${input.newAgentId}\``] : []),
      `- **Workspace**: \`${input.cwd}\``,
      `- **Memory**: store=\`${input.store}\` · slot=\`${input.slot}\` · hash=\`${input.memoryHash ?? "-"}\``,
      "",
      input.summaryMarkdown,
      "",
    ].join("\n");

    writeFileSync(filePath, body, "utf8");
    pruneLocalHandoffArchives({
      handoffsDir: this.handoffsDir,
      retentionDays: input.settings.handoffRetentionDays,
      maxFiles: input.settings.handoffMaxArchiveFiles,
    });
    return filePath;
  }

  private async finalizeHandoff(
    paseo: PaseoApi,
    input: {
      snapshot: PaseoAgent;
      mode: HandoffMode;
      title: string;
      relayRound: number;
      store: WritableStore;
      slot: string;
      targetProvider: string | null;
      archiveSource: boolean;
      summaryMarkdown: string;
    },
  ): Promise<HandoffExecutionResult> {
    const settings = await this.getSettings();
    const locale: StudioLocale = settings.locale ?? "en";
    const { snapshot } = input;
    const { scope } = resolveLiveWorkspaceScope(snapshot.cwd, {
      filePath: settings.projectRegistryPath || undefined,
    });
    const sourceTitle = snapshot.title || scope.label;
    const sanitized = redactSecrets(input.summaryMarkdown).text;

    let memoryHash: string | null = null;
    if (scope.sensitiveBlocked) {
      appendAuditEvent({
        source: "paseo-handoff",
        action: "blocked-sensitive-path",
        store: input.store,
        projectSlug: scope.projectSlug,
        status: "blocked",
        detail: `Sensitive path handoff skipped memory write (${scope.sensitiveReason ?? "sensitive"})`,
      });
    } else {
      try {
        const provider = await resolveStorageProvider(settings, { dataDir: this.dataDir });
        const memoryBody = [
          `[HANDOFF | ${input.slot} | Relay #${input.relayRound} | ${new Date().toISOString()}]`,
          `Workspace: ${snapshot.cwd}`,
          `Source: ${sourceTitle} (${snapshot.id})`,
          "",
          sanitized,
        ].join("\n");

        const tags = buildStoreTags({
          tags: [
            scope.projectTag,
            scope.projectSlug,
            `relay:r${input.relayRound}`,
            `agent:${getProviderFamily(snapshot.provider)}`,
          ],
          kind: "handoff",
          slot: input.slot,
        });

        const stored = await provider.storeMemory({
          content: memoryBody,
          store: input.store,
          memoryType: "handoff",
          tags,
          metadata: {
            source: "paseo-memory-studio",
            kind: "handoff",
            slot: input.slot,
            relayRound: input.relayRound,
            sourceAgentId: snapshot.id,
          },
          timeoutMs: Math.max(settings.injectTimeoutMs, 6000),
        });
        if (stored.ok) {
          memoryHash = stored.contentHash;
          invalidateContextCache();
          appendAuditEvent({
            source: "paseo-handoff",
            action: "handoff",
            store: input.store,
            projectSlug: scope.projectSlug,
            status: "ok",
            detail: `Handoff stored #${memoryHash?.slice(0, 8) ?? "?"} (R${input.relayRound})`,
          });
        }
      } catch {
        memoryHash = null;
      }
    }

    let archivePath: string | null = null;
    try {
      archivePath = this.writeLocalArchive({
        settings,
        title: input.title,
        relayRound: input.relayRound,
        mode: input.mode,
        sourceAgentId: snapshot.id,
        sourceTitle,
        newAgentId: null,
        cwd: snapshot.cwd,
        store: input.store,
        slot: input.slot,
        memoryHash,
        summaryMarkdown: sanitized,
      });
    } catch {
      archivePath = null;
    }

    const fallbackSpec = formatProviderSpec(
      snapshot.provider,
      snapshot.model ?? snapshot.runtimeInfo?.model ?? null,
    );
    const chosenSpec = input.targetProvider || fallbackSpec;
    const chosenFamily = getProviderFamily(chosenSpec);
    const sourceFamily = getProviderFamily(snapshot.provider);
    const sameFamily = chosenFamily === sourceFamily;

    const agentConfig: {
      provider: string;
      modeId?: string;
      thinkingOptionId?: string;
      options?: Record<string, unknown>;
    } = {
      provider: chosenSpec,
    };
    if (sameFamily) {
      if (snapshot.currentModeId) agentConfig.modeId = snapshot.currentModeId;
      const thinking = snapshot.effectiveThinkingOptionId ?? snapshot.thinkingOptionId;
      if (thinking) agentConfig.thinkingOptionId = thinking;
      if (snapshot.options && Object.keys(snapshot.options).length > 0) {
        agentConfig.options = snapshot.options;
      }
    }

    const bootstrapPrompt = buildNewAgentBootstrapPrompt({
      title: input.title,
      relayRound: input.relayRound,
      sourceAgentId: snapshot.id,
      sourceTitle,
      mode: input.mode,
      summaryMarkdown: sanitized,
      memoryHash,
      slot: input.slot,
      store: input.store,
      archivePath,
      locale,
    });

    const handoffFromMeta: Record<string, JsonValue> = {
      fromAgentId: snapshot.id,
      fromTitle: sourceTitle,
      relayRound: input.relayRound,
      mode: input.mode,
      memoryHash,
      handedOffAt: new Date().toISOString(),
    };

    const idempotencyKey = `handoff:${snapshot.id}:r${input.relayRound}:${input.mode}`;
    let createdHandle;
    if (snapshot.workspaceId) {
      createdHandle = await paseo.workspaces.ref(snapshot.workspaceId).agents.create({
        idempotencyKey,
        title: input.title,
        config: agentConfig,
        prompt: bootstrapPrompt,
        metadata: {
          "memoryStudio.handoffFrom": handoffFromMeta,
        },
      });
    } else {
      createdHandle = await paseo.agents.create({
        idempotencyKey,
        cwd: snapshot.cwd,
        title: input.title,
        config: agentConfig,
        prompt: bootstrapPrompt,
        metadata: {
          "memoryStudio.handoffFrom": handoffFromMeta,
        },
      });
    }

    const newAgentId = createdHandle.id;
    const handedOffAt = new Date().toISOString();

    if (archivePath) {
      try {
        const currentContent = readFileSync(archivePath, "utf8");
        const updatedContent = currentContent.replace(
          '"newAgentId":null',
          `"newAgentId":${JSON.stringify(newAgentId)}`,
        );
        if (updatedContent !== currentContent) {
          writeFileSync(archivePath, updatedContent, "utf8");
        }
      } catch {
        // ignore archive update error
      }
    }

    const linkInfo: HandoffLinkInfo = {
      toAgentId: newAgentId,
      toTitle: input.title,
      relayRound: input.relayRound,
      mode: input.mode,
      memoryHash,
      archivePath,
      handedOffAt,
    };

    await this.guard.recordHandedOff({
      sourceAgentId: snapshot.id,
      link: linkInfo,
      newAgentId,
      sourceTitle,
    });

    try {
      await paseo.agents.ref(snapshot.id).setMetadata({
        "memoryStudio.handedOff": linkInfo as unknown as JsonValue,
      });
    } catch {
      // ignore metadata error
    }

    const outgoingData: HandoffTimelineData = {
      direction: "outgoing",
      relayRound: input.relayRound,
      mode: input.mode,
      peerAgentId: newAgentId,
      peerTitle: input.title,
      store: input.store,
      slot: input.slot,
      memoryHash,
      archivePath,
      at: handedOffAt,
    };
    const incomingData: HandoffTimelineData = {
      direction: "incoming",
      relayRound: input.relayRound,
      mode: input.mode,
      peerAgentId: snapshot.id,
      peerTitle: sourceTitle,
      store: input.store,
      slot: input.slot,
      memoryHash,
      archivePath,
      at: handedOffAt,
    };

    await Promise.allSettled([
      paseo.agents.ref(snapshot.id).timeline.append({
        id: `handoff-out-${snapshot.id}-r${input.relayRound}`,
        type: "plugin",
        kind: HANDOFF_TIMELINE_KIND,
        version: HANDOFF_TIMELINE_VERSION,
        data: outgoingData as unknown as JsonValue,
      }),
      createdHandle.timeline.append({
        id: `handoff-in-${newAgentId}-r${input.relayRound}`,
        type: "plugin",
        kind: HANDOFF_TIMELINE_KIND,
        version: HANDOFF_TIMELINE_VERSION,
        data: incomingData as unknown as JsonValue,
      }),
    ]);

    let sourceArchived = false;
    if (input.archiveSource) {
      try {
        await paseo.agents.ref(snapshot.id).archive();
        sourceArchived = true;
      } catch {
        sourceArchived = false;
      }
    }

    return {
      ok: true,
      stage: "completed",
      newAgentId,
      newTitle: input.title,
      relayRound: input.relayRound,
      memoryHash,
      archivePath,
      sourceArchived,
      message: t(
        locale,
        `Created Round ${input.relayRound} handoff session "${input.title}"${sourceArchived ? " and archived source." : " and locked source."}`,
        `已创建第 ${input.relayRound} 轮交接会话「${input.title}」${sourceArchived ? "并归档原窗口" : "并锁定原窗口"}。`,
      ),
    };
  }
}
