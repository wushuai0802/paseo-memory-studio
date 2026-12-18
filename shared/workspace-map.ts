import {
  DEFAULT_PROJECT_REGISTRY,
  type MemoryProjectRegistry,
  type ProjectRegistryEntry,
} from "./project-registry.js";

export const BUILTIN_WRITABLE_STORES = ["default", "work", "personal", "global"] as const;
export const BUILTIN_QUERY_STORES = ["all", ...BUILTIN_WRITABLE_STORES] as const;

export type BuiltinWritableStore = (typeof BUILTIN_WRITABLE_STORES)[number];
export type BuiltinQueryStore = (typeof BUILTIN_QUERY_STORES)[number];
export type WritableStore = string;
export type MemoryStore = "all" | string;

const STORE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

export function isValidWritableStore(raw: string | null | undefined): boolean {
  const cleaned = (raw ?? "").trim().toLowerCase();
  return cleaned !== "all" && STORE_NAME_RE.test(cleaned);
}

export function isValidQueryStore(raw: string | null | undefined): boolean {
  const cleaned = (raw ?? "").trim().toLowerCase();
  return cleaned === "all" || STORE_NAME_RE.test(cleaned);
}

export function normalizeWritableStore(
  raw: string | null | undefined,
  fallback = "default",
): string {
  const cleaned = (raw ?? "").trim().toLowerCase();
  return isValidWritableStore(cleaned) ? cleaned : fallback;
}

export function normalizeQueryStore(raw: string | null | undefined, fallback = "all"): string {
  const cleaned = (raw ?? "").trim().toLowerCase();
  return isValidQueryStore(cleaned) ? cleaned : fallback;
}

export interface WorkspaceMemoryScope {
  store: WritableStore;
  projectSlug: string;
  projectTag: string;
  legacyTags: string[];
  slotPrefix: string;
  label: string;
  sensitiveBlocked: boolean;
  sensitiveReason: string | null;
  matchedRule: string;
}

export function canonicalProjectSlug(rawName: string | null | undefined): string {
  const cleaned = (rawName ?? "").trim();
  if (!cleaned) return "workspace";
  const lower = cleaned.toLowerCase();
  const slug = lower
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9\u4e00-\u9fff-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "workspace";
}

function splitPathSegments(cwd: string): string[] {
  return cwd
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && !/^[a-zA-Z]:$/.test(segment));
}

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesSensitivePattern(probe: string, pattern: string): boolean {
  const normalizedPat = pattern.trim().toLowerCase();
  if (!normalizedPat) return false;
  if (!normalizedPat.includes("*")) {
    return probe.includes(normalizedPat);
  }
  const regexSource = normalizedPat
    .split("*")
    .map((part) => escapeRegex(part))
    .join("[^/]+");
  return new RegExp(regexSource, "i").test(probe);
}

/**
 * Checks whether a workspace path hits the fail-closed sensitive directory blocklist.
 */
export function detectSensitiveWorkspacePath(
  cwd: string | null | undefined,
  registry: MemoryProjectRegistry = DEFAULT_PROJECT_REGISTRY,
): { blocked: boolean; matchedPattern: string | null } {
  const raw = (cwd ?? "").trim();
  if (!raw) return { blocked: false, matchedPattern: null };
  const probe = `${raw.replace(/\\/g, "/").toLowerCase().replace(/\/+$/, "")}/`;
  for (const pat of registry.sensitivePathPatterns) {
    if (matchesSensitivePattern(probe, pat)) {
      return { blocked: true, matchedPattern: pat };
    }
  }
  return { blocked: false, matchedPattern: null };
}

