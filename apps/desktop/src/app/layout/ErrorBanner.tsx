import { useContext } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { LocaleContext } from '../../i18n/context';

export function ErrorBanner({
  message,
  onDismiss,
}: {
  message: string;
  onDismiss: () => void;
}) {
  const { t } = useContext(LocaleContext);

  return (
    <div
      role="alert"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-4 py-2 text-xs text-[var(--status-warning-fg)]">
      <div className="flex min-w-0 items-center gap-2">
        <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 wrap-break-word min-[640px]:truncate">{message}</span>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        title={t('note.clickToDismiss')}
        aria-label={t('common.close')}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded hover:bg-[var(--surface-hover)]">
        <X size={13} />
      </button>
    </div>
  );
}
