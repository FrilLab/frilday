import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { create } from 'zustand';
import { ChevronLeft, ChevronRight, Download, NotebookPen, Plus, Search, Trash2 } from 'lucide-react';
import { LocaleContext } from '../../../i18n/context';
import { platformRuntime } from '../../../infrastructure/platform';
import { handOffFile } from '../../../infrastructure/web/device';
import { deleteJournalEntry, loadAppData, saveJournalEntry } from '../../../infrastructure/storage';
import { draftAfterQuickMemoSave, shiftJournalDate } from '../journalModel';
import type { JournalEntry, Plan, Task, TaskDailyMemo, TimeEntry } from '../../../shared/types';
import { Button, Dialog } from '../../../shared/ui';

// Today unmounts on main navigation. Keep one unsaved note in this window
// only, separate from saved entries, backups and the app's persistence layer.
const useQuickMemo = create(() => ({ text: '', date: '', saving: false }));

function makeId(): string {
  return crypto.randomUUID();
}

function exportMarkdown(entries: JournalEntry[], memos: TaskDailyMemo[], activityName: (id: string) => string): string {
  const dates = new Set([...entries.map((entry) => entry.date), ...memos.map((memo) => memo.date)]);
  const orderedDates = [...dates].sort((left, right) => right.localeCompare(left));
  return [
    '# FrilDay Journal',
    '',
    ...orderedDates.flatMap((date) => [
      `## ${date}`,
      '',
      ...entries.filter((entry) => entry.date === date).flatMap((entry) => [entry.text, '', '---', '']),
      ...memos.filter((memo) => memo.date === date).flatMap((memo) => [
        `### ${activityName(memo.taskId)}`,
        '',
        memo.text,
        '',
        '---',
        '',
      ]),
    ]),
  ].join('\n');
}

