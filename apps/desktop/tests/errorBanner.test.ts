import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { useFrilDayStore } from '../src/app/store/useFrilDayStore';
import { registerWebBackend } from '../src/infrastructure/backend';

const SAVE_FAILED = 'Failed to save plan. The device is full.';
const EMPTY = {
  tasks: [],
  completions: [],
  plans: [],
  timeEntries: [],
  taskDailyMemos: [],
  readingItems: [],
  readingAcknowledgements: [],
  journalEntries: [],
  reminderSchedules: [],
  reminderOccurrences: [],
};
const reached = {
  sessionId: 's1',
  taskId: 'read',
  title: 'Read',
  actualMinutes: 30,
  plannedMinutes: 30,
};
let targetCheck: () => unknown;
// Another test file can leave a desktop window behind; these run as the web client.
const names = ['window', '__TAURI_INTERNALS__', 'isTauri'];
const original = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

beforeEach(() => {
  for (const name of names) Reflect.deleteProperty(globalThis, name);
  targetCheck = () => ({ tasks: [] });
  registerWebBackend(async (command) => {
    if (command === 'core_target_reached') return targetCheck();
    if (command === 'load_app_data') return EMPTY;
    return null;
  });
  useFrilDayStore.setState({ hydrated: true, errorMsg: '', targetReached: [] });
});

afterEach(() => {
  registerWebBackend(null);
  names.forEach((name, index) => {
    const descriptor = original[index];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  });
  useFrilDayStore.setState({ hydrated: false, errorMsg: '', targetReached: [] });
});

const check = () => useFrilDayStore.getState().checkTargetReached();
const shown = () => useFrilDayStore.getState().errorMsg;

describe('error banner while a timer runs', () => {
  test('the target check keeps an error it did not report', async () => {
    useFrilDayStore.setState({ errorMsg: SAVE_FAILED });
    await check();
    expect(shown()).toBe(SAVE_FAILED);
  });

  test('a failing target check does not replace another error', async () => {
    useFrilDayStore.setState({ errorMsg: SAVE_FAILED });
    targetCheck = () => {
      throw new Error('core stopped');
    };
    await check();
    expect(shown()).toBe(SAVE_FAILED);
  });

  test('the target check clears its own error once it works again', async () => {
    targetCheck = () => {
      throw new Error('core stopped');
    };
    await check();
    expect(shown()).toContain('core stopped');
    targetCheck = () => ({ tasks: [] });
    await check();
    expect(shown()).toBe('');
  });

  test('a target that was reached is still reported beside an error', async () => {
    targetCheck = () => ({ tasks: [reached] });
    useFrilDayStore.setState({ errorMsg: SAVE_FAILED });
    await check();
    expect(useFrilDayStore.getState().targetReached).toEqual([reached]);
    expect(shown()).toBe(SAVE_FAILED);
  });

  test('reading sessions changed by another window keeps the error', async () => {
    useFrilDayStore.setState({ errorMsg: SAVE_FAILED, targetReached: [reached] });
    await useFrilDayStore.getState().syncTimeEntriesFromDesktop();
    expect(useFrilDayStore.getState().targetReached).toEqual([]);
    expect(shown()).toBe(SAVE_FAILED);
  });
});
