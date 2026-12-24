import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { linkedCalendar } from '../src/infrastructure/tauri/calendarProvider';
import { en } from '../src/i18n/messages/en';
import { ja } from '../src/i18n/messages/ja';
import { ko } from '../src/i18n/messages/ko';

const providers = ['apple_calendar', 'microsoft_calendar', 'caldav'] as const;

describe('account and system calendars', () => {
  test('every command exists in the desktop app', () => {
    const registered = readFileSync(
      new URL('../src-tauri/src/lib.rs', import.meta.url),
      'utf8',
    );
    for (const provider of providers) {
      for (const command of [
        'get_state',
        'connect',
        'refresh_calendars',
        'set_selection',
        'import',
        'disconnect',
      ]) {
        expect(registered).toContain(`${provider}::${provider}_${command},`);
      }
    }
  });

  test('are not offered outside the desktop app', async () => {
    const runtime = globalThis as Record<string, unknown>;
    const markers = ['isTauri', '__TAURI__', '__TAURI_INTERNALS__'];
    const saved = markers.map((marker) => runtime[marker]);
    for (const marker of markers) delete runtime[marker];
    try {
      for (const provider of providers) {
        const calendar = linkedCalendar(provider);
        expect(await calendar.getState()).toMatchObject({ supported: false });
        await expect(calendar.connect()).rejects.toThrow('desktop app');
      }
    } finally {
      markers.forEach((marker, index) => {
        if (saved[index] !== undefined) runtime[marker] = saved[index];
      });
    }
  });

  test('are described in every language', () => {
    for (const messages of [en, ko, ja]) {
      const { appleCalendar, microsoftCalendar, caldav, ics } = messages.settings;
      for (const section of [appleCalendar, microsoftCalendar, caldav, ics]) {
        for (const text of Object.values(section)) expect(text.trim()).not.toBe('');
      }
    }
  });
});
