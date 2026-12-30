import { create } from 'zustand';
import { useQuickMemo } from '../features/journal/quickMemo';
import { message } from '../i18n/current';
import { flushPendingWrites, useFrilDayStore } from './store/useFrilDayStore';

type Change = 'install' | 'restore' | 'reload';
export const useRestart = create(() => ({ change: null as Change | null }));

export class PendingChanges extends Error {
  constructor() {
    super(message('common.saveBeforeRestart'));
  }
}

export function hasPendingChanges() {
  const memo = useQuickMemo.getState();
  const { errorMsg, failedMemos } = useFrilDayStore.getState();
  return Boolean(memo.text.trim() || memo.saving || errorMsg || failedMemos.length);
}

// Make the shell inert before draining the queues. The native timer authority
// and the web vault independently recheck storage before committing changes.
export async function beforeRestart(change: Change, commit: () => Promise<void>) {
  if (useRestart.getState().change) throw new PendingChanges();
  useRestart.setState({ change });
  try {
    await flushPendingWrites();
    if (hasPendingChanges()) throw new PendingChanges();
    await commit();
  } finally {
    useRestart.setState({ change: null });
  }
}
