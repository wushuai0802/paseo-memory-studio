import type { PluginServerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  guardActionRpc,
  guardStatusRpc,
  guardSubscribe,
  handoffExecuteRpc,
  handoffOptionsRpc,
  memoryArchiveRpc,
  memoryCandidatesRpc,
  memoryContextRpc,
  memoryHealthRpc,
  memoryResolveScopeRpc,
  memorySearchRpc,
  memoryStoreRpc,
  memoryStudioSettings,
  memoryStudioSettingsSchema,
  type MemoryStudioSettingsValues,
  memoryUpdateRpc,
  memoryWebInfoRpc,
  memoryWebTokenRotateRpc,
  memoryWebTokenRpc,
} from "./shared/contracts.js";
import { buildLockedSystemPrompt } from "./shared/handoff-prompt.js";
import {
  createMemoryStudioAgentTools,
  mergeAgentTools,
  resolveSessionAgentTools,
} from "./server/agent-tools.js";
import { appendAuditEvent } from "./server/audit-log.js";
import { fetchWorkspaceContext } from "./server/context-builder.js";
import { ContextGuardService } from "./server/context-guard.js";
import {
  handleMemoryArchive,
  handleMemoryCandidates,
  handleMemoryContext,
  handleMemoryHealth,
  handleMemoryResolveScope,
  handleMemorySearch,
  handleMemoryStore,
  handleMemoryUpdate,
  makeDefaultSettings,
} from "./server/handlers.js";
import { HandoffOrchestrator } from "./server/handoff-orchestrator.js";
import { buildQuotaRadarUsageReport } from "./server/quota-radar-service.js";
import { resolveLiveWorkspaceScope } from "./server/registry-loader.js";
import { closeLocalStorageProviders, resolveStorageProvider } from "./server/storage/index.js";
import { MemoryWebConsoleServer } from "./server/web-console.js";

function isProviderInjectionEnabled(
  provider: string,
  settings: MemoryStudioSettingsValues,
): boolean {
  const normalized = provider.toLowerCase();
  if (normalized === "claude" || normalized.startsWith("claude/")) {
    return settings.injectClaude;
  }
  if (normalized === "codex" || normalized.startsWith("codex/")) {
    return settings.injectCodex;
  }
  if (normalized === "antigravity" || normalized.startsWith("antigravity/")) {
    return settings.injectAntigravity;
  }
  return true;
}

function readLockedMetadata(metadata: Readonly<Record<string, unknown>> | undefined) {
  const raw = metadata?.["memoryStudio.handedOff"];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.toAgentId !== "string" || !obj.toAgentId) return null;
  return {
    toAgentId: obj.toAgentId,
    toTitle: typeof obj.toTitle === "string" ? obj.toTitle : obj.toAgentId,
    relayRound: typeof obj.relayRound === "number" && obj.relayRound >= 1 ? obj.relayRound : 1,
    handedOffAt: typeof obj.handedOffAt === "string" ? obj.handedOffAt : "previously",
  };
}

