"use client";

import { createContext, useContext, useEffect, useState } from "react";
import { THEMES, type Theme } from "@/lib/themes";

export type { Theme };
export { THEMES };

const DEFAULT_THEME: Theme = "light";
const STORAGE_KEY = "temco_theme";

interface ThemeContextValue {
  theme: Theme;
  setTheme: (theme: Theme) => void;
  themes: typeof THEMES;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: DEFAULT_THEME,
  setTheme: () => {},
  themes: THEMES,
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    if (typeof window === "undefined") return DEFAULT_THEME;
    const stored = localStorage.getItem(STORAGE_KEY) as Theme | null;
    return stored && (THEMES as readonly string[]).includes(stored)
      ? stored
      : DEFAULT_THEME;
  });

  useEffect(() => {
    function syncTheme(event: StorageEvent) {
      if (event.key !== STORAGE_KEY || event.storageArea !== localStorage) return;
      const next = event.newValue as Theme | null;
      setThemeState(next && THEMES.includes(next) ? next : DEFAULT_THEME);
    }
    window.addEventListener("storage", syncTheme);
    return () => window.removeEventListener("storage", syncTheme);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  function setTheme(next: Theme) {
    setThemeState(next);
    localStorage.setItem(STORAGE_KEY, next);
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme, themes: THEMES }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
