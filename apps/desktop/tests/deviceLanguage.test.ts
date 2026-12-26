import { afterAll, beforeEach, expect, mock, test } from 'bun:test';

let stored: unknown;
let readFails = false;
let writes: unknown[] = [];

mock.module('@tauri-apps/api/core', () => ({
  invoke: async (command: string, payload?: { request?: unknown }) => {
    if (command === 'get_migration_marker') return '1';
    if (command === 'get_setting') {
      if (readFails) throw 'database is locked';
      return stored;
    }
    if (command === 'set_setting') writes.push(payload?.request);
    return null;
  },
}));

const { setDesktopSettingIfMissing } = await import('../src/infrastructure/tauri/store');
const { translate } = await import('../src/i18n/translate');

const names = ['window', '__TAURI_INTERNALS__'];
const original = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));

beforeEach(() => {
  stored = null;
  readFails = false;
  writes = [];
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

test('the desktop keeps the device language for the tray on the first run', async () => {
  await setDesktopSettingIfMissing('locale', 'ko');
  expect(writes).toEqual([{ key: 'locale', value: 'ko' }]);
});

test('a chosen language is never replaced, even when it cannot be read', async () => {
  stored = 'ja';
  await setDesktopSettingIfMissing('locale', 'ko');
  readFails = true;
  await expect(setDesktopSettingIfMissing('locale', 'ko')).rejects.toBe('database is locked');
  expect(writes).toEqual([]);
});

test('English counts use the singular for one', () => {
  expect(translate('en', 'task.plansToday', { count: 0 })).toBe('0 plans');
  expect(translate('en', 'task.plansToday', { count: 1 })).toBe('1 plan');
  expect(translate('en', 'task.plansToday', { count: 2 })).toBe('2 plans');
  expect(translate('ko', 'task.plansToday', { count: 1 })).toBe('계획 1개');
});
