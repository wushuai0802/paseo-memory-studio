import {
  AlertTriangle,
  ArrowRightLeft,
  BellOff,
  BellRing,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Gauge,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Unlock,
  Zap,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiRequestError } from "../api";
import { pick } from "../i18n";
import type {
  GuardActionType,
  GuardAgentSummaryItem,
  GuardLevel,
  GuardStatusApiResponse,
  HandoffExecuteResponse,
  HandoffMode,
  HandoffOptionsResponse,
  HandoffStartMode,
  WebLocale,
} from "../types";

interface HandoffGuardViewProps {
  locale: WebLocale;
  initialAgentId?: string | null;
  knownStores: string[];
  onUnauthorized: () => void;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

function getLevelMeta(level: GuardLevel, locale: WebLocale) {
  if (level === "critical") {
    return {
      label: pick(locale, "Critical", "危险水位"),
      badgeClass: "border-rose-500/45 bg-rose-500/12 text-rose-300",
      barClass: "bg-rose-500",
    };
  }
  if (level === "warning") {
    return {
      label: pick(locale, "Warning", "提醒交接"),
      badgeClass: "border-amber-500/45 bg-amber-500/12 text-amber-300",
      barClass: "bg-amber-500",
    };
  }
  if (level === "locked") {
    return {
      label: pick(locale, "Locked", "已交接锁定"),
      badgeClass: "border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)]",
      barClass: "bg-[var(--accent)]",
    };
  }
  return {
    label: pick(locale, "Healthy", "状态健康"),
    badgeClass: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
    barClass: "bg-emerald-500",
  };
}

async function copyTextSafe(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function HandoffGuardView({
  locale,
  initialAgentId,
  knownStores,
  onUnauthorized,
}: HandoffGuardViewProps) {
  const [agents, setAgents] = useState<GuardAgentSummaryItem[]>([]);
  const [paseoConnected, setPaseoConnected] = useState(false);
  const [loadingList, setLoadingList] = useState(false);

  const [selectedAgentId, setSelectedAgentId] = useState<string>(initialAgentId?.trim() ?? "");
  const [statusData, setStatusData] = useState<GuardStatusApiResponse | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [actingAction, setActingAction] = useState<GuardActionType | null>(null);

  const [options, setOptions] = useState<HandoffOptionsResponse | null>(null);
  const [loadingOptions, setLoadingOptions] = useState(false);
  const [optionsError, setOptionsError] = useState<string | null>(null);

  const [mode, setMode] = useState<HandoffMode>("fast");
  const [startMode, setStartMode] = useState<HandoffStartMode>("auto");
  const [title, setTitle] = useState("");
  const [targetProvider, setTargetProvider] = useState("");
  const [slot, setSlot] = useState("");
  const [store, setStore] = useState("default");
  const [archiveSource, setArchiveSource] = useState(true);
  const [resetChain, setResetChain] = useState(false);
  const [executing, setExecuting] = useState(false);

  const [execResult, setExecResult] = useState<HandoffExecuteResponse | null>(null);
  const [notice, setNotice] = useState<{ text: string; tone: "ok" | "error" } | null>(null);
  const [pollingRefine, setPollingRefine] = useState(false);
  const pollTimerRef = useRef<number | null>(null);
  const pollCountRef = useRef(0);

  const showNotice = useCallback((text: string, tone: "ok" | "error" = "ok") => {
    setNotice({ text, tone });
    window.setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 3600);
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    setPollingRefine(false);
  }, []);

  useEffect(() => () => stopPolling(), [stopPolling]);

  const handleErr = useCallback(
    (err: unknown, fallback: string) => {
      if (err instanceof ApiRequestError && err.status === 401) {
        stopPolling();
        onUnauthorized();
        return true;
      }
      showNotice(err instanceof Error ? err.message : fallback, "error");
      return false;
    },
    [onUnauthorized, showNotice, stopPolling],
  );

  const loadAgents = useCallback(
    async (preferAgentId?: string) => {
      setLoadingList(true);
      try {
        const res = await api.getGuardAgents();
        setAgents(res.agents);
        setPaseoConnected(res.paseoConnected);
        setSelectedAgentId((cur) => {
          const preferred = (preferAgentId ?? "").trim();
          if (preferred) return preferred;
          if (cur) return cur;
          return res.agents[0]?.agentId ?? "";
        });
      } catch (err) {
        handleErr(err, pick(locale, "Failed to load sessions", "读取会话护栏列表失败"));
      } finally {
        setLoadingList(false);
      }
    },
    [handleErr, locale],
  );

  const loadStatusAndOptions = useCallback(
    async (agentId: string, refresh = false) => {
      const trimmed = agentId.trim();
      if (!trimmed) {
        setStatusData(null);
        setOptions(null);
        setOptionsError(null);
        return;
      }
      setLoadingStatus(true);
      try {
        const st = await api.getGuardStatus(trimmed, refresh);
        setStatusData(st);
        setPaseoConnected(st.paseoConnected);
      } catch (err) {
        if (handleErr(err, pick(locale, "Failed to load guard status", "读取会话水位失败"))) return;
      } finally {
        setLoadingStatus(false);
      }

      setLoadingOptions(true);
      setOptionsError(null);
      try {
        const opt = await api.getHandoffOptions(trimmed);
        setOptions(opt);
        setTitle(opt.suggestedTitle);
        setTargetProvider(opt.currentProvider);
        setSlot(opt.suggestedSlot);
        setStore(opt.scope.store);
        setArchiveSource(opt.archiveSourceDefault);
        setStartMode("auto");
        setResetChain(false);
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          stopPolling();
          onUnauthorized();
          return;
        }
        setOptions(null);
        setOptionsError(
          err instanceof Error
            ? err.message
            : pick(locale, "Unable to load handoff options", "当前暂无法加载交接选项"),
        );
      } finally {
        setLoadingOptions(false);
      }
    },
    [handleErr, locale, onUnauthorized, stopPolling],
  );

