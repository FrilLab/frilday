import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleContext } from '../src/i18n/context';
import { translate } from '../src/i18n/translate';
import type { Locale } from '../src/i18n/messages';
import {
  createFallbackCapabilities,
  createIdleSessionSnapshot,
  type DesktopSessionSnapshot,
} from '../src/infrastructure/tauri/desktopShell';
import { projectMiniTimerSnapshot } from '../src/features/timer/miniTimerModel';
import { MiniTimerView } from '../src/features/timer/components/MiniTimerView';

function renderMiniTimer(
  locale: Locale,
  props: Parameters<typeof MiniTimerView>[0],
): string {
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
      createElement(MiniTimerView, props),
    ),
  );
}

function runningSnapshot(
  overrides: Partial<DesktopSessionSnapshot> = {},
): DesktopSessionSnapshot {
  return {
    hasOpenSession: true,
    sessionId: 'sess-1',
    taskId: 'task-1',
    planId: 'routine-plan:6:task-1:2026-01-05',
    title: 'Architecture Review',
    date: '2026-01-05',
    status: 'running',
    phase: 'running',
    plannedMinutes: 30,
    elapsedSeconds: 0,
    remainingSeconds: 1800,
    overtimeSeconds: 0,
    targetReached: false,
    startedAt: '2026-01-05T09:00:00.000Z',
    pausedAt: null,
    activeStartedAt: '2026-01-05T09:00:00.000Z',
    accumulatedMillis: 0,
    priorElapsedMillis: 0,
    nowMillis: Date.parse('2026-01-05T09:00:00.000Z'),
    clockMovedBackwards: false,
    ...overrides,
  };
}

describe('Mini Timer projection model', () => {
  test('returns idle model when no session is open', () => {
    const model = projectMiniTimerSnapshot(
      createIdleSessionSnapshot(Date.parse('2026-01-05T09:00:00.000Z')),
      Date.parse('2026-01-05T09:05:00.000Z'),
    );

    expect(model.hasOpenSession).toBe(false);
    expect(model.canPause).toBe(false);
    expect(model.canResume).toBe(false);
    expect(model.canFinish).toBe(false);
    expect(model.view.status).toBe('ready');
  });

  test('projects elapsed, remaining, and overtime from durable timestamps across sleep/wake', () => {
    const base = runningSnapshot({
      accumulatedMillis: 5 * 60 * 1000,
      priorElapsedMillis: 2 * 60 * 1000,
      activeStartedAt: '2026-01-05T09:20:00.000Z',
    });

    // 10m after active segment start: 2m prior + 5m accumulated + 10m active = 17m elapsed, 13m remaining
    const midRun = projectMiniTimerSnapshot(
      base,
      Date.parse('2026-01-05T09:30:00.000Z'),
    );
    expect(midRun.view.status).toBe('running');
    expect(midRun.view.actualSeconds).toBe(17 * 60);
    expect(midRun.view.remainingSeconds).toBe(13 * 60);
    expect(midRun.view.overtimeSeconds).toBe(0);
    expect(midRun.canPause).toBe(true);
    expect(midRun.canResume).toBe(false);
    expect(midRun.canFinish).toBe(true);

    // Simulated OS sleep/wake 35m after active start: 2 + 5 + 35 = 42m elapsed -> 12m overtime
    const afterSleep = projectMiniTimerSnapshot(
      base,
      Date.parse('2026-01-05T09:55:00.000Z'),
    );
    expect(afterSleep.view.status).toBe('overtime');
    expect(afterSleep.view.targetReached).toBe(true);
    expect(afterSleep.view.actualSeconds).toBe(42 * 60);
    expect(afterSleep.view.remainingSeconds).toBe(0);
    expect(afterSleep.view.overtimeSeconds).toBe(12 * 60);
  });

  test('excludes paused wall time and handles backward clock movement safely', () => {
    const paused = runningSnapshot({
      status: 'paused',
      phase: 'paused',
      pausedAt: '2026-01-05T09:15:00.000Z',
      activeStartedAt: null,
      accumulatedMillis: 15 * 60 * 1000,
    });
    const projectedPaused = projectMiniTimerSnapshot(
      paused,
      Date.parse('2026-01-05T11:15:00.000Z'),
    );
    expect(projectedPaused.view.status).toBe('paused');
    expect(projectedPaused.view.actualSeconds).toBe(15 * 60);
    expect(projectedPaused.view.remainingSeconds).toBe(15 * 60);
    expect(projectedPaused.canPause).toBe(false);
    expect(projectedPaused.canResume).toBe(true);
    expect(projectedPaused.canFinish).toBe(true);

    const backwards = projectMiniTimerSnapshot(
      runningSnapshot({
        accumulatedMillis: 10 * 60 * 1000,
        activeStartedAt: '2026-01-05T09:20:00.000Z',
      }),
      Date.parse('2026-01-05T09:18:00.000Z'),
    );
    expect(backwards.clockMovedBackwards).toBe(true);
    expect(backwards.view.actualSeconds).toBe(10 * 60);
  });

  test('provides honest fallback capabilities outside native desktop runtime', () => {
    const caps = createFallbackCapabilities();
    expect(caps.traySupported).toBe(false);
    expect(caps.alwaysOnTopSupported).toBe(false);
    expect(caps.miniTimerAlwaysOnTop).toBe(false);
    expect(caps.trayShowActivityTitle).toBe(false);
  });
});

