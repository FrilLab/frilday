import { useContext, useRef, useState } from 'react';
import { beforeRestart } from '../../app/restart';
import { LocaleContext } from '../../i18n/context';
import {
  exportBackup,
  previewBackup,
  readBackupFile,
  restoreBackup,
  type BackupSummary,
} from '../../infrastructure/backup';
import { Button, Dialog } from '../../shared/ui';

type Pending = { contents: string; fileName: string; summary: BackupSummary };

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === 'string' ? error : 'Unknown error';
}

export function BackupSettings({ available }: { available: boolean }) {
  const { locale, t } = useContext(LocaleContext);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await action();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const onExport = () =>
    run(async () => {
      const result = await exportBackup();
      if (result) setNotice(t('settings.backup.exported', { location: result.location }));
    });

  const onChooseFile = (file: File | undefined) => {
    if (!file) return;
    void run(async () => {
      const contents = await readBackupFile(file);
      setPending({
        contents,
        fileName: file.name,
        summary: await previewBackup(contents),
      });
    });
  };

  const onRestore = () =>
    run(async () => {
      if (!pending) return;
      try {
        await beforeRestart('restore', async () => {
          await restoreBackup(pending.contents);
          // Every screen and cached setting must come from the restored data.
          window.location.reload();
        });
      } finally {
        setPending(null);
      }
    });

  const summary = pending?.summary;
  const rows: Array<[string, number]> = summary
    ? [
        ['routines', summary.routines],
        ['plans', summary.plans],
        ['sessions', summary.sessions],
        ['completions', summary.completions],
        ['notes', summary.notes],
        ['readingItems', summary.readingItems],
        ['journalEntries', summary.journalEntries],
        ['reminders', summary.reminders],
      ]
    : [];

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <h3 className="text-sm font-medium text-[var(--text-primary)]">
            {t('settings.backup.title')}
          </h3>
          <p className="mt-0.5 text-xs text-[var(--text-secondary)]">
            {t('settings.backup.desc')}
          </p>
          <p className="mt-1 text-xs text-[var(--status-warning-fg)]">
            {t('settings.backup.readableWarning')}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={!available || busy}
            onClick={() => void onExport()}>
            {t('settings.backup.export')}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={!available || busy}
            onClick={() => fileInputRef.current?.click()}>
            {t('settings.backup.restore')}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            aria-label={t('settings.backup.restore')}
            onChange={(event) => {
              const file = event.target.files?.[0];
              // Allow choosing the same file again after an error.
              event.target.value = '';
              onChooseFile(file);
            }}
          />
        </div>
      </div>
      {notice && (
        <p className="mt-2 text-xs break-all text-[var(--text-secondary)]" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="mt-2 text-xs text-[var(--status-danger-fg)]" role="alert">
          {error}
        </p>
      )}

      <Dialog
        open={pending != null}
        onClose={() => {
          if (!busy) setPending(null);
        }}
        title={t('settings.backup.confirmTitle')}
        description={pending?.fileName}
        closeLabel={t('common.cancel')}
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="secondary" disabled={busy} onClick={() => setPending(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="danger" disabled={busy} onClick={() => void onRestore()}>
              {t('settings.backup.confirmAction')}
            </Button>
          </div>
        }>
        {summary && (
          <div className="space-y-3 text-sm text-[var(--text-secondary)]">
            <p>
              {t('settings.backup.confirmBody', {
                date: new Date(summary.exportedAtMillis).toLocaleString(locale),
              })}
            </p>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
              {rows.map(([key, count]) => (
                <div key={key} className="flex justify-between gap-2">
                  <dt>{t(`settings.backup.counts.${key}`)}</dt>
                  <dd className="tabular-nums text-[var(--text-primary)]">{count}</dd>
                </div>
              ))}
            </dl>
            {summary.unresolvedReferences > 0 && (
              <p className="text-xs">
                {t('settings.backup.unresolved', {
                  count: String(summary.unresolvedReferences),
                })}
              </p>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
}
