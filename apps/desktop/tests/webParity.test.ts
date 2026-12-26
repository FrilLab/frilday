import { describe, expect, test } from 'bun:test';
import { Glob } from 'bun';
import { messages } from '../src/i18n/messages';

const source = new URL('../src/', import.meta.url).pathname;
const files = await Promise.all(
  [...new Glob('**/*.{ts,tsx}').scanSync(source)].map(async (path) => ({
    path,
    text: await Bun.file(source + path).text(),
  })),
);

/** Commands the PWA never sends: they exist for native windows and old data. */
const DESKTOP_ONLY = new Set([
  'desktop_get_session_snapshot',
  'import_legacy_app_data',
  // Only without a backend; both clients change Sessions through the contract.
  'save_time_entries',
]);

describe('web client parity', () => {
  test('the vault answers every shared command the app sends', async () => {
    const vault = await Bun.file(
      new URL('../../../crates/frilday-web/src/vault.rs', import.meta.url),
    ).text();
    const answered = new Set([...vault.matchAll(/^\s+"([a-z_]+)" => /gm)].map((match) => match[1]));
    const sent = new Set(
      files
        .filter(({ path }) => /^infrastructure\/(tauri\/(core|db|desktopShell)|calendar\/icsImport)\.ts$/.test(path))
        .flatMap(({ text }) => [
          ...text.matchAll(/(?:invokeBackend|invokePersistence|invokeCore)(?:<[^(]*>)?\(\s*'([a-z_]+)'/g),
        ])
        .map((match) => match[1]),
    );
    expect(sent.size).toBeGreaterThan(40);
    expect(sent).toContain('core_routine_analytics');
    expect(sent).toContain('ics_commit_import');
    expect([...sent].filter((name) => !answered.has(name) && !DESKTOP_ONLY.has(name))).toEqual([]);
  });

  test('every message the app names exists in every language', () => {
    const lookup = (locale: keyof typeof messages, key: string) =>
      key
        .split('.')
        .reduce<unknown>((value, part) => (value as Record<string, unknown>)?.[part], messages[locale]);
    const missing = files.flatMap(({ path, text }) =>
      [...text.matchAll(/\b(?:t|tr|message)\(\s*'([a-zA-Z]+(?:\.\w+)+)'/g)].flatMap(([, key]) =>
        (['en', 'ko', 'ja'] as const)
          .filter((locale) => typeof lookup(locale, key) !== 'string')
          .map((locale) => `${path}: ${locale} ${key}`),
      ),
    );
    expect(missing).toEqual([]);
  });

  test('no error or notice is written in one language only', () => {
    const fixed = files.flatMap(({ path, text }) =>
      [
        ...text.matchAll(
          /(?:errorMsg:|message:|setError\(|Error\(|\bpersist\([^;]*?,)\s*[`'][A-Z][a-z]+ [^`']*[`']/g,
        ),
      ].map(([found]) => `${path}: ${found}`),
    );
    // A person cannot cause these, or never sees them. #162 translates the target check.
    const internal =
      /notifierDI|useReminderTick|web\/updater|shared\/schemas|Created date|Routine id|recurrence (?:rule|day)|check timer target/;
    expect(fixed.filter((item) => !internal.test(item))).toEqual([]);
  });
});
