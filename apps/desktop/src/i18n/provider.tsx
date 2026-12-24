import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Locale } from './messages';
import { LocaleContext } from './context';
import { setCurrentLocale } from './current';
import { translate } from './translate';
import { platformSettings } from '../infrastructure/platform';
import { listenPreferencesChanged } from '../infrastructure/tauri/desktopShell';

// (role: safe locale parser, type: (unknown)=>Locale)
function parseLocale(value: unknown): Locale {
  if (value === 'en' || value === 'ko' || value === 'ja') return value;
  return 'en';
}

export function LocaleProvider(props: {
  children: React.ReactNode; // (role: subtree, type: React.ReactNode)
}) {
  const [locale, setLocaleState] = useState<Locale>('en');
  const [localeLoaded, setLocaleLoaded] = useState<boolean>(false);
  const skipNextPersist = useRef(false);

  useEffect(() => {
    let alive = true;

    void (async () => {
      const next = parseLocale(await platformSettings.get<Locale>('locale', 'en'));
      if (alive) {
        skipNextPersist.current = true;
        setLocaleState(next);
        setLocaleLoaded(true);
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
      if (!active || event.key !== 'locale') return;
      skipNextPersist.current = true;
      setLocaleState(parseLocale(event.value));
    }).then((fn) => {
      if (active) unlisten = fn;
      else fn();
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  // (role: set locale and persist, type: (Locale)=>void)
  const setLocale = (next: Locale) => {
    skipNextPersist.current = false;
    setLocaleState(next);
  };

  useEffect(() => {
    if (!localeLoaded) return;
    setCurrentLocale(locale);
    if (skipNextPersist.current) {
      skipNextPersist.current = false;
      return;
    }

    void platformSettings.set('locale', locale).catch(() => {
      // ignore persistence failure
    });
  }, [locale, localeLoaded]);

  const t = useMemo(() => {
    return (key: string, params?: Record<string, string | number>) =>
      translate(locale, key, params);
  }, [locale]);

  // value 객체가 매 렌더마다 바뀌지 않게 메모이즈 (불필요한 re-render 감소)
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, t]);

  return (
    <LocaleContext.Provider value={value}>
      {props.children}
    </LocaleContext.Provider>
  );
}
