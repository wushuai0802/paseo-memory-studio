import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eraser,
  Radar,
  RefreshCw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { pick } from "../i18n";
import type {
  QuotaRadarEntryDetail,
  QuotaRadarSnapshotResponse,
  WebLocale,
} from "../types";

interface RadarModalProps {
  open: boolean;
  locale: WebLocale;
  radar: QuotaRadarSnapshotResponse | null;
  loading: boolean;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onRadarUpdated: (next: QuotaRadarSnapshotResponse) => void;
}

const TTL_PRESETS = [
  { label: "+12h", hours: 12 },
  { label: "+24h", hours: 24 },
  { label: "+48h", hours: 48 },
  { label: "+72h", hours: 72 },
  { label: "+7d", hours: 168 },
];

function toneClass(tone: QuotaRadarEntryDetail["tone"]): string {
  if (tone === "danger") {
    return "border-rose-500/45 bg-rose-500/10 text-rose-300";
  }
  if (tone === "warning") {
    return "border-amber-500/45 bg-amber-500/10 text-amber-300";
  }
  if (tone === "ok") {
    return "border-emerald-500/45 bg-emerald-500/10 text-emerald-300";
  }
  return "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)]";
}

function formatRemaining(expiresIso: string | null, locale: WebLocale): string {
  if (!expiresIso) return "";
  const ms = Date.parse(expiresIso) - Date.now();
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return pick(locale, "Expired", "已过期");
  const hours = Math.floor(ms / 3_600_000);
  const mins = Math.floor((ms % 3_600_000) / 60_000);
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    return pick(locale, `${days}d ${hours % 24}h left`, `剩余 ${days}天${hours % 24}小时`);
  }
  return pick(locale, `${hours}h ${mins}m left`, `剩余 ${hours}小时${mins}分`);
}

function toLocalInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function RadarModal({
  open,
  locale,
  radar,
  loading,
  onClose,
  onRefresh,
  onRadarUpdated,
}: RadarModalProps) {
  const [mode, setMode] = useState<"structured" | "raw">("structured");
  const [rows, setRows] = useState([
    { provider: "Codex", confidence: "unverified", summary: "" },
    { provider: "Claude", confidence: "official", summary: "" },
    { provider: "Gemini", confidence: "cross-checked", summary: "" },
  ]);
  const [rawContent, setRawContent] = useState("");
  const [ttlHours, setTtlHours] = useState(48);
  const [customExpires, setCustomExpires] = useState("");
  const [publishing, setPublishing] = useState(false);
  const [clearing, setClearing] = useState<"all" | "expired" | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; tone: "ok" | "error" } | null>(null);

  useEffect(() => {
    if (!open) {
      setConfirmClearAll(false);
      setFeedback(null);
    }
  }, [open]);

  const confidenceOptions = useMemo(
    () => [
      { value: "official", label: pick(locale, "Official", "官方确认") },
      { value: "cross-checked", label: pick(locale, "Cross-checked", "多源交叉") },
      { value: "unverified", label: pick(locale, "Unverified", "单源待证") },
      { value: "advisory", label: pick(locale, "Advisory", "参考情报") },
    ],
    [locale],
  );

  const previewText = useMemo(() => {
    const body =
      mode === "structured"
        ? rows
            .filter((r) => r.summary.trim())
            .map((r) => `${r.provider}(${r.confidence}): ${r.summary.replace(/\s+/g, " ").trim()}`)
            .join(" | ")
        : rawContent.replace(/^\[QUOTA RADAR[^\]]*\]\s*/i, "").trim();
    if (!body) return radar?.injectionPreview || "";
    const targetMs = customExpires
      ? Date.parse(customExpires)
      : Date.now() + ttlHours * 3_600_000;
    const badge = Number.isFinite(targetMs)
      ? (() => {
          const d = new Date(targetMs);
          const pad = (n: number) => String(n).padStart(2, "0");
          return locale === "zh-CN"
            ? `至${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`
            : `until ${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
        })()
      : "";
    const prefix = `- (#preview${badge ? `, ${badge}` : ""}) `;
    const budget = Math.max(24, 180 - prefix.length);
    const trimmed = body.length <= budget ? body : `${body.slice(0, budget - 1)}…`;
    const heading = locale === "zh-CN" ? "额度与重置雷达" : "Quota & Reset Radar";
    return `### ${heading}\n${prefix}${trimmed}`;
  }, [mode, rows, rawContent, ttlHours, customExpires, locale, radar?.injectionPreview]);

  if (!open) return null;

  const loadCurrentIntoForm = () => {
    if (!radar?.active) return;
    if (radar.details.length > 0) {
      setMode("structured");
      setRows((prev) =>
        prev.map((base) => {
          const found = radar.details.find(
            (d) => d.providerLabel.toLowerCase() === base.provider.toLowerCase(),
          );
          return found
            ? {
                provider: base.provider,
                confidence: found.confidenceKey.replace("_", "-"),
                summary: found.summary,
              }
            : base;
        }),
      );
    } else {
      setMode("raw");
      setRawContent(radar.active.content.replace(/^\[QUOTA RADAR[^\]]*\]\s*/i, "").trim());
    }
    if (radar.expiresIso) {
      const ms = Date.parse(radar.expiresIso);
      if (Number.isFinite(ms) && ms > Date.now()) {
        setCustomExpires(toLocalInputValue(ms));
      }
    }
    setFeedback({
      text: pick(locale, "Loaded active entry into editor.", "已载入当前生效快照到编辑区。"),
      tone: "ok",
    });
  };

  const handlePublish = async () => {
    setPublishing(true);
    setFeedback(null);
    try {
      const payload: Parameters<typeof api.publishRadar>[0] = { locale };
      if (customExpires.trim()) {
        const parsed = new Date(customExpires);
        if (!Number.isFinite(parsed.getTime())) {
          throw new Error(pick(locale, "Invalid custom expiration date.", "自定义到期时间格式无效。"));
        }
        payload.expiresAtIso = parsed.toISOString();
      } else {
        payload.ttlHours = ttlHours;
      }

      if (mode === "structured") {
        const filled = rows.filter((r) => r.provider.trim() && r.summary.trim());
        if (filled.length === 0) {
          throw new Error(
            pick(locale, "Fill in at least one entry summary.", "请至少填写一条状态说明。"),
          );
        }
        payload.entries = filled.map((r) => ({
          provider: r.provider.trim(),
          confidence: r.confidence,
          summary: r.summary.trim(),
        }));
      } else {
        if (!rawContent.trim()) {
          throw new Error(pick(locale, "Radar content cannot be empty.", "雷达正文不能为空。"));
        }
        payload.content = rawContent.trim();
      }

      const res = await api.publishRadar(payload);
      onRadarUpdated(res.radar);
      setCustomExpires("");
      setFeedback({ text: res.message, tone: "ok" });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : pick(locale, "Publish failed", "发布失败"),
        tone: "error",
      });
    } finally {
      setPublishing(false);
    }
  };

  const handleClear = async (clearMode: "all" | "expired") => {
    if (clearMode === "all" && !confirmClearAll) {
      setConfirmClearAll(true);
      return;
    }
    setClearing(clearMode);
    setConfirmClearAll(false);
    setFeedback(null);
    try {
      const res = await api.clearRadar(clearMode, locale);
      onRadarUpdated(res.radar);
      setFeedback({
        text:
          clearMode === "all"
            ? pick(
                locale,
                `Cleared and archived ${res.archivedCount} radar entry(ies).`,
                `已失效并归档 ${res.archivedCount} 条雷达记录。`,
              )
            : pick(
                locale,
                `Archived ${res.archivedCount} expired radar entry(ies).`,
                `已清理 ${res.archivedCount} 条过期雷达记录。`,
              ),
        tone: res.errors.length > 0 ? "error" : "ok",
      });
    } catch (err) {
      setFeedback({
        text: err instanceof Error ? err.message : pick(locale, "Cleanup failed", "清理失败"),
        tone: "error",
      });
    } finally {
      setClearing(null);
    }
  };

  const isActive = Boolean(radar?.active);
  const remainingText = formatRemaining(radar?.expiresIso ?? null, locale);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-5"
      role="dialog"
      aria-modal="true"
      aria-label={pick(locale, "Quota & Reset Radar", "额度与重置雷达")}
      onClick={onClose}
    >
      <div
        className="flex max-h-[90dvh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-4 py-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)]">
              <Radar className="h-4 w-4 text-[var(--accent)]" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)] sm:text-base">
                  {pick(locale, "Quota & Reset Radar", "额度与重置雷达")}
                </h2>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                    isActive
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                  }`}
                >
                  {isActive ? (
                    <>
                      <CheckCircle2 className="h-3 w-3" />
                      {pick(locale, "Active", "生效中")}
                      {remainingText ? ` · ${remainingText}` : ""}
                    </>
                  ) : radar?.expired ? (
                    <>
                      <AlertTriangle className="h-3 w-3 text-amber-400" />
                      {pick(locale, "Expired · Idle", "已过期 · 常规监测")}
                    </>
                  ) : (
                    pick(locale, "Idle", "常规监测")
                  )}
                </span>
              </div>
              <p className="truncate text-[11px] text-[var(--text-muted)]">
                {pick(
                  locale,
                  "slot:global:quota-radar · TTL fail-closed · local/self-hosted only (no outbound crawler)",
                  "槽位 slot:global:quota-radar · 到期自动失效 · 仅本地/自托管读写（零外网爬虫）",
                )}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={loading}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] cursor-pointer"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={pick(locale, "Close", "关闭")}
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-5">
          {feedback && (
            <div
              className={`rounded-lg border px-3 py-2 text-xs ${
                feedback.tone === "error"
                  ? "border-rose-500/40 bg-rose-500/10 text-rose-300"
                  : "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
              }`}
            >
              {feedback.text}
            </div>
          )}

          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                {pick(locale, "Active Advisory", "当前生效状态")}
              </h3>
              <div className="flex flex-wrap items-center gap-2">
                {isActive && (
                  <button
                    type="button"
                    onClick={loadCurrentIntoForm}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    {pick(locale, "Load into editor", "载入当前内容")}
                  </button>
                )}
                <button
                  type="button"
                  disabled={clearing !== null}
                  onClick={() => void handleClear("expired")}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-2.5 py-1 text-xs text-[var(--text-secondary)] hover:border-[var(--border-strong)] disabled:opacity-50 cursor-pointer"
                >
                  <Eraser className="h-3 w-3" />
                  {pick(locale, "Clean expired", "清理过期")}
                </button>
                <button
                  type="button"
                  disabled={clearing !== null || !radar?.recentItems?.length}
                  onClick={() => void handleClear("all")}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs disabled:opacity-50 cursor-pointer ${
                    confirmClearAll
                      ? "border-rose-500 bg-rose-500/15 font-medium text-rose-300"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:border-rose-500/50"
                  }`}
                >
                  <Trash2 className="h-3 w-3" />
                  {confirmClearAll
                    ? pick(locale, "Click again to clear", "再次点击确认清空")
                    : pick(locale, "Invalidate now", "立即失效清空")}
                </button>
              </div>
            </div>

            {radar?.details && radar.details.length > 0 ? (
              <div className="grid gap-2 sm:grid-cols-3">
                {radar.details.map((d) => (
                  <div key={d.id} className={`rounded-xl border p-3 text-xs ${toneClass(d.tone)}`}>
                    <div className="mb-1 flex items-center justify-between gap-1">
                      <span className="font-semibold">{d.providerLabel}</span>
                      <span className="rounded border border-current/25 px-1.5 py-0.5 text-[10px]">
                        {d.confidence}
                      </span>
                    </div>
                    <p className="leading-relaxed opacity-95">{d.summary}</p>
                  </div>
                ))}
              </div>
            ) : radar?.active ? (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3 text-xs text-[var(--text-secondary)]">
                {radar.active.content}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-2)]/50 p-4 text-center text-xs text-[var(--text-muted)]">
                {pick(
                  locale,
                  "No active quota reset or advisory notes right now. New sessions stay clean until you publish one below.",
                  "当前暂无生效中的额度重置或调用偏好提醒。可在下方快速发布或由外部脚本写入。",
                )}
              </div>
            )}
          </section>

          <section className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] p-3.5 sm:p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                {pick(locale, "Publish / Replace TTL Snapshot", "发布 / 覆盖临时雷达快照")}
              </h3>
              <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMode("structured")}
                  className={`rounded-md px-2.5 py-1 cursor-pointer ${
                    mode === "structured"
                      ? "bg-[var(--bg-surface-2)] font-medium text-[var(--text-primary)]"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  {pick(locale, "Structured", "结构化表单")}
                </button>
                <button
                  type="button"
                  onClick={() => setMode("raw")}
                  className={`rounded-md px-2.5 py-1 cursor-pointer ${
                    mode === "raw"
                      ? "bg-[var(--bg-surface-2)] font-medium text-[var(--text-primary)]"
                      : "text-[var(--text-muted)]"
                  }`}
                >
                  {pick(locale, "Raw text", "自由文本")}
                </button>
              </div>
            </div>

            {mode === "structured" ? (
              <div className="space-y-2">
                {rows.map((row, idx) => (
                  <div key={idx} className="grid gap-2 sm:grid-cols-[110px_124px_1fr]">
                    <input
                      type="text"
                      value={row.provider}
                      onChange={(e) => {
                        const val = e.target.value;
                        setRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, provider: val } : item)),
                        );
                      }}
                      placeholder={pick(locale, "Provider", "供应商")}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <select
                      value={row.confidence}
                      onChange={(e) => {
                        const val = e.target.value;
                        setRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, confidence: val } : item)),
                        );
                      }}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                    >
                      {confidenceOptions.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={row.summary}
                      onChange={(e) => {
                        const val = e.target.value;
                        setRows((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, summary: val } : item)),
                        );
                      }}
                      placeholder={pick(
                        locale,
                        "e.g. Expected reset window; prioritize before expiry",
                        "例如：预计全局重置，截止前优先消耗",
                      )}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            ) : (
              <textarea
                rows={3}
                value={rawContent}
                onChange={(e) => setRawContent(e.target.value)}
                placeholder={pick(
                  locale,
                  "Codex(unverified): expected reset window | Claude(official): 2x bonus active",
                  "Codex(unverified): 预计重置窗口 | Claude(official): 2x 活动加成",
                )}
                className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
              />
            )}

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                <Clock className="h-3.5 w-3.5" />
                {pick(locale, "TTL:", "有效期：")}
              </span>
              {TTL_PRESETS.map((preset) => (
                <button
                  key={preset.hours}
                  type="button"
                  onClick={() => {
                    setTtlHours(preset.hours);
                    setCustomExpires("");
                  }}
                  className={`rounded-md border px-2 py-1 text-[11px] cursor-pointer ${
                    !customExpires && ttlHours === preset.hours
                      ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                  }`}
                >
                  {preset.label}
                </button>
              ))}
              <input
                type="datetime-local"
                value={customExpires}
                onChange={(e) => setCustomExpires(e.target.value)}
                aria-label={pick(locale, "Custom expiration", "自定义到期时间")}
                className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
              />
            </div>

            {previewText && (
              <div className="space-y-1">
                <span className="text-[11px] text-[var(--text-muted)]">
                  {pick(locale, "Next session injection preview:", "下次开新窗注入预览：")}
                </span>
                <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  {previewText}
                </pre>
              </div>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[var(--text-muted)]">
                {radar?.usageSourceEnabled
                  ? pick(locale, "Usage panel source: enabled", "Paseo 使用情况面板源：已开启")
                  : pick(
                      locale,
                      "Usage panel source: off (toggle in plugin settings)",
                      "Paseo 使用情况面板源：默认关闭（可在插件设置开启）",
                    )}
              </span>
              <button
                type="button"
                disabled={publishing}
                onClick={() => void handlePublish()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50 cursor-pointer"
              >
                <Send className="h-3.5 w-3.5" />
                {publishing
                  ? pick(locale, "Publishing...", "发布中...")
                  : pick(locale, "Publish & Replace", "发布并覆盖旧快照")}
              </button>
            </div>
          </section>

          {radar?.recentItems && radar.recentItems.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                {pick(
                  locale,
                  `Recent Slot Entries (${radar.recentItems.length})`,
                  `近期同槽记录（${radar.recentItems.length}）`,
                )}
              </h3>
              <div className="space-y-1.5">
                {radar.recentItems.map((item) => (
                  <div
                    key={item.contentHash}
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2 text-[11px]"
                  >
                    <div className="mb-1 flex flex-wrap items-center gap-2 text-[var(--text-muted)]">
                      <span className="font-mono">#{item.contentHash.slice(0, 8)}</span>
                      {item.isActive ? (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                          {pick(locale, "Active", "生效中")}
                        </span>
                      ) : item.expired ? (
                        <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10px]">
                          {pick(locale, "Expired", "已过期")}
                        </span>
                      ) : null}
                    </div>
                    <p className="break-words text-[var(--text-secondary)]">{item.content}</p>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
