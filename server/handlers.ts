import type { RpcInput } from "@getpaseo/plugin";
import {
  type memoryArchiveRpc,
  type memoryCandidatesRpc,
  type memoryContextRpc,
  type memoryResolveScopeRpc,
  type memorySearchRpc,
  type memoryStoreRpc,
  memoryStudioSettingsSchema,
  type MemoryStudioSettingsValues,
  type memoryUpdateRpc,
} from "../shared/contracts.js";
import { t } from "../shared/i18n.js";
import {
  isQuotaRadarTags,
  QUOTA_RADAR_SLOT,
  QUOTA_RADAR_TAG,
} from "../shared/quota-radar.js";
import type { WritableStore } from "../shared/workspace-map.js";
import { appendAuditEvent } from "./audit-log.js";
import { fetchWorkspaceContext, invalidateContextCache } from "./context-builder.js";
import { invalidateInsightsCache } from "./insights-engine.js";
import { archiveSupersededQuotaRadar } from "./quota-radar-service.js";
import { isLiveSensitiveWorkspacePath, resolveLiveWorkspaceScope } from "./registry-loader.js";
import { resolveStorageProvider } from "./storage/index.js";

export type SettingsReader = () => Promise<MemoryStudioSettingsValues>;

export interface HandlerRuntimeOptions {
  dataDir?: string;
  registryPath?: string;
}

export function makeDefaultSettings(): MemoryStudioSettingsValues {
  return memoryStudioSettingsSchema.parse({});
}

export async function handleMemoryHealth(
  getSettings: SettingsReader,
  options?: HandlerRuntimeOptions,
) {
  const settings = await getSettings();
  const provider = await resolveStorageProvider(settings, { dataDir: options?.dataDir });
  return provider.getHealth(Math.max(settings.injectTimeoutMs, 3500));
}

export async function handleMemoryResolveScope(
  input: RpcInput<typeof memoryResolveScopeRpc>,
  getSettings?: SettingsReader,
  options?: HandlerRuntimeOptions,
) {
  const settings = getSettings ? await getSettings() : makeDefaultSettings();
  return resolveLiveWorkspaceScope(input.cwd, {
    filePath: options?.registryPath ?? (settings.projectRegistryPath || undefined),
  });
}

export async function handleMemorySearch(
  input: RpcInput<typeof memorySearchRpc>,
  getSettings: SettingsReader,
  options?: HandlerRuntimeOptions,
) {
  const started = Date.now();
  const settings = await getSettings();
  const provider = await resolveStorageProvider(settings, { dataDir: options?.dataDir });
  const timeoutMs = Math.max(settings.injectTimeoutMs, 4500);

  try {
    let items;
    if (input.mode === "tags" && input.tags && input.tags.length > 0) {
      items = await provider.searchByTags({
        tags: input.tags,
        matchAll: input.matchAll,
        store: input.store,
        limit: input.limit,
        timeoutMs,
      });
    } else if (input.query && input.query.trim().length > 0) {
      items = await provider.searchSemantic({
        query: input.query.trim(),
        store: input.store,
        nResults: input.limit,
        timeoutMs,
      });
    } else {
      items = await provider.listRecentMemories({
        store: input.store,
        limit: input.limit,
        timeoutMs,
      });
    }

    return {
      items,
      total: items.length,
      store: input.store,
      latencyMs: Date.now() - started,
      error: null,
    };
  } catch (err) {
    return {
      items: [],
      total: 0,
      store: input.store,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : "Search failed",
    };
  }
}

export async function handleMemoryContext(
  input: RpcInput<typeof memoryContextRpc>,
  getSettings: SettingsReader,
  options?: HandlerRuntimeOptions,
) {
  const started = Date.now();
  const settings = await getSettings();
  const locale = settings.locale ?? "en";
  const registryPath = options?.registryPath ?? (settings.projectRegistryPath || undefined);
  const { scope } = resolveLiveWorkspaceScope(input.cwd, { filePath: registryPath });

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
        `Workspace matched sensitive path protection (${scope.sensitiveReason ?? "blocked"}). Memory read/write disabled.`,
        `当前工作区命中高敏目录保护（${scope.sensitiveReason ?? "已熔断"}），已暂停自动读取与写入共享记忆。`,
      ),
      latencyMs: 0,
      error: null,
    };
  }

  try {
    const provider = await resolveStorageProvider(settings, { dataDir: options?.dataDir });
    const bundle = await fetchWorkspaceContext({
      provider,
      cwd: input.cwd,
      query: input.query,
      maxInjectChars: settings.maxInjectChars,
      timeoutMs: Math.max(settings.injectTimeoutMs, 3500),
      limit: input.limit,
      registryPath,
      locale,
    });
    return {
      scope: bundle.scope,
      openNotes: bundle.openNotes,
      canonicalItems: bundle.canonicalItems,
      preferenceItems: bundle.preferenceItems,
      mistakeItems: bundle.mistakeItems,
      recentItems: bundle.recentItems,
      quotaRadarItems: bundle.quotaRadarItems,
      summaryMarkdown: bundle.summaryMarkdown,
      latencyMs: bundle.latencyMs,
      error: null,
    };
  } catch (err) {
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
        "Memory storage is unreachable or timed out.",
        "拉取共享上下文超时或存储服务暂不可达。",
      ),
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : "Failed to fetch workspace context",
    };
  }
}

