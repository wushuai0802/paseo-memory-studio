import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

export const WEB_CONSOLE_TOKEN_FILENAME = "web-console-token.json";
export const SESSION_COOKIE_NAME = "ms_session";
export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_SESSIONS = 128;
const DEFAULT_MAX_TRACKED_CLIENTS = 512;
const DEFAULT_MAX_FAILED_ATTEMPTS = 5;
const DEFAULT_FAILURE_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_BLOCK_DURATION_MS = 5 * 60 * 1000;
const MIN_TOKEN_LENGTH = 32;

export interface WebAccessTokenRecord {
  version: 1;
  token: string;
  createdAtIso: string;
}

export interface RateLimitCheckResult {
  limited: boolean;
  retryAfterSec: number;
}

interface SessionEntry {
  tokenDigest: string;
  createdAt: number;
  expiresAt: number;
}

interface FailureTrackerEntry {
  count: number;
  windowStart: number;
  blockedUntil: number;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Generates a cryptographically strong 256-bit hex access token.
 */
export function generateAccessToken(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Constant-time secret comparison with explicit UTF-8 byte-length guard
 * so mismatched lengths never throw RangeError in crypto.timingSafeEqual.
 */
export function safeEqualSecret(candidate: string, expected: string): boolean {
  if (typeof candidate !== "string" || typeof expected !== "string") {
    return false;
  }
  if (!candidate || !expected) {
    return false;
  }
  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

export function maskAccessToken(token: string): string {
  const clean = token.trim();
  if (clean.length <= 12) return "****";
  return `${clean.slice(0, 6)}...${clean.slice(-4)}`;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader || typeof cookieHeader !== "string") return out;
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const rawVal = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

export function extractBearerToken(
  authHeader: string | string[] | undefined,
): string | null {
  const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (typeof raw !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export function buildSessionSetCookie(sessionId: string, maxAgeSec: number): string {
  const clamped = Math.max(0, Math.floor(maxAgeSec));
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${clamped}`;
}

export function buildClearSessionCookie(): string {
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

export function getWebAccessTokenPath(dataDir: string): string {
  return join(dataDir, WEB_CONSOLE_TOKEN_FILENAME);
}

function writeTokenFileAtomic(filePath: string, record: WebAccessTokenRecord): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp-${process.pid}-${randomBytes(4).toString("hex")}`;
  const payload = `${JSON.stringify(record, null, 2)}\n`;
  try {
    writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
    try {
      chmodSync(tmpPath, 0o600);
    } catch {
      // Ignore chmod errors on filesystems without POSIX modes
    }
    renameSync(tmpPath, filePath);
    try {
      chmodSync(filePath, 0o600);
    } catch {
      // Ignore chmod errors on filesystems without POSIX modes
    }
  } catch (err) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

export function loadOrCreateWebAccessToken(dataDir: string): WebAccessTokenRecord {
  const filePath = getWebAccessTokenPath(dataDir);
  if (existsSync(filePath)) {
    try {
      const raw = readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as Partial<WebAccessTokenRecord>;
      const token = typeof parsed?.token === "string" ? parsed.token.trim() : "";
      if (token.length >= MIN_TOKEN_LENGTH) {
        const createdAtIso =
          typeof parsed?.createdAtIso === "string" && parsed.createdAtIso.trim()
            ? parsed.createdAtIso
            : new Date().toISOString();
        return { version: 1, token, createdAtIso };
      }
    } catch {
      // Regenerate below if the persisted token file is unreadable or corrupt
    }
  }
  const fresh: WebAccessTokenRecord = {
    version: 1,
    token: generateAccessToken(),
    createdAtIso: new Date().toISOString(),
  };
  writeTokenFileAtomic(filePath, fresh);
  return fresh;
}

export function rotateWebAccessTokenFile(dataDir: string): WebAccessTokenRecord {
  const filePath = getWebAccessTokenPath(dataDir);
  const fresh: WebAccessTokenRecord = {
    version: 1,
    token: generateAccessToken(),
    createdAtIso: new Date().toISOString(),
  };
  writeTokenFileAtomic(filePath, fresh);
  return fresh;
}

export class WebAuthManager {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly failures = new Map<string, FailureTrackerEntry>();
  private readonly maxFailedAttempts: number;
  private readonly failureWindowMs: number;
  private readonly blockDurationMs: number;
  private readonly sessionTtlMs: number;
  private readonly maxSessions: number;
  private readonly maxTrackedClients: number;
  private readonly now: () => number;

  constructor(options?: {
    maxFailedAttempts?: number;
    failureWindowMs?: number;
    blockDurationMs?: number;
    sessionTtlMs?: number;
    maxSessions?: number;
    maxTrackedClients?: number;
    now?: () => number;
  }) {
    this.maxFailedAttempts = options?.maxFailedAttempts ?? DEFAULT_MAX_FAILED_ATTEMPTS;
    this.failureWindowMs = options?.failureWindowMs ?? DEFAULT_FAILURE_WINDOW_MS;
    this.blockDurationMs = options?.blockDurationMs ?? DEFAULT_BLOCK_DURATION_MS;
    this.sessionTtlMs = options?.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    this.maxSessions = options?.maxSessions ?? DEFAULT_MAX_SESSIONS;
    this.maxTrackedClients = options?.maxTrackedClients ?? DEFAULT_MAX_TRACKED_CLIENTS;
    this.now = options?.now ?? (() => Date.now());
  }

  public get sessionTtlSec(): number {
    return Math.max(60, Math.floor(this.sessionTtlMs / 1000));
  }

  private pruneSessions(currentTime: number): void {
    for (const [sid, entry] of this.sessions.entries()) {
      if (entry.expiresAt <= currentTime) {
        this.sessions.delete(sid);
      }
    }
    if (this.sessions.size >= this.maxSessions) {
      const oldest = [...this.sessions.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
      const excess = this.sessions.size - this.maxSessions + 1;
      for (let i = 0; i < excess && i < oldest.length; i += 1) {
        this.sessions.delete(oldest[i][0]);
      }
    }
  }

  private pruneFailures(currentTime: number): void {
    for (const [key, entry] of this.failures.entries()) {
      const windowExpired = currentTime - entry.windowStart >= this.failureWindowMs;
      const blockExpired = entry.blockedUntil <= currentTime;
      if (windowExpired && blockExpired) {
        this.failures.delete(key);
      }
    }
    if (this.failures.size > this.maxTrackedClients) {
      const oldest = [...this.failures.entries()].sort((a, b) => a[1].windowStart - b[1].windowStart);
      const excess = this.failures.size - this.maxTrackedClients;
      for (let i = 0; i < excess && i < oldest.length; i += 1) {
        this.failures.delete(oldest[i][0]);
      }
    }
  }

  public createSession(currentToken: string): string {
    const currentTime = this.now();
    this.pruneSessions(currentTime);
    const sid = randomBytes(32).toString("hex");
    this.sessions.set(sid, {
      tokenDigest: sha256Hex(currentToken),
      createdAt: currentTime,
      expiresAt: currentTime + this.sessionTtlMs,
    });
    return sid;
  }

  public verifySessionCookie(cookieHeader: string | undefined, currentToken: string): boolean {
    const cookies = parseCookies(cookieHeader);
    const sid = cookies[SESSION_COOKIE_NAME];
    if (!sid) return false;
    const entry = this.sessions.get(sid);
    if (!entry) return false;
    const currentTime = this.now();
    if (entry.expiresAt <= currentTime) {
      this.sessions.delete(sid);
      return false;
    }
    const expectedDigest = sha256Hex(currentToken);
    if (!safeEqualSecret(entry.tokenDigest, expectedDigest)) {
      this.sessions.delete(sid);
      return false;
    }
    return true;
  }

  public deleteSessionCookie(cookieHeader: string | undefined): void {
    const cookies = parseCookies(cookieHeader);
    const sid = cookies[SESSION_COOKIE_NAME];
    if (sid) {
      this.sessions.delete(sid);
    }
  }

  public revokeAllSessions(): number {
    const count = this.sessions.size;
    this.sessions.clear();
    return count;
  }

  public checkRateLimit(clientKey: string): RateLimitCheckResult {
    const currentTime = this.now();
    const entry = this.failures.get(clientKey);
    if (!entry) return { limited: false, retryAfterSec: 0 };
    if (entry.blockedUntil > currentTime) {
      return {
        limited: true,
        retryAfterSec: Math.max(1, Math.ceil((entry.blockedUntil - currentTime) / 1000)),
      };
    }
    if (currentTime - entry.windowStart >= this.failureWindowMs) {
      this.failures.delete(clientKey);
    }
    return { limited: false, retryAfterSec: 0 };
  }

  public recordAuthFailure(clientKey: string): RateLimitCheckResult {
    const currentTime = this.now();
    this.pruneFailures(currentTime);
    const existing = this.failures.get(clientKey);
    if (existing && existing.blockedUntil > currentTime) {
      return {
        limited: true,
        retryAfterSec: Math.max(1, Math.ceil((existing.blockedUntil - currentTime) / 1000)),
      };
    }
    let entry: FailureTrackerEntry;
    if (!existing || currentTime - existing.windowStart >= this.failureWindowMs) {
      entry = {
        count: 1,
        windowStart: currentTime,
        blockedUntil: 0,
      };
    } else {
      entry = {
        ...existing,
        count: existing.count + 1,
      };
    }
    if (entry.count >= this.maxFailedAttempts) {
      entry.blockedUntil = currentTime + this.blockDurationMs;
      this.failures.set(clientKey, entry);
      return {
        limited: true,
        retryAfterSec: Math.max(1, Math.ceil(this.blockDurationMs / 1000)),
      };
    }
    this.failures.set(clientKey, entry);
    return { limited: false, retryAfterSec: 0 };
  }

  public clearAuthFailures(clientKey: string): void {
    this.failures.delete(clientKey);
  }
}
