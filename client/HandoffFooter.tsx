import {
  openExternalUrl,
  type PluginChatFooterItemProps,
  useRpc,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { guardActionRpc, handoffExecuteRpc } from "../shared/contracts.js";
import { t } from "../shared/i18n.js";
import { HandoffModal } from "./HandoffModal.js";
import { useAgentGuard } from "./useAgentGuard.js";
import { useStudioLocale } from "./useStudioLocale.js";

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

function HandoffFooterBody({ agentId, host, theme }: PluginChatFooterItemProps) {
  const locale = useStudioLocale();
  const { status } = useAgentGuard(agentId);
  const callAction = useRpc(guardActionRpc);
  const callExecute = useRpc(handoffExecuteRpc);
  const toast = useToast();
  const queryClient = useQueryClient();
  const [modalOpen, setModalOpen] = useState(false);

  const actionMutation = useMutation({
    mutationFn: (action: "snooze" | "mute" | "unlock" | "cancel_pending") =>
      callAction({ agentId, action }),
    onSuccess: (res, action) => {
      queryClient.setQueryData(["memory-studio", "guard-status", agentId], res);
      if (action === "snooze") {
        toast.show(
          t(
            locale,
            "Snoozed alerts (will wake early if context rises sharply)",
            "已暂缓交接提醒（上下文显著跃升时仍会提前唤醒）",
          ),
          { variant: "info" },
        );
      } else if (action === "mute") {
        toast.show(
          t(
            locale,
            "Muted alerts for this session; use /handoff anytime",
            "已静默本会话自动提醒，可随时通过 /handoff 手动交接",
          ),
          { variant: "info" },
        );
      } else if (action === "unlock") {
        toast.show(t(locale, "Unlocked source session", "已解除原对话锁定"), {
          variant: "success",
        });
      } else if (action === "cancel_pending") {
        toast.show(t(locale, "Cancelled pending handoff", "已取消自动总结建窗"), {
          variant: "info",
        });
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : t(locale, "Action failed", "操作失败"));
    },
  });

  const quickFastMutation = useMutation({
    mutationFn: () => callExecute({ sourceAgentId: agentId, mode: "fast" }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["memory-studio"] });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
      if (res.newAgentId) {
        void openExternalUrl(
          `paseo://h/${encodeURIComponent(host.id)}/agent/${encodeURIComponent(res.newAgentId)}`,
        );
      }
    },
    onError: (err) => {
      toast.error(
        err instanceof Error ? err.message : t(locale, "Fast extract failed", "快切失败"),
      );
    },
  });

  if (!status) return null;

  const sm = theme.fontSize?.sm ?? 12;
  const base = theme.fontSize?.base ?? 14;

  const showErrorOnly = Boolean(
    status.lastError && !status.pendingHandoff && !status.shouldPrompt && status.level !== "locked",
  );
  if (!status.pendingHandoff && !status.shouldPrompt && status.level !== "locked" && !showErrorOnly) {
    return null;
  }

  const openTargetAgent = (targetId: string) => {
    void openExternalUrl(
      `paseo://h/${encodeURIComponent(host.id)}/agent/${encodeURIComponent(targetId)}`,
    );
  };

  if (status.level === "locked" && status.handedOff) {
    const info = status.handedOff;
    const targetId = status.latestTarget?.agentId ?? info.toAgentId;
    const targetTitle = status.latestTarget?.title ?? info.toTitle;
    const targetRound = status.latestTarget?.relayRound ?? info.relayRound;
    const hasNewerTip = targetId !== info.toAgentId;
    return (
      <View
        style={{
          marginTop: 8,
          padding: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="Lock" size={15} color={theme.colors.accent} />
          <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600", flex: 1 }}>
            {t(
              locale,
              `Session handed off & locked -> ${targetTitle}`,
              `原对话已交接并锁定 → ${targetTitle}`,
            )}
          </Text>
        </View>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
          {t(
            locale,
            `${hasNewerTip ? `Latest tip: Round ${targetRound}` : `Round ${targetRound}`} · Continue work in the new session to prevent state drift.${
              status.pendingArchive ? " Source archive deferred until this turn finishes (click Unlock to cancel)." : ""
            }`,
            `${hasNewerTip ? `最新终点：第 ${targetRound} 轮` : `第 ${targetRound} 轮接力`} · 请前往新窗口继续推进，避免旧窗口改动造成分叉。${
              status.pendingArchive ? " 原窗运行中，待本轮结束后自动归档（点击解除锁定可取消）。" : ""
            }`,
          )}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => openTargetAgent(targetId)}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.accent,
            }}
          >
            <Text style={{ color: theme.colors.accentForeground, fontSize: sm, fontWeight: "600" }}>
              {hasNewerTip
                ? t(locale, "Open Latest Session", "打开最新对话")
                : t(locale, "Open New Session", "打开新对话")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={actionMutation.isPending}
            onPress={() => actionMutation.mutate("unlock")}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
              {t(locale, "Unlock", "解除锁定")}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (status.pendingHandoff) {
    return (
      <View
        style={{
          marginTop: 8,
          padding: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.accent,
          backgroundColor: theme.colors.surface1,
          gap: 8,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="Sparkles" size={15} color={theme.colors.accent} />
          <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600", flex: 1 }}>
            {t(
              locale,
              `Preparing refined handoff summary (${status.pendingHandoff.title})`,
              `正在整理精炼交接摘要（${status.pendingHandoff.title}）`,
            )}
          </Text>
        </View>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
          {t(
            locale,
            "Once this turn finishes, the summary will be saved to memory and a new session will open.",
            "本轮总结结束后将自动写入共享记忆并创建同工作区新窗口。",
          )}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            disabled={actionMutation.isPending}
            onPress={() => actionMutation.mutate("cancel_pending")}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 5,
              borderRadius: 6,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
              {t(locale, "Cancel", "取消等待")}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (showErrorOnly && status.lastError) {
    return (
      <View
        style={{
          marginTop: 8,
          padding: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.statusWarning,
          backgroundColor: theme.colors.surface1,
          gap: 8,
        }}
      >
        <Text style={{ color: theme.colors.statusWarning, fontSize: sm }}>
          {status.lastError}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            disabled={quickFastMutation.isPending}
            onPress={() => quickFastMutation.mutate()}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.accent,
            }}
          >
            <Text style={{ color: theme.colors.accentForeground, fontSize: sm, fontWeight: "600" }}>
              {quickFastMutation.isPending
                ? t(locale, "Extracting...", "提取中...")
                : t(locale, "Fast Extract (0 Tokens)", "零额度快切")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={() => actionMutation.mutate("cancel_pending")}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
              {t(locale, "Dismiss", "忽略")}
            </Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const isCritical = status.level === "critical";
  const accentColor = isCritical ? theme.colors.statusDanger : theme.colors.statusWarning;
  const m = status.metrics;
  const summaryMetric = m
    ? t(
        locale,
        `${formatCompactTokens(m.contextTokens)}/${formatCompactTokens(m.contextWindowMaxTokens)} (${m.contextPct.toFixed(1)}%) · Cumulative ${formatCompactTokens(m.cumulativeTokens)} · ${m.compactionCount} compaction(s) · ${m.turnCount} turns`,
        `当前 ${formatCompactTokens(m.contextTokens)}/${formatCompactTokens(m.contextWindowMaxTokens)} (${m.contextPct.toFixed(1)}%) · 累计 ${formatCompactTokens(m.cumulativeTokens)} · 压缩 ${m.compactionCount} 次 · ${m.turnCount} 轮`,
      )
    : "";

  return (
    <>
      <View
        style={{
          marginTop: 8,
          padding: 10,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: accentColor,
          backgroundColor: theme.colors.surface1,
          gap: 6,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="AlertTriangle" size={15} color={accentColor} />
          <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "600", flex: 1 }}>
            {isCritical
              ? t(
                  locale,
                  "Context level is critical — relay handoff recommended",
                  "上下文已达危险水位，建议立即阶段交接",
                )
              : t(
                  locale,
                  "Context Guard: consider handing off to a fresh session",
                  "上下文护栏提醒：建议适时交接开新窗",
                )}
          </Text>
        </View>
        {summaryMetric.length > 0 && (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>{summaryMetric}</Text>
        )}
        {status.reasons.length > 0 && (
          <Text style={{ color: accentColor, fontSize: sm }}>
            {`${t(locale, "Triggers", "触发依据")}: ${status.reasons.join("; ")}`}
          </Text>
        )}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 2 }}>
          <Pressable
            accessibilityRole="button"
            onPress={() => setModalOpen(true)}
            style={{
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.accent,
            }}
          >
            <Text style={{ color: theme.colors.accentForeground, fontSize: sm, fontWeight: "600" }}>
              {t(locale, "Hand Off & Open New", "整理交接并开新窗")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={actionMutation.isPending}
            onPress={() => actionMutation.mutate("snooze")}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <Text style={{ color: theme.colors.foreground, fontSize: sm }}>
              {t(locale, "Snooze", "暂缓")}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={actionMutation.isPending}
            onPress={() => actionMutation.mutate("mute")}
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.surface2,
            }}
          >
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
              {t(locale, "Mute Session", "本会话免打扰")}
            </Text>
          </Pressable>
        </View>
      </View>

      <HandoffModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        agentId={agentId}
        hostId={host.id}
        theme={theme}
      />
    </>
  );
}

export function HandoffFooter(props: PluginChatFooterItemProps) {
  if (!props.agentId) return null;
  return <HandoffFooterBody {...props} />;
}