export function buildStoreTags(input: {
  tags: string[];
  kind: "memory" | "handoff" | "mistake" | "note" | "preference";
  slot?: string;
}): string[] {
  const cleaned = input.tags.filter(Boolean);
  if (isQuotaRadarTags(cleaned, input.slot)) {
    const stripped = cleaned.filter((raw) => {
      const low = raw.trim().toLowerCase();
      return (
        low !== "canonical" &&
        low !== "pending-note" &&
        low !== "status:open" &&
        low !== "status:done"
      );
    });
    return Array.from(
      new Set([
        ...stripped,
        QUOTA_RADAR_TAG,
        QUOTA_RADAR_SLOT,
        "domain:global",
        "agent:paseo",
      ]),
    );
  }
  const hasStatusTag = cleaned.some((tag) => /^status:/i.test(tag));
  return Array.from(
    new Set(
      [
        ...cleaned,
        input.kind === "mistake" ? "mistake-note" : null,
        input.kind === "mistake" ? "error-replay" : null,
        input.kind === "handoff" ? "handoff" : null,
        input.kind === "note" ? "pending-note" : null,
        input.kind === "note" && !hasStatusTag ? "status:open" : null,
        input.kind === "preference" ? "user-preference" : null,
        input.kind === "preference" ? "global" : null,
        input.slot ? input.slot : null,
        "agent:paseo",
      ].filter((v): v is string => Boolean(v)),
    ),
  );
}

export async function handleMemoryStore(
  input: RpcInput<typeof memoryStoreRpc>,
  getSettings: SettingsReader,
  auditSource = "paseo-plugin",
  options?: HandlerRuntimeOptions,
) {
  const settings = await getSettings();
  const locale = settings.locale ?? "en";
  const registryPath = options?.registryPath ?? (settings.projectRegistryPath || undefined);

  if (input.sourceCwd) {
    const sensitive = isLiveSensitiveWorkspacePath(input.sourceCwd, { filePath: registryPath });
    if (sensitive.blocked) {
      appendAuditEvent({
        source: auditSource,
        action: "blocked-sensitive-path",
        store: input.store,
        status: "blocked",
        detail: `Blocked write in sensitive workspace (${sensitive.matchedPattern ?? "sensitive"})`,
      });
      return {
        ok: false,
        contentHash: null,
        message: t(
          locale,
          `Sensitive path breaker: workspace matched ${sensitive.matchedPattern}. Write blocked.`,
          `高敏目录熔断：当前工作区命中 ${sensitive.matchedPattern}，禁止写入共享记忆。`,
        ),
      };
    }
  }

  const provider = await resolveStorageProvider(settings, { dataDir: options?.dataDir });
  const isRadar = isQuotaRadarTags(input.tags, input.slot);
  const targetStore: WritableStore =
    input.kind === "preference" || isRadar ? "global" : input.store;
  const tags = buildStoreTags(input);

  const memoryType = isRadar
    ? "note"
    : input.kind === "mistake"
      ? "mistake"
      : input.kind === "note"
        ? "pending_note"
        : input.kind === "preference"
          ? "user_preference"
          : input.memoryType || "handoff";

  const slotValue = isRadar ? QUOTA_RADAR_SLOT : input.slot;
  const result = await provider.storeMemory({
    content: input.content,
    store: targetStore,
    memoryType,
    tags,
    metadata: {
      source: auditSource,
      kind: input.kind,
      ...(slotValue ? { slot: slotValue } : {}),
    },
    timeoutMs: 6000,
  });

  if (result.ok) {
    let message = result.message;
    let archiveDetail = "";
    if (isRadar && result.contentHash) {
      const archived = await archiveSupersededQuotaRadar(provider, {
        keepContentHash: result.contentHash,
        store: "global",
        slot: QUOTA_RADAR_SLOT,
        timeoutMs: 6000,
      });
      if (archived.archivedCount > 0) {
        archiveDetail =
          locale === "zh-CN"
            ? `（已自动归档旧雷达副本 ${archived.archivedCount} 条）`
            : ` (archived ${archived.archivedCount} superseded radar item(s))`;
        message = `${message}${archiveDetail}`;
      }
    }
    invalidateContextCache();
    invalidateInsightsCache();
    appendAuditEvent({
      source: auditSource,
      action: "store",
      store: targetStore,
      status: "ok",
      detail: `Stored ${memoryType} #${result.contentHash?.slice(0, 8) ?? "?"}${archiveDetail}`,
    });
    return { ...result, message };
  } else if (result.secretLabel) {
    appendAuditEvent({
      source: auditSource,
      action: "blocked-secret",
      store: targetStore,
      status: "blocked",
      detail: `Blocked secret write: ${result.secretLabel}`,
    });
  }
  return result;
}

