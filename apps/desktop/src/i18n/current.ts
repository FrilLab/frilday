import type { TranslateParams } from './context';
import type { Locale } from './messages';
import { translate } from './translate';

let chosen: Locale | null = null;

/** Kept in step by LocaleProvider, for messages created outside React. */
export function setCurrentLocale(locale: Locale): void {
  chosen = locale;
}

/** A message in the current language, for code outside React. */
export function message(key: string, params?: TranslateParams): string {
  return translate(currentLocale(), key, params);
}

/** The chosen language, or the device language before settings are readable. */
export function currentLocale(): Locale {
  if (chosen) return chosen;
  const device = globalThis.navigator?.language?.slice(0, 2);
  return device === 'ko' || device === 'ja' ? device : 'en';
}
