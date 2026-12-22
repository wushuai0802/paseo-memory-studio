import { Command } from "cmdk";
import {
  ArrowRightLeft,
  BookOpen,
  FolderGit2,
  Languages,
  RefreshCw,
  Search,
  ShieldAlert,
  Sparkles,
  SunMoon,
  Workflow,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../api";
import { pick, storeDisplayName } from "../i18n";
import type {
  MainView,
  MemoryItem,
  ProjectRegistryEntry,
  TriageDraft,
  WebLocale,
  WorkspaceSuggestion,
} from "../types";

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locale: WebLocale;
  projects: ProjectRegistryEntry[];
  suggestions: WorkspaceSuggestion[];
  drafts: TriageDraft[];
  onNavigate: (view: MainView) => void;
  onSelectProject: (slug: string) => void;
  onOpenGuide: (topicId?: string) => void;
  onToggleTheme: () => void;
  onToggleLocale: () => void;
  onToggleDensity: () => void;
  onRefresh: () => void;
  onStageThought: (text: string) => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  locale,
  projects,
  suggestions,
  drafts,
  onNavigate,
  onSelectProject,
  onOpenGuide,
  onToggleTheme,
  onToggleLocale,
  onToggleDensity,
  onRefresh,
  onStageThought,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<MemoryItem[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setSearchResults([]);
      return;
    }
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(async () => {
      try {
        const res = await api.searchMemories({
          query: trimmed,
          store: "all",
          mode: "semantic",
          limit: 6,
        });
        if (!cancelled) {
          setSearchResults(res.items);
        }
      } catch {
        if (!cancelled) {
          setSearchResults([]);
        }
      } finally {
        if (!cancelled) {
          setSearching(false);
        }
      }
    }, 240);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  if (!open) return null;

  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label={pick(locale, "Command Palette", "全局命令面板")}
    >
      <div className="flex items-center border-b border-[var(--border-subtle)] px-3">
        <Search className="h-4 w-4 text-[var(--text-muted)] shrink-0" />
        <Command.Input
          value={query}
          onValueChange={setQuery}
          placeholder={pick(
            locale,
            "Jump to view, search memories, switch project, or stage thought...",
            "跳转视图、检索记忆、切换项目，或直接暂存思考草稿...",
          )}
        />
      </div>
      <Command.List>
        <Command.Empty>
          {searching
            ? pick(locale, "Searching local/remote memory store...", "正在检索记忆库...")
            : pick(locale, "No matching commands or memories.", "未找到匹配的命令或记忆。")}
        </Command.Empty>

        {query.trim().length >= 3 && (
          <Command.Group heading={pick(locale, "Quick Capture", "快速捕捉")}>
            <Command.Item
              value={`stage-draft ${query}`}
              onSelect={() => {
                onStageThought(query.trim());
                onOpenChange(false);
              }}
            >
              <span className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                {pick(locale, "Stage as Triage Draft:", "暂存为分诊草稿：")}
                <strong className="truncate max-w-[300px]">{query.trim()}</strong>
              </span>
              <span className="text-xs text-[var(--text-muted)]">Draft</span>
            </Command.Item>
          </Command.Group>
        )}

        {searchResults.length > 0 && (
          <Command.Group heading={pick(locale, "Memory Search Results", "记忆检索结果")}>
            {searchResults.map((item) => (
              <Command.Item
                key={item.contentHash}
                value={`mem-${item.contentHash} ${item.content}`}
                onSelect={() => {
                  onNavigate("cleanup");
                  onOpenChange(false);
                }}
              >
                <span className="truncate max-w-[440px]">{item.content}</span>
                <span className="text-xs px-2 py-0.5 rounded bg-[var(--bg-surface-2)] text-[var(--text-muted)] shrink-0">
                  {storeDisplayName(item.store ?? "default", locale)}
                </span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        <Command.Group heading={pick(locale, "Views", "工作台视图")}>
          <Command.Item
            value="view hub capture overview mindmap"
            onSelect={() => {
              onNavigate("hub");
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <Workflow className="h-4 w-4 text-[var(--accent)]" />
              {pick(locale, "Hub & Mindmap", "中心导图与全局总览")}
            </span>
            <kbd className="text-xs text-[var(--text-muted)]">1</kbd>
          </Command.Item>
          <Command.Item
            value="view projects workspaces todos context preview"
            onSelect={() => {
              onNavigate("projects");
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <FolderGit2 className="h-4 w-4 text-emerald-400" />
              {pick(locale, "Projects & Todos", "项目分区与待办预览")}
            </span>
            <kbd className="text-xs text-[var(--text-muted)]">2</kbd>
          </Command.Item>
          <Command.Item
            value="view habits preferences mistakes pitfalls"
            onSelect={() => {
              onNavigate("habits");
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-amber-400" />
              {pick(locale, "Habits & Pitfalls", "全局偏好与避坑档案")}
            </span>
            <kbd className="text-xs text-[var(--text-muted)]">3</kbd>
          </Command.Item>
          <Command.Item
            value="view cleanup archive guard security audit"
            onSelect={() => {
              onNavigate("cleanup");
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-rose-400" />
              {pick(locale, "Cleanup & Security Guard", "记忆检索归档与防泄漏审计")}
            </span>
            <kbd className="text-xs text-[var(--text-muted)]">4</kbd>
          </Command.Item>
          <Command.Item
            value="view handoff guard relay orbit mobile"
            onSelect={() => {
              onNavigate("handoff");
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <ArrowRightLeft className="h-4 w-4 text-[var(--accent)]" />
              {pick(locale, "Handoff Guard & Relay", "交接护栏与一键开新窗")}
            </span>
            <kbd className="text-xs text-[var(--text-muted)]">5</kbd>
          </Command.Item>
        </Command.Group>

        {projects.length > 0 && (
          <Command.Group heading={pick(locale, "Registered Projects", "已登记项目")}>
            {projects.map((proj) => (
              <Command.Item
                key={proj.projectSlug}
                value={`project ${proj.label} ${proj.projectSlug} ${proj.store}`}
                onSelect={() => {
                  onSelectProject(proj.projectSlug);
                  onOpenChange(false);
                }}
              >
                <span className="flex items-center gap-2">
                  <FolderGit2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                  <span>{proj.label}</span>
                  <span className="text-xs text-[var(--text-muted)]">({proj.projectSlug})</span>
                </span>
                <span className="text-xs text-[var(--text-muted)]">
                  {storeDisplayName(proj.store, locale)}
                </span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        {suggestions.length > 0 && (
          <Command.Group heading={pick(locale, "Actionable Suggestions", "智能建议")}>
            {suggestions.slice(0, 5).map((sug) => (
              <Command.Item
                key={sug.id}
                value={`suggestion ${sug.title} ${sug.detail}`}
                onSelect={() => {
                  if (sug.actionType === "open_project" && sug.projectSlug) {
                    onSelectProject(sug.projectSlug);
                  } else if (sug.actionType === "open_habits") {
                    onNavigate("habits");
                  } else {
                    onNavigate("cleanup");
                  }
                  onOpenChange(false);
                }}
              >
                <span className="truncate max-w-[420px]">{sug.title}</span>
                <span className="text-xs text-[var(--accent)]">{sug.actionLabel}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}

        <Command.Group heading={pick(locale, "Workspace Actions", "控制台动作")}>
          <Command.Item
            value="guide help glossary docs"
            onSelect={() => {
              onOpenGuide();
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-[var(--accent)]" />
              {pick(locale, "Open Plain-Language Guide", "打开白话说明与词典")}
            </span>
            <span className="text-xs text-[var(--text-muted)]">
              {drafts.length > 0 ? `${drafts.length} drafts` : ""}
            </span>
          </Command.Item>
          <Command.Item
            value="refresh reload status"
            onSelect={() => {
              onRefresh();
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <RefreshCw className="h-4 w-4" />
              {pick(locale, "Refresh Workspace Data", "刷新记忆统计与健康状态")}
            </span>
          </Command.Item>
          <Command.Item
            value="switch language locale english chinese"
            onSelect={() => {
              onToggleLocale();
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <Languages className="h-4 w-4" />
              {pick(locale, "Switch to 简体中文", "Switch to English")}
            </span>
          </Command.Item>
          <Command.Item
            value="theme dark light appearance"
            onSelect={() => {
              onToggleTheme();
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <SunMoon className="h-4 w-4" />
              {pick(locale, "Toggle Dark / Light Theme", "切换深色 / 浅色主题")}
            </span>
          </Command.Item>
          <Command.Item
            value="font size density text zoom"
            onSelect={() => {
              onToggleDensity();
              onOpenChange(false);
            }}
          >
            <span className="flex items-center gap-2">
              <Sparkles className="h-4 w-4" />
              {pick(locale, "Cycle UI Font Size", "循环切换界面字号大小")}
            </span>
          </Command.Item>
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}
