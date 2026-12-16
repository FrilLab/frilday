import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppSidebar } from '../src/app/layout/AppSidebar';
import { LocaleContext } from '../src/i18n/context';

const MESSAGES: Record<string, string> = {
  'common.today': 'Today',
  'common.primaryNavigation': 'Primary navigation',
  'common.schedule': 'Schedule',
  'common.review': 'Review',
  'common.manage': 'Manage',
  'common.settings': 'Settings',
  'timer.running': 'Running',
  'timer.paused': 'Paused',
};

function renderSidebar(
  props: Parameters<typeof AppSidebar>[0],
): string {
  return renderToStaticMarkup(
    createElement(
      LocaleContext.Provider,
      {
        value: {
          locale: 'en',
          setLocale: () => {},
          t: (key) => MESSAGES[key] ?? key,
        },
      },
      createElement(AppSidebar, props),
    ),
  );
}

describe('AppSidebar branding and navigation', () => {
  test('renders the existing frilday.svg wordmark in expanded mode and hides branding in compact mode', () => {
    const html = renderSidebar({
      tab: 'today',
      onChange: () => {},
    });

    expect(html).toContain('src="./frilday.svg"');
    expect(html).toContain('alt="FrilDay"');
    expect(html).toContain('width="310"');
    expect(html).toContain('height="100"');
    expect(html).toContain('hidden h-12 shrink-0 items-center');
    expect(html).toContain('min-[960px]:flex');

    // No redundant plain-text FrilDay or FD branding
    expect(html).not.toContain('>Fril<');
    expect(html).not.toContain('>Day<');
    expect(html).not.toContain('>F<');
    expect(html).not.toContain('>D<');
  });

  test('preserves navigation items, active page state, and session status indicators', () => {
    const runningHtml = renderSidebar({
      tab: 'schedule',
      onChange: () => {},
      hasRunningSession: true,
    });

    expect(runningHtml).toContain('data-nav-tab="today"');
    expect(runningHtml).toContain('data-nav-tab="schedule"');
    expect(runningHtml).toContain('data-nav-tab="review"');
    expect(runningHtml).toContain('data-nav-tab="manage"');
    expect(runningHtml).toContain('data-nav-tab="settings"');
    expect(runningHtml).toContain('data-nav-tab="schedule" aria-current="page"');
    expect(runningHtml).toContain('aria-label="Running"');

    const pausedHtml = renderSidebar({
      tab: 'today',
      onChange: () => {},
      hasPausedSession: true,
    });
    expect(pausedHtml).toContain('data-nav-tab="today" aria-current="page"');
    expect(pausedHtml).toContain('aria-label="Paused"');
  });

  test('keeps the public frilday.svg asset intact with reduced-motion support', () => {
    const svgPath = resolve(import.meta.dir, '../public/frilday.svg');
    const svg = readFileSync(svgPath, 'utf8');

    expect(svg).toContain('viewBox="0 0 310 100"');
    expect(svg).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
