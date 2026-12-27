import { defineAgentTool, type AgentToolDefinition } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  QueryStoreSchema,
  WritableStoreSchema,
  type MemoryStudioSettingsValues,
} from "../shared/contracts.js";
import { t, type StudioLocale } from "../shared/i18n.js";
import { isQuotaRadarTags, QUOTA_RADAR_SLOT } from "../shared/quota-radar.js";
import { appendAuditEvent } from "./audit-log.js";
import type { ContextGuardService } from "./context-guard.js";
import {
  handleMemoryContext,
  handleMemorySearch,
  handleMemoryStore,
  type HandlerRuntimeOptions,
} from "./handlers.js";
import { resolveLiveWorkspaceScope } from "./registry-loader.js";

export const MEMORY_STUDIO_TOOL_NAMES = [
  "memory_studio_search",
  "memory_studio_context",
  "memory_studio_store",
  "memory_studio_guard_status",
] as const;

const MAX_ITEM_SNIPPET_CHARS = 500;
const MAX_SEARCH_TEXT_CHARS = 6000;

function truncateText(raw: string, maxChars: number): string {
  const normalized = raw.trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(16, maxChars - 1)).trimEnd()}…`;
}

export interface CreateAgentToolsOptions {
  getSettings: () => Promise<MemoryStudioSettingsValues>;
  guard: ContextGuardService;
  dataDir?: string;
  registryPath?: string;
  includeWriteTools?: boolean;
}

/**
 * Creates standard Paseo native Agent Tools (defineAgentTool) so headless and
 * mobile clients (such as Orbit Android) can proactively query/save memories
 * and summon an Orbit-compatible handoff confirmation card on demand.
 */
export function createMemoryStudioAgentTools(
  options: CreateAgentToolsOptions,
): AgentToolDefinition[] {
  const runtimeOpts: HandlerRuntimeOptions = {
    dataDir: options.dataDir,
    registryPath: options.registryPath,
  };
  const includeWriteTools = options.includeWriteTools !== false;

  const getLocaleAndRegistry = async () => {
    const settings = await options.getSettings();
    const locale: StudioLocale = settings.locale ?? "en";
    const registryPath = options.registryPath ?? (settings.projectRegistryPath || undefined);
    return { settings, locale, registryPath };
  };

  const searchTool = defineAgentTool({
    name: "memory_studio_search",
    title: "Search Memory Studio",
    description:
      "Search persistent cross-agent memories in Memory Studio by semantic query, tags, or recent entries. Read-only.",
    input: z.object({
      query: z.string().trim().max(500).optional(),
      tags: z.array(z.string().trim().min(1).max(64)).max(12).optional(),
      matchAll: z.boolean().optional(),
      store: QueryStoreSchema.optional(),
      limit: z.number().int().min(1).max(20).optional(),
    }),
    async execute(input, context) {
      const { locale, registryPath } = await getLocaleAndRegistry();
      const { scope } = resolveLiveWorkspaceScope(context.agent.cwd, { filePath: registryPath });
      if (scope.sensitiveBlocked) {
        appendAuditEvent({
          source: "paseo-agent-tool",
          action: "blocked-sensitive-path",
          store: scope.store,
          projectSlug: scope.projectSlug,
          status: "blocked",
          detail: `Blocked memory_studio_search in sensitive workspace (${scope.sensitiveReason ?? "sensitive"})`,
        });
        return {
          isError: true,
          text: t(
            locale,
            `Sensitive path breaker: workspace matched ${scope.sensitiveReason ?? "sensitive rule"}. Memory search disabled.`,
            `高敏目录熔断：当前工作区命中 ${scope.sensitiveReason ?? "敏感规则"}，已禁止检索共享记忆。`,
          ),
        };
      }

      const targetStore = input.store ?? scope.store;
      const limit = input.limit ?? 8;
      const mode = input.tags && input.tags.length > 0 && !input.query ? "tags" : "semantic";
      const res = await handleMemorySearch(
        {
          query: input.query,
          tags: input.tags,
          matchAll: input.matchAll,
          store: targetStore,
          limit,
          mode,
        },
        options.getSettings,
        runtimeOpts,
      );

      if (res.error) {
        return {
          isError: true,
          text: t(locale, `Memory search failed: ${res.error}`, `记忆检索失败：${res.error}`),
          structuredContent: { store: res.store, total: 0, items: [], error: res.error },
        };
      }

      const compactItems = res.items.map((item) => ({
        contentHash: item.contentHash,
        store: item.store,
        memoryType: item.memoryType,
        tags: item.tags,
        content: truncateText(item.content, MAX_ITEM_SNIPPET_CHARS),
        updatedAtIso: item.updatedAtIso,
      }));

      if (compactItems.length === 0) {
        return {
          text: t(
            locale,
            `No memories found in store "${targetStore}".`,
            `在存储域「${targetStore}」中未找到匹配记忆。`,
          ),
          structuredContent: { store: res.store, total: 0, items: [], error: null },
        };
      }

      const lines = [
        t(
          locale,
          `Found ${compactItems.length} memory item(s) in store "${res.store}":`,
          `在存储域「${res.store}」检索到 ${compactItems.length} 条记忆：`,
        ),
      ];
      for (const [idx, item] of compactItems.entries()) {
        const tagLine = item.tags.length > 0 ? ` [${item.tags.slice(0, 6).join(", ")}]` : "";
        lines.push(`${idx + 1}. #${item.contentHash.slice(0, 8)}${tagLine}\n${item.content}`);
      }

      return {
        text: truncateText(lines.join("\n\n"), MAX_SEARCH_TEXT_CHARS),
        structuredContent: {
          store: res.store,
          total: compactItems.length,
          items: compactItems,
          error: null,
        },
      };
    },
  });

  const contextTool = defineAgentTool({
    name: "memory_studio_context",
    title: "Get Workspace Memory Context",
    description:
      "Retrieve aggregated Memory Studio workspace context (open todos, canonical decisions, preferences, pitfalls, recent updates) for the current session cwd. Read-only.",
    input: z.object({
      query: z.string().trim().max(300).optional(),
      limit: z.number().int().min(1).max(12).optional(),
    }),
    async execute(input, context) {
      const { locale, registryPath } = await getLocaleAndRegistry();
      const { scope } = resolveLiveWorkspaceScope(context.agent.cwd, { filePath: registryPath });
      if (scope.sensitiveBlocked) {
        appendAuditEvent({
          source: "paseo-agent-tool",
          action: "blocked-sensitive-path",
          store: scope.store,
          projectSlug: scope.projectSlug,
          status: "blocked",
          detail: `Blocked memory_studio_context in sensitive workspace (${scope.sensitiveReason ?? "sensitive"})`,
        });
        return {
          isError: true,
          text: t(
            locale,
            `Sensitive path breaker: workspace matched ${scope.sensitiveReason ?? "sensitive rule"}. Context read disabled.`,
            `高敏目录熔断：当前工作区命中 ${scope.sensitiveReason ?? "敏感规则"}，已禁止读取工作区上下文。`,
          ),
        };
      }

      const res = await handleMemoryContext(
        {
          cwd: context.agent.cwd,
          query: input.query,
          limit: input.limit,
        },
        options.getSettings,
        runtimeOpts,
      );

      if (res.error) {
        return {
          isError: true,
          text: res.summaryMarkdown || res.error,
          structuredContent: {
            scope: res.scope,
            counts: {
              openNotes: 0,
              canonical: 0,
              preferences: 0,
              mistakes: 0,
              recent: 0,
              quotaRadar: 0,
            },
            error: res.error,
          },
        };
      }

      return {
        text: res.summaryMarkdown,
        structuredContent: {
          scope: res.scope,
          counts: {
            openNotes: res.openNotes.length,
            canonical: res.canonicalItems.length,
            preferences: res.preferenceItems.length,
            mistakes: res.mistakeItems.length,
            recent: res.recentItems.length,
            quotaRadar: res.quotaRadarItems.length,
          },
          error: null,
        },
      };
    },
  });

  const storeTool = defineAgentTool({
    name: "memory_studio_store",
    title: "Save Memory to Memory Studio",
    description:
      "Save a concise memory, todo note, preference, pitfall, or handoff note to Memory Studio. Call ONLY when the user explicitly asks to remember or save something. NEVER store secrets, API keys, tokens, cookies, or passwords.",
    input: z.object({
      content: z.string().trim().min(1).max(8000),
      kind: z.enum(["memory", "handoff", "mistake", "note", "preference"]).default("memory"),
      store: WritableStoreSchema.optional(),
      tags: z.array(z.string().trim().min(1).max(64)).max(12).optional(),
      slot: z.string().trim().max(120).optional(),
    }),
    async execute(input, context) {
      const { locale, registryPath } = await getLocaleAndRegistry();
      const { scope } = resolveLiveWorkspaceScope(context.agent.cwd, { filePath: registryPath });
      if (scope.sensitiveBlocked) {
        appendAuditEvent({
          source: "paseo-agent-tool",
          action: "blocked-sensitive-path",
          store: scope.store,
          projectSlug: scope.projectSlug,
          status: "blocked",
          detail: `Blocked memory_studio_store in sensitive workspace (${scope.sensitiveReason ?? "sensitive"})`,
        });
        return {
          isError: true,
          text: t(
            locale,
            `Sensitive path breaker: workspace matched ${scope.sensitiveReason ?? "sensitive rule"}. Memory write disabled.`,
            `高敏目录熔断：当前工作区命中 ${scope.sensitiveReason ?? "敏感规则"}，已禁止写入共享记忆。`,
          ),
        };
      }

      const isRadar = isQuotaRadarTags(input.tags ?? [], input.slot);
      const targetStore =
        input.kind === "preference" || isRadar ? "global" : input.store ?? scope.store;
      const mergedTags = Array.from(
        new Set(
          (isRadar
            ? [...(input.tags ?? [])]
            : [scope.projectTag, scope.projectSlug, ...(input.tags ?? [])]
          ).filter(Boolean),
        ),
      );
      const res = await handleMemoryStore(
        {
          content: input.content,
          store: targetStore,
          memoryType: isRadar ? "note" : input.kind === "memory" ? "note" : input.kind,
          tags: mergedTags,
          slot: isRadar ? QUOTA_RADAR_SLOT : input.slot,
          kind: input.kind,
          sourceCwd: context.agent.cwd,
        },
        options.getSettings,
        "paseo-agent-tool",
        runtimeOpts,
      );

      return {
        isError: !res.ok,
        text: res.message,
        structuredContent: res,
      };
    },
  });

  const guardStatusTool = defineAgentTool({
    name: "memory_studio_guard_status",
    title: "Check Context Guard & Show Handoff Card",
    description:
      "Check the current session's context usage guard status and optionally append an interactive handoff/action card (with user-confirmed native buttons on Orbit mobile) to the timeline. Never executes handoff or archives automatically.",
    input: z.object({
      emitCard: z.boolean().default(true),
      refresh: z.boolean().default(true),
    }),
    async execute(input, context) {
      const { locale } = await getLocaleAndRegistry();
      const status = await options.guard.getStatus(context.paseo, context.agent.id, {
        refresh: input.refresh ?? true,
      });

      let cardAppended = false;
      let deepLink: string | null = null;
      if (input.emitCard !== false) {
        const emitted = await options.guard.emitOnDemandActionCard(
          context.paseo,
          context.agent.id,
          status,
        );
        cardAppended = emitted.cardAppended;
        deepLink = emitted.deepLink;
      }

      const m = status.metrics;
      const usageLine = m
        ? t(
            locale,
            `Context ${m.contextWindowMaxTokens > 0 ? `${m.contextPct.toFixed(1)}%` : "n/a"} (${m.contextTokens}/${m.contextWindowMaxTokens || "?"}), total ${m.cumulativeTokens}, compactions ${m.compactionCount}, turn ${m.turnCount}`,
            `上下文占比 ${m.contextWindowMaxTokens > 0 ? `${m.contextPct.toFixed(1)}%` : "未知"}（${m.contextTokens}/${m.contextWindowMaxTokens || "?"}），累计 ${m.cumulativeTokens}，压缩 ${m.compactionCount} 次，第 ${m.turnCount} 轮`,
          )
        : t(locale, "No usage metrics sampled yet.", "暂未采集到用量快照。");
      const lockLine = status.handedOff
        ? t(
            locale,
            `Locked: already relayed to "${status.latestTarget?.title ?? status.handedOff.toTitle}" (Round ${status.latestTarget?.relayRound ?? status.handedOff.relayRound}).`,
            `已锁定：此前已接力至「${status.latestTarget?.title ?? status.handedOff.toTitle}」（第 ${status.latestTarget?.relayRound ?? status.handedOff.relayRound} 轮）。`,
          )
        : status.muted
          ? t(locale, "Alerts muted for this session.", "本会话护栏提醒已静音。")
          : "";
      const cardLine =
        input.emitCard === false
          ? ""
          : cardAppended
            ? t(
                locale,
                "Appended an interactive handoff action card to the timeline. Use the card buttons to confirm any handoff, snooze, mute, or unlock action.",
                "已在时间线追加可交互交接操作卡；请直接在卡片按钮上二次确认执行交接、暂缓、静音或解锁。",
              )
            : t(
                locale,
                "Could not append timeline action card (non-fatal).",
                "未能追加时间线操作卡（不影响状态查询）。",
              );

      const text = [
        t(
          locale,
          `Guard level: ${status.level.toUpperCase()}`,
          `护栏等级：${status.level.toUpperCase()}`,
        ),
        usageLine,
        status.reasons.length > 0
          ? t(
              locale,
              `Triggers: ${status.reasons.join("; ")}`,
              `触发依据：${status.reasons.join("；")}`,
            )
          : "",
        lockLine,
        cardLine,
      ]
        .filter(Boolean)
        .join("\n");

      return {
        text,
        structuredContent: {
          agentId: status.agentId,
          level: status.level,
          shouldPrompt: status.shouldPrompt,
          muted: status.muted,
          snoozedUntilTurn: status.snoozedUntilTurn,
          locked: Boolean(status.handedOff),
          reasons: status.reasons,
          metrics: status.metrics,
          cardAppended,
          deepLink,
        },
      };
    },
  });

  const tools: AgentToolDefinition[] = [searchTool, contextTool];
  if (includeWriteTools) {
    tools.push(storeTool);
  }
  tools.push(guardStatusTool);
  return tools;
}