function matchRegistryProject(
  normalizedCwd: string,
  registry: MemoryProjectRegistry,
): { entry: ProjectRegistryEntry; matchedPattern: string } | null {
  const lowerCwd = normalizedCwd.toLowerCase();
  let best: { entry: ProjectRegistryEntry; matchedPattern: string; score: number } | null = null;

  for (const entry of registry.projects) {
    for (const rawPattern of entry.pathPatterns) {
      const pat = rawPattern.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      if (!pat) continue;
      if (lowerCwd === pat || lowerCwd.startsWith(`${pat}/`)) {
        if (!best || pat.length > best.score) {
          best = { entry, matchedPattern: rawPattern, score: pat.length };
        }
      }
    }
  }

  return best ? { entry: best.entry, matchedPattern: best.matchedPattern } : null;
}

/**
 * Maps a workspace directory to its memory store, project slug,
 * tag conventions, handoff slot prefix, and sensitive-path circuit breaker status.
 */
export function resolveWorkspaceMemoryScope(
  cwd: string | null | undefined,
  registry: MemoryProjectRegistry = DEFAULT_PROJECT_REGISTRY,
): WorkspaceMemoryScope {
  const raw = (cwd ?? "").trim();
  if (!raw) {
    return {
      store: "global",
      projectSlug: "global",
      projectTag: "project:global",
      legacyTags: ["global"],
      slotPrefix: "slot:global:",
      label: "Global",
      sensitiveBlocked: false,
      sensitiveReason: null,
      matchedRule: "empty-cwd-global",
    };
  }

  const sensitiveHit = detectSensitiveWorkspacePath(raw, registry);
  if (sensitiveHit.blocked) {
    return {
      store: "default",
      projectSlug: "protected",
      projectTag: "project:protected",
      legacyTags: [],
      slotPrefix: "slot:protected:",
      label: "Protected Directory",
      sensitiveBlocked: true,
      sensitiveReason: `Sensitive path rule matched: ${sensitiveHit.matchedPattern}`,
      matchedRule: `sensitive:${sensitiveHit.matchedPattern}`,
    };
  }

  const normalized = raw.replace(/\\/g, "/").replace(/\/+$/, "");
  const regMatch = matchRegistryProject(normalized, registry);
  if (regMatch) {
    const { entry, matchedPattern } = regMatch;
    return {
      store: normalizeWritableStore(entry.store),
      projectSlug: entry.projectSlug,
      projectTag: `project:${entry.projectSlug}`,
      legacyTags: Array.from(new Set([entry.projectSlug, ...entry.legacyTags])),
      slotPrefix: entry.slotPrefix,
      label: entry.label,
      sensitiveBlocked: false,
      sensitiveReason: null,
      matchedRule: `registry:${entry.projectSlug} (${matchedPattern})`,
    };
  }

  const segments = splitPathSegments(normalized);
  const baseName = segments[segments.length - 1] ?? "workspace";
  const projectSlug = canonicalProjectSlug(baseName);
  const legacyTags = Array.from(new Set([projectSlug, baseName]));

  return {
    store: "default",
    projectSlug,
    projectTag: `project:${projectSlug}`,
    legacyTags,
    slotPrefix: `slot:${projectSlug}:`,
    label: baseName,
    sensitiveBlocked: false,
    sensitiveReason: null,
    matchedRule: "fallback:default",
  };
}

