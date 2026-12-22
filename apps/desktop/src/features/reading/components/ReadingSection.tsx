import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, BookOpen, Check, Plus } from 'lucide-react';
import { LocaleContext } from '../../../i18n/context';
import { archiveReadingItem, getReadingDue, loadAppData, reorderReadingItems, saveReadingItem, setReadingAcknowledgement } from '../../../infrastructure/storage';
import type { DayOfWeek, ReadingAcknowledgement, ReadingDue, ReadingItem, ReadingScheduleKind } from '../../../shared/types';
import { Button, Dialog } from '../../../shared/ui';

const WEEKDAYS: DayOfWeek[] = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function nowMillis(): number {
  return Date.now();
}

function makeId(): string {
  return crypto.randomUUID();
}

function toMinutes(value: string): number | null {
  if (!value) return null;
  const [hours, minutes] = value.split(':').map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  return hours * 60 + minutes;
}

function toClock(minutes: number | null): string {
  if (minutes == null) return '';
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

export function ReadingSection({ date, onError }: { date: string; onError: (message: string) => void }) {
  const { t } = useContext(LocaleContext);
  const [due, setDue] = useState<ReadingDue[]>([]);
  const [items, setItems] = useState<ReadingItem[]>([]);
  const [history, setHistory] = useState<ReadingAcknowledgement[]>([]);
  const [open, setOpen] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [editing, setEditing] = useState<ReadingItem | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [source, setSource] = useState('');
  const [text, setText] = useState('');
  const [translation, setTranslation] = useState('');
  const [scheduleKind, setScheduleKind] = useState<ReadingScheduleKind>('daily');
  const [days, setDays] = useState<DayOfWeek[]>(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
  const [scheduledTime, setScheduledTime] = useState('');
  const [busy, setBusy] = useState(false);
  const refreshGeneration = useRef(0);

  const refresh = useCallback(async () => {
    const generation = ++refreshGeneration.current;
    try {
      const [data, todaysDue] = await Promise.all([loadAppData(), getReadingDue(date)]);
      if (generation !== refreshGeneration.current) return;
      setItems(data.readingItems);
      setHistory(data.readingAcknowledgements);
      setDue(todaysDue);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }, [date, onError]);

  useEffect(() => {
    let active = true;
    const generation = ++refreshGeneration.current;
    void (async () => {
      try {
        const [data, todaysDue] = await Promise.all([loadAppData(), getReadingDue(date)]);
        if (!active || generation !== refreshGeneration.current) return;
        setItems(data.readingItems);
        setHistory(data.readingAcknowledgements);
        setDue(todaysDue);
      } catch (error) {
        if (active) onError(error instanceof Error ? error.message : String(error));
      }
    })();
    return () => { active = false; };
  }, [date, onError]);

  const activeItems = useMemo(
    () => items.filter((item) => !item.isArchived).sort((left, right) => left.position - right.position),
    [items],
  );

  const resetForm = () => {
    setEditing(null);
    setFormOpen(false);
    setTitle('');
    setSource('');
    setText('');
    setTranslation('');
    setScheduleKind('daily');
    setDays(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    setScheduledTime('');
  };

  const editItem = (item: ReadingItem) => {
    setEditing(item);
    setFormOpen(true);
    setTitle(item.title ?? '');
    setSource(item.source ?? '');
    setText(item.originalText);
    setTranslation(item.translation ?? '');
    setScheduleKind(item.scheduleKind);
    setDays(item.daysOfWeek);
    setScheduledTime(toClock(item.scheduledMinutesAfterMidnight));
    setShowHistory(false);
  };

  const save = async () => {
    setBusy(true);
    try {
      const now = nowMillis();
      const item: ReadingItem = {
        id: editing?.id ?? makeId(),
        title: title.trim() || null,
        source: source.trim() || null,
        originalText: text,
        translation: translation.trim() || null,
        scheduleKind,
        daysOfWeek: scheduleKind === 'weekdays' ? days : [],
        scheduledMinutesAfterMidnight: toMinutes(scheduledTime),
        position: editing?.position ?? activeItems.length,
        isArchived: editing?.isArchived ?? false,
        createdAtMillis: editing?.createdAtMillis ?? now,
        updatedAtMillis: now,
      };
      await saveReadingItem(item);
      resetForm();
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const acknowledge = async (itemId: string, isRead: boolean) => {
    try {
      await setReadingAcknowledgement(itemId, date, isRead, nowMillis());
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const setArchived = async (itemId: string, isArchived: boolean) => {
    try {
      await archiveReadingItem(itemId, isArchived, nowMillis());
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  const moveItem = async (index: number, offset: -1 | 1) => {
    const destination = index + offset;
    if (destination < 0 || destination >= activeItems.length) return;
    const ordered = [...activeItems];
    [ordered[index], ordered[destination]] = [ordered[destination], ordered[index]];
    try {
      await reorderReadingItems(ordered.map((item) => item.id));
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <section aria-labelledby="reading-today-title" className="border-t border-[var(--border-subtle)] px-4 py-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="reading-today-title" className="flex items-center gap-2 text-xs font-semibold text-[var(--text-secondary)]">
          <BookOpen size={14} aria-hidden="true" />
          {t('reading.title')}
          {due.length > 0 && <span className="font-normal text-[var(--text-muted)]">{due.filter((entry) => entry.isRead).length}/{due.length}</span>}
        </h2>
        <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>{t('reading.library')}</Button>
      </div>
      {due.length === 0 ? (
        <p className="mt-2 text-xs text-[var(--text-muted)]">{t('reading.noneDue')}</p>
      ) : (
        <ul className="mt-2 divide-y divide-[var(--border-subtle)]">
          {due.map(({ item, isRead }) => (
            <li key={item.id} className="flex items-start gap-3 py-2">
              <Button
                size="icon"
                variant={isRead ? 'primary' : 'secondary'}
                aria-label={isRead ? t('reading.markUnread') : t('reading.markRead')}
                aria-pressed={isRead}
                onClick={() => void acknowledge(item.id, !isRead)}>
                <Check size={14} aria-hidden="true" />
              </Button>
              <div className="min-w-0 flex-1">
                {item.title && <h3 className="text-xs font-medium text-[var(--text-primary)]">{item.title}</h3>}
                <p className="whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-secondary)]">{item.originalText}</p>
                {item.translation && <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-[var(--text-muted)]">{item.translation}</p>}
                {item.source && <p className="mt-1 text-[11px] text-[var(--text-muted)]">{item.source}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}

      <Dialog open={open} onClose={() => { setOpen(false); resetForm(); }} title={t('reading.library')} closeLabel={t('common.close')} maxWidthClassName="max-w-2xl">
        <div className="mb-3 flex items-center justify-between gap-3">
          <p className="text-xs text-[var(--text-secondary)]">{t('reading.libraryDescription')}</p>
          {!formOpen && !showHistory && <Button size="xs" onClick={() => { resetForm(); setFormOpen(true); }}><Plus size={13} aria-hidden="true" />{t('reading.add')}</Button>}
        </div>

        {formOpen ? (
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <label className="block text-xs text-[var(--text-secondary)]">{t('reading.passage')}
              <textarea autoFocus required maxLength={20000} value={text} onChange={(event) => setText(event.target.value)} rows={5} className="mt-1 w-full resize-y rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] p-2 text-sm text-[var(--text-primary)]" />
            </label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="text-xs text-[var(--text-secondary)]">{t('reading.optionalTitle')}<input maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-sm text-[var(--text-primary)]" /></label>
              <label className="text-xs text-[var(--text-secondary)]">{t('reading.source')}<input maxLength={500} value={source} onChange={(event) => setSource(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-sm text-[var(--text-primary)]" /></label>
            </div>
            <label className="block text-xs text-[var(--text-secondary)]">{t('reading.translation')}<textarea maxLength={20000} value={translation} onChange={(event) => setTranslation(event.target.value)} rows={3} className="mt-1 w-full resize-y rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] p-2 text-sm text-[var(--text-primary)]" /></label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <label className="text-xs text-[var(--text-secondary)]">{t('reading.schedule')}<select value={scheduleKind} onChange={(event) => setScheduleKind(event.target.value as ReadingScheduleKind)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]"><option value="daily">{t('common.daily')}</option><option value="weekdays">{t('reading.selectedDays')}</option></select></label>
              <label className="text-xs text-[var(--text-secondary)]">{t('reading.timeOptional')}<input type="time" value={scheduledTime} onChange={(event) => setScheduledTime(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]" /></label>
            </div>
            {scheduleKind === 'weekdays' && <fieldset className="flex flex-wrap gap-1.5"><legend className="mb-1 text-xs text-[var(--text-secondary)]">{t('reading.days')}</legend>{WEEKDAYS.map((day) => <Button key={day} size="xs" active={days.includes(day)} aria-pressed={days.includes(day)} onClick={() => setDays((current) => current.includes(day) ? current.filter((entry) => entry !== day) : [...current, day])}>{t(`time.day.${day}`)}</Button>)}</fieldset>}
            <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3"><Button size="sm" onClick={resetForm}>{t('common.cancel')}</Button><Button size="sm" variant="primary" type="submit" disabled={busy || !text.trim() || (scheduleKind === 'weekdays' && days.length === 0)}>{t('common.save')}</Button></div>
          </form>
        ) : showHistory ? (
          <div>
            <Button size="xs" variant="ghost" onClick={() => setShowHistory(false)}>{t('reading.library')}</Button>
            <ul className="mt-2 divide-y divide-[var(--border-subtle)]">{history.filter((entry) => entry.readAtMillis != null).sort((a, b) => b.date.localeCompare(a.date)).map((entry) => {
              const item = items.find((candidate) => candidate.id === entry.itemId);
              return <li key={`${entry.itemId}-${entry.date}`} className="py-2 text-xs"><span className="tabular-nums text-[var(--text-muted)]">{entry.date}</span><span className="ml-3 text-[var(--text-primary)]">{item?.title || item?.originalText.slice(0, 80) || t('reading.archivedItem')}</span></li>;
            })}{history.every((entry) => entry.readAtMillis == null) && <li className="py-3 text-xs text-[var(--text-muted)]">{t('reading.noHistory')}</li>}</ul>
          </div>
        ) : (
          <div>
            <div className="mb-3 flex items-center justify-between"><h3 className="text-xs font-medium text-[var(--text-primary)]">{t('reading.activeItems')}</h3><Button size="xs" variant="ghost" onClick={() => setShowHistory(true)}>{t('reading.history')}</Button></div>
            {activeItems.length === 0 && <p className="py-3 text-xs text-[var(--text-muted)]">{t('reading.emptyLibrary')}</p>}
            <ul className="divide-y divide-[var(--border-subtle)]">{activeItems.map((item, index) => <li key={item.id} className="flex items-start gap-2 py-2"><div className="flex flex-col"><Button size="icon" variant="ghost" aria-label={t('reading.moveUp')} disabled={index === 0} onClick={() => void moveItem(index, -1)}><ArrowUp size={13} aria-hidden="true" /></Button><Button size="icon" variant="ghost" aria-label={t('reading.moveDown')} disabled={index === activeItems.length - 1} onClick={() => void moveItem(index, 1)}><ArrowDown size={13} aria-hidden="true" /></Button></div><div className="min-w-0 flex-1"><p className="text-xs font-medium text-[var(--text-primary)]">{item.title || item.originalText.slice(0, 80)}</p><p className="mt-0.5 line-clamp-2 text-xs text-[var(--text-secondary)]">{item.originalText}</p><p className="mt-1 text-[11px] text-[var(--text-muted)]">{item.scheduleKind === 'daily' ? t('common.daily') : item.daysOfWeek.map((day) => t(`time.day.${day}`)).join(', ')}{item.scheduledMinutesAfterMidnight != null ? ` · ${toClock(item.scheduledMinutesAfterMidnight)}` : ''}</p></div><Button size="xs" variant="ghost" onClick={() => editItem(item)}>{t('common.edit')}</Button><Button size="xs" variant="ghost" onClick={() => void setArchived(item.id, true)}>{t('task.archive')}</Button></li>)}</ul>
            {items.filter((item) => item.isArchived).length > 0 && <details className="mt-3"><summary className="cursor-pointer text-xs text-[var(--text-secondary)]">{t('reading.archivedItems')}</summary><ul className="mt-1">{items.filter((item) => item.isArchived).map((item) => <li key={item.id} className="flex items-center justify-between gap-2 py-2 text-xs"><span className="truncate">{item.title || item.originalText.slice(0, 80)}</span><Button size="xs" variant="ghost" onClick={() => void setArchived(item.id, false)}>{t('task.restore')}</Button></li>)}</ul></details>}
          </div>
        )}
      </Dialog>
    </section>
  );
}
