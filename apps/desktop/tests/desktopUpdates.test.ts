import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { checkUpdates, initializeUpdates, installUpdate, useDesktopUpdates } from '../src/app/desktopUpdateStore';
import { beforeRestart, PendingChanges, useRestart } from '../src/app/restart';
import { useFrilDayStore } from '../src/app/store/useFrilDayStore';
import { useQuickMemo } from '../src/features/journal/quickMemo';
import * as backend from '../src/infrastructure/backend';
import { platformSettings } from '../src/infrastructure/platform';

beforeEach(() => {
  useFrilDayStore.setState({ hydrated: true, errorMsg: '', timeEntries: [] });
  useDesktopUpdates.setState({ enabled: true, version: '1.2.3' });
});

afterEach(() => {
  mock.restore();
  useQuickMemo.setState(useQuickMemo.getInitialState());
  useFrilDayStore.setState(useFrilDayStore.getInitialState());
  useDesktopUpdates.setState(useDesktopUpdates.getInitialState());
});

test('startup defaults to local capability checks only', async () => {
  useDesktopUpdates.setState(useDesktopUpdates.getInitialState());
  const invoke = spyOn(backend, 'invokeBackend').mockResolvedValue(true);
  spyOn(platformSettings, 'get').mockResolvedValue(false);
  await initializeUpdates();
  expect(invoke.mock.calls).toEqual([['desktop_updates_enabled']]);
  expect(useDesktopUpdates.getState().automatic).toBe(false);
});

test('a check only reports a version and stale consent cannot start installation', async () => {
  const invoke = spyOn(backend, 'invokeBackend').mockResolvedValue('1.2.4');
  await checkUpdates();
  await installUpdate('1.2.3');
  expect(useDesktopUpdates.getState().version).toBe('1.2.4');
  expect(invoke.mock.calls).toEqual([['desktop_check_update']]);
});

test('unsaved notes, failed writes and paused timers block installation', async () => {
  const invoke = spyOn(backend, 'invokeBackend');
  useQuickMemo.setState({ text: 'unfinished' });
  await installUpdate('1.2.3');
  expect(useDesktopUpdates.getState().status).toBe('pending');
  useQuickMemo.setState({ text: '' });
  useFrilDayStore.setState({ errorMsg: 'write failed' });
  await installUpdate('1.2.3');
  expect(useDesktopUpdates.getState().status).toBe('pending');
  useFrilDayStore.setState({ errorMsg: '', timeEntries: [{
    id: '1', taskId: 'read', date: '2026-12-24', startedAt: '2026-12-24T00:00:00Z',
    endedAt: null, pausedAt: '2026-12-24T00:01:00Z', activeStartedAt: null,
    accumulatedMillis: 60000, minutes: 1,
  }] });
  await installUpdate('1.2.3');
  expect(useDesktopUpdates.getState().status).toBe('active');
  expect(invoke).not.toHaveBeenCalled();
});

test('the native installer only receives the confirmed version and reports backup failures', async () => {
  const invoke = spyOn(backend, 'invokeBackend').mockResolvedValueOnce(42).mockRejectedValueOnce('backup').mockResolvedValue(undefined);
  await installUpdate('1.2.3');
  expect(invoke.mock.calls).toEqual([
    ['desktop_download_update', { version: '1.2.3' }],
    ['desktop_install_update', { version: '1.2.3', rid: 42 }],
    ['desktop_discard_update', { rid: 42 }],
  ]);
  expect(useDesktopUpdates.getState().status).toBe('backup');
});

for (const risk of ['draft', 'error', 'timer', 'cancel']) {
  test(`a new ${risk} during download releases the installer without restarting`, async () => {
    const controller = new AbortController();
    const download = Promise.withResolvers<number>();
    const invoke = spyOn(backend, 'invokeBackend').mockReturnValueOnce(download.promise).mockResolvedValue(undefined);
    const installation = installUpdate('1.2.3', controller.signal);
    await Bun.sleep(0);
    expect(invoke.mock.calls).toEqual([['desktop_download_update', { version: '1.2.3' }]]);
    if (risk === 'draft') useQuickMemo.setState({ text: 'keep this' });
    if (risk === 'error') useFrilDayStore.setState({ errorMsg: 'write failed' });
    if (risk === 'timer') useFrilDayStore.setState({ timeEntries: [{
      id: 'new', taskId: 'read', date: '2026-12-24', startedAt: '2026-12-24T00:00:00Z',
      endedAt: null, pausedAt: null, activeStartedAt: '2026-12-24T00:00:00Z',
      accumulatedMillis: 0, minutes: 0,
    }] });
    if (risk === 'cancel') controller.abort();
    download.resolve(37);
    await installation;
    expect(invoke.mock.calls.slice(1)).toEqual([['desktop_discard_update', { rid: 37 }]]);
    expect(useRestart.getState().change).toBeNull();
    expect(useDesktopUpdates.getState().status).toBe(
      risk === 'cancel' ? 'idle' : risk === 'timer' ? 'active' : 'pending',
    );
  });
}

test('only one replacement can run and a rejected restore reopens the controls', async () => {
  const reload = mock(async () => {});
  await expect(beforeRestart('restore', async () => {
    expect(useRestart.getState().change).toBe('restore');
    await expect(beforeRestart('reload', reload)).rejects.toBeInstanceOf(PendingChanges);
    throw new Error('full');
  })).rejects.toThrow('full');
  expect(reload).not.toHaveBeenCalled();
  expect(useRestart.getState().change).toBeNull();
});

test('a stalled write cancels the restart without allowing a late restore', async () => {
  const storage = await import('../src/infrastructure/storage');
  const blocked = Promise.withResolvers<void>();
  spyOn(storage, 'saveTaskDailyMemo').mockReturnValueOnce(blocked.promise);
  const writing = useFrilDayStore.getState().setDailyMemo({
    taskId: 'task', date: '2026-03-10', text: 'keep this',
  });
  const commit = mock(async () => {});
  try {
    await expect(beforeRestart('restore', commit, 10)).rejects.toBeInstanceOf(PendingChanges);
    expect(useRestart.getState().change).toBeNull();
  } finally {
    blocked.resolve();
    await writing;
  }
  expect(commit).not.toHaveBeenCalled();
});
