import {
  Check,
  CheckCircle2,
  Circle,
  Copy,
  FolderGit2,
  FolderPlus,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import { Group, Panel, Separator, useDefaultLayout } from "react-resizable-panels";
import { api } from "../api";
import { panelLayoutStorage, useIsDesktopLg } from "../hooks/useIsDesktop";
import { formatRelativeTime, pick, storeDisplayName } from "../i18n";
import type {
  MemoryItem,
  ProjectPreviewResponse,
  ProjectRegistryEntry,
  WebLocale,
} from "../types";

interface ProjectsViewProps {
  locale: WebLocale;
  projects: ProjectRegistryEntry[];
  selectedSlug: string | null;
  onSelectSlug: (slug: string | null) => void;
  onRegistryChanged: () => void;
  resetSignal: number;
}

export function ProjectsView({
  locale,
  projects,
  selectedSlug,
  onSelectSlug,
  onRegistryChanged,
  resetSignal,
}: ProjectsViewProps) {
  const isDesktopLg = useIsDesktopLg();
  const [preview, setPreview] = useState<ProjectPreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [adHocCwd, setAdHocCwd] = useState("");
  const [customTodo, setCustomTodo] = useState("");
  const [busyTodo, setBusyTodo] = useState(false);
  const [copiedBlock, setCopiedBlock] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);

  // 新建项目表单字段
  const [newLabel, setNewLabel] = useState("");
  const [newSlug, setNewSlug] = useState("");
  const [newStore, setNewStore] = useState("work");
  const [newPath, setNewPath] = useState("");
  const [newLegacyTags, setNewLegacyTags] = useState("");
  const [savingProj, setSavingProj] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const splitLayout = useDefaultLayout({
    id: `memory-studio-projects-r${resetSignal}`,
    storage: panelLayoutStorage,
  });

  const activeProj = projects.find((p) => p.projectSlug === selectedSlug) ?? projects[0] ?? null;

  async function loadPreview(params: { slug?: string; cwd?: string; refresh?: boolean }) {
    if (!params.slug && !params.cwd) {
      setPreview(null);
      return;
    }
    setLoadingPreview(true);
    try {
      const res = await api.getProjectPreview({ ...params, locale });
      setPreview(res);
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Preview failed", "加载预览失败"),
      });
    } finally {
      setLoadingPreview(false);
    }
  }

  useEffect(() => {
    if (activeProj) {
      if (selectedSlug !== activeProj.projectSlug) {
        onSelectSlug(activeProj.projectSlug);
      }
      void loadPreview({ slug: activeProj.projectSlug });
    } else if (adHocCwd.trim()) {
      void loadPreview({ cwd: adHocCwd.trim() });
    } else {
      setPreview(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProj?.projectSlug, locale]);

  async function handleAddProject(e: React.FormEvent) {
    e.preventDefault();
    if (!newLabel.trim() && !newSlug.trim()) return;
    setSavingProj(true);
    setFeedback(null);
    try {
      const pathPatterns = newPath
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const legacyTags = newLegacyTags
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.upsertProject({
        label: newLabel.trim() || newSlug.trim(),
        projectSlug: newSlug.trim() || undefined,
        store: newStore.trim().toLowerCase() || "work",
        pathPatterns,
        legacyTags,
      });
      setNewLabel("");
      setNewSlug("");
      setNewStore("work");
      setNewPath("");
      setNewLegacyTags("");
      setShowAddForm(false);
      onRegistryChanged();
      onSelectSlug(res.entry.projectSlug);
      setFeedback({
        ok: true,
        text: pick(
          locale,
          `Project '${res.entry.label}' registered in store '${res.entry.store}'.`,
          `项目「${res.entry.label}」已写入配置并绑定至 ${res.entry.store} 存储域。`,
        ),
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Save project failed", "保存项目失败"),
      });
    } finally {
      setSavingProj(false);
    }
  }

  async function handleDeleteProject(slug: string) {
    setFeedback(null);
    try {
      await api.deleteProject(slug);
      if (selectedSlug === slug) {
        onSelectSlug(null);
      }
      onRegistryChanged();
      setFeedback({
        ok: true,
        text: pick(locale, `Removed rule '${slug}'.`, `已删除项目映射「${slug}」。`),
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Delete failed", "删除失败"),
      });
    }
  }

  async function handleCreateTodo(e: React.FormEvent) {
    e.preventDefault();
    if (!customTodo.trim() || !preview) return;
    setBusyTodo(true);
    try {
      await api.createNote({
        content: customTodo.trim(),
        store: preview.bundle.scope.store || "work",
        projectSlug: preview.bundle.scope.projectSlug,
      });
      setCustomTodo("");
      await loadPreview({
        slug: activeProj?.projectSlug,
        cwd: activeProj ? undefined : adHocCwd.trim(),
        refresh: true,
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Todo failed", "创建待办失败"),
      });
    } finally {
      setBusyTodo(false);
    }
  }

  async function handleToggleTodo(item: MemoryItem, currentlyOpen: boolean) {
    setBusyTodo(true);
    try {
      await api.toggleNote(item.contentHash, {
        store: item.store ?? preview?.bundle.scope.store ?? "default",
        targetStatus: currentlyOpen ? "done" : "open",
      });
      await loadPreview({
        slug: activeProj?.projectSlug,
        cwd: activeProj ? undefined : adHocCwd.trim(),
        refresh: true,
      });
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Toggle failed", "切换状态失败"),
      });
    } finally {
      setBusyTodo(false);
    }
  }

  const sidebar = (
    <div className="studio-panel h-full overflow-y-auto p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
          {pick(locale, `Project Registry (${projects.length})`, `项目目录映射 (${projects.length})`)}
        </span>
        <button
          type="button"
          onClick={() => setShowAddForm((v) => !v)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-medium bg-[var(--accent)] text-slate-950 cursor-pointer"
        >
          <Plus className="h-3 w-3" />
          {pick(locale, "Add Project", "添加项目")}
        </button>
      </div>

      {showAddForm && (
        <form onSubmit={handleAddProject} className="studio-card p-3 space-y-2 border-[var(--border-strong)]">
          <input
            value={newLabel}
            onChange={(e) => setNewLabel(e.target.value)}
            placeholder={pick(locale, "Display Name (e.g. Web API)", "项目显示名称（如 Web API）")}
            className="studio-input w-full px-2.5 py-1.5 text-xs"
            required
          />
          <div className="grid grid-cols-2 gap-1.5">
            <input
              value={newSlug}
              onChange={(e) => setNewSlug(e.target.value)}
              placeholder={pick(locale, "Slug (optional)", "标识符 Slug（可选）")}
              className="studio-input px-2.5 py-1.5 text-xs"
            />
            <input
              value={newStore}
              onChange={(e) => setNewStore(e.target.value)}
              placeholder="work / personal"
              className="studio-input px-2.5 py-1.5 text-xs"
            />
          </div>
          <input
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
            placeholder={pick(
              locale,
              "Path patterns, comma separated (e.g. /workspace/my-app)",
              "目录路径匹配规则，逗号分隔（如 /workspace/my-app）",
            )}
            className="studio-input w-full px-2.5 py-1.5 text-xs"
          />
          <input
            value={newLegacyTags}
            onChange={(e) => setNewLegacyTags(e.target.value)}
            placeholder={pick(locale, "Alias tags (optional, comma-sep)", "历史兼容标签（可选，逗号分隔）")}
            className="studio-input w-full px-2.5 py-1.5 text-xs"
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setShowAddForm(false)}
              className="px-2.5 py-1 rounded text-xs text-[var(--text-secondary)] cursor-pointer"
            >
              {pick(locale, "Cancel", "取消")}
            </button>
            <button
              type="submit"
              disabled={savingProj}
              className="px-2.5 py-1 rounded text-xs font-medium bg-emerald-500 text-slate-950 disabled:opacity-50 cursor-pointer"
            >
              {savingProj ? pick(locale, "Saving...", "保存中...") : pick(locale, "Save Rule", "保存规则")}
            </button>
          </div>
        </form>
      )}

      {projects.length === 0 ? (
        <div className="studio-card p-3 space-y-2 text-xs text-[var(--text-secondary)]">
          <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
            <FolderPlus className="h-4 w-4 text-[var(--accent)]" />
            <span>{pick(locale, "Clean Fresh Workspace", "全新空白项目注册表")}</span>
          </div>
          <p className="leading-relaxed">
            {pick(
              locale,
              "Any directory without a rule automatically derives a project tag from its folder name. Add explicit rules to bind fixed stores and custom path patterns.",
              "未配置固定规则的目录会自动按目录名生成 `project:<slug>` 标签。如需指定专属存储域或跨路径别名，可点击上方「添加项目」。",
            )}
          </p>
        </div>
      ) : (
        <div className="space-y-1.5">
          {projects.map((proj) => {
            const active = activeProj?.projectSlug === proj.projectSlug;
            return (
              <div
                key={proj.projectSlug}
                className={`studio-card p-2.5 flex items-start justify-between gap-2 transition-colors ${
                  active ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "hover:border-[var(--border-strong)]"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectSlug(proj.projectSlug)}
                  className="text-left flex-1 min-w-0 space-y-1 cursor-pointer"
                >
                  <div className="flex items-center gap-1.5">
                    <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent)] shrink-0" />
                    <span className="text-xs font-semibold truncate">{proj.label}</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                    <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface)]">
                      {storeDisplayName(proj.store, locale)}
                    </span>
                    <span className="truncate">{proj.projectSlug}</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteProject(proj.projectSlug)}
                  aria-label={pick(locale, "Delete project", "删除项目")}
                  className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* 按任意路径即时预览 */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSelectSlug(null);
          void loadPreview({ cwd: adHocCwd.trim(), refresh: true });
        }}
        className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5"
      >
        <label className="text-[11px] text-[var(--text-muted)] block">
          {pick(locale, "Or preview any folder path directly:", "或直接输入任意本地路径测试上下文注入：")}
        </label>
        <div className="flex gap-1.5">
          <input
            value={adHocCwd}
            onChange={(e) => setAdHocCwd(e.target.value)}
            placeholder="/workspace/my-app"
            className="studio-input flex-1 px-2.5 py-1.5 text-xs"
          />
          <button
            type="submit"
            disabled={!adHocCwd.trim()}
            className="px-2.5 py-1.5 rounded-lg text-xs bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] cursor-pointer disabled:opacity-40"
          >
            {pick(locale, "Inspect", "预览")}
          </button>
        </div>
      </form>
    </div>
  );

  const mainDetail = (
    <div className="studio-panel h-full overflow-y-auto p-4 space-y-4">
      {feedback && (
        <div
          className={`rounded-xl px-3 py-2 text-xs border ${
            feedback.ok
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-rose-500/10 border-rose-500/30 text-rose-300"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {!preview ? (
        <div className="h-full min-h-[260px] flex flex-col items-center justify-center text-center p-6 space-y-3">
          <FolderGit2 className="h-10 w-10 text-[var(--accent)] opacity-75" />
          <div className="space-y-1 max-w-md">
            <h3 className="text-sm font-semibold">
              {pick(locale, "Select or Add a Workspace to Preview Context", "选择或添加工作区以预览注入上下文")}
            </h3>
            <p className="text-xs text-[var(--text-secondary)]">
              {pick(
                locale,
                "See exact Open Todos, Canonical Baseline Cards, Pitfalls, and the exact system prompt block injected when an agent opens in that folder.",
                "在此可直观查看任意项目打开 Agent 时将自动注入的待办事项、权威基线卡片、历史避坑记录及完整系统提示词块。",
              )}
            </p>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
            <div>
              <h2 className="text-sm font-semibold">{preview.projectLabel}</h2>
              <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px] text-[var(--text-muted)]">
                <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)]">
                  {storeDisplayName(preview.bundle.scope.store, locale)}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-2)]">
                  {preview.bundle.scope.projectTag}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-2)]">
                  {preview.bundle.scope.slotPrefix}master
                </span>
                <span>{preview.bundle.latencyMs} ms</span>
              </div>
            </div>

            <button
              type="button"
              disabled={loadingPreview}
              onClick={() =>
                void loadPreview({
                  slug: activeProj?.projectSlug,
                  cwd: activeProj ? undefined : adHocCwd.trim(),
                  refresh: true,
                })
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingPreview ? "animate-spin" : ""}`} />
              {pick(locale, "Refresh Preview", "刷新注入预览")}
            </button>
          </div>

          {preview.bundle.scope.sensitiveBlocked && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 flex items-center gap-2 text-xs text-rose-300">
              <ShieldAlert className="h-4 w-4 shrink-0" />
              <span>
                {pick(
                  locale,
                  `Sensitive Breaker triggered (${preview.bundle.scope.sensitiveReason ?? "blocked"}). Session injection and writes are paused here.`,
                  `已触发敏感路径熔断（${preview.bundle.scope.sensitiveReason ?? "blocked"}）。该路径不会注入或写入任何记忆。`,
                )}
              </span>
            </div>
          )}

          {/* 待办事项 */}
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
              {pick(
                locale,
                `Open Project Todos (${preview.bundle.openNotes.length})`,
                `未完成待办 (${preview.bundle.openNotes.length})`,
              )}
            </h3>
            <form onSubmit={handleCreateTodo} className="flex gap-2">
              <input
                value={customTodo}
                onChange={(e) => setCustomTodo(e.target.value)}
                placeholder={pick(locale, "Add a project todo...", "添加当前项目待办...")}
                className="studio-input flex-1 px-3 py-1.5 text-xs"
              />
              <button
                type="submit"
                disabled={busyTodo || !customTodo.trim() || preview.bundle.scope.sensitiveBlocked}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-slate-950 disabled:opacity-40 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                {pick(locale, "Add", "添加")}
              </button>
            </form>

            {preview.bundle.openNotes.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                {pick(locale, "No open todos for this project.", "该项目暂无未完成待办。")}
              </p>
            ) : (
              <div className="space-y-1.5">
                {preview.bundle.openNotes.map((note) => {
                  const isOpen = !note.tags.some((t) => t.toLowerCase() === "status:done");
                  return (
                    <div
                      key={note.contentHash}
                      className="studio-card p-2.5 flex items-start gap-2.5"
                    >
                      <button
                        type="button"
                        disabled={busyTodo}
                        onClick={() => void handleToggleTodo(note, isOpen)}
                        className="mt-0.5 text-[var(--accent)] cursor-pointer shrink-0"
                        title={pick(locale, "Toggle done", "切换完成状态")}
                      >
                        {isOpen ? <Circle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4 text-emerald-400" />}
                      </button>
                      <div className="min-w-0 flex-1 space-y-1">
                        <p className="text-xs leading-relaxed">{note.content}</p>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {formatRelativeTime(note.updatedAtIso ?? note.createdAtIso, locale)}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 基线与避坑卡片 */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <section className="studio-card p-3 space-y-2">
              <h4 className="text-xs font-semibold">
                {pick(
                  locale,
                  `Canonical Baselines (${preview.bundle.canonicalItems.length})`,
                  `权威基线卡片 (${preview.bundle.canonicalItems.length})`,
                )}
              </h4>
              {preview.bundle.canonicalItems.length === 0 ? (
                <p className="text-[11px] text-[var(--text-muted)]">
                  {pick(locale, "No canonical cards yet.", "暂无权威基线卡片。")}
                </p>
              ) : (
                preview.bundle.canonicalItems.map((item) => (
                  <p key={item.contentHash} className="text-[11px] text-[var(--text-secondary)] border-t border-[var(--border-subtle)] pt-1.5 leading-relaxed">
                    {item.content}
                  </p>
                ))
              )}
            </section>

            <section className="studio-card p-3 space-y-2">
              <h4 className="text-xs font-semibold">
                {pick(
                  locale,
                  `Pitfalls & Recent (${preview.bundle.mistakeItems.length + preview.bundle.recentItems.length})`,
                  `历史避坑与近期进展 (${preview.bundle.mistakeItems.length + preview.bundle.recentItems.length})`,
                )}
              </h4>
              {[...preview.bundle.mistakeItems, ...preview.bundle.recentItems].slice(0, 6).map((item) => (
                <p key={item.contentHash} className="text-[11px] text-[var(--text-secondary)] border-t border-[var(--border-subtle)] pt-1.5 leading-relaxed">
                  {item.content}
                </p>
              ))}
              {preview.bundle.mistakeItems.length + preview.bundle.recentItems.length === 0 && (
                <p className="text-[11px] text-[var(--text-muted)]">
                  {pick(locale, "No pitfalls or recent records yet.", "暂无避坑或近期记录。")}
                </p>
              )}
            </section>
          </div>

          {/* 实际注入文本块 */}
          <section className="studio-card p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">
                {pick(locale, "Rendered Launch Context Block", "开新窗自动注入提示词预览")}
              </span>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(preview.bundle.systemPromptBlock);
                    setCopiedBlock(true);
                    window.setTimeout(() => setCopiedBlock(false), 1600);
                  } catch {
                    // ignore
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-[var(--bg-surface)] border border-[var(--border-subtle)] cursor-pointer"
              >
                {copiedBlock ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                {pick(locale, "Copy Block", "复制文本")}
              </button>
            </div>
            <pre className="text-[11px] text-[var(--text-secondary)] whitespace-pre-wrap font-mono bg-[var(--bg-surface)] p-2.5 rounded-lg border border-[var(--border-subtle)] max-h-60 overflow-y-auto">
              {preview.bundle.systemPromptBlock || pick(locale, "(Empty — no records matched yet)", "（暂无匹配记忆）")}
            </pre>
          </section>
        </>
      )}
    </div>
  );

  if (!isDesktopLg) {
    return (
      <div className="space-y-3 pb-6">
        {sidebar}
        {mainDetail}
      </div>
    );
  }

  return (
    <Group
      orientation="horizontal"
      defaultLayout={splitLayout.defaultLayout}
      onLayoutChanged={splitLayout.onLayoutChanged}
      className="h-full min-h-[540px]"
    >
      <Panel id="proj-list" defaultSize="32%" minSize="22%">
        {sidebar}
      </Panel>
      <Separator className="studio-resize-handle-h" />
      <Panel id="proj-detail" defaultSize="68%" minSize="45%">
        {mainDetail}
      </Panel>
    </Group>
  );
}
