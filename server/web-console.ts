import type { PaseoApi } from "@getpaseo/client";
import { existsSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { MemoryItem, MemoryStudioSettingsValues, StorageMode } from "../shared/contracts.js";
import { normalizeLocale, type StudioLocale } from "../shared/i18n.js";
import {
  canonicalProjectSlug,
  detectSecretPattern,
  isValidQueryStore,
  isValidWritableStore,
  type MemoryStore,
  type WritableStore,
} from "../shared/workspace-map.js";
import {
  composeQuotaRadarContent,
  parseIsoTimestampMs,
  parseQuotaRadarExpiresMs,
  QUOTA_RADAR_SLOT,
  QUOTA_RADAR_TAG,
} from "../shared/quota-radar.js";
import { appendAuditEvent, readAuditEvents } from "./audit-log.js";
import {
  createTriageDraft,
  decomposeThoughtSteps,
  deleteTriageDraft,
  dispatchThoughtToBot,
  listTriageDrafts,
  readPaseoBotsSnapshot,
  recommendBotsForThought,
  updateTriageDraftStatus,
} from "./bots-bridge.js";
import { fetchWorkspaceContext, invalidateContextCache } from "./context-builder.js";
import type { ContextGuardService } from "./context-guard.js";
import { answerGuideQuestion, getGlossaryTopics } from "./glossary-qa.js";
import { handleMemoryStore, type SettingsReader } from "./handlers.js";
import type { HandoffOrchestrator } from "./handoff-orchestrator.js";
import { buildAgentDeepLink, resolveHostServerId } from "./host-identity.js";
import {
  analyzeThought,
  buildWorkspaceInsights,
  invalidateInsightsCache,
  type ThoughtIntent,
} from "./insights-engine.js";
import {
  archiveSupersededQuotaRadar,
  buildQuotaRadarSnapshot,
  cleanupExpiredQuotaRadar,
} from "./quota-radar-service.js";
import {
  deleteProjectRegistryEntry,
  getLiveProjectRegistry,
  resolveLiveWorkspaceScope,
  upsertProjectRegistryEntry,
} from "./registry-loader.js";
import { resolveStorageProvider } from "./storage/index.js";
import { resolvePluginDataDir } from "./usage-probe.js";
import {
  buildClearSessionCookie,
  buildSessionSetCookie,
  extractBearerToken,
  loadOrCreateWebAccessToken,
  maskAccessToken,
  rotateWebAccessTokenFile,
  safeEqualSecret,
  WebAuthManager,
} from "./web-auth.js";
import { renderWebConsoleHtml } from "./web-ui.js";

const PLUGIN_VERSION = "1.3.0";

const STATIC_MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
};

function resolveDefaultWebDistDir(): string {
  const candidates: string[] = [];
  try {
    const metaUrl =
      typeof import.meta === "object" && import.meta !== null
        ? (import.meta as { url?: unknown }).url
        : undefined;
    if (typeof metaUrl === "string" && metaUrl.startsWith("file:")) {
      const metaDir = dirname(fileURLToPath(metaUrl));
      candidates.push(resolve(metaDir, "web-dist"));
      candidates.push(resolve(metaDir, "server", "web-dist"));
      candidates.push(resolve(metaDir, "..", "server", "web-dist"));
    }
  } catch {
    // ignore in CommonJS host bundle
  }
  try {
    if (typeof __dirname === "string" && __dirname.length > 0) {
      candidates.push(resolve(__dirname, "web-dist"));
      candidates.push(resolve(__dirname, "server", "web-dist"));
      candidates.push(resolve(__dirname, "..", "server", "web-dist"));
    }
  } catch {
    // ignore if __dirname undefined
  }
  try {
    candidates.push(resolve(process.cwd(), "server", "web-dist"));
  } catch {
    // ignore
  }

  for (const dir of candidates) {
    try {
      if (existsSync(join(dir, "index.html"))) {
        return dir;
      }
    } catch {
      // ignore probe failure
    }
  }
  return candidates[0] ?? resolve(process.cwd(), "server", "web-dist");
}

function resolveSafeStaticFile(
  distRoot: string,
  rawUrlPath: string,
): {
  status: "ok" | "forbidden" | "not_found";
  filePath?: string;
  mime?: string;
  isImmutableAsset?: boolean;
} {
  if (rawUrlPath.includes("\0") || rawUrlPath.includes("\\")) {
    return { status: "forbidden" };
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(rawUrlPath);
  } catch {
    return { status: "forbidden" };
  }
  if (decoded.includes("\0") || decoded.includes("\\")) {
    return { status: "forbidden" };
  }
  const segments = decoded.split("/").filter(Boolean);
  if (segments.some((s) => s === "." || s === "..")) {
    return { status: "forbidden" };
  }
  const relPath = segments.join("/");
  if (!relPath) {
    return { status: "not_found" };
  }
  const rootResolved = resolve(distRoot);
  const candidate = resolve(rootResolved, relPath);
  const sep = process.platform === "win32" ? "\\" : "/";
  const prefix = rootResolved.endsWith(sep) ? rootResolved : `${rootResolved}${sep}`;
  if (!candidate.startsWith(prefix)) {
    return { status: "forbidden" };
  }
  const ext = extname(candidate).toLowerCase();
  const mime = STATIC_MIME_TYPES[ext];
  if (!mime || !existsSync(candidate)) {
    return { status: "not_found" };
  }
  return {
    status: "ok",
    filePath: candidate,
    mime,
    isImmutableAsset: segments[0] === "assets",
  };
}

export interface WebConsoleInfo {
  enabled: boolean;
  running: boolean;
  port: number;
  localUrl: string | null;
  privateNetUrl: string | null;
  privateNetInterface?: string | null;
  privateNetAuthRequired?: boolean;
  bindAddresses: string[];
  storageMode: StorageMode;
  lastError: string | null;
}

export interface WebAccessTokenInfo {
  token: string;
  maskedToken: string;
  createdAtIso: string;
  privateNetUnlockUrl: string | null;
}

export interface WebAccessTokenRotateResult extends WebAccessTokenInfo {
  sessionsRevoked: number;
}

export interface VerifiedTailscaleBind {
  ip: string | null;
  interfaceName: string | null;
  unverifiedCgnatFound: boolean;
}

export function isTailscaleCgnatIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return false;
  const parts = m.slice(1).map((x) => Number(x));
  if (parts.some((n) => n < 0 || n > 255)) return false;
  return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
}

/**
 * Matches only explicitly verifiable Tailscale interface names (zero external shell subprocesses).
 * Rejects generic carrier/tunnel names such as rmnet0, eth0, wg0, and macOS utunN so
 * unrelated 100.64.0.0/10 interfaces can never be trusted implicitly.
 */
export function isTrustedTailscaleInterfaceName(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return false;
  return /^tailscale(?:[\s_-]*\d+|[\s_-]+tunnel(?:[\s_-]*\d+)?)?$/i.test(trimmed);
}

export function findVerifiedTailscaleBind(
  ifaces?: NodeJS.Dict<NetworkInterfaceInfo[]>,
): VerifiedTailscaleBind {
  try {
    const map = ifaces ?? networkInterfaces();
    let unverifiedCgnatFound = false;
    for (const [name, entries] of Object.entries(map)) {
      if (!entries) continue;
      for (const entry of entries) {
        if (entry.family !== "IPv4" || entry.internal) continue;
        if (!isTailscaleCgnatIpv4(entry.address)) continue;
        if (isTrustedTailscaleInterfaceName(name)) {
          return { ip: entry.address, interfaceName: name, unverifiedCgnatFound };
        }
        unverifiedCgnatFound = true;
      }
    }
    return { ip: null, interfaceName: null, unverifiedCgnatFound };
  } catch {
    return { ip: null, interfaceName: null, unverifiedCgnatFound: false };
  }
}

export function findPrivateNetBindIp(
  ifaces?: NodeJS.Dict<NetworkInterfaceInfo[]>,
): string | null {
  return findVerifiedTailscaleBind(ifaces).ip;
}

export function normalizeRemoteIp(raw: string | undefined | null): string {
  const trimmed = (raw ?? "").trim().split("%")[0];
  if (trimmed.startsWith("::ffff:")) {
    return trimmed.slice(7);
  }
  return trimmed;
}

export function isLoopbackIp(rawIp: string | undefined | null): boolean {
  const ip = normalizeRemoteIp(rawIp);
  return ip === "127.0.0.1" || ip === "::1";
}

/**
 * Requires both remoteAddress and localAddress to be loopback before granting
 * passwordless local access. Missing addresses fail closed to false.
 */
export function isDualLoopbackConnection(
  remoteAddress: string | undefined | null,
  localAddress: string | undefined | null,
): boolean {
  return isLoopbackIp(remoteAddress) && isLoopbackIp(localAddress);
}

export function isAllowedClientRemoteIp(
  rawIp: string | undefined | null,
  allowPrivateNet: boolean,
  boundPrivateNetIp?: string | null,
): boolean {
  const ip = normalizeRemoteIp(rawIp);
  if (!ip) return false;
  if (ip === "127.0.0.1" || ip === "::1") return true;
  if (!allowPrivateNet || !boundPrivateNetIp) return false;
  return isTailscaleCgnatIpv4(ip);
}

