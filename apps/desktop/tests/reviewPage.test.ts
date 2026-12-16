import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ReviewPage } from '../src/app/pages/ReviewPage';
import { LocaleContext } from '../src/i18n/context';
import { translate } from '../src/i18n/translate';

function renderReview(locale: 'en' | 'ko' | 'ja'): string {
  return renderToStaticMarkup(
    createElement(
      LocaleContext.Provider,
      {
        value: {
          locale,
          setLocale: () => {},
          t: (key, params) => translate(locale, key, params),
        },
      },
      createElement(ReviewPage, {
        hydrated: false,
        tasks: [],
        plans: [],
        completions: [],
        timeEntries: [],
        nowIso: '2026-12-16T12:00:00.000Z',
        todayYmd: '2026-12-16',
        onOpenRoutine: () => {},
        onOpenPlan: () => {},
      }),
    ),
  );
}

describe('Review page navigation and accessible loading state', () => {
  test('provides day/week controls and named period navigation', () => {
    const html = renderReview('en');

    expect(html).toContain('aria-label="Review period"');
    expect(html).toContain('aria-pressed="true">Day</button>');
    expect(html).toContain('aria-pressed="false">Week</button>');
    expect(html).toContain('aria-label="Previous period"');
    expect(html).toContain('aria-label="Next period"');
    expect(html).toContain('role="status">Loading review…</p>');
  });

  test('renders localized Review controls in Korean and Japanese', () => {
    expect(renderReview('ko')).toContain('aria-label="리뷰 기간"');
    expect(renderReview('ja')).toContain('aria-label="レビュー期間"');
  });
});