export function JournalSection({ date, onError }: { date: string; onError: (message: string) => void }) {
  const { locale, t } = useContext(LocaleContext);
  const [open, setOpen] = useState(false);
  const [selectedDate, setSelectedDate] = useState(date);
  const [entries, setEntries] = useState<JournalEntry[]>([]);
  const [memos, setMemos] = useState<TaskDailyMemo[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [sessions, setSessions] = useState<TimeEntry[]>([]);
  const [search, setSearch] = useState('');
  const { text: draft, date: draftDate, saving } = useQuickMemo();
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<JournalEntry | null>(null);
  const [entryDate, setEntryDate] = useState(date);
  const [entryText, setEntryText] = useState('');
  const [routineId, setRoutineId] = useState('');
  const [planId, setPlanId] = useState('');
  const [sessionId, setSessionId] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await loadAppData();
      setEntries(data.journalEntries);
      setMemos(data.taskDailyMemos);
      setTasks(data.tasks);
      setPlans(data.plans);
      setSessions(data.timeEntries);
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  }, [onError]);

  useEffect(() => {
    let active = true;
    void loadAppData().then((data) => {
      if (!active) return;
      setEntries(data.journalEntries);
      setMemos(data.taskDailyMemos);
      setTasks(data.tasks);
      setPlans(data.plans);
      setSessions(data.timeEntries);
    }).catch((error: unknown) => {
      if (active) onError(error instanceof Error ? error.message : String(error));
    });
    return () => { active = false; };
  }, [onError]);

  const entriesForView = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return entries
      .filter((entry) => query ? entry.text.toLocaleLowerCase().includes(query) : entry.date === selectedDate)
      .sort((left, right) => right.createdAtMillis - left.createdAtMillis);
  }, [entries, search, selectedDate]);

  const memosForView = useMemo(() => {
    const query = search.trim().toLocaleLowerCase();
    return memos.filter((memo) => query
      ? memo.text.toLocaleLowerCase().includes(query) || (tasks.find((task) => task.id === memo.taskId)?.title ?? '').toLocaleLowerCase().includes(query)
      : memo.date === selectedDate);
  }, [memos, search, selectedDate, tasks]);

  const resetForm = (defaultDate = selectedDate) => {
    setEditing(null);
    setFormOpen(false);
    setEntryDate(defaultDate);
    setEntryText('');
    setRoutineId('');
    setPlanId('');
    setSessionId('');
  };

  const edit = (entry: JournalEntry) => {
    setEditing(entry);
    setFormOpen(true);
    setEntryDate(entry.date);
    setEntryText(entry.text);
    setRoutineId(entry.routineId ?? '');
    setPlanId(entry.planId ?? '');
    setSessionId(entry.sessionId ?? '');
  };

  const save = async () => {
    setBusy(true);
    const now = Date.now();
    const entry: JournalEntry = {
      id: editing?.id ?? makeId(),
      date: entryDate,
      text: entryText,
      routineId: routineId || null,
      planId: planId || null,
      sessionId: sessionId || null,
      createdAtMillis: editing?.createdAtMillis ?? now,
      updatedAtMillis: now,
    };
    try {
      await saveJournalEntry(entry);
      setSelectedDate(entryDate);
      resetForm(entryDate);
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const saveQuickMemo = async () => {
    if (!draft.trim() || useQuickMemo.getState().saving) return;
    useQuickMemo.setState({ saving: true });
    const submittedDraft = draft;
    const now = Date.now();
    try {
      await saveJournalEntry({
        id: makeId(), date: draftDate, text: submittedDraft, routineId: null, planId: null,
        sessionId: null, createdAtMillis: now, updatedAtMillis: now,
      });
      useQuickMemo.setState((current) => ({
        text: draftAfterQuickMemoSave(current.text, submittedDraft),
      }));
      setSelectedDate(draftDate);
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      useQuickMemo.setState({ saving: false });
    }
  };

  const remove = async (entry: JournalEntry) => {
    if (!window.confirm(t('journal.confirmDelete'))) return;
    try {
      await deleteJournalEntry(entry.id);
      await refresh();
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    }
  };

  // Memos and Sessions of a one-off Plan name the Plan as their activity.
  const activityName = (id: string | null) =>
    tasks.find((task) => task.id === id)?.title ??
    plans.find((plan) => plan.id === id)?.title ??
    t('journal.deletedLink');
  const planName = (plan?: Plan) =>
    plan ? `${plan.title ?? activityName(plan.routineId)} · ${plan.date}` : t('journal.deletedLink');
  const clock = (iso: string) =>
    new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
  const sessionName = (session?: TimeEntry) =>
    session
      ? `${activityName(session.taskId)} · ${session.date} ${clock(session.startedAt)}`
      : t('journal.deletedLink');
  const newestPlans = [...plans].sort((left, right) => right.date.localeCompare(left.date));
  const newestSessions = [...sessions].sort((left, right) => right.startedAt.localeCompare(left.startedAt));

  const exportEntries = () => {
    const markdown = exportMarkdown(entries, memos, activityName);
    const fileName = `FrilDay-Journal-${new Date().toISOString().slice(0, 10)}.md`;
    if (platformRuntime.isWebClient()) {
      void handOffFile(fileName, markdown, 'text/markdown');
      return;
    }
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.click();
    URL.revokeObjectURL(url);
  };


  return (
    <section aria-labelledby="journal-today-title" className="mx-auto w-full max-w-3xl px-4 py-5 sm:px-6">
      <div className="flex items-center justify-between gap-2">
        <h2 id="journal-today-title" className="flex items-center gap-2 text-sm font-semibold text-[var(--text-primary)]"><NotebookPen size={14} aria-hidden="true" />{t('journal.title')}</h2>
        <Button size="xs" variant="ghost" onClick={() => setOpen(true)}>{t('journal.open')}</Button>
      </div>
      <div className="mt-3 flex flex-col items-end gap-2">
        {draft && draftDate !== date && (
          <span className="self-start text-xs text-[var(--text-secondary)]">
            {t('journal.date')} <time dateTime={draftDate}>{draftDate}</time>
          </span>
        )}
        <textarea
          aria-label={t('journal.quickMemo')}
          value={draft}
          onChange={(event) => useQuickMemo.setState({
            text: event.target.value,
            date: draft ? draftDate : date,
          })}
          maxLength={20000}
          rows={6}
          placeholder={t('journal.quickMemoPlaceholder')}
          className="w-full resize-y rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-3 py-2 text-sm leading-relaxed text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
        />
        <Button size="sm" variant="secondary" aria-label={t('journal.saveMemo')} disabled={saving || !draft.trim()} onClick={() => void saveQuickMemo()}><Plus size={13} aria-hidden="true" />{t('common.save')}</Button>
      </div>
      {entries.filter((entry) => entry.date === date).length > 0 && <ul className="mt-4 divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)]">{entries.filter((entry) => entry.date === date).map((entry) => <li key={entry.id} className="wrap-break-word whitespace-pre-wrap py-3 text-sm leading-relaxed text-[var(--text-primary)]">{entry.text}</li>)}</ul>}

      <Dialog open={open} onClose={() => { setOpen(false); resetForm(); }} title={t('journal.title')} confirmDiscard={formOpen ? t('common.confirmDiscard') : undefined} closeLabel={t('common.close')} maxWidthClassName="max-w-3xl">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {!search && <div className="flex items-center gap-1"><Button size="icon" variant="ghost" aria-label={t('journal.previousDate')} onClick={() => setSelectedDate((value) => shiftJournalDate(value, -1))}><ChevronLeft size={15} aria-hidden="true" /></Button><input type="date" aria-label={t('journal.date')} value={selectedDate} onChange={(event) => { if (event.target.value) setSelectedDate(event.target.value); }} className="h-8 rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]" /><Button size="icon" variant="ghost" aria-label={t('journal.nextDate')} onClick={() => setSelectedDate((value) => shiftJournalDate(value, 1))}><ChevronRight size={15} aria-hidden="true" /></Button></div>}
          <label className="search-field flex h-8 min-w-40 flex-1 items-center gap-2 rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 sm:max-w-xs"><Search size={13} className="text-[var(--text-muted)]" aria-hidden="true" /><input type="search" aria-label={t('journal.search')} placeholder={t('journal.searchPlaceholder')} value={search} onChange={(event) => setSearch(event.target.value)} className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] outline-none" /></label>
          <div className="flex gap-1"><Button size="xs" variant="ghost" onClick={exportEntries}><Download size={13} aria-hidden="true" />{t('journal.export')}</Button><Button size="xs" onClick={() => { resetForm(); setFormOpen(true); }}><Plus size={13} aria-hidden="true" />{t('journal.addEntry')}</Button></div>
        </div>

        {formOpen ? (
          <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
            <label className="block text-xs text-[var(--text-secondary)]">{t('journal.date')}<input type="date" required value={entryDate} onChange={(event) => setEntryDate(event.target.value)} className="mt-1 h-8 rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]" /></label>
            <label className="block text-xs text-[var(--text-secondary)]">{t('journal.entry')}<textarea autoFocus required maxLength={20000} rows={6} value={entryText} onChange={(event) => setEntryText(event.target.value)} className="mt-1 w-full resize-y rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] p-2 text-sm text-[var(--text-primary)]" /></label>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
              <label className="text-xs text-[var(--text-secondary)]">{t('journal.routineLink')}<select value={routineId} onChange={(event) => setRoutineId(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]"><option value="">{t('journal.noAssociation')}</option>{tasks.map((task) => <option key={task.id} value={task.id}>{task.title}</option>)}</select></label>
              <label className="text-xs text-[var(--text-secondary)]">{t('journal.planLink')}<select value={planId} onChange={(event) => setPlanId(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]"><option value="">{t('journal.noAssociation')}</option>{newestPlans.map((plan) => <option key={plan.id} value={plan.id}>{planName(plan)}</option>)}</select></label>
              <label className="text-xs text-[var(--text-secondary)]">{t('journal.sessionLink')}<select value={sessionId} onChange={(event) => setSessionId(event.target.value)} className="mt-1 h-8 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs text-[var(--text-primary)]"><option value="">{t('journal.noAssociation')}</option>{newestSessions.map((session) => <option key={session.id} value={session.id}>{sessionName(session)}</option>)}</select></label>
            </div>
            <div className="flex justify-end gap-2 border-t border-[var(--border-subtle)] pt-3"><Button size="sm" onClick={() => resetForm()}>{t('common.cancel')}</Button><Button size="sm" variant="primary" type="submit" disabled={busy || !entryText.trim()}>{t('common.save')}</Button></div>
          </form>
        ) : (
          <div className="space-y-3">
            {entriesForView.map((entry) => <article key={entry.id} className="border-b border-[var(--border-subtle)] pb-3"><div className="flex items-start justify-between gap-3"><div className="min-w-0 flex-1 pointer-coarse:wrap-break-word"><p className="mb-1 text-[11px] tabular-nums text-[var(--text-muted)]">{entry.date}</p><p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-primary)]">{entry.text}</p><div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)]">{entry.routineId && <span>{t('journal.routineLink')}: {activityName(entry.routineId)}</span>}{entry.planId && <span>{t('journal.planLink')}: {planName(plans.find((plan) => plan.id === entry.planId))}</span>}{entry.sessionId && <span>{t('journal.sessionLink')}: {sessionName(sessions.find((session) => session.id === entry.sessionId))}</span>}</div></div><div className="flex shrink-0 gap-1"><Button size="xs" variant="ghost" onClick={() => edit(entry)}>{t('common.edit')}</Button><Button size="icon" variant="ghost" aria-label={t('journal.delete')} onClick={() => void remove(entry)}><Trash2 size={13} aria-hidden="true" /></Button></div></div></article>)}
            {memosForView.map((memo) => <article key={`memo-${memo.id}`} className="pointer-coarse:wrap-break-word border-b border-[var(--border-subtle)] pb-3"><p className="mb-1 text-[11px] tabular-nums text-[var(--text-muted)]">{memo.date} · {t('journal.legacyMemo')} · {activityName(memo.taskId)}</p><p className="whitespace-pre-wrap text-sm leading-relaxed text-[var(--text-secondary)]">{memo.text}</p></article>)}
            {entriesForView.length === 0 && memosForView.length === 0 && <p className="py-6 text-center text-xs text-[var(--text-muted)]">{search ? t('journal.noSearchResults') : t('journal.noEntries')}</p>}
          </div>
        )}
      </Dialog>
    </section>
  );
}
