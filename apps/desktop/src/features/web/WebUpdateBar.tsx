import { useContext, useSyncExternalStore } from 'react';
import { LocaleContext } from '../../i18n/context';
import {
  applyUpdate,
  getUpdateState,
  refreshWebData,
  subscribeToUpdate,
  useOffline,
  useWebChanges,
} from '../../infrastructure/web/start';
import { beforeRestart, PendingChanges } from '../../app/restart';
import { useFrilDayStore } from '../../app/store/useFrilDayStore';
import { useQuickMemo } from '../journal/quickMemo';
import { Button } from '../../shared/ui';

export function WebUpdateBar() {
  const { t } = useContext(LocaleContext);
  const state = useSyncExternalStore(subscribeToUpdate, getUpdateState);
  const stale = useWebChanges((s) => s.stale);
  const unavailable = useOffline((s) => s.status === 'unavailable');
  const pending = useQuickMemo((memo) => Boolean(memo.text.trim() || memo.saving));
  const failedWrite = useFrilDayStore((s) => Boolean(s.errorMsg || s.failedMemos.length));
  if (state === 'none' && !stale) {
    return unavailable ? (
      <p role="status" className="shrink-0 bg-[var(--status-warning-bg)] px-4 py-2 text-xs text-[var(--status-warning-fg)]">
        {t('web.offline.unavailable')}
      </p>
    ) : null;
  }

  const blocked = pending || failedWrite;
  const action = state === 'none' ? refreshWebData : applyUpdate;
  const label = state === 'none' ? 'refresh' : state === 'failed' ? 'retry' : 'action';
  const change = state === 'none' ? 'stale' : state;
  return (
    <div
      role="status"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--status-info-border)] bg-[var(--status-info-bg)] px-4 py-2 text-xs text-[var(--text-primary)]">
      <span className="min-w-0">{t(blocked ? 'common.saveBeforeRestart' : `web.update.${change}`)}</span>
      <Button
        variant="secondary"
        size="sm"
        disabled={blocked || state === 'applying'}
        onClick={() => void beforeRestart('reload', action).catch((error: unknown) => {
          useFrilDayStore.setState({ errorMsg: error instanceof PendingChanges ? error.message : t('web.update.failed') });
        })}>
        {t(`web.update.${label}`)}
      </Button>
    </div>
  );
}
