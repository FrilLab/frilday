import { useContext, useEffect, useState } from 'react';
import { BookOpen, NotebookPen } from 'lucide-react';
import { LocaleContext } from '../../../i18n/context';
import { getReadingDue, loadAppData } from '../../../infrastructure/storage';
import { getReadingReviewContext } from '../dailyLifeReviewModel';
import type { JournalEntry, ReadingDue, Task, TaskDailyMemo } from '../../../shared/types';

export function DailyLifeReviewContext({ date }: { date: string }) {
  const { t } = useContext(LocaleContext);
  const [readings, setReadings] = useState<ReadingDue[]>([]);
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [memos, setMemos] = useState<TaskDailyMemo[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);

  useEffect(() => {
    let active = true;
    void Promise.all([getReadingDue(date), loadAppData()]).then(([due, data]) => {
      if (!active) return;
      setReadings(getReadingReviewContext(
        due,
        data.readingItems,
        data.readingAcknowledgements,
        date,
      ));
      setEntries(data.journalEntries.filter((entry) => entry.date === date));
      setMemos(data.taskDailyMemos.filter((memo) => memo.date === date));
      setTasks(data.tasks);
    }).catch(() => {
      if (active) {
        setReadings([]);
        setEntries([]);
        setMemos([]);
      }
    });
    return () => { active = false; };
  }, [date]);

  const hasContext = readings.length > 0 || entries.length > 0 || memos.length > 0;

  return (
    <section aria-labelledby="review-daily-context-heading" className="border-y border-[var(--border-subtle)] py-3">
      <h2 id="review-daily-context-heading" className="mb-2 text-xs font-semibold text-[var(--text-secondary)]">{t('review.dailyContext')}</h2>
      {!hasContext ? <p className="text-xs text-[var(--text-muted)]">{t('review.noDailyContext')}</p> : <div className="space-y-3">
        {readings.length > 0 && <div><h3 className="mb-1 flex items-center gap-1.5 text-xs text-[var(--text-muted)]"><BookOpen size={12} aria-hidden="true" />{t('review.readingHistory')}</h3><ul className="space-y-1">{readings.map(({ item, isRead }) => <li key={item.id} className="flex items-start gap-2 text-xs"><span className="w-12 shrink-0 text-[var(--text-muted)]">{isRead ? t('review.read') : t('review.unread')}</span><span className="min-w-0 pointer-coarse:wrap-break-word whitespace-pre-wrap text-[var(--text-secondary)]">{item.title || item.originalText.slice(0, 140)}</span></li>)}</ul></div>}
        {(entries.length > 0 || memos.length > 0) && <div><h3 className="mb-1 flex items-center gap-1.5 text-xs text-[var(--text-muted)]"><NotebookPen size={12} aria-hidden="true" />{t('review.journalContext')}</h3><ul className="space-y-1">{entries.map((entry) => <li key={entry.id} className="pointer-coarse:wrap-break-word whitespace-pre-wrap text-xs text-[var(--text-secondary)]">{entry.text}</li>)}{memos.map((memo) => <li key={`memo-${memo.id}`} className="pointer-coarse:wrap-break-word text-xs text-[var(--text-secondary)]"><span className="text-[var(--text-muted)]">{tasks.find((task) => task.id === memo.taskId)?.title ?? memo.taskId}: </span>{memo.text}</li>)}</ul></div>}
      </div>}
    </section>
  );
}
