import React, { useEffect, useMemo, useRef, useState } from 'react';
import { platformSettings } from '../../infrastructure/platform';
import { listenPreferencesChanged } from '../../infrastructure/tauri/desktopShell';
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
  const skipNextPersist = useRef(false);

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
          skipNextPersist.current = true;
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

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | null = null;
    void listenPreferencesChanged((event) => {
      if (!active || event.key !== THEME_SETTING_KEY) return;
      skipNextPersist.current = true;
      setThemeState(parseThemePreference(event.value));
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const resolvedTheme = resolveTheme(theme, systemDark);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.dataset.theme = resolvedTheme;
    document.documentElement.classList.toggle('dark', resolvedTheme === 'dark');
    // Only the PWA has these. A chosen theme also colors the iPhone status bar.
    for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
      meta.setAttribute('content', resolvedTheme === 'dark' ? '#111113' : '#ffffff');
    }
  }, [resolvedTheme]);

  useEffect(() => {
    if (!loaded) return;
    if (skipNextPersist.current) {
      skipNextPersist.current = false;
      return;
    }
    void platformSettings.set(THEME_SETTING_KEY, theme).catch(() => {
      // Keep local theme choice even if settings storage fails.
    });
  }, [theme, loaded]);

  const setTheme = (next: ThemePreference) => {
    skipNextPersist.current = false;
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