const SECRET_RULES: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: "API key prefix (sk-)", pattern: /\bsk-[A-Za-z0-9_-]{16,}/ },
  { label: "Bearer token", pattern: /\bBearer\s+[A-Za-z0-9._~+/-]{16,}/i },
  { label: "MCP_API_KEY assignment", pattern: /\bMCP_API_KEY\s*[:=]/i },
  {
    label: "Provider API credential assignment",
    pattern: /\b(?:ANTHROPIC_(?:API_KEY|AUTH_TOKEN)|OPENAI_API_KEY)\s*[:=]/i,
  },
  { label: "Private key block", pattern: /-----BEGIN\s+(?:[A-Z0-9]+\s+)?PRIVATE KEY-----/ },
  { label: "GitHub token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { label: "GitHub fine-grained PAT", pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { label: "Tavily API key", pattern: /\btvly-[A-Za-z0-9_-]{16,}/ },
  { label: "xAI API key", pattern: /\bxai-[A-Za-z0-9_-]{16,}/ },
  { label: "Bot token", pattern: /\b\d{8,11}:[A-Za-z0-9_-]{30,}\b/ },
  {
    label: "Plaintext password literal",
    pattern: /\b(?:password|passwd|db_pass|secret_key)\s*[:=]\s*["']?(?!<|\$|\{|\[REDACTED)[^\s"'`\r\n]{6,}/i,
  },
  { label: "URL embedded credentials", pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:[^@\s/]+@/i },
  { label: "Cookie header", pattern: /\b(?:Set-)?Cookie\s*[:=]\s*[^\r\n]{8,}/i },
];

/**
 * Checks user-submitted text before storing to memory to prevent secret leakage.
 */
export function detectSecretPattern(text: string): string | null {
  for (const rule of SECRET_RULES) {
    if (rule.pattern.test(text)) {
      return rule.label;
    }
  }
  return null;
}

/**
 * Redacts common credential, token, private key, cookie, and URL password patterns
 * from text before writing to memory storage, local archives, or audit logs.
 */
export function redactSecrets(input: string): { text: string; redactedCount: number } {
  let out = input;
  let redactedCount = 0;

  const replaceAll = (regex: RegExp, replacer: string | ((...args: string[]) => string)) => {
    out = out.replace(regex, (...args) => {
      redactedCount += 1;
      return typeof replacer === "function" ? replacer(...args) : replacer;
    });
  };

  replaceAll(
    /-----BEGIN\s+(?:[A-Z0-9]+\s+)?PRIVATE KEY-----[\s\S]*?-----END\s+(?:[A-Z0-9]+\s+)?PRIVATE KEY-----/g,
    "[REDACTED:private-key]",
  );
  replaceAll(/-----BEGIN\s+(?:[A-Z0-9]+\s+)?PRIVATE KEY-----/g, "[REDACTED:private-key]");
  replaceAll(/\bBearer\s+[A-Za-z0-9._~+/-]{16,}/gi, "Bearer [REDACTED:token]");
  replaceAll(/\bsk-[A-Za-z0-9_-]{16,}/g, "[REDACTED:api-key]");
  replaceAll(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "[REDACTED:github-pat]");
  replaceAll(/\bgh[pousr]_[A-Za-z0-9]{20,}/g, "[REDACTED:github-token]");
  replaceAll(/\btvly-[A-Za-z0-9_-]{16,}/g, "[REDACTED:tavily-key]");
  replaceAll(/\bxai-[A-Za-z0-9_-]{16,}/g, "[REDACTED:xai-key]");
  replaceAll(/\b\d{8,11}:[A-Za-z0-9_-]{30,}\b/g, "[REDACTED:bot-token]");
  replaceAll(
    /\b(?:MCP_API_KEY|ANTHROPIC_(?:API_KEY|AUTH_TOKEN)|OPENAI_API_KEY)\s*[:=](?:\s*["']?[^\s"'\r\n]+["']?)?/gi,
    "[REDACTED:env-secret]",
  );
  replaceAll(
    /\b(?:password|passwd|db_pass|secret_key)\s*[:=]\s*["']?(?!<|\$|\{|\[REDACTED)[^\s"'`\r\n]{6,}["']?/gi,
    "[REDACTED-PASSWORD]",
  );
  replaceAll(
    /\b([a-z][a-z0-9+.-]*:\/\/)([^:\s/@]+):([^@\s/]+)@/gi,
    (_m, proto: string) => `${proto}[REDACTED-URL-AUTH]@`,
  );
  replaceAll(/\b(?:Set-)?Cookie\s*[:=]\s*[^\r\n]{8,}/gi, "[REDACTED:cookie]");

  return { text: out, redactedCount };
}
