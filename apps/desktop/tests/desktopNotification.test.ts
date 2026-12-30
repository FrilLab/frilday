import { afterAll, beforeEach, expect, mock, test } from 'bun:test';

let calls: { command: string; args: unknown }[] = [];
let failure: string | null = null;

// Other test files replace this module too, so a fake window is not enough.
mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string, args: unknown) => {
    calls.push({ command, args });
    if (failure) throw failure;
  },
}));

const { getNotifyPermission, requestNotifyPermission, sendTimerDoneNotification } = await import(
  '../src/infrastructure/notification'
);

const names = ['window', '__TAURI_INTERNALS__'];
const original = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

beforeEach(() => {
  calls = [];
  failure = null;
  for (const name of names) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: {} });
  }
});

afterAll(() => {
  names.forEach((name, index) => {
    const descriptor = original[index];
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  });
});

test('the desktop app sends title and body to its own command', async () => {
  expect(await getNotifyPermission()).toBe('system');
  expect(await requestNotifyPermission()).toBe('system');
  expect(await sendTimerDoneNotification({ title: 'FrilDay', body: 'Target reached' })).toBe(true);
  expect(calls).toEqual([
    {
      command: 'desktop_show_notification',
      args: { title: 'FrilDay', body: 'Target reached' },
    },
  ]);
});

test('a refused notification is reported, so the reminder is not recorded as delivered', async () => {
  failure = 'The notification could not be sent.';
  await expect(sendTimerDoneNotification({ title: 'FrilDay', body: '' })).rejects.toBe(failure);
});
