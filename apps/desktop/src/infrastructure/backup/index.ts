import { appDb, type BackupSummary } from '../tauri/db';
import { handOffFile } from '../web/device';
import { message } from '../../i18n/current';

export type { BackupSummary };

const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

export type BackupExport = { location: string; summary: BackupSummary } | null;

/** Local wall-clock name, so files sort by when the person made them. */
export function backupFileName(now: Date): string {
  const part = (value: number) => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}-${part(now.getMonth() + 1)}-${part(now.getDate())}`;
  const time = `${part(now.getHours())}${part(now.getMinutes())}${part(now.getSeconds())}`;
  return `frilday-backup-${date}-${time}.json`;
}

/** Returns null when the person closes the share sheet without saving. */
export async function exportBackup(now = new Date()): Promise<BackupExport> {
  const fileName = backupFileName(now);
  const output = await appDb.exportReadableBackup(fileName, now.getTime());
  if (output.contents != null && !(await handOffFile(fileName, output.contents))) {
    return null;
  }
  return { location: output.path ?? fileName, summary: output.summary };
}

export async function readBackupFile(file: File): Promise<string> {
  if (file.size > MAX_BACKUP_BYTES) throw new Error(message('error.backupTooLarge'));
  return file.text();
}

export function previewBackup(contents: string): Promise<BackupSummary> {
  return appDb.previewReadableBackup(contents);
}

export function restoreBackup(contents: string): Promise<void> {
  return appDb.restoreReadableBackup(contents, Date.now());
}
