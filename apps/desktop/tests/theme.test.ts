import { describe, expect, test } from 'bun:test';
import {
  parseThemePreference,
  resolveTheme,
} from '../src/app/theme/theme';

describe('theme preference resolution', () => {
  test('parses valid theme preferences and falls back to system', () => {
    expect(parseThemePreference('light')).toBe('light');
    expect(parseThemePreference('dark')).toBe('dark');
    expect(parseThemePreference('system')).toBe('system');
    expect(parseThemePreference('unknown')).toBe('system');
    expect(parseThemePreference(null)).toBe('system');
  });

  test('resolves explicit themes and follows system preference when set to system', () => {
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
  });
});
