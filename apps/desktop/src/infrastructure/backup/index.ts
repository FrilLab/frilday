import { appDb, type BackupSummary } from '../tauri/db';

export type { BackupSummary };

const MAX_BACKUP_BYTES = 64 * 1024 * 1024;

export type BackupExport = { location: string; summary: BackupSummary };

/** Local wall-clock name, so files sort by when the person made them. */
export function backupFileName(now: Date): string {
  const part = (value: number) => String(value).padStart(2, '0');
  const date = `${now.getFullYear()}-${part(now.getMonth() + 1)}-${part(now.getDate())}`;
  const time = `${part(now.getHours())}${part(now.getMinutes())}${part(now.getSeconds())}`;
  return `frilday-backup-${date}-${time}.json`;
}

export async function exportBackup(now = new Date()): Promise<BackupExport> {
  const output = await appDb.exportReadableBackup(backupFileName(now), now.getTime());
  return { location: output.path, summary: output.summary };
}

export async function readBackupFile(file: File): Promise<string> {
  if (file.size > MAX_BACKUP_BYTES) throw new Error('The backup file is too large');
  return file.text();
}

export function previewBackup(contents: string): Promise<BackupSummary> {
  return appDb.previewReadableBackup(contents);
}

export function restoreBackup(contents: string): Promise<{ safetyCopyPath: string }> {
  return appDb.restoreReadableBackup(contents, Date.now());
}
