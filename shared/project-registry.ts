export type WritableStoreName = string;

export interface ProjectRegistryEntry {
  projectSlug: string;
  label: string;
  store: WritableStoreName;
  slotPrefix: string;
  pathPatterns: string[];
  legacyTags: string[];
}

export interface MemoryProjectRegistry {
  version: number;
  updatedAt: string;
  projects: ProjectRegistryEntry[];
  sensitivePathPatterns: string[];
  lowSignalExact: string[];
}

export const DEFAULT_SENSITIVE_PATH_PATTERNS: string[] = [
  "/.ssh/",
  "/.gnupg/",
  "/.aws/",
  "/.kube/",
  "/.codex/",
  "/.claude/",
  "/.cc-switch/",
  "/.secure/",
  "/secrets/",
  "/private-vault/",
];

export const DEFAULT_LOW_SIGNAL_EXACT: string[] = [
  "hi",
  "hello",
  "hey",
  "ok",
  "okay",
  "yes",
  "no",
  "go",
  "go ahead",
  "continue",
  "proceed",
  "thanks",
  "thx",
  "good",
  "nice",
  "done",
  "next",
  "你好",
  "您好",
  "在吗",
  "继续",
  "继续吧",
  "推进",
  "好的",
  "好",
  "嗯",
  "行",
  "可以",
  "确认",
  "确定",
  "执行",
  "开始",
  "谢谢",
  "收到",
  "明白",
  "看看",
  "没问题",
];

export const DEFAULT_PROJECT_REGISTRY: MemoryProjectRegistry = {
  version: 1,
  updatedAt: "2026-12-18",
  projects: [],
  sensitivePathPatterns: [...DEFAULT_SENSITIVE_PATH_PATTERNS],
  lowSignalExact: [...DEFAULT_LOW_SIGNAL_EXACT],
};
