import { useContext, useEffect, useId, useRef, useState } from 'react';
import { LocaleContext } from '../../i18n/context';
import {
  MAX_ICS_BYTES,
  previewIcsImport,
  type IcsFile,
  type IcsFilterMode,
  type IcsImportOptions,
  type IcsImportPreview,
} from '../../infrastructure/calendar/icsImport';
import { defaultCalendarWindow } from '../../shared/utils/calendarWindow';
import { isValidYmd } from '../../shared/utils/date';
import { formatTimeOfDay } from '../../shared/utils/timeOfDay';
import { Button, Dialog, Input, Select } from '../../shared/ui';

const PREVIEW_DELAY_MS = 250;

type Draft = { file: IcsFile; options: IcsImportOptions };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function IcsImportSettings(props: {
  available: boolean;
  /** Sources used before, so a new export can be matched to its calendar. */
  knownCalendarIds: string[];
  onImport: (file: IcsFile, options: IcsImportOptions) => Promise<IcsImportPreview>;
}) {
  const { t } = useContext(LocaleContext);
  const fieldId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const latestRef = useRef(0);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Null while the options are ahead of the preview, so nothing is imported
  // that the person has not seen.
  const [preview, setPreview] = useState<IcsImportPreview | null>(null);
  const [busy, setBusy] = useState<'reading' | 'importing' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(
    () => () => {
      window.clearTimeout(timerRef.current);
      latestRef.current += 1;
    },
    [],
  );

  const onChooseFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    setNotice(null);
    setError(null);
    if (chosen.size > MAX_ICS_BYTES) {
      setError(t('settings.ics.tooLarge'));
      return;
    }
    setBusy('reading');
    try {
      const file = { name: chosen.name, contents: await chosen.text() };
      const options: IcsImportOptions = {
        calendarId: '',
        filterMode: 'taggedOrDedicated',
        ...defaultCalendarWindow(),
      };
      const first = await previewIcsImport(file, options);
      setDraft({ file, options: { ...options, calendarId: first.calendarId } });
      setPreview(first);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const change = (update: Partial<IcsImportOptions>) => {
    if (!draft) return;
    const next = { ...draft, options: { ...draft.options, ...update } };
    const sequence = (latestRef.current += 1);
    window.clearTimeout(timerRef.current);
    setDraft(next);
    setPreview(null);
    setError(null);
    if (!isValidYmd(next.options.startYmd) || !isValidYmd(next.options.endYmd)) return;
    timerRef.current = window.setTimeout(() => {
      previewIcsImport(next.file, next.options).then(
        (result) => {
          if (latestRef.current === sequence) setPreview(result);
        },
        (cause: unknown) => {
          if (latestRef.current === sequence) setError(errorMessage(cause));
        },
      );
    }, PREVIEW_DELAY_MS);
  };

  const close = () => {
    window.clearTimeout(timerRef.current);
    latestRef.current += 1;
    setDraft(null);
    setPreview(null);
    setError(null);
  };

  const onImport = async () => {
    if (!draft || !preview) return;
    setBusy('importing');
    setError(null);
    try {
      const result = await props.onImport(draft.file, draft.options);
      close();
      setNotice(
        t('settings.ics.done', {
          added: result.toAdd,
          updated: result.toUpdate,
          removed: result.toMarkUnavailable,
        }),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const changesNothing =
    preview != null &&
    preview.toAdd + preview.toUpdate + preview.toMarkUnavailable === 0;
  const alert = error && (
    <p className="text-xs text-[var(--status-danger-fg)]" role="alert">
      {error}
    </p>
  );

  return (
    <div className="py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-56">
          <h3 className="text-sm font-medium text-[var(--text-primary)]">
            {t('settings.ics.title')}
          </h3>
          <p className="mt-0.5 max-w-2xl text-xs leading-relaxed text-[var(--text-secondary)]">
            {t('settings.ics.desc')}
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!props.available || busy !== null}
          onClick={() => fileInputRef.current?.click()}>
          {t(busy === 'reading' ? 'settings.ics.reading' : 'settings.ics.choose')}
        </Button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".ics,text/calendar"
          className="hidden"
          aria-label={t('settings.ics.choose')}
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Allow choosing the same file again after an error.
            event.target.value = '';
            void onChooseFile(file);
          }}
        />
      </div>
      {notice && (
        <p className="mt-2 text-xs text-[var(--text-secondary)]" role="status">
          {notice}
        </p>
      )}
      {!draft && alert && <div className="mt-2">{alert}</div>}

      <Dialog
        open={draft != null}
        onClose={() => {
          if (busy === null) close();
        }}
        title={t('settings.ics.dialogTitle')}
        description={draft?.file.name}
        closeLabel={t('common.cancel')}
        footer={
          <>
            <Button variant="secondary" disabled={busy !== null} onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              disabled={busy !== null || !preview || changesNothing}
              onClick={() => void onImport()}>
              {t(busy === 'importing' ? 'settings.ics.importing' : 'settings.ics.action')}
            </Button>
          </>
        }>
        {draft && (
          <div className="space-y-4 text-xs text-[var(--text-secondary)]">
            <div className="space-y-1">
              <label
                htmlFor={`${fieldId}-source`}
                className="font-medium text-[var(--text-primary)]">
                {t('settings.ics.calendarId')}
              </label>
              <Input
                id={`${fieldId}-source`}
                list={`${fieldId}-sources`}
                value={draft.options.calendarId}
                disabled={busy !== null}
                aria-describedby={`${fieldId}-hint`}
                onChange={(event) => change({ calendarId: event.target.value })}
              />
              <datalist id={`${fieldId}-sources`}>
                {props.knownCalendarIds.map((id) => (
                  <option key={id} value={id} />
                ))}
              </datalist>
              <p id={`${fieldId}-hint`}>
                {t(
                  preview?.calendarExists
                    ? 'settings.ics.existing'
                    : 'settings.ics.calendarIdHint',
                )}
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(['startYmd', 'endYmd'] as const).map((field) => (
                <label key={field} className="space-y-1">
                  <span className="font-medium text-[var(--text-primary)]">
                    {t(field === 'startYmd' ? 'settings.ics.start' : 'settings.ics.end')}
                  </span>
                  <Input
                    type="date"
                    value={draft.options[field]}
                    disabled={busy !== null}
                    onChange={(event) => change({ [field]: event.target.value })}
                  />
                </label>
              ))}
            </div>

            <label className="block space-y-1">
              <span className="font-medium text-[var(--text-primary)]">
                {t('settings.ics.filter')}
              </span>
              <Select
                value={draft.options.filterMode}
                disabled={busy !== null}
                onChange={(event) =>
                  change({ filterMode: event.target.value as IcsFilterMode })
                }>
                <option value="taggedOrDedicated">{t('settings.ics.filterTagged')}</option>
                <option value="allTimed">{t('settings.ics.filterAll')}</option>
              </Select>
            </label>

            <div className="space-y-3" aria-live="polite">
              {alert}
              {preview && (
                <dl className="grid grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-2">
                  {(
                    [
                      ['toAdd', preview.toAdd],
                      ['toUpdate', preview.toUpdate],
                      ['toMarkUnavailable', preview.toMarkUnavailable],
                      ['preserved', preview.preservedWithHistory],
                      ['skipped', preview.skipped],
                    ] as const
                  ).map(([key, count]) => (
                    <div key={key} className="flex justify-between gap-2">
                      <dt>{t(`settings.ics.${key}`)}</dt>
                      <dd className="tabular-nums text-[var(--text-primary)]">{count}</dd>
                    </div>
                  ))}
                </dl>
              )}
              {preview && preview.matching === 0 && <p>{t('settings.ics.nothing')}</p>}
              {preview && preview.sample.length > 0 && (
                <div>
                  <p className="font-medium text-[var(--text-primary)]">
                    {t('settings.ics.sample')}
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {preview.sample.map((event, index) => (
                      <li key={index} className="flex gap-2">
                        <span className="shrink-0 tabular-nums">
                          {event.dateYmd}
                          {event.startMinute != null &&
                            ` ${formatTimeOfDay(event.startMinute)}`}
                        </span>
                        <span className="min-w-0 truncate text-[var(--text-primary)]">
                          {event.title}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
