import type { CalendarProviderActions } from '../../features/calendar/CalendarProviderSettings';
import {
  commitIcsImport,
  type IcsFile,
  type IcsImportOptions,
} from '../../infrastructure/calendar/icsImport';
import {
  connectGoogleCalendar,
  disconnectGoogleCalendar,
  getGoogleCalendarState,
  importGoogleCalendarEvents,
  refreshGoogleCalendars,
  saveGoogleCalendarSelection,
  type GoogleCalendarViewState,
} from '../../infrastructure/tauri/googleCalendar';
import {
  linkedCalendar,
  type LinkedCalendarProvider,
  type LinkedCalendarState,
} from '../../infrastructure/tauri/calendarProvider';
import { useFrilDayStore } from '../store/useFrilDayStore';

async function reloadPlansAfter<T>(operation: Promise<T>): Promise<T> {
  const result = await operation;
  await useFrilDayStore.getState().reloadPlans();
  return result;
}

export function saveCalendarSelection(selectedCalendarIds: string[]) {
  return reloadPlansAfter(saveGoogleCalendarSelection(selectedCalendarIds));
}

export function syncCalendarEvents(startYmd: string, endYmd: string) {
  return reloadPlansAfter(importGoogleCalendarEvents(startYmd, endYmd));
}

export function refreshCalendars() {
  return reloadPlansAfter(refreshGoogleCalendars());
}

export function disconnectCalendar() {
  return reloadPlansAfter(disconnectGoogleCalendar());
}

export function importCalendarFile(file: IcsFile, options: IcsImportOptions) {
  return reloadPlansAfter(commitIcsImport(file, options));
}

export const googleCalendarActions: CalendarProviderActions<GoogleCalendarViewState> = {
  getState: getGoogleCalendarState,
  connect: connectGoogleCalendar,
  refresh: refreshCalendars,
  saveSelection: saveCalendarSelection,
  sync: syncCalendarEvents,
  disconnect: disconnectCalendar,
};

/** Everything but reading the state can change stored Plans. */
export function linkedCalendarActions(provider: LinkedCalendarProvider) {
  const commands = linkedCalendar(provider);
  return {
    getState: commands.getState,
    connect: (request?: Record<string, string>) =>
      reloadPlansAfter(commands.connect(request)),
    refresh: () => reloadPlansAfter(commands.refresh()),
    saveSelection: (selectedCalendarIds: string[]) =>
      reloadPlansAfter(commands.saveSelection(selectedCalendarIds)),
    sync: (startYmd: string, endYmd: string) =>
      reloadPlansAfter(commands.sync(startYmd, endYmd)),
    disconnect: () => reloadPlansAfter(commands.disconnect()),
  } satisfies CalendarProviderActions<LinkedCalendarState>;
}

export const appleCalendarActions = linkedCalendarActions('apple_calendar');
export const microsoftCalendarActions = linkedCalendarActions('microsoft_calendar');
export const caldavActions = linkedCalendarActions('caldav');
