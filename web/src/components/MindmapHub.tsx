import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MiniMap,
  NodeResizer,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Edge,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import {
  AlertTriangle,
  BookmarkPlus,
  Bot,
  Database,
  FilePlus2,
  FolderGit2,
  LayoutGrid,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, ApiRequestError } from "../api";
import { pick, storeDisplayName } from "../i18n";
import { useIsDesktopLg } from "../hooks/useIsDesktop";
import type {
  AnalyzeThoughtResponse,
  BotsResponse,
  ProjectPulse,
  WebLocale,
  WorkspaceInsightsBundle,
} from "../types";

const MINDMAP_STORAGE_KEY = "memory-studio-mindmap-layout-v1";

interface CaptureNodeData extends Record<string, unknown> {
  locale: WebLocale;
  text: string;
  onChangeText: (val: string) => void;
  analyzing: boolean;
  analysis: AnalyzeThoughtResponse | null;
  botsResp: BotsResponse | null;
  selectedBotId: string;
  onSelectBotId: (id: string) => void;
  busyAction: string | null;
  actionFeedback: { ok: boolean; text: string } | null;
  onAnalyzeNow: () => void;
  onRedactSecrets: () => void;
  onSaveMemory: () => void;
  onSaveDraft: () => void;
  onDispatchBot: () => void;
}

interface StoreSatelliteData extends Record<string, unknown> {
  locale: WebLocale;
  store: string;
  count: number;
  subtitle: string;
  accentClass: string;
  onOpenStore: (store: string) => void;
}

interface SummaryNodeData extends Record<string, unknown> {
  locale: WebLocale;
  openTodos: number;
  habits: number;
  mistakes: number;
  recentInjects: number;
  recentWrites: number;
  topProjects: ProjectPulse[];
  onSelectProject: (slug: string) => void;
}