export async function handleMemoryUpdate(
  input: RpcInput<typeof memoryUpdateRpc>,
  getSettings: SettingsReader,
  auditSource = "paseo-plugin",
  options?: HandlerRuntimeOptions,
) {
  const settings = await getSettings();
  const locale = settings.locale ?? "en";
  const registryPath = options?.registryPath ?? (settings.projectRegistryPath || undefined);

  if (input.sourceCwd) {
    const sensitive = isLiveSensitiveWorkspacePath(input.sourceCwd, { filePath: registryPath });
    if (sensitive.blocked) {
      appendAuditEvent({
        source: auditSource,
        action: "blocked-sensitive-path",
        store: input.store ?? null,
        status: "blocked",
        detail: `Blocked update in sensitive workspace (${sensitive.matchedPattern ?? "sensitive"})`,
      });
      return {
        ok: false,
        contentHash: null,
        message: t(
          locale,
          `Sensitive path breaker: workspace matched ${sensitive.matchedPattern}. Update blocked.`,
          `高敏目录熔断：当前工作区命中 ${sensitive.matchedPattern}，禁止更新共享记忆。`,
        ),
      };
    }
  }

  const provider = await resolveStorageProvider(settings, { dataDir: options?.dataDir });
  const result = await provider.updateMemory({
    contentHash: input.contentHash,
    content: input.content,
    store: input.store,
    tags: input.tags,
    memoryType: input.memoryType,
    timeoutMs: 6000,
  });

  if (result.ok) {
    invalidateContextCache();
    invalidateInsightsCache();
    appendAuditEvent({
      source: auditSource,
      action: "update",
      store: input.store ?? null,
      status: "ok",
      detail: `Updated memory #${(result.contentHash ?? input.contentHash).slice(0, 8)}`,
    });
  } else if (result.secretLabel) {
    appendAuditEvent({
      source: auditSource,
      action: "blocked-secret",
      store: input.store ?? null,
      status: "blocked",
      detail: `Blocked secret update: ${result.secretLabel}`,
    });
  }
  return result;
}

export async function handleMemoryArchive(
  input: RpcInput<typeof memoryArchiveRpc>,
  getSettings: SettingsReader,
  auditSource = "paseo-plugin",
  options?: HandlerRuntimeOptions,
) {
  const settings = await getSettings();
  const provider = await resolveStorageProvider(settings, { dataDir: options?.dataDir });

  const result = await provider.archiveMemory({
    contentHash: input.contentHash,
    store: input.store,
    timeoutMs: 6000,
  });
  if (result.ok) {
    invalidateContextCache();
    invalidateInsightsCache();
    appendAuditEvent({
      source: auditSource,
      action: "archive",
      store: input.store,
      status: "ok",
      detail: `Archived #${input.contentHash.slice(0, 8)}`,
    });
  }
  return result;
}

export async function handleMemoryCandidates(
  input: RpcInput<typeof memoryCandidatesRpc>,
  getSettings: SettingsReader,
  options?: HandlerRuntimeOptions,
) {
  const settings = await getSettings();
  const provider = await resolveStorageProvider(settings, { dataDir: options?.dataDir });
  try {
    const res = await provider.listConsolidationCandidates({
      store: input.store,
      minAgeDays: input.minAgeDays,
      limit: input.limit,
      timeoutMs: Math.max(settings.injectTimeoutMs, 12000),
    });
    return {
      items: res.items,
      scanned: res.scanned,
      protectedSkipped: res.protectedSkipped,
      store: input.store,
      error: null,
    };
  } catch (err) {
    return {
      items: [],
      scanned: 0,
      protectedSkipped: 0,
      store: input.store,
      error: err instanceof Error ? err.message : "Failed to scan candidates",
    };
  }
}
