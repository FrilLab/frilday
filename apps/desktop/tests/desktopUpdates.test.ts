import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { checkUpdates, initializeUpdates, installUpdate, useDesktopUpdates } from '../src/app/desktopUpdateStore';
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
  const invoke = spyOn(backend, 'invokeBackend').mockRejectedValue('backup');
  await installUpdate('1.2.3');
  expect(invoke.mock.calls).toEqual([['desktop_install_update', { version: '1.2.3' }]]);
  expect(useDesktopUpdates.getState().status).toBe('backup');
});
