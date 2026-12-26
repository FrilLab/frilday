import { invoke } from '@tauri-apps/api/core';
import { localTimeZone } from '../../shared/utils/localTimeZone';
import { isTauri } from './runtime';
import { message } from '../../i18n/current';

/** What Settings needs to know about any account or OS calendar provider. */
export type CalendarChoice = {
  id: string;
  summary: string;
  description: string | null;
  primary: boolean;
};

export type CalendarProviderState = {
  /** False where the platform cannot offer the provider. */
  supported?: boolean;
  clientConfigured: boolean;
  connected: boolean;
  reauthorizationRequired: boolean;
  selectedCalendarIds: string[];
  calendars: CalendarChoice[];
  lastSyncAt: string | null;
  lastSyncError: string | null;
};

export type CalendarImportOutput = {
  importedEventCount: number;
  removedEventCount: number;
};

/** State shared by the providers built on the common Rust adapter. */
export type LinkedCalendarState = CalendarProviderState & {
  supported: boolean;
  permission: string | null;
  serverUrl: string | null;
  username: string | null;
};

export type LinkedCalendarProvider =
  | 'apple_calendar'
  | 'microsoft_calendar'
  | 'caldav';

const UNSUPPORTED_STATE: LinkedCalendarState = {
  supported: false,
  clientConfigured: false,
  connected: false,
  reauthorizationRequired: false,
  selectedCalendarIds: [],
  calendars: [],
  lastSyncAt: null,
  lastSyncError: null,
  permission: null,
  serverUrl: null,
  username: null,
};

async function call<T>(
  provider: LinkedCalendarProvider,
  command: string,
  request?: Record<string, unknown>,
): Promise<T> {
  if (!isTauri()) {
    throw new Error(message('error.desktopOnly'));
  }
  return invoke<T>(`${provider}_${command}`, request && { request });
}

/** Commands of one provider. Credentials pass through and are never kept. */
export function linkedCalendar(provider: LinkedCalendarProvider) {
  return {
    getState: async (): Promise<LinkedCalendarState> =>
      isTauri() ? call(provider, 'get_state') : UNSUPPORTED_STATE,
    connect: (request?: Record<string, string>): Promise<LinkedCalendarState> =>
      call(provider, 'connect', request),
    refresh: (): Promise<LinkedCalendarState> => call(provider, 'refresh_calendars'),
    saveSelection: (selectedCalendarIds: string[]): Promise<LinkedCalendarState> =>
      call(provider, 'set_selection', { selectedCalendarIds }),
    sync: (startYmd: string, endYmd: string): Promise<CalendarImportOutput> =>
      call(provider, 'import', {
        startYmd,
        endYmd,
        localTimeZone: localTimeZone(startYmd, endYmd),
      }),
    disconnect: (): Promise<LinkedCalendarState> => call(provider, 'disconnect'),
  };
}