  useEffect(() => {
    void loadAgents(initialAgentId ?? undefined);
  }, [initialAgentId, loadAgents]);

  useEffect(() => {
    if (initialAgentId?.trim()) {
      setSelectedAgentId(initialAgentId.trim());
    }
  }, [initialAgentId]);

  useEffect(() => {
    if (!selectedAgentId) return;
    stopPolling();
    setExecResult(null);
    void loadStatusAndOptions(selectedAgentId, false);
  }, [selectedAgentId, loadStatusAndOptions, stopPolling]);

  const startRefinePolling = useCallback(
    (agentId: string) => {
      stopPolling();
      pollCountRef.current = 0;
      setPollingRefine(true);

      pollTimerRef.current = window.setInterval(async () => {
        pollCountRef.current += 1;
        if (pollCountRef.current > 30) {
          stopPolling();
          return;
        }
        try {
          const st = await api.getGuardStatus(agentId, true);
          setStatusData(st);
          setPaseoConnected(st.paseoConnected);
          if (st.status.handedOff) {
            stopPolling();
            setExecResult({
              ok: true,
              stage: "completed",
              newAgentId: st.status.handedOff.toAgentId,
              newTitle: st.status.handedOff.toTitle,
              relayRound: st.status.handedOff.relayRound,
              memoryHash: st.status.handedOff.memoryHash,
              archivePath: st.status.handedOff.archivePath,
              sourceArchived: false,
              message: pick(
                locale,
                `Refined handoff completed. Created "${st.status.handedOff.toTitle}".`,
                `精炼交接已完成，已创建「${st.status.handedOff.toTitle}」并锁定原会话。`,
              ),
              serverId: st.serverId,
              newAgentDeepLink: st.handedOffDeepLink ?? st.latestTargetDeepLink,
            });
            showNotice(
              pick(locale, "Refined handoff completed.", "精炼交接已完成，可回到 Orbit 打开新对话。"),
            );
            void loadAgents(agentId);
          } else if (!st.status.pendingHandoff) {
            stopPolling();
            if (st.status.lastError) {
              showNotice(st.status.lastError, "error");
            }
          }
        } catch (err) {
          if (err instanceof ApiRequestError && err.status === 401) {
            stopPolling();
            onUnauthorized();
          }
        }
      }, 3000);
    },
    [loadAgents, locale, onUnauthorized, showNotice, stopPolling],
  );

