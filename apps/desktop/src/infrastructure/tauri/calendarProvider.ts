/** What Settings needs to know about any account or OS calendar provider. */
export type CalendarChoice = {
  id: string;
  summary: string;
  description: string | null;
  primary: boolean;
};

export type CalendarProviderState = {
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
