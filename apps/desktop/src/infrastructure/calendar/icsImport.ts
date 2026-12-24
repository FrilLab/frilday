import { localTimeZone } from '../../shared/utils/localTimeZone';
import { invokeBackend } from '../backend';

export const MAX_ICS_BYTES = 16 * 1024 * 1024;

export type IcsFilterMode = 'taggedOrDedicated' | 'allTimed';

export type IcsFile = { name: string; contents: string };

export type IcsImportOptions = {
  /** Empty to use the suggestion from the file. */
  calendarId: string;
  filterMode: IcsFilterMode;
  startYmd: string;
  endYmd: string;
};

export type IcsImportPreview = {
  calendarName: string | null;
  calendarId: string;
  calendarExists: boolean;
  toAdd: number;
  toUpdate: number;
  toMarkUnavailable: number;
  preservedWithHistory: number;
  skipped: number;
  matching: number;
  sample: Array<{
    title: string;
    dateYmd: string;
    startMinute: number | null;
    plannedDurationMinutes: number;
  }>;
};

function request(file: IcsFile, options: IcsImportOptions) {
  return {
    request: {
      ...options,
      contents: file.contents,
      fileName: file.name,
      localTimeZone: localTimeZone(options.startYmd, options.endYmd),
    },
  };
}

export function previewIcsImport(
  file: IcsFile,
  options: IcsImportOptions,
): Promise<IcsImportPreview> {
  return invokeBackend('ics_preview_import', request(file, options));
}

export function commitIcsImport(
  file: IcsFile,
  options: IcsImportOptions,
): Promise<IcsImportPreview> {
  return invokeBackend('ics_commit_import', request(file, options));
}
