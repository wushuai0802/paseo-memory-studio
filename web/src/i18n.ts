import type { StorageMode, WebLocale } from "./types";

const LOCALE_STORAGE_KEY = "memory-studio-locale";

export function normalizeWebLocale(raw: string | null | undefined): WebLocale {
  return raw?.trim().toLowerCase().startsWith("zh") ? "zh-CN" : "en";
}

export function loadStoredWebLocale(): WebLocale | null {
  try {
    const val = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (!val) return null;
    return normalizeWebLocale(val);
  } catch {
    return null;
  }
}

export function saveStoredWebLocale(locale: WebLocale): void {
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // 忽略受限环境写入错误
  }
}

/**
 * 简洁内联双语文案选择器：保证英文默认且中文界面完整一致。
 */
export function pick(locale: WebLocale, en: string, zh: string): string {
  return locale === "zh-CN" ? zh : en;
}

export function storeDisplayName(store: string, locale: WebLocale): string {
  const key = store.trim().toLowerCase();
  switch (key) {
    case "all":
      return pick(locale, "All Stores", "全部存储域");
    case "work":
      return pick(locale, "Work", "工作区 (work)");
    case "personal":
      return pick(locale, "Personal", "个人笔记 (personal)");
    case "global":
      return pick(locale, "Global", "全局偏好 (global)");
    case "default":
      return pick(locale, "General", "通用 (default)");
    default:
      return store;
  }
}

export function storageModeLabel(mode: StorageMode | undefined, locale: WebLocale): string {
  switch (mode) {
    case "self-hosted":
      return pick(locale, "Self-Hosted HTTP", "自托管 HTTP");
    case "cloud":
      return pick(locale, "Cloud (Stub)", "云端（预留）");
    default:
      return pick(locale, "Local Storage", "本地存储");
  }
}

export function formatRelativeTime(iso: string | null, locale: WebLocale): string {
  if (!iso) return pick(locale, "Never", "暂无记录");
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diffMin = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (diffMin < 1) return pick(locale, "Just now", "刚刚");
  if (diffMin < 60) return pick(locale, `${diffMin}m ago`, `${diffMin} 分钟前`);
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return pick(locale, `${diffHr}h ago`, `${diffHr} 小时前`);
  const diffDay = Math.round(diffHr / 24);
  return pick(locale, `${diffDay}d ago`, `${diffDay} 天前`);
}
