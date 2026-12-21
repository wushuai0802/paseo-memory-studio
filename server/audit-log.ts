import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { redactSecrets } from "../shared/workspace-map.js";
import { resolvePluginDataDir } from "./usage-probe.js";

export type AuditAction =
  | "inject"
  | "store"
  | "update"
  | "archive"
  | "note-toggle"
  | "promote"
  | "handoff"
  | "blocked-sensitive-path"
  | "blocked-secret"
  | "low-signal-drop"
  | "auth-login"
  | "auth-failed"
  | "auth-token-rotated";

export interface AuditEntry {
  ts: string;
  source: string;
  action: AuditAction | string;
  store: string | null;
  projectSlug: string | null;
  host: string;
  status: "ok" | "blocked" | "skipped" | "error";
  detail: string;
}

const MAX_DETAIL_CHARS = 160;
const MAX_AUDIT_BYTES = 512 * 1024;
const KEEP_AUDIT_LINES = 400;

export function getAuditLogPath(): string {
  return join(resolvePluginDataDir(), "audit.jsonl");
}

function sanitizeDetail(raw: string): string {
  const scrubbed = redactSecrets(raw).text.replace(/\s+/g, " ").trim();
  if (scrubbed.length <= MAX_DETAIL_CHARS) return scrubbed;
  return `${scrubbed.slice(0, MAX_DETAIL_CHARS - 1).trimEnd()}…`;
}

/**
 * Appends a redacted, bounded audit event to plugin-data audit.jsonl.
 * Never throws so auditing never breaks core plugin or hook operations.
 */
export function appendAuditEvent(
  input: {
    source: string;
    action: AuditAction | string;
    store?: string | null;
    projectSlug?: string | null;
    host?: string;
    status?: "ok" | "blocked" | "skipped" | "error";
    detail: string;
    ts?: string;
  },
  auditFilePath?: string,
): void {
  try {
    const file = auditFilePath || getAuditLogPath();
    mkdirSync(dirname(file), { recursive: true });
    const entry: AuditEntry = {
      ts: input.ts || new Date().toISOString(),
      source: input.source,
      action: input.action,
      store: input.store ?? null,
      projectSlug: input.projectSlug ?? null,
      host: input.host || hostname(),
      status: input.status || "ok",
      detail: sanitizeDetail(input.detail),
    };
    appendFileSync(file, `${JSON.stringify(entry)}\n`, "utf8");

    const stat = statSync(file);
    if (stat.size > MAX_AUDIT_BYTES) {
      const lines = readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
      if (lines.length > KEEP_AUDIT_LINES) {
        writeFileSync(file, `${lines.slice(-KEEP_AUDIT_LINES).join("\n")}\n`, "utf8");
      }
    }
  } catch {
    // ignore audit IO failures
  }
}

export function readAuditEvents(options?: {
  limit?: number;
  source?: string;
  action?: string;
  auditFilePath?: string;
}): AuditEntry[] {
  const file = options?.auditFilePath || getAuditLogPath();
  if (!existsSync(file)) return [];
  try {
    const raw = readFileSync(file, "utf8");
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const parsed: AuditEntry[] = [];
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const row = JSON.parse(lines[i]) as Partial<AuditEntry>;
        if (!row || typeof row.ts !== "string" || typeof row.action !== "string") continue;
        if (options?.source && options.source !== "all" && row.source !== options.source) continue;
        if (options?.action && options.action !== "all" && row.action !== options.action) continue;
        parsed.push({
          ts: row.ts,
          source: typeof row.source === "string" ? row.source : "unknown",
          action: row.action,
          store: typeof row.store === "string" ? row.store : null,
          projectSlug: typeof row.projectSlug === "string" ? row.projectSlug : null,
          host: typeof row.host === "string" ? row.host : "",
          status:
            row.status === "blocked" ||
            row.status === "skipped" ||
            row.status === "error" ||
            row.status === "ok"
              ? row.status
              : "ok",
          detail: typeof row.detail === "string" ? row.detail : "",
        });
        const max = Math.min(Math.max(options?.limit ?? 50, 1), 200);
        if (parsed.length >= max) break;
      } catch {
        continue;
      }
    }
    return parsed;
  } catch {
    return [];
  }
}
