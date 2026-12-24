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
