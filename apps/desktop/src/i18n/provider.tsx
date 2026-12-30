import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Locale } from './messages';
import { LocaleContext } from './context';
import { currentLocale, setCurrentLocale } from './current';
import { translate } from './translate';
import { platformSettings } from '../infrastructure/platform';
import { listenPreferencesChanged } from '../infrastructure/tauri/desktopShell';

function parseLocale(value: unknown): Locale | null {
  return value === 'en' || value === 'ko' || value === 'ja' ? value : null;
}

export function LocaleProvider(props: {
  children: React.ReactNode; // (role: subtree, type: React.ReactNode)
}) {
  const [locale, setLocaleState] = useState<Locale>(currentLocale);
  const [localeLoaded, setLocaleLoaded] = useState<boolean>(false);
  const skipNextPersist = useRef(false);

  useEffect(() => {
    let alive = true;

    void (async () => {
      const saved = parseLocale(await platformSettings.get<unknown>('locale', null));
      if (!alive) return;
      const next = saved ?? currentLocale();
      skipNextPersist.current = true;
      setLocaleState(next);
      setLocaleLoaded(true);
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
      const next = parseLocale(event.value);
      if (!next) return;
      skipNextPersist.current = true;
      setLocaleState(next);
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
    document.documentElement.lang = locale;
  }, [locale]);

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

  // The first reminder and timer check can run on mount. Resolve the saved
  // language before either sends an OS notification in the device language.
  if (!localeLoaded) return <div className="frilday-launch" role="status">{t('common.loading')}</div>;

  return (
    <LocaleContext.Provider value={value}>
      {props.children}
    </LocaleContext.Provider>
  );
}
