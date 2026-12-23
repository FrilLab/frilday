import { useContext, useEffect, useState } from 'react';
import { LocaleContext } from '../../i18n/context';
import {
  getDeviceStorage,
  hasDataBeforeRestore,
  requestPersistentStorage,
  undoRestore,
  type DeviceStorage,
} from '../../infrastructure/web/device';
import { Button } from '../../shared/ui';

export function WebDeviceSettings() {
  const { t } = useContext(LocaleContext);
  const [storage, setStorage] = useState<DeviceStorage | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void getDeviceStorage()
      .then((next) => active && setStorage(next))
      .catch(() => {});
    void hasDataBeforeRestore()
      .then((previous) => active && setCanUndo(previous))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const onUndo = async () => {
    try {
      await undoRestore();
      window.location.reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3 py-3">
        <div className="min-w-0 flex-1 basis-56 space-y-1 text-xs text-[var(--text-secondary)]">
          <h3 className="text-sm font-medium text-[var(--text-primary)]">
            {t('web.storage.title')}
          </h3>
          <p>{t('web.storage.desc')}</p>
          {storage && !storage.installed && <p>{t('web.storage.install')}</p>}
          <p>{t('web.storage.alarms')}</p>
        </div>
        {storage && (
          <Button
            variant="secondary"
            size="sm"
            disabled={storage.persisted}
            onClick={() => void requestPersistentStorage().then(setStorage)}>
            {t(storage.persisted ? 'web.storage.protected' : 'web.storage.protect')}
          </Button>
        )}
      </div>
      {canUndo && (
        <div className="flex flex-wrap items-center justify-between gap-3 py-3">
          <p className="min-w-0 flex-1 basis-56 text-xs text-[var(--text-secondary)]">
            {t('web.undo.desc')}
          </p>
          <Button variant="secondary" size="sm" onClick={() => void onUndo()}>
            {t('web.undo.action')}
          </Button>
        </div>
      )}
      {error && (
        <p className="py-2 text-xs text-[var(--status-danger-fg)]" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
