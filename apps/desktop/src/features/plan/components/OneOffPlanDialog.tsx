import { useContext, useEffect, useRef, useState } from 'react';
import { LocaleContext } from '../../../i18n/context';
import type { ActivitySuggestion } from '../../../domain/activity/activityAutocomplete';
import {
  planReminderId,
  type OneOffPlanInput,
} from '../../../domain/plan/oneOffPlan';
import { loadAppData } from '../../../infrastructure/storage';
import type { Plan } from '../../../shared/types';
import { Button, Dialog, Input } from '../../../shared/ui';
import { isValidYmd } from '../../../shared/utils/date';
import { formatTimeOfDay, parseTimeOfDay } from '../../../shared/utils/timeOfDay';
import { ActivityTitleAutocomplete } from '../../activity/components/ActivityTitleAutocomplete';

const DURATION_PRESETS = [15, 30, 60, 90] as const;

export type SaveOneOffPlan = (
  input: OneOffPlanInput & {
    planId?: string;
    linkedRoutineId?: string | null;
    remind?: boolean;
  },
) => boolean | Promise<boolean>;

export function OneOffPlanDialog(props: {
  /** Existing Plan to edit, or the date a new one should start on. */
  target: { plan: Plan } | { date: string };
  suggestions?: readonly ActivitySuggestion[];
  externalError?: string;
  onClose: () => void;
  onSave: SaveOneOffPlan;
  onDelete: (planId: string) => boolean | Promise<boolean>;
}) {
  const { t } = useContext(LocaleContext);
  const { target, suggestions = [], externalError, onClose, onSave, onDelete } =
    props;
  const plan = 'plan' in target ? target.plan : null;
  const titleRef = useRef<HTMLInputElement>(null);

  const initialDuration = plan
    ? plan.durationOverrideMinutes ?? plan.baselineDurationMinutes
    : 60;

  const [title, setTitle] = useState(plan?.title ?? '');
  const [linkedRoutine, setLinkedRoutine] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [date, setDate] = useState('date' in target ? target.date : target.plan.date);
  const [time, setTime] = useState(
    plan?.scheduledMinute == null ? '' : formatTimeOfDay(plan.scheduledMinute),
  );
  const [noTargetDuration, setNoTargetDuration] = useState(
    plan != null && initialDuration == null,
  );
  const [duration, setDuration] = useState(
    String(initialDuration ?? 60),
  );
  // An unreadable or still loading reminder is not an instruction to turn it off.
  const [remind, setRemind] = useState<boolean | undefined>(plan ? undefined : false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An error from before the dialog opened is not about this plan.
  const [earlierError, setEarlierError] = useState(externalError);
  const saveError = externalError === earlierError ? null : externalError;

  const planId = plan?.id;
  useEffect(() => {
    if (!planId) return;
    let active = true;
    void loadAppData()
      .then((data) => {
        if (!active) return;
        const id = planReminderId(planId);
        setRemind((choice) => choice ??
          data.reminderSchedules.some((item) => item.id === id && item.isEnabled),
        );
      })
      .catch(() => {
        // The Plan stays editable when its reminder cannot be read.
      });
    return () => {
      active = false;
    };
  }, [planId]);

  const save = async () => {
    if (saving) return;
    if (!title.trim()) return setError(t('task.validation.titleRequired'));
    if (!isValidYmd(date)) return setError(t('task.validation.invalidDate'));

    let durationMinutes: number | null = null;
    if (!noTargetDuration) {
      const parsed = Number(duration.trim());
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 720) {
        return setError(t('task.validation.durationInvalid'));
      }
      durationMinutes = parsed;
    }

    setSaving(true);
    setEarlierError(undefined);
    try {
      const saved = await onSave({
        planId,
        linkedRoutineId: linkedRoutine?.id ?? null,
        title,
        date,
        durationMinutes,
        scheduledMinute: parseTimeOfDay(time),
        remind: time === '' ? false : remind,
      });
      if (saved) onClose();
    } finally {
      setSaving(false);
    }
  };

  const labelClass =
    'flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]';

  return (
    <Dialog
      open
      onClose={() => { if (!saving) onClose(); }}
      title={plan ? t('plan.oneOff.edit') : t('plan.oneOff.add')}
      closeLabel={t('common.close')}
      maxWidthClassName="max-w-md"
      confirmDiscard={t('common.confirmDiscard')}
      initialFocusRef={titleRef}>
      <form
        inert={saving}
        aria-busy={saving}
        className="space-y-3.5"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}>
        <div className={labelClass}>
          <label htmlFor="one-off-plan-title">{t('task.title')}</label>
          <ActivityTitleAutocomplete
            id="one-off-plan-title"
            inputRef={titleRef}
            value={title}
            maxLength={80}
            placeholder={t('plan.oneOff.titlePlaceholder')}
            suggestions={suggestions}
            allowRoutineLink={!plan}
            onChange={(nextValue) => {
              setTitle(nextValue);
              // Never keep an implicit routine link if the user edits the title freely.
              if (linkedRoutine && nextValue.trim() !== linkedRoutine.title) {
                setLinkedRoutine(null);
              }
              setError(null);
            }}
            onSelectSuggestion={(suggestion, { linkToRoutine }) => {
              setTitle(suggestion.title);
              if (linkToRoutine && suggestion.kind === 'routine' && suggestion.routineId) {
                setLinkedRoutine({
                  id: suggestion.routineId,
                  title: suggestion.title,
                });
              } else {
                setLinkedRoutine(null);
              }

              if (suggestion.durationMinutes == null) {
                setNoTargetDuration(true);
              } else {
                setNoTargetDuration(false);
                setDuration(String(suggestion.durationMinutes));
              }

              if (!time && suggestion.scheduledMinute != null) {
                setTime(formatTimeOfDay(suggestion.scheduledMinute));
              }
              setError(null);
            }}
          />
          {linkedRoutine && (
            <div className="mt-1 flex items-center justify-between gap-2 rounded border border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-2 py-1 text-[11px] font-normal text-[var(--text-secondary)]">
              <span className="truncate">
                {t('autocomplete.linkedToRoutine', {
                  routine: linkedRoutine.title,
                })}
              </span>
              <button
                type="button"
                onClick={() => setLinkedRoutine(null)}
                className="shrink-0 font-medium text-[var(--text-primary)] underline-offset-2 hover:underline">
                {t('autocomplete.titleOnly')}
              </button>
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className={labelClass}>
            {t('plan.oneOff.date')}
            <Input
              type="date"
              value={date}
              onChange={(event) => {
                setDate(event.target.value);
                setError(null);
              }}
              className="tabular-nums"
            />
          </label>
          <label className={labelClass}>
            {t('plan.oneOff.time')}
            <Input
              type="time"
              value={time}
              onChange={(event) => setTime(event.target.value)}
              className="tabular-nums"
            />
          </label>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <label className={labelClass}>
              {t('time.durationMin')}
              <Input
                type="number"
                min={1}
                max={720}
                disabled={noTargetDuration}
                value={duration}
                onChange={(event) => {
                  setDuration(event.target.value);
                  setError(null);
                }}
                className="w-24 text-right tabular-nums"
              />
            </label>
            <div className="flex flex-wrap gap-1.5">
              {DURATION_PRESETS.map((minutes) => (
                <Button
                  key={minutes}
                  size="sm"
                  disabled={noTargetDuration}
                  active={!noTargetDuration && duration === String(minutes)}
                  aria-pressed={!noTargetDuration && duration === String(minutes)}
                  onClick={() => {
                    setNoTargetDuration(false);
                    setDuration(String(minutes));
                    setError(null);
                  }}>
                  {minutes}
                  {t('time.minuteShort')}
                </Button>
              ))}
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
            <input
              id="one-off-no-target"
              type="checkbox"
              checked={noTargetDuration}
              onChange={(event) => {
                setNoTargetDuration(event.target.checked);
                setError(null);
              }}
            />
            {t('task.noTargetDuration')}
          </label>
        </div>

        <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={remind === true && time !== ''}
            disabled={time === ''}
            onChange={(event) => setRemind(event.target.checked)}
          />
          {t('plan.oneOff.remind')}
        </label>

        {(error || saveError) && (
          <p className="text-xs text-[var(--status-danger-fg)]" role="alert">
            {error || saveError}
          </p>
        )}

        <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
          {planId && (
            <Button
              variant="danger"
              disabled={saving}
              onClick={async () => {
                if (saving || !window.confirm(t('plan.oneOff.deleteConfirm', { title }))) return;
                setEarlierError(undefined);
                setSaving(true);
                try {
                  if (await onDelete(planId)) onClose();
                } finally {
                  setSaving(false);
                }
              }}>
              {t('task.delete')}
            </Button>
          )}
          <Button className="ml-auto" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit" disabled={saving}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