/**
 * Applies settings, capability, sensitive-path, locked-session, and disabledTools gating.
 */
export function resolveSessionAgentTools(input: {
  settings: Pick<MemoryStudioSettingsValues, "agentToolsEnabled">;
  capabilities: { tools: boolean; disabledTools?: readonly string[] };
  sensitiveBlocked: boolean;
  locked: boolean;
  createTools: (opts: { includeWriteTools: boolean }) => AgentToolDefinition[];
}): AgentToolDefinition[] {
  if (!input.settings.agentToolsEnabled || !input.capabilities.tools || input.sensitiveBlocked) {
    return [];
  }
  const disabled = new Set(input.capabilities.disabledTools ?? []);
  const includeWriteTools = !input.locked;
  return input.createTools({ includeWriteTools }).filter((tool) => !disabled.has(tool.name));
}

/**
 * Merges newly attached tools into an existing tools list without duplicating names.
 */
export function mergeAgentTools(
  existing: readonly AgentToolDefinition[] | undefined,
  incoming: readonly AgentToolDefinition[],
): AgentToolDefinition[] {
  const result = existing ? [...existing] : [];
  const seen = new Set(result.map((tool) => tool.name));
  for (const tool of incoming) {
    if (!seen.has(tool.name)) {
      seen.add(tool.name);
      result.push(tool);
    }
  }
  return result;
}
