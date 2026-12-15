import {
  disconnectGoogleCalendar,
  importGoogleCalendarEvents,
  refreshGoogleCalendars,
  saveGoogleCalendarSelection,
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