export default function contribute(server: PluginServerContext) {
  const settingsHandle = server.registerSettings(memoryStudioSettings);

  const readSettings = async (): Promise<MemoryStudioSettingsValues> => {
    try {
      const state = await settingsHandle.read();
      if (state.status === "ready") {
        const parsed = memoryStudioSettingsSchema.safeParse(state.values);
        if (parsed.success) return parsed.data;
      }
    } catch (err) {
      console.warn(
        "[memory-studio] failed to read settings, using defaults:",
        err instanceof Error ? err.message : "unknown",
      );
    }
    return makeDefaultSettings();
  };

  let webConsole: MemoryWebConsoleServer | null = null;
  const getWebConsoleBaseUrl = (): string | null => {
    const info = webConsole?.getInfo();
    return info?.privateNetUrl ?? null;
  };

  const guard = new ContextGuardService({
    getSettings: readSettings,
    notifications: server.notifications,
    getWebConsoleBaseUrl,
  });

  const orchestrator = new HandoffOrchestrator({
    guard,
    getSettings: readSettings,
    getWebConsoleBaseUrl,
  });

  const activeWebConsole = new MemoryWebConsoleServer({
    getSettings: readSettings,
    guard,
    orchestrator,
  });
  webConsole = activeWebConsole;

  void readSettings().then((cfg) => activeWebConsole.applySettings(cfg));
  const unsubscribeSettings = settingsHandle.subscribe((state) => {
    if (state.status === "ready") {
      const parsed = memoryStudioSettingsSchema.safeParse(state.values);
      if (parsed.success) {
        void activeWebConsole.applySettings(parsed.data);
      }
    }
  });

  server.handle(memoryHealthRpc, (_input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return handleMemoryHealth(readSettings);
  });
  server.handle(memoryResolveScopeRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return handleMemoryResolveScope(input, readSettings);
  });
  server.handle(memorySearchRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return handleMemorySearch(input, readSettings);
  });
  server.handle(memoryContextRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return handleMemoryContext(input, readSettings);
  });
  server.handle(memoryStoreRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return handleMemoryStore(input, readSettings);
  });
  server.handle(memoryUpdateRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return handleMemoryUpdate(input, readSettings);
  });
  server.handle(memoryArchiveRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return handleMemoryArchive(input, readSettings);
  });
  server.handle(memoryCandidatesRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return handleMemoryCandidates(input, readSettings);
  });
  server.handle(memoryWebInfoRpc, async (_input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    const cfg = await readSettings();
    return activeWebConsole.applySettings(cfg);
  });
  server.handle(memoryWebTokenRpc, async (_input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return activeWebConsole.getAccessTokenInfo();
  });
  server.handle(memoryWebTokenRotateRpc, async (_input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return activeWebConsole.rotateAccessToken();
  });

  server.handle(guardStatusRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return guard.getStatus(ctx.paseo, input.agentId, { refresh: input.refresh });
  });

  server.handle(guardActionRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return guard.applyAction(ctx.paseo, input.agentId, input.action, input.snoozeTurns);
  });

  server.handle(guardSubscribe, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    if (ctx.signal.aborted) {
      return () => {};
    }
    const unsubscribe = guard.subscribe(input.agentId, (status) => {
      if (!ctx.signal.aborted) {
        void ctx.push(status).catch(() => {});
      }
    });
    void guard
      .getStatus(ctx.paseo, input.agentId, { refresh: false })
      .then((initialStatus) => {
        if (!ctx.signal.aborted) {
          return ctx.push(initialStatus);
        }
        return undefined;
      })
      .catch(() => {});

    return () => {
      unsubscribe();
    };
  });

  server.handle(handoffOptionsRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return orchestrator.getOptions(ctx.paseo, input.agentId);
  });

  server.handle(handoffExecuteRpc, (input, ctx) => {
    activeWebConsole.attachPaseoApi(ctx?.paseo);
    return orchestrator.executeHandoff(ctx.paseo, input);
  });

  const removeOpenHook = server.addHook("agent.open.before", async ({ request }, context) => {
    activeWebConsole.attachPaseoApi(context?.paseo);
    if (request.background || request.purpose === "history") {
      return;
    }

    const cfg = await readSettings();
    const registryPath = cfg.projectRegistryPath || undefined;
    const { scope } = resolveLiveWorkspaceScope(request.cwd, { filePath: registryPath });
    const locked = guard.getLockedInfo(request.agentId) ?? readLockedMetadata(request.metadata);

    const sessionTools = resolveSessionAgentTools({
      settings: cfg,
      capabilities: request.capabilities,
      sensitiveBlocked: scope.sensitiveBlocked,
      locked: Boolean(locked),
      createTools: ({ includeWriteTools }) =>
        createMemoryStudioAgentTools({
          getSettings: readSettings,
          guard,
          registryPath,
          includeWriteTools,
        }),
    });

    const extraSystemPrompts: string[] = [];
    let envPatch: Record<string, string> | null = null;

    if (request.capabilities.appendSystemPrompt) {
      if (locked) {
        const latest = guard.resolveLatestHandoffTarget(request.agentId);
        extraSystemPrompts.push(
          buildLockedSystemPrompt({
            sourceAgentId: request.agentId,
            toAgentId: locked.toAgentId,
            toTitle: locked.toTitle,
            relayRound: locked.relayRound,
            handedOffAt: locked.handedOffAt,
            latestTargetAgentId: latest?.agentId ?? null,
            latestTargetTitle: latest?.title ?? null,
            latestRelayRound: latest?.relayRound ?? null,
            locale: cfg.locale,
          }),
        );
      } else if (scope.sensitiveBlocked) {
        appendAuditEvent({
          source: "paseo-open",
          action: "blocked-sensitive-path",
          store: scope.store,
          projectSlug: scope.projectSlug,
          status: "blocked",
          detail: `Skipped injection in sensitive workspace (${scope.sensitiveReason ?? "sensitive"})`,
        });
        envPatch = { PASEO_MEMORY_STUDIO: "1" };
      } else if (cfg.injectOnOpen && isProviderInjectionEnabled(request.provider, cfg)) {
        try {
          const provider = await resolveStorageProvider(cfg);
          const bundle = await fetchWorkspaceContext({
            provider,
            cwd: request.cwd,
            maxInjectChars: cfg.maxInjectChars,
            timeoutMs: cfg.injectTimeoutMs,
            limit: 4,
            registryPath,
            locale: cfg.locale,
          });

          if (bundle.systemPromptBlock) {
            appendAuditEvent({
              source: "paseo-open",
              action: "inject",
              store: bundle.scope.store,
              projectSlug: bundle.scope.projectSlug,
              status: "ok",
              detail: `Injected ${bundle.systemPromptBlock.length} chars (notes ${bundle.openNotes.length}, canonical ${bundle.canonicalItems.length})`,
            });
            envPatch = { PASEO_MEMORY_STUDIO: "1" };
            extraSystemPrompts.push(bundle.systemPromptBlock);
          }
        } catch (err) {
          console.warn(
            "[memory-studio] agent.open.before inject skipped:",
            err instanceof Error ? err.message : "unknown",
          );
        }
      }
    }

    if (extraSystemPrompts.length === 0 && sessionTools.length === 0 && !envPatch) {
      return;
    }

    return {
      ...request,
      ...(envPatch ? { env: { ...request.env, ...envPatch } } : {}),
      ...(extraSystemPrompts.length > 0
        ? { appendSystemPrompt: [...(request.appendSystemPrompt ?? []), ...extraSystemPrompts] }
        : {}),
      ...(sessionTools.length > 0
        ? { tools: mergeAgentTools(request.tools, sessionTools) }
        : {}),
    };
  });

  const removeTurnAfterHook = server.addHook("agent.turn.after", async (payload, context) => {
    activeWebConsole.attachPaseoApi(context?.paseo);
    await guard.onTurnAfter(
      payload,
      context,
      async (agentId, pending, turnId) => {
        await orchestrator.completePendingRefine(context.paseo, agentId, pending, turnId);
      },
      async (agentId, status, snapshot) => {
        await orchestrator.maybeAutoHandoff(context.paseo, agentId, status, snapshot);
      },
    );
  });

  const removeArchiveAfterHook = server.addHook("agent.archive.after", async (payload, context) => {
    activeWebConsole.attachPaseoApi(context?.paseo);
    await guard.onArchiveAfter(payload.agent.id);
  });

  if (typeof server.registerUsageSource === "function") {
    const quotaRadarUsageInputSchema = z
      .object({ kind: z.literal("global-quota-radar") })
      .strict();
    server.registerUsageSource({
      id: "quota-radar",
      label: "Quota & Reset Radar",
      icon: "assets/radar-icon.svg",
      providers: ["codex", "claude", "antigravity"],
      cacheTtlMs: 120_000,
      input: quotaRadarUsageInputSchema,
      discover: async (scope) => {
        if (scope.kind !== "global") return [];
        const cfg = await readSettings();
        if (!cfg.enableQuotaRadarUsageSource) return [];
        return [
          {
            key: "quota-radar-global",
            label:
              cfg.locale === "zh-CN"
                ? "全局 TTL 额度与重置提醒"
                : "Global TTL Quota & Advisory Radar",
            provider: "codex",
            input: { kind: "global-quota-radar" },
          },
        ];
      },
      fetch: async () => {
        const cfg = await readSettings();
        const provider = await resolveStorageProvider(cfg);
        return buildQuotaRadarUsageReport(provider, {
          locale: cfg.locale,
          timeoutMs: Math.max(cfg.injectTimeoutMs, 3500),
        });
      },
    });
  }

  return () => {
    unsubscribeSettings();
    guard.dispose();
    void activeWebConsole.stop();
    closeLocalStorageProviders();
    removeArchiveAfterHook();
    removeTurnAfterHook();
    removeOpenHook();
  };
}
