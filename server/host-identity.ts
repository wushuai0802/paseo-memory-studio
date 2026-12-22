import type { PaseoApi } from "@getpaseo/client";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Orbit Android v2.7.0+ validates strict 3-segment agent deep links:
 * paseo://h/<serverId>/agent/<agentId> (no ?query, #fragment, or whitespace).
 */
export const PASEO_AGENT_DEEP_LINK_RE = /^paseo:\/\/h\/[^/?#\s]+\/agent\/[^/?#\s]+$/;

let cachedServerId: string | null = null;

function normalizeServerId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 128) return null;
  if (/[\s/?#]/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Returns true if the URL is a valid 3-segment Paseo agent deep link.
 */
export function isValidPaseoAgentDeepLink(url: string | null | undefined): boolean {
  if (typeof url !== "string") return false;
  return PASEO_AGENT_DEEP_LINK_RE.test(url);
}

/**
 * Builds a validated paseo://h/<serverId>/agent/<agentId> deep link, or null if invalid.
 */
export function buildAgentDeepLink(
  serverId: string | null | undefined,
  agentId: string | null | undefined,
): string | null {
  const s = normalizeServerId(serverId);
  const a = typeof agentId === "string" ? agentId.trim() : "";
  if (!s || !a) return null;
  const candidate = `paseo://h/${encodeURIComponent(s)}/agent/${encodeURIComponent(a)}`;
  return isValidPaseoAgentDeepLink(candidate) ? candidate : null;
}

/**
 * Builds a mobile-friendly Web Studio handoff URL (never embeds plaintext tokens).
 */
export function buildMobileConsoleHandoffUrl(
  baseUrl: string | null | undefined,
  agentId?: string | null,
): string | null {
  if (typeof baseUrl !== "string") return null;
  const trimmed = baseUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.pathname = "/";
    parsed.search = "";
    parsed.hash = "";
    parsed.searchParams.set("tab", "handoff");
    const aid = typeof agentId === "string" ? agentId.trim() : "";
    if (aid) {
      parsed.searchParams.set("agentId", aid);
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Clears the process-level serverId cache (for isolated unit tests).
 */
export function resetHostServerIdCache(): void {
  cachedServerId = null;
}

/**
 * Dynamically resolves the local Paseo daemon serverId with zero hardcoding:
 * 1. Prefer paseo.hosts.list().self.serverId;
 * 2. Fall back to <PASEO_HOME | ~/.paseo>/server-id;
 * 3. Return null gracefully when unavailable.
 */
export async function resolveHostServerId(
  paseo?: PaseoApi | null,
  options: {
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    bypassCache?: boolean;
  } = {},
): Promise<string | null> {
  if (!options.bypassCache && cachedServerId) {
    return cachedServerId;
  }

  if (paseo && typeof paseo.hosts?.list === "function") {
    try {
      const dir = await paseo.hosts.list();
      const fromSdk = normalizeServerId(dir?.self?.serverId);
      if (fromSdk) {
        if (!options.bypassCache) {
          cachedServerId = fromSdk;
        }
        return fromSdk;
      }
    } catch {
      // fall through to local file fallback
    }
  }

  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? homedir();
  const paseoHome = (env.PASEO_HOME || "").trim() || join(homeDir, ".paseo");
  const serverIdPath = join(paseoHome, "server-id");
  try {
    if (existsSync(serverIdPath)) {
      const raw = readFileSync(serverIdPath, "utf8");
      const firstLine = raw.split(/\r?\n/, 1)[0] ?? "";
      const fromFile = normalizeServerId(firstLine);
      if (fromFile) {
        if (!options.bypassCache) {
          cachedServerId = fromFile;
        }
        return fromFile;
      }
    }
  } catch {
    // ignore read failure and degrade gracefully
  }

  return null;
}
