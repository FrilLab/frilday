import { useContext, useState } from 'react';
import { LocaleContext } from '../i18n/context';
import { Button, Dialog } from '../shared/ui';
import { checkUpdates, installUpdate, setAutomatic, useDesktopUpdates } from './desktopUpdateStore';

export function DesktopUpdates() {
  const { t } = useContext(LocaleContext);
  const [confirm, setConfirm] = useState(false);
  const { enabled, automatic, saving, status, version } = useDesktopUpdates();
  if (!enabled) return null;
  const busy = status === 'installing';
  const disabled = busy || status === 'checking' || saving;
  return (
    <div className="space-y-2 py-3">
      <h3 className="text-sm font-medium">{t('settings.updates.title')}</h3>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={automatic} disabled={disabled}
          onChange={(event) => void setAutomatic(event.target.checked)} />
        {t('settings.updates.automatic')}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Button disabled={disabled} onClick={() => void checkUpdates()}>
          {t('settings.updates.check')}
        </Button>
        {version && (
          <Button variant="primary" disabled={disabled} onClick={() => setConfirm(true)}>
            {t('settings.updates.install', { version })}
          </Button>
        )}
        <span role="status" className="text-xs">
          {status !== 'idle' && t(`settings.updates.${status}`)}
        </span>
      </div>
      {version && (
        <Dialog open={confirm} title={t('settings.updates.install', { version })}
          closeLabel={t('common.cancel')} onClose={() => { if (!busy) setConfirm(false); }}
          footer={<>
            <Button disabled={busy} onClick={() => setConfirm(false)}>{t('common.cancel')}</Button>
            <Button variant="primary" disabled={busy} onClick={async () => {
              await installUpdate(version);
              setConfirm(false);
            }}>{t('settings.updates.confirm')}</Button>
          </>}>
          <p role="status" className="text-sm">
            {t(busy ? 'settings.updates.installing' : 'settings.updates.disclosure')}
          </p>
        </Dialog>
      )}
    </div>
  );
}
