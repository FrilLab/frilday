import { useContext, useEffect, useRef, useState } from 'react';
import { formatReviewMinutes } from '../../../app/pages/reviewModel';
import { LocaleContext } from '../../../i18n/context';
import { previewShortenedSession } from '../../../infrastructure/tauri/desktopShell';
import type { TimeEntry } from '../../../shared/types';
import { Button, Dialog, Input } from '../../../shared/ui';

/** Shortens one finished Session and shows the result before it is saved. */
export function CorrectSessionDialog(props: {
  entry: TimeEntry;
  title: string;
  formatRange: (entry: TimeEntry) => string;
  onShorten: (sessionId: string, minutes: number) => Promise<boolean>;
  onClose: () => void;
}) {
  const { entry, title, formatRange, onShorten, onClose } = props;
  const { t } = useContext(LocaleContext);
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState('');
  const [preview, setPreview] = useState<TimeEntry | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const minutes = /^\d{1,6}$/.test(value) ? Number(value) : null;
  const corrected = preview?.minutes === minutes ? preview : null;

  useEffect(() => {
    if (minutes === null) return;
    let active = true;
    previewShortenedSession(entry, minutes)
      .then((next) => active && setPreview(next))
      // The rule refused this time, so there is nothing to save.
      .catch(() => active && setPreview(null));
    return () => {
      active = false;
    };
  }, [entry, minutes]);

  const save = async () => {
    if (!corrected || saving) return;
    setSaving(true);
    setFailed(false);
    if (await onShorten(entry.id, corrected.minutes)) onClose();
    else {
      setFailed(true);
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t('review.correction.title')}
      description={title}
      closeLabel={t('common.close')}
      maxWidthClassName="max-w-md"
      initialFocusRef={inputRef}>
      <form
        className="space-y-4 text-xs text-[var(--text-secondary)]"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}>
        <p>{t('review.correction.description')}</p>
        <label className="grid gap-1 font-medium">
          {t('review.correction.minutes')}
          <Input
            ref={inputRef}
            type="number"
            inputMode="numeric"
            min={0}
            max={entry.minutes - 1}
            value={value}
            onChange={(event) => {
              setValue(event.target.value);
              setFailed(false);
            }}
            className="tabular-nums"
          />
        </label>
        <dl className="grid grid-cols-[auto_1fr_auto] gap-x-4 gap-y-1.5 tabular-nums">
          <dt>{t('review.correction.recorded')}</dt>
          <dd>{formatRange(entry)}</dd>
          <dd className="text-right">{formatReviewMinutes(entry.minutes, t)}</dd>
          <dt className="font-medium text-[var(--text-primary)]">
            {t('review.correction.corrected')}
          </dt>
          {corrected ? (
            <>
              <dd className="font-medium text-[var(--text-primary)]">
                {formatRange(corrected)}
              </dd>
              <dd className="text-right font-medium text-[var(--text-primary)]">
                {formatReviewMinutes(corrected.minutes, t)}
              </dd>
            </>
          ) : (
            <dd className="col-span-2">
              {t('review.correction.hint', {
                duration: formatReviewMinutes(entry.minutes, t),
              })}
            </dd>
          )}
        </dl>
        <p className="text-[var(--status-warning-fg)]">
          {t('review.correction.irreversible')}
        </p>
        {failed && (
          <p role="alert" className="text-[var(--status-danger-fg)]">
            {t('review.correction.failed')}
          </p>
        )}
        <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" type="submit" disabled={!corrected || saving}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
