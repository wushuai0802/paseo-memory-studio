import { Bot, BookmarkPlus, CheckCircle2, Clock, Send, Trash2 } from "lucide-react";
import { formatRelativeTime, pick, storeDisplayName } from "../i18n";
import type { BotRosterEntry, TriageDraft, WebLocale } from "../types";

interface DraftsBarProps {
  drafts: TriageDraft[];
  bots: BotRosterEntry[];
  botsEnabled: boolean;
  locale: WebLocale;
  busyDraftId: string | null;
  onDelete: (id: string) => void;
  onSaveAsMemory: (draft: TriageDraft) => void;
  onDispatchDirect: (draft: TriageDraft) => void;
}

export function DraftsBar({
  drafts,
  bots,
  botsEnabled,
  locale,
  busyDraftId,
  onDelete,
  onSaveAsMemory,
  onDispatchDirect,
}: DraftsBarProps) {
  if (drafts.length === 0) {
    return (
      <div className="studio-card p-3 text-xs text-[var(--text-muted)] flex items-center justify-between gap-2">
        <span>
          {pick(
            locale,
            "No staged triage drafts yet. Brain-dump ideas in the Mindmap Hub to save directly or hold for review.",
            "暂无暂存草稿。可在中心导图输入框自由记录想法，先暂存分诊或直接沉淀为正式记忆。",
          )}
        </span>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
          {pick(locale, `Staged Triage Drafts (${drafts.length})`, `待分诊暂存草稿 (${drafts.length})`)}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5">
        {drafts.map((draft) => {
          const busy = busyDraftId === draft.id;
          const canDispatch = botsEnabled && bots.length > 0 && draft.status !== "dispatched";
          return (
            <div
              key={draft.id}
              className="studio-card p-3 flex flex-col justify-between gap-2.5 hover:border-[var(--border-strong)] transition-colors"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-medium">
                      {draft.intent}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--bg-surface-3)] text-[var(--text-secondary)]">
                      {storeDisplayName(draft.store, locale)}
                    </span>
                    {draft.projectSlug && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-400">
                        {draft.projectLabel || draft.projectSlug}
                      </span>
                    )}
                  </div>
                  <span className="text-[var(--text-muted)] flex items-center gap-1 shrink-0">
                    <Clock className="h-3 w-3" />
                    {formatRelativeTime(draft.updatedAtIso, locale)}
                  </span>
                </div>

                <p className="text-xs text-[var(--text-primary)] leading-relaxed line-clamp-3">
                  {draft.text}
                </p>

                {draft.steps.length > 1 && (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    {pick(locale, `${draft.steps.length} split steps`, `已拆解 ${draft.steps.length} 条步骤`)}
                  </p>
                )}

                {draft.status === "dispatched" && (
                  <div className="flex items-center gap-1 text-[11px] text-emerald-400">
                    <CheckCircle2 className="h-3 w-3" />
                    <span>
                      {pick(
                        locale,
                        `Dispatched to ${draft.targetBotName ?? "Bot"}`,
                        `已派发给 ${draft.targetBotName ?? "Bot"}`,
                      )}
                    </span>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-[var(--border-subtle)]">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onSaveAsMemory(draft)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-emerald-500/15 text-emerald-400 hover:bg-emerald-500/25 disabled:opacity-50 cursor-pointer"
                  >
                    <BookmarkPlus className="h-3 w-3" />
                    {pick(locale, "Promote to Memory", "存入正式记忆")}
                  </button>

                  {botsEnabled && (
                    <button
                      type="button"
                      disabled={busy || !canDispatch}
                      onClick={() => onDispatchDirect(draft)}
                      title={
                        canDispatch
                          ? pick(locale, "Dispatch to Bot", "派发给 Bot")
                          : pick(locale, "Configure active bots in Paseo first", "请先启用可用 Bot")
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-[var(--accent-soft)] text-[var(--accent)] hover:opacity-90 disabled:opacity-40 cursor-pointer"
                    >
                      {draft.targetBotName ? <Bot className="h-3 w-3" /> : <Send className="h-3 w-3" />}
                      {pick(locale, "Send", "派发")}
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onDelete(draft.id)}
                  aria-label={pick(locale, "Delete draft", "删除草稿")}
                  className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-rose-500/10 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
