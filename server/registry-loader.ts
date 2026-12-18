import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_LOW_SIGNAL_EXACT,
  DEFAULT_PROJECT_REGISTRY,
  DEFAULT_SENSITIVE_PATH_PATTERNS,
  type MemoryProjectRegistry,
  type ProjectRegistryEntry,
} from "../shared/project-registry.js";
import {
  canonicalProjectSlug,
  detectSensitiveWorkspacePath,
  isValidWritableStore,
  normalizeWritableStore,
  resolveWorkspaceMemoryScope,
  type WorkspaceMemoryScope,
} from "../shared/workspace-map.js";
import { resolvePluginDataDir } from "./usage-probe.js";

let cachedRegistry: {
  filePath: string;
  mtimeMs: number;
  registry: MemoryProjectRegistry;
  sourceLabel: string;
} | null = null;

export function resolveDefaultRegistryPath(
  env: NodeJS.ProcessEnv = process.env,
  customPath?: string,
): string {
  const explicit = (customPath ?? "").trim() || (env.MEMORY_STUDIO_REGISTRY_PATH ?? "").trim();
  if (explicit) return explicit;
  return join(resolvePluginDataDir(env), "projects.json");
}

function sanitizeRegistry(raw: unknown): MemoryProjectRegistry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.projects)) {
    return null;
  }

  const projects: ProjectRegistryEntry[] = [];
  for (const item of obj.projects) {
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    if (
      typeof p.projectSlug !== "string" ||
      typeof p.label !== "string" ||
      typeof p.store !== "string" ||
      !isValidWritableStore(p.store) ||
      !Array.isArray(p.pathPatterns)
    ) {
      continue;
    }
    const slug = canonicalProjectSlug(p.projectSlug);
    const store = normalizeWritableStore(p.store);
    const slotPrefix =
      typeof p.slotPrefix === "string" && p.slotPrefix.trim()
        ? p.slotPrefix.trim()
        : `slot:${slug}:`;
    projects.push({
      projectSlug: slug,
      label: p.label.trim() || slug,
      store,
      slotPrefix,
      pathPatterns: p.pathPatterns.filter((x): x is string => typeof x === "string" && Boolean(x.trim())),
      legacyTags: Array.isArray(p.legacyTags)
        ? p.legacyTags.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
        : [],
    });
  }

  const sensitivePatterns = Array.isArray(obj.sensitivePathPatterns)
    ? obj.sensitivePathPatterns.filter((x): x is string => typeof x === "string" && Boolean(x.trim()))
    : DEFAULT_SENSITIVE_PATH_PATTERNS;

  const mergedSensitive = Array.from(
    new Set([...DEFAULT_SENSITIVE_PATH_PATTERNS, ...sensitivePatterns]),
  );

  return {
    version: typeof obj.version === "number" ? obj.version : 1,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date().toISOString().slice(0, 10),
    projects,
    sensitivePathPatterns: mergedSensitive,
    lowSignalExact: Array.isArray(obj.lowSignalExact)
      ? obj.lowSignalExact.filter((x): x is string => typeof x === "string")
      : DEFAULT_LOW_SIGNAL_EXACT,
  };
}

export function clearRegistryLoaderCache(): void {
  cachedRegistry = null;
}

/**
 * Loads user project registry JSON with mtime caching and fail-open fallback to
 * the clean embedded default registry.
 */
export function getLiveProjectRegistry(options?: {
  filePath?: string;
  env?: NodeJS.ProcessEnv;
}): {
  registry: MemoryProjectRegistry;
  sourceLabel: string;
  filePath: string;
} {
  const env = options?.env ?? process.env;
  const filePath = resolveDefaultRegistryPath(env, options?.filePath);
  try {
    const stat = statSync(filePath);
    if (
      cachedRegistry &&
      cachedRegistry.filePath === filePath &&
      cachedRegistry.mtimeMs === stat.mtimeMs
    ) {
      return {
        registry: cachedRegistry.registry,
        sourceLabel: cachedRegistry.sourceLabel,
        filePath,
      };
    }

    const rawText = readFileSync(filePath, "utf8").replace(/^\uFEFF/, "");
    const parsed = sanitizeRegistry(JSON.parse(rawText));
    if (parsed) {
      cachedRegistry = {
        filePath,
        mtimeMs: stat.mtimeMs,
        registry: parsed,
        sourceLabel: `file:${filePath}`,
      };
      return { registry: parsed, sourceLabel: cachedRegistry.sourceLabel, filePath };
    }
    console.warn("[memory-studio] invalid registry schema, falling back to embedded default");
  } catch {
    // Missing registry file is normal for fresh installations.
  }

  return {
    registry: DEFAULT_PROJECT_REGISTRY,
    sourceLabel: "embedded-default",
    filePath,
  };
}

