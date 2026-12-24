import type { TranslateParams } from '../../i18n/context';
import type { PlanSource } from '../../shared/types';

const KNOWN_PROVIDERS = new Set([
  'googleCalendar',
  'ics',
  'appleCalendar',
  'microsoftCalendar',
  'caldav',
]);

/** Localized provider name; an id from a newer version gets a generic one. */
export function planSourceName(
  source: PlanSource,
  t: (key: string, params?: TranslateParams) => string,
): string {
  const provider =
    source.providerId != null && KNOWN_PROVIDERS.has(source.providerId)
      ? source.providerId
      : 'other';
  return t(`plan.source.providers.${provider}`);
}
