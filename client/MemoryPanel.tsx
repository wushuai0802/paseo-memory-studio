import {
  openExternalUrl,
  type PluginWorkspacePanelProps,
  useComposers,
  usePaseo,
  useRpc,
  useSettings,
  useTabState,
  useWorkspace,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { z } from "zod";
import {
  type MemoryItem,
  type MemoryPanelParams,
  memoryContextRpc,
  memoryHealthRpc,
  memorySearchRpc,
  memoryStoreRpc,
  memoryStudioSettings,
  memoryUpdateRpc,
  memoryWebInfoRpc,
  memoryWebTokenRpc,
  QueryStoreSchema,
} from "../shared/contracts.js";
import { t } from "../shared/i18n.js";
import {
  BUILTIN_QUERY_STORES,
  BUILTIN_WRITABLE_STORES,
  isValidWritableStore,
  type MemoryStore,
  resolveWorkspaceMemoryScope,
  type WritableStore,
} from "../shared/workspace-map.js";

const tabStateSchema = z.object({
  mode: z.enum(["search", "store"]).default("search"),
  selectedStore: QueryStoreSchema.optional(),
  query: z.string().default(""),
  quickPreset: z.enum(["semantic", "note", "canonical", "mistake", "handoff"]).default("semantic"),
});

function Chip({
  label,
  active,
  onPress,
  theme,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  theme: PluginWorkspacePanelProps["theme"];
}) {
  const sm = theme.fontSize?.sm ?? 12;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: active ? theme.colors.accent : theme.colors.border,
        backgroundColor: active ? theme.colors.accent : theme.colors.surface1,
      }}
    >
      <Text
        style={{
          color: active ? theme.colors.accentForeground : theme.colors.foreground,
          fontSize: sm,
          fontWeight: active ? "600" : "400",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function MemoryPanel({
  theme,
  layout,
  workspaceId,
  params,
  revision,
  tab,
}: PluginWorkspacePanelProps<MemoryPanelParams>) {
  const workspace = useWorkspace(workspaceId, (w) => ({
    name: w.name,
    directory: w.directory,
  }));
  const fallbackScope = useMemo(
    () => resolveWorkspaceMemoryScope(workspace?.directory),
    [workspace?.directory],
  );
  const settings = useSettings(memoryStudioSettings);
  const locale = settings.status === "ready" ? settings.values.locale : "en";
  const toast = useToast();
  const queryClient = useQueryClient();
  const paseo = usePaseo();
  const focusedComposers = useComposers({ focused: true });

  const callHealth = useRpc(memoryHealthRpc);
  const callSearch = useRpc(memorySearchRpc);
  const callContext = useRpc(memoryContextRpc);
  const callStore = useRpc(memoryStoreRpc);
  const callUpdate = useRpc(memoryUpdateRpc);
  const callWebInfo = useRpc(memoryWebInfoRpc);
  const callWebToken = useRpc(memoryWebTokenRpc);

  const [uiState, setUiState] = useTabState(tab, tabStateSchema, {
    mode: "search",
    query: "",
    quickPreset: "semantic",
  });

  const activeStore: MemoryStore =
    uiState.selectedStore ??
    (settings.status === "ready" ? settings.values.defaultStore : "all");

  const contextQuery = useQuery({
    queryKey: ["memory-studio", "context", workspace?.directory ?? ""],
    queryFn: () => callContext({ cwd: workspace?.directory }),
    enabled: Boolean(workspace?.directory),
    staleTime: 45_000,
  });

  const scope = contextQuery.data?.scope ?? fallbackScope;

  const queryStoreOptions = useMemo(
    () => Array.from(new Set<string>([...BUILTIN_QUERY_STORES, scope.store])),
    [scope.store],
  );
  const writableStoreOptions = useMemo(
    () => Array.from(new Set<string>([...BUILTIN_WRITABLE_STORES, scope.store])),
    [scope.store],
  );

  const typeOptions = useMemo(
    () =>
      [
        { label: t(locale, "Handoff (handoff)", "交接 (handoff)"), value: "handoff" },
        { label: t(locale, "Todo (pending_note)", "待办 (pending_note)"), value: "pending_note" },
        { label: t(locale, "Mistake (mistake)", "避坑 (mistake)"), value: "mistake" },
        {
          label: t(locale, "Preference (user_preference)", "偏好 (user_preference)"),
          value: "user_preference",
        },
        {
          label: t(locale, "Baseline (service_baseline)", "服务基线 (service_baseline)"),
          value: "service_baseline",
        },
        { label: t(locale, "Decision (decision)", "决策规范 (decision)"), value: "decision" },
      ] as const,
    [locale],
  );

  const [draftQuery, setDraftQuery] = useState(uiState.query);
  const [targetStore, setTargetStore] = useState<WritableStore>(scope.store);
  const [writeKind, setWriteKind] = useState<
    "handoff" | "mistake" | "memory" | "note" | "preference"
  >("handoff");
  const [memoryType, setMemoryType] = useState<string>("handoff");
  const [slotText, setSlotText] = useState<string>(`${scope.slotPrefix}master`);
  const [tagsInput, setTagsInput] = useState<string>(`${scope.projectTag}, ${scope.projectSlug}`);
  const [updateHash, setUpdateHash] = useState<string>("");
  const [draftContent, setDraftContent] = useState<string>("");

  const { setTitle } = tab;
  useEffect(() => {
    setTitle(
      scope.sensitiveBlocked
        ? t(locale, "Memory · Protected", "共享记忆 · 已保护")
        : `${t(locale, "Memory", "共享记忆")} · ${scope.store}`,
    );
  }, [scope.store, scope.sensitiveBlocked, locale, setTitle]);

  useEffect(() => {
    if (updateHash.trim().length > 0) return;
    setTargetStore(scope.store);
    setSlotText(`${scope.slotPrefix}master`);
    setTagsInput(`${scope.projectTag}, ${scope.projectSlug}`);
  }, [scope.store, scope.slotPrefix, scope.projectTag, scope.projectSlug, updateHash]);

  useEffect(() => {
    if (revision === 0 && !params.query && !params.tab && !params.store) return;
    const nextMode = params.tab ?? uiState.mode;
    const nextQuery = params.query ?? uiState.query;
    const nextStore = params.store ?? uiState.selectedStore;
    setDraftQuery(nextQuery);
    setUiState({
      mode: nextMode,
      query: nextQuery,
      selectedStore: nextStore,
      quickPreset: "semantic",
    });
  }, [revision, params.query, params.tab, params.store]);

  const healthQuery = useQuery({
    queryKey: ["memory-studio", "health"],
    queryFn: () => callHealth({}),
    staleTime: 30_000,
  });

  const searchQuery = useQuery({
    queryKey: [
      "memory-studio",
      "search",
      activeStore,
      uiState.quickPreset,
      uiState.query,
    ],
    queryFn: () => {
      if (uiState.quickPreset === "note") {
        return callSearch({
          tags: ["pending-note", "status:open"],
          matchAll: true,
          store: activeStore,
          limit: 20,
          mode: "tags",
        });
      }
      if (uiState.quickPreset === "canonical") {
        return callSearch({
          tags: ["canonical"],
          matchAll: false,
          store: activeStore,
          limit: 15,
          mode: "tags",
        });
      }
      if (uiState.quickPreset === "mistake") {
        return callSearch({
          tags: ["mistake-note"],
          matchAll: false,
          store: activeStore,
          limit: 15,
          mode: "tags",
        });
      }
      if (uiState.quickPreset === "handoff") {
        return callSearch({
          tags: ["handoff", scope.projectTag],
          matchAll: false,
          store: activeStore,
          limit: 15,
          mode: "tags",
        });
      }
      return callSearch({
        query: uiState.query || undefined,
        store: activeStore,
        limit: 15,
        mode: "semantic",
      });
    },
    enabled: uiState.mode === "search",
  });

  const completeNoteMutation = useMutation({
    mutationFn: async (item: MemoryItem) => {
      const store: WritableStore =
        item.store && isValidWritableStore(item.store) ? item.store : "default";
      const nextTags = Array.from(
        new Set([
          ...item.tags.filter((tag) => !/^status:(open|done)$/i.test(tag)),
          "pending-note",
          "status:done",
        ]),
      );
      return callUpdate({
        contentHash: item.contentHash,
        content: item.content,
        store,
        tags: nextTags,
        memoryType: item.memoryType ?? "pending_note",
        sourceCwd: workspace?.directory,
      });
    },
    onSuccess: (res) => {
      if (res.ok) {
        toast.show(t(locale, "Marked todo as done", "待办已标记完成"), { variant: "success" });
        void queryClient.invalidateQueries({ queryKey: ["memory-studio"] });
      } else {
        toast.error(res.message);
      }
    },
  });

  const storeMutation = useMutation({
    mutationFn: async () => {
      const content = draftContent.trim();
      if (!content) {
        return {
          ok: false,
          contentHash: null,
          message: t(locale, "Content cannot be empty", "内容不能为空"),
        };
      }
      const parsedTags = Array.from(
        new Set(
          tagsInput
            .split(/[,，\n]+/)
            .map((tag) => tag.trim())
            .filter(Boolean),
        ),
      );
      if (updateHash.trim().length >= 8) {
        const mergedTags = Array.from(
          new Set([
            ...parsedTags,
            ...(slotText.trim() ? [slotText.trim()] : []),
          ]),
        );
        return callUpdate({
          contentHash: updateHash.trim(),
          content,
          store: targetStore,
          memoryType,
          tags: mergedTags,
          sourceCwd: workspace?.directory,
        });
      }
      return callStore({
        content,
        store: writeKind === "preference" ? "global" : targetStore,
        memoryType,
        tags: parsedTags.length > 0 ? parsedTags : [scope.projectTag, scope.projectSlug],
        slot:
          writeKind === "note" || writeKind === "preference"
            ? undefined
            : slotText.trim() || undefined,
        kind: writeKind,
        sourceCwd: workspace?.directory,
      });
    },
    onSuccess: (res) => {
      if (res.ok) {
        toast.show(
          res.contentHash
            ? t(
                locale,
                `Saved memory #${res.contentHash.slice(0, 8)}`,
                `已保存记忆 #${res.contentHash.slice(0, 8)}`,
              )
            : t(locale, "Saved memory", "已保存共享记忆"),
          { variant: "success" },
        );
        setDraftContent("");
        setUpdateHash("");
        setTargetStore(scope.store);
        setSlotText(`${scope.slotPrefix}master`);
        setTagsInput(`${scope.projectTag}, ${scope.projectSlug}`);
        void queryClient.invalidateQueries({ queryKey: ["memory-studio"] });
      } else {
        toast.error(res.message);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t(locale, "Store failed", "写入失败"));
    },
  });

  const sm = theme.fontSize?.sm ?? 12;
  const base = theme.fontSize?.base ?? 14;
  const lg = theme.fontSize?.lg ?? 16;
  const codeSize = theme.fontSize?.code ?? 12;
  const pad = layout.compact ? 12 : 16;

  async function handleOpenWebConsole() {
    const info = await callWebInfo({}).catch(() => null);
    if (!info || !info.running) {
      toast.error(
        info?.lastError ?? t(locale, "Web Studio is currently disabled", "Web 工作台当前未启用"),
      );
      return;
    }
    const isMobile = layout.platform === "android" || layout.platform === "ios";
    const usePrivateUrl = isMobile ? Boolean(info.privateNetUrl) : !info.localUrl && Boolean(info.privateNetUrl);
    let url = usePrivateUrl ? info.privateNetUrl : info.localUrl;
    if (usePrivateUrl && info.privateNetUrl) {
      const tokenInfo = await callWebToken({}).catch(() => null);
      if (tokenInfo?.privateNetUnlockUrl) {
        url = tokenInfo.privateNetUnlockUrl;
      }
    }
    if (!url) {
      toast.error(t(locale, "No Web Studio URL available", "未找到可用的 Web 工作台地址"));
      return;
    }
    await openExternalUrl(url);
  }

  async function handleCopyItem(text: string) {
    try {
      await copyText(text);
      toast.show(t(locale, "Copied to clipboard", "已复制到剪贴板"), { variant: "success" });
    } catch {
      toast.error(t(locale, "Copy failed", "复制失败"));
    }
  }

  async function handleInsertItem(item: MemoryItem) {
    const composer = focusedComposers[0];
    if (!composer) {
      await handleCopyItem(item.content);
      return;
    }
    const header = `[Memory ${item.store ?? "default"} | #${item.contentHash.slice(0, 8)}]`;
    composer.insertText(`${header}\n${item.content}\n`);
    await composer.focus();
    toast.show(t(locale, "Inserted into composer", "已插入当前输入框"), { variant: "success" });
  }

  function submitSearch() {
    setUiState({
      ...uiState,
      mode: "search",
      quickPreset: "semantic",
      query: draftQuery.trim(),
    });
  }

  function selectPreset(preset: "semantic" | "note" | "canonical" | "mistake" | "handoff") {
    setUiState({
      ...uiState,
      mode: "search",
      quickPreset: preset,
    });
  }

  const health = healthQuery.data;
  const items = searchQuery.data?.items ?? [];

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          padding: pad,
          borderBottomWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          gap: 8,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <Icon
              name="Brain"
              size={18}
              color={health?.ok ? theme.colors.statusSuccess : theme.colors.foregroundMuted}
            />
            <Text style={{ color: theme.colors.foreground, fontSize: lg, fontWeight: "600" }}>
              {t(locale, "Memory Studio", "共享记忆快捷栏")}
            </Text>
            <View
              style={{
                paddingHorizontal: 8,
                paddingVertical: 2,
                borderRadius: 6,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text
                style={{
                  color: health?.ok ? theme.colors.statusSuccess : theme.colors.statusDanger,
                  fontSize: sm,
                }}
              >
                {healthQuery.isLoading
                  ? t(locale, "Checking...", "探测中...")
                  : health?.ok
                    ? `${health.storageMode} · ${health.totalMemories ?? 0}`
                    : health?.status ?? t(locale, "Offline", "离线")}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: "row", gap: 6 }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => void handleOpenWebConsole()}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 6,
                backgroundColor: theme.colors.accent,
              }}
            >
              <Text style={{ color: theme.colors.accentForeground, fontSize: sm, fontWeight: "600" }}>
                {t(locale, "Web Studio ↗", "Web 工作台 ↗")}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => void queryClient.invalidateQueries({ queryKey: ["memory-studio"] })}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 6,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Icon name="RefreshCw" size={14} color={theme.colors.foreground} />
            </Pressable>
          </View>
        </View>

        <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
          {scope.sensitiveBlocked
            ? `${t(locale, "Workspace", "工作区")}: ${workspace?.name ?? scope.label} · ${scope.sensitiveReason ?? t(locale, "Protected", "高敏目录保护")}`
            : `${t(locale, "Workspace", "工作区")}: ${workspace?.name ?? scope.label} · ${t(locale, "Store", "映射域")}: ${scope.store} · ${scope.projectTag}`}
        </Text>

        <View style={{ flexDirection: "row", gap: 8, paddingTop: 2 }}>
          <Chip
            label={t(locale, "Search", "快捷检索")}
            active={uiState.mode === "search"}
            onPress={() => setUiState({ ...uiState, mode: "search" })}
            theme={theme}
          />
          <Chip
            label={t(locale, "Quick Capture", "速记写入")}
            active={uiState.mode === "store"}
            onPress={() => setUiState({ ...uiState, mode: "store" })}
            theme={theme}
          />
        </View>
      </View>

      {uiState.mode === "search" ? (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 10 }}>
          {scope.sensitiveBlocked && (
            <View
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.statusWarning,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Text style={{ color: theme.colors.statusWarning, fontSize: sm }}>
                {t(
                  locale,
                  "Sensitive directory protection active: automatic memory reads and writes are disabled here.",
                  "高敏目录熔断生效：当前目录已禁止自动注入与写入。",
                )}
              </Text>
            </View>
          )}

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <View style={{ flexDirection: "row", gap: 6, paddingVertical: 2 }}>
              {queryStoreOptions.map((st) => (
                <Chip
                  key={st}
                  label={st === "all" ? t(locale, "All Stores", "全库 (all)") : st}
                  active={activeStore === st}
                  onPress={() =>
                    setUiState({ ...uiState, selectedStore: st, mode: "search" })
                  }
                  theme={theme}
                />
              ))}
            </View>
          </ScrollView>

          <View style={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
            <TextInput
              value={draftQuery}
              onChangeText={setDraftQuery}
              onSubmitEditing={submitSearch}
              placeholder={t(
                locale,
                "Search memories by keyword, slot, or topic...",
                "输入关键词、slot 或问题进行检索...",
              )}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={{
                flex: 1,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                color: theme.colors.foreground,
                borderRadius: 8,
                paddingHorizontal: 10,
                paddingVertical: 8,
                fontSize: base,
              }}
            />
            <Pressable
              accessibilityRole="button"
              onPress={submitSearch}
              style={{
                paddingHorizontal: 14,
                paddingVertical: 9,
                borderRadius: 8,
                backgroundColor: theme.colors.accent,
              }}
            >
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: base,
                  fontWeight: "600",
                }}
              >
                {t(locale, "Search", "检索")}
              </Text>
            </Pressable>
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }}>
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Chip
                label={t(locale, "Semantic", "语义")}
                active={uiState.quickPreset === "semantic"}
                onPress={() => selectPreset("semantic")}
                theme={theme}
              />
              <Chip
                label={t(locale, "Open Todos", "待办 (Notes)")}
                active={uiState.quickPreset === "note"}
                onPress={() => selectPreset("note")}
                theme={theme}
              />
              <Chip
                label={t(locale, "Canonical", "权威卡")}
                active={uiState.quickPreset === "canonical"}
                onPress={() => selectPreset("canonical")}
                theme={theme}
              />
              <Chip
                label={t(locale, "Mistakes", "避坑")}
                active={uiState.quickPreset === "mistake"}
                onPress={() => selectPreset("mistake")}
                theme={theme}
              />
              <Chip
                label={t(locale, "Handoffs", "交接")}
                active={uiState.quickPreset === "handoff"}
                onPress={() => selectPreset("handoff")}
                theme={theme}
              />
            </View>
          </ScrollView>

          {contextQuery.data && !scope.sensitiveBlocked && (
            <View
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
                gap: 6,
              }}
            >
              <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}>
                <Text style={{ color: theme.colors.foreground, fontSize: sm, fontWeight: "600" }}>
                  {t(
                    locale,
                    `Auto Context (Todos ${contextQuery.data.openNotes.length} · Canonical ${contextQuery.data.canonicalItems.length} · Mistakes ${contextQuery.data.mistakeItems.length})`,
                    `自动上下文（待办 ${contextQuery.data.openNotes.length} · 权威 ${contextQuery.data.canonicalItems.length} · 避坑 ${contextQuery.data.mistakeItems.length}）`,
                  )}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void handleCopyItem(contextQuery.data.summaryMarkdown)}
                >
                  <Text style={{ color: theme.colors.accent, fontSize: sm }}>
                    {t(locale, "Copy Summary", "复制摘要")}
                  </Text>
                </Pressable>
              </View>
            </View>
          )}

          {searchQuery.isFetching ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: base }}>
              {t(locale, "Searching memories...", "正在检索记忆...")}
            </Text>
          ) : searchQuery.data?.error ? (
            <Text style={{ color: theme.colors.statusDanger, fontSize: base }}>
              {searchQuery.data.error}
            </Text>
          ) : items.length === 0 ? (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: base }}>
              {t(
                locale,
                "No matching memories found. Try another store filter or open Web Studio.",
                "当前条件下未命中记忆，可切换上方 store 或点击右上角「Web 工作台」全库整理。",
              )}
            </Text>
          ) : (
            items.map((item) => {
              const isOpenNote =
                item.tags.some((tag) => tag.toLowerCase() === "pending-note") &&
                item.tags.some((tag) => tag.toLowerCase() === "status:open");
              return (
                <View
                  key={`${item.store ?? "s"}:${item.contentHash}`}
                  style={{
                    padding: 12,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    gap: 6,
                  }}
                >
                  <View
                    style={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <Text style={{ color: theme.colors.accent, fontSize: sm, fontWeight: "600" }}>
                      {`[${item.store ?? "default"}] ${item.memoryType ?? "memory"}${
                        item.similarityScore !== null
                          ? ` · ${t(locale, "score", "相似度")} ${item.similarityScore.toFixed(2)}`
                          : ""
                      }${
                        item.qualityScore !== null
                          ? ` · ${t(locale, "quality", "质量")} ${item.qualityScore.toFixed(2)}`
                          : ""
                      }`}
                    </Text>
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: codeSize }}>
                      {`#${item.contentHash.slice(0, 8)}`}
                    </Text>
                  </View>

                  <Text selectable style={{ color: theme.colors.foreground, fontSize: base, lineHeight: 20 }}>
                    {item.content.length > 420
                      ? `${item.content.slice(0, 420)}…`
                      : item.content}
                  </Text>

                  {item.tags.length > 0 && (
                    <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                      {item.tags.slice(0, 8).join(" · ")}
                    </Text>
                  )}

                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
                    {isOpenNote && !scope.sensitiveBlocked && (
                      <Pressable
                        accessibilityRole="button"
                        disabled={completeNoteMutation.isPending}
                        onPress={() => completeNoteMutation.mutate(item)}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 6,
                          backgroundColor: theme.colors.accent,
                        }}
                      >
                        <Text style={{ color: theme.colors.accentForeground, fontSize: sm, fontWeight: "600" }}>
                          {t(locale, "Mark Done", "完成待办")}
                        </Text>
                      </Pressable>
                    )}
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void handleCopyItem(item.content)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
                        {t(locale, "Copy", "复制正文")}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => void handleInsertItem(item)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 4,
                        borderRadius: 6,
                        backgroundColor: theme.colors.surface2,
                      }}
                    >
                      <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
                        {focusedComposers.length > 0
                          ? t(locale, "Insert", "插入输入框")
                          : t(locale, "Copy Quote", "复制引用")}
                      </Text>
                    </Pressable>
                    {!scope.sensitiveBlocked && (
                      <Pressable
                        accessibilityRole="button"
                        onPress={() => {
                          setUpdateHash(item.contentHash);
                          setDraftContent(item.content);
                          setTagsInput(item.tags.join(", "));
                          setSlotText("");
                          if (item.memoryType) {
                            setMemoryType(item.memoryType);
                            setWriteKind(
                              item.memoryType === "mistake"
                                ? "mistake"
                                : item.memoryType === "pending_note"
                                  ? "note"
                                  : item.memoryType === "user_preference"
                                    ? "preference"
                                    : item.memoryType === "handoff"
                                      ? "handoff"
                                      : "memory",
                            );
                          }
                          if (item.store && isValidWritableStore(item.store)) {
                            setTargetStore(item.store);
                          }
                          setUiState({ ...uiState, mode: "store" });
                        }}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: 6,
                          backgroundColor: theme.colors.surface2,
                        }}
                      >
                        <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                          {t(locale, "Edit", "编辑")}
                        </Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              );
            })
          )}
        </ScrollView>
      ) : (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: pad, gap: 10 }}>
          {scope.sensitiveBlocked && (
            <View
              style={{
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.statusDanger,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <Text style={{ color: theme.colors.statusDanger, fontSize: sm }}>
                {t(
                  locale,
                  "Sensitive protected directory: writing to shared memory from this panel is disabled.",
                  "当前处于高敏受保护目录，已锁定禁止从本面板向共享记忆库写入内容。",
                )}
              </Text>
            </View>
          )}

          <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
            {t(
              locale,
              `Target store (auto-mapped to ${scope.store}):`,
              `写入目标域（自动映射到 ${scope.store}）：`,
            )}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {writableStoreOptions.map((st) => (
              <Chip
                key={st}
                label={st}
                active={targetStore === st}
                onPress={() => setTargetStore(st)}
                theme={theme}
              />
            ))}
          </View>

          <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
            {t(locale, "Memory type:", "记忆类型：")}
          </Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {typeOptions.map((opt) => (
              <Chip
                key={opt.value}
                label={opt.label}
                active={memoryType === opt.value}
                onPress={() => {
                  setMemoryType(opt.value);
                  if (opt.value === "user_preference") {
                    setTargetStore("global");
                    setWriteKind("preference");
                  } else if (opt.value === "pending_note") {
                    setWriteKind("note");
                  } else if (opt.value === "mistake") {
                    setWriteKind("mistake");
                  } else if (opt.value === "handoff") {
                    setWriteKind("handoff");
                  } else {
                    setWriteKind("memory");
                  }
                }}
                theme={theme}
              />
            ))}
          </View>

          <TextInput
            value={slotText}
            onChangeText={setSlotText}
            placeholder={t(
              locale,
              "Optional slot tag (e.g. slot:my-app:master; leave blank for todos/preferences)",
              "可选交接槽标签（如 slot:my-app:master，待办/偏好留空）",
            )}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              color: theme.colors.foreground,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
              fontSize: base,
            }}
          />

          <TextInput
            value={tagsInput}
            onChangeText={setTagsInput}
            placeholder={t(
              locale,
              "Comma-separated tags, e.g. project:my-app, canonical",
              "逗号分隔标签，例如 project:my-app, canonical",
            )}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              color: theme.colors.foreground,
              borderRadius: 8,
              paddingHorizontal: 10,
              paddingVertical: 8,
              fontSize: codeSize,
            }}
          />

          {memoryType === "mistake" && (
            <View
              style={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: theme.colors.surface1,
                borderWidth: 1,
                borderColor: theme.colors.border,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm, flex: 1 }}>
                {t(
                  locale,
                  "Suggested format: Pattern / Context / Wrong / Right",
                  "避坑建议格式：Pattern / Context / Wrong / Right",
                )}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  const tpl = "Pattern: \nContext: \nWrong: \nRight: ";
                  setDraftContent((prev) => (prev.trim() ? `${tpl}\n${prev}` : tpl));
                }}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: 6,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text style={{ color: theme.colors.accent, fontSize: sm, fontWeight: "600" }}>
                  {t(locale, "Insert Template", "填充模板")}
                </Text>
              </Pressable>
            </View>
          )}

          <TextInput
            value={draftContent}
            onChangeText={setDraftContent}
            multiline
            numberOfLines={7}
            textAlignVertical="top"
            placeholder={t(
              locale,
              "Write a concise todo, preference, handoff, or mistake note (secrets are automatically blocked)...",
              "写下简洁清晰的待办、偏好、交接或避坑规则（系统会自动拦截密钥和凭据）...",
            )}
            placeholderTextColor={theme.colors.foregroundMuted}
            style={{
              minHeight: 150,
              borderWidth: 1,
              borderColor: theme.colors.border,
              backgroundColor: theme.colors.surface1,
              color: theme.colors.foreground,
              borderRadius: 8,
              padding: 10,
              fontSize: base,
            }}
          />

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10, alignItems: "center" }}>
            <Pressable
              accessibilityRole="button"
              disabled={storeMutation.isPending || scope.sensitiveBlocked}
              onPress={() => storeMutation.mutate()}
              style={{
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderRadius: 8,
                backgroundColor: theme.colors.accent,
                opacity: storeMutation.isPending || scope.sensitiveBlocked ? 0.5 : 1,
              }}
            >
              <Text
                style={{
                  color: theme.colors.accentForeground,
                  fontSize: base,
                  fontWeight: "600",
                }}
              >
                {storeMutation.isPending
                  ? t(locale, "Saving...", "提交中...")
                  : updateHash.trim().length >= 8
                    ? t(locale, "Update Memory", "更新既有记忆")
                    : t(locale, "Save Memory", "写入共享记忆")}
              </Text>
            </Pressable>
            {updateHash.trim().length > 0 && (
              <Pressable
                accessibilityRole="button"
                onPress={() => {
                  setUpdateHash("");
                  setDraftContent("");
                  setTargetStore(scope.store);
                  setSlotText(`${scope.slotPrefix}master`);
                  setTagsInput(`${scope.projectTag}, ${scope.projectSlug}`);
                }}
                style={{
                  paddingHorizontal: 12,
                  paddingVertical: 10,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
                  {t(locale, "Cancel Edit", "退出编辑清空")}
                </Text>
              </Pressable>
            )}
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
              {`${t(locale, "Paseo", "Paseo 状态")}: ${paseo ? t(locale, "Connected", "可用") : t(locale, "Offline", "离线")}`}
            </Text>
          </View>
        </ScrollView>
      )}
    </View>
  );
}