  const handleAction = async (action: GuardActionType) => {
    if (!selectedAgentId) return;
    setActingAction(action);
    try {
      await api.applyGuardAction({ agentId: selectedAgentId, action });
      const labels: Record<GuardActionType, string> = {
        snooze: pick(locale, "Alerts snoozed", "已暂缓提醒"),
        mute: pick(locale, "Session muted", "已开启本会话免打扰"),
        unmute: pick(locale, "Alerts restored", "已恢复提醒"),
        unlock: pick(locale, "Session unlocked", "已解除锁定"),
        cancel_pending: pick(locale, "Pending refine cancelled", "已取消待精炼交接"),
      };
      showNotice(labels[action]);
      if (action === "cancel_pending") stopPolling();
      await loadStatusAndOptions(selectedAgentId, false);
      void loadAgents(selectedAgentId);
    } catch (err) {
      handleErr(err, pick(locale, "Action failed", "执行操作失败"));
    } finally {
      setActingAction(null);
    }
  };

  const handleExecute = async () => {
    if (!selectedAgentId) return;
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      showNotice(pick(locale, "Please enter a session title", "请填写新会话标题"), "error");
      return;
    }
    setExecuting(true);
    try {
      const res = await api.executeHandoff({
        sourceAgentId: selectedAgentId,
        mode,
        startMode,
        title: trimmedTitle,
        targetProvider: targetProvider || undefined,
        slot: slot.trim() || undefined,
        store,
        archiveSource,
        resetChain,
      });
      setExecResult(res);
      if (res.stage === "queued_refine") {
        showNotice(
          pick(locale, "Refined handoff started; waiting for summary turn.", "已发起精炼交接，等待当前回合总结完成…"),
        );
        startRefinePolling(selectedAgentId);
      } else {
        showNotice(res.message || pick(locale, "Handoff completed", "交接完成"));
      }
      await loadStatusAndOptions(selectedAgentId, false);
      void loadAgents(selectedAgentId);
    } catch (err) {
      handleErr(err, pick(locale, "Handoff failed", "交接执行失败"));
    } finally {
      setExecuting(false);
    }
  };

  const activeStatus = statusData?.status ?? null;
  const metrics = activeStatus?.metrics ?? null;
  const levelMeta = getLevelMeta(activeStatus?.level ?? "ok", locale);
  const pctClamped = Math.max(0, Math.min(100, metrics?.contextPct ?? 0));

  const storeChoices = useMemo(() => {
    const set = new Set<string>(knownStores.filter((s) => s !== "all"));
    if (store && store !== "all") set.add(store);
    if (set.size === 0) set.add("default");
    return Array.from(set);
  }, [knownStores, store]);

  const currentSummary = useMemo(
    () => agents.find((a) => a.agentId === selectedAgentId) ?? null,
    [agents, selectedAgentId],
  );
  const displayTitle =
    options?.currentTitle ||
    currentSummary?.title ||
    statusData?.recordMeta.title ||
    (selectedAgentId ? `${selectedAgentId.slice(0, 8)}` : pick(locale, "Select a session", "请选择会话"));

  const jumpDeepLink =
    execResult?.newAgentDeepLink ||
    statusData?.latestTargetDeepLink ||
    statusData?.handedOffDeepLink ||
    null;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 pb-10">
      {notice && (
        <div
          role="status"
          className={`rounded-xl border px-3.5 py-2.5 text-xs font-medium ${
            notice.tone === "error"
              ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
              : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
          }`}
        >
          {notice.text}
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              {pick(locale, "Handoff Guard · Mobile Console", "交接护栏 · 移动端控制台")}
            </h2>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-[var(--text-muted)]">
            {pick(
              locale,
              "Inspect context pressure, snooze or mute alerts, and run Fast Extract or Refined Relay from mobile or desktop browsers.",
              "在手机或电脑浏览器查看会话上下文水位，一键暂缓、免打扰或整理交接开新窗，完成后可直达 Orbit 打开新对话。",
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadAgents(selectedAgentId);
            if (selectedAgentId) void loadStatusAndOptions(selectedAgentId, true);
          }}
          disabled={loadingList || loadingStatus}
          className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-3 text-xs font-medium text-[var(--text-primary)] disabled:opacity-60 cursor-pointer"
        >
          {loadingList || loadingStatus ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
          ) : (
            <RefreshCw className="h-3.5 w-3.5 text-[var(--accent)]" />
          )}
          <span>{pick(locale, "Refresh", "刷新状态")}</span>
        </button>
      </div>

      {!paseoConnected && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-3 text-xs leading-relaxed text-amber-300">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            {pick(
              locale,
              "Live Paseo API is not attached yet. Cached guard records are shown below; run a turn in any session to enable live actions.",
              "当前尚未捕获到活体 Paseo 连接，以下展示最近本地护栏记录。如需实时校准或交接，请先在桌面端或 Orbit 任意对话触发一轮交互后刷新。",
            )}
          </div>
        </div>
      )}

      <section className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor="ms-handoff-agent-select"
            className="text-xs font-semibold text-[var(--text-secondary)]"
          >
            {pick(locale, `Sessions (${agents.length})`, `选择会话（${agents.length}）`)}
          </label>
          {statusData?.agentDeepLink && (
            <a
              href={statusData.agentDeepLink}
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent)] hover:underline"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {pick(locale, "Open in Orbit", "在 Orbit 打开当前会话")}
            </a>
          )}
        </div>

        <select
          id="ms-handoff-agent-select"
          value={selectedAgentId}
          onChange={(e) => setSelectedAgentId(e.target.value)}
          className="mt-2 min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
        >
          {selectedAgentId && !agents.some((a) => a.agentId === selectedAgentId) && (
            <option value={selectedAgentId}>
              {pick(locale, `Selected (${selectedAgentId.slice(0, 12)})`, `当前指定会话 (${selectedAgentId.slice(0, 12)})`)}
            </option>
          )}
          {agents.length === 0 && !selectedAgentId && (
            <option value="">{pick(locale, "No tracked sessions yet", "暂无已记录的会话")}</option>
          )}
          {agents.map((item) => {
            const meta = getLevelMeta(item.status.level, locale);
            const pct = item.status.metrics ? ` · ${item.status.metrics.contextPct.toFixed(0)}%` : "";
            return (
              <option key={item.agentId} value={item.agentId}>
                [{meta.label}] {item.title}
                {pct}
              </option>
            );
          })}
        </select>
      </section>

      {execResult && (
        <section
          className={`rounded-2xl border p-4 ${
            execResult.stage === "completed" || execResult.stage === "already_handed_off"
              ? "border-emerald-500/45 bg-emerald-500/10"
              : "border-[var(--accent)]/45 bg-[var(--accent-soft)]"
          }`}
        >
          <div className="flex items-start gap-2.5">
            {execResult.stage === "queued_refine" ? (
              <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-[var(--accent)]" />
            ) : (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            )}
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-[var(--text-primary)]">
                {execResult.stage === "queued_refine"
                  ? pick(locale, "Refined handoff in progress...", "精炼交接进行中…")
                  : pick(
                      locale,
                      `Handed off to Round ${execResult.relayRound ?? 1}${execResult.newTitle ? ` · ${execResult.newTitle}` : ""}`,
                      `已交接至第 ${execResult.relayRound ?? 1} 轮${execResult.newTitle ? ` · ${execResult.newTitle}` : ""}`,
                    )}
              </div>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)]">
                {execResult.message}
              </p>
              {pollingRefine && (
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                  {pick(
                    locale,
                    "Polling every 3s for completion...",
                    "正在每 3 秒自动检测完成状态…",
                  )}
                </p>
              )}
              {execResult.stage !== "queued_refine" && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {execResult.newAgentDeepLink ? (
                    <>
                      <a
                        href={execResult.newAgentDeepLink}
                        className="inline-flex min-h-[46px] flex-1 items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-white sm:flex-none"
                      >
                        <ExternalLink className="h-4 w-4" />
                        {pick(locale, "Open New Session in Orbit", "回到 Orbit 打开新对话")}
                      </a>
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await copyTextSafe(execResult.newAgentDeepLink!);
                          showNotice(
                            ok
                              ? pick(locale, "Deep link copied", "已复制新对话深链")
                              : pick(locale, "Copy failed", "复制失败"),
                            ok ? "ok" : "error",
                          );
                        }}
                        className="inline-flex min-h-[46px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                      >
                        <Copy className="h-3.5 w-3.5" />
                        {pick(locale, "Copy Link", "复制深链")}
                      </button>
                    </>
                  ) : (
                    <span className="text-xs text-[var(--text-muted)]">
                      {pick(
                        locale,
                        "No host serverId resolved. Open the new relay session manually in Orbit.",
                        "未解析到本机 serverId，请在 Orbit 会话列表中手动打开新窗口。",
                      )}
                    </span>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {selectedAgentId && (
        <div className="grid gap-4 lg:grid-cols-12">
          <section className="flex flex-col gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 lg:col-span-5">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Gauge className="h-4 w-4 text-[var(--accent)]" />
                  <h3 className="truncate text-sm font-semibold text-[var(--text-primary)]">
                    {displayTitle}
                  </h3>
                </div>
                <div className="mt-1 font-mono text-[11px] text-[var(--text-muted)]">
                  {statusData?.recordMeta.provider ?? options?.currentProvider ?? "-"}
                </div>
              </div>
              <span
                className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold ${levelMeta.badgeClass}`}
              >
                {levelMeta.label}
              </span>
            </div>

            {activeStatus?.handedOff && (
              <div className="rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] p-3 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                  <Lock className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>
                    {activeStatus.handedOff.toTitle}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {jumpDeepLink && (
                    <a
                      href={jumpDeepLink}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-xs font-semibold text-white"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {pick(locale, "Open New Session in Orbit", "回到 Orbit 打开新对话")}
                    </a>
                  )}
                  <button
                    type="button"
                    disabled={actingAction !== null}
                    onClick={() => void handleAction("unlock")}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] cursor-pointer"
                  >
                    <Unlock className="h-3.5 w-3.5" />
                    {pick(locale, "Unlock", "解除锁定")}
                  </button>
                </div>
              </div>
            )}

            {activeStatus?.pendingHandoff && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-[var(--text-primary)]">
                <div className="font-semibold">
                  {pick(
                    locale,
                    `Pending refined handoff: ${activeStatus.pendingHandoff.title}`,
                    `待完成精炼交接：${activeStatus.pendingHandoff.title}`,
                  )}
                </div>
                <button
                  type="button"
                  disabled={actingAction !== null}
                  onClick={() => void handleAction("cancel_pending")}
                  className="mt-2 inline-flex min-h-[38px] items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium cursor-pointer"
                >
                  {pick(locale, "Cancel Pending", "取消待精炼")}
                </button>
              </div>
            )}

            {activeStatus?.pendingArchive && (
              <div className="rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-3 py-2 text-xs text-[var(--text-secondary)]">
                {pick(
                  locale,
                  "Source archive scheduled once the active turn settles.",
                  "原窗口已标记待归档，将在当前回合稳定空闲后自动归档。",
                )}
              </div>
            )}

            <div>
              <div className="mb-1.5 flex items-baseline justify-between">
                <span className="text-xs text-[var(--text-muted)]">
                  {pick(locale, "Context usage", "上下文占用")}
                </span>
                <span className="font-mono text-sm font-semibold text-[var(--text-primary)]">
                  {metrics ? `${metrics.contextPct.toFixed(1)}%` : "--"}
                </span>
              </div>
              <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-2)]">
                <div
                  className={`h-full rounded-full transition-all duration-300 ${levelMeta.barClass}`}
                  style={{ width: `${pctClamped}%` }}
                />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5">
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {pick(locale, "Context", "当前上下文")}
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold">
                    {metrics
                      ? `${formatCompactTokens(metrics.contextTokens)} / ${
                          metrics.contextWindowMaxTokens > 0
                            ? formatCompactTokens(metrics.contextWindowMaxTokens)
                            : "?"
                        }`
                      : "--"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5">
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {pick(locale, "Cumulative", "累计消耗")}
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold">
                    {metrics ? formatCompactTokens(metrics.cumulativeTokens) : "--"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5">
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {pick(locale, "Compactions", "自动压缩")}
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold">
                    {metrics ? `${metrics.compactionCount}` : "--"}
                  </div>
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-2.5">
                  <div className="text-[11px] text-[var(--text-muted)]">
                    {pick(locale, "Turns", "会话轮次")}
                  </div>
                  <div className="mt-0.5 font-mono text-sm font-semibold">
                    {metrics ? `${metrics.turnCount}` : "--"}
                  </div>
                </div>
              </div>
            </div>

            {activeStatus && activeStatus.reasons.length > 0 && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3">
                <div className="text-xs font-semibold text-[var(--text-secondary)]">
                  {pick(locale, "Trigger reasons", "触发依据")}
                </div>
                <ul className="mt-1.5 space-y-1 text-xs text-[var(--text-primary)]">
                  {activeStatus.reasons.map((r, i) => (
                    <li key={i} className="leading-relaxed">
                      • {r}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={actingAction !== null || Boolean(activeStatus?.handedOff)}
                onClick={() => void handleAction("snooze")}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-3 text-xs font-medium disabled:opacity-50 cursor-pointer"
              >
                <Clock className="h-3.5 w-3.5 text-amber-400" />
                {pick(locale, "Snooze", "暂缓提醒")}
              </button>

              {activeStatus?.muted ? (
                <button
                  type="button"
                  disabled={actingAction !== null}
                  onClick={() => void handleAction("unmute")}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-3 text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  <BellRing className="h-3.5 w-3.5 text-emerald-400" />
                  {pick(locale, "Unmute", "恢复提醒")}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={actingAction !== null || Boolean(activeStatus?.handedOff)}
                  onClick={() => void handleAction("mute")}
                  className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface-2)] px-3 text-xs font-medium disabled:opacity-50 cursor-pointer"
                >
                  <BellOff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                  {pick(locale, "Mute", "本会话免打扰")}
                </button>
              )}

              <button
                type="button"
                disabled={loadingStatus}
                onClick={() => void loadStatusAndOptions(selectedAgentId, true)}
                className="col-span-2 inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 text-xs font-medium text-[var(--text-secondary)] disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingStatus ? "animate-spin" : ""}`} />
                {pick(locale, "Recalibrate Usage", "校准用量并重新采样")}
              </button>
            </div>
          </section>

          <section className="flex flex-col gap-3.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 lg:col-span-7">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <h3 className="text-sm font-semibold">
                  {pick(locale, "Relay Handoff to New Window", "整理交接并开新窗")}
                </h3>
              </div>
              {options && (
                <span className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2 py-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                  R{options.nextRelayRound}
                </span>
              )}
            </div>

            {loadingOptions && (
              <div className="flex items-center gap-2 py-3 text-xs text-[var(--text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--accent)]" />
                {pick(locale, "Loading models and slot defaults...", "正在加载可用模型与推荐槽位…")}
              </div>
            )}

            {optionsError && !loadingOptions && (
              <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-300">
                {optionsError}
              </div>
            )}

            {options?.pendingDecisionReason && (
              <div className="rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3 py-2 text-xs text-[var(--text-primary)]">
                {pick(
                  locale,
                  `Detected pending user decision (${options.pendingDecisionReason}); Standby card recommended.`,
                  `检测到原会话末尾在等待你确认（${options.pendingDecisionReason}），推荐新窗使用「待命卡片」。`,
                )}
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setMode("fast")}
                className={`flex min-h-[54px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left cursor-pointer ${
                  mode === "fast"
                    ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)]"
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                  {pick(locale, "Fast Extract", "零额度快切")}
                </span>
                <span className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  {pick(locale, "0 extra tokens, instant", "立即提炼并开新窗")}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setMode("refine")}
                className={`flex min-h-[54px] flex-col items-start justify-center rounded-xl border px-3 py-2 text-left cursor-pointer ${
                  mode === "refine"
                    ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)]"
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-semibold">
                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                  {pick(locale, "Refined Relay", "精炼接力")}
                </span>
                <span className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  {pick(locale, "AI summarizes first", "先总结再自动开窗")}
                </span>
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                  {pick(locale, "New session title", "新会话标题")}
                </label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                  {pick(locale, "Target model", "目标模型")}
                </label>
                <select
                  value={targetProvider}
                  onChange={(e) => setTargetProvider(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  {(options?.providers ?? []).length === 0 && (
                    <option value="">{pick(locale, "Keep current model", "保持当前模型")}</option>
                  )}
                  {(options?.providers ?? []).map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                  {pick(locale, "Start mode", "启动模式")}
                </label>
                <select
                  value={startMode}
                  onChange={(e) => setStartMode(e.target.value as HandoffStartMode)}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  <option value="auto">
                    {pick(
                      locale,
                      `Auto (${options?.suggestedStartMode === "standby" ? "standby" : "continue"})`,
                      `自动判断（推荐：${options?.suggestedStartMode === "standby" ? "待命卡片" : "立即接续"}）`,
                    )}
                  </option>
                  <option value="standby">{pick(locale, "Standby card", "待命卡片（停下来等你拍板）")}</option>
                  <option value="continue">{pick(locale, "Continue immediately", "立即接续（直接推进）")}</option>
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                  {pick(locale, "Memory store", "记忆域")}
                </label>
                <select
                  value={store}
                  onChange={(e) => setStore(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                >
                  {storeChoices.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                  {pick(locale, "Memory slot", "记忆槽位")}
                </label>
                <input
                  type="text"
                  value={slot}
                  onChange={(e) => setSlot(e.target.value)}
                  className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 font-mono text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>

            <div className="flex flex-col gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3 text-xs">
              <label className="flex min-h-[32px] cursor-pointer items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={archiveSource}
                  onChange={(e) => setArchiveSource(e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span>{pick(locale, "Archive source session after handoff", "交接完成后归档原窗口")}</span>
              </label>
              <label className="flex min-h-[32px] cursor-pointer items-center gap-2.5">
                <input
                  type="checkbox"
                  checked={resetChain}
                  onChange={(e) => setResetChain(e.target.checked)}
                  className="h-4 w-4 accent-[var(--accent)]"
                />
                <span className="text-[var(--text-secondary)]">
                  {pick(
                    locale,
                    "Reset chain goal anchor (keeps fixed identity title & role charter)",
                    "重置链锚点（仍保留固定身份标题与角色宪章）",
                  )}
                </span>
              </label>
            </div>

            <button
              type="button"
              disabled={executing || !options || Boolean(activeStatus?.handedOff)}
              onClick={() => void handleExecute()}
              className="inline-flex min-h-[48px] w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              {executing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {pick(locale, "Handing off...", "正在执行交接…")}
                </>
              ) : mode === "fast" ? (
                <>
                  <Zap className="h-4 w-4" />
                  {pick(locale, "Run Fast Extract Handoff", "立即零额度快切并开新窗")}
                </>
              ) : (
                <>
                  <RotateCcw className="h-4 w-4" />
                  {pick(locale, "Start Refined Relay", "发起精炼交接并开新窗")}
                </>
              )}
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
