import {
  openExternalUrl,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  useRpc,
  useWorkspace,
  useWorkspaceLayout,
} from "@getpaseo/plugin/client";
import { ComposerPill, ScrollView, copyText, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  guardActionRpc,
  memoryContextRpc,
  memoryHealthRpc,
  memoryWebInfoRpc,
  memoryWebTokenRpc,
} from "../shared/contracts.js";
import { t } from "../shared/i18n.js";
import { resolveWorkspaceMemoryScope } from "../shared/workspace-map.js";
import { HandoffModal } from "./HandoffModal.js";
import { useAgentGuard } from "./useAgentGuard.js";
import { useStudioLocale } from "./useStudioLocale.js";

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

function formatPillMetricBadge(contextTokens: number, contextPct: number): string {
  if (contextTokens <= 0) return "";
  return `${Math.round(contextPct)}%`;
}

function MemoryPopover({
  theme,
  host,
  layout,
  workspaceId,
  agentId,
  close,
}: PluginComposerPillPopoverProps) {
  const locale = useStudioLocale();
  const workspace = useWorkspace(workspaceId, (w) => ({
    name: w.name,
    directory: w.directory,
  }));
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const fallbackScope = useMemo(
    () => resolveWorkspaceMemoryScope(workspace?.directory),
    [workspace?.directory],
  );
  const toast = useToast();
  const queryClient = useQueryClient();
  const callContext = useRpc(memoryContextRpc);
  const callWebInfo = useRpc(memoryWebInfoRpc);
  const callWebToken = useRpc(memoryWebTokenRpc);
  const callAction = useRpc(guardActionRpc);
  const { status: guardStatus, refresh: refreshGuard } = useAgentGuard(agentId);
  const [handoffModalOpen, setHandoffModalOpen] = useState(false);

  const ctxQuery = useQuery({
    queryKey: ["memory-studio", "popover-context", workspace?.directory ?? ""],
    queryFn: () => callContext({ cwd: workspace?.directory, limit: 3 }),
    enabled: Boolean(workspace?.directory),
    staleTime: 30_000,
  });

  const webInfoQuery = useQuery({
    queryKey: ["memory-studio", "web-info"],
    queryFn: () => callWebInfo({}),
    staleTime: 60_000,
  });

  const actionMutation = useMutation({
    mutationFn: (action: "snooze" | "mute" | "unmute" | "unlock") =>
      callAction({ agentId, action }),
    onSuccess: (res) => {
      queryClient.setQueryData(["memory-studio", "guard-status", agentId], res);
      toast.show(t(locale, "Context guard updated", "已更新护栏状态"), { variant: "info" });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t(locale, "Action failed", "操作失败"));
    },
  });

  const refreshMutation = useMutation({
    mutationFn: () => refreshGuard(),
    onError: (err) => {
      toast.error(
        err instanceof Error ? err.message : t(locale, "Failed to refresh usage", "刷新用量失败"),
      );
    },
  });

  const sm = theme.fontSize?.sm ?? 12;
  const base = theme.fontSize?.base ?? 14;
  const data = ctxQuery.data;
  const scope = data?.scope ?? fallbackScope;
  const openNotes = data?.openNotes ?? [];
  const previewItems = [
    ...openNotes.slice(0, 1).map((item) => ({ tag: t(locale, "Todo", "待办"), item })),
    ...(data?.canonicalItems ?? []).slice(0, 1).map((item) => ({ tag: t(locale, "Canonical", "权威"), item })),
    ...(data?.mistakeItems ?? []).slice(0, 1).map((item) => ({ tag: t(locale, "Mistake", "避坑"), item })),
  ].slice(0, 2);

  async function copySummary() {
    if (!data?.summaryMarkdown) return;
    try {
      await copyText(data.summaryMarkdown);
      toast.show(t(locale, "Copied summary", "已复制上下文摘要"), { variant: "success" });
    } catch {
      toast.error(t(locale, "Copy failed", "复制失败"));
    }
  }

  async function openWebConsole() {
    const info = webInfoQuery.data ?? (await callWebInfo({}).catch(() => null));
    if (!info || !info.running) {
      toast.error(
        info?.lastError ??
          t(locale, "Web Studio is disabled in plugin settings", "Web 工作台当前未启用，可在插件设置中开启"),
      );
      return;
    }
    const isMobile = layout.platform === "android" || layout.platform === "ios";
    const usePrivateUrl = isMobile ? Boolean(info.privateNetUrl) : !info.localUrl && Boolean(info.privateNetUrl);
    let targetUrl = usePrivateUrl ? info.privateNetUrl : info.localUrl;
    if (usePrivateUrl && info.privateNetUrl) {
      const tokenInfo = await callWebToken({}).catch(() => null);
      if (tokenInfo?.privateNetUnlockUrl) {
        targetUrl = tokenInfo.privateNetUnlockUrl;
      }
    }
    if (!targetUrl) {
      toast.error(t(locale, "No reachable Web Studio URL found", "未找到可用的 Web 工作台地址"));
      return;
    }
    close();
    await openExternalUrl(targetUrl);
  }

  const m = guardStatus?.metrics;
  const isLocked = guardStatus?.level === "locked";
  const levelColor =
    guardStatus?.level === "critical"
      ? theme.colors.statusDanger
      : guardStatus?.level === "warning"
        ? theme.colors.statusWarning
        : theme.colors.accent;

  return (
    <>
      <View style={{ flex: 1, minHeight: 0, padding: 12, gap: 10 }}>
        <View style={{ gap: 2 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600" }}>
            {scope.sensitiveBlocked
              ? t(locale, "Memory · Protected Path", "共享记忆 · 高敏目录已保护")
              : `${t(locale, "Memory", "共享记忆")} · ${scope.store}`}
          </Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
            {scope.sensitiveBlocked
              ? scope.sensitiveReason ?? t(locale, "Auto read/write paused", "已暂停自动读取、注入与写入")
              : `${scope.projectTag} · ${t(locale, "Todos", "待办")} ${openNotes.length} · ${scope.slotPrefix}`}
          </Text>
        </View>

        <View
          style={{
            padding: 8,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: guardStatus?.shouldPrompt ? levelColor : theme.colors.border,
            backgroundColor: theme.colors.surface1,
            gap: 6,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <Text style={{ color: levelColor, fontSize: sm, fontWeight: "600", flex: 1 }}>
              {isLocked
                ? t(
                    locale,
                    `Handed off & locked -> ${guardStatus?.handedOff?.toTitle ?? "New session"}`,
                    `已交接锁定 → ${guardStatus?.handedOff?.toTitle ?? "新对话"}`,
                  )
                : m
                  ? `${t(locale, "Context", "上下文")} ${formatCompactTokens(m.contextTokens)}/${formatCompactTokens(m.contextWindowMaxTokens)} (${m.contextPct.toFixed(1)}%)`
                  : t(locale, "Context Guard (awaiting turn)", "上下文护栏（待采样）")}
            </Text>
            <Pressable
              accessibilityRole="button"
              disabled={refreshMutation.isPending}
              onPress={() => refreshMutation.mutate()}
              style={{
                paddingHorizontal: 8,
                paddingVertical: 3,
                borderRadius: 5,
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                {refreshMutation.isPending ? "..." : t(locale, "Refresh", "校准")}
              </Text>
            </Pressable>
          </View>

          {m && !isLocked && (
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
              {t(
                locale,
                `Cumulative ${formatCompactTokens(m.cumulativeTokens)} · ${m.compactionCount} compactions · ${m.turnCount} turns${guardStatus?.muted ? " · Muted" : ""}`,
                `累计 ${formatCompactTokens(m.cumulativeTokens)} · 压缩 ${m.compactionCount} 次 · ${m.turnCount} 轮${guardStatus?.muted ? " · 已免打扰" : ""}`,
              )}
            </Text>
          )}

          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {isLocked && guardStatus?.handedOff ? (
              <>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => {
                    const targetId = guardStatus.handedOff?.toAgentId;
                    close();
                    if (targetId) {
                      void openExternalUrl(
                        `paseo://h/${encodeURIComponent(host.id)}/agent/${encodeURIComponent(targetId)}`,
                      );
                    }
                  }}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 5,
                    backgroundColor: theme.colors.accent,
                  }}
                >
                  <Text style={{ color: theme.colors.accentForeground, fontSize: sm, fontWeight: "600" }}>
                    {t(locale, "Open New Session", "打开新对话")}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  disabled={actionMutation.isPending}
                  onPress={() => actionMutation.mutate("unlock")}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 5,
                    backgroundColor: theme.colors.surface2,
                  }}
                >
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                    {t(locale, "Unlock", "解除锁定")}
                  </Text>
                </Pressable>
              </>
            ) : (
              <>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setHandoffModalOpen(true)}
                  style={{
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: 5,
                    backgroundColor: theme.colors.accent,
                  }}
                >
                  <Text style={{ color: theme.colors.accentForeground, fontSize: sm, fontWeight: "600" }}>
                    {t(locale, "Hand Off", "交接开新窗")}
                  </Text>
                </Pressable>
                {guardStatus?.shouldPrompt && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={actionMutation.isPending}
                    onPress={() => actionMutation.mutate("snooze")}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                      borderRadius: 5,
                      backgroundColor: theme.colors.surface2,
                    }}
                  >
                    <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
                      {t(locale, "Snooze", "暂缓")}
                    </Text>
                  </Pressable>
                )}
                {guardStatus?.muted && (
                  <Pressable
                    accessibilityRole="button"
                    disabled={actionMutation.isPending}
                    onPress={() => actionMutation.mutate("unmute")}
                    style={{
                      paddingHorizontal: 9,
                      paddingVertical: 4,
                      borderRadius: 5,
                      backgroundColor: theme.colors.surface2,
                    }}
                  >
                    <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
                      {t(locale, "Unmute", "恢复提醒")}
                    </Text>
                  </Pressable>
                )}
              </>
            )}
          </View>
        </View>

        <ScrollView style={{ flex: 1 }}>
          <View style={{ gap: 8 }}>
            {scope.sensitiveBlocked ? (
              <View
                style={{
                  padding: 8,
                  borderRadius: 6,
                  borderWidth: 1,
                  borderColor: theme.colors.statusWarning,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <Text style={{ color: theme.colors.statusWarning, fontSize: sm }}>
                  {t(
                    locale,
                    "Sensitive directory protection is active: automatic memory reads and writes are disabled for this session.",
                    "当前处于高敏受保护目录，Fail-Closed 熔断已生效：本会话不自动注入、也不采集任何片段。",
                  )}
                </Text>
              </View>
            ) : ctxQuery.isLoading ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                {t(locale, "Loading workspace memories...", "正在拉取当前工作区记忆...")}
              </Text>
            ) : ctxQuery.data?.error ? (
              <Text style={{ color: theme.colors.statusDanger, fontSize: sm }}>
                {ctxQuery.data.error}
              </Text>
            ) : previewItems.length === 0 ? (
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                {t(
                  locale,
                  "No open todos or canonical cards yet. Open Memory Studio to organize notes.",
                  "暂无未完待办或匹配权威卡，可打开 Web 工作台整理或新建。",
                )}
              </Text>
            ) : (
              previewItems.map(({ tag, item }) => (
                <View
                  key={item.contentHash}
                  style={{
                    padding: 8,
                    borderRadius: 6,
                    borderWidth: 1,
                    borderColor: theme.colors.border,
                    backgroundColor: theme.colors.surface1,
                    gap: 4,
                  }}
                >
                  <Text style={{ color: theme.colors.accent, fontSize: sm, fontWeight: "600" }}>
                    {`[${tag} · ${item.store ?? "default"}] #${item.contentHash.slice(0, 8)}`}
                  </Text>
                  <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
                    {item.content.replace(/\s+/g, " ").slice(0, 120)}
                  </Text>
                </View>
              ))
            )}
          </View>
        </ScrollView>

        <View style={{ gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => void openWebConsole()}
            style={{
              paddingVertical: 9,
              borderRadius: 6,
              alignItems: "center",
              backgroundColor: theme.colors.accent,
            }}
          >
            <Text style={{ color: theme.colors.accentForeground, fontSize: sm, fontWeight: "600" }}>
              {t(locale, "Open Memory Studio (Web)", "打开记忆工作台 (Web)")}
            </Text>
          </Pressable>
          <View style={{ flexDirection: "row", gap: 8 }}>
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                close();
                workspaceLayout.open({ panelId: "memory-studio", params: { tab: "search" } });
              }}
              style={{
                flex: 1,
                paddingVertical: 7,
                borderRadius: 6,
                alignItems: "center",
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
                {t(locale, "Memory Panel", "快捷侧栏")}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              onPress={() => void copySummary()}
              style={{
                flex: 1,
                paddingVertical: 7,
                borderRadius: 6,
                alignItems: "center",
                backgroundColor: theme.colors.surface2,
              }}
            >
              <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
                {t(locale, "Copy Summary", "复制摘要")}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>

      <HandoffModal
        open={handoffModalOpen}
        onOpenChange={setHandoffModalOpen}
        agentId={agentId}
        hostId={host.id}
        theme={theme}
        onCompleted={close}
      />
    </>
  );
}

