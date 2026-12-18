import {
  ArrowUpRight,
  Check,
  Copy,
  FolderPlus,
  RefreshCw,
  Sparkles,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { api } from "../api";
import { DraftsBar } from "../components/DraftsBar";
import { MindmapHub } from "../components/MindmapHub";
import { useIsDesktopLg, panelLayoutStorage } from "../hooks/useIsDesktop";
import { formatRelativeTime, pick, storeDisplayName } from "../i18n";
import type {
  BotsResponse,
  ProjectPulse,
  TriageDraft,
  WebLocale,
  WorkspaceInsightsBundle,
} from "../types";

interface HubViewProps {
  locale: WebLocale;
  insights: WorkspaceInsightsBundle | null;
  botsResp: BotsResponse | null;
  drafts: TriageDraft[];
  draftTextSeed?: string;
  resetSignal: number;
  onRefresh: () => void;
  onSelectProject: (slug: string) => void;
  onOpenProjects: () => void;
  onOpenHabits: () => void;
  onOpenCleanup: (store?: string) => void;
}

export function HubView({
  locale,
  insights,
  botsResp,
  drafts,
  draftTextSeed,
  resetSignal,
  onRefresh,
  onSelectProject,
  onOpenProjects,
  onOpenHabits,
  onOpenCleanup,
}: HubViewProps) {
  const isDesktopLg = useIsDesktopLg();
  const [busyDraftId, setBusyDraftId] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);

  const horizontalLayout = useDefaultLayout({
    id: `memory-studio-hub-h-r${resetSignal}`,
    storage: panelLayoutStorage,
  });

  const verticalLayout = useDefaultLayout({
    id: `memory-studio-hub-v-r${resetSignal}`,
    storage: panelLayoutStorage,
  });

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    } catch {
      setToast({ ok: false, text: pick(locale, "Clipboard copy blocked", "剪贴板写入被浏览器拦截") });
    }
  }

  async function handleDeleteDraft(id: string) {
    setBusyDraftId(id);
    try {
      await api.deleteDraft(id);
      onRefresh();
    } catch (err) {
      setToast({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Delete failed", "删除草稿失败"),
      });
    } finally {
      setBusyDraftId(null);
    }
  }

  async function handleSaveDraftAsMemory(draft: TriageDraft) {
    setBusyDraftId(draft.id);
    setToast(null);
    try {
      const kind =
        draft.intent === "mistake"
          ? "mistake"
          : draft.intent === "habit"
            ? "preference"
            : draft.intent === "todo"
              ? "note"
              : "memory";
      const tags = [
        ...(draft.projectSlug ? [`project:${draft.projectSlug}`, draft.projectSlug] : []),
        ...(draft.intent === "baseline" ? ["canonical"] : []),
        ...(draft.intent === "todo" ? ["pending-note", "status:open"] : []),
      ];
      await api.saveMemory({
        content: draft.text,
        store: draft.store || "default",
        kind,
        tags,
      });
      await api.deleteDraft(draft.id);
      setToast({
        ok: true,
        text: pick(locale, "Draft saved to structured memory.", "草稿已写入正式记忆库并清理暂存项。"),
      });
      onRefresh();
    } catch (err) {
      setToast({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Failed to save memory", "转存记忆失败"),
      });
    } finally {
      setBusyDraftId(null);
    }
  }

  async function handleDispatchDraft(draft: TriageDraft) {
    setBusyDraftId(draft.id);
    setToast(null);
    try {
      const res = await api.dispatchToBot({
        text: draft.text,
        mode: "direct",
        botId: draft.targetBotId ?? undefined,
        projectSlug: draft.projectSlug,
        store: draft.store,
        intent: draft.intent,
        steps: draft.steps,
        draftId: draft.id,
        extraNote: draft.extraNote,
        locale,
      });
      setToast({
        ok: true,
        text: pick(
          locale,
          `Dispatched draft to ${res.botName ?? "Bot"}.`,
          `草稿已派发给 ${res.botName ?? "Bot"}。`,
        ),
      });
      onRefresh();
    } catch (err) {
      setToast({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Dispatch failed", "派发失败"),
      });
    } finally {
      setBusyDraftId(null);
    }
  }

  function statusBadge(pulse: ProjectPulse) {
    if (pulse.status === "pending") {
      return (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-400">
          {pick(locale, `${pulse.openTodoCount} open`, `${pulse.openTodoCount} 待办`)}
        </span>
      );
    }
    if (pulse.status === "missing_baseline") {
      return (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-400">
          {pick(locale, "No baseline", "缺基线")}
        </span>
      );
    }
    if (pulse.status === "active") {
      return (
        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400">
          {pick(locale, "Active", "活跃")}
        </span>
      );
    }
    return (
      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface-3)] text-[var(--text-muted)]">
        {pick(locale, "Idle", "静默")}
      </span>
    );
  }

  const mindmapNode = (
    <div className="studio-panel h-full overflow-hidden flex flex-col">
      <MindmapHub
        locale={locale}
        insights={insights}
        botsResp={botsResp}
        draftTextSeed={draftTextSeed}
        onRefresh={onRefresh}
        onSelectProject={onSelectProject}
        onOpenStoreSearch={(store) => onOpenCleanup(store)}
        resetSignal={resetSignal}
      />
    </div>
  );

  const sideColumn = (
    <div className="h-full overflow-y-auto space-y-3 pr-0.5">
      {toast && (
        <div
          className={`rounded-xl px-3 py-2 text-xs border ${
            toast.ok
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-rose-500/10 border-rose-500/30 text-rose-300"
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* 智能下一步建议 */}
      <section className="studio-panel p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Zap className="h-4 w-4 text-[var(--accent)]" />
            <h3 className="text-xs font-semibold uppercase tracking-wide">
              {pick(locale, "Suggested Next Actions", "智能建议动作")}
            </h3>
          </div>
          {insights && (
            <button
              type="button"
              onClick={() => void handleCopy("digest", insights.digestMarkdown)}
              className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              {copiedKey === "digest" ? (
                <Check className="h-3 w-3 text-emerald-400" />
              ) : (
                <Copy className="h-3 w-3" />
              )}
              {pick(locale, "Copy Digest", "复制摘要")}
            </button>
          )}
        </div>

        {!insights || insights.suggestions.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">
            {pick(
              locale,
              "Everything looks balanced right now. Capture thoughts on the left or register workspaces under Projects.",
              "当前状态良好。可在左侧导图直接录入想法，或在「项目」页注册工作目录。",
            )}
          </p>
        ) : (
          <div className="space-y-2">
            {insights.suggestions.map((sug) => (
              <div
                key={sug.id}
                className="studio-card p-2.5 flex items-start justify-between gap-2.5"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                        sug.priority === "high"
                          ? "bg-rose-400"
                          : sug.priority === "medium"
                            ? "bg-amber-400"
                            : "bg-sky-400"
                      }`}
                    />
                    <span className="text-xs font-medium truncate">{sug.title}</span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] leading-relaxed">
                    {sug.detail}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (sug.actionType === "open_project" && sug.projectSlug) {
                      onSelectProject(sug.projectSlug);
                    } else if (sug.actionType === "open_habits") {
                      onOpenHabits();
                    } else if (sug.actionType === "copy_prompt" && insights) {
                      void handleCopy("coach", insights.aiCoachPrompt);
                    } else {
                      onOpenCleanup(sug.store);
                    }
                  }}
                  className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 cursor-pointer"
                >
                  {sug.actionLabel}
                  <ArrowUpRight className="h-3 w-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 项目健康脉冲 */}
      <section className="studio-panel p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Sparkles className="h-4 w-4 text-emerald-400" />
            <h3 className="text-xs font-semibold uppercase tracking-wide">
              {pick(locale, "Workspace Health", "项目记忆健康")}
            </h3>
          </div>
          <button
            type="button"
            onClick={onOpenProjects}
            className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-[var(--bg-surface-2)] text-[var(--accent)] hover:bg-[var(--bg-surface-3)] cursor-pointer"
          >
            <FolderPlus className="h-3 w-3" />
            {pick(locale, "Manage", "管理项目")}
          </button>
        </div>

        {!insights || insights.projectPulse.length === 0 ? (
          <div className="studio-card p-3 space-y-2 text-xs text-[var(--text-secondary)]">
            <p>
              {pick(
                locale,
                "No custom workspace routing rules registered yet. Register your codebase folders to isolate memories per project.",
                "暂未登记项目工作目录。登记后可按目录自动分流独立存储域、待办列表与主基线槽位。",
              )}
            </p>
            <button
              type="button"
              onClick={onOpenProjects}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-slate-950 cursor-pointer"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              {pick(locale, "Add Your First Project", "添加第一个项目规则")}
            </button>
          </div>
        ) : (
          <div className="space-y-1.5">
            {insights.projectPulse.map((pulse) => (
              <button
                key={pulse.slug}
                type="button"
                onClick={() => onSelectProject(pulse.slug)}
                className="w-full text-left studio-card p-2.5 hover:border-[var(--border-strong)] transition-colors space-y-1 cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold truncate">{pulse.label}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface-3)] text-[var(--text-muted)]">
                      {storeDisplayName(pulse.store, locale)}
                    </span>
                    {statusBadge(pulse)}
                  </div>
                </div>
                {pulse.latestSummary && (
                  <p className="text-[11px] text-[var(--text-muted)] truncate">
                    {pulse.latestSummary}
                  </p>
                )}
                <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                  <span>{pick(locale, `${pulse.recentCount} recent`, `${pulse.recentCount} 条近期记忆`)}</span>
                  <span>{formatRelativeTime(pulse.lastUpdatedIso, locale)}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );

  const draftsSection = (
    <div className="studio-panel p-3.5 h-full overflow-y-auto space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-[var(--text-secondary)]">
          {pick(locale, "Staging & Triage Queue", "分诊暂存队列")}
        </span>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
        >
          <RefreshCw className="h-3 w-3" />
          {pick(locale, "Refresh", "刷新")}
        </button>
      </div>
      <DraftsBar
        drafts={drafts}
        bots={botsResp?.bots ?? []}
        botsEnabled={Boolean(botsResp?.enabled)}
        locale={locale}
        busyDraftId={busyDraftId}
        onDelete={(id) => void handleDeleteDraft(id)}
        onSaveAsMemory={(d) => void handleSaveDraftAsMemory(d)}
        onDispatchDirect={(d) => void handleDispatchDraft(d)}
      />
    </div>
  );

  if (!isDesktopLg) {
    return (
      <div className="space-y-3 pb-6">
        {mindmapNode}
        {draftsSection}
        {sideColumn}
      </div>
    );
  }

  return (
    <Group
      orientation="vertical"
      defaultLayout={verticalLayout.defaultLayout}
      onLayoutChanged={verticalLayout.onLayoutChanged}
      className="h-full min-h-[560px]"
    >
      <Panel id="hub-top" defaultSize="72%" minSize="45%">
        <Group
          orientation="horizontal"
          defaultLayout={horizontalLayout.defaultLayout}
          onLayoutChanged={horizontalLayout.onLayoutChanged}
          className="h-full"
        >
          <Panel id="hub-canvas" defaultSize="64%" minSize="42%">
            {mindmapNode}
          </Panel>
          <Separator className="studio-resize-handle-h" />
          <Panel id="hub-sidebar" defaultSize="36%" minSize="26%">
            {sideColumn}
          </Panel>
        </Group>
      </Panel>
      <Separator className="studio-resize-handle-v" />
      <Panel id="hub-bottom" defaultSize="28%" minSize="16%">
        {draftsSection}
      </Panel>
    </Group>
  );
}
