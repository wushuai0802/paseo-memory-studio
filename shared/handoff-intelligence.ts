import { redactSecrets } from "./workspace-map.js";

export const DEFAULT_CRITICAL_TIERS = [80, 88, 93] as const;

export interface PendingDecisionResult {
  isPendingDecision: boolean;
  reason: string | null;
  tailOptionsExcerpt: string | null;
}

export interface SummaryQualityResult {
  ok: boolean;
  score: number;
  issues: string[];
  sectionCount: number;
  hasConcreteAnchors: boolean;
}

/**
 * Truncates Markdown near paragraph or line boundaries and automatically closes
 * any dangling fenced code block so downstream prompts never render broken Markdown.
 */
export function truncateSmartMarkdown(text: string, maxChars: number): string {
  const clean = text.trim();
  if (!clean || clean.length <= maxChars) return clean;
  if (maxChars <= 24) return clean.slice(0, maxChars);

  const budget = maxChars - 16;
  const head = clean.slice(0, budget);
  const paraBreak = head.lastIndexOf("\n\n");
  const lineBreak = head.lastIndexOf("\n");
  let cut = budget;
  if (paraBreak >= Math.floor(budget * 0.55)) {
    cut = paraBreak;
  } else if (lineBreak >= Math.floor(budget * 0.65)) {
    cut = lineBreak;
  }

  let out = head.slice(0, cut).trimEnd();
  const fenceMatches = out.match(/^```/gm);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    out = `${out}\n\`\`\``;
  }
  return `${out}\n…`;
}

function stripMessageWrappers(raw: string): string {
  return raw
    .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "")
    .replace(/<\/?USER_REQUEST>/gi, "")
    .replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "")
    .replace(/\[Memory\s+[^\]]+\]/gi, "")
    .trim();
}

/**
 * Extracts the chain-level initial user request without prompt wrappers or secrets.
 */
export function extractOriginRequest(input: {
  firstUserText?: string | null;
  summaryMarkdown?: string | null;
  fallbackTitle?: string | null;
  maxChars?: number;
}): string {
  const maxChars = input.maxChars ?? 320;
  let raw = "";

  if (input.firstUserText && input.firstUserText.trim()) {
    raw = stripMessageWrappers(input.firstUserText);
  }

  if (!raw && input.summaryMarkdown) {
    const match = /(?:Initial request|原始诉求)\s*[:：]\s*(.+)/i.exec(input.summaryMarkdown);
    if (match?.[1]?.trim()) {
      const candidate = match[1].trim();
      if (!/not visible in recent|未在当前窗口读取到/i.test(candidate)) {
        raw = candidate;
      }
    }
  }

  if (!raw && input.fallbackTitle) {
    raw = input.fallbackTitle.trim();
  }

  const normalized = redactSecrets(raw).text.replace(/\s+/g, " ").trim();
  if (!normalized) return "";
  return normalized.length <= maxChars
    ? normalized
    : `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Strips list bullets, emphasis wrappers, collapses whitespace, and redacts secrets.
 */
export function cleanConstraintText(raw: string, maxLen = 140): string {
  const stripped = raw
    .trim()
    .replace(/^(?:[-*+•]|\d+[.)、])\s+/, "")
    .replace(/^\*\*([^*]+)\*\*\s*[:：]?\s*/, "$1: ")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  const redacted = redactSecrets(stripped).text.trim();
  if (!redacted) return "";
  return redacted.length <= maxLen
    ? redacted
    : `${redacted.slice(0, maxLen - 1).trimEnd()}…`;
}

function normalizeConstraintKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[`'"“”‘’()（）[\]{}【】.,;:!?，。；：！？、·\-—_/\\\s]+/g, "");
}

const STRONG_CONSTRAINT_RE =
  /(?:严禁|禁止|不得|不要|务必|必须|切勿|绝不|红线|不可改动|MUST\s+NOT|DO\s+NOT|NEVER\b|FORBIDDEN|STRICTLY\s+REQUIRED)/i;

/**
 * Extracts redacted hard constraints and redlines from a handoff summary.
 */