describe('MiniTimerView accessibility, controls, and localization', () => {
  const noop = () => {};

  test('renders elapsed, remaining, pause, finish, return-to-main, and opt-in pin controls', () => {
    const model = projectMiniTimerSnapshot(
      runningSnapshot(),
      Date.parse('2026-01-05T09:12:34.000Z'),
    );

    const html = renderMiniTimer('en', {
      model,
      alwaysOnTop: false,
      alwaysOnTopSupported: true,
      busyAction: null,
      errorMsg: null,
      onDismissError: noop,
      onPause: noop,
      onResume: noop,
      onFinish: noop,
      onReturnToMain: noop,
      onToggleAlwaysOnTop: noop,
    });

    expect(html).toContain('Architecture Review');
    expect(html).toContain('12:34');
    expect(html).toContain('17:26');
    expect(html).toContain('Running');
    expect(html).toContain('Pause');
    expect(html).toContain('Finish');
    expect(html).toContain('Return to main window');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('role="progressbar"');
    // No duplicated return-to-main control in the same state
    expect(html.match(/Return to main window/g)?.length).toBe(1);
    // Semantic theme tokens ensure light/dark parity
    expect(html).toContain('var(--surface-base)');
    expect(html).toContain('var(--text-primary)');
    expect(html).toContain('motion-reduce:transition-none');
  });

  test('provides complete miniTimer and settings.desktop translations across en, ko, and ja', () => {
    const keys = [
      'miniTimer.title',
      'miniTimer.open',
      'miniTimer.idle',
      'miniTimer.noActiveSession',
      'miniTimer.idleHint',
      'miniTimer.openMain',
      'miniTimer.returnToMain',
      'miniTimer.returnToMainShort',
      'miniTimer.alwaysOnTopOn',
      'miniTimer.alwaysOnTopOff',
      'miniTimer.alwaysOnTopUnsupported',
      'settings.sections.desktop',
      'settings.desktop.trayAvailable',
      'settings.desktop.trayUnavailable',
      'settings.desktop.alwaysOnTop.title',
      'settings.desktop.alwaysOnTop.unsupported',
      'settings.desktop.closeToTray.title',
      'settings.desktop.closeToTray.unsupported',
      'settings.desktop.trayPrivacy.title',
      'settings.desktop.quit.action',
    ];

    for (const locale of ['en', 'ko', 'ja'] as const) {
      for (const key of keys) {
        const value = translate(locale, key);
        expect(value).not.toBe(key);
        expect(value.trim().length).toBeGreaterThan(0);
      }
    }
  });

  test('renders overtime, paused, idle, and unsupported always-on-top states across en/ko/ja', () => {
    const overtimeModel = projectMiniTimerSnapshot(
      runningSnapshot(),
      Date.parse('2026-01-05T09:35:05.000Z'),
    );
    const overtimeHtml = renderMiniTimer('ko', {
      model: overtimeModel,
      alwaysOnTop: false,
      alwaysOnTopSupported: false,
      busyAction: null,
      errorMsg: null,
      onDismissError: noop,
      onPause: noop,
      onResume: noop,
      onFinish: noop,
      onReturnToMain: noop,
      onToggleAlwaysOnTop: noop,
    });
    expect(overtimeHtml).toContain('35:05');
    expect(overtimeHtml).toContain('+05:05');
    expect(overtimeHtml).toContain('초과 실행');
    expect(overtimeHtml).toContain('disabled=""');

    const pausedModel = projectMiniTimerSnapshot(
      runningSnapshot({
        status: 'paused',
        phase: 'paused',
        pausedAt: '2026-01-05T09:10:00.000Z',
        activeStartedAt: null,
        accumulatedMillis: 10 * 60 * 1000,
      }),
      Date.parse('2026-01-05T09:20:00.000Z'),
    );
    const pausedHtml = renderMiniTimer('ja', {
      model: pausedModel,
      alwaysOnTop: true,
      alwaysOnTopSupported: true,
      busyAction: null,
      errorMsg: null,
      onDismissError: noop,
      onPause: noop,
      onResume: noop,
      onFinish: noop,
      onReturnToMain: noop,
      onToggleAlwaysOnTop: noop,
    });
    expect(pausedHtml).toContain('一時停止');
    expect(pausedHtml).toContain('再開');
    expect(pausedHtml).toContain('終了');
    expect(pausedHtml).toContain('aria-pressed="true"');

    const idleHtml = renderMiniTimer('en', {
      model: projectMiniTimerSnapshot(createIdleSessionSnapshot(), Date.now()),
      alwaysOnTop: false,
      alwaysOnTopSupported: true,
      busyAction: null,
      errorMsg: null,
      onDismissError: noop,
      onPause: noop,
      onResume: noop,
      onFinish: noop,
      onReturnToMain: noop,
      onToggleAlwaysOnTop: noop,
    });
    expect(idleHtml).toContain('No active session');
    expect(idleHtml).toContain('Open FrilDay');
  });
});