export function extractHostname(hostHeader: string | undefined | null): string {
  const raw = (hostHeader ?? "").trim().toLowerCase();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end >= 0 ? raw.slice(0, end + 1) : raw;
  }
  const colon = raw.lastIndexOf(":");
  return colon > 0 ? raw.slice(0, colon) : raw;
}

export function isAllowedHostHostname(hostname: string, privateNetIp: string | null): boolean {
  if (!hostname) return false;
  if (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "[::1]" ||
    hostname === "::1"
  ) {
    return true;
  }
  if (privateNetIp && hostname === privateNetIp.toLowerCase()) {
    return true;
  }
  if (privateNetIp && hostname.endsWith(".ts.net")) {
    return true;
  }
  return false;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  data: unknown,
  extraHeaders?: Record<string, string>,
): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(extraHeaders ?? {}),
  });
  res.end(body);
}

async function readJsonBody(
  req: IncomingMessage,
  maxBytes = 256 * 1024,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("Request body too large");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON body must be an object");
  }
  return parsed as Record<string, unknown>;
}

function listenOnHost(server: Server, port: number, host: string): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const onErr = (err: Error) => {
      server.off("listening", onListen);
      reject(err);
    };
    const onListen = () => {
      server.off("error", onErr);
      const addr = server.address();
      const boundPort = typeof addr === "object" && addr ? addr.port : port;
      resolvePort(boundPort);
    };
    server.once("error", onErr);
    server.once("listening", onListen);
    server.listen(port, host);
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolveClose) => {
    try {
      server.closeAllConnections?.();
      server.close(() => resolveClose());
    } catch {
      resolveClose();
    }
  });
}

export class MemoryWebConsoleServer {
  private readonly getSettings: SettingsReader;
  private servers: Server[] = [];
  private privateNetIp: string | null = null;
  private privateNetInterface: string | null = null;
  private activePort = 6768;
  private enabled = false;
  private running = false;
  private bindAddresses: string[] = [];
  private storageMode: StorageMode = "local";
  private lastError: string | null = null;
  private startStopChain: Promise<void> = Promise.resolve();
  private readonly customWebDistDir?: string;
  private readonly customBotsConfigPath?: string;
  private readonly customDraftsFilePath?: string;
  private readonly customDataDir?: string;
  private readonly customRegistryPath?: string;
  private readonly customAuditFilePath?: string;
  private readonly getPaseoApiDep?: () => PaseoApi | null;
  private readonly guard?: ContextGuardService;
  private readonly orchestrator?: HandoffOrchestrator;
  private readonly customNetworkInterfacesProvider?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
  private readonly listenHostFn: (server: Server, port: number, host: string) => Promise<number>;
  private readonly authManager: WebAuthManager;
  private attachedPaseoApi: PaseoApi | null = null;

  constructor(deps: {
    getSettings: SettingsReader;
    webDistDir?: string;
    botsConfigPath?: string;
    draftsFilePath?: string;
    dataDir?: string;
    registryPath?: string;
    auditFilePath?: string;
    getPaseoApi?: () => PaseoApi | null;
    guard?: ContextGuardService;
    orchestrator?: HandoffOrchestrator;
    networkInterfacesProvider?: () => NodeJS.Dict<NetworkInterfaceInfo[]>;
    listenHost?: (server: Server, port: number, host: string) => Promise<number>;
    authManager?: WebAuthManager;
  }) {
    this.getSettings = deps.getSettings;
    this.customWebDistDir = deps.webDistDir;
    this.customBotsConfigPath = deps.botsConfigPath;
    this.customDraftsFilePath = deps.draftsFilePath;
    this.customDataDir = deps.dataDir;
    this.customRegistryPath = deps.registryPath;
    this.customAuditFilePath = deps.auditFilePath;
    this.getPaseoApiDep = deps.getPaseoApi;
    this.guard = deps.guard;
    this.orchestrator = deps.orchestrator;
    this.customNetworkInterfacesProvider = deps.networkInterfacesProvider;
    this.listenHostFn = deps.listenHost ?? listenOnHost;
    this.authManager = deps.authManager ?? new WebAuthManager();
  }

  public attachPaseoApi(api: PaseoApi | null | undefined): void {
    if (api) {
      this.attachedPaseoApi = api;
    }
  }

  private resolveLivePaseoApi(): PaseoApi | null {
    return this.getPaseoApiDep?.() ?? this.attachedPaseoApi;
  }

  private resolveDataDir(): string {
    return this.customDataDir ?? resolvePluginDataDir();
  }

  private resolveRegistryPath(settings: MemoryStudioSettingsValues): string | undefined {
    return this.customRegistryPath ?? (settings.projectRegistryPath || undefined);
  }

  private resolveAuditPath(): string | undefined {
    if (this.customAuditFilePath) return this.customAuditFilePath;
    if (this.customDataDir) return join(this.customDataDir, "audit.jsonl");
    return undefined;
  }

  private resolveDraftsPath(): string | undefined {
    if (this.customDraftsFilePath) return this.customDraftsFilePath;
    if (this.customDataDir) return join(this.customDataDir, "triage-drafts.json");
    return undefined;
  }

  private resolveLocale(settings: MemoryStudioSettingsValues, url?: URL, body?: Record<string, unknown>): StudioLocale {
    const queryLang = url?.searchParams.get("lang");
    if (queryLang) return normalizeLocale(queryLang);
    const bodyLang = typeof body?.locale === "string" ? body.locale : undefined;
    if (bodyLang) return normalizeLocale(bodyLang);
    return normalizeLocale(settings.locale);
  }

  public getInfo(): WebConsoleInfo {
    const localBound = this.bindAddresses.includes("127.0.0.1");
    const privIp = this.bindAddresses.find((ip) => ip !== "127.0.0.1") ?? null;
    return {
      enabled: this.enabled,
      running: this.running,
      port: this.activePort,
      localUrl: this.running && localBound ? `http://127.0.0.1:${this.activePort}/` : null,
      privateNetUrl: this.running && privIp ? `http://${privIp}:${this.activePort}/` : null,
      privateNetInterface: this.running && privIp ? this.privateNetInterface : null,
      privateNetAuthRequired: true,
      bindAddresses: [...this.bindAddresses],
      storageMode: this.storageMode,
      lastError: this.lastError,
    };
  }

  public getAccessTokenInfo(): WebAccessTokenInfo {
    const record = loadOrCreateWebAccessToken(this.resolveDataDir());
    const privUrl = this.getInfo().privateNetUrl;
    return {
      token: record.token,
      maskedToken: maskAccessToken(record.token),
      createdAtIso: record.createdAtIso,
      privateNetUnlockUrl: privUrl ? `${privUrl}#token=${encodeURIComponent(record.token)}` : null,
    };
  }

  public rotateAccessToken(): WebAccessTokenRotateResult {
    const record = rotateWebAccessTokenFile(this.resolveDataDir());
    const sessionsRevoked = this.authManager.revokeAllSessions();
    appendAuditEvent(
      {
        source: "paseo-plugin",
        action: "auth-token-rotated",
        status: "ok",
        detail: `Rotated remote Web Console token (${sessionsRevoked} session(s) revoked)`,
      },
      this.resolveAuditPath(),
    );
    const privUrl = this.getInfo().privateNetUrl;
    return {
      token: record.token,
      maskedToken: maskAccessToken(record.token),
      createdAtIso: record.createdAtIso,
      privateNetUnlockUrl: privUrl ? `${privUrl}#token=${encodeURIComponent(record.token)}` : null,
      sessionsRevoked,
    };
  }

  public async applySettings(settings: MemoryStudioSettingsValues): Promise<WebConsoleInfo> {
    this.startStopChain = this.startStopChain.then(() => this.reconcile(settings)).catch(() => {});
    await this.startStopChain;
    return this.getInfo();
  }

  public async stop(): Promise<void> {
    this.startStopChain = this.startStopChain
      .then(async () => {
        await this.stopListeners();
      })
      .catch(() => {});
    await this.startStopChain;
  }

  private async stopListeners(): Promise<void> {
    const active = this.servers;
    this.servers = [];
    this.running = false;
    this.bindAddresses = [];
    this.privateNetIp = null;
    this.privateNetInterface = null;
    if (active.length > 0) {
      await Promise.all(active.map((s) => closeServer(s)));
    }
  }

