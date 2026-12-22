import { openExternalUrl, type PluginHostProps, useRpc } from "@getpaseo/plugin/client";
import { Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  type HandoffMode,
  type HandoffStartMode,
  handoffExecuteRpc,
  handoffOptionsRpc,
} from "../shared/contracts.js";
import { t } from "../shared/i18n.js";
import { useStudioLocale } from "./useStudioLocale.js";

export interface HandoffModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agentId: string;
  hostId: string;
  theme: PluginHostProps["theme"];
  force?: boolean;
  onCompleted?: () => void;
}

export function HandoffModal({
  open,
  onOpenChange,
  agentId,
  hostId,
  theme,
  force = false,
  onCompleted,
}: HandoffModalProps) {
  const locale = useStudioLocale();
  const callOptions = useRpc(handoffOptionsRpc);
  const callExecute = useRpc(handoffExecuteRpc);
  const toast = useToast();
  const queryClient = useQueryClient();

  const optionsQuery = useQuery({
    queryKey: ["memory-studio", "handoff-options", agentId],
    queryFn: () => callOptions({ agentId }),
    enabled: open && Boolean(agentId),
    staleTime: 10_000,
  });

  const [mode, setMode] = useState<HandoffMode>("refine");
  const [startMode, setStartMode] = useState<HandoffStartMode>("auto");
  const [resetChain, setResetChain] = useState(false);
  const [title, setTitle] = useState("");
  const [targetProvider, setTargetProvider] = useState("");
  const [slot, setSlot] = useState("");
  const [archiveSource, setArchiveSource] = useState(true);

  useEffect(() => {
    const data = optionsQuery.data;
    if (!data) return;
    setTitle(data.suggestedTitle);
    setTargetProvider(data.currentProvider);
    setSlot(data.suggestedSlot);
    setArchiveSource(data.archiveSourceDefault);
    setStartMode("auto");
    setResetChain(false);
  }, [optionsQuery.data]);

  const executeMutation = useMutation({
    mutationFn: () =>
      callExecute({
        sourceAgentId: agentId,
        mode,
        title: title.trim() || undefined,
        targetProvider: targetProvider || undefined,
        slot: slot.trim() || undefined,
        store: optionsQuery.data?.scope.store,
        archiveSource,
        force,
        startMode,
        resetChain: resetChain || undefined,
      }),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ["memory-studio"] });
      if (!res.ok) {
        toast.error(res.message);
        return;
      }
      toast.show(res.message, { variant: "success" });
      onOpenChange(false);
      onCompleted?.();
      if (
        (res.stage === "completed" || res.stage === "already_handed_off") &&
        res.newAgentId
      ) {
        const url = `paseo://h/${encodeURIComponent(hostId)}/agent/${encodeURIComponent(res.newAgentId)}`;
        void openExternalUrl(url);
      }
    },
    onError: (err) => {
      toast.error(
        err instanceof Error ? err.message : t(locale, "Handoff failed", "交接执行失败"),
      );
    },
  });

  const sm = theme.fontSize?.sm ?? 12;
  const base = theme.fontSize?.base ?? 14;
  const opts = optionsQuery.data;

  return (
    <Modal
      title={t(locale, "Relay Handoff to New Session", "阶段交接并开启新窗口")}
      open={open}
      onOpenChange={onOpenChange}
    >
      <Modal.Content>
        {optionsQuery.isLoading ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: base }}>
            {t(locale, "Loading session metadata and providers...", "正在读取会话信息与可用模型...")}
          </Text>
        ) : optionsQuery.error || !opts ? (
          <Text style={{ color: theme.colors.statusDanger, fontSize: base }}>
            {optionsQuery.error instanceof Error
              ? optionsQuery.error.message
              : t(locale, "Failed to load handoff options", "无法获取交接选项")}
          </Text>
        ) : (
          <View style={{ gap: 14 }}>
            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: sm, fontWeight: "600" }}>
                {t(locale, "Handoff Mode", "交接模式")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                {(
                  [
                    {
                      value: "refine" as const,
                      label: t(locale, "Refined Summary (Recommended)", "精炼接力（推荐）"),
                      hint: t(
                        locale,
                        "Asks the current session for a read-only summary first, then opens a fresh session",
                        "先让当前会话只总结不改代码，再入库开新窗",
                      ),
                    },
                    {
                      value: "fast" as const,
                      label: t(locale, "Fast Extract (0 LLM Tokens)", "零额度快切（0 LLM）"),
                      hint: t(
                        locale,
                        "Extracts timeline facts locally, redacts secrets, and opens a fresh session",
                        "直接从时间线高信号提取并脱敏入库开新窗",
                      ),
                    },
                  ] as const
                ).map((item) => {
                  const active = mode === item.value;
                  return (
                    <Pressable
                      key={item.value}
                      accessibilityRole="button"
                      onPress={() => setMode(item.value)}
                      style={{
                        flex: 1,
                        minWidth: 180,
                        padding: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: active ? theme.colors.accent : theme.colors.border,
                        backgroundColor: active ? theme.colors.surface2 : theme.colors.surface1,
                        gap: 4,
                      }}
                    >
                      <Text
                        style={{
                          color: active ? theme.colors.accent : theme.colors.foreground,
                          fontSize: base,
                          fontWeight: "600",
                        }}
                      >
                        {item.label}
                      </Text>
                      <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                        {item.hint}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: sm, fontWeight: "600" }}>
                {t(
                  locale,
                  `New Session Title (Round ${opts.nextRelayRound})`,
                  `新窗口标题（第 ${opts.nextRelayRound} 轮接力）`,
                )}
              </Text>
              <TextInput
                value={title}
                onChangeText={setTitle}
                placeholder={opts.suggestedTitle}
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
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: sm, fontWeight: "600" }}>
                {t(
                  locale,
                  "Target Provider / Model (Cross-provider supported)",
                  "目标 Provider / 模型（支持跨厂商接力）",
                )}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {opts.providers.slice(0, 12).map((p) => {
                  const active = targetProvider === p.value;
                  return (
                    <Pressable
                      key={p.value}
                      accessibilityRole="button"
                      onPress={() => setTargetProvider(p.value)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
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
                        {p.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: sm, fontWeight: "600" }}>
                {t(
                  locale,
                  `Memory Store & Slot (store: ${opts.scope.store})`,
                  `共享记忆域与槽位（store: ${opts.scope.store}）`,
                )}
              </Text>
              <TextInput
                value={slot}
                onChangeText={setSlot}
                placeholder={opts.suggestedSlot}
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
            </View>

            <View style={{ gap: 6 }}>
              <Text style={{ color: theme.colors.foreground, fontSize: sm, fontWeight: "600" }}>
                {t(locale, "New Session Start Mode", "新窗口启动模式")}
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {(
                  [
                    {
                      value: "auto" as const,
                      label: t(
                        locale,
                        `Auto (${opts.suggestedStartMode === "standby" ? "Standby" : "Continue"})`,
                        `自动识别（推荐：${opts.suggestedStartMode === "standby" ? "待命卡片" : "立即接续"}）`,
                      ),
                    },
                    {
                      value: "standby" as const,
                      label: t(locale, "Standby Card", "待命卡片"),
                    },
                    {
                      value: "continue" as const,
                      label: t(locale, "Continue Work", "立即接续"),
                    },
                  ] as const
                ).map((item) => {
                  const active = startMode === item.value;
                  return (
                    <Pressable
                      key={item.value}
                      accessibilityRole="button"
                      onPress={() => setStartMode(item.value)}
                      style={{
                        paddingHorizontal: 10,
                        paddingVertical: 6,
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
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {opts.pendingDecisionReason ? (
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                  {t(
                    locale,
                    `Detected pending decision (${opts.pendingDecisionReason}) — Standby keeps options verbatim without editing files.`,
                    `检测到待拍板选项（${opts.pendingDecisionReason}），待命模式会无损保留选项并禁改文件。`,
                  )}
                </Text>
              ) : null}
            </View>

            {opts.chainAnchor ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => setResetChain((v) => !v)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.border,
                  backgroundColor: theme.colors.surface1,
                }}
              >
                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "500" }}>
                    {t(locale, "Reset relay chain anchor (new task)", "重置链锚点（开启新任务）")}
                  </Text>
                  <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                    {t(
                      locale,
                      `Pinned ${opts.chainAnchor.pinnedConstraints.length} constraint(s) · Auto rounds: ${opts.chainAnchor.consecutiveAutoRounds}`,
                      `已继承 ${opts.chainAnchor.pinnedConstraints.length} 条红线 · 连续自动轮数：${opts.chainAnchor.consecutiveAutoRounds}`,
                    )}
                  </Text>
                </View>
                <View
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 4,
                    borderRadius: 999,
                    backgroundColor: resetChain ? theme.colors.accent : theme.colors.surface2,
                  }}
                >
                  <Text
                    style={{
                      color: resetChain ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                      fontSize: sm,
                      fontWeight: "600",
                    }}
                  >
                    {resetChain
                      ? t(locale, "Reset", "将重置")
                      : t(locale, "Keep", "继续继承")}
                  </Text>
                </View>
              </Pressable>
            ) : null}

            <Pressable
              accessibilityRole="button"
              onPress={() => setArchiveSource((v) => !v)}
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                padding: 10,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: theme.colors.border,
                backgroundColor: theme.colors.surface1,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ color: theme.colors.foreground, fontSize: base, fontWeight: "500" }}>
                  {t(locale, "Auto-archive source session", "交接后自动归档旧窗口")}
                </Text>
                <Text style={{ color: theme.colors.foregroundMuted, fontSize: sm }}>
                  {t(
                    locale,
                    "Keeps the workspace clean while leaving the old session locked in archive",
                    "旧窗口保留在归档记录中且已锁定防误写，保持工作区整洁",
                  )}
                </Text>
              </View>
              <View
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: 999,
                  backgroundColor: archiveSource ? theme.colors.accent : theme.colors.surface2,
                }}
              >
                <Text
                  style={{
                    color: archiveSource ? theme.colors.accentForeground : theme.colors.foregroundMuted,
                    fontSize: sm,
                    fontWeight: "600",
                  }}
                >
                  {archiveSource
                    ? t(locale, "Enabled", "已开启")
                    : t(locale, "Keep Open", "保持打开")}
                </Text>
              </View>
            </Pressable>

            <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 10, paddingTop: 4 }}>
              <Pressable
                accessibilityRole="button"
                onPress={() => onOpenChange(false)}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 9,
                  borderRadius: 8,
                  backgroundColor: theme.colors.surface2,
                }}
              >
                <Text style={{ color: theme.colors.foreground, fontSize: base }}>
                  {t(locale, "Cancel", "取消")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={executeMutation.isPending}
                onPress={() => executeMutation.mutate()}
                style={{
                  paddingHorizontal: 16,
                  paddingVertical: 9,
                  borderRadius: 8,
                  backgroundColor: theme.colors.accent,
                  opacity: executeMutation.isPending ? 0.6 : 1,
                }}
              >
                <Text
                  style={{
                    color: theme.colors.accentForeground,
                    fontSize: base,
                    fontWeight: "600",
                  }}
                >
                  {executeMutation.isPending
                    ? t(locale, "Running...", "处理中...")
                    : mode === "refine"
                      ? t(locale, "Summarize & Hand Off", "发送总结并建新窗")
                      : t(locale, "Fast Extract & Hand Off", "立即快切建新窗")}
                </Text>
              </Pressable>
            </View>
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}
