import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AlarmClock, Bell, Clock3, Pencil, Plus, X } from 'lucide-react';
import { LocaleContext } from '../../../i18n/context';
import { platformNotifications, platformRuntime, type NotifyPermission } from '../../../infrastructure/platform';
import {
  cancelReminderSchedule,
  listRemindersForDate,
  loadAppData,
  saveReminderSchedule,
  snoozeReminderOccurrence,
} from '../../../infrastructure/storage';
import type {
  DayOfWeek,
  Plan,
  ReadingItem,
  ReminderRuleKind,
  ReminderSchedule,
  ReminderTargetKind,
  ReminderView,
  Task,
} from '../../../shared/types';
import { Button, Dialog } from '../../../shared/ui';

const WEEKDAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function nowMillis(): number {
  return Date.now();
}

function makeId(): string {
  return crypto.randomUUID();
}

function localMinute(date: Date): number {
  return date.getHours() * 60 + date.getMinutes();
}

function parseTime(value: string): number | null {
  if (!value) return null;
  const [hours, minutes] = value.split(':').map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  return hours * 60 + minutes;
}

function formatTime(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function ReminderSection({ date, onError }: { date: string; onError: (message: string) => void }) {
  const { t } = useContext(LocaleContext);
  const [open, setOpen] = useState(false);
  const [schedules, setSchedules] = useState<ReminderSchedule[]>([]);
  const [views, setViews] = useState<ReminderView[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [readings, setReadings] = useState<ReadingItem[]>([]);
  const [permission, setPermission] = useState<NotifyPermission | null>(null);
  const [editing, setEditing] = useState<ReminderSchedule | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [targetKind, setTargetKind] = useState<ReminderTargetKind>('custom');
  const [targetId, setTargetId] = useState('');
  const [label, setLabel] = useState('');
  const [startDate, setStartDate] = useState(date);
  const [time, setTime] = useState('09:00');
  const [ruleKind, setRuleKind] = useState<ReminderRuleKind>('once');
  const [days, setDays] = useState<DayOfWeek[]>(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const now = new Date();
      const [data, todayViews] = await Promise.all([
        loadAppData(),
        listRemindersForDate(date, now.getTime(), localMinute(now)),
      ]);
      setSchedules(data.reminderSchedules);
      setTasks(data.tasks);
      setPlans(data.plans);
      setReadings(data.readingItems);
      setViews(todayViews);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }, [date, onError]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const now = new Date();
        const [data, todayViews] = await Promise.all([
          loadAppData(),
          listRemindersForDate(date, now.getTime(), localMinute(now)),
        ]);
        if (!active) return;
        setSchedules(data.reminderSchedules);
        setTasks(data.tasks);
        setPlans(data.plans);
        setReadings(data.readingItems);
        setViews(todayViews);
      } catch (error) {
        if (active) onError(error instanceof Error ? error.message : String(error));
      }
    };
    void load();
    const interval = window.setInterval(() => void refresh(), 15_000);
    return () => { active = false; window.clearInterval(interval); };
  }, [date, onError, refresh]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const checkPermission = async () => {
      if (document.hidden) return;
      const value = await platformNotifications.getPermission();
      if (active) setPermission(value);
    };
    void checkPermission();
    window.addEventListener('focus', checkPermission);
    document.addEventListener('visibilitychange', checkPermission);
    return () => {
      active = false;
      window.removeEventListener('focus', checkPermission);
      document.removeEventListener('visibilitychange', checkPermission);
    };
  }, [open]);

  const sortedViews = useMemo(
    () => [...views].sort((left, right) => left.schedule.minuteOfDay - right.schedule.minuteOfDay),
    [views],
  );

  const resetForm = () => {
    setEditing(null);
    setFormOpen(false);
    setTargetKind('custom');
    setTargetId('');
    setLabel('');
    setStartDate(date);
    setTime('09:00');
    setRuleKind('once');
    setDays(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  };

  const edit = (schedule: ReminderSchedule) => {
    setEditing(schedule);
    setTargetKind(schedule.targetKind);
    setTargetId(schedule.targetId ?? '');
    setLabel(schedule.label ?? '');
    setStartDate(schedule.startDate);
    setTime(formatTime(schedule.minuteOfDay));
    setRuleKind(schedule.ruleKind);
    setDays(schedule.daysOfWeek);
  };

  const save = async () => {
    const minuteOfDay = parseTime(time);
    if (minuteOfDay == null) return;
    setBusy(true);
    const now = nowMillis();
    try {
      await saveReminderSchedule({
        id: editing?.id ?? makeId(),
        targetKind,
        targetId: ['routine', 'plan', 'reading'].includes(targetKind) ? targetId || null : null,
        label: label.trim() || null,
        startDate,
        minuteOfDay,
        ruleKind: targetKind === 'plan' ? 'once' : ruleKind,
        daysOfWeek: targetKind !== 'plan' && ruleKind === 'weekdays' ? days : [],
        isEnabled: true,
        createdAtMillis: editing?.createdAtMillis ?? now,
        updatedAtMillis: now,
      });
      resetForm();
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const allowNotification = async () => {
    try {
      const next = await platformNotifications.requestPermission();
      setPermission(next);
    } catch {
      setPermission('unsupported');
    }
  };

  const snooze = async (view: ReminderView) => {
    try {
      await snoozeReminderOccurrence(view.schedule.id, view.occurrence.date, nowMillis() + 5 * 60_000);
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const cancel = async (schedule: ReminderSchedule) => {
    // One tap on today's row would otherwise end a reminder for every day.
    if (
      schedule.ruleKind !== 'once' &&
      !window.confirm(t('reminder.confirmTurnOffRepeating', { title: targetLabel(schedule) }))
    ) return;
    try {
      await cancelReminderSchedule(schedule.id, date);
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const turnOn = async (schedule: ReminderSchedule) => {
    try {
      await saveReminderSchedule({ ...schedule, isEnabled: true, updatedAtMillis: nowMillis() });
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const permissionText = permission && {
    system: 'reminder.permissionSystem',
    granted: 'reminder.permissionGranted',
    prompt: 'reminder.permissionNeeded',
    denied: 'reminder.permissionDenied',
    unsupported: 'reminder.permissionUnsupported',
  }[permission];

  const planTitle = (plan?: Plan) => plan?.title ?? tasks.find((task) => task.id === plan?.routineId)?.title;

  const targetLabel = (schedule: ReminderSchedule) => {
    if (schedule.label) return schedule.label;
    if (schedule.targetKind === 'routine') return tasks.find((task) => task.id === schedule.targetId)?.title ?? t('reminder.routine');
    if (schedule.targetKind === 'reading') return readings.find((item) => item.id === schedule.targetId)?.title ?? t('reminder.reading');
    if (schedule.targetKind === 'plan') return planTitle(plans.find((plan) => plan.id === schedule.targetId)) ?? t('reminder.plan');
    if (schedule.targetKind === 'review') return t('reminder.review');
    return t('reminder.custom');
  };

  const statusLabel = (view: ReminderView) => {
    if (view.occurrence.snoozedUntilMillis != null && view.occurrence.status === 'scheduled') return t('reminder.snoozed');
    if (view.delayed || view.occurrence.status === 'delayed') return t('reminder.status.delayed');
    return t(`reminder.status.${view.occurrence.status}`);
  };

  const targetNeedsId = targetKind === 'routine' || targetKind === 'plan' || targetKind === 'reading';
  const targetOptions = targetKind === 'routine'
    ? tasks.map((task) => ({ id: task.id, label: task.title }))
    : targetKind === 'reading'
      ? readings.filter((item) => !item.isArchived).map((item) => ({ id: item.id, label: item.title || item.originalText.slice(0, 60) }))
      : targetKind === 'plan'
        ? plans.map((plan) => ({ id: plan.id, label: `${planTitle(plan) ?? t('reminder.plan')} · ${plan.date}` }))
      : [];

  return (
    <section aria-labelledby="reminder-today-title" className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6">
      <div className="flex items-center justify-between gap-2">
        <h2 id="reminder-today-title" className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]"><AlarmClock size={14} aria-hidden="true" />{t('reminder.title')}</h2>
        <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>{t('reminder.manage')}</Button>
      </div>
      {sortedViews.length === 0 ? <p className="mt-3 text-sm text-[var(--text-muted)]">{t('reminder.noneToday')}</p> : (
        <ul className="mt-2 divide-y divide-[var(--border-subtle)]">{sortedViews.map((view) => <li key={`${view.schedule.id}-${view.occurrence.date}`} className="flex flex-wrap items-center gap-2 py-2"><Clock3 size={13} className="shrink-0 text-[var(--text-muted)]" aria-hidden="true" /><span className="w-11 shrink-0 font-mono text-xs tabular-nums text-[var(--text-muted)]">{formatTime(view.schedule.minuteOfDay)}</span><span className="min-w-28 flex-1 truncate text-sm text-[var(--text-primary)]">{targetLabel(view.schedule)}</span><span className="shrink-0 text-xs text-[var(--text-secondary)]">{statusLabel(view)}</span>{['delivered', 'delayed', 'missed', 'permissionDenied'].includes(view.occurrence.status) && <Button size="xs" variant="ghost" onClick={() => void snooze(view)}>{t('reminder.snooze')}</Button>}{view.schedule.isEnabled && <Button size="icon" variant="ghost" aria-label={t('reminder.cancel')} title={t('reminder.cancel')} onClick={() => void cancel(view.schedule)}><X size={13} aria-hidden="true" /></Button>}</li>)}</ul>
      )}

      <Dialog open={open} onClose={() => { setOpen(false); resetForm(); }} title={t('reminder.manage')} confirmDiscard={formOpen ? t('common.confirmDiscard') : undefined} closeLabel={t('common.close')} maxWidthClassName="max-w-2xl">
        <p className="mb-3 text-xs text-[var(--text-secondary)]">
          {t(platformRuntime.isWebClient() ? 'web.storage.alarms' : 'reminder.localLimit')}
        </p>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {permissionText && <span className="text-xs text-[var(--text-secondary)]">{t(permissionText)}</span>}
          {permission === 'prompt' && (
            <Button size="xs" onClick={() => void allowNotification()}>
              <Bell size={13} aria-hidden="true" />{t('reminder.enableNotifications')}
            </Button>
          )}
          {!editing && !formOpen && (
            <Button size="xs" onClick={() => { resetForm(); setFormOpen(true); }}>
              <Plus size={13} aria-hidden="true" />{t('reminder.add')}
            </Button>
          )}
        </div>
        {formOpen ? (
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="text-xs text-[var(--text-secondary)]">{t('reminder.kind')}<select value={targetKind} onChange={(event) => { const next = event.target.value as ReminderTargetKind; setTargetKind(next); setTargetId(''); if (next === 'plan') setRuleKind('once'); }} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]">{(['custom', 'routine', 'plan', 'reading', 'review'] as ReminderTargetKind[]).map((kind) => <option key={kind} value={kind}>{t(`reminder.${kind}`)}</option>)}</select></label>
              {targetNeedsId ? <label className="text-xs text-[var(--text-secondary)]">{t('reminder.target')}<select required value={targetId} onChange={(event) => setTargetId(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]"><option value="">{t('reminder.selectTarget')}</option>{targetOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label> : <label className="text-xs text-[var(--text-secondary)]">{t('reminder.labelOptional')}<input maxLength={160} value={label} onChange={(event) => setLabel(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]" /></label>}
              <label className="text-xs text-[var(--text-secondary)]">{t('reminder.date')}<input required type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]" /></label>
              <label className="text-xs text-[var(--text-secondary)]">{t('reminder.time')}<input required type="time" value={time} onChange={(event) => setTime(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]" /></label>
              {targetNeedsId && <label className="text-xs text-[var(--text-secondary)]">{t('reminder.labelOptional')}<input maxLength={160} value={label} onChange={(event) => setLabel(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]" /></label>}
              <label className="text-xs text-[var(--text-secondary)]">{t('reminder.repeat')}<select value={targetKind === 'plan' ? 'once' : ruleKind} disabled={targetKind === 'plan'} onChange={(event) => setRuleKind(event.target.value as ReminderRuleKind)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]"><option value="once">{t('reminder.once')}</option><option value="daily">{t('common.daily')}</option><option value="weekdays">{t('reminder.selectedDays')}</option></select></label>
            </div>
            {ruleKind === 'weekdays' && targetKind !== 'plan' && <fieldset className="flex flex-wrap gap-1.5"><legend className="mb-1 text-xs text-[var(--text-secondary)]">{t('reminder.days')}</legend>{WEEKDAYS.map((day) => <Button key={day} size="xs" active={days.includes(day)} aria-pressed={days.includes(day)} onClick={() => setDays((current) => current.includes(day) ? current.filter((entry) => entry !== day) : [...current, day])}>{t(`time.day.${day}`)}</Button>)}</fieldset>}
            <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3"><Button size="sm" onClick={() => { resetForm(); setFormOpen(false); }}>{t('common.cancel')}</Button><Button size="sm" variant="primary" type="submit" disabled={busy || (targetNeedsId && !targetId) || (ruleKind === 'weekdays' && days.length === 0)}>{t('common.save')}</Button></div>
          </form>
        ) : (
          <div className="space-y-2">{schedules.map((schedule) => <div key={schedule.id} className="flex items-center gap-2 border-b border-[var(--border-subtle)] py-2"><span className="w-12 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">{formatTime(schedule.minuteOfDay)}</span><span className="min-w-0 flex-1 truncate text-xs text-[var(--text-primary)]">{targetLabel(schedule)}</span><span className="text-[11px] text-[var(--text-muted)]">{schedule.ruleKind === 'once' ? schedule.startDate : schedule.ruleKind === 'daily' ? t('common.daily') : schedule.daysOfWeek.map((day) => t(`time.day.${day}`)).join(', ')}</span>{schedule.isEnabled ? <Button size="xs" variant="ghost" onClick={() => void cancel(schedule)}>{t('reminder.turnOff')}</Button> : <><span className="text-[11px] text-[var(--text-secondary)]">{t('reminder.off')}</span>{(schedule.ruleKind !== 'once' || schedule.startDate >= date) && <Button size="xs" onClick={() => void turnOn(schedule)}>{t('reminder.turnOn')}</Button>}</>}<Button size="icon" variant="ghost" aria-label={`${t('common.edit')}: ${targetLabel(schedule)}`} onClick={() => { edit(schedule); setFormOpen(true); }}><Pencil size={13} aria-hidden="true" /></Button></div>)}{schedules.length === 0 && <p className="py-4 text-center text-xs text-[var(--text-muted)]">{t('reminder.noneScheduled')}</p>}</div>
        )}
      </Dialog>
    </section>
  );
}
