import { create } from 'zustand';
import { useQuickMemo } from '../features/journal/quickMemo';
import { message } from '../i18n/current';
import { flushPendingWrites, useFrilDayStore } from './store/useFrilDayStore';

export type RestartChange = 'install' | 'restore' | 'reload';
export const useRestart = create(() => ({ change: null as RestartChange | null }));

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
export async function beforeRestart(
  change: RestartChange,
  commit: () => Promise<void>,
  drainTimeoutMs = 15_000,
) {
  if (useRestart.getState().change) throw new PendingChanges();
  useRestart.setState({ change });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Time out only the queue drain. A restore or install that has started
    // must finish before the editor is allowed to write again.
    const pending = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PendingChanges()), drainTimeoutMs);
    });
    await Promise.race([flushPendingWrites(), pending]);
    clearTimeout(timer);
    if (hasPendingChanges()) throw new PendingChanges();
    await commit();
  } finally {
    clearTimeout(timer);
    useRestart.setState({ change: null });
  }
}
