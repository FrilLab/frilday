import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlanSourceBadge } from '../src/features/plan/components/PlanSourceBadge';
import { LocaleContext } from '../src/i18n/context';
import { messages, type Locale } from '../src/i18n/messages';
import { translate } from '../src/i18n/translate';
import type { PlanSource } from '../src/shared/types';

const locales: Locale[] = ['en', 'ko', 'ja'];

function badge(locale: Locale, providerId: string | null, unavailable = false): string {
  const source: PlanSource = {
    kind: 'externalCalendar',
    providerId,
    calendarId: 'calendar-1',
    eventId: 'event-1',
    occurrenceId: null,
    availability: unavailable ? 'unavailable' : 'present',
  };
  return renderToStaticMarkup(
    createElement(
      LocaleContext.Provider,
      { value: { locale, setLocale: () => {}, t: (key, params) => translate(locale, key, params) } },
      createElement(PlanSourceBadge, { source, unavailable }),
    ),
  );
}

describe('imported Plan badge', () => {
  test('names the provider in every language and state', () => {
    for (const locale of locales) {
      const { providers } = messages[locale].plan.source;
      for (const [id, name] of Object.entries(providers)) {
        expect(badge(locale, id)).toContain(name);
        const unavailable = badge(locale, id, true);
        expect(unavailable).toContain(
          translate(locale, 'plan.source.unavailable', { provider: name }),
        );
        expect(unavailable).not.toContain('{provider}');
      }
    }
  });

  test('gives an unknown provider a generic name', () => {
    for (const id of ['fromANewerVersion', null, 'toString']) {
      expect(badge('en', id)).toContain(messages.en.plan.source.providers.other);
    }
  });

  test('stays hidden for local Plans', () => {
    expect(
      renderToStaticMarkup(createElement(PlanSourceBadge, { source: undefined })),
    ).toBe('');
  });
});

test('calendar settings are translated completely', () => {
  const sections = [
    'calendars',
    'googleCalendar',
    'ics',
    'appleCalendar',
    'microsoftCalendar',
    'caldav',
  ] as const;
  for (const section of sections) {
    const keys = Object.keys(messages.en.settings[section]).sort();
    for (const locale of ['ko', 'ja'] as const) {
      expect(Object.keys(messages[locale].settings[section]).sort()).toEqual(keys);
    }
  }
});
