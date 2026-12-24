import { useContext, useSyncExternalStore } from 'react';
import { LocaleContext } from '../../i18n/context';
import {
  applyUpdate,
  getUpdateState,
  subscribeToUpdate,
} from '../../infrastructure/web/start';
import { Button } from '../../shared/ui';

export function WebUpdateBar() {
  const { t } = useContext(LocaleContext);
  const state = useSyncExternalStore(subscribeToUpdate, getUpdateState);
  if (state === 'none') return null;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-4 py-2 text-xs text-[var(--text-primary)]">
      <span className="min-w-0">{t(`web.update.${state}`)}</span>
      <Button
        variant="secondary"
        size="sm"
        disabled={state === 'applying'}
        onClick={() => void applyUpdate()}>
        {t(state === 'failed' ? 'web.update.retry' : 'web.update.action')}
      </Button>
    </div>
  );
}
