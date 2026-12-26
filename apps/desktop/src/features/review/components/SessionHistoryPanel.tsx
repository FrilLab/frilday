import { useContext, useEffect, useMemo, useState } from 'react';
import { BookOpen, NotebookPen, Pencil } from 'lucide-react';
import { LocaleContext } from '../../../i18n/context';
import { loadAppData } from '../../../infrastructure/storage';
import type {
  JournalEntry,
  Plan,
  ReadingAcknowledgement,
  ReadingItem,
  Task,
  TaskDailyMemo,
  TimeEntry,
} from '../../../shared/types';
import { formatReviewMinutes } from '../../../app/pages/reviewModel';
import { Button } from '../../../shared/ui';
import { CorrectSessionDialog } from './CorrectSessionDialog';

function formatClock(iso: string, locale: string): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatDateHeading(ymd: string, locale: string): string {
  const [year, month, day] = ymd.split('-').map(Number);
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  }).format(new Date(year, month - 1, day, 12));
}

export function SessionHistoryPanel(props: {
  hydrated: boolean;
  tasks: Task[];
  plans: Plan[];
  timeEntries: TimeEntry[];
  startYmd: string;
  endYmd: string;
  onSelectRoutineAnalytics: (routineId: string) => void;
  onShortenSession: (sessionId: string, minutes: number) => Promise<boolean>;
}) {
  const {
    hydrated,
    tasks,
    plans,
    timeEntries,
    startYmd,
    endYmd,
    onSelectRoutineAnalytics,
    onShortenSession,
  } = props;
  const { locale, t } = useContext(LocaleContext);

  const [correcting, setCorrecting] = useState<{
    entry: TimeEntry;
    title: string;
  } | null>(null);
  const [journals, setJournals] = useState<JournalEntry[]>([]);
  const [memos, setMemos] = useState<TaskDailyMemo[]>([]);
  const [readings, setReadings] = useState<ReadingItem[]>([]);
  const [readingAcks, setReadingAcks] = useState<ReadingAcknowledgement[]>([]);

  useEffect(() => {
    if (!hydrated) return;
    let active = true;
    void loadAppData()
      .then((data) => {
        if (!active) return;
        setJournals(data.journalEntries);
        setMemos(data.taskDailyMemos);
        setReadings(data.readingItems);
        setReadingAcks(data.readingAcknowledgements);
      })
      .catch(() => {
        if (active) {
          setJournals([]);
          setMemos([]);
          setReadings([]);
          setReadingAcks([]);
        }
      });
    return () => {
      active = false;
    };
  }, [hydrated, startYmd, endYmd]);

  const taskById = useMemo(
    () => new Map(tasks.map((task) => [task.id, task])),
    [tasks],
  );
  const planById = useMemo(
    () => new Map(plans.map((plan) => [plan.id, plan])),
    [plans],
  );
  const readingById = useMemo(
    () => new Map(readings.map((item) => [item.id, item])),
    [readings],
  );

  const groupedDates = useMemo(() => {
    const inRange = (date: string) => date >= startYmd && date <= endYmd;
    const dateSet = new Set<string>();
    for (const entry of timeEntries) {
      if (inRange(entry.date)) dateSet.add(entry.date);
    }
    for (const entry of journals) {
      if (inRange(entry.date)) dateSet.add(entry.date);
    }
    for (const memo of memos) {
      if (inRange(memo.date)) dateSet.add(memo.date);
    }
    for (const ack of readingAcks) {
      if (ack.readAtMillis != null && inRange(ack.date)) dateSet.add(ack.date);
    }

    return [...dateSet]
      .sort((a, b) => b.localeCompare(a))
      .map((date) => {
        const daySessions = timeEntries
          .filter((entry) => entry.date === date)
          .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
        const dayJournals = journals.filter((entry) => entry.date === date);
        const dayMemos = memos.filter((memo) => memo.date === date);
        const dayReadings = readingAcks
          .filter((ack) => ack.date === date && ack.readAtMillis != null)
          .map((ack) => readingById.get(ack.itemId))
          .filter((item): item is ReadingItem => item != null);
        const totalMinutes = daySessions.reduce(
          (sum, entry) => sum + (entry.minutes ?? 0),
          0,
        );
        return {
          date,
          daySessions,
          dayJournals,
          dayMemos,
          dayReadings,
          totalMinutes,
        };
      });
  }, [timeEntries, journals, memos, readingAcks, readingById, startYmd, endYmd]);

  const formatRange = (entry: TimeEntry) =>
    entry.endedAt == null
      ? `${formatClock(entry.startedAt, locale)} – ${
          entry.pausedAt ? t('timer.paused') : t('timer.running')
        }`
      : `${formatClock(entry.startedAt, locale)} – ${formatClock(entry.endedAt, locale)}`;

  if (groupedDates.length === 0) {
    return (
      <p className="py-8 text-sm text-[var(--text-secondary)]">
        {t('review.noSessionsInPeriod')}
      </p>
    );
  }

  return (
    <div className="space-y-6">
      {groupedDates.map((group) => (
        <section
          key={group.date}
          aria-label={group.date}
          className="space-y-2 border-b border-[var(--border-subtle)] pb-4 last:border-b-0">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {formatDateHeading(group.date, locale)}
            </h3>
            <span className="tabular-nums text-xs text-[var(--text-secondary)]">
              {t('review.sessionCount', { count: group.daySessions.length })}
              {group.totalMinutes > 0 && (
                <> · {formatReviewMinutes(group.totalMinutes, t)}</>
              )}
            </span>
          </div>

          {group.daySessions.length > 0 && (
            <ul className="divide-y divide-[var(--border-subtle)]">
              {group.daySessions.map((entry) => {
                const task = taskById.get(entry.taskId);
                const plan = entry.planId ? planById.get(entry.planId) : undefined;
                const title =
                  task?.title ?? plan?.title ?? t('review.unknownRoutine');
                const isOpen = entry.endedAt == null;

                return (
                  <li
                    key={entry.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                    <div className="flex min-w-0 items-center gap-2">
                      {task ? (
                        <button
                          type="button"
                          onClick={() => onSelectRoutineAnalytics(task.id)}
                          className="truncate text-left font-medium text-[var(--text-primary)] hover:underline">
                          {title}
                        </button>
                      ) : (
                        <span className="truncate font-medium text-[var(--text-primary)]">
                          {title}
                        </span>
                      )}
                      {task && !task.isActive && (
                        <span className="text-[10px] text-[var(--text-muted)]">
                          ({t('common.archived')})
                        </span>
                      )}
                      <span className="tabular-nums text-[var(--text-muted)]">
                        {formatRange(entry)}
                      </span>
                    </div>
                    <span className="flex shrink-0 items-center gap-1 tabular-nums font-medium text-[var(--text-primary)]">
                      {!isOpen && entry.minutes > 0 && (
                        <Button
                          variant="ghost"
                          size="sm"
                          title={t('review.correction.action')}
                          aria-label={`${t('review.correction.action')}: ${title}`}
                          onClick={() => setCorrecting({ entry, title })}>
                          <Pencil size={12} aria-hidden="true" />
                        </Button>
                      )}
                      {isOpen
                        ? entry.pausedAt
                          ? t('timer.paused')
                          : t('timer.running')
                        : entry.minutes === 0
                          ? t('review.zeroDuration')
                          : formatReviewMinutes(entry.minutes, t)}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          {group.dayReadings.length > 0 && (
            <div className="space-y-1 pt-1 text-xs">
              <h4 className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                <BookOpen size={12} aria-hidden="true" />
                {t('review.readingHistory')}
              </h4>
              <ul className="space-y-0.5 text-[var(--text-secondary)]">
                {group.dayReadings.map((item) => (
                  <li key={item.id} className="truncate">
                    {item.title || item.originalText.slice(0, 120)}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(group.dayJournals.length > 0 || group.dayMemos.length > 0) && (
            <div className="space-y-1 pt-1 text-xs">
              <h4 className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                <NotebookPen size={12} aria-hidden="true" />
                {t('review.journalContext')}
              </h4>
              <ul className="space-y-1 text-[var(--text-secondary)]">
                {group.dayJournals.map((entry) => (
                  <li key={entry.id} className="pointer-coarse:wrap-break-word whitespace-pre-wrap">
                    {entry.text}
                  </li>
                ))}
                {group.dayMemos.map((memo) => (
                  <li key={`memo-${memo.id}`} className="pointer-coarse:wrap-break-word whitespace-pre-wrap">
                    <span className="text-[var(--text-muted)]">
                      {taskById.get(memo.taskId)?.title ??
                        planById.get(memo.taskId)?.title ??
                        t('review.unknownRoutine')}:{' '}
                    </span>
                    {memo.text}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ))}
      {correcting && (
        <CorrectSessionDialog
          entry={correcting.entry}
          title={correcting.title}
          formatRange={formatRange}
          onShorten={onShortenSession}
          onClose={() => setCorrecting(null)}
        />
      )}
    </div>
  );
}
