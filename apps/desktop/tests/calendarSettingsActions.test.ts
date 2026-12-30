import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import {
  disconnectCalendar,
  refreshCalendars,
  saveCalendarSelection,
  syncCalendarEvents,
} from '../src/app/pages/calendarSettingsActions';
import { useFrilDayStore } from '../src/app/store/useFrilDayStore';
import * as storage from '../src/infrastructure/storage';
import * as googleCalendar from '../src/infrastructure/tauri/googleCalendar';
import type { Plan } from '../src/shared/types';

const plan: Plan = {
  id: 'external-plan:google:event-1',
  routineId: null,
  title: 'Rust study',
  date: '2026-12-15',
  baselineDurationMinutes: 30,
  durationOverrideMinutes: null,
  status: 'planned',
  movedToYmd: null,
  source: {
    kind: 'externalCalendar',
    providerId: 'google',
    calendarId: 'primary',
    eventId: 'event-1',
    occurrenceId: null,
    availability: 'present',
  },
};

const unavailablePlan: Plan = {
  ...plan,
  source: { ...plan.source!, availability: 'unavailable' },
};

const connectedState: googleCalendar.GoogleCalendarViewState = {
  clientConfigured: true,
  connected: true,
  reauthorizationRequired: false,
  selectedCalendarIds: ['secondary'],
  calendars: [],
  lastSyncAt: null,
  lastSyncError: null,
};

const initialState = useFrilDayStore.getInitialState();

beforeEach(() => {
  useFrilDayStore.setState({ ...initialState, hydrated: true });
});

afterEach(() => {
  mock.restore();
  useFrilDayStore.setState(initialState);
});

function mockPersistedPlans(plans: Plan[]) {
  return spyOn(storage, 'loadAppData').mockResolvedValue({
    tasks: [],
    completions: [],
    plans,
    timeEntries: [],
    taskDailyMemos: [],
  });
}

test('reloads persisted Plans after saving the first calendar selection', async () => {
  const save = spyOn(googleCalendar, 'saveGoogleCalendarSelection');
  const load = mockPersistedPlans([]);
  save.mockImplementation(async () => {
    expect(load).not.toHaveBeenCalled();
    return connectedState;
  });

  expect(await saveCalendarSelection(['secondary'])).toEqual(connectedState);

  expect(save).toHaveBeenCalledWith(['secondary']);
  expect(load).toHaveBeenCalledTimes(1);
});

test('reloads availability after changing the selected calendar', async () => {
  useFrilDayStore.setState({ plans: [plan] });
  const save = spyOn(googleCalendar, 'saveGoogleCalendarSelection').mockResolvedValue(connectedState);
  mockPersistedPlans([unavailablePlan]);

  await saveCalendarSelection(['secondary']);

  expect(save).toHaveBeenCalledWith(['secondary']);
  expect(useFrilDayStore.getState().plans).toEqual([unavailablePlan]);
});

test('loads imported Plans before reporting sync completion', async () => {
  const result: googleCalendar.GoogleCalendarImportOutput = {
    importedEventCount: 1,
    skippedEventCount: 0,
    planCount: 1,
    startYmd: '2026-12-15',
    endYmd: '2026-12-16',
    incrementalCalendarCount: 0,
    fullRescanCalendarCount: 1,
    removedEventCount: 0,
  };
  const sync = spyOn(googleCalendar, 'importGoogleCalendarEvents').mockResolvedValue(result);
  mockPersistedPlans([plan]);

  expect(await syncCalendarEvents(result.startYmd, result.endYmd)).toEqual(result);

  expect(sync).toHaveBeenCalledWith(result.startYmd, result.endYmd);
  expect(useFrilDayStore.getState().plans).toEqual([plan]);
});

test('reloads availability when refreshing calendars removes a selection', async () => {
  useFrilDayStore.setState({ plans: [plan] });
  spyOn(googleCalendar, 'refreshGoogleCalendars').mockResolvedValue(connectedState);
  mockPersistedPlans([unavailablePlan]);

  await refreshCalendars();

  expect(useFrilDayStore.getState().plans).toEqual([unavailablePlan]);
});

test('reloads availability after disconnecting', async () => {
  useFrilDayStore.setState({ plans: [plan], filter: 'daily' });
  const disconnectedState = { ...connectedState, connected: false, selectedCalendarIds: [] };
  spyOn(googleCalendar, 'disconnectGoogleCalendar').mockResolvedValue(disconnectedState);
  mockPersistedPlans([unavailablePlan]);

  expect(await disconnectCalendar()).toEqual(disconnectedState);

  expect(useFrilDayStore.getState().plans).toEqual([unavailablePlan]);
  expect(useFrilDayStore.getState().filter).toBe('daily');
});

test('preserves the current Plans when a provider command fails', async () => {
  useFrilDayStore.setState({ plans: [plan] });
  spyOn(googleCalendar, 'refreshGoogleCalendars').mockRejectedValue(new Error('Offline'));
  const load = mockPersistedPlans([]);

  await expect(refreshCalendars()).rejects.toThrow('Offline');

  expect(load).not.toHaveBeenCalled();
  expect(useFrilDayStore.getState().plans).toEqual([plan]);
});

test('keeps a local Plan edit made while the calendar reload is reading', async () => {
  const routine = {
    id: 'routine-1',
    title: 'Focus',
    description: '',
    category: 'daily' as const,
    daysOfWeek: [],
    durationMinutes: 30,
    startYmd: null,
    completionLimit: null,
    occurrenceLimit: null,
    isActive: true,
    createdAt: '2026-12-15T00:00:00.000Z',
  };
  useFrilDayStore.setState({ tasks: [routine], plans: [plan] });
  spyOn(googleCalendar, 'refreshGoogleCalendars').mockResolvedValue(connectedState);
  const persistedPlans = [unavailablePlan];
  spyOn(storage, 'savePlan').mockImplementation(async (localPlan) => {
    persistedPlans.push(localPlan);
  });
  const data = {
    tasks: [routine],
    completions: [],
    timeEntries: [],
    taskDailyMemos: [],
  };
  let edit: Promise<boolean> | undefined;
  const load = spyOn(storage, 'loadAppData')
    .mockImplementationOnce(async () => {
      edit = useFrilDayStore.getState().setPlanDurationOverride({
        taskId: routine.id,
        date: plan.date,
        durationMinutes: 45,
      });
      return { ...data, plans: [unavailablePlan] };
    })
    .mockImplementation(async () => ({ ...data, plans: [...persistedPlans] }));

  await refreshCalendars();

  expect(await edit).toBe(true);
  expect(load).toHaveBeenCalledTimes(2);
  expect(useFrilDayStore.getState().plans).toEqual([
    unavailablePlan,
    expect.objectContaining({ routineId: routine.id, durationOverrideMinutes: 45 }),
  ]);
});
