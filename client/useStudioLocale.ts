import { useSettings } from "@getpaseo/plugin/client";
import { memoryStudioSettings } from "../shared/contracts.js";
import type { StudioLocale } from "../shared/i18n.js";

export function useStudioLocale(): StudioLocale {
  const settings = useSettings(memoryStudioSettings);
  if (settings.status === "ready") {
    return settings.values.locale;
  }
  return "en";
}