  private async reconcile(settings: MemoryStudioSettingsValues): Promise<void> {
    this.enabled = settings.webConsoleEnabled;
    this.storageMode = settings.storageMode;
    if (!settings.webConsoleEnabled) {
      await this.stopListeners();
      this.lastError = null;
      return;
    }

    const privateBind = settings.webConsoleBindPrivateNet
      ? findVerifiedTailscaleBind(this.customNetworkInterfacesProvider?.())
      : { ip: null, interfaceName: null, unverifiedCgnatFound: false };
    const desiredPrivateIp = privateBind.ip && privateBind.ip !== "127.0.0.1" ? privateBind.ip : null;
    const desiredAddrs = desiredPrivateIp ? ["127.0.0.1", desiredPrivateIp] : ["127.0.0.1"];
    const fallbackNotice =
      settings.webConsoleBindPrivateNet && !desiredPrivateIp
        ? privateBind.unverifiedCgnatFound
          ? "No verified Tailscale interface found (unverified 100.64.0.0/10 interfaces, including macOS utunN, are ignored for safety); keeping loopback 127.0.0.1 only."
          : "No verified Tailscale interface detected; keeping loopback 127.0.0.1 only."
        : null;

    if (
      this.running &&
      this.activePort === settings.webConsolePort &&
      JSON.stringify(this.bindAddresses) === JSON.stringify(desiredAddrs)
    ) {
      this.privateNetIp = desiredPrivateIp;
      this.privateNetInterface = desiredPrivateIp ? privateBind.interfaceName : null;
      this.lastError = fallbackNotice;
      return;
    }

    await this.stopListeners();

    this.activePort = settings.webConsolePort;
    this.lastError = null;
    const bound: string[] = [];
    const errs: string[] = [];
    let resolvedPort = settings.webConsolePort;

    for (const host of desiredAddrs) {
      let srv = createServer((req, res) => {
        void this.handleRequest(req, res);
      });
      try {
        resolvedPort = await this.listenHostFn(srv, resolvedPort, host);
        this.servers.push(srv);
        bound.push(host);
      } catch (err) {
        await closeServer(srv);
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === "EADDRINUSE") {
          await new Promise((r) => setTimeout(r, 250));
          srv = createServer((req, res) => {
            void this.handleRequest(req, res);
          });
          try {
            resolvedPort = await this.listenHostFn(srv, resolvedPort, host);
            this.servers.push(srv);
            bound.push(host);
            continue;
          } catch (retryErr) {
            await closeServer(srv);
            errs.push(`${host}: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`);
            continue;
          }
        }
        errs.push(`${host}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const actuallyBoundPrivateIp =
      desiredPrivateIp && bound.includes(desiredPrivateIp) ? desiredPrivateIp : null;
    this.privateNetIp = actuallyBoundPrivateIp;
    this.privateNetInterface = actuallyBoundPrivateIp ? privateBind.interfaceName : null;
    this.activePort = resolvedPort;
    this.bindAddresses = bound;
    this.running = bound.length > 0;
    if (actuallyBoundPrivateIp) {
      try {
        loadOrCreateWebAccessToken(this.resolveDataDir());
      } catch (err) {
        errs.push(`token: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const statusMessages = [...(fallbackNotice ? [fallbackNotice] : []), ...errs];
    this.lastError = statusMessages.length > 0 ? statusMessages.join("; ") : null;

    if (this.running) {
      console.log(
        `[memory-studio] Web Console listening on ${bound.map((h) => `http://${h}:${this.activePort}/`).join(", ")}`,
      );
    } else {
      console.warn("[memory-studio] Web Console failed to bind:", this.lastError);
    }
  }

  public async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const settings = await this.getSettings();
      this.storageMode = settings.storageMode;
      const remoteAddr = req.socket?.remoteAddress;
      const localAddr = req.socket?.localAddress;
      const isLoopback = isDualLoopbackConnection(remoteAddr, localAddr);
      const boundPrivateIp = this.privateNetIp;
      const allowPrivate = settings.webConsoleBindPrivateNet && Boolean(boundPrivateIp);

      if (!isLoopback) {
        const localNormalized = normalizeRemoteIp(localAddr);
        const remoteAllowed =
          allowPrivate &&
          Boolean(boundPrivateIp) &&
          localNormalized === boundPrivateIp &&
          isAllowedClientRemoteIp(remoteAddr, true, boundPrivateIp);
        if (!remoteAllowed) {
          sendJson(res, 403, { error: "Forbidden: local loopback or verified Tailscale interface only" });
          return;
        }
      }

      const reqHost = extractHostname(req.headers.host);
      if (!isAllowedHostHostname(reqHost, allowPrivate ? boundPrivateIp : null)) {
        sendJson(res, 403, { error: "Forbidden: invalid Host header" });
        return;
      }

      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", `http://${reqHost}:${this.activePort}`);
      const pathname = url.pathname;

      if (method !== "GET" && method !== "HEAD" && pathname.startsWith("/api/")) {
        if (req.headers["x-memory-studio"] !== "1") {
          sendJson(res, 403, { error: "Missing X-Memory-Studio security header" });
          return;
        }
        const origin = req.headers.origin;
        if (origin) {
          try {
            const originHost = new URL(origin).hostname.toLowerCase();
            if (!isAllowedHostHostname(originHost, allowPrivate ? boundPrivateIp : null)) {
              sendJson(res, 403, { error: "Forbidden cross-origin mutation" });
              return;
            }
          } catch {
            sendJson(res, 403, { error: "Invalid Origin header" });
            return;
          }
        }
      }

      if (method === "GET" && !pathname.startsWith("/api/")) {
        const rawReqUrl = req.url ?? "/";
        if (/(?:\.\.|%2e%2e|\\|%5c|\0)/i.test(rawReqUrl)) {
          sendJson(res, 403, { error: "Forbidden path" });
          return;
        }
        const distRoot = resolve(this.customWebDistDir ?? resolveDefaultWebDistDir());
        const distIndex = join(distRoot, "index.html");

        if (pathname === "/" || pathname === "/index.html") {
          if (existsSync(distIndex)) {
            res.writeHead(200, {
              "Content-Type": "text/html; charset=utf-8",
              "Cache-Control": "no-store",
              "Referrer-Policy": "no-referrer",
              "X-Content-Type-Options": "nosniff",
            });
            res.end(readFileSync(distIndex));
            return;
          }
          const info = this.getInfo();
          const html = renderWebConsoleHtml({
            localUrl: info.localUrl,
            privateNetUrl: info.privateNetUrl,
            storageMode: settings.storageMode,
            version: PLUGIN_VERSION,
          });
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
          });
          res.end(html);
          return;
        }

        if (
          pathname.startsWith("/assets/") ||
          pathname === "/favicon.svg" ||
          pathname === "/favicon.ico"
        ) {
          const resolved = resolveSafeStaticFile(distRoot, pathname);
          if (resolved.status === "forbidden") {
            sendJson(res, 403, { error: "Forbidden path" });
            return;
          }
          if (resolved.status === "ok" && resolved.filePath && resolved.mime) {
            res.writeHead(200, {
              "Content-Type": resolved.mime,
              "Cache-Control": resolved.isImmutableAsset
                ? "public, max-age=31536000, immutable"
                : "no-store",
              "Referrer-Policy": "no-referrer",
              "X-Content-Type-Options": "nosniff",
            });
            res.end(readFileSync(resolved.filePath));
            return;
          }
          sendJson(res, 404, { error: "Static asset not found" });
          return;
        }
      }

      const dataDir = this.resolveDataDir();
      const auditPath = this.resolveAuditPath();
      const clientKey = normalizeRemoteIp(remoteAddr) || "unknown";