function CaptureNode({ data }: NodeProps<Node<CaptureNodeData>>) {
  const {
    locale,
    text,
    onChangeText,
    analyzing,
    analysis,
    botsResp,
    selectedBotId,
    onSelectBotId,
    busyAction,
    actionFeedback,
    onAnalyzeNow,
    onRedactSecrets,
    onSaveMemory,
    onSaveDraft,
    onDispatchBot,
  } = data;

  const botsEnabled = Boolean(botsResp?.enabled);
  const botsList = botsResp?.bots ?? [];
  const recommendedBot = analysis?.botRecommendation.primaryBot ?? null;
  const activeBotId = selectedBotId || recommendedBot?.id || botsList[0]?.id || "";
  const secretHit = analysis?.analysis.secretWarning ?? null;

  return (
    <div className="h-full w-full min-w-[330px] min-h-[260px] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-strong)] shadow-xl p-3.5 flex flex-col gap-2.5">
      <NodeResizer
        minWidth={330}
        minHeight={260}
        lineClassName="!border-[var(--accent)]"
        handleClassName="!h-2.5 !w-2.5 !bg-[var(--accent)] !border-none !rounded-sm"
      />
      <Handle type="source" position={Position.Left} id="left" className="!bg-[var(--accent)]" />
      <Handle type="source" position={Position.Right} id="right" className="!bg-[var(--accent)]" />
      <Handle type="source" position={Position.Top} id="top" className="!bg-[var(--accent)]" />
      <Handle type="source" position={Position.Bottom} id="bottom" className="!bg-[var(--accent)]" />

      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-[var(--accent)]" />
          <span className="text-xs font-semibold">
            {pick(locale, "Brain Dump & Local Router (0 Token)", "中心思考捕捉 & 零 Token 路由")}
          </span>
        </div>
        <button
          type="button"
          onClick={onAnalyzeNow}
          disabled={!text.trim() || analyzing}
          className="text-[11px] px-2 py-0.5 rounded bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-40 cursor-pointer"
        >
          {analyzing ? pick(locale, "Analyzing...", "分类中...") : pick(locale, "Re-analyze", "重新解析")}
        </button>
      </div>

      <textarea
        value={text}
        onChange={(e) => onChangeText(e.target.value)}
        rows={4}
        placeholder={pick(
          locale,
          "Type a thought, bug pitfall, architecture baseline, habit, or multi-step todo...",
          "随意写下想法、踩坑教训、架构基线、个人习惯或多步待办...",
        )}
        className="studio-input w-full flex-1 resize-none p-2.5 text-xs leading-relaxed nodrag nowheel"
      />

      {secretHit && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300 flex items-center justify-between gap-2">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            {pick(locale, `Secret pattern detected (${secretHit}).`, `检测到疑似密钥特征 (${secretHit})。`)}
          </span>
          <button
            type="button"
            onClick={onRedactSecrets}
            className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-200 hover:bg-rose-500/30 shrink-0 cursor-pointer"
          >
            {pick(locale, "Auto-Redact", "一键脱敏")}
          </button>
        </div>
      )}

      {analysis && (
        <div className="rounded-xl bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] p-2.5 space-y-1.5 text-[11px]">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium">
              {analysis.analysis.intentLabel}
            </span>
            <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-3)] text-[var(--text-secondary)]">
              {storeDisplayName(analysis.analysis.store, locale)}
            </span>
            {analysis.analysis.projectSlug && (
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400">
                {analysis.analysis.projectTitle}
              </span>
            )}
            <span className="text-[var(--text-muted)] ml-auto">
              {pick(locale, `Score ${analysis.analysis.qualityScore}`, `信号评分 ${analysis.analysis.qualityScore}`)}
            </span>
          </div>
          <p className="text-[var(--text-secondary)]">{analysis.analysis.why}</p>
          {analysis.steps.length > 1 && (
            <div className="text-[10px] text-[var(--text-muted)]">
              {pick(locale, "Steps:", "步骤拆解：")} {analysis.steps.join(" · ")}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5 pt-1 nodrag">
        <button
          type="button"
          disabled={!text.trim() || Boolean(busyAction) || Boolean(secretHit)}
          onClick={onSaveMemory}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-emerald-500 text-slate-950 hover:bg-emerald-400 disabled:opacity-45 cursor-pointer"
        >
          <BookmarkPlus className="h-3.5 w-3.5" />
          {busyAction === "memory"
            ? pick(locale, "Saving...", "写入中...")
            : pick(locale, "Save to Memory", "存入正式记忆")}
        </button>

        <button
          type="button"
          disabled={!text.trim() || Boolean(busyAction) || Boolean(secretHit)}
          onClick={onSaveDraft}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)] disabled:opacity-45 cursor-pointer"
        >
          <FilePlus2 className="h-3.5 w-3.5" />
          {busyAction === "draft"
            ? pick(locale, "Staging...", "暂存中...")
            : pick(locale, "Save Draft", "暂存草稿")}
        </button>

        {botsEnabled && botsList.length > 0 ? (
          <div className="flex items-center gap-1 ml-auto">
            <select
              value={activeBotId}
              onChange={(e) => onSelectBotId(e.target.value)}
              className="studio-input text-[11px] px-2 py-1 max-w-[130px]"
            >
              {botsList.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!text.trim() || Boolean(busyAction) || Boolean(secretHit)}
              onClick={onDispatchBot}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-slate-950 hover:opacity-90 disabled:opacity-45 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              {pick(locale, "Dispatch", "派发")}
            </button>
          </div>
        ) : (
          <span
            title={pick(
              locale,
              "Optional Paseo Bots integration is disabled in plugin settings.",
              "Paseo Bots 联动默认关闭，如需直接派发可在插件设置中开启。",
            )}
            className="inline-flex items-center gap-1 ml-auto px-2 py-1 rounded-lg text-[11px] bg-[var(--bg-surface-2)] text-[var(--text-muted)]"
          >
            <Bot className="h-3 w-3" />
            {pick(locale, "Bots Opt-in Off", "Bots 未开启")}
          </span>
        )}
      </div>

      {actionFeedback && (
        <div
          className={`text-[11px] px-2.5 py-1.5 rounded-lg ${
            actionFeedback.ok
              ? "bg-emerald-500/15 text-emerald-300"
              : "bg-rose-500/15 text-rose-300"
          }`}
        >
          {actionFeedback.text}
        </div>
      )}
    </div>
  );
}

