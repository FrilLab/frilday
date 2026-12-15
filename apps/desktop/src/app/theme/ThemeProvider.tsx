import React, { useEffect, useMemo, useState } from 'react';
import { platformSettings } from '../../infrastructure/platform';
import {
  ThemeContext,
  parseThemePreference,
  resolveTheme,
  type ThemePreference,
} from './theme';

const THEME_SETTING_KEY = 'settings.appearance.theme';

function readSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function ThemeProvider(props: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemePreference>('system');
  const [loaded, setLoaded] = useState(false);
  const [systemDark, setSystemDark] = useState<boolean>(readSystemPrefersDark);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (event: MediaQueryListEvent) => {
      setSystemDark(event.matches);
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const stored = await platformSettings.get<ThemePreference>(
          THEME_SETTING_KEY,
          'system',
        );
        if (alive) {
          setThemeState(parseThemePreference(stored));
          setLoaded(true);
        }
      } catch {
        if (alive) setLoaded(true);
      }
    })();

    return () => {
      alive = false;
    };
  }, []);

  const resolvedTheme = resolveTheme(theme, systemDark);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.classList.toggle('dark', resolvedTheme === 'dark');
  }, [resolvedTheme]);

  useEffect(() => {
    if (!loaded) return;
    void platformSettings.set(THEME_SETTING_KEY, theme).catch(() => {
      // Keep local theme choice even if settings storage fails.
    });
  }, [theme, loaded]);

  const setTheme = (next: ThemePreference) => {
    setThemeState(parseThemePreference(next));
  };

  const value = useMemo(
    () => ({ theme, resolvedTheme, setTheme }),
    [theme, resolvedTheme],
  );

  return (
    <ThemeContext.Provider value={value}>
      {props.children}
    </ThemeContext.Provider>
  );
}
