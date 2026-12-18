import { useEffect, useState } from "react";

/**
 * 监听桌面大屏断点 (>= 1024px)，用于在双轴分栏工作台与移动端单流视图间无缝切换。
 */
export function useIsDesktopLg(): boolean {
  const [isDesktop, setIsDesktop] = useState(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return true;
    }
    return window.matchMedia("(min-width: 1024px)").matches;
  });

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const media = window.matchMedia("(min-width: 1024px)");
    const onChange = () => setIsDesktop(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);

  return isDesktop;
}

/**
 * 安全包装 localStorage，供 react-resizable-panels 与本地偏好持久化复用。
 */
export const panelLayoutStorage = {
  getItem(key: string): string | null {
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string): void {
    try {
      window.localStorage.setItem(key, value);
    } catch {
      // 隐私模式或存储受限时静默忽略
    }
  },
};
