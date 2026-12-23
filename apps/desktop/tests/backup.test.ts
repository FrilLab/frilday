import { describe, expect, test } from 'bun:test';
import { backupFileName, readBackupFile } from '../src/infrastructure/backup';
import { translate } from '../src/i18n/translate';
import { messages } from '../src/i18n/messages';

describe('readable backup', () => {
  test('names files by local time so they sort in order', () => {
    expect(backupFileName(new Date(2026, 11, 24, 9, 5, 7))).toBe(
      'frilday-backup-2026-12-24-090507.json',
    );
  });

  test('refuses an implausibly large file before reading it', async () => {
    const file = {
      size: 65 * 1024 * 1024,
      text: () => Promise.reject(new Error('must not be read')),
    } as unknown as File;
    await expect(readBackupFile(file)).rejects.toThrow('too large');
  });

  test('discloses that the file is readable in every language', () => {
    const keys = Object.keys(messages.en.settings.backup).sort();
    for (const catalog of [messages.ko, messages.ja]) {
      expect(Object.keys(catalog.settings.backup).sort()).toEqual(keys);
      expect(catalog.settings.backup.readableWarning.length).toBeGreaterThan(0);
    }
    expect(translate('ko', 'settings.backup.exported', { location: 'a.json' })).toBe(
      '저장 위치: a.json',
    );
  });
});
