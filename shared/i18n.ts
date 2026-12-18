export type StudioLocale = "en" | "zh-CN";

export function normalizeLocale(raw: string | null | undefined): StudioLocale {
  const cleaned = (raw ?? "").trim().toLowerCase();
  if (cleaned === "zh-cn" || cleaned.startsWith("zh")) {
    return "zh-CN";
  }
  return "en";
}

export function t(locale: StudioLocale, en: string, zhCn: string): string {
  return locale === "zh-CN" ? zhCn : en;
}
