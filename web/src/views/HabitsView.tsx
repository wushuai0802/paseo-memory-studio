import { AlertOctagon, BookmarkCheck, Plus, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { formatRelativeTime, pick, storeDisplayName } from "../i18n";
import type { MemoryItem, ProjectRegistryEntry, WebLocale } from "../types";

interface HabitsViewProps {
  locale: WebLocale;
  projects: ProjectRegistryEntry[];
  knownStores: string[];
  onChanged: () => void;
}

const STARTER_HABITS: Array<{ en: string; zh: string }> = [
  {
    en: "Always run focused verification tests after code edits before reporting completion.",
    zh: "修改代码后务必先运行聚焦回归测试并观察通过，再向用户汇报完成。",
  },
  {
    en: "Never output or commit raw API keys, tokens, cookies, or credential database contents.",
    zh: "任何输出、日志或提交记录中严禁包含明文 API Key、Token、Cookie 或认证库内容。",
  },
  {
    en: "Confirm target scope and reversible backups before destructive changes or schema migrations.",
    zh: "涉及覆盖、删除或表结构变更前，先明确范围并保留可逆备份。",
  },
];

export function HabitsView({ locale, projects, knownStores, onChanged }: HabitsViewProps) {
  const [preferences, setPreferences] = useState<MemoryItem[]>([]);
  const [mistakes, setMistakes] = useState<MemoryItem[]>([]);
  const [habitInput, setHabitInput] = useState("");
  const [mistakeStore, setMistakeStore] = useState("all");
  const [ctxText, setCtxText] = useState("");
  const [wrongText, setWrongText] = useState("");
  const [rightText, setRightText] = useState("");
  const [projectSlug, setProjectSlug] = useState("");
  const [saveStore, setSaveStore] = useState("work");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  async function refreshLists() {
    try {
      const [prefRes, misRes] = await Promise.all([
        api.getPreferences(),
        api.getMistakes(mistakeStore),
      ]);
      setPreferences(prefRes.items);
      setMistakes(misRes.items);
    } catch {
      // ignore transient failures
    }
  }

  useEffect(() => {
    void refreshLists();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mistakeStore]);

  async function handleAddPreference(textToSave: string) {
    const trimmed = textToSave.trim();
    if (!trimmed) return;
    setBusy(true);
    setFeedback(null);
    try {
      await api.savePreference(trimmed);
      setHabitInput("");
      setFeedback({
        ok: true,
        text: pick(locale, "Global preference saved.", "已沉淀为全局跨项目偏好。"),
      });
      await refreshLists();
      onChanged();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Save failed", "保存失败"),
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleAddMistake(e: React.FormEvent) {
    e.preventDefault();
    if (!wrongText.trim() || !rightText.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const formatted = [
        ctxText.trim() ? `Context: ${ctxText.trim()}` : null,
        `Wrong: ${wrongText.trim()}`,
        `Right: ${rightText.trim()}`,
      ]
        .filter(Boolean)
        .join("\n");
      const tags = [
        "mistake-note",
        "mistake",
        ...(projectSlug.trim() ? [`project:${projectSlug.trim()}`, projectSlug.trim()] : []),
      ];
      await api.saveMemory({
        content: formatted,
        store: saveStore || "work",
        kind: "mistake",
        memoryType: "mistake",
        tags,
      });
      setCtxText("");
      setWrongText("");
      setRightText("");
      setFeedback({
        ok: true,
        text: pick(locale, "Structured pitfall rule saved.", "结构化避坑规则已入库。"),
      });
      await refreshLists();
      onChanged();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Save failed", "保存失败"),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 pb-6">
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

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 全局习惯与协作红线 */}
        <section className="studio-panel p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BookmarkCheck className="h-4 w-4 text-[var(--accent)]" />
              <h2 className="text-sm font-semibold">
                {pick(locale, "Global Preferences & Habits", "全局工作习惯与偏好（global）")}
              </h2>
            </div>
            <span className="text-xs text-[var(--text-muted)]">{preferences.length}</span>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleAddPreference(habitInput);
            }}
            className="flex gap-2"
          >
            <input
              value={habitInput}
              onChange={(e) => setHabitInput(e.target.value)}
              placeholder={pick(
                locale,
                "Add a cross-project rule injected into every new session...",
                "添加一条跨项目通用的写作/编程习惯或红线规则...",
              )}
              className="studio-input flex-1 px-3 py-2 text-xs"
            />
            <button
              type="submit"
              disabled={busy || !habitInput.trim()}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-[var(--accent)] text-slate-950 disabled:opacity-45 cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              {pick(locale, "Save", "存入")}
            </button>
          </form>

          <div className="space-y-1.5">
            <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-1">
              <Sparkles className="h-3 w-3 text-[var(--accent)]" />
              {pick(locale, "Starter templates (click to save):", "常用推荐模板（点击一键沉淀）：")}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {STARTER_HABITS.map((tpl, idx) => {
                const label = pick(locale, tpl.en, tpl.zh);
                return (
                  <button
                    key={idx}
                    type="button"
                    disabled={busy}
                    onClick={() => void handleAddPreference(label)}
                    className="text-left text-[11px] px-2.5 py-1.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-[var(--text-secondary)] cursor-pointer"
                  >
                    + {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 max-h-[380px] overflow-y-auto pt-1">
            {preferences.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                {pick(locale, "No global preferences recorded yet.", "暂无全局偏好记录。")}
              </p>
            ) : (
              preferences.map((item) => (
                <div key={item.contentHash} className="studio-card p-3 space-y-1">
                  <p className="text-xs leading-relaxed">{item.content}</p>
                  <div className="text-[10px] text-[var(--text-muted)] flex items-center justify-between">
                    <span>#{item.contentHash.slice(0, 8)}</span>
                    <span>{formatRelativeTime(item.updatedAtIso ?? item.createdAtIso, locale)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* 结构化错题/避坑笔记 */}
        <section className="studio-panel p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 text-rose-400" />
              <h2 className="text-sm font-semibold">
                {pick(locale, "Structured Pitfalls (Wrong -> Right)", "结构化避坑档案（错因 -> 正解）")}
              </h2>
            </div>
            <select
              value={mistakeStore}
              onChange={(e) => setMistakeStore(e.target.value)}
              className="studio-input text-xs px-2 py-1"
            >
              <option value="all">{storeDisplayName("all", locale)}</option>
              {knownStores.map((s) => (
                <option key={s} value={s}>
                  {storeDisplayName(s, locale)}
                </option>
              ))}
            </select>
          </div>

          <form onSubmit={handleAddMistake} className="studio-card p-3 space-y-2">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                value={ctxText}
                onChange={(e) => setCtxText(e.target.value)}
                placeholder={pick(locale, "Context (e.g. SQLite WAL on reload)", "触发场景（如 插件热重载）")}
                className="studio-input px-2.5 py-1.5 text-xs"
              />
              <div className="flex gap-1.5">
                <select
                  value={saveStore}
                  onChange={(e) => setSaveStore(e.target.value)}
                  className="studio-input px-2 py-1.5 text-xs"
                >
                  {knownStores.map((s) => (
                    <option key={s} value={s}>
                      {storeDisplayName(s, locale)}
                    </option>
                  ))}
                </select>
                <select
                  value={projectSlug}
                  onChange={(e) => setProjectSlug(e.target.value)}
                  className="studio-input flex-1 px-2 py-1.5 text-xs"
                >
                  <option value="">{pick(locale, "(Optional Project)", "（不限项目）")}</option>
                  {projects.map((p) => (
                    <option key={p.projectSlug} value={p.projectSlug}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <input
              value={wrongText}
              onChange={(e) => setWrongText(e.target.value)}
              placeholder={pick(locale, "Wrong: what caused the bug or confusion?", "错误做法：踩到了什么坑 / 误用了什么参数？")}
              className="studio-input w-full px-2.5 py-1.5 text-xs"
              required
            />
            <input
              value={rightText}
              onChange={(e) => setRightText(e.target.value)}
              placeholder={pick(locale, "Right: verified fix or safe invariant", "正确做法：经过验证的规范或防线是什么？")}
              className="studio-input w-full px-2.5 py-1.5 text-xs"
              required
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy || !wrongText.trim() || !rightText.trim()}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium bg-rose-500 text-slate-950 hover:bg-rose-400 disabled:opacity-45 cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" />
                {pick(locale, "Save Pitfall", "记录避坑规则")}
              </button>
            </div>
          </form>

          <div className="space-y-2 max-h-[340px] overflow-y-auto">
            {mistakes.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                {pick(locale, "No pitfall records in this scope.", "当前筛选域暂无避坑记录。")}
              </p>
            ) : (
              mistakes.map((item) => (
                <div key={item.contentHash} className="studio-card p-3 space-y-1.5">
                  <p className="text-xs whitespace-pre-wrap leading-relaxed">{item.content}</p>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                    <span>{storeDisplayName(item.store ?? "default", locale)}</span>
                    <span>{formatRelativeTime(item.updatedAtIso ?? item.createdAtIso, locale)}</span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
