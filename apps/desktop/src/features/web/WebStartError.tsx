import { useState } from 'react';
import { LocaleContext } from '../../i18n/context';
import { currentLocale } from '../../i18n/current';
import { translate } from '../../i18n/translate';
import { handOffFile } from '../../infrastructure/web/device';
import { VaultError } from '../../infrastructure/web/errors';
import { readStoredCopy } from '../../infrastructure/web/start';
import { Button } from '../../shared/ui';
import { WebUpdateBar } from './WebUpdateBar';

/**
 * Shown instead of an empty day when stored data cannot be opened. Nothing is
 * deleted here: the person can keep a copy, and a fixed version can arrive.
 */
export function WebStartError({ error }: { error: unknown }) {
  const [locale] = useState(currentLocale);
  const [notice, setNotice] = useState<string | null>(null);
  const t = (key: string) => translate(locale, key);
  const unreadable = error instanceof VaultError && error.code === 'unreadable';

  const saveCopy = async () => {
    try {
      const stored = await readStoredCopy();
      if (stored == null) setNotice(t('web.start.nothingStored'));
      else await handOffFile('frilday-stored-data.json', stored);
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <LocaleContext.Provider value={{ locale, setLocale: () => {}, t }}>
      <div
        lang={locale}
        className="app-shell flex w-screen flex-col bg-[var(--surface-base)] text-[var(--text-primary)]">
        <WebUpdateBar />
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto px-6 text-center">
          <div role="alert" className="max-w-sm space-y-2">
            <h1 className="text-sm font-semibold">{t('web.start.title')}</h1>
            <p className="wrap-break-word text-sm text-[var(--text-secondary)]">
              {error instanceof Error ? error.message : String(error)}
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button onClick={() => window.location.reload()}>{t('web.start.retry')}</Button>
            {unreadable && (
              <Button onClick={() => void saveCopy()}>{t('web.start.saveCopy')}</Button>
            )}
          </div>
          {notice && (
            <p role="status" className="max-w-sm text-xs text-[var(--text-secondary)]">
              {notice}
            </p>
          )}
        </div>
      </div>
    </LocaleContext.Provider>
  );
}
