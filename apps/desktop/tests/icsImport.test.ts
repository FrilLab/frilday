import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { importCalendarFile } from '../src/app/pages/calendarSettingsActions';
import { useFrilDayStore } from '../src/app/store/useFrilDayStore';
import { registerWebBackend } from '../src/infrastructure/backend';
import type { IcsImportOptions } from '../src/infrastructure/calendar/icsImport';
import * as storage from '../src/infrastructure/storage';
import { defaultCalendarWindow } from '../src/shared/utils/calendarWindow';
import { localTimeZone } from '../src/shared/utils/localTimeZone';

const initialState = useFrilDayStore.getInitialState();
const file = { name: 'work.ics', contents: 'BEGIN:VCALENDAR' };
const options: IcsImportOptions = {
  calendarId: 'work',
  filterMode: 'allTimed',
  startYmd: '2026-01-01',
  endYmd: '2026-12-31',
};

// Other test files leave the desktop runtime markers in place.
const runtime = globalThis as Record<string, unknown>;
const markers = ['isTauri', '__TAURI__', '__TAURI_INTERNALS__'];
let saved: unknown[] = [];

beforeEach(() => {
  saved = markers.map((marker) => runtime[marker]);
  for (const marker of markers) delete runtime[marker];
  useFrilDayStore.setState({ ...initialState, hydrated: true });
});
afterEach(() => {
  mock.restore();
  markers.forEach((marker, index) => {
    if (saved[index] !== undefined) runtime[marker] = saved[index];
  });
  registerWebBackend(null);
  useFrilDayStore.setState(initialState);
});

describe('calendar file import', () => {
  test('runs in the web client and reloads Plans only after storing', async () => {
    const load = spyOn(storage, 'loadAppData').mockResolvedValue({
      tasks: [],
      completions: [],
      plans: [],
      timeEntries: [],
      taskDailyMemos: [],
    });
    const calls: Array<[string, unknown]> = [];
    registerWebBackend(async (command, payload) => {
      expect(load).not.toHaveBeenCalled();
      calls.push([command, payload]);
      return { toAdd: 1 };
    });

    expect(await importCalendarFile(file, options)).toMatchObject({ toAdd: 1 });

    expect(calls).toEqual([
      [
        'ics_commit_import',
        {
          request: {
            ...options,
            contents: file.contents,
            fileName: file.name,
            localTimeZone: localTimeZone(options.startYmd, options.endYmd),
          },
        },
      ],
    ]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  test('keeps current Plans when the file is refused', async () => {
    const load = spyOn(storage, 'loadAppData');
    registerWebBackend(async () => {
      throw new Error('The calendar file is damaged or incomplete');
    });
    await expect(importCalendarFile(file, options)).rejects.toThrow('damaged');
    expect(load).not.toHaveBeenCalled();
  });
});

test('the default period matches the other calendar imports', () => {
  expect(defaultCalendarWindow(new Date(2026, 0, 1))).toEqual({
    startYmd: '2025-10-03',
    endYmd: '2027-01-01',
  });
});

test('clock changes are located exactly', () => {
  // Berlin around 2026, independent of the time zone running this test.
  const summer = Date.UTC(2026, 2, 29, 1) / 1000;
  const winter = Date.UTC(2026, 9, 25, 1) / 1000;
  const offsetAt = (at: number) => (at >= summer && at < winter ? 120 : 60);
  const { offsets } = localTimeZone('2026-01-01', '2026-12-31', offsetAt);
  expect(offsets.slice(1)).toEqual([
    { fromUnixSeconds: summer, offsetMinutes: 120 },
    { fromUnixSeconds: winter, offsetMinutes: 60 },
  ]);
  expect(offsets[0].offsetMinutes).toBe(60);
  expect(offsets[0].fromUnixSeconds).toBeLessThan(Date.UTC(2026, 0, 1) / 1000 - 86_400);
  expect(localTimeZone('2026-01-01', '2026-12-31', () => 540).offsets).toHaveLength(1);
});
