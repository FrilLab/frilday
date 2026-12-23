import { useContext, useEffect, useRef, useState } from 'react';
import { LocaleContext } from '../../../i18n/context';
import {
  planReminderId,
  type OneOffPlanInput,
} from '../../../domain/plan/oneOffPlan';
import { loadAppData } from '../../../infrastructure/storage';
import type { Plan } from '../../../shared/types';
import { Button, Dialog, Input } from '../../../shared/ui';
import { isValidYmd } from '../../../shared/utils/date';
import { formatTimeOfDay, parseTimeOfDay } from '../../../shared/utils/timeOfDay';

const DURATION_PRESETS = [15, 30, 60, 90] as const;

export type SaveOneOffPlan = (
  input: OneOffPlanInput & { planId?: string; remind: boolean },
) => boolean;

export function OneOffPlanDialog(props: {
  /** Existing Plan to edit, or the date a new one should start on. */
  target: { plan: Plan } | { date: string };
  onClose: () => void;
  onSave: SaveOneOffPlan;
  onDelete: (planId: string) => boolean;
}) {
  const { t } = useContext(LocaleContext);
  const { target, onClose, onSave, onDelete } = props;
  const plan = 'plan' in target ? target.plan : null;
  const titleRef = useRef<HTMLInputElement>(null);

  const [title, setTitle] = useState(plan?.title ?? '');
  const [date, setDate] = useState('date' in target ? target.date : target.plan.date);
  const [time, setTime] = useState(
    plan?.scheduledMinute == null ? '' : formatTimeOfDay(plan.scheduledMinute),
  );
  const [duration, setDuration] = useState(
    String(plan?.durationOverrideMinutes ?? plan?.baselineDurationMinutes ?? 60),
  );
  const [remind, setRemind] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const planId = plan?.id;
  useEffect(() => {
    if (!planId) return;
    let active = true;
    void loadAppData()
      .then((data) => {
        if (!active) return;
        const id = planReminderId(planId);
        setRemind(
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

  const save = () => {
    const durationMinutes = Number(duration.trim());
    if (!title.trim()) return setError(t('task.validation.titleRequired'));
    if (!isValidYmd(date)) return setError(t('task.validation.invalidDate'));
    if (
      !Number.isInteger(durationMinutes) ||
      durationMinutes < 1 ||
      durationMinutes > 720
    ) {
      return setError(t('task.validation.durationInvalid'));
    }
    const saved = onSave({
      planId,
      title,
      date,
      durationMinutes,
      scheduledMinute: parseTimeOfDay(time),
      remind: remind && time !== '',
    });
    if (saved) onClose();
  };

  const labelClass =
    'flex flex-col gap-1 text-xs font-medium text-[var(--text-secondary)]';

  return (
    <Dialog
      open
      onClose={onClose}
      title={plan ? t('plan.oneOff.edit') : t('plan.oneOff.add')}
      closeLabel={t('common.close')}
      maxWidthClassName="max-w-md"
      initialFocusRef={titleRef}>
      <form
        className="space-y-3.5"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}>
        <label className={labelClass}>
          {t('task.title')}
          <Input
            ref={titleRef}
            value={title}
            maxLength={80}
            placeholder={t('plan.oneOff.titlePlaceholder')}
            onChange={(event) => {
              setTitle(event.target.value);
              setError(null);
            }}
          />
        </label>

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

        <div className="flex flex-wrap items-end gap-2">
          <label className={labelClass}>
            {t('time.durationMin')}
            <Input
              type="number"
              min={1}
              max={720}
              value={duration}
              onChange={(event) => {
                setDuration(event.target.value);
                setError(null);
              }}
              className="w-24 text-right tabular-nums"
            />
          </label>
          <div className="flex gap-1.5">
            {DURATION_PRESETS.map((minutes) => (
              <Button
                key={minutes}
                size="sm"
                active={duration === String(minutes)}
                aria-pressed={duration === String(minutes)}
                onClick={() => {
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
            type="checkbox"
            checked={remind && time !== ''}
            disabled={time === ''}
            onChange={(event) => setRemind(event.target.checked)}
          />
          {t('plan.oneOff.remind')}
        </label>

        {error && (
          <p className="text-xs text-[var(--status-danger-fg)]" role="alert">
            {error}
          </p>
        )}

        <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-3">
          {planId && (
            <Button
              variant="danger"
              onClick={() => {
                if (!window.confirm(t('plan.oneOff.deleteConfirm', { title }))) return;
                if (onDelete(planId)) onClose();
              }}>
              {t('task.delete')}
            </Button>
          )}
          <Button className="ml-auto" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button variant="primary" type="submit">
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