export function extractPinnedConstraintsFromSummary(
  summary: string,
  maxItems = 16,
): string[] {
  if (!summary.trim()) return [];
  const results: string[] = [];
  const seen = new Set<string>();

  const pushCandidate = (line: string) => {
    const cleaned = cleanConstraintText(line, 140);
    if (cleaned.length < 6) return;
    if (/^(?:generated via fast extract|本摘要由 fast extract|none|无)$/i.test(cleaned)) return;
    const key = normalizeConstraintKey(cleaned);
    if (!key || seen.has(key)) return;
    seen.add(key);
    results.push(cleaned);
  };

  const lines = summary.split(/\r?\n/);
  let inConstraintsSection = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^#{1,3}\s+/.test(line)) {
      inConstraintsSection =
        /(?:^#{1,3}\s*(?:5[.)、]?\s*)?(?:Constraints|Pitfalls|关键约束|避坑))/i.test(line);
      continue;
    }
    if (!line || line === "---") continue;
    const isBullet = /^(?:[-*+•]|\d+[.)、])\s+/.test(line);
    if (inConstraintsSection && isBullet) {
      pushCandidate(line);
    } else if (isBullet && STRONG_CONSTRAINT_RE.test(line)) {
      pushCandidate(line);
    }
    if (results.length >= maxItems) break;
  }
  return results.slice(0, maxItems);
}

/**
 * Merges pinned constraints with newer incoming constraints prioritized first
 * and semantic punctuation-insensitive deduplication applied.
 */
export function mergePinnedConstraints(
  existing: ReadonlyArray<string>,
  incoming: ReadonlyArray<string>,
  maxItems = 16,
): string[] {
  const merged: string[] = [];
  const seen = new Set<string>();

  for (const raw of [...incoming, ...existing]) {
    const cleaned = cleanConstraintText(raw, 140);
    if (cleaned.length < 4) continue;
    const key = normalizeConstraintKey(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    merged.push(cleaned);
    if (merged.length >= maxItems) break;
  }
  return merged;
}

const ZH_DECISION_RE =
  /(?:请确认|请拍板|请告知|请选择|你倾向|您倾向|是否授权|是否继续|是否需要|哪一种|哪个方案|选哪[个项种]|确认后我|回复确认)/;
const EN_DECISION_RE =
  /\b(?:please\s+confirm|which\s+option|would\s+you\s+like|do\s+you\s+want\s+me\s+to|should\s+i\s+proceed|waiting\s+for\s+your|let\s+me\s+know\s+which|reply\s+to\s+confirm|confirm\s+whether)\b/i;

function stripCodeAndUrls(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/https?:\/\/[^\s)>\]"'`]+/gi, "URL");
}

function buildTailOptionsExcerpt(rawText: string, maxChars = 800): string {
  const lines = rawText.split(/\r?\n/);
  // Prefer capturing from the nearest option header/list start near the tail.
  let startIdx = Math.max(0, lines.length - 18);
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 30); i -= 1) {
    const trimmed = lines[i].trim();
    if (/^(?:#{2,4}\s*.*(?:选项|方案|options?|choice|confirm|确认|拍板)|[-*+]\s*\*\*方案|\d+[.)、]\s*(?:\*\*)?(?:方案|Option))/i.test(trimmed)) {
      startIdx = i;
      break;
    }
  }
  const slice = lines.slice(startIdx).join("\n").trim();
  const redacted = redactSecrets(slice || rawText).text.trim();
  if (redacted.length <= maxChars) return redacted;
  // Preserve the tail (final options and question) when truncating.
  const kept = redacted.slice(-(maxChars - 2)).trimStart();
  const firstBreak = kept.indexOf("\n");
  const cleanTail = firstBreak >= 0 && firstBreak < 120 ? kept.slice(firstBreak + 1) : kept;
  return `…\n${cleanTail}`;
}

/**
 * Detects whether the last assistant reply is waiting on a user decision/confirmation.
 * Strips fenced code blocks, inline code, and URLs first to prevent false positives on `?`.
 */
export function detectPendingUserDecision(
  lastAssistantText: string | null | undefined,
): PendingDecisionResult {
  const raw = (lastAssistantText ?? "").trim();
  if (!raw) {
    return { isPendingDecision: false, reason: null, tailOptionsExcerpt: null };
  }

  const sanitized = stripCodeAndUrls(raw);
  const nonEmptyLines = sanitized
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (nonEmptyLines.length === 0) {
    return { isPendingDecision: false, reason: null, tailOptionsExcerpt: null };
  }

  const last8 = nonEmptyLines.slice(-8).join("\n");
  const last3 = nonEmptyLines.slice(-3);

  const zhHit = ZH_DECISION_RE.exec(last8);
  if (zhHit) {
    return {
      isPendingDecision: true,
      reason: `Matched decision prompt: "${zhHit[0]}"`,
      tailOptionsExcerpt: buildTailOptionsExcerpt(raw, 800),
    };
  }

  const enHit = EN_DECISION_RE.exec(last8);
  if (enHit) {
    return {
      isPendingDecision: true,
      reason: `Matched decision prompt: "${enHit[0]}"`,
      tailOptionsExcerpt: buildTailOptionsExcerpt(raw, 800),
    };
  }

  const questionLine = last3.find((line) => {
    if (!/[?？]/.test(line)) return false;
    // Avoid matching standalone bold status labels that merely contain a parenthetical note.
    if (/^\*\*[^*]+\*\*\s*$/.test(line)) return false;
    return true;
  });
  if (questionLine) {
    return {
      isPendingDecision: true,
      reason: "Trailing question awaiting user answer",
      tailOptionsExcerpt: buildTailOptionsExcerpt(raw, 800),
    };
  }

  return { isPendingDecision: false, reason: null, tailOptionsExcerpt: null };
}

