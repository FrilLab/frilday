import { messages, type Locale } from './messages';
import type { TranslateParams } from './context';

function lookup(locale: Locale, key: string): string | null {
  let value: unknown = messages[locale];
  for (const part of key.split('.')) {
    value =
      value && typeof value === 'object'
        ? (value as Record<string, unknown>)[part]
        : undefined;
  }
  return typeof value === 'string' ? value : null;
}

/** English needs another form for one: `itemCountOne` beside `itemCount`. */
export function translate(
  locale: Locale,
  key: string,
  params?: TranslateParams,
): string {
  const text =
    (Number(params?.count) === 1 ? lookup(locale, `${key}One`) : null) ??
    lookup(locale, key);
  if (text === null) return key;
  if (!params) return text;

  return text.replace(/\{(\w+)\}/g, (match: string, name: string) => {
    const value = params[name];
    return value == null ? match : String(value);
  });
}
