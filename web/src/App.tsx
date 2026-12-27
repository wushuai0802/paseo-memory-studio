import {
  ArrowRightLeft,
  BookOpen,
  Command as CommandIcon,
  Database,
  FolderGit2,
  HelpCircle,
  Languages,
  Lock,
  LogOut,
  Radar,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  SunMoon,
  Type,
  Workflow,
} from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiRequestError } from "./api";
import { CommandPalette } from "./components/CommandPalette";
import { PlainGuideDrawer } from "./components/PlainGuideDrawer";
import { RadarModal } from "./components/RadarModal";
import {
  loadStoredWebLocale,
  normalizeWebLocale,
  pick,
  saveStoredWebLocale,
  storageModeLabel,
} from "./i18n";
import type {
  BotsResponse,
  FontDensity,
  GlossaryTopic,
  MainView,
  ProjectRegistryEntry,
  QuotaRadarSnapshotResponse,
  StatusResponse,
  TriageDraft,
  WebLocale,
  WorkspaceInsightsBundle,
} from "./types";
import { CleanupAndGuardView } from "./views/CleanupAndGuardView";
import { HabitsView } from "./views/HabitsView";
import { HandoffGuardView } from "./views/HandoffGuardView";
import { HubView } from "./views/HubView";
import { ProjectsView } from "./views/ProjectsView";

const DENSITY_KEY = "memory-studio-density";
const THEME_KEY = "memory-studio-theme";
const DENSITY_ORDER: FontDensity[] = ["compact", "comfortable", "large"];

function readInitialRouteParams(): { view: MainView; agentId: string | null; radarOpen: boolean } {
  try {
    const params = new URLSearchParams(window.location.search);
    const rawTab = (params.get("tab") ?? "").trim().toLowerCase();
    const rawAgentId = (params.get("agentId") ?? "").trim() || null;
    const radarOpen = params.get("radar") === "1";
    if (
      rawTab === "hub" ||
      rawTab === "projects" ||
      rawTab === "habits" ||
      rawTab === "cleanup" ||
      rawTab === "handoff"
    ) {
      return { view: rawTab, agentId: rawAgentId, radarOpen };
    }
    if (rawAgentId) {
      return { view: "handoff", agentId: rawAgentId, radarOpen };
    }
    return { view: "hub", agentId: null, radarOpen };
  } catch {
    // ignore URL parse errors
  }
  return { view: "hub", agentId: null, radarOpen: false };
}

function consumeHashAccessToken(): string | null {
  try {
    const rawHash = window.location.hash;
    if (!rawHash || rawHash.length < 2) return null;
    const params = new URLSearchParams(rawHash.slice(1));
    const token = params.get("token")?.trim() ?? "";
    if (!token) return null;
    // Strip the fragment immediately so the access token never lingers in the address bar or history.
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
    return token;
  } catch {
    return null;
  }
}