function StoreSatelliteNode({ data }: NodeProps<Node<StoreSatelliteData>>) {
  const { locale, store, count, subtitle, accentClass, onOpenStore } = data;
  return (
    <button
      type="button"
      onClick={() => onOpenStore(store)}
      className="text-left w-[205px] rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] shadow-lg p-3 transition-colors cursor-pointer"
    >
      <Handle type="target" position={Position.Left} className="!bg-[var(--border-strong)]" />
      <Handle type="target" position={Position.Right} className="!bg-[var(--border-strong)]" />
      <Handle type="target" position={Position.Top} className="!bg-[var(--border-strong)]" />
      <Handle type="target" position={Position.Bottom} className="!bg-[var(--border-strong)]" />
      <div className="flex items-center justify-between gap-2">
        <span className={`inline-flex items-center gap-1.5 text-xs font-semibold ${accentClass}`}>
          <Database className="h-3.5 w-3.5" />
          {storeDisplayName(store, locale)}
        </span>
        <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-[var(--bg-surface-2)]">
          {count}
        </span>
      </div>
      <p className="mt-1.5 text-[11px] text-[var(--text-muted)] leading-snug">{subtitle}</p>
    </button>
  );
}

function SummaryNode({ data }: NodeProps<Node<SummaryNodeData>>) {
  const {
    locale,
    openTodos,
    habits,
    mistakes,
    recentInjects,
    recentWrites,
    topProjects,
    onSelectProject,
  } = data;

  return (
    <div className="w-[260px] rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-lg p-3 space-y-2.5">
      <Handle type="target" position={Position.Top} className="!bg-[var(--accent)]" />
      <div className="flex items-center justify-between text-xs font-semibold">
        <span className="flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          {pick(locale, "Workspace Pulse", "工作区脉冲指标")}
        </span>
        <span className="text-[10px] text-[var(--text-muted)]">7d</span>
      </div>

      <div className="grid grid-cols-3 gap-1.5 text-center">
        <div className="rounded-lg bg-[var(--bg-surface-2)] p-1.5">
          <div className="text-sm font-bold text-amber-400">{openTodos}</div>
          <div className="text-[10px] text-[var(--text-muted)]">
            {pick(locale, "Open Todos", "待办")}
          </div>
        </div>
        <div className="rounded-lg bg-[var(--bg-surface-2)] p-1.5">
          <div className="text-sm font-bold text-[var(--accent)]">{habits}</div>
          <div className="text-[10px] text-[var(--text-muted)]">
            {pick(locale, "Habits", "习惯")}
          </div>
        </div>
        <div className="rounded-lg bg-[var(--bg-surface-2)] p-1.5">
          <div className="text-sm font-bold text-rose-400">{mistakes}</div>
          <div className="text-[10px] text-[var(--text-muted)]">
            {pick(locale, "Pitfalls", "避坑")}
          </div>
        </div>
      </div>

      <div className="text-[11px] text-[var(--text-secondary)] flex items-center justify-between px-0.5">
        <span>{pick(locale, `Injects: ${recentInjects}`, `注入: ${recentInjects}`)}</span>
        <span>{pick(locale, `Writes: ${recentWrites}`, `写入: ${recentWrites}`)}</span>
      </div>

      {topProjects.length > 0 && (
        <div className="space-y-1 pt-1 border-t border-[var(--border-subtle)] nodrag">
          {topProjects.slice(0, 3).map((p) => (
            <button
              key={p.slug}
              type="button"
              onClick={() => onSelectProject(p.slug)}
              className="w-full flex items-center justify-between text-[11px] px-2 py-1 rounded-md bg-[var(--bg-surface-2)] hover:bg-[var(--bg-surface-3)] cursor-pointer"
            >
              <span className="flex items-center gap-1 truncate">
                <FolderGit2 className="h-3 w-3 text-[var(--accent)] shrink-0" />
                <span className="truncate">{p.label}</span>
              </span>
              <span className="text-[var(--text-muted)] shrink-0">{p.openTodoCount} todo</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const NODE_TYPES = {
  capture: CaptureNode,
  satellite: StoreSatelliteNode,
  summary: SummaryNode,
};

const INITIAL_EDGE_LIST: Edge[] = [
  { id: "e-work", source: "capture", sourceHandle: "left", target: "store-work", animated: true },
  { id: "e-personal", source: "capture", sourceHandle: "right", target: "store-personal", animated: true },
  { id: "e-global", source: "capture", sourceHandle: "left", target: "store-global", animated: false },
  { id: "e-default", source: "capture", sourceHandle: "right", target: "store-default", animated: false },
  { id: "e-summary", source: "capture", sourceHandle: "bottom", target: "pulse-summary", animated: false },
];

interface MindmapHubProps {
  locale: WebLocale;
  insights: WorkspaceInsightsBundle | null;
  botsResp: BotsResponse | null;
  draftTextSeed?: string;
  onRefresh: () => void;
  onSelectProject: (slug: string) => void;
  onOpenStoreSearch: (store: string) => void;
  resetSignal: number;
}

function MindmapCanvasInner({
  locale,
  insights,
  botsResp,
  draftTextSeed,
  onRefresh,
  onSelectProject,
  onOpenStoreSearch,
  resetSignal,
}: MindmapHubProps) {
  const isDesktopLg = useIsDesktopLg();
  const reactFlow = useReactFlow();
  const [text, setText] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AnalyzeThoughtResponse | null>(null);
  const [selectedBotId, setSelectedBotId] = useState("");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (draftTextSeed) {
      setText(draftTextSeed);
    }
  }, [draftTextSeed]);

  async function runAnalyze(input: string) {
    const trimmed = input.trim();
    if (!trimmed) {
      setAnalysis(null);
      return;
    }
    setAnalyzing(true);
    try {
      const res = await api.analyzeThought(trimmed, locale);
      setAnalysis(res);
    } catch {
      // ignore transient analyze failure
    } finally {
      setAnalyzing(false);
    }
  }

  useEffect(() => {
    const trimmed = text.trim();
    if (!trimmed) {
      setAnalysis(null);
      return;
    }
    const timer = window.setTimeout(() => {
      void runAnalyze(trimmed);
    }, 320);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, locale]);

  async function handleSaveMemory() {
    if (!text.trim()) return;
    setBusyAction("memory");
    setFeedback(null);
    try {
      const cur = analysis ?? (await api.analyzeThought(text.trim(), locale));
      const res = await api.saveMemory({
        content: cur.analysis.redactedPreview || text.trim(),
        store: cur.analysis.store || "default",
        kind: cur.analysis.kind,
        memoryType: cur.analysis.memoryType,
        tags: cur.analysis.tags,
      });
      setFeedback({
        ok: true,
        text: pick(
          locale,
          `Saved to '${cur.analysis.store}' (${res.contentHash?.slice(0, 8) ?? "ok"}).`,
          `已写入「${storeDisplayName(cur.analysis.store, locale)}」（#${res.contentHash?.slice(0, 8) ?? "ok"}）。`,
        ),
      });
      setText("");
      setAnalysis(null);
      onRefresh();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Save failed", "写入失败"),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveDraft() {
    if (!text.trim()) return;
    setBusyAction("draft");
    setFeedback(null);
    try {
      const cur = analysis ?? (await api.analyzeThought(text.trim(), locale));
      await api.createDraft({
        text: text.trim(),
        projectSlug: cur.analysis.projectSlug,
        projectLabel: cur.analysis.projectTitle,
        store: cur.analysis.store,
        intent: cur.analysis.intent,
        steps: cur.steps,
        targetBotId: selectedBotId || cur.botRecommendation.primaryBot?.id || null,
        targetBotName: cur.botRecommendation.primaryBot?.name ?? null,
        locale,
      });
      setFeedback({
        ok: true,
        text: pick(locale, "Staged to Triage Drafts.", "已暂存到分诊草稿栏。"),
      });
      setText("");
      setAnalysis(null);
      onRefresh();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Stage failed", "暂存失败"),
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDispatchBot() {
    if (!text.trim()) return;
    setBusyAction("dispatch");
    setFeedback(null);
    try {
      const cur = analysis ?? (await api.analyzeThought(text.trim(), locale));
      const res = await api.dispatchToBot({
        text: text.trim(),
        mode: "direct",
        botId: selectedBotId || cur.botRecommendation.primaryBot?.id || undefined,
        projectSlug: cur.analysis.projectSlug,
        store: cur.analysis.store,
        intent: cur.analysis.intent,
        steps: cur.steps,
        locale,
      });
      setFeedback({
        ok: true,
        text: pick(
          locale,
          `Dispatched to ${res.botName ?? "Bot"} (#${res.agentId?.slice(0, 8) ?? "ok"}).`,
          `已派发给 ${res.botName ?? "Bot"}（#${res.agentId?.slice(0, 8) ?? "ok"}）。`,
        ),
      });
      setText("");
      setAnalysis(null);
      onRefresh();
    } catch (err) {
      const msg =
        err instanceof ApiRequestError && err.canStageDraft
          ? `${err.message} — ${pick(locale, "You can click Save Draft instead.", "可改用「暂存草稿」。")}`
          : err instanceof Error
            ? err.message
            : pick(locale, "Dispatch failed", "派发失败");
      setFeedback({ ok: false, text: msg });
    } finally {
      setBusyAction(null);
    }
  }

  const defaultNodes: Node[] = useMemo(() => {
    const storeTotals = insights?.stats.storeTotals ?? {};
    const commonCaptureData: CaptureNodeData = {
      locale,
      text,
      onChangeText: setText,
      analyzing,
      analysis,
      botsResp,
      selectedBotId,
      onSelectBotId: setSelectedBotId,
      busyAction,
      actionFeedback: feedback,
      onAnalyzeNow: () => void runAnalyze(text),
      onRedactSecrets: () => {
        if (analysis?.analysis.redactedPreview) {
          setText(analysis.analysis.redactedPreview);
        }
      },
      onSaveMemory: () => void handleSaveMemory(),
      onSaveDraft: () => void handleSaveDraft(),
      onDispatchBot: () => void handleDispatchBot(),
    };

    const satellites: Array<{
      id: string;
      store: string;
      pos: { x: number; y: number };
      subtitleEn: string;
      subtitleZh: string;
      accentClass: string;
    }> = [
      {
        id: "store-work",
        store: "work",
        pos: { x: 20, y: 40 },
        subtitleEn: "Architecture, specs & engineering repos",
        subtitleZh: "架构基线、代码仓与工作任务",
        accentClass: "text-sky-400",
      },
      {
        id: "store-global",
        store: "global",
        pos: { x: 20, y: 200 },
        subtitleEn: "Cross-workspace preferences & shared rules",
        subtitleZh: "跨项目习惯、通用红线与全局规则",
        accentClass: "text-violet-400",
      },
      {
        id: "store-personal",
        store: "personal",
        pos: { x: 730, y: 40 },
        subtitleEn: "Private ideas, creative writing & journals",
        subtitleZh: "个人随笔、创作与私密笔记",
        accentClass: "text-emerald-400",
      },
      {
        id: "store-default",
        store: "default",
        pos: { x: 730, y: 200 },
        subtitleEn: "General fallback workspace memories",
        subtitleZh: "默认通用记录与历史记忆",
        accentClass: "text-amber-400",
      },
    ];

    return [
      {
        id: "capture",
        type: "capture",
        position: { x: 275, y: 30 },
        style: { width: 410, height: 325 },
        data: commonCaptureData,
      },
      ...satellites.map((sat) => ({
        id: sat.id,
        type: "satellite",
        position: sat.pos,
        data: {
          locale,
          store: sat.store,
          count: storeTotals[sat.store] ?? 0,
          subtitle: pick(locale, sat.subtitleEn, sat.subtitleZh),
          accentClass: sat.accentClass,
          onOpenStore: onOpenStoreSearch,
        } satisfies StoreSatelliteData,
      })),
      {
        id: "pulse-summary",
        type: "summary",
        position: { x: 350, y: 385 },
        data: {
          locale,
          openTodos: insights?.stats.openTodoCount ?? 0,
          habits: insights?.stats.habitCount ?? 0,
          mistakes: insights?.stats.mistakeCount ?? 0,
          recentInjects: insights?.stats.recent7dInjects ?? 0,
          recentWrites: insights?.stats.recent7dWrites ?? 0,
          topProjects: insights?.projectPulse ?? [],
          onSelectProject,
        } satisfies SummaryNodeData,
      },
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale, text, analyzing, analysis, botsResp, selectedBotId, busyAction, feedback, insights]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(defaultNodes);
  const [edges, , onEdgesChange] = useEdgesState(INITIAL_EDGE_LIST);

  // 合并最新业务数据同时保留用户已拖拽好的节点坐标与尺寸
  useEffect(() => {
    let savedPositions: Record<string, { x: number; y: number; width?: number; height?: number }> = {};
    try {
      const raw = window.localStorage.getItem(MINDMAP_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          nodes?: Record<string, { x: number; y: number; width?: number; height?: number }>;
        };
        savedPositions = parsed.nodes ?? {};
      }
    } catch {
      // ignore invalid storage
    }

    setNodes((prev) =>
      defaultNodes.map((fresh) => {
        const existing = prev.find((n) => n.id === fresh.id);
        const stored = savedPositions[fresh.id];
        return {
          ...fresh,
          position: existing?.position ?? stored ?? fresh.position,
          style: existing?.style ?? (stored?.width ? { width: stored.width, height: stored.height } : fresh.style),
        };
      }),
    );
  }, [defaultNodes, setNodes]);

  useEffect(() => {
    if (resetSignal <= 0) return;
    try {
      window.localStorage.removeItem(MINDMAP_STORAGE_KEY);
    } catch {
      // ignore
    }
    setNodes(defaultNodes);
    window.setTimeout(() => reactFlow.fitView({ padding: 0.14 }), 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetSignal]);

  function persistLayout(currentNodes: Node[]) {
    try {
      const map: Record<string, { x: number; y: number; width?: number; height?: number }> = {};
      for (const n of currentNodes) {
        map[n.id] = {
          x: Math.round(n.position.x),
          y: Math.round(n.position.y),
          width: typeof n.measured?.width === "number" ? Math.round(n.measured.width) : undefined,
          height: typeof n.measured?.height === "number" ? Math.round(n.measured.height) : undefined,
        };
      }
      window.localStorage.setItem(MINDMAP_STORAGE_KEY, JSON.stringify({ nodes: map }));
    } catch {
      // ignore
    }
  }

  // 窄屏设备提供简洁流式卡片交互，保留完整读写能力
  if (!isDesktopLg) {
    return (
      <div className="space-y-3 p-2">
        <CaptureNode
          id="mobile-capture"
          data={defaultNodes[0].data as CaptureNodeData}
          type="capture"
          dragging={false}
          zIndex={1}
          selectable={false}
          deletable={false}
          draggable={false}
          selected={false}
          isConnectable={false}
          positionAbsoluteX={0}
          positionAbsoluteY={0}
        />
        <div className="grid grid-cols-2 gap-2">
          {(["work", "personal", "global", "default"] as const).map((store) => (
            <button
              key={store}
              type="button"
              onClick={() => onOpenStoreSearch(store)}
              className="studio-card p-2.5 text-left flex items-center justify-between"
            >
              <span className="text-xs font-medium">{storeDisplayName(store, locale)}</span>
              <span className="text-xs font-bold text-[var(--accent)]">
                {insights?.stats.storeTotals[store] ?? 0}
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full min-h-[420px]">
      <div className="absolute top-3 right-3 z-10 flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => reactFlow.fitView({ padding: 0.14 })}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] bg-[var(--bg-surface)]/90 border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] shadow cursor-pointer"
        >
          <LayoutGrid className="h-3 w-3" />
          {pick(locale, "Fit Canvas", "居中视图")}
        </button>
      </div>

      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeDragStop={(_e, _n, all) => persistLayout(all)}
        fitView
        fitViewOptions={{ padding: 0.14 }}
        minZoom={0.45}
        maxZoom={1.6}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} color="var(--grid-dot)" />
        <Controls showInteractive={false} />
        <MiniMap pannable zoomable />
      </ReactFlow>
    </div>
  );
}

export function MindmapHub(props: MindmapHubProps) {
  return (
    <ReactFlowProvider>
      <MindmapCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
