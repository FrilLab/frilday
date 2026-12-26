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
        onShortenSession: async () => true,
      }),
    ),
  );
}

describe('Review page navigation and accessible loading state', () => {
  test('provides Overview/Routines/History tabs, day/week/month controls, and named period navigation', () => {
    const html = renderReview('en');

    expect(html).toContain('data-review-tab="overview"');
    expect(html).toContain('data-review-tab="routines"');
    expect(html).toContain('data-review-tab="history"');
    expect(html).toContain('aria-label="Review period"');
    expect(html).toContain('>Day</button>');
    expect(html).toContain('aria-pressed="true">Week</button>');
    expect(html).toContain('>Month</button>');
    expect(html).toContain('aria-label="Previous period"');
    expect(html).toContain('aria-label="Next period"');
    expect(html).toContain('role="status">Loading review…</p>');
  });

  test('renders localized Review controls in Korean and Japanese', () => {
    const ko = renderReview('ko');
    expect(ko).toContain('aria-label="리뷰 기간"');
    expect(ko).toContain('>개요</button>');
    expect(ko).toContain('>루틴</button>');
    expect(ko).toContain('>기록</button>');

    const ja = renderReview('ja');
    expect(ja).toContain('aria-label="レビュー期間"');
    expect(ja).toContain('>概要</button>');
    expect(ja).toContain('>ルーティン</button>');
    expect(ja).toContain('>履歴</button>');
  });
});