export default function App() {
  const [locale, setLocale] = useState<WebLocale>(() => loadStoredWebLocale() ?? "en");
  const [localePinnedByUser, setLocalePinnedByUser] = useState(() => loadStoredWebLocale() !== null);
  const [density, setDensity] = useState<FontDensity>(() => {
    try {
      const saved = window.localStorage.getItem(DENSITY_KEY) as FontDensity | null;
      return saved && DENSITY_ORDER.includes(saved) ? saved : "comfortable";
    } catch {
      return "comfortable";
    }
  });
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    try {
      return window.localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";
    } catch {
      return "dark";
    }
  });

  const initialRoute = useMemo(() => readInitialRouteParams(), []);
  const [view, setView] = useState<MainView>(initialRoute.view);
  const [handoffAgentId] = useState<string | null>(initialRoute.agentId);
  const [selectedProjectSlug, setSelectedProjectSlug] = useState<string | null>(null);
  const [cleanupStoreFilter, setCleanupStoreFilter] = useState<string>("all");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [radarOpen, setRadarOpen] = useState(initialRoute.radarOpen);
  const [draftSeed, setDraftSeed] = useState<string | undefined>(undefined);
  const [resetSignal, setResetSignal] = useState(0);

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [projects, setProjects] = useState<ProjectRegistryEntry[]>([]);
  const [insights, setInsights] = useState<WorkspaceInsightsBundle | null>(null);
  const [botsResp, setBotsResp] = useState<BotsResponse | null>(null);
  const [drafts, setDrafts] = useState<TriageDraft[]>([]);
  const [glossaryTopics, setGlossaryTopics] = useState<GlossaryTopic[]>([]);
  const [radar, setRadar] = useState<QuotaRadarSnapshotResponse | null>(null);
  const [loadingRadar, setLoadingRadar] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const [authState, setAuthState] = useState<"checking" | "locked" | "authenticated">("checking");
  const [authRequired, setAuthRequired] = useState(false);
  const [pluginVersion, setPluginVersion] = useState("1.3.0");
  const [tokenInput, setTokenInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.density = density;
    try {
      window.localStorage.setItem(DENSITY_KEY, density);
    } catch {
      // ignore
    }
  }, [density]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "1") setView("hub");
      if (e.key === "2") setView("projects");
      if (e.key === "3") setView("habits");
      if (e.key === "4") setView("cleanup");
      if (e.key === "5") setView("handoff");
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  function clearSessionData() {
    setStatus(null);
    setProjects([]);
    setInsights(null);
    setBotsResp(null);
    setDrafts([]);
    setGlossaryTopics([]);
    setRadar(null);
    setRadarOpen(false);
  }

  function handleUnauthorized(targetLocale: WebLocale) {
    clearSessionData();
    setAuthRequired(true);
    setAuthState("locked");
    setAuthError(
      pick(
        targetLocale,
        "Session expired or access token was rotated. Please unlock again.",
        "会话已过期或访问令牌已轮换，请重新输入令牌解锁。",
      ),
    );
  }

  async function refreshRadar(targetLocale = locale) {
    setLoadingRadar(true);
    try {
      const radarRes = await api.getRadar(targetLocale);
      setRadar(radarRes);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        handleUnauthorized(targetLocale);
      }
      // ignore other transient radar failures
    } finally {
      setLoadingRadar(false);
    }
  }

  async function refreshAll(forceInsights = false, targetLocale = locale) {
    setRefreshing(true);
    try {
      const [statusRes, projRes, insightsRes, botsRes, draftsRes, glossaryRes, radarRes] =
        await Promise.all([
          api.getStatus(),
          api.getProjects(),
          api.getInsights(forceInsights, targetLocale),
          api.getBots(),
          api.getDrafts(),
          api.getGlossary(targetLocale),
          api.getRadar(targetLocale),
        ]);
      setStatus(statusRes);
      if (statusRes.pluginVersion) {
        setPluginVersion(statusRes.pluginVersion);
      }
      setProjects(projRes.projects);
      setInsights(insightsRes);
      setBotsResp(botsRes);
      setDrafts(draftsRes.drafts);
      setGlossaryTopics(glossaryRes.topics);
      setRadar(radarRes);

      if (!localePinnedByUser && statusRes.locale) {
        const serverLocale = normalizeWebLocale(statusRes.locale);
        if (serverLocale !== targetLocale) {
          setLocale(serverLocale);
        }
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) {
        handleUnauthorized(targetLocale);
      }
      // ignore other transient reload failures
    } finally {
      setRefreshing(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    async function bootstrapAuth() {
      const hashToken = consumeHashAccessToken();
      let loginError: string | null = null;
      if (hashToken) {
        try {
          await api.loginWithToken(hashToken);
        } catch (err) {
          loginError =
            err instanceof Error
              ? err.message
              : pick(locale, "Invalid access token", "访问令牌无效");
        }
      }
      try {
        const auth = await api.getAuthStatus();
        if (cancelled) return;
        setAuthRequired(auth.authRequired);
        if (auth.pluginVersion) {
          setPluginVersion(auth.pluginVersion);
        }
        if (!localePinnedByUser && auth.locale) {
          setLocale(normalizeWebLocale(auth.locale));
        }
        if (auth.authenticated) {
          setAuthError(null);
          setAuthState("authenticated");
        } else {
          setAuthError(loginError);
          setAuthState("locked");
        }
      } catch {
        if (cancelled) return;
        setAuthRequired(true);
        setAuthError(
          loginError ??
            pick(
              locale,
              "Unable to verify session status. Please unlock with your access token.",
              "无法校验登录状态，请使用访问令牌解锁。",
            ),
        );
        setAuthState("locked");
      }
    }
    void bootstrapAuth();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (authState !== "authenticated") return;
    void refreshAll(false, locale);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authState, locale]);

  async function handleUnlockSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const candidate = tokenInput.trim();
    if (!candidate) {
      setAuthError(
        pick(locale, "Please enter the remote access token.", "请输入远端访问令牌。"),
      );
      return;
    }
    setAuthSubmitting(true);
    setAuthError(null);
    try {
      await api.loginWithToken(candidate);
      setTokenInput("");
      const auth = await api.getAuthStatus();
      setAuthRequired(auth.authRequired);
      setAuthState(auth.authenticated ? "authenticated" : "locked");
      if (!auth.authenticated) {
        setAuthError(
          pick(locale, "Authentication failed. Please retry.", "认证未通过，请重试。"),
        );
      }
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : pick(locale, "Invalid access token", "访问令牌无效"),
      );
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleLockOut() {
    try {
      await api.logout();
    } catch {
      // ignore logout error and clear local view anyway
    }
    clearSessionData();
    setAuthError(null);
    setAuthState("locked");
  }

  const radarDotClass = useMemo(() => {
    if (radar?.details?.some((d) => d.tone === "danger")) return "bg-rose-400";
    if (radar?.details?.some((d) => d.tone === "warning")) return "bg-amber-400";
    if (radar?.active) return "bg-emerald-400";
    if (radar?.expired) return "bg-amber-400/60";
    return "bg-[var(--text-muted)]";
  }, [radar]);

  const knownStores = useMemo(() => {
    const set = new Set<string>(["work", "personal", "global", "default"]);
    for (const p of projects) {
      if (p.store) set.add(p.store.toLowerCase());
    }
    for (const key of Object.keys(insights?.stats.storeTotals ?? {})) {
      if (key && key !== "all") set.add(key.toLowerCase());
    }
    return [...set];
  }, [projects, insights]);

  function toggleLocale() {
    const next: WebLocale = locale === "en" ? "zh-CN" : "en";
    setLocalePinnedByUser(true);
    saveStoredWebLocale(next);
    setLocale(next);
  }

  function cycleDensity() {
    const idx = DENSITY_ORDER.indexOf(density);
    setDensity(DENSITY_ORDER[(idx + 1) % DENSITY_ORDER.length]);
  }

  function handleResetLayout() {
    try {
      for (const k of Object.keys(window.localStorage)) {
        if (k.startsWith("memory-studio-hub-") || k.startsWith("memory-studio-projects-")) {
          window.localStorage.removeItem(k);
        }
      }
    } catch {
      // ignore
    }
    setResetSignal((n) => n + 1);
  }

  function openProjectDetail(slug: string) {
    setSelectedProjectSlug(slug);
    setView("projects");
  }

  if (authState === "checking") {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)] p-4">
        <div className="text-sm text-[var(--text-secondary)]">
          {pick(locale, "Verifying session...", "正在校验会话状态...")}
        </div>
      </div>
    );
  }

  if (authState === "locked") {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-[var(--bg-canvas)] text-[var(--text-primary)] p-4">
        <div className="w-full max-w-md rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xl space-y-5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent)]/40 flex items-center justify-center">
                <Lock className="h-5 w-5 text-[var(--accent)]" />
              </div>
              <div>
                <h1 className="text-base font-bold tracking-tight">
                  {pick(locale, "Memory Studio", "记忆工作台 Memory Studio")}
                </h1>
                <p className="text-xs text-[var(--text-muted)]">
                  {pick(
                    locale,
                    `Remote access authentication · v${pluginVersion}`,
                    `远端访问安全认证 · v${pluginVersion}`,
                  )}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={toggleLocale}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
            >
              <Languages className="h-3.5 w-3.5 text-[var(--accent)]" />
              <span>{locale === "zh-CN" ? "中文" : "EN"}</span>
            </button>
          </div>

          <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
            {pick(
              locale,
              "Non-loopback access requires your local Access Token. Open the unlock link from Paseo Settings > Memory Studio, or paste the token below to start an HttpOnly session.",
              "非本机回环访问需要验证本地访问令牌。请使用 Paseo 设置 > 记忆工作台中的一键解锁链接，或在下方粘贴访问令牌换取安全会话。",
            )}
          </p>

          <form onSubmit={(e) => void handleUnlockSubmit(e)} className="space-y-3">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-[var(--text-secondary)]">
                {pick(locale, "Access Token", "访问令牌")}
              </span>
              <input
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                autoComplete="off"
                placeholder={pick(locale, "Paste 64-character access token", "粘贴 64 位访问令牌")}
                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-2)] px-3 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
              />
            </label>

            {authError && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={authSubmitting}
              className="w-full rounded-xl bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-60 cursor-pointer"
            >
              {authSubmitting
                ? pick(locale, "Unlocking...", "正在解锁...")
                : pick(locale, "Unlock Console", "解锁工作台")}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh lg:h-dvh flex flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* 顶栏 */}
      <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 lg:px-4 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="h-7 w-7 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent)]/40 flex items-center justify-center">
            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
          </div>
          <div className="flex items-baseline gap-2">
            <h1 className="text-sm font-bold tracking-tight">
              {pick(locale, "Memory Studio", "记忆工作台 Memory Studio")}
            </h1>
            <span className="text-[11px] text-[var(--text-muted)]">
              v{status?.pluginVersion ?? pluginVersion}
            </span>
          </div>

          <div
            className="hidden sm:inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] bg-[var(--bg-surface-2)] border border-[var(--border-subtle)]"
            title={status?.health.error ?? status?.health.status ?? "ready"}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                status?.health.ok ? "bg-emerald-400" : "bg-amber-400"
              }`}
            />
            <Database className="h-3 w-3 text-[var(--accent)]" />
            <span>{storageModeLabel(status?.health.storageMode, locale)}</span>
            {typeof status?.health.totalMemories === "number" && (
              <span className="text-[var(--text-muted)]">· {status.health.totalMemories}</span>
            )}
          </div>
        </div>

        {/* 主视图导航 */}
        <nav className="flex items-center gap-1 bg-[var(--bg-surface-2)] p-1 rounded-xl border border-[var(--border-subtle)]">
          {(
            [
              { id: "hub", icon: Workflow, en: "Hub", zh: "中心导图" },
              { id: "projects", icon: FolderGit2, en: "Projects", zh: "项目待办" },
              { id: "habits", icon: BookOpen, en: "Habits", zh: "习惯避坑" },
              { id: "cleanup", icon: ShieldAlert, en: "Cleanup & Guard", zh: "检索审计" },
              { id: "handoff", icon: ArrowRightLeft, en: "Handoff", zh: "交接护栏" },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = view === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setView(tab.id)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden md:inline">{pick(locale, tab.en, tab.zh)}</span>
              </button>
            );
          })}
        </nav>

        {/* 工具栏 */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              setRadarOpen(true);
              void refreshRadar(locale);
            }}
            title={pick(locale, "Quota & Reset Radar", "额度与重置雷达")}
            className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <span className={`h-1.5 w-1.5 rounded-full ${radarDotClass}`} />
            <Radar className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span className="hidden lg:inline">{pick(locale, "Radar", "雷达")}</span>
          </button>

          <button
            type="button"
            onClick={toggleLocale}
            title={pick(locale, "Switch language (EN / 中文)", "切换界面语言（英文 / 中文）")}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <Languages className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>{locale === "zh-CN" ? "中文" : "EN"}</span>
          </button>

          <button
            type="button"
            onClick={cycleDensity}
            title={pick(locale, `Text size: ${density}`, `文字密度：${density}`)}
            className="p-1.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <Type className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
            title={pick(locale, "Toggle theme", "切换明暗主题")}
            className="p-1.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <SunMoon className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={handleResetLayout}
            title={pick(locale, "Reset panel layout", "重置分栏与导图位置")}
            className="hidden sm:inline-flex p-1.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            title={pick(locale, "Plain-language guide", "白话引导")}
            className="p-1.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <HelpCircle className="h-3.5 w-3.5 text-[var(--accent)]" />
          </button>

          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            title="Ctrl+K / Cmd+K"
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <CommandIcon className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">K</span>
          </button>

          <button
            type="button"
            onClick={() => void refreshAll(true)}
            disabled={refreshing}
            title={pick(locale, "Refresh now", "立即刷新")}
            className="p-1.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
          </button>

          {authRequired && (
            <button
              type="button"
              onClick={() => void handleLockOut()}
              title={pick(locale, "Lock session", "锁定并退出会话")}
              className="p-1.5 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] cursor-pointer"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* 主内容区 */}
      <main className="flex-1 min-h-0 p-3 lg:p-4 overflow-y-auto lg:overflow-hidden">
        {view === "hub" && (
          <HubView
            locale={locale}
            insights={insights}
            botsResp={botsResp}
            drafts={drafts}
            draftTextSeed={draftSeed}
            resetSignal={resetSignal}
            onRefresh={() => void refreshAll(true)}
            onSelectProject={openProjectDetail}
            onOpenProjects={() => setView("projects")}
            onOpenHabits={() => setView("habits")}
            onOpenCleanup={(store) => {
              setCleanupStoreFilter(store || "all");
              setView("cleanup");
            }}
          />
        )}

        {view === "projects" && (
          <ProjectsView
            locale={locale}
            projects={projects}
            selectedSlug={selectedProjectSlug}
            onSelectSlug={setSelectedProjectSlug}
            onRegistryChanged={() => void refreshAll(true)}
            resetSignal={resetSignal}
          />
        )}

        {view === "habits" && (
          <div className="h-full overflow-y-auto">
            <HabitsView
              locale={locale}
              projects={projects}
              knownStores={knownStores}
              onChanged={() => void refreshAll(true)}
            />
          </div>
        )}

        {view === "cleanup" && (
          <div className="h-full overflow-y-auto">
            <CleanupAndGuardView
              locale={locale}
              knownStores={knownStores}
              initialStoreFilter={cleanupStoreFilter}
              onChanged={() => void refreshAll(true)}
            />
          </div>
        )}

        {view === "handoff" && (
          <div className="h-full overflow-y-auto">
            <HandoffGuardView
              locale={locale}
              initialAgentId={handoffAgentId}
              knownStores={knownStores}
              onUnauthorized={() => {
                clearSessionData();
                setAuthRequired(true);
                setAuthState("locked");
              }}
            />
          </div>
        )}
      </main>

      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        locale={locale}
        projects={projects}
        suggestions={insights?.suggestions ?? []}
        drafts={drafts}
        onNavigate={setView}
        onSelectProject={openProjectDetail}
        onOpenGuide={() => setGuideOpen(true)}
        onToggleTheme={() => setTheme((t) => (t === "dark" ? "light" : "dark"))}
        onToggleLocale={toggleLocale}
        onToggleDensity={cycleDensity}
        onRefresh={() => void refreshAll(true)}
        onStageThought={(text) => {
          setDraftSeed(text);
          setView("hub");
        }}
      />

      <PlainGuideDrawer
        open={guideOpen}
        onClose={() => setGuideOpen(false)}
        locale={locale}
        topics={glossaryTopics}
        totalMemories={status?.health.totalMemories ?? null}
      />

      <RadarModal
        open={radarOpen}
        locale={locale}
        radar={radar}
        loading={loadingRadar}
        onClose={() => setRadarOpen(false)}
        onRefresh={() => refreshRadar(locale)}
        onRadarUpdated={setRadar}
      />
    </div>
  );
}