export function saveProjectRegistry(
  registry: MemoryProjectRegistry,
  filePath?: string,
  env: NodeJS.ProcessEnv = process.env,
): MemoryProjectRegistry {
  const target = resolveDefaultRegistryPath(env, filePath);
  const sanitized = sanitizeRegistry({
    ...registry,
    updatedAt: new Date().toISOString().slice(0, 10),
  }) ?? {
    ...DEFAULT_PROJECT_REGISTRY,
    updatedAt: new Date().toISOString().slice(0, 10),
  };

  mkdirSync(dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(sanitized, null, 2)}\n`, "utf8");
  renameSync(tmp, target);
  clearRegistryLoaderCache();
  return sanitized;
}

export function upsertProjectRegistryEntry(
  input: {
    projectSlug?: string;
    label: string;
    store?: string;
    pathPatterns?: string[];
    legacyTags?: string[];
  },
  options?: { filePath?: string; env?: NodeJS.ProcessEnv },
): { registry: MemoryProjectRegistry; entry: ProjectRegistryEntry } {
  const { registry, filePath } = getLiveProjectRegistry(options);
  const slug = canonicalProjectSlug(input.projectSlug || input.label);
  const store = normalizeWritableStore(input.store, "work");
  const pathPatterns = (input.pathPatterns ?? [])
    .map((p) => p.trim().replace(/\\/g, "/"))
    .filter(Boolean);
  const legacyTags = Array.from(
    new Set(
      [slug, ...(input.legacyTags ?? [])]
        .map((t) => t.trim())
        .filter(Boolean),
    ),
  );

  const entry: ProjectRegistryEntry = {
    projectSlug: slug,
    label: input.label.trim() || slug,
    store,
    slotPrefix: `slot:${slug}:`,
    pathPatterns,
    legacyTags,
  };

  const nextProjects = [...registry.projects];
  const idx = nextProjects.findIndex((p) => p.projectSlug === slug);
  if (idx >= 0) {
    nextProjects[idx] = entry;
  } else {
    nextProjects.push(entry);
  }

  const saved = saveProjectRegistry(
    {
      ...registry,
      projects: nextProjects,
    },
    filePath,
    options?.env,
  );
  return { registry: saved, entry };
}

export function deleteProjectRegistryEntry(
  slug: string,
  options?: { filePath?: string; env?: NodeJS.ProcessEnv },
): { removed: boolean; registry: MemoryProjectRegistry } {
  const { registry, filePath } = getLiveProjectRegistry(options);
  const target = canonicalProjectSlug(slug);
  const nextProjects = registry.projects.filter(
    (p) => p.projectSlug !== target && p.projectSlug !== slug,
  );
  if (nextProjects.length === registry.projects.length) {
    return { removed: false, registry };
  }
  const saved = saveProjectRegistry(
    {
      ...registry,
      projects: nextProjects,
    },
    filePath,
    options?.env,
  );
  return { removed: true, registry: saved };
}

export function resolveLiveWorkspaceScope(
  cwd: string | null | undefined,
  options?: { filePath?: string; env?: NodeJS.ProcessEnv },
): { scope: WorkspaceMemoryScope; registrySource: string } {
  const { registry, sourceLabel } = getLiveProjectRegistry(options);
  return {
    scope: resolveWorkspaceMemoryScope(cwd, registry),
    registrySource: sourceLabel,
  };
}

export function isLiveSensitiveWorkspacePath(
  cwd: string | null | undefined,
  options?: { filePath?: string; env?: NodeJS.ProcessEnv },
): { blocked: boolean; matchedPattern: string | null } {
  const { registry } = getLiveProjectRegistry(options);
  return detectSensitiveWorkspacePath(cwd, registry);
}
