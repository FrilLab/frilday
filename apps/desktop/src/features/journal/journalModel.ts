export function shiftJournalDate(date: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const [year, month, day] = date.split('-').map(Number);
  const current = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(current.getTime()) || current.toISOString().slice(0, 10) !== date) return date;
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function draftAfterQuickMemoSave(currentDraft: string, submittedDraft: string): string {
  return currentDraft === submittedDraft ? '' : currentDraft;
}
