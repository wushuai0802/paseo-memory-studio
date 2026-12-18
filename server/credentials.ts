import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface MemoryCredentials {
  endpoint: string;
  apiKey: string;
  source: "env" | "codex-config" | "antigravity-config" | "claude-config";
}

function normalizeEndpoint(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) return null;
  return trimmed;
}

async function readJsonSafe(filePath: string): Promise<Record<string, unknown> | null> {
  try {
    const raw = await readFile(filePath, "utf8");
    const clean = raw.replace(/^\uFEFF/, "");
    const parsed = JSON.parse(clean);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function resolveMemoryCredentials(options?: {
  endpointOverride?: string;
  allowToolCredentialProbe?: boolean;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}): Promise<MemoryCredentials | null> {
  const env = options?.env ?? process.env;
  const home = options?.homeDir || env.USERPROFILE || homedir();
  const override = normalizeEndpoint(options?.endpointOverride);

  // 1. Explicit daemon environment variables
  const envKey = env.MCP_MEMORY_API_KEY?.trim();
  if (envKey) {
    const envEndpoint = override ?? normalizeEndpoint(env.MCP_MEMORY_ENDPOINT);
    if (envEndpoint) {
      return { endpoint: envEndpoint, apiKey: envKey, source: "env" };
    }
  }

  // 2. Optional legacy local tool configuration probe (disabled by default)
  if (!options?.allowToolCredentialProbe) {
    return null;
  }

  const codexCfg = await readJsonSafe(join(home, ".codex", "memory-service", "config.json"));
  if (codexCfg && typeof codexCfg.apiKey === "string" && codexCfg.apiKey.trim()) {
    const ep =
      override ??
      normalizeEndpoint(typeof codexCfg.endpoint === "string" ? codexCfg.endpoint : null);
    if (ep) {
      return { endpoint: ep, apiKey: codexCfg.apiKey.trim(), source: "codex-config" };
    }
  }

  const agyCfg = await readJsonSafe(join(home, ".gemini", "config", "mcp_config.json"));
  const servers = agyCfg?.mcpServers as Record<string, Record<string, unknown>> | undefined;
  const memServer = servers?.memory;
  if (memServer) {
    const headers = memServer.headers as Record<string, unknown> | undefined;
    const auth = typeof headers?.Authorization === "string" ? headers.Authorization : "";
    const bearerMatch = /^Bearer\s+(.+)$/i.exec(auth.trim());
    const urlStr = typeof memServer.url === "string" ? memServer.url.replace(/\/mcp\/?$/i, "") : "";
    const ep = override ?? normalizeEndpoint(urlStr);
    if (ep && bearerMatch?.[1]?.trim()) {
      return {
        endpoint: ep,
        apiKey: bearerMatch[1].trim(),
        source: "antigravity-config",
      };
    }
  }

  const claudeCfg = await readJsonSafe(join(home, ".claude", "hooks", "config.json"));
  const memService = claudeCfg?.memoryService as Record<string, Record<string, unknown>> | undefined;
  const httpCfg = memService?.http;
  if (httpCfg && typeof httpCfg.apiKey === "string" && httpCfg.apiKey.trim()) {
    const ep =
      override ??
      normalizeEndpoint(typeof httpCfg.endpoint === "string" ? httpCfg.endpoint : null);
    if (ep) {
      return { endpoint: ep, apiKey: httpCfg.apiKey.trim(), source: "claude-config" };
    }
  }

  return null;
}