      if (method === "GET" && pathname === "/api/auth/status") {
        let authenticated = isLoopback;
        if (!isLoopback) {
          const tokenRecord = loadOrCreateWebAccessToken(dataDir);
          const bearer = extractBearerToken(req.headers.authorization);
          if (bearer && safeEqualSecret(bearer, tokenRecord.token)) {
            authenticated = true;
          } else {
            authenticated = this.authManager.verifySessionCookie(
              req.headers.cookie,
              tokenRecord.token,
            );
          }
        }
        sendJson(res, 200, {
          authenticated,
          authRequired: !isLoopback,
          isLoopback,
          locale: settings.locale,
          pluginVersion: PLUGIN_VERSION,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/auth/login") {
        const limitState = this.authManager.checkRateLimit(clientKey);
        if (limitState.limited) {
          sendJson(
            res,
            429,
            { error: "Too many failed authentication attempts. Please retry later." },
            { "Retry-After": String(limitState.retryAfterSec) },
          );
          return;
        }
        const body = await readJsonBody(req);
        const candidate = typeof body.token === "string" ? body.token.trim() : "";
        const tokenRecord = loadOrCreateWebAccessToken(dataDir);
        if (!safeEqualSecret(candidate, tokenRecord.token)) {
          const failureLimit = this.authManager.recordAuthFailure(clientKey);
          appendAuditEvent(
            {
              source: "paseo-web",
              action: "auth-failed",
              status: "blocked",
              detail: failureLimit.limited
                ? `Remote auth failed and rate-limited client ${clientKey}`
                : `Remote auth failed from client ${clientKey}`,
            },
            auditPath,
          );
          if (failureLimit.limited) {
            sendJson(
              res,
              429,
              { error: "Too many failed authentication attempts. Please retry later." },
              { "Retry-After": String(failureLimit.retryAfterSec) },
            );
            return;
          }
          sendJson(res, 401, { error: "Invalid access token" });
          return;
        }
        this.authManager.clearAuthFailures(clientKey);
        const sid = this.authManager.createSession(tokenRecord.token);
        appendAuditEvent(
          {
            source: "paseo-web",
            action: "auth-login",
            status: "ok",
            detail: `Remote Web Console login from ${clientKey}`,
          },
          auditPath,
        );
        sendJson(
          res,
          200,
          { ok: true, authenticated: true },
          { "Set-Cookie": buildSessionSetCookie(sid, this.authManager.sessionTtlSec) },
        );
        return;
      }

      if (method === "POST" && pathname === "/api/auth/logout") {
        this.authManager.deleteSessionCookie(req.headers.cookie);
        sendJson(
          res,
          200,
          { ok: true },
          { "Set-Cookie": buildClearSessionCookie() },
        );
        return;
      }

      if (!isLoopback && pathname.startsWith("/api/")) {
        const tokenRecord = loadOrCreateWebAccessToken(dataDir);
        const authHeader = req.headers.authorization;
        const bearer = extractBearerToken(authHeader);
        let authorized = false;

        if (bearer !== null || (typeof authHeader === "string" && authHeader.trim().length > 0)) {
          const limitState = this.authManager.checkRateLimit(clientKey);
          if (limitState.limited) {
            sendJson(
              res,
              429,
              { error: "Too many failed authentication attempts. Please retry later." },
              { "Retry-After": String(limitState.retryAfterSec) },
            );
            return;
          }
          if (bearer !== null && safeEqualSecret(bearer, tokenRecord.token)) {
            this.authManager.clearAuthFailures(clientKey);
            authorized = true;
          } else {
            const failureLimit = this.authManager.recordAuthFailure(clientKey);
            appendAuditEvent(
              {
                source: "paseo-web",
                action: "auth-failed",
                status: "blocked",
                detail: failureLimit.limited
                  ? `Invalid bearer token and rate-limited client ${clientKey}`
                  : `Invalid bearer token from client ${clientKey}`,
              },
              auditPath,
            );
            if (failureLimit.limited) {
              sendJson(
                res,
                429,
                { error: "Too many failed authentication attempts. Please retry later." },
                { "Retry-After": String(failureLimit.retryAfterSec) },
              );
              return;
            }
          }
        } else {
          authorized = this.authManager.verifySessionCookie(
            req.headers.cookie,
            tokenRecord.token,
          );
        }

        if (!authorized) {
          sendJson(
            res,
            401,
            {
              error: "Unauthorized: remote access requires a valid access token or session",
              authRequired: true,
            },
            { "WWW-Authenticate": 'Bearer realm="Memory Studio"' },
          );
          return;
        }
      }

      // Guard & Handoff APIs: protected by non-loopback 401 auth + CSRF + Origin checks above,
      // and placed before resolveStorageProvider so remote handoff works independent of storage backend.
      if (method === "GET" && pathname === "/api/guard/agents") {
        if (!this.guard) {
          sendJson(res, 503, { error: "Context guard service is not mounted" });
          return;
        }
        const paseo = this.resolveLivePaseoApi();
        const serverId = await resolveHostServerId(paseo);
        const tracked = await this.guard.listTrackedAgentSummaries(60);
        const merged = new Map<
          string,
          {
            agentId: string;
            title: string;
            provider: string | null;
            cwd: string | null;
            updatedAt: string;
            liveStatus: string | null;
            status: Awaited<ReturnType<ContextGuardService["getCachedStatus"]>>;
            deepLink: string | null;
            latestTargetDeepLink: string | null;
          }
        >();

        for (const item of tracked) {
          const targetId = item.status.latestTarget?.agentId ?? item.status.handedOff?.toAgentId ?? null;
          merged.set(item.agentId, {
            agentId: item.agentId,
            title: item.title,
            provider: item.provider,
            cwd: item.cwd,
            updatedAt: item.updatedAt,
            liveStatus: null,
            status: item.status,
            deepLink: buildAgentDeepLink(serverId, item.agentId),
            latestTargetDeepLink: buildAgentDeepLink(serverId, targetId),
          });
        }

        if (paseo && typeof paseo.agents?.list === "function") {
          try {
            const listed = await paseo.agents.list({
              scope: "active",
              filter: {
                excludeSubagents: true,
                includeBackground: false,
                includeArchived: false,
              },
              order: "updated_at",
            });
            const entries = Array.isArray(listed?.entries) ? listed.entries.slice(0, 40) : [];
            for (const entry of entries) {
              const ag = (entry as { agent?: Record<string, unknown> })?.agent;
              if (!ag || typeof ag.id !== "string" || !ag.id) continue;
              if (ag.background === true || ag.parentAgentId) continue;
              const existing = merged.get(ag.id);
              const liveTitle =
                typeof ag.title === "string" && ag.title.trim() ? ag.title.trim() : null;
              const liveProvider =
                typeof ag.provider === "string" && ag.provider.trim() ? ag.provider.trim() : null;
              const liveCwd = typeof ag.cwd === "string" && ag.cwd.trim() ? ag.cwd.trim() : null;
              const liveStatus = typeof ag.status === "string" ? ag.status : null;
              const liveUpdated =
                typeof ag.updatedAt === "string" && ag.updatedAt
                  ? ag.updatedAt
                  : existing?.updatedAt ?? new Date().toISOString();
              if (existing) {
                existing.title = liveTitle ?? existing.title;
                existing.provider = liveProvider ?? existing.provider;
                existing.cwd = liveCwd ?? existing.cwd;
                existing.liveStatus = liveStatus;
                if (Date.parse(liveUpdated) > Date.parse(existing.updatedAt)) {
                  existing.updatedAt = liveUpdated;
                }
              } else {
                const status = await this.guard.getCachedStatus(ag.id);
                const targetId = status.latestTarget?.agentId ?? status.handedOff?.toAgentId ?? null;
                merged.set(ag.id, {
                  agentId: ag.id,
                  title: liveTitle ?? ag.id,
                  provider: liveProvider,
                  cwd: liveCwd,
                  updatedAt: liveUpdated,
                  liveStatus,
                  status,
                  deepLink: buildAgentDeepLink(serverId, ag.id),
                  latestTargetDeepLink: buildAgentDeepLink(serverId, targetId),
                });
              }
            }
          } catch {
            // keep tracked records if paseo.agents.list fails
          }
        }

        const levelRank: Record<string, number> = {
          critical: 0,
          warning: 1,
          ok: 2,
          locked: 3,
        };
        const agents = Array.from(merged.values()).sort((a, b) => {
          const ra = levelRank[a.status.level] ?? 9;
          const rb = levelRank[b.status.level] ?? 9;
          if (ra !== rb) return ra - rb;
          return Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || "");
        });
        sendJson(res, 200, { agents, serverId, paseoConnected: Boolean(paseo) });
        return;
      }

      if (method === "GET" && pathname === "/api/guard/status") {
        const agentId = url.searchParams.get("agentId")?.trim() ?? "";
        if (!agentId) {
          sendJson(res, 400, { error: "Missing agentId query parameter" });
          return;
        }
        if (!this.guard) {
          sendJson(res, 503, { error: "Context guard service is not mounted" });
          return;
        }
        const refresh = url.searchParams.get("refresh") === "1";
        const paseo = this.resolveLivePaseoApi();
        const status = paseo
          ? await this.guard.getStatus(paseo, agentId, { refresh })
          : await this.guard.getCachedStatus(agentId);
        const rec = this.guard.getRecord(agentId);
        const serverId = await resolveHostServerId(paseo);
        const handedOffDeepLink = buildAgentDeepLink(serverId, status.handedOff?.toAgentId ?? null);
        const latestTargetDeepLink = buildAgentDeepLink(
          serverId,
          status.latestTarget?.agentId ?? status.handedOff?.toAgentId ?? null,
        );
        sendJson(res, 200, {
          status,
          serverId,
          agentDeepLink: buildAgentDeepLink(serverId, agentId),
          handedOffDeepLink,
          latestTargetDeepLink,
          recordMeta: {
            title: rec?.lastTitle ?? null,
            provider: rec?.lastProvider ?? null,
            cwd: rec?.lastCwd ?? null,
          },
          paseoConnected: Boolean(paseo),
        });
        return;
      }

      if (method === "POST" && pathname === "/api/guard/action") {
        if (!this.guard) {
          sendJson(res, 503, { error: "Context guard service is not mounted" });
          return;
        }
        const body = await readJsonBody(req);
        const agentId = typeof body.agentId === "string" ? body.agentId.trim() : "";
        if (!agentId) {
          sendJson(res, 400, { error: "Missing agentId" });
          return;
        }
        const actionRaw = typeof body.action === "string" ? body.action.trim() : "";
        const allowedActions = ["snooze", "mute", "unmute", "unlock", "cancel_pending"] as const;
        if (!(allowedActions as readonly string[]).includes(actionRaw)) {
          sendJson(res, 400, { error: "Unsupported guard action" });
          return;
        }
        const action = actionRaw as (typeof allowedActions)[number];
        let snoozeTurns: number | undefined;
        if (body.snoozeTurns !== undefined && body.snoozeTurns !== null) {
          const parsedTurns = Number(body.snoozeTurns);
          if (!Number.isInteger(parsedTurns) || parsedTurns < 1 || parsedTurns > 200) {
            sendJson(res, 400, { error: "snoozeTurns must be an integer between 1 and 200" });
            return;
          }
          snoozeTurns = parsedTurns;
        }
        const status = await this.guard.applyAction(
          this.resolveLivePaseoApi(),
          agentId,
          action,
          snoozeTurns,
        );
        appendAuditEvent(
          {
            source: "paseo-web",
            action: `guard-${action}`,
            store: null,
            status: "ok",
            detail: `Web/mobile guard action: ${action}`,
          },
          auditPath,
        );
        sendJson(res, 200, { ok: true, status });
        return;
      }

      if (method === "GET" && pathname === "/api/handoff/options") {
        const agentId = url.searchParams.get("agentId")?.trim() ?? "";
        if (!agentId) {
          sendJson(res, 400, { error: "Missing agentId query parameter" });
          return;
        }
        if (!this.orchestrator) {
          sendJson(res, 503, { error: "Handoff orchestrator is not mounted" });
          return;
        }
        const paseo = this.resolveLivePaseoApi();
        if (!paseo) {
          sendJson(res, 503, {
            error: "Paseo runtime API is not attached yet. Interact with any session and retry.",
          });
          return;
        }
        try {
          const options = await this.orchestrator.getOptions(paseo, agentId);
          const serverId = await resolveHostServerId(paseo);
          sendJson(res, 200, {
            ...options,
            serverId,
            sourceAgentDeepLink: buildAgentDeepLink(serverId, agentId),
          });
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Failed to load handoff options",
          });
        }
        return;
      }

      if (method === "POST" && pathname === "/api/handoff/execute") {
        if (!this.orchestrator) {
          sendJson(res, 503, { error: "Handoff orchestrator is not mounted" });
          return;
        }
        const paseo = this.resolveLivePaseoApi();
        if (!paseo) {
          sendJson(res, 503, {
            error: "Paseo runtime API is not attached yet. Interact with any session and retry.",
          });
          return;
        }
        const body = await readJsonBody(req);
        const sourceAgentId =
          typeof body.sourceAgentId === "string" ? body.sourceAgentId.trim() : "";
        if (!sourceAgentId) {
          sendJson(res, 400, { error: "Missing sourceAgentId" });
          return;
        }
        const modeRaw = typeof body.mode === "string" ? body.mode.trim() : "fast";
        if (modeRaw !== "refine" && modeRaw !== "fast") {
          sendJson(res, 400, { error: "mode must be refine or fast" });
          return;
        }
        const startModeRaw = typeof body.startMode === "string" ? body.startMode.trim() : "auto";
        if (startModeRaw !== "auto" && startModeRaw !== "continue" && startModeRaw !== "standby") {
          sendJson(res, 400, { error: "startMode must be auto, continue, or standby" });
          return;
        }
        const title = typeof body.title === "string" ? body.title.trim() : "";
        if (!title) {
          sendJson(res, 400, { error: "Session title is required" });
          return;
        }
        const targetProvider =
          typeof body.targetProvider === "string" && body.targetProvider.trim()
            ? body.targetProvider.trim()
            : undefined;
        const slot =
          typeof body.slot === "string" && body.slot.trim() ? body.slot.trim() : undefined;
        const store =
          typeof body.store === "string" && isValidWritableStore(body.store)
            ? body.store
            : undefined;
        const archiveSource =
          typeof body.archiveSource === "boolean" ? body.archiveSource : undefined;
        const force = typeof body.force === "boolean" ? body.force : undefined;
        const resetChain = typeof body.resetChain === "boolean" ? body.resetChain : undefined;

        try {
          const result = await this.orchestrator.executeHandoff(paseo, {
            sourceAgentId,
            mode: modeRaw,
            startMode: startModeRaw,
            title,
            targetProvider,
            slot,
            store,
            archiveSource,
            force,
            resetChain,
          });
          const serverId = await resolveHostServerId(paseo);
          const newAgentDeepLink =
            result.newAgentDeepLink ?? buildAgentDeepLink(serverId, result.newAgentId);
          sendJson(res, 200, {
            ...result,
            serverId,
            newAgentDeepLink,
          });
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : "Failed to execute handoff",
          });
        }
        return;
      }

      const registryPath = this.resolveRegistryPath(settings);
      const draftsPath = this.resolveDraftsPath();
      const provider = await resolveStorageProvider(settings, { dataDir });

      if (method === "GET" && pathname === "/api/status") {
        const health = await provider.getHealth(Math.max(settings.injectTimeoutMs, 3500));
        sendJson(res, 200, {
          health: {
            ok: health.ok,
            storageMode: health.storageMode,
            version: health.version,
            status: health.status,
            totalMemories: health.totalMemories,
            databaseSizeMb: health.databaseSizeMb,
            consolidationRunning: health.consolidationRunning,
            nextWeekly: health.nextWeekly,
            latencyMs: health.latencyMs,
            error: health.error,
          },
          webInfo: this.getInfo(),
          locale: settings.locale,
          botsEnabled: settings.enableBotsIntegration,
          pluginVersion: PLUGIN_VERSION,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/radar") {
        const langParam = url.searchParams.get("lang");
        const locale: StudioLocale = normalizeLocale(langParam ?? settings.locale);
        const snapshot = await buildQuotaRadarSnapshot(provider, {
          locale,
          timeoutMs: Math.max(settings.injectTimeoutMs, 4500),
          usageSourceEnabled: settings.enableQuotaRadarUsageSource,
        });
        sendJson(res, 200, snapshot);
        return;
      }

      if (method === "POST" && pathname === "/api/radar") {
        const body = await readJsonBody(req);
        const locale: StudioLocale = normalizeLocale(
          (typeof body.locale === "string" ? body.locale : undefined) ?? settings.locale,
        );
        const nowMs = Date.now();
        let expiresMs: number | null = null;
        if (typeof body.expiresAtIso === "string" && body.expiresAtIso.trim()) {
          expiresMs = parseIsoTimestampMs(body.expiresAtIso.trim());
          if (expiresMs === null) {
            sendJson(res, 400, { error: "Invalid expiresAtIso timestamp" });
            return;
          }
        } else {
          const ttlRaw = body.ttlHours === undefined ? 48 : Number(body.ttlHours);
          if (!Number.isFinite(ttlRaw) || ttlRaw < 1 || ttlRaw > 720) {
            sendJson(res, 400, { error: "ttlHours must be a number between 1 and 720" });
            return;
          }
          expiresMs = nowMs + Math.round(ttlRaw * 3_600_000);
        }
        if (expiresMs <= nowMs) {
          sendJson(res, 400, { error: "Expiration timestamp must be in the future" });
          return;
        }

        const rawEntries = Array.isArray(body.entries)
          ? (body.entries as Array<{ provider?: unknown; confidence?: unknown; summary?: unknown }>)
              .filter((r) => r && typeof r === "object")
              .map((r) => ({
                provider: typeof r.provider === "string" ? r.provider : "",
                confidence: typeof r.confidence === "string" ? r.confidence : undefined,
                summary: typeof r.summary === "string" ? r.summary : "",
              }))
          : undefined;
        const finalContent = composeQuotaRadarContent({
          entries: rawEntries,
          content: typeof body.content === "string" ? body.content : undefined,
          updatedMs: nowMs,
          expiresMs,
        });
        if (!finalContent) {
          sendJson(res, 400, { error: "Provide at least one radar entry or non-empty content" });
          return;
        }
        if (parseQuotaRadarExpiresMs(finalContent) === null) {
          sendJson(res, 400, { error: "Custom radar header is missing a valid expires: timestamp" });
          return;
        }

        const result = await handleMemoryStore(
          {
            content: finalContent,
            store: "global",
            memoryType: "note",
            tags: [QUOTA_RADAR_TAG, QUOTA_RADAR_SLOT],
            slot: QUOTA_RADAR_SLOT,
            kind: "memory",
          },
          this.getSettings,
          "paseo-web",
          { dataDir, registryPath },
        );
        if (!result.ok) {
          sendJson(res, 400, { error: result.message });
          return;
        }
        invalidateContextCache();
        invalidateInsightsCache();
        const radar = await buildQuotaRadarSnapshot(provider, {
          locale,
          timeoutMs: Math.max(settings.injectTimeoutMs, 4500),
          usageSourceEnabled: settings.enableQuotaRadarUsageSource,
        });
        sendJson(res, 200, {
          ok: true,
          contentHash: result.contentHash,
          message: result.message,
          radar,
        });
        return;
      }

      if (method === "POST" && pathname === "/api/radar/clear") {
        const body = await readJsonBody(req);
        const locale: StudioLocale = normalizeLocale(
          (typeof body.locale === "string" ? body.locale : undefined) ?? settings.locale,
        );
        const mode = body.mode === "expired" ? "expired" : "all";
        const timeoutMs = Math.max(settings.injectTimeoutMs, 6000);
        const resClear =
          mode === "expired"
            ? await cleanupExpiredQuotaRadar(provider, { store: "global", timeoutMs })
            : await archiveSupersededQuotaRadar(provider, {
                keepContentHash: "",
                store: "global",
                slot: QUOTA_RADAR_SLOT,
                timeoutMs,
              });
        invalidateContextCache();
        invalidateInsightsCache();
        appendAuditEvent(
          {
            source: "paseo-web",
            action: "archive",
            store: "global",
            status: resClear.errors.length === 0 ? "ok" : "error",
            detail: `Radar clear (${mode}): archived ${resClear.archivedCount}`,
          },
          auditPath,
        );
        const radar = await buildQuotaRadarSnapshot(provider, {
          locale,
          timeoutMs: Math.max(settings.injectTimeoutMs, 4500),
          usageSourceEnabled: settings.enableQuotaRadarUsageSource,
        });
        sendJson(res, 200, {
          ok: true,
          archivedCount: resClear.archivedCount,
          errors: resClear.errors,
          radar,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/registry") {
        const { registry, sourceLabel } = getLiveProjectRegistry({ filePath: registryPath });
        sendJson(res, 200, { registry, registrySource: sourceLabel });
        return;
      }

      if (method === "GET" && pathname === "/api/projects") {
        const { registry, sourceLabel } = getLiveProjectRegistry({ filePath: registryPath });
        sendJson(res, 200, { projects: registry.projects, registrySource: sourceLabel });
        return;
      }

      if (method === "POST" && pathname === "/api/projects") {
        const body = await readJsonBody(req);
        const label = typeof body.label === "string" ? body.label.trim() : "";
        const slugRaw = typeof body.projectSlug === "string" ? body.projectSlug.trim() : "";
        if (!label && !slugRaw) {
          sendJson(res, 400, { error: "Project name or slug is required" });
          return;
        }
        const pathPatterns = Array.isArray(body.pathPatterns)
          ? body.pathPatterns.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : typeof body.workspacePath === "string" && body.workspacePath.trim()
            ? [body.workspacePath.trim()]
            : [];
        const legacyTags = Array.isArray(body.legacyTags)
          ? body.legacyTags.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : [];
        const store =
          typeof body.store === "string" && isValidWritableStore(body.store)
            ? body.store.trim().toLowerCase()
            : "work";

        const saved = upsertProjectRegistryEntry(
          {
            projectSlug: slugRaw || canonicalProjectSlug(label),
            label: label || slugRaw,
            store,
            pathPatterns,
            legacyTags,
          },
          { filePath: registryPath },
        );
        invalidateContextCache();
        invalidateInsightsCache();
        sendJson(res, 200, { ok: true, entry: saved.entry, registry: saved.registry });
        return;
      }

      const projDeleteMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
      if (method === "DELETE" && projDeleteMatch) {
        const targetSlug = decodeURIComponent(projDeleteMatch[1]);
        const resDel = deleteProjectRegistryEntry(targetSlug, { filePath: registryPath });
        if (!resDel.removed) {
          sendJson(res, 404, { error: "Project not found" });
          return;
        }
        invalidateContextCache();
        invalidateInsightsCache();
        sendJson(res, 200, { ok: true, registry: resDel.registry });
        return;
      }

      if (method === "POST" && pathname === "/api/resolve-cwd") {
        const body = await readJsonBody(req);
        const cwd = typeof body.cwd === "string" ? body.cwd : "";
        const resolved = resolveLiveWorkspaceScope(cwd, { filePath: registryPath });
        sendJson(res, 200, resolved);
        return;
      }

      if (method === "POST" && pathname === "/api/analyze-thought") {
        const body = await readJsonBody(req);
        const locale = this.resolveLocale(settings, url, body);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) {
          sendJson(res, 400, { error: "Please enter text to analyze" });
          return;
        }
        const { registry } = getLiveProjectRegistry({ filePath: registryPath });
        const analysis = analyzeThought(text, registry, locale);
        const steps = decomposeThoughtSteps(text);
        const botsSnapshot = readPaseoBotsSnapshot({
          enabled: settings.enableBotsIntegration,
          customPath: this.customBotsConfigPath,
        });
        const botRecommendation = recommendBotsForThought(analysis, botsSnapshot, locale);
        sendJson(res, 200, { analysis, steps, botRecommendation });
        return;
      }

      if (method === "GET" && pathname === "/api/bots") {
        const snap = readPaseoBotsSnapshot({
          enabled: settings.enableBotsIntegration,
          customPath: this.customBotsConfigPath,
        });
        sendJson(res, 200, {
          enabled: snap.enabled,
          available: snap.available,
          teamName: snap.teamName,
          leadId: snap.leadId,
          paseoConnected: Boolean(this.resolveLivePaseoApi()),
          bots: snap.bots.map((b) => ({
            id: b.id,
            name: b.name,
            title: b.title,
            description: b.description,
            provider: b.provider,
            model: b.model,
            pinned: b.pinned,
            contactBots: b.contactBots,
            chatWorkspace: b.chatWorkspace,
          })),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/drafts") {
        const drafts = listTriageDrafts(draftsPath);
        sendJson(res, 200, { drafts });
        return;
      }

      if (method === "POST" && pathname === "/api/drafts") {
        const body = await readJsonBody(req);
        const locale = this.resolveLocale(settings, url, body);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) {
          sendJson(res, 400, { error: "Draft content cannot be empty" });
          return;
        }
        const secretHit = detectSecretPattern(text);
        if (secretHit) {
          sendJson(res, 400, { error: `Secret blocked in draft (${secretHit}); redact first` });
          return;
        }
        const { registry } = getLiveProjectRegistry({ filePath: registryPath });
        const analysis = analyzeThought(text, registry, locale);
        const steps = Array.isArray(body.steps)
          ? body.steps.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          : decomposeThoughtSteps(text);
        const intentRaw = typeof body.intent === "string" ? body.intent : analysis.intent;
        const intent: ThoughtIntent =
          intentRaw === "habit" ||
          intentRaw === "mistake" ||
          intentRaw === "baseline" ||
          intentRaw === "progress"
            ? intentRaw
            : "todo";
        const store =
          typeof body.store === "string" && isValidWritableStore(body.store)
            ? body.store.trim().toLowerCase()
            : analysis.store;
        const snap = readPaseoBotsSnapshot({
          enabled: settings.enableBotsIntegration,
          customPath: this.customBotsConfigPath,
        });
        const targetBotId = typeof body.targetBotId === "string" ? body.targetBotId : null;
        const targetBot = targetBotId ? snap.bots.find((b) => b.id === targetBotId) ?? null : null;

        const draft = createTriageDraft(
          {
            text,
            projectSlug:
              typeof body.projectSlug === "string" && body.projectSlug.trim()
                ? body.projectSlug.trim()
                : analysis.projectSlug,
            projectLabel:
              typeof body.projectLabel === "string" && body.projectLabel.trim()
                ? body.projectLabel.trim()
                : analysis.projectTitle,
            store,
            intent,
            steps,
            targetBotId: targetBot?.id ?? targetBotId,
            targetBotName:
              targetBot?.name ??
              (typeof body.targetBotName === "string" ? body.targetBotName : null),
            extraNote: typeof body.extraNote === "string" ? body.extraNote : "",
          },
          draftsPath,
        );

        appendAuditEvent(
          {
            source: "paseo-web",
            action: "triage-draft",
            store,
            projectSlug: draft.projectSlug,
            status: "ok",
            detail: `Staged draft #${draft.id.slice(0, 10)}`,
          },
          auditPath,
        );
        sendJson(res, 200, { ok: true, draft });
        return;
      }

      const draftDeleteMatch = /^\/api\/drafts\/([a-zA-Z0-9_-]+)$/.exec(pathname);
      if (method === "DELETE" && draftDeleteMatch) {
        const deleted = deleteTriageDraft(draftDeleteMatch[1], draftsPath);
        if (!deleted) {
          sendJson(res, 404, { error: "Draft not found" });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (method === "POST" && pathname === "/api/bots/dispatch") {
        const body = await readJsonBody(req);
        const locale = this.resolveLocale(settings, url, body);
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) {
          sendJson(res, 400, { error: "Dispatch text cannot be empty" });
          return;
        }
        const mode = body.mode === "draft" ? "draft" : "direct";
        const { registry } = getLiveProjectRegistry({ filePath: registryPath });
        const analysis = analyzeThought(text, registry, locale);
        const steps = Array.isArray(body.steps)
          ? body.steps.filter((s): s is string => typeof s === "string" && s.trim().length > 0)
          : decomposeThoughtSteps(text);
        const snap = readPaseoBotsSnapshot({
          enabled: settings.enableBotsIntegration,
          customPath: this.customBotsConfigPath,
        });
        const rec = recommendBotsForThought(analysis, snap, locale);

        const requestedBotId = typeof body.botId === "string" ? body.botId.trim() : "";
        const targetBot =
          (requestedBotId ? snap.bots.find((b) => b.id === requestedBotId) : null) ??
          rec.primaryBot;

        const projectSlug =
          typeof body.projectSlug === "string" && body.projectSlug.trim()
            ? body.projectSlug.trim()
            : analysis.projectSlug;
        const matchedProj = projectSlug
          ? registry.projects.find((p) => p.projectSlug === projectSlug) ?? null
          : null;
        const projectLabel = matchedProj?.label ?? analysis.projectTitle;
        const store =
          matchedProj?.store ??
          (typeof body.store === "string" && isValidWritableStore(body.store)
            ? body.store.trim().toLowerCase()
            : analysis.store);
        const intentRaw = typeof body.intent === "string" ? body.intent : analysis.intent;
        const intent: ThoughtIntent =
          intentRaw === "habit" ||
          intentRaw === "mistake" ||
          intentRaw === "baseline" ||
          intentRaw === "progress"
            ? intentRaw
            : "todo";
        const draftId = typeof body.draftId === "string" ? body.draftId.trim() : "";
        const extraNote = typeof body.extraNote === "string" ? body.extraNote.trim() : "";

        if (mode === "draft") {
          const secretHit = detectSecretPattern(text);
          if (secretHit) {
            sendJson(res, 400, { error: `Secret blocked (${secretHit}); redact first` });
            return;
          }
          const draft = createTriageDraft(
            {
              text,
              projectSlug,
              projectLabel,
              store,
              intent,
              steps,
              targetBotId: targetBot?.id ?? null,
              targetBotName: targetBot?.name ?? null,
              extraNote,
            },
            draftsPath,
          );
          appendAuditEvent(
            {
              source: "paseo-web",
              action: "triage-draft",
              store,
              projectSlug,
              status: "ok",
              detail: `Staged draft (${targetBot?.name ?? "unassigned"})`,
            },
            auditPath,
          );
          sendJson(res, 200, { ok: true, mode: "draft", draft });
          return;
        }

        if (!settings.enableBotsIntegration) {
          sendJson(res, 403, {
            error: "Paseo Bots integration is disabled in settings. Enable it or save to Drafts.",
            canStageDraft: true,
          });
          return;
        }

        if (!targetBot) {
          sendJson(res, 404, {
            error: "No active Paseo Bot found. Verify paseo-bots is configured or save to Drafts.",
            canStageDraft: true,
          });
          return;
        }

        const result = await dispatchThoughtToBot({
          paseo: this.resolveLivePaseoApi(),
          bot: targetBot,
          teamInstructions: snap.teamInstructions,
          text,
          registry,
          projectSlug,
          projectLabel,
          store,
          intent,
          steps,
          extraNote,
          locale,
        });

        if (!result.ok) {
          sendJson(res, result.canStageDraft ? 503 : 400, {
            error: result.error,
            canStageDraft: Boolean(result.canStageDraft),
          });
          return;
        }

        let updatedDraft = draftId
          ? updateTriageDraftStatus(
              draftId,
              {
                status: "dispatched",
                dispatchedAgentId: result.agentId ?? null,
                targetBotId: targetBot.id,
                targetBotName: targetBot.name,
              },
              draftsPath,
            )
          : null;
        if (!updatedDraft) {
          updatedDraft = createTriageDraft(
            {
              text,
              projectSlug,
              projectLabel,
              store,
              intent,
              steps,
              targetBotId: targetBot.id,
              targetBotName: targetBot.name,
              extraNote,
              status: "dispatched",
              dispatchedAgentId: result.agentId ?? null,
            },
            draftsPath,
          );
        }

        appendAuditEvent(
          {
            source: "paseo-web",
            action: "bot-dispatch",
            store,
            projectSlug,
            status: "ok",
            detail: `Dispatched to ${targetBot.name} (#${result.agentId?.slice(0, 8) ?? "?"})`,
          },
          auditPath,
        );
        sendJson(res, 200, {
          ok: true,
          mode: "direct",
          agentId: result.agentId,
          workspaceId: result.workspaceId,
          botId: targetBot.id,
          botName: targetBot.name,
          title: result.title,
          draft: updatedDraft,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/glossary") {
        const locale = this.resolveLocale(settings, url);
        sendJson(res, 200, { topics: getGlossaryTopics(locale), locale });
        return;
      }

      if (method === "POST" && pathname === "/api/ask-guide") {
        const body = await readJsonBody(req);
        const locale = this.resolveLocale(settings, url, body);
        const question = typeof body.question === "string" ? body.question.trim() : "";
        const topicId = typeof body.topicId === "string" ? body.topicId.trim() : undefined;
        if (!question && !topicId) {
          sendJson(res, 400, { error: "Question or topicId is required" });
          return;
        }
        const { registry } = getLiveProjectRegistry({ filePath: registryPath });
        const botsSnapshot = readPaseoBotsSnapshot({
          enabled: settings.enableBotsIntegration,
          customPath: this.customBotsConfigPath,
        });
        const totalMemories =
          typeof body.totalMemories === "number" ? body.totalMemories : null;
        const result = answerGuideQuestion({
          question: question || topicId || "",
          topicId,
          registry,
          botsSnapshot,
          totalMemories,
          locale,
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === "GET" && pathname === "/api/audit") {
        const limit = Number(url.searchParams.get("limit") || "60");
        const source = url.searchParams.get("source") || "all";
        const action = url.searchParams.get("action") || "all";
        const events = readAuditEvents({
          limit: Number.isFinite(limit) ? limit : 60,
          source,
          action,
          auditFilePath: auditPath,
        });
        sendJson(res, 200, { events });
        return;
      }

      if (method === "GET" && pathname === "/api/insights") {
        const locale = this.resolveLocale(settings, url);
        const refresh = url.searchParams.get("refresh") === "1";
        const { registry } = getLiveProjectRegistry({ filePath: registryPath });
        const auditEvents = readAuditEvents({ limit: 200, auditFilePath: auditPath });
        const insights = await buildWorkspaceInsights({
          provider,
          registry,
          auditEvents,
          bypassCache: refresh,
          locale,
        });
        sendJson(res, 200, insights);
        return;
      }

      if (method === "GET" && pathname === "/api/project-preview") {
        const locale = this.resolveLocale(settings, url);
        const slugParam = url.searchParams.get("slug")?.trim() ?? "";
        const cwdParam = url.searchParams.get("cwd")?.trim() ?? "";
        const queryParam = url.searchParams.get("query")?.trim() || undefined;
        const refresh = url.searchParams.get("refresh") === "1";
        const { registry } = getLiveProjectRegistry({ filePath: registryPath });
        const matchedProj = slugParam
          ? registry.projects.find(
              (p) =>
                p.projectSlug.toLowerCase() === slugParam.toLowerCase() ||
                canonicalProjectSlug(p.projectSlug).toLowerCase() ===
                  canonicalProjectSlug(slugParam).toLowerCase(),
            )
          : undefined;
        const targetCwd = matchedProj?.pathPatterns[0] ?? cwdParam ?? slugParam;
        if (!targetCwd) {
          sendJson(res, 400, { error: "Provide a valid project slug or cwd" });
          return;
        }
        const bundle = await fetchWorkspaceContext({
          provider,
          cwd: targetCwd,
          query: queryParam,
          maxInjectChars: settings.maxInjectChars,
          timeoutMs: 7000,
          bypassCache: refresh,
          registryPath,
          locale,
        });
        sendJson(res, 200, {
          projectSlug: matchedProj?.projectSlug ?? canonicalProjectSlug(targetCwd),
          projectLabel: matchedProj?.label ?? targetCwd,
          bundle,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/mistakes") {
        const storeParam = url.searchParams.get("store");
        const targetStore: MemoryStore = isValidQueryStore(storeParam) ? storeParam!.toLowerCase() : "all";
        const itemsRaw = await provider.searchByTags({
          tags: ["mistake-note", "mistake"],
          matchAll: false,
          store: targetStore,
          limit: 30,
          timeoutMs: 8000,
        });
        const dedup = new Map<string, MemoryItem>();
        for (const item of itemsRaw) {
          dedup.set(item.contentHash, item);
        }
        const items = [...dedup.values()].sort((a, b) => {
          const ta = Date.parse(b.updatedAtIso ?? b.createdAtIso ?? "") || 0;
          const tb = Date.parse(a.updatedAtIso ?? a.createdAtIso ?? "") || 0;
          return ta - tb;
        });
        sendJson(res, 200, { items });
        return;
      }

      if (method === "GET" && pathname === "/api/notes") {
        const statusQuery = url.searchParams.get("status");
        const storeParam = url.searchParams.get("store");
        const targetStore: MemoryStore = isValidQueryStore(storeParam) ? storeParam!.toLowerCase() : "all";
        const tags =
          statusQuery === "all"
            ? ["pending-note"]
            : ["pending-note", statusQuery === "done" ? "status:done" : "status:open"];
        const page = await provider.listMemoriesPage({
          store: targetStore,
          tags,
          tagMatch: "all",
          pageSize: 50,
          timeoutMs: 6000,
        });
        sendJson(res, 200, { items: page.items, total: page.total });
        return;
      }

      if (method === "POST" && pathname === "/api/notes") {
        const body = await readJsonBody(req);
        const content = typeof body.content === "string" ? body.content.trim() : "";
        const store =
          typeof body.store === "string" && isValidWritableStore(body.store)
            ? body.store.trim().toLowerCase()
            : "default";
        const slug = typeof body.projectSlug === "string" ? body.projectSlug.trim() : "";
        const extraTags = Array.isArray(body.extraTags)
          ? body.extraTags.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : [];
        if (!content) {
          sendJson(res, 400, { error: "Todo content cannot be empty" });
          return;
        }
        const tags = Array.from(
          new Set([
            "pending-note",
            "status:open",
            ...(slug ? [`project:${slug}`, slug] : []),
            ...extraTags,
          ]),
        );
        const result = await handleMemoryStore(
          {
            content,
            store,
            memoryType: "pending_note",
            tags,
            kind: "note",
          },
          this.getSettings,
          "paseo-web",
          { dataDir, registryPath },
        );
        if (!result.ok) {
          sendJson(res, 400, { error: result.message });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      const noteToggleMatch = /^\/api\/notes\/([a-zA-Z0-9_-]+)\/toggle$/.exec(pathname);
      if (method === "POST" && noteToggleMatch) {
        const contentHash = noteToggleMatch[1];
        const body = await readJsonBody(req);
        const store =
          typeof body.store === "string" && isValidWritableStore(body.store)
            ? body.store.trim().toLowerCase()
            : undefined;
        const targetStatus = body.targetStatus === "open" ? "open" : "done";
        const existing = await provider.getMemoryByHash({ contentHash, store: store ?? "all" });
        if (!existing) {
          sendJson(res, 404, { error: "Todo item not found" });
          return;
        }
        const resolvedStore =
          existing.store && isValidWritableStore(existing.store)
            ? existing.store
            : store ?? "default";
        const nextTags = Array.from(
          new Set([
            ...existing.tags.filter((tag) => !/^status:(open|done)$/i.test(tag)),
            "pending-note",
            targetStatus === "done" ? "status:done" : "status:open",
          ]),
        );
        const result = await provider.updateMemory({
          contentHash,
          content: existing.content,
          store: resolvedStore,
          tags: nextTags,
          memoryType: existing.memoryType ?? "pending_note",
        });
        if (!result.ok) {
          sendJson(res, 400, { error: result.message });
          return;
        }
        invalidateContextCache();
        invalidateInsightsCache();
        appendAuditEvent(
          {
            source: "paseo-web",
            action: "note-toggle",
            store: resolvedStore,
            status: "ok",
            detail: `Toggled #${contentHash.slice(0, 8)} to status:${targetStatus}`,
          },
          auditPath,
        );
        sendJson(res, 200, result);
        return;
      }

      if (method === "GET" && pathname === "/api/preferences") {
        const items = await provider.searchByTags({
          tags: ["user-preference", "user_preference", "preference"],
          matchAll: false,
          store: "global",
          limit: 40,
          timeoutMs: 5000,
        });
        sendJson(res, 200, { items });
        return;
      }

      if (method === "POST" && pathname === "/api/preferences") {
        const body = await readJsonBody(req);
        const content = typeof body.content === "string" ? body.content.trim() : "";
        if (!content) {
          sendJson(res, 400, { error: "Preference content cannot be empty" });
          return;
        }
        const result = await handleMemoryStore(
          {
            content,
            store: "global",
            memoryType: "user_preference",
            tags: ["user-preference", "global"],
            kind: "preference",
          },
          this.getSettings,
          "paseo-web",
          { dataDir, registryPath },
        );
        if (!result.ok) {
          sendJson(res, 400, { error: result.message });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      if (method === "POST" && pathname === "/api/search") {
        const body = await readJsonBody(req);
        const store: MemoryStore =
          typeof body.store === "string" && isValidQueryStore(body.store)
            ? body.store.trim().toLowerCase()
            : "all";
        const limit = typeof body.limit === "number" ? Math.min(Math.max(body.limit, 1), 50) : 25;
        const mode = body.mode === "tags" ? "tags" : "semantic";
        const query = typeof body.query === "string" ? body.query.trim() : "";
        const tags = Array.isArray(body.tags)
          ? body.tags.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : [];

        let items;
        if (mode === "tags" && tags.length > 0) {
          items = await provider.searchByTags({
            tags,
            matchAll: Boolean(body.matchAll),
            store,
            limit,
            timeoutMs: 5000,
          });
        } else if (query) {
          items = await provider.searchSemantic({
            query,
            store,
            nResults: limit,
            timeoutMs: 5000,
          });
        } else {
          items = await provider.listRecentMemories({
            store,
            limit,
            timeoutMs: 5000,
          });
        }
        sendJson(res, 200, { items, total: items.length, store });
        return;
      }

      if (method === "POST" && pathname === "/api/memories") {
        const body = await readJsonBody(req);
        const content = typeof body.content === "string" ? body.content.trim() : "";
        const store =
          typeof body.store === "string" && isValidWritableStore(body.store)
            ? body.store.trim().toLowerCase()
            : "default";
        const kindRaw = typeof body.kind === "string" ? body.kind : "memory";
        const kind =
          kindRaw === "mistake" ||
          kindRaw === "handoff" ||
          kindRaw === "note" ||
          kindRaw === "preference"
            ? kindRaw
            : "memory";
        const tags = Array.isArray(body.tags)
          ? body.tags.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
          : [];
        if (!content) {
          sendJson(res, 400, { error: "Content cannot be empty" });
          return;
        }
        const bodyMemoryType =
          typeof body.memoryType === "string" ? body.memoryType.trim() : "";
        const memoryType =
          bodyMemoryType === "milestone"
            ? "milestone"
            : kind === "memory" && tags.some((tag) => tag.toLowerCase() === "canonical")
              ? "service_baseline"
              : kind === "memory" && tags.some((tag) => tag.toLowerCase() === "milestone")
                ? "milestone"
                : kind === "mistake"
                  ? "mistake"
                  : kind === "handoff"
                    ? "handoff"
                    : kind === "note"
                      ? "pending_note"
                      : kind === "preference"
                        ? "user_preference"
                        : "decision";
        const result = await handleMemoryStore(
          { content, store, memoryType, tags, kind },
          this.getSettings,
          "paseo-web",
          { dataDir, registryPath },
        );
        if (!result.ok) {
          sendJson(res, 400, { error: result.message });
          return;
        }
        sendJson(res, 200, result);
        return;
      }

      if (method === "GET" && pathname === "/api/candidates") {
        const storeParam = url.searchParams.get("store");
        const store =
          typeof storeParam === "string" && isValidWritableStore(storeParam)
            ? storeParam.trim().toLowerCase()
            : "default";
        const minAge = Number(url.searchParams.get("minAgeDays") ?? "14");
        const limit = Number(url.searchParams.get("limit") ?? "15");
        const batch = Number(url.searchParams.get("batch") ?? "1");
        const order = url.searchParams.get("order") === "newest" ? "newest" : "oldest";
        const resCand = await provider.listConsolidationCandidates({
          store,
          minAgeDays: Number.isFinite(minAge) ? Math.max(0, Math.min(365, minAge)) : 14,
          limit: Number.isFinite(limit) ? Math.max(1, Math.min(20, limit)) : 15,
          batch: Number.isFinite(batch) ? Math.max(1, Math.trunc(batch)) : 1,
          order,
          timeoutMs: 15000,
        });
        sendJson(res, 200, { ...resCand, store });
        return;
      }

      const archiveMatch = /^\/api\/memories\/([a-zA-Z0-9_-]+)\/archive$/.exec(pathname);
      if (method === "POST" && archiveMatch) {
        const contentHash = archiveMatch[1];
        const body = await readJsonBody(req);
        if (
          body.confirm !== true ||
          typeof body.store !== "string" ||
          !isValidWritableStore(body.store)
        ) {
          sendJson(res, 400, { error: "Both valid store and confirm=true are required to archive" });
          return;
        }
        const targetStore = body.store.trim().toLowerCase();
        const resArch = await provider.archiveMemory({
          contentHash,
          store: targetStore,
          timeoutMs: 5000,
        });
        if (!resArch.ok) {
          sendJson(res, 400, { error: resArch.message });
          return;
        }
        invalidateContextCache();
        invalidateInsightsCache();
        appendAuditEvent(
          {
            source: "paseo-web",
            action: "archive",
            store: targetStore,
            status: "ok",
            detail: `Archived #${contentHash.slice(0, 8)} via Web Console`,
          },
          auditPath,
        );
        sendJson(res, 200, resArch);
        return;
      }

      const promoteMatch = /^\/api\/memories\/([a-zA-Z0-9_-]+)\/promote$/.exec(pathname);
      if (method === "POST" && promoteMatch) {
        const contentHash = promoteMatch[1];
        const body = await readJsonBody(req);
        const sourceStore =
          typeof body.sourceStore === "string" && isValidWritableStore(body.sourceStore)
            ? body.sourceStore.trim().toLowerCase()
            : "default";
        const targetStore =
          typeof body.targetStore === "string" && isValidWritableStore(body.targetStore)
            ? body.targetStore.trim().toLowerCase()
            : "work";
        const existing = await provider.getMemoryByHash({ contentHash, store: sourceStore });
        if (!existing) {
          sendJson(res, 404, { error: "Source memory not found" });
          return;
        }
        const projectTags = existing.tags.filter((tag) => /^project:/i.test(tag));
        const promotedContent = existing.content.includes("[PROMOTED CANONICAL")
          ? existing.content
          : `[PROMOTED CANONICAL | from #${contentHash.slice(0, 8)}]\n${existing.content}`;
        const nextTags = Array.from(
          new Set([
            ...projectTags,
            "canonical",
            "promoted",
            `domain:${targetStore}`,
            "agent:paseo",
          ]),
        );
        const stored = await handleMemoryStore(
          {
            content: promotedContent,
            store: targetStore,
            memoryType: "service_baseline",
            tags: nextTags,
            kind: "memory",
          },
          this.getSettings,
          "paseo-web",
          { dataDir, registryPath },
        );
        if (!stored.ok) {
          sendJson(res, 400, { error: stored.message });
          return;
        }
        appendAuditEvent(
          {
            source: "paseo-web",
            action: "promote",
            store: targetStore,
            status: "ok",
            detail: `Promoted #${contentHash.slice(0, 8)} to canonical #${stored.contentHash?.slice(0, 8) ?? "?"}`,
          },
          auditPath,
        );
        sendJson(res, 200, stored);
        return;
      }

      sendJson(res, 404, { error: "Endpoint not found" });
    } catch (err) {
      sendJson(res, 500, {
        error: err instanceof Error ? err.message : "Internal server error",
      });
    }
  }
}