const TEMPLATE_PLACEHOLDER_PATTERNS = [
  /Core objective and current milestone/i,
  /Landed changes, exact file paths, and configuration updates/i,
  /The exact first concrete step to run upon handoff/i,
  /本次任务核心目标与当前阶段/,
  /已落地改动、关键文件绝对路径及配置变更/,
  /新会话接手后应立即执行的第一个具体步骤/,
];

/**
 * Scores a refined handoff summary for completeness and factual grounding.
 */
export function evaluateSummaryQuality(
  summary: string,
  options?: { expectConcreteAnchors?: boolean },
): SummaryQualityResult {
  const clean = summary.trim();
  const issues: string[] = [];
  let score = 100;

  if (clean.length < 120) {
    issues.push(`Summary too short (${clean.length} chars; minimum 120)`);
    score -= 50;
  }

  const sectionMatches = clean.match(
    /^#{1,3}\s*(?:[1-6][.)、]?\s*)?(?:Goal|Completed|Verified|Remaining|Constraints|Next Step|目标|已完成|真实验证|未完成|关键约束|新会话第一步)/gim,
  );
  const sectionCount = sectionMatches ? sectionMatches.length : 0;
  if (sectionCount < 4) {
    issues.push(`Only ${sectionCount} structured sections detected (expected at least 4 of 6)`);
    score -= 30;
  }

  for (const re of TEMPLATE_PLACEHOLDER_PATTERNS) {
    if (re.test(clean)) {
      issues.push("Contains unedited template placeholder text");
      score -= 40;
      break;
    }
  }

  const hasPathAnchor =
    /(?:[A-Za-z]:[\\/][^\s`]+|\/(?:[\w.-]+\/)+[\w.-]+|[\w.-]+\.(?:ts|tsx|js|mjs|cjs|json|md|py|go|rs|ps1|sh|yaml|yml))/.test(
      clean,
    );
  const hasCodeOrCmdAnchor = /`[^`\n]{2,}`/.test(clean);
  const hasIdOrMetricAnchor =
    /(?:#\d{2,}|\b[0-9a-f]{7,40}\b|exit[=:\s]*\d+|\b\d+\s*\/\s*\d+\s*(?:pass|passed|tests?)\b|\b\d+\s+(?:pass(?:ed)?|fail(?:ed)?|tests?)\b)/i.test(
      clean,
    );
  const hasConcreteAnchors = hasPathAnchor || hasCodeOrCmdAnchor || hasIdOrMetricAnchor;

  if (options?.expectConcreteAnchors && !hasConcreteAnchors) {
    issues.push("Missing concrete file paths, commands, commit hashes, or verification anchors");
    score -= 25;
  }

  const boundedScore = Math.max(0, Math.min(100, score));
  const ok = issues.length === 0;
  return {
    ok,
    score: boundedScore,
    issues,
    sectionCount,
    hasConcreteAnchors,
  };
}

/**
 * Normalizes critical percentage tiers into a sorted unique list within [35, 99],
 * always including the configured base critical percentage.
 */
export function normalizeCriticalTiers(
  raw?: ReadonlyArray<number> | null,
  baseCriticalPct = 80,
): number[] {
  const set = new Set<number>();
  if (Number.isFinite(baseCriticalPct)) {
    const clampedBase = Math.max(35, Math.min(99, Math.round(baseCriticalPct)));
    set.add(clampedBase);
  }
  const source = raw && raw.length > 0 ? raw : DEFAULT_CRITICAL_TIERS;
  for (const val of source) {
    if (!Number.isFinite(val)) continue;
    const rounded = Math.round(val);
    if (rounded >= 35 && rounded <= 99) {
      set.add(rounded);
    }
  }
  return [...set].sort((a, b) => a - b);
}

/**
 * Returns the highest configured critical tier reached by contextPct, or null if below all tiers.
 */
export function resolveCrossedCriticalTier(
  contextPct: number,
  tiers: ReadonlyArray<number>,
): number | null {
  if (!Number.isFinite(contextPct) || contextPct <= 0 || tiers.length === 0) {
    return null;
  }
  let highest: number | null = null;
  for (const tier of tiers) {
    if (contextPct >= tier && (highest === null || tier > highest)) {
      highest = tier;
    }
  }
  return highest;
}

export const MAX_ROLE_CHARTER_CHARS = 2400;

/**
 * Truncates multiline Markdown while preserving line breaks, paragraph structure,
 * and balanced inline code, bold wrappers, and fenced code blocks.
 */
export function truncateMultilineMarkdown(
  raw: string,
  maxChars = MAX_ROLE_CHARTER_CHARS,
): string {
  const text = String(raw || "")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const limit = Math.max(80, Number(maxChars) || MAX_ROLE_CHARTER_CHARS);
  if (!text || text.length <= limit) return text;

  const hard = text.slice(0, limit);
  const floor = Math.floor(limit * 0.55);
  let cut = -1;
  for (const sep of ["\n", "。", "！", "？", "；", ";"]) {
    const idx = hard.lastIndexOf(sep);
    if (idx >= floor) {
      cut = sep === "\n" ? idx : idx + 1;
      break;
    }
  }
  let out = (cut >= floor ? hard.slice(0, cut) : hard).trimEnd();
  const fenceMatches = out.match(/^```/gm);
  if (fenceMatches && fenceMatches.length % 2 === 1) {
    out = `${out}\n\`\`\``;
  }
  if ((out.match(/`/g) || []).length % 2 === 1) {
    const lastTick = out.lastIndexOf("`");
    if (lastTick > Math.floor(out.length * 0.5)) {
      out = out.slice(0, lastTick).trimEnd();
    }
  }
  if ((out.match(/\*\*/g) || []).length % 2 === 1) {
    const lastBold = out.lastIndexOf("**");
    if (lastBold > Math.floor(out.length * 0.5)) {
      out = out.slice(0, lastBold).trimEnd();
    }
  }
  return `${out}\n…`;
}

/**
 * Extracts a multiline, redacted user request without prompt wrappers.
 */
export function extractMultilineUserRequest(
  raw: string | null | undefined,
  maxChars = MAX_ROLE_CHARTER_CHARS,
): string {
  if (!raw || !raw.trim()) return "";
  const stripped = stripMessageWrappers(raw);
  if (!stripped) return "";
  const redacted = redactSecrets(stripped).text;
  return truncateMultilineMarkdown(redacted, maxChars);
}

const ROLE_IDENTITY_SIGNAL_RE =
  /(?:你是|你现在担任|你的角色|严格锁定角色|专属.*(?:对话|维护|会话)|长期专属|角色设定|代理职责|身份设定|系统设定|You are\b|Your role is\b|Act as\b|long-term maintainer\b)/i;
const ROLE_CONSTRAINT_SIGNAL_RE =
  /(?:硬约束|红线|职责|规则|严禁|禁止|必须|只能|不得|channel=|constraints?|rules?|must\b|never\b|strictly\b)/i;

/**
 * Detects whether a root user message reads like a persistent role charter or maintenance mandate.
 */
export function looksLikeRoleCharter(text: string | null | undefined): boolean {
  const s = (text ?? "").trim();
  if (s.length < 40) return false;
  return ROLE_IDENTITY_SIGNAL_RE.test(s) && ROLE_CONSTRAINT_SIGNAL_RE.test(s);
}

const ONE_SHOT_INIT_RE =
  /只用一行.*回复确认.*不要调用任何工具|reply\s+(?:strictly\s+)?with\s+(?:a\s+)?one[- ]line.*do not call any tool/i;
const CHARTER_CONSTRAINT_LINE_RE =
  /(?:硬约束|严禁|禁止|必须|只能|不得|红线|切勿|channel=|never\b|must\b|strictly\b|do not\b)/i;

/**
 * Extracts durable hard-constraint bullets from a multiline role charter,
 * skipping one-shot initialization confirmation directives.
 */
export function extractCharterConstraints(
  roleCharter: string | null | undefined,
  maxItems = 6,
): string[] {
  const raw = (roleCharter ?? "").trim();
  if (!raw) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || !/^(?:\d+[.)、]|[-*•])\s+/.test(t)) continue;
    const body = t.replace(/^(?:\d+[.)、]|[-*•])\s+/, "").trim();
    if (body.length < 10 || ONE_SHOT_INIT_RE.test(body)) continue;
    if (!CHARTER_CONSTRAINT_LINE_RE.test(body)) continue;
    const cleaned = cleanConstraintText(body, 200);
    if (!cleaned) continue;
    const key = normalizeConstraintKey(cleaned);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}
