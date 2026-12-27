import { openExternalUrl, type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  copyText,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  type SettingsInputHandle,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  memoryHealthRpc,
  memoryStudioSettings,
  memoryWebInfoRpc,
  memoryWebTokenRotateRpc,
  memoryWebTokenRpc,
} from "../shared/contracts.js";
import { t } from "../shared/i18n.js";
import { BUILTIN_QUERY_STORES } from "../shared/workspace-map.js";

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(memoryStudioSettings);
  const toast = useToast();
  const queryClient = useQueryClient();
  const callHealth = useRpc(memoryHealthRpc);
  const callWebInfo = useRpc(memoryWebInfoRpc);
  const callWebToken = useRpc(memoryWebTokenRpc);
  const callWebTokenRotate = useRpc(memoryWebTokenRotateRpc);
  const [tokenRevealed, setTokenRevealed] = useState(false);
  const endpointRef = useRef<SettingsInputHandle>(null);
  const registryPathRef = useRef<SettingsInputHandle>(null);

  const webInfoQuery = useQuery({
    queryKey: ["memory-studio", "web-info"],
    queryFn: () => callWebInfo({}),
    staleTime: 15_000,
  });

  const webTokenQuery = useQuery({
    queryKey: ["memory-studio", "web-token"],
    queryFn: () => callWebToken({}),
    staleTime: 30_000,
  });

  const rotateTokenMutation = useMutation({
    mutationFn: () => callWebTokenRotate({}),
    onSuccess: (res) => {
      const loc = settings.status === "ready" ? settings.values.locale : "en";
      queryClient.setQueryData(["memory-studio", "web-token"], {
        token: res.token,
        maskedToken: res.maskedToken,
        createdAtIso: res.createdAtIso,
        privateNetUnlockUrl: res.privateNetUnlockUrl,
      });
      setTokenRevealed(false);
      toast.show(
        t(
          loc,
          `Rotated access token (${res.sessionsRevoked} session(s) revoked)`,
          `已轮换访问令牌（已吊销 ${res.sessionsRevoked} 个远端会话）`,
        ),
        { variant: "success" },
      );
    },
    onError: (err) => {
      const loc = settings.status === "ready" ? settings.values.locale : "en";
      toast.error(
        err instanceof Error
          ? err.message
          : t(loc, "Failed to rotate token", "轮换令牌失败"),
      );
    },
  });

  const testHealthMutation = useMutation({
    mutationFn: () => callHealth({}),
    onSuccess: (res) => {
      const loc = settings.status === "ready" ? settings.values.locale : "en";
      if (res.ok) {
        toast.show(
          t(
            loc,
            `Healthy (${res.storageMode}) · ${res.totalMemories ?? 0} memories · ${res.latencyMs}ms`,
            `连接正常 (${res.storageMode}) · ${res.totalMemories ?? 0} 条 · ${res.latencyMs}ms`,
          ),
          { variant: "success" },
        );
      } else {
        toast.error(res.error ?? `Status: ${res.status}`);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "Health check failed");
    },
  });

  if (settings.status === "loading") {
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>Loading settings...</Text>
      </View>
    );
  }

  if (settings.status === "error") {
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: theme.colors.statusDanger }}>{settings.error}</Text>
      </View>
    );
  }

  if (settings.status === "invalid") {
    return (
      <SettingsSection title="Invalid Settings">
        <SettingsCard>
          <SettingsAction
            label="Saved settings could not be parsed"
            hint={settings.error}
            actionLabel="Reset to Defaults"
            disabled={settings.saving}
            onPress={() => void settings.reset()}
          />
        </SettingsCard>
      </SettingsSection>
    );
  }

  const { values, revision, saving, saveError } = settings;
  const locale = values.locale;

  async function patchValues(patch: Partial<typeof values>) {
    const ok = await settings.save({ ...values, ...patch }, revision);
    if (!ok) {
      toast.error(settings.saveError ?? t(locale, "Failed to save settings", "保存设置失败"));
    }
  }

  const charBudgetOptions = [
    { label: t(locale, "Compact (800 chars)", "精简 (800 字符)"), value: "800" },
    { label: t(locale, "Standard (1200 chars)", "标准 (1200 字符)"), value: "1200" },
    { label: t(locale, "Recommended (1800 chars)", "推荐 (1800 字符)"), value: "1800" },
    { label: t(locale, "Extended (2800 chars)", "扩展 (2800 字符)"), value: "2800" },
  ];

  const timeoutOptions = [
    { label: t(locale, "Fast fail (1500 ms)", "快速失败 (1500 ms)"), value: "1500" },
    { label: t(locale, "Balanced (2500 ms)", "均衡推荐 (2500 ms)"), value: "2500" },
    { label: t(locale, "Relaxed (4000 ms)", "宽松 (4000 ms)"), value: "4000" },
  ];

  const storeOptions = BUILTIN_QUERY_STORES.map((s) => ({
    label: s === "all" ? t(locale, "All stores (all)", "全库检索 (all)") : s,
    value: s,
  }));

  const guardPctOptions = [
    { label: t(locale, "35% (Conservative)", "35%（偏保守）"), value: "35" },
    { label: t(locale, "45% (Default)", "45%（默认推荐）"), value: "45" },
    { label: t(locale, "55% (Relaxed)", "55%（偏宽松）"), value: "55" },
    { label: t(locale, "65% (Long Window)", "65%（长窗口）"), value: "65" },
  ];

  const guardTokensOptions = [
    { label: t(locale, "Off — percentage only (Default)", "关闭绝对上限，纯按占比（默认）"), value: "0" },
    { label: "300k tokens", value: "300000" },
    { label: "350k tokens", value: "350000" },
    { label: "450k tokens", value: "450000" },
  ];

  const guardCompactionOptions = [
    { label: t(locale, "Off (0)", "关闭压缩触发 (0)"), value: "0" },
    { label: t(locale, "1st compaction (Recommended)", "第 1 次压缩立即提醒（推荐）"), value: "1" },
    { label: t(locale, "2 compactions", "累计 2 次压缩提醒"), value: "2" },
    { label: t(locale, "3 compactions", "累计 3 次压缩提醒"), value: "3" },
  ];

  const guardCumulativeOptions = [
    { label: t(locale, "Off (0)", "关闭累计触发 (0)"), value: "0" },
    { label: "15M tokens", value: "15000000" },
    { label: t(locale, "25M tokens (Default)", "25M tokens（默认推荐）"), value: "25000000" },
    { label: "50M tokens", value: "50000000" },
  ];

  const handoffAutoModeOptions = [
    { label: t(locale, "Prompt only (Default)", "仅弹窗提醒（默认）"), value: "ask" },
    {
      label: t(
        locale,
        "Auto-relay on critical only (80% auto, 45% prompt)",
        "仅危险线自动接力（80% 自动，45% 仅提醒）",
      ),
      value: "critical",
    },
    { label: t(locale, "Auto-relay on idle (0-token Fast Extract)", "空闲时自动零额度接力"), value: "auto" },
  ];

  const criticalTierOptions = [
    { label: t(locale, "80 / 88 / 93% (Default)", "80 / 88 / 93%（默认阶梯）"), value: "80,88,93" },
    { label: "75 / 85 / 92%", value: "75,85,92" },
    { label: "85 / 92%", value: "85,92" },
    {
      label: t(
        locale,
        "55 / 70 / 85% (Early / 1M-window sweet spot)",
        "55 / 70 / 85%（早切换 / 1M 大窗甜点）",
      ),
      value: "55,70,85",
    },
  ];

  const maxAutoRoundsOptions = [
    { label: "5", value: "5" },
    { label: "8", value: "8" },
    { label: t(locale, "12 (Default)", "12（默认推荐）"), value: "12" },
    { label: "20", value: "20" },
  ];

  const guardTurnOptions = [
    { label: t(locale, "Off (0)", "关闭轮次触发 (0)"), value: "0" },
    { label: t(locale, "25 turns", "25 轮"), value: "25" },
    { label: t(locale, "40 turns (Default)", "40 轮（默认推荐）"), value: "40" },
    { label: t(locale, "60 turns", "60 轮"), value: "60" },
  ];

  const guardCooldownOptions = [
    { label: t(locale, "5 turns", "5 轮"), value: "5" },
    { label: t(locale, "10 turns (Default)", "10 轮（默认推荐）"), value: "10" },
    { label: t(locale, "15 turns", "15 轮"), value: "15" },
    { label: t(locale, "25 turns", "25 轮"), value: "25" },
  ];

  return (
    <View style={{ gap: 16 }}>
      {saveError && <Text style={{ color: theme.colors.statusDanger }}>{saveError}</Text>}

      <SettingsSection title={t(locale, "Language & Storage Backend", "语言与记忆存储后端")}>
        <SettingsCard>
          <SettingsSelect
            label={t(locale, "Interface Language", "界面语言")}
            hint={t(
              locale,
              "Controls labels, prompts, and handoff templates across Paseo and Memory Studio",
              "控制插件面板、护栏提示与交接模板的默认语言",
            )}
            value={values.locale}
            options={[
              { label: "English", value: "en" },
              { label: "简体中文", value: "zh-CN" },
            ]}
            disabled={saving}
            onValueChange={(nextLocale) =>
              void patchValues({ locale: nextLocale === "zh-CN" ? "zh-CN" : "en" })
            }
          />
          <SettingsSelect
            label={t(locale, "Storage Mode", "存储后端模式")}
            hint={t(
              locale,
              "Local SQLite/JSON works offline out-of-the-box; Self-Hosted connects to mcp-memory-service; Cloud Sync is reserved for Pro",
              "本地模式开箱即用；自托管模式连接你的 mcp-memory-service；Cloud 模式预留给未来云端同步",
            )}
            value={values.storageMode}
            options={[
              { label: t(locale, "Local (SQLite / JSON — Default)", "本地零配置 (SQLite / JSON · 默认)"), value: "local" },
              { label: t(locale, "Self-Hosted (mcp-memory-service HTTP)", "自托管远程服务 (mcp-memory-service)"), value: "self-hosted" },
              { label: t(locale, "Cloud Sync (Reserved / Coming Soon)", "云端托管同步 (预留接口)"), value: "cloud" },
            ]}
            disabled={saving}
            onValueChange={(nextMode) => {
              const mode =
                nextMode === "self-hosted" || nextMode === "cloud" ? nextMode : "local";
              void patchValues({ storageMode: mode });
            }}
          />
          {values.storageMode === "self-hosted" && (
            <>
              <SettingsInput
                ref={endpointRef}
                label={t(locale, "Self-Hosted Endpoint URL", "自托管服务端点 URL")}
                hint={t(
                  locale,
                  "Set MCP_MEMORY_API_KEY in daemon environment. API keys are never stored in plugin settings.",
                  "请在守护进程环境变量配置 MCP_MEMORY_API_KEY，API Key 永不落盘到此设置中。",
                )}
                initialValue={values.selfHostedEndpoint}
                placeholder="http://127.0.0.1:8000"
                disabled={saving}
                onChangeText={() => {}}
              />
              <SettingsAction
                label={t(locale, "Save Endpoint URL", "保存端点地址")}
                actionLabel={t(locale, "Save", "保存")}
                disabled={saving}
                onPress={async () => {
                  const nextEndpoint = endpointRef.current?.getText().trim() ?? "";
                  if (nextEndpoint && !/^https?:\/\/[^\s]+$/i.test(nextEndpoint)) {
                    toast.error(
                      t(locale, "Endpoint must start with http:// or https://", "端点必须以 http:// 或 https:// 开头"),
                    );
                    return;
                  }
                  await patchValues({ selfHostedEndpoint: nextEndpoint });
                  toast.show(t(locale, "Endpoint updated", "已更新服务端点"), { variant: "success" });
                }}
              />
              <SettingsSwitch
                label={t(locale, "Probe local tool configs for API key (opt-in)", "允许探测本机 CLI 配置文件中的凭据（可选）")}
                hint={t(
                  locale,
                  "Disabled by default. When enabled, reads Codex / Gemini / Claude memory MCP config files if env vars are unset.",
                  "默认关闭。仅当显式开启且环境变量未设置时，才尝试读取本机 Codex / Gemini / Claude 配置。",
                )}
                value={values.allowToolCredentialProbe}
                disabled={saving}
                onValueChange={(allowToolCredentialProbe) =>
                  void patchValues({ allowToolCredentialProbe })
                }
              />
            </>
          )}
          <SettingsInput
            ref={registryPathRef}
            label={t(locale, "Project Registry JSON Path (Optional)", "自定义项目路由表路径（可选）")}
            hint={t(
              locale,
              "Leave blank to manage project workspaces in $PASEO_HOME/plugin-data/memory-studio/projects.json",
              "留空则使用插件数据目录下的 projects.json（可在 Web 工作台直接增删）",
            )}
            initialValue={values.projectRegistryPath}
            placeholder="projects.json"
            disabled={saving}
            onChangeText={() => {}}
          />
          <SettingsAction
            label={t(locale, "Save Registry Path", "保存路由表路径")}
            actionLabel={t(locale, "Save", "保存")}
            disabled={saving}
            onPress={async () => {
              const nextPath = registryPathRef.current?.getText().trim() ?? "";
              await patchValues({ projectRegistryPath: nextPath });
              toast.show(t(locale, "Registry path updated", "已更新项目路由表路径"), {
                variant: "success",
              });
            }}
          />
          <SettingsAction
            label={t(locale, "Verify Storage Health", "检测存储健康状态")}
            hint={t(
              locale,
              "Checks active backend connectivity and memory count",
              "核验当前存储后端连通性与记忆条数",
            )}
            actionLabel={
              testHealthMutation.isPending
                ? t(locale, "Checking...", "测试中...")
                : t(locale, "Run Check", "立即测试")
            }
            disabled={testHealthMutation.isPending}
            onPress={() => testHealthMutation.mutate()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t(locale, "Session Launch Injection (agent.open.before)", "会话打开自动注入（agent.open.before）")}>
        <SettingsCard>
          <SettingsSwitch
            label={t(locale, "Enable automatic context injection", "启用启动自动上下文注入")}
            hint={t(
              locale,
              "Appends open todos, canonical baselines, preferences, and mistake notes; fails open if storage is busy",
              "向支持 appendSystemPrompt 的会话追加工作区权威记忆与避坑提示；超时自动跳过不阻塞启动",
            )}
            value={values.injectOnOpen}
            disabled={saving}
            onValueChange={(injectOnOpen) => void patchValues({ injectOnOpen })}
          />
          <SettingsSwitch
            label={t(
              locale,
              "Expose native agent tools (defineAgentTool)",
              "向会话注册原生记忆与交接工具（defineAgentTool）",
            )}
            hint={t(
              locale,
              "Lets desktop and Orbit mobile sessions search/save memories, read workspace context, and summon handoff action cards on demand; disabled in sensitive paths and read-only when locked.",
              "让桌面端与手机 Orbit 会话可随时主动检索/保存记忆、读取工作区上下文并呼出带确认按钮的交接操作卡；敏感目录自动禁用、已锁定旧窗自动屏蔽写入。",
            )}
            value={values.agentToolsEnabled}
            disabled={saving}
            onValueChange={(agentToolsEnabled) => void patchValues({ agentToolsEnabled })}
          />
          <SettingsSwitch
            label={t(locale, "Inject into Claude Code", "注入 Claude Code")}
            value={values.injectClaude}
            disabled={saving || !values.injectOnOpen}
            onValueChange={(injectClaude) => void patchValues({ injectClaude })}
          />
          <SettingsSwitch
            label={t(locale, "Inject into Codex", "注入 Codex")}
            value={values.injectCodex}
            disabled={saving || !values.injectOnOpen}
            onValueChange={(injectCodex) => void patchValues({ injectCodex })}
          />
          <SettingsSwitch
            label={t(locale, "Inject into Antigravity", "注入 Antigravity")}
            value={values.injectAntigravity}
            disabled={saving || !values.injectOnOpen}
            onValueChange={(injectAntigravity) => void patchValues({ injectAntigravity })}
          />
          <SettingsSelect
            label={t(locale, "Injection Character Budget", "注入上下文字符上限")}
            value={String(values.maxInjectChars)}
            options={charBudgetOptions}
            disabled={saving}
            onValueChange={(v) => void patchValues({ maxInjectChars: Number(v) })}
          />
          <SettingsSelect
            label={t(locale, "Launch Timeout Budget", "启动注入超时预算")}
            value={String(values.injectTimeoutMs)}
            options={timeoutOptions}
            disabled={saving}
            onValueChange={(v) => void patchValues({ injectTimeoutMs: Number(v) })}
          />
          <SettingsSelect
            label={t(locale, "Default Search Store", "工作台默认检索域")}
            value={values.defaultStore}
            options={storeOptions}
            disabled={saving}
            onValueChange={(defaultStore) => void patchValues({ defaultStore })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t(locale, "Context Guard & Relay Handoff", "上下文护栏与阶段交接")}>
        <SettingsCard>
          <SettingsSwitch
            label={t(locale, "Enable Context Guard alerts", "启用上下文护栏自动提醒")}
            hint={t(
              locale,
              "Monitors context usage, compactions, and turns with zero extra LLM tokens",
              "每轮结束零 Token 检测上下文水位与压缩次数，达标时弹出交接卡片",
            )}
            value={values.handoffGuardEnabled}
            disabled={saving}
            onValueChange={(handoffGuardEnabled) => void patchValues({ handoffGuardEnabled })}
          />
          <SettingsSelect
            label={t(locale, "Context Percentage Threshold", "上下文占比阈值")}
            value={String(values.guardContextPctThreshold)}
            options={guardPctOptions}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(v) => void patchValues({ guardContextPctThreshold: Number(v) })}
          />
          <SettingsSelect
            label={t(locale, "Absolute Token Soft Limit (1M-window models)", "绝对 Token 软上限（1M 大窗可选）")}
            value={String(values.guardContextTokensThreshold)}
            options={guardTokensOptions}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(v) => {
              const tokens = Number(v);
              void patchValues({
                guardContextTokensThreshold: tokens,
                guardCriticalTokens:
                  tokens === 0 ? 0 : Math.min(900000, Math.round(tokens * 1.7)),
              });
            }}
          />
          <SettingsSelect
            label={t(locale, "Compaction Trigger Count", "自动压缩触发次数")}
            value={String(values.guardCompactionThreshold)}
            options={guardCompactionOptions}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(v) => void patchValues({ guardCompactionThreshold: Number(v) })}
          />
          <SettingsSelect
            label={t(locale, "Cumulative Token Limit", "单会话累计消耗上限")}
            value={String(values.guardCumulativeTokensThreshold)}
            options={guardCumulativeOptions}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(v) => void patchValues({ guardCumulativeTokensThreshold: Number(v) })}
          />
          <SettingsSelect
            label={t(locale, "Turn Count Threshold", "会话轮次兜底阈值")}
            value={String(values.guardTurnCountThreshold)}
            options={guardTurnOptions}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(v) => void patchValues({ guardTurnCountThreshold: Number(v) })}
          />
          <SettingsSelect
            label={t(locale, "Snooze Cooldown Turns", "点击「暂缓」后的冷却轮数")}
            value={String(values.guardCooldownTurns)}
            options={guardCooldownOptions}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(v) => void patchValues({ guardCooldownTurns: Number(v) })}
          />
          <SettingsSwitch
            label={t(locale, "Auto-archive source session on handoff", "交接后默认归档旧窗口")}
            value={values.handoffArchiveSourceDefault}
            disabled={saving}
            onValueChange={(handoffArchiveSourceDefault) =>
              void patchValues({ handoffArchiveSourceDefault })
            }
          />
          <SettingsSwitch
            label={t(
              locale,
              "Write mobile timeline guard alerts (Orbit compatible)",
              "在时间线写入移动端护栏卡片（Orbit 可见）",
            )}
            hint={t(
              locale,
              "Hidden on desktop to avoid duplicates; mobile Orbit clients render native warning/critical cards with console links.",
              "桌面端自动隐藏避免与底部卡片重复；手机 Orbit 客户端会原生渲染橙/红提醒与控制台直达链接。",
            )}
            value={values.handoffTimelineGuardAlerts}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(handoffTimelineGuardAlerts) =>
              void patchValues({ handoffTimelineGuardAlerts })
            }
          />
          <SettingsSwitch
            label={t(
              locale,
              "Send notification on first warning threshold",
              "软阈值首次触发时发送系统通知",
            )}
            hint={t(
              locale,
              "Off by default to avoid noise; sends one notification when entering the warning tier.",
              "默认关闭避免桌面端打扰；开启后进入提醒档位时会额外推送 1 次轻提醒（Orbit 可点击直达）。",
            )}
            value={values.handoffNotifyOnWarning}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(handoffNotifyOnWarning) =>
              void patchValues({ handoffNotifyOnWarning })
            }
          />
          <SettingsSwitch
            label={t(locale, "Send notification on critical threshold", "突破危险水位时发送系统通知")}
            value={values.handoffNotifyOnCritical}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(handoffNotifyOnCritical) =>
              void patchValues({ handoffNotifyOnCritical })
            }
          />
          <SettingsSelect
            label={t(locale, "Critical Escalation Tiers", "阶梯危险线档位")}
            hint={t(
              locale,
              "Each newly crossed tier breaks snooze cooldown and sends a fresh critical alert.",
              "每跨越更高一档危险线会自动打破暂缓冷却并再次发送提醒。",
            )}
            value={(values.guardCriticalTiers ?? [80, 88, 93]).join(",")}
            options={criticalTierOptions}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(v) => {
              const tiers = v
                .split(",")
                .map((s) => Number(s.trim()))
                .filter((n) => Number.isFinite(n) && n >= 35 && n <= 99);
              if (tiers.length > 0) {
                void patchValues({ guardCriticalTiers: tiers, guardCriticalPct: tiers[0] });
              }
            }}
          />
          <SettingsSelect
            label={t(locale, "Auto-Relay Mode", "自动接力模式")}
            hint={t(
              locale,
              "Default is prompt-only. Auto mode runs zero-token Fast Extract after an idle completed turn.",
              "默认为仅弹窗提醒。开启自动模式后，在空闲完成回合时自动执行零额度 Fast Extract 接力。",
            )}
            value={values.handoffAutoMode}
            options={handoffAutoModeOptions}
            disabled={saving || !values.handoffGuardEnabled}
            onValueChange={(v) =>
              void patchValues({
                handoffAutoMode: v === "auto" || v === "critical" ? v : "ask",
              })
            }
          />
          <SettingsSelect
            label={t(locale, "Max Consecutive Auto-Relay Rounds", "连续自动接力轮数上限")}
            hint={t(
              locale,
              "Counts automatic continue relays only; standby and manual handoffs reset this counter to 0.",
              "仅统计连续自动 continue 接力；standby 待命或人工交接会自动归零。",
            )}
            value={String(values.handoffMaxAutoRelayRounds)}
            options={maxAutoRoundsOptions}
            disabled={saving || !values.handoffGuardEnabled || values.handoffAutoMode === "ask"}
            onValueChange={(v) => void patchValues({ handoffMaxAutoRelayRounds: Number(v) })}
          />
          <SettingsSwitch
            label={t(locale, "Auto-open standby tab on soft threshold", "软阈值待命收口时自动开空窗")}
            hint={t(
              locale,
              "Disabled by default so soft alerts waiting on your confirmation do not spawn empty standby tabs.",
              "默认关闭：处于软阈值且等待你拍板时跳过自动建窗，跨入危险线或手动交接仍正常创建。",
            )}
            value={values.handoffAutoStandbyOnSoftStop}
            disabled={saving || !values.handoffGuardEnabled || values.handoffAutoMode !== "auto"}
            onValueChange={(handoffAutoStandbyOnSoftStop) =>
              void patchValues({ handoffAutoStandbyOnSoftStop })
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t(locale, "Web Studio & Optional Integrations", "独立 Web 工作台与可选集成")}>
        <SettingsCard>
          <SettingsSwitch
            label={t(locale, "Enable local Web Studio console", "启用独立 Web 整理工作台")}
            hint={t(
              locale,
              "Serves the Memory Studio web dashboard on localhost (127.0.0.1)",
              "随插件托管响应式 Web 工作台，默认仅监听本机回环 127.0.0.1",
            )}
            value={values.webConsoleEnabled}
            disabled={saving}
            onValueChange={async (webConsoleEnabled) => {
              await patchValues({ webConsoleEnabled });
              void webInfoQuery.refetch();
            }}
          />
          <SettingsSwitch
            label={t(
              locale,
              "Allow verified Tailscale private-network access",
              "允许经已验证的 Tailscale 私有网卡访问",
            )}
            hint={t(
              locale,
              "Disabled by default. Binds only a verified Tailscale interface (never unrelated 100.64.0.0/10 interfaces such as macOS utunN or 0.0.0.0). Falls back to 127.0.0.1 if unverified. All non-loopback requests require the Access Token.",
              "默认关闭。仅绑定可验证的 Tailscale 网卡（绝不回退至无关 100.64.0.0/10 网段、macOS utunN 或 0.0.0.0）。无法验证时自动回退仅监听 127.0.0.1，且所有非回环请求均强制校验访问令牌。",
            )}
            value={values.webConsoleBindPrivateNet}
            disabled={saving || !values.webConsoleEnabled}
            onValueChange={async (webConsoleBindPrivateNet) => {
              await patchValues({ webConsoleBindPrivateNet });
              await webInfoQuery.refetch();
              void webTokenQuery.refetch();
            }}
          />
          <SettingsSwitch
            label={t(locale, "Enable Paseo Bots integration (opt-in)", "启用 Paseo Bots 团队联动（可选）")}
            hint={t(
              locale,
              "Disabled by default. When enabled, reads bot display metadata (never apps/tokens) so you can dispatch thoughts from Mindmap Hub.",
              "默认关闭。开启后仅只读读取 Bot 名称与职责（绝不读取凭据），支持从思维导图一键派单。",
            )}
            value={values.enableBotsIntegration}
            disabled={saving}
            onValueChange={(enableBotsIntegration) =>
              void patchValues({ enableBotsIntegration })
            }
          />
          <SettingsAction
            label={t(locale, "Local Web Studio URL", "本机 Web 访问地址")}
            hint={
              webInfoQuery.data?.localUrl ??
              (values.webConsoleEnabled
                ? t(locale, "Not ready", "未就绪")
                : t(locale, "Disabled", "已关闭"))
            }
            actionLabel={t(locale, "Open Browser", "打开浏览器")}
            disabled={!webInfoQuery.data?.localUrl}
            onPress={async () => {
              if (webInfoQuery.data?.localUrl) {
                await openExternalUrl(webInfoQuery.data.localUrl);
              }
            }}
          />
          <SettingsAction
            label={t(locale, "Private Network URL (Mobile)", "私有网段访问地址（手机）")}
            hint={
              webInfoQuery.data?.privateNetUrl
                ? `${webInfoQuery.data.privateNetUrl}${
                    webInfoQuery.data.privateNetInterface
                      ? ` (${webInfoQuery.data.privateNetInterface})`
                      : ""
                  }`
                : webInfoQuery.data?.lastError
                  ? t(
                      locale,
                      webInfoQuery.data.lastError,
                      webInfoQuery.data.lastError.includes("unverified 100.64.0.0/10")
                        ? "未检测到可验证的 Tailscale 网卡（已安全忽略未验证的 100.64.0.0/10 与 macOS utunN 接口），当前仅监听 127.0.0.1。"
                        : webInfoQuery.data.lastError.includes("No verified Tailscale")
                          ? "未检测到可验证的 Tailscale 网卡，当前仅监听 127.0.0.1。"
                          : webInfoQuery.data.lastError,
                    )
                  : t(
                      locale,
                      "Disabled or no verified Tailscale interface detected",
                      "已关闭或未检测到可验证的 Tailscale 网卡",
                    )
            }
            actionLabel={t(locale, "Copy Unlock Link", "复制一键解锁链接")}
            disabled={!webInfoQuery.data?.privateNetUrl}
            onPress={async () => {
              if (!webInfoQuery.data?.privateNetUrl) return;
              try {
                const tokenInfo = await callWebToken({});
                const unlockUrl = tokenInfo.privateNetUnlockUrl ?? webInfoQuery.data.privateNetUrl;
                await copyText(unlockUrl);
                toast.show(
                  t(
                    locale,
                    "Copied unlock link (#token= is cleared automatically by the page)",
                    "已复制一键解锁链接（打开后前端会自动清除地址栏 #token=）",
                  ),
                  { variant: "success" },
                );
              } catch (err) {
                toast.error(
                  err instanceof Error
                    ? err.message
                    : t(locale, "Failed to read access token", "读取访问令牌失败"),
                );
              }
            }}
          />
          <SettingsAction
            label={t(locale, "Remote Access Token", "远端访问令牌")}
            hint={
              webTokenQuery.data
                ? tokenRevealed
                  ? webTokenQuery.data.token
                  : webTokenQuery.data.maskedToken
                : t(locale, "Stored locally (0600)", "本地专用文件保存（0600 权限）")
            }
            actionLabel={
              tokenRevealed
                ? t(locale, "Hide Token", "隐藏令牌")
                : t(locale, "Show Token", "查看令牌")
            }
            disabled={webTokenQuery.isLoading}
            onPress={async () => {
              if (!webTokenQuery.data) {
                await webTokenQuery.refetch();
              }
              setTokenRevealed((prev) => !prev);
            }}
          />
          <SettingsAction
            label={t(locale, "Copy Raw Access Token", "复制原始访问令牌")}
            hint={t(
              locale,
              "For manual unlock or Authorization: Bearer <token> requests.",
              "用于手动粘贴解锁或 Authorization: Bearer <token> 请求。",
            )}
            actionLabel={t(locale, "Copy Token", "复制令牌")}
            disabled={webTokenQuery.isLoading}
            onPress={async () => {
              try {
                const tokenInfo = await callWebToken({});
                await copyText(tokenInfo.token);
                toast.show(
                  t(locale, "Copied remote access token", "已复制远端访问令牌"),
                  { variant: "success" },
                );
              } catch (err) {
                toast.error(
                  err instanceof Error
                    ? err.message
                    : t(locale, "Failed to copy token", "复制令牌失败"),
                );
              }
            }}
          />
          <SettingsAction
            label={t(locale, "Rotate Access Token", "轮换访问令牌")}
            hint={t(
              locale,
              "Generates a new 256-bit token and immediately revokes all active remote cookie sessions.",
              "生成新的 256 位令牌并立即吊销全部已登录的远端 Cookie 会话。",
            )}
            actionLabel={t(locale, "Rotate Token", "立即轮换")}
            disabled={rotateTokenMutation.isPending}
            onPress={() => {
              rotateTokenMutation.mutate();
            }}
          />
          <SettingsSwitch
            label={t(
              locale,
              "Show Quota & Reset Radar in Paseo Usage panel",
              "在 Paseo「使用情况」面板显示额度与重置雷达",
            )}
            hint={t(
              locale,
              "Off by default to avoid empty usage cards. Turn on after publishing a TTL radar entry in Web Console or via memory_studio_store.",
              "默认关闭避免给未使用雷达的用户显示空卡片；在 Web 控制台或通过工具发布 TTL 雷达条目后可开启。",
            )}
            value={values.enableQuotaRadarUsageSource}
            disabled={saving}
            onValueChange={(enableQuotaRadarUsageSource) =>
              void patchValues({ enableQuotaRadarUsageSource })
            }
          />
          <SettingsAction
            label={t(locale, "Reset all settings", "重置全部插件设置")}
            actionLabel={t(locale, "Reset Defaults", "恢复默认")}
            disabled={saving}
            onPress={async () => {
              const ok = await settings.reset();
              if (ok) {
                endpointRef.current?.replaceText("");
                registryPathRef.current?.replaceText("");
                toast.show(t(locale, "Settings reset to defaults", "已恢复默认设置"), {
                  variant: "info",
                });
              }
            }}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