function MemoryPillBody({
  workspaceId,
  agentId,
  openPopover,
}: {
  workspaceId: string;
  agentId: string;
  openPopover: PluginComposerPillItemProps["openPopover"];
}) {
  const locale = useStudioLocale();
  const workspaceDir = useWorkspace(workspaceId, (w) => w.directory);
  const fallbackScope = useMemo(
    () => resolveWorkspaceMemoryScope(workspaceDir),
    [workspaceDir],
  );
  const callHealth = useRpc(memoryHealthRpc);
  const callContext = useRpc(memoryContextRpc);
  const { status: guardStatus } = useAgentGuard(agentId);

  const healthQuery = useQuery({
    queryKey: ["memory-studio", "health-pill"],
    queryFn: () => callHealth({}),
    staleTime: 60_000,
  });

  const ctxQuery = useQuery({
    queryKey: ["memory-studio", "pill-context", workspaceDir ?? ""],
    queryFn: () => callContext({ cwd: workspaceDir ?? undefined, limit: 2 }),
    enabled: Boolean(workspaceDir),
    staleTime: 45_000,
  });

  const scope = ctxQuery.data?.scope ?? fallbackScope;
  const openCount = ctxQuery.data?.openNotes?.length ?? 0;
  const online = healthQuery.data?.ok ?? true;
  const m = guardStatus?.metrics;
  const metricBadge = m ? formatPillMetricBadge(m.contextTokens, m.contextPct) : "";

  const metricSuffix = metricBadge ? ` · ${metricBadge}` : "";
  const noteSuffix =
    openCount > 0 ? ` · ${openCount}${t(locale, " todo", "待办")}` : "";

  const memWord = t(locale, "Memory", "记忆");
  let icon = "Brain";
  let label =
    healthQuery.isFetched && !online
      ? `${memWord} · ${t(locale, "Offline", "离线")}`
      : `${memWord} · ${scope.store}${metricSuffix}${noteSuffix}`;

  if (guardStatus?.level === "locked" && guardStatus.handedOff) {
    icon = "Lock";
    label = t(
      locale,
      `Relayed #${guardStatus.handedOff.relayRound}`,
      `已交接 #${guardStatus.handedOff.relayRound}`,
    );
  } else if (scope.sensitiveBlocked) {
    icon = "Lock";
    label = `${memWord} · ${t(locale, "Protected", "已保护")}`;
  } else if (guardStatus?.level === "critical") {
    icon = "AlertTriangle";
    label = metricBadge ? `${memWord} · ${metricBadge} !` : `${memWord} · ${scope.store} !`;
  } else if (guardStatus?.level === "warning") {
    icon = "AlertTriangle";
    label = `${memWord} · ${scope.store}${metricSuffix}${noteSuffix}`;
  }

  return (
    <ComposerPill
      icon={icon}
      label={label}
      title={
        scope.sensitiveBlocked
          ? scope.sensitiveReason ?? t(locale, "Sensitive path protection", "高敏目录保护")
          : `${t(locale, "Memory store", "共享记忆域")} ${scope.store} (${scope.projectTag})`
      }
      onPress={() => openPopover(MemoryPopover)}
    />
  );
}

export function MemoryPill({ workspaceId, agentId, openPopover }: PluginComposerPillItemProps) {
  if (!workspaceId || !agentId) return null;
  return <MemoryPillBody workspaceId={workspaceId} agentId={agentId} openPopover={openPopover} />;
}
