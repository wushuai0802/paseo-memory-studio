import { BookOpen, Bot, HelpCircle, Send, Sparkles, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { api } from "../api";
import { pick } from "../i18n";
import type { GlossaryTopic, GuideAnswerResult, WebLocale } from "../types";

interface PlainGuideDrawerProps {
  open: boolean;
  onClose: () => void;
  locale: WebLocale;
  topics: GlossaryTopic[];
  totalMemories: number | null;
}

export function PlainGuideDrawer({
  open,
  onClose,
  locale,
  topics,
  totalMemories,
}: PlainGuideDrawerProps) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<GuideAnswerResult | null>(null);
  const [loading, setLoading] = useState(false);

  async function askTopic(params: { question?: string; topicId?: string }) {
    setLoading(true);
    try {
      const res = await api.askGuide({
        ...params,
        totalMemories: totalMemories ?? undefined,
        locale,
      });
      setAnswer(res);
    } catch {
      // ignore transient network failure
    } finally {
      setLoading(false);
    }
  }

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-[2px]">
          <button
            type="button"
            aria-label="Close drawer"
            onClick={onClose}
            className="flex-1 h-full cursor-default"
          />
          <motion.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 360, damping: 34 }}
            className="w-full max-w-md h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] flex flex-col shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-center gap-2">
                <BookOpen className="h-4 w-4 text-[var(--accent)]" />
                <h2 className="text-sm font-semibold">
                  {pick(locale, "Plain-Language Studio Guide", "白话说明与零 Token 问答")}
                </h2>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-surface-2)] cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!question.trim()) return;
                  void askTopic({ question: question.trim() });
                }}
                className="flex gap-2"
              >
                <input
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder={pick(
                    locale,
                    "Ask about stores, secret fuse, relay handoff...",
                    "提问：存储域区别、防泄漏熔断、跨窗接力怎么用...",
                  )}
                  className="studio-input flex-1 px-3 py-2 text-xs"
                />
                <button
                  type="submit"
                  disabled={loading || !question.trim()}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-medium bg-[var(--accent)] text-slate-950 disabled:opacity-50 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  {pick(locale, "Ask", "提问")}
                </button>
              </form>

              <div className="flex flex-wrap gap-1.5">
                {topics.map((topic) => (
                  <button
                    key={topic.id}
                    type="button"
                    onClick={() => void askTopic({ topicId: topic.id })}
                    className={`text-xs px-2.5 py-1 rounded-full border transition-colors cursor-pointer ${
                      answer?.matchedTopicId === topic.id
                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                        : "border-[var(--border-subtle)] bg-[var(--bg-surface-2)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    {topic.plainName}
                  </button>
                ))}
              </div>

              {answer && (
                <div className="studio-card p-3.5 space-y-3 border-[var(--border-strong)]">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent)]">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>{answer.plainName}</span>
                  </div>
                  <p className="text-xs text-[var(--text-primary)] leading-relaxed">{answer.answer}</p>
                  {answer.example && (
                    <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-2.5 text-[11px] text-[var(--text-secondary)] leading-relaxed">
                      {answer.example}
                    </div>
                  )}
                  {answer.followUps.length > 0 && (
                    <div className="space-y-2 pt-1">
                      {answer.followUps.map((f, idx) => (
                        <div key={idx} className="text-[11px] space-y-0.5">
                          <div className="font-medium text-[var(--text-primary)] flex items-center gap-1">
                            <HelpCircle className="h-3 w-3 text-[var(--accent)] shrink-0" />
                            <span>{f.q}</span>
                          </div>
                          <p className="text-[var(--text-secondary)] pl-4">{f.a}</p>
                        </div>
                      ))}
                    </div>
                  )}
                  {answer.suggestedBot && (
                    <div className="flex items-center gap-2 text-[11px] text-emerald-400 pt-1">
                      <Bot className="h-3.5 w-3.5" />
                      <span>
                        {pick(
                          locale,
                          `Suggested bot: ${answer.suggestedBot.name}`,
                          `建议联动 Bot：${answer.suggestedBot.name}`,
                        )}
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div className="space-y-2.5 pt-2">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                  {pick(locale, "Core Concepts", "核心概念一览")}
                </h3>
                {topics.map((topic) => (
                  <div key={topic.id} className="studio-card p-3 space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">
                        {topic.plainName}
                      </span>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-surface-3)] text-[var(--text-muted)]">
                        0 Token
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {topic.oneLiner}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
