import {
  Archive,
  ArrowUpCircle,
  Lock,
  Search,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { formatRelativeTime, pick, storeDisplayName } from "../i18n";
import type {
  AuditEntry,
  ConsolidationCandidatesResponse,
  MemoryItem,
  ResolvedScopeResponse,
  WebLocale,
} from "../types";

interface CleanupAndGuardViewProps {
  locale: WebLocale;
  knownStores: string[];
  initialStoreFilter?: string;
  onChanged: () => void;
}

const SAMPLE_PATHS = [
  "~/.ssh/id_ed25519",
  "~/.codex/config.json",
  "/workspace/my-app",
  "./docs/architecture",
];

export function CleanupAndGuardView({
  locale,
  knownStores,
  initialStoreFilter,
  onChanged,
}: CleanupAndGuardViewProps) {
  // 检索区
  const [searchQuery, setSearchQuery] = useState("");
  const [searchStore, setSearchStore] = useState(initialStoreFilter || "all");
  const [searchResults, setSearchResults] = useState<MemoryItem[]>([]);
  const [searching, setSearching] = useState(false);

  // 合并精简区
  const writableStores = knownStores.filter((s) => s !== "all");
  const [candStore, setCandStore] = useState(writableStores[0] || "default");
  const [minAgeDays, setMinAgeDays] = useState(14);
  const [candOrder, setCandOrder] = useState<"oldest" | "newest">("oldest");
  const [batch, setBatch] = useState(1);
  const [candidates, setCandidates] = useState<ConsolidationCandidatesResponse | null>(null);
  const [armedArchiveHash, setArmedArchiveHash] = useState<string | null>(null);

  // 路径熔断测试与审计区
  const [testPath, setTestPath] = useState("/workspace/my-app");
  const [resolvedScope, setResolvedScope] = useState<ResolvedScopeResponse | null>(null);
  const [auditEvents, setAuditEvents] = useState<AuditEntry[]>([]);
  const [auditAction, setAuditAction] = useState("all");

  const [busyHash, setBusyHash] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (initialStoreFilter) {
      setSearchStore(initialStoreFilter);
      if (initialStoreFilter !== "all") {
        setCandStore(initialStoreFilter);
      }
      void runSearch("", initialStoreFilter);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialStoreFilter]);

  async function runSearch(query = searchQuery, store = searchStore) {
    setSearching(true);
    try {
      const res = await api.searchMemories({
        query: query.trim() || undefined,
        store,
        mode: "semantic",
        limit: 25,
      });
      setSearchResults(res.items);
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Search failed", "检索失败"),
      });
    } finally {
      setSearching(false);
    }
  }

  async function loadCandidates(targetBatch = batch) {
    try {
      const res = await api.getCandidates({
        store: candStore,
        minAgeDays,
        limit: 15,
        batch: targetBatch,
        order: candOrder,
      });
      setCandidates(res);
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Failed to load candidates", "加载候选失败"),
      });
    }
  }

  async function loadAudit() {
    try {
      const res = await api.getAudit({
        limit: 60,
        action: auditAction,
      });
      setAuditEvents(res.events);
    } catch {
      // ignore
    }
  }

  async function testWorkspacePath(pathToTest = testPath) {
    try {
      const res = await api.resolveCwd(pathToTest);
      setResolvedScope(res);
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Path test failed", "路径测试失败"),
      });
    }
  }

  useEffect(() => {
    void runSearch();
    void testWorkspacePath();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    void loadCandidates(batch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candStore, minAgeDays, candOrder, batch]);

  useEffect(() => {
    void loadAudit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auditAction]);

  async function handleArchive(item: MemoryItem, storeName: string) {
    if (armedArchiveHash !== item.contentHash) {
      setArmedArchiveHash(item.contentHash);
      return;
    }
    setBusyHash(item.contentHash);
    setFeedback(null);
    try {
      await api.archiveMemory(item.contentHash, storeName);
      setArmedArchiveHash(null);
      setFeedback({
        ok: true,
        text: pick(
          locale,
          `Archived memory #${item.contentHash.slice(0, 8)}.`,
          `已归档记忆 #${item.contentHash.slice(0, 8)}。`,
        ),
      });
      await Promise.all([loadCandidates(batch), runSearch(), loadAudit()]);
      onChanged();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Archive failed", "归档失败"),
      });
    } finally {
      setBusyHash(null);
    }
  }

  async function handlePromote(item: MemoryItem) {
    setBusyHash(item.contentHash);
    setFeedback(null);
    try {
      const src = item.store || "default";
      const target = src === "work" ? "global" : "work";
      await api.promoteMemory(item.contentHash, src, target);
      setFeedback({
        ok: true,
        text: pick(
          locale,
          `Promoted #${item.contentHash.slice(0, 8)} to canonical (${target}).`,
          `已将 #${item.contentHash.slice(0, 8)} 晋升为权威基线（${target}）。`,
        ),
      });
      await Promise.all([runSearch(), loadAudit()]);
      onChanged();
    } catch (err) {
      setFeedback({
        ok: false,
        text: err instanceof Error ? err.message : pick(locale, "Promote failed", "晋升失败"),
      });
    } finally {
      setBusyHash(null);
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

      {/* 搜索与跨库管理 */}
      <section className="studio-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold">
              {pick(locale, "Search & Promote Memories", "全库检索与权威晋升")}
            </h2>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              void runSearch();
            }}
            className="flex flex-wrap items-center gap-2 flex-1 max-w-2xl justify-end"
          >
            <select
              value={searchStore}
              onChange={(e) => setSearchStore(e.target.value)}
              className="studio-input text-xs px-2.5 py-1.5"
            >
              <option value="all">{storeDisplayName("all", locale)}</option>
              {writableStores.map((s) => (
                <option key={s} value={s}>
                  {storeDisplayName(s, locale)}
                </option>
              ))}
            </select>
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={pick(
                locale,
                "Search semantic keywords or leave blank for recent...",
                "输入关键词（支持中文/英文），留空查看最新记忆...",
              )}
              className="studio-input flex-1 min-w-[200px] px-3 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={searching}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-slate-950 cursor-pointer"
            >
              {searching ? pick(locale, "Searching...", "检索中...") : pick(locale, "Search", "检索")}
            </button>
          </form>
        </div>

        {searchResults.length === 0 ? (
          <p className="text-xs text-[var(--text-muted)]">
            {pick(locale, "No memories matched your filter.", "当前筛选条件下暂无记忆条目。")}
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[340px] overflow-y-auto">
            {searchResults.map((item) => {
              const storeName = item.store || "default";
              const isArmed = armedArchiveHash === item.contentHash;
              return (
                <div key={item.contentHash} className="studio-card p-3 flex flex-col justify-between gap-2">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2 text-[10px] text-[var(--text-muted)]">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                        {storeDisplayName(storeName, locale)}
                      </span>
                      <span>
                        #{item.contentHash.slice(0, 8)} ·{" "}
                        {formatRelativeTime(item.updatedAtIso ?? item.createdAtIso, locale)}
                      </span>
                    </div>
                    <p className="text-xs leading-relaxed line-clamp-3">{item.content}</p>
                    {item.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {item.tags.slice(0, 5).map((tag) => (
                          <span
                            key={tag}
                            className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-muted)]"
                          >
                            {tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                    <button
                      type="button"
                      disabled={busyHash === item.contentHash}
                      onClick={() => void handlePromote(item)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 cursor-pointer"
                    >
                      <ArrowUpCircle className="h-3 w-3" />
                      {pick(locale, "Promote Canonical", "晋升为基线")}
                    </button>
                    <button
                      type="button"
                      disabled={busyHash === item.contentHash}
                      onClick={() => void handleArchive(item, storeName)}
                      className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] cursor-pointer ${
                        isArmed
                          ? "bg-rose-500 text-slate-950 font-semibold"
                          : "bg-rose-500/15 text-rose-300 hover:bg-rose-500/25"
                      }`}
                    >
                      <Archive className="h-3 w-3" />
                      {isArmed
                        ? pick(locale, "Confirm Archive", "确认归档")
                        : pick(locale, "Archive", "归档")}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 安全整理候选批处理 */}
        <section className="studio-panel p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Archive className="h-4 w-4 text-amber-400" />
              <h2 className="text-sm font-semibold">
                {pick(locale, "Safe Consolidation Candidates", "安全合并整理队列")}
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <select
                value={candStore}
                onChange={(e) => {
                  setCandStore(e.target.value);
                  setBatch(1);
                }}
                className="studio-input px-2 py-1"
              >
                {writableStores.map((s) => (
                  <option key={s} value={s}>
                    {storeDisplayName(s, locale)}
                  </option>
                ))}
              </select>
              <select
                value={minAgeDays}
                onChange={(e) => {
                  setMinAgeDays(Number(e.target.value));
                  setBatch(1);
                }}
                className="studio-input px-2 py-1"
              >
                <option value={0}>{pick(locale, "Age ≥ 0d", "库龄 ≥ 0 天")}</option>
                <option value={7}>{pick(locale, "Age ≥ 7d", "库龄 ≥ 7 天")}</option>
                <option value={14}>{pick(locale, "Age ≥ 14d", "库龄 ≥ 14 天")}</option>
                <option value={30}>{pick(locale, "Age ≥ 30d", "库龄 ≥ 30 天")}</option>
              </select>
              <select
                value={candOrder}
                onChange={(e) => setCandOrder(e.target.value === "newest" ? "newest" : "oldest")}
                className="studio-input px-2 py-1"
              >
                <option value="oldest">{pick(locale, "Oldest first", "最早优先")}</option>
                <option value="newest">{pick(locale, "Newest first", "最新优先")}</option>
              </select>
            </div>
          </div>

          {candidates && (
            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <span>{pick(locale, `Eligible: ${candidates.total}`, `可清理：${candidates.total}`)}</span>
              <span className="inline-flex items-center gap-1 text-emerald-400">
                <Lock className="h-3 w-3" />
                {pick(
                  locale,
                  `Protected skipped: ${candidates.protectedSkipped}`,
                  `已自动豁免核心记忆：${candidates.protectedSkipped}`,
                )}
              </span>
              <div className="ml-auto flex items-center gap-1">
                <button
                  type="button"
                  disabled={batch <= 1}
                  onClick={() => setBatch((b) => Math.max(1, b - 1))}
                  className="px-2 py-0.5 rounded bg-[var(--bg-surface-2)] disabled:opacity-40 cursor-pointer"
                >
                  Prev
                </button>
                <span>
                  {candidates.batch}/{Math.max(1, candidates.totalBatches)}
                </span>
                <button
                  type="button"
                  disabled={batch >= candidates.totalBatches}
                  onClick={() => setBatch((b) => b + 1)}
                  className="px-2 py-0.5 rounded bg-[var(--bg-surface-2)] disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}

          <div className="space-y-2 max-h-[320px] overflow-y-auto">
            {!candidates || candidates.items.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)]">
                {pick(locale, "No stale unprotected candidates in this batch.", "本批次无可归档的陈旧普通记录。")}
              </p>
            ) : (
              candidates.items.map((item) => {
                const isArmed = armedArchiveHash === item.contentHash;
                return (
                  <div key={item.contentHash} className="studio-card p-2.5 flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <p className="text-xs leading-relaxed line-clamp-2">{item.content}</p>
                      <div className="text-[10px] text-[var(--text-muted)]">
                        #{item.contentHash.slice(0, 8)} ·{" "}
                        {formatRelativeTime(item.createdAtIso ?? item.updatedAtIso, locale)}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={busyHash === item.contentHash}
                      onClick={() => void handleArchive(item, candStore)}
                      className={`shrink-0 px-2 py-1 rounded text-[11px] cursor-pointer ${
                        isArmed
                          ? "bg-rose-500 text-slate-950 font-semibold"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {isArmed
                        ? pick(locale, "Click to Confirm", "再次点击确认")
                        : pick(locale, "Archive", "归档")}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </section>

        {/* 路径熔断测试 & 脱敏审计日志 */}
        <section className="studio-panel p-4 space-y-3">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold">
              {pick(locale, "Path Breaker Test & Redacted Audit", "路径防泄漏测试 & 脱敏审计")}
            </h2>
          </div>

          <div className="space-y-2">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void testWorkspacePath();
              }}
              className="flex gap-2"
            >
              <input
                value={testPath}
                onChange={(e) => setTestPath(e.target.value)}
                placeholder="/path/to/workspace"
                className="studio-input flex-1 px-2.5 py-1.5 text-xs font-mono"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] cursor-pointer"
              >
                {pick(locale, "Test Path", "检测路径")}
              </button>
            </form>

            <div className="flex flex-wrap gap-1.5">
              {SAMPLE_PATHS.map((sample) => (
                <button
                  key={sample}
                  type="button"
                  onClick={() => {
                    setTestPath(sample);
                    void testWorkspacePath(sample);
                  }}
                  className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  {sample}
                </button>
              ))}
            </div>

            {resolvedScope && (
              <div
                className={`rounded-xl p-2.5 border text-xs space-y-1 ${
                  resolvedScope.scope.sensitiveBlocked
                    ? "bg-rose-500/10 border-rose-500/35 text-rose-200"
                    : "bg-emerald-500/10 border-emerald-500/30 text-emerald-200"
                }`}
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  {resolvedScope.scope.sensitiveBlocked ? (
                    <ShieldAlert className="h-3.5 w-3.5" />
                  ) : (
                    <ShieldCheck className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {resolvedScope.scope.sensitiveBlocked
                      ? pick(
                          locale,
                          `BLOCKED (${resolvedScope.scope.sensitiveReason ?? "sensitive"})`,
                          `已触发熔断 (${resolvedScope.scope.sensitiveReason ?? "sensitive"})`,
                        )
                      : pick(
                          locale,
                          `SAFE -> ${storeDisplayName(resolvedScope.scope.store, locale)} (${resolvedScope.scope.projectTag})`,
                          `安全放行 -> ${storeDisplayName(resolvedScope.scope.store, locale)} (${resolvedScope.scope.projectTag})`,
                        )}
                  </span>
                </div>
                <div className="text-[11px] opacity-85 font-mono">
                  slot: {resolvedScope.scope.slotPrefix}master · rule: {resolvedScope.scope.matchedRule}
                </div>
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <Terminal className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                {pick(locale, "Recent Redacted Audit Events", "脱敏审计流水")}
              </span>
              <select
                value={auditAction}
                onChange={(e) => setAuditAction(e.target.value)}
                className="studio-input text-[11px] px-2 py-0.5"
              >
                <option value="all">{pick(locale, "All actions", "全部动作")}</option>
                <option value="inject">inject</option>
                <option value="store">store</option>
                <option value="handoff">handoff</option>
                <option value="archive">archive</option>
                <option value="blocked-secret">blocked-secret</option>
                <option value="blocked-sensitive-path">blocked-sensitive-path</option>
              </select>
            </div>

            <div className="max-h-[200px] overflow-y-auto space-y-1.5">
              {auditEvents.length === 0 ? (
                <p className="text-xs text-[var(--text-muted)]">
                  {pick(locale, "No audit events recorded yet.", "暂无审计记录。")}
                </p>
              ) : (
                auditEvents.map((ev, i) => (
                  <div
                    key={`${ev.ts}-${i}`}
                    className="studio-card px-2.5 py-1.5 text-[11px] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0 truncate">
                      <span
                        className={`inline-block mr-1.5 px-1 rounded text-[10px] ${
                          ev.status === "blocked" || ev.status === "error"
                            ? "bg-rose-500/20 text-rose-300"
                            : ev.status === "skipped"
                              ? "bg-amber-500/20 text-amber-300"
                              : "bg-emerald-500/20 text-emerald-300"
                        }`}
                      >
                        {ev.action}
                      </span>
                      <span className="text-[var(--text-secondary)]">{ev.detail}</span>
                    </div>
                    <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                      {formatRelativeTime(ev.ts, locale)}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
