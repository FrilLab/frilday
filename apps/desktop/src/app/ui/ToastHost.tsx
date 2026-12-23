import { useEffect, useState } from 'react';
import clsx from 'clsx';
import type { NotifyLevel } from '../../domain/notifier';
import { subscribeToast } from '../../infrastructure/notification/ToastBus';

interface ToastVM {
  id: string;
  level: NotifyLevel;
  message: string;
}

function uid(): string {
  return `${Date.now()}_${Math.random().toString(16).slice(2)}`;
}

export function ToastHost(props: { durationMs?: number }) {
  const durationMs = props.durationMs ?? 2000;
  const [toast, setToast] = useState<ToastVM | null>(null);

  useEffect(() => {
    const unsub = subscribeToast((p) => {
      const item: ToastVM = { id: uid(), level: p.level, message: p.message };
      setToast(item);

      window.setTimeout(() => {
        setToast((cur) => (cur?.id === item.id ? null : cur));
      }, durationMs);
    });

    return unsub;
  }, [durationMs]);

  if (!toast) return null;

  const toneClass =
    toast.level === 'error'
      ? 'border-[var(--status-danger-border)] text-[var(--status-danger-fg)]'
      : toast.level === 'warning'
        ? 'border-[var(--status-warning-border)] text-[var(--status-warning-fg)]'
        : 'border-[var(--border-default)] text-[var(--text-primary)]';

  return (
    <div className="pointer-events-none fixed right-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 min-[640px]:bottom-4 max-w-[min(420px,calc(100vw-2rem))]">
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        className={clsx(
          'pointer-events-auto rounded-md border bg-[var(--surface-elevated)] px-3.5 py-2.5 text-xs font-medium shadow-lg',
          toneClass,
        )}>
        {toast.message}
      </div>
    </div>
  );
}
