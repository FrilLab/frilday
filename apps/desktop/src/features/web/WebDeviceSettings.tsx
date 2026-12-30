import { useContext, useEffect, useState } from 'react';
import { beforeRestart } from '../../app/restart';
import { LocaleContext } from '../../i18n/context';
import { useOffline } from '../../infrastructure/web/start';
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
  const offline = useOffline((s) => s.status);
  const [storage, setStorage] = useState<DeviceStorage | null>(null);
  const [canUndo, setCanUndo] = useState(false);
  const [declined, setDeclined] = useState(false);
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

  const onProtect = async () => {
    const next = await requestPersistentStorage();
    setStorage(next);
    setDeclined(!next.persisted);
  };

  const onUndo = async () => {
    try {
      await beforeRestart('restore', async () => {
        await undoRestore();
        window.location.reload();
      });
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
          {offline !== 'unavailable' && <p>{t(`web.offline.${offline}`)}</p>}
          {storage && (
            <p className="font-medium text-[var(--text-primary)]">
              {t(storage.persisted ? 'web.storage.statusOn' : 'web.storage.statusOff')}
            </p>
          )}
          <p>{t('web.storage.desc')}</p>
          <p>{t('web.storage.alarms')}</p>
        </div>
        {storage?.canProtect && !storage.persisted && (
          <Button variant="secondary" size="sm" onClick={() => void onProtect()}>
            {t('web.storage.protect')}
          </Button>
        )}
        {declined && (
          <p role="status" className="basis-full text-xs text-[var(--status-warning-fg)]">
            {t(storage?.installed ? 'web.storage.declined' : 'web.storage.declinedBrowser')}
          </p>
        )}
      </div>
      {storage && !storage.installed && (
        <div className="space-y-1 py-3 text-xs text-[var(--text-secondary)]">
          <h3 className="text-sm font-medium text-[var(--text-primary)]">
            {t('web.install.title')}
          </h3>
          <p>{t('web.install.steps')}</p>
          <p className="text-[var(--status-warning-fg)]">{t('web.install.separate')}</p>
        </div>
      )}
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
