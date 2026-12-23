import { useContext, useSyncExternalStore } from 'react';
import { LocaleContext } from '../../i18n/context';
import {
  applyUpdate,
  isUpdateReady,
  subscribeToUpdate,
} from '../../infrastructure/web/start';
import { Button } from '../../shared/ui';

export function WebUpdateBar() {
  const { t } = useContext(LocaleContext);
  const ready = useSyncExternalStore(subscribeToUpdate, isUpdateReady);
  if (!ready) return null;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-4 py-2 text-xs text-[var(--text-primary)]">
      <span>{t('web.update.ready')}</span>
      <Button variant="secondary" size="sm" onClick={applyUpdate}>
        {t('web.update.action')}
      </Button>
    </div>
  );
}
