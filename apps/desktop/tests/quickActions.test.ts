import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppSidebar } from '../src/app/layout/AppSidebar';
import { CommandPalette } from '../src/features/quickActions/CommandPalette';
import {
  buildCommandPaletteModel,
  createQuickMemoSession,
  filterCommandPaletteItems,
  moveActiveIndex,
  switchQuickMemoTarget,
} from '../src/features/quickActions/commandPaletteModel';
import {
  detectShortcutConflicts,
  detectShortcutPlatform,
  formatShortcutLabel,
  getBuiltInShortcuts,
  isCommandPaletteShortcutEvent,
  isSubmitShortcutEvent,
  shortcutStringFromKeyboardEvent,
  validateShortcutCandidate,
  type KeyboardShortcutEventLike,
  type ShortcutPlatform,
} from '../src/features/quickActions/shortcuts';
import { resolveCommandPaletteShortcutDecision } from '../src/features/quickActions/useCommandPaletteShortcut';
import { LocaleContext } from '../src/i18n/context';
import { translate } from '../src/i18n/translate';
import {
  TABBABLE_SELECTOR,
  getTabbableElements,
  isTabbableElement,
  restoreDialogFocus,
} from '../src/shared/ui/dialogFocus';
import type { Task, TaskDayState } from '../src/shared/types';

function makeTask(overrides: Partial<Task> & Pick<Task, 'id' | 'title'>): Task {
  return {
    description: '',
    category: 'daily',
    daysOfWeek: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    durationMinutes: 30,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeDayState(overrides: Partial<TaskDayState> = {}): TaskDayState {
  return {
    scheduled: true,
    completed: false,
    completionCount: 0,
    actualMinutes: 0,
    plannedMinutes: 30,
    planId: 'plan-1',
    planStatus: 'planned',
    planHasOverride: false,
    ...overrides,
  };
}

function keyEvent(
  key: string,
  overrides: Partial<KeyboardShortcutEventLike> = {},
): KeyboardShortcutEventLike {
  return {
    key,
    altKey: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    defaultPrevented: false,
    ...overrides,
  };
}

const tEn = (key: string, params?: Record<string, string | number>) =>
  translate('en', key, params);

describe('quick actions shortcut registry and conflict detection', () => {
  test('detects macOS vs Windows/Linux platforms', () => {
    expect(detectShortcutPlatform({ platform: 'MacIntel', userAgent: '' })).toBe('macos');
    expect(detectShortcutPlatform({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh)' })).toBe('macos');
    expect(detectShortcutPlatform({ platform: 'Win32', userAgent: '' })).toBe('other');
    expect(detectShortcutPlatform({ platform: 'Linux x86_64', userAgent: '' })).toBe('other');
    expect(detectShortcutPlatform(null)).toBe('other');
  });

  test('matches Cmd+K on macOS and Ctrl+K on Windows/Linux with IME safety', () => {
    expect(
      isCommandPaletteShortcutEvent(keyEvent('k', { metaKey: true }), 'macos'),
    ).toBe(true);
    expect(
      isCommandPaletteShortcutEvent(keyEvent('K', { metaKey: true }), 'macos'),
    ).toBe(true);
    // Korean / Japanese keyboard layout produces non-Latin key with code KeyK
    expect(
      isCommandPaletteShortcutEvent(
        keyEvent('ㅏ', { code: 'KeyK', metaKey: true }),
        'macos',
      ),
    ).toBe(true);
    expect(
      isCommandPaletteShortcutEvent(keyEvent('k', { ctrlKey: true }), 'macos'),
    ).toBe(false);

    expect(
      isCommandPaletteShortcutEvent(keyEvent('k', { ctrlKey: true }), 'other'),
    ).toBe(true);
    expect(
      isCommandPaletteShortcutEvent(keyEvent('k', { metaKey: true }), 'other'),
    ).toBe(false);

    // Extra modifiers, defaultPrevented, or active IME composition are ignored
    expect(
      isCommandPaletteShortcutEvent(
        keyEvent('k', { metaKey: true, shiftKey: true }),
        'macos',
      ),
    ).toBe(false);
    expect(
      isCommandPaletteShortcutEvent(
        keyEvent('k', { metaKey: true, isComposing: true }),
        'macos',
      ),
    ).toBe(false);
    expect(
      isCommandPaletteShortcutEvent(
        keyEvent('k', { ctrlKey: true, defaultPrevented: true }),
        'other',
      ),
    ).toBe(false);

    expect(
      isSubmitShortcutEvent(keyEvent('Enter', { metaKey: true }), 'macos'),
    ).toBe(true);
    expect(
      isSubmitShortcutEvent(keyEvent('Enter', { ctrlKey: true }), 'other'),
    ).toBe(true);
  });

  test('handles toggle and avoids opening over another modal dialog', () => {
    const cmdK = keyEvent('k', { metaKey: true });
    expect(
      resolveCommandPaletteShortcutDecision({
        event: cmdK,
        platform: 'macos',
        isOpen: false,
        hasOtherOpenModal: false,
      }),
    ).toBe('open');
    expect(
      resolveCommandPaletteShortcutDecision({
        event: cmdK,
        platform: 'macos',
        isOpen: true,
        hasOtherOpenModal: true,
      }),
    ).toBe('close');
    expect(
      resolveCommandPaletteShortcutDecision({
        event: cmdK,
        platform: 'macos',
        isOpen: false,
        hasOtherOpenModal: true,
      }),
    ).toBe('ignore');
  });

  test('built-in shortcuts have zero conflicts across platforms and detect candidate collisions', () => {
    for (const platform of ['macos', 'other'] as const) {
      const builtIn = getBuiltInShortcuts(platform);
      expect(detectShortcutConflicts(builtIn)).toEqual([]);

      // Colliding with existing timer shortcut
      const timerConflict = validateShortcutCandidate(
        'Alt+Shift+S',
        builtIn,
        platform,
      );
      expect(timerConflict).toEqual({
        ok: false,
        reason: 'conflict',
        conflictWith: 'timer-start',
      });

      // Colliding with command palette shortcut
      const paletteConflict = validateShortcutCandidate(
        'CommandOrControl+K',
        builtIn,
        platform,
      );
      expect(paletteConflict).toEqual({
        ok: false,
        reason: 'conflict',
        conflictWith: 'command-palette',
      });

      // Rejects unmodified or Shift-only shortcuts (never capture normal typing)
      expect(validateShortcutCandidate('k', builtIn, platform)).toEqual({
        ok: false,
        reason: 'missing-modifier',
      });
      expect(validateShortcutCandidate('Shift+K', builtIn, platform)).toEqual({
        ok: false,
        reason: 'missing-modifier',
      });
      expect(validateShortcutCandidate('Ctrl+Shift', builtIn, platform)).toEqual({
        ok: false,
        reason: 'missing-key',
      });

      // Accepts a valid non-conflicting shortcut
      const valid = validateShortcutCandidate(
        'CommandOrControl+Shift+K',
        builtIn,
        platform,
      );
      expect(valid.ok).toBe(true);
    }

    expect(
      formatShortcutLabel(getBuiltInShortcuts('macos')[0], 'macos'),
    ).toBe('⌘K');
    expect(
      formatShortcutLabel(getBuiltInShortcuts('other')[0], 'other'),
    ).toBe('Ctrl + K');
  });

  test('records modifier shortcuts without capturing normal typing', () => {
    expect(
      shortcutStringFromKeyboardEvent(
        keyEvent(' ', { metaKey: true, shiftKey: true }),
      ),
    ).toBe('Cmd+Shift+space');
    expect(
      shortcutStringFromKeyboardEvent(
        keyEvent('ArrowUp', { ctrlKey: true, altKey: true }),
      ),
    ).toBe('Ctrl+Alt+up');
    expect(
      shortcutStringFromKeyboardEvent(
        keyEvent('ㅏ', { code: 'KeyK', metaKey: true, shiftKey: true }),
      ),
    ).toBe('Cmd+Shift+k');
    expect(shortcutStringFromKeyboardEvent(keyEvent('a'))).toBeNull();
    expect(
      shortcutStringFromKeyboardEvent(keyEvent('Shift', { shiftKey: true })),
    ).toBeNull();
  });
});

describe('command palette state gating and search', () => {
  const planA = makeTask({ id: 't1', title: 'Deep Work', durationMinutes: 45 });
  const planB = makeTask({ id: 't2', title: 'English Study', durationMinutes: 30 });
  const skippedPlan = makeTask({ id: 't3', title: 'Skipped Errand', durationMinutes: 15 });
  const completedPlan = makeTask({ id: 't4', title: 'Completed Drill', durationMinutes: 20 });
  const unavailableExternal = makeTask({
    id: 'ext1',
    title: 'Removed Meeting',
    source: {
      kind: 'externalCalendar',
      providerId: 'google',
      calendarId: 'cal',
      eventId: 'ev1',
      occurrenceId: null,
      availability: 'unavailable',
    },
  });

  const dayStates = new Map<string, TaskDayState>([
    ['t1', makeDayState({ plannedMinutes: 45, actualMinutes: 10 })],
    ['t2', makeDayState({ plannedMinutes: 30, actualMinutes: 0 })],
    ['t3', makeDayState({ scheduled: false, planStatus: 'skipped' })],
    ['t4', makeDayState({ completed: true })],
    ['ext1', makeDayState({ plannedMinutes: 30 })],
  ]);

  test('idle state shows navigation, executable plans without switch confirmation, and quick memo only when tasks exist', () => {
    const model = buildCommandPaletteModel({
      tab: 'today',
      todayTasks: [planA, planB, skippedPlan, completedPlan, unavailableExternal],
      displayTasks: [planA, planB, skippedPlan, completedPlan, unavailableExternal],
      taskDayStates: dayStates,
      runningTaskId: null,
      openTimerTaskId: null,
      activeTimerPhase: 'ready',
      hasMemoForTask: () => false,
      platform: 'macos',
      t: tEn,
    });

    const ids = model.items.map((item) => item.id);
    expect(ids).toContain('plan:start:t1');
    expect(ids).toContain('plan:start:t2');
    expect(ids).not.toContain('plan:start:t3');
    expect(ids).not.toContain('plan:start:t4');
    expect(ids).not.toContain('plan:start:ext1');
    expect(ids.some((id) => id.startsWith('session:'))).toBe(false);
    expect(ids).toContain('memo:quick:t1');
    expect(ids).toContain('nav:today');
    expect(ids).toContain('nav:schedule');
    expect(ids).toContain('nav:review');
    expect(ids).toContain('nav:manage');
    expect(ids).toContain('nav:settings');

    const withMiniTimer = buildCommandPaletteModel({
      tab: 'today',
      todayTasks: [planA],
      displayTasks: [planA],
      taskDayStates: dayStates,
      runningTaskId: null,
      openTimerTaskId: null,
      activeTimerPhase: 'ready',
      miniTimerAvailable: true,
      hasMemoForTask: () => false,
      platform: 'macos',
      t: tEn,
    });
    expect(
      withMiniTimer.items.find((item) => item.id === 'nav:mini-timer')?.action,
    ).toEqual({ type: 'open-mini-timer' });

    const startPlanA = model.items.find((item) => item.id === 'plan:start:t1');
    expect(startPlanA?.confirmation).toBeUndefined();
    expect(startPlanA?.subtitle).toBe('10m / 45m');

    // Empty today omits Quick Memo (only valid when a target exists)
    const emptyModel = buildCommandPaletteModel({
      tab: 'schedule',
      todayTasks: [],
      displayTasks: [],
      taskDayStates: new Map(),
      runningTaskId: null,
      openTimerTaskId: null,
      activeTimerPhase: 'finished',
      hasMemoForTask: () => false,
      platform: 'other',
      t: tEn,
    });
    expect(emptyModel.items.some((item) => item.group === 'memo')).toBe(false);
    expect(emptyModel.items.some((item) => item.group === 'session')).toBe(false);
    expect(emptyModel.items.some((item) => item.group === 'plans')).toBe(false);
  });

  test('running session exposes pause, finish with confirmation, and switch confirmation for other plans', () => {
    const model = buildCommandPaletteModel({
      tab: 'today',
      todayTasks: [planA, planB],
      displayTasks: [planA, planB],
      taskDayStates: dayStates,
      runningTaskId: 't1',
      openTimerTaskId: 't1',
      activeTimerPhase: 'running',
      hasMemoForTask: (taskId) => taskId === 't1',
      platform: 'macos',
      t: tEn,
    });

    const pauseItem = model.items.find((item) => item.id === 'session:pause:t1');
    const finishItem = model.items.find((item) => item.id === 'session:finish:t1');
    const resumeItem = model.items.find((item) => item.id.startsWith('session:resume:'));
    const startSame = model.items.find((item) => item.id === 'plan:start:t1');
    const startOther = model.items.find((item) => item.id === 'plan:start:t2');

    expect(pauseItem).toBeDefined();
    expect(pauseItem?.confirmation).toBeUndefined();
    expect(finishItem?.confirmation).toEqual({
      kind: 'finish-session',
      taskId: 't1',
      taskTitle: 'Deep Work',
    });
    expect(resumeItem).toBeUndefined();
    expect(startSame).toBeUndefined();
    expect(startOther?.confirmation).toEqual({
      kind: 'switch-session',
      currentTaskId: 't1',
      currentTaskTitle: 'Deep Work',
      nextTaskId: 't2',
      nextTaskTitle: 'English Study',
    });

    const memoItem = model.items.find((item) => item.group === 'memo');
    expect(memoItem?.action).toEqual({
      type: 'open-quick-memo',
      defaultTaskId: 't1',
    });
    expect(memoItem?.badge).toBe('Saved');
  });

  test('paused session exposes resume and finish, and withholds starting another plan', () => {
    const model = buildCommandPaletteModel({
      tab: 'manage',
      todayTasks: [planA, planB],
      displayTasks: [planA, planB],
      taskDayStates: dayStates,
      runningTaskId: null,
      openTimerTaskId: 't1',
      activeTimerPhase: 'paused',
      hasMemoForTask: () => false,
      platform: 'other',
      t: tEn,
    });

    expect(model.isPausedSession).toBe(true);
    expect(model.items.some((item) => item.id === 'session:resume:t1')).toBe(true);
    expect(model.items.some((item) => item.id === 'session:finish:t1')).toBe(true);
    expect(model.items.some((item) => item.id.startsWith('session:pause:'))).toBe(false);
    // Single-open-Session policy: cannot start another Plan while one is paused
    expect(model.items.some((item) => item.group === 'plans')).toBe(false);
  });

  test('filters items across languages and wraps keyboard selection cleanly', () => {
    const model = buildCommandPaletteModel({
      tab: 'today',
      todayTasks: [planA, planB],
      displayTasks: [planA, planB],
      taskDayStates: dayStates,
      runningTaskId: null,
      openTimerTaskId: null,
      activeTimerPhase: 'ready',
      hasMemoForTask: () => false,
      platform: 'macos',
      t: tEn,
    });

    const englishMatch = filterCommandPaletteItems(model.items, 'english');
    expect(englishMatch[0]?.id).toBe('plan:start:t2');

    const settingsMatch = filterCommandPaletteItems(model.items, 'settings');
    expect(settingsMatch.map((item) => item.id)).toContain('nav:settings');

    const noneMatch = filterCommandPaletteItems(model.items, 'nonexistent-xyz');
    expect(noneMatch).toEqual([]);

    expect(moveActiveIndex(0, -1, 4)).toBe(3);
    expect(moveActiveIndex(3, 1, 4)).toBe(0);
    expect(moveActiveIndex(1, 1, 4)).toBe(2);
    expect(moveActiveIndex(0, 1, 0)).toBe(-1);
  });
  test('keeps Quick Memo session pinned to its captured date across midnight', () => {
    const memos = new Map<string, string>([
      ['t1:2026-12-15', 'Yesterday note for t1'],
      ['t2:2026-12-15', 'Yesterday note for t2'],
      ['t1:2026-12-16', 'Existing next-day note'],
      ['t2:2026-12-16', 'Existing next-day note for t2'],
    ]);
    const getMemoText = (taskId: string, date: string) =>
      memos.get(`${taskId}:${date}`) ?? '';

    const opened = createQuickMemoSession({
      taskId: 't1',
      date: '2026-12-15',
      getMemoText,
    });
    expect(opened).toEqual({
      taskId: 't1',
      date: '2026-12-15',
      draft: 'Yesterday note for t1',
    });

    // Switching targets still reads from the captured date, not the rolled-over day
    const switched = switchQuickMemoTarget(opened, 't2', getMemoText);
    expect(switched).toEqual({
      taskId: 't2',
      date: '2026-12-15',
      draft: 'Yesterday note for t2',
    });
  });
});

describe('focus trap and focus restoration helpers', () => {
  test('excludes negative-tabindex option buttons and disabled controls from dialog focus trap', () => {
    const makeEl = (opts: {
      id: string;
      tabIndex: number;
      tabindexAttr?: string | null;
      disabled?: boolean;
    }) =>
      ({
        id: opts.id,
        tabIndex: opts.tabIndex,
        getAttribute: (name: string) =>
          name === 'tabindex' ? (opts.tabindexAttr ?? null) : null,
        hasAttribute: (name: string) =>
          name === 'disabled' ? Boolean(opts.disabled) : false,
      }) as unknown as HTMLElement;

    const closeBtn = makeEl({ id: 'close', tabIndex: 0 });
    const searchInput = makeEl({ id: 'search', tabIndex: 0 });
    const optionBtn = makeEl({ id: 'opt-1', tabIndex: -1, tabindexAttr: '-1' });
    const negativeBtn = makeEl({ id: 'opt-2', tabIndex: -2, tabindexAttr: '-2' });
    const disabledBtn = makeEl({ id: 'disabled', tabIndex: 0, disabled: true });

    expect(isTabbableElement(closeBtn)).toBe(true);
    expect(isTabbableElement(searchInput)).toBe(true);
    expect(isTabbableElement(optionBtn)).toBe(false);
    expect(isTabbableElement(negativeBtn)).toBe(false);
    expect(isTabbableElement(disabledBtn)).toBe(false);

    let receivedSelector = '';
    const tabbable = getTabbableElements({
      querySelectorAll: ((selector: string) => {
        receivedSelector = selector;
        return [closeBtn, searchInput, optionBtn, negativeBtn, disabledBtn];
      }) as unknown as ParentNode['querySelectorAll'],
    });

    expect(receivedSelector).toBe(TABBABLE_SELECTOR);
    expect(TABBABLE_SELECTOR).toContain('button:not([disabled]):not([tabindex="-1"])');
    expect(tabbable.map((el) => el.id)).toEqual(['close', 'search']);
  });

  test('restores connected previous element or falls back to active nav / main landmark', () => {
    let focusedTarget = '';
    const connectedEl = {
      isConnected: true,
      focus: () => {
        focusedTarget = 'previous';
      },
    } as unknown as HTMLElement;

    restoreDialogFocus(connectedEl, {
      querySelector: () => null,
    });
    expect(focusedTarget).toBe('previous');

    focusedTarget = '';
    const detachedEl = {
      isConnected: false,
      focus: () => {
        focusedTarget = 'detached';
      },
    } as unknown as HTMLElement;
    const navEl = {
      focus: () => {
        focusedTarget = 'active-nav';
      },
    } as unknown as HTMLElement;

    restoreDialogFocus(detachedEl, {
      querySelector: (selector: string) =>
        selector === '[data-nav-tab][aria-current="page"]' ? navEl : null,
    });
    expect(focusedTarget).toBe('active-nav');
  });
});

describe('CommandPalette accessibility, localization, and sidebar trigger markup', () => {
  const renderPalette = (
    locale: 'en' | 'ko' | 'ja',
    platform: ShortcutPlatform,
    overrides: Partial<Parameters<typeof CommandPalette>[0]> = {},
  ) => {
    const planA = makeTask({ id: 't1', title: 'Focus Sprint', durationMinutes: 25 });
    const dayStates = new Map<string, TaskDayState>([
      ['t1', makeDayState({ plannedMinutes: 25 })],
    ]);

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
        createElement(CommandPalette, {
          open: true,
          onClose: () => {},
          tab: 'today',
          onNavigate: () => {},
          todayYmd: '2026-12-15',
          todayTasks: [planA],
          displayTasks: [planA],
          taskDayStates: dayStates,
          runningTaskId: null,
          openTimerTaskId: null,
          activeTimerPhase: 'ready',
          getMemoText: () => '',
          onSaveMemo: () => {},
          onStartTimer: () => {},
          onPauseTimer: () => {},
          onResumeTimer: () => {},
          onFinishTimer: () => {},
          platform,
          ...overrides,
        }),
      ),
    );
  };

  test('renders dialog, combobox, listbox, options, live region, and reduced-motion classes', () => {
    const html = renderPalette('en', 'macos');

    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('role="combobox"');
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-autocomplete="list"');
    expect(html).toContain('aria-activedescendant=');
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="option"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('motion-reduce:transition-none');
    expect(html).toContain('bg-[var(--surface-active)]');
  });

  test('renders paused-session policy hint when a session is paused', () => {
    const planA = makeTask({ id: 't1', title: 'Focus Sprint', durationMinutes: 25 });
    const html = renderPalette('en', 'other', {
      todayTasks: [planA],
      displayTasks: [planA],
      runningTaskId: null,
      openTimerTaskId: 't1',
      activeTimerPhase: 'paused',
    });

    expect(html).toContain('Resume or finish &quot;Focus Sprint&quot; before starting another session.');
    expect(html).toContain('Resume &quot;Focus Sprint&quot;');
    expect(html).toContain('Finish &quot;Focus Sprint&quot;');
  });

  test('provides complete translations across en, ko, and ja', () => {
    const requiredKeys = [
      'common.review',
      'common.primaryNavigation',
      'review.day',
      'review.week',
      'review.range',
      'review.today',
      'review.thisWeek',
      'review.previousPeriod',
      'review.nextPeriod',
      'review.dayHeading',
      'review.weekHeading',
      'review.summaryHint',
      'review.timeSummary',
      'review.planned',
      'review.actual',
      'review.variance',
      'review.overBy',
      'review.underBy',
      'review.onPlan',
      'review.completionContext',
      'review.unplannedActual',
      'review.unplannedHint',
      'review.unplannedRoutineHint',
      'review.routineBreakdown',
      'review.routineCount',
      'review.archivedRoutine',
      'review.unknownRoutine',
      'review.adjustRoutine',
      'review.adjustRoutineAction',
      'review.openPlan',
      'review.openPlanAction',
      'review.dayBreakdown',
      'review.daysCount',
      'review.noTrackedTime',
      'review.loading',
      'review.loadError',
      'review.retry',
      'review.dailyContext',
      'review.readingHistory',
      'review.journalContext',
      'review.noDailyContext',
      'review.read',
      'review.unread',
      'reading.title',
      'reading.library',
      'reading.libraryDescription',
      'reading.add',
      'reading.passage',
      'reading.optionalTitle',
      'reading.source',
      'reading.translation',
      'reading.schedule',
      'reading.selectedDays',
      'reading.days',
      'reading.timeOptional',
      'reading.noneDue',
      'reading.markRead',
      'reading.markUnread',
      'reading.history',
      'reading.noHistory',
      'reading.activeItems',
      'reading.emptyLibrary',
      'reading.archivedItems',
      'reading.archivedItem',
      'reading.moveUp',
      'reading.moveDown',
      'journal.title',
      'journal.open',
      'journal.quickMemo',
      'journal.quickMemoPlaceholder',
      'journal.saveMemo',
      'journal.confirmDelete',
      'journal.date',
      'journal.search',
      'journal.searchPlaceholder',
      'journal.export',
      'journal.addEntry',
      'journal.entry',
      'journal.routineLink',
      'journal.planLink',
      'journal.sessionLink',
      'journal.legacyMemo',
      'journal.noAssociation',
      'journal.previousDate',
      'journal.nextDate',
      'journal.noSearchResults',
      'journal.noEntries',
      'reminder.title',
      'reminder.manage',
      'reminder.noneToday',
      'reminder.noneScheduled',
      'reminder.localLimit',
      'reminder.permissionGranted',
      'reminder.permissionNeeded',
      'reminder.enableNotifications',
      'reminder.notificationTitle',
      'reminder.genericNotification',
      'reminder.delayedNotification',
      'reminder.timerTargetReached',
      'reminder.kind',
      'reminder.routine',
      'reminder.plan',
      'reminder.reading',
      'reminder.review',
      'reminder.custom',
      'reminder.target',
      'reminder.selectTarget',
      'reminder.labelOptional',
      'reminder.date',
      'reminder.time',
      'reminder.repeat',
      'reminder.once',
      'reminder.selectedDays',
      'reminder.days',
      'reminder.snooze',
      'reminder.cancel',
      'reminder.snoozed',
      'reminder.status.scheduled',
      'reminder.status.claimed',
      'reminder.status.delivered',
      'reminder.status.delayed',
      'reminder.status.missed',
      'reminder.status.permissionDenied',
      'reminder.status.cancelled',
      'keyboard.commandPalette',
      'commandPalette.title',
      'commandPalette.trigger',
      'commandPalette.searchLabel',
      'commandPalette.searchPlaceholder',
      'commandPalette.resultsLabel',
      'commandPalette.resultsCount',
      'commandPalette.empty',
      'commandPalette.back',
      'commandPalette.backToCommands',
      'commandPalette.groups.session',
      'commandPalette.groups.plans',
      'commandPalette.groups.memo',
      'commandPalette.groups.navigation',
      'commandPalette.actions.openToday',
      'commandPalette.actions.openSchedule',
      'commandPalette.actions.openReview',
      'commandPalette.actions.openManage',
      'commandPalette.actions.openSettings',
      'commandPalette.actions.startPlan',
      'commandPalette.actions.pauseSession',
      'commandPalette.actions.resumeSession',
      'commandPalette.actions.finishSession',
      'commandPalette.actions.finishSessionHint',
      'commandPalette.actions.quickMemo',
      'commandPalette.badges.current',
      'commandPalette.badges.switch',
      'commandPalette.badges.hasMemo',
      'commandPalette.confirm.finishTitle',
      'commandPalette.confirm.finishAction',
      'commandPalette.confirm.switchTitle',
      'commandPalette.confirm.switchAction',
      'commandPalette.memo.title',
      'commandPalette.memo.targetLabel',
      'commandPalette.memo.hint',
      'commandPalette.hints.navigate',
      'commandPalette.hints.select',
      'commandPalette.hints.close',
    ];

    for (const locale of ['en', 'ko', 'ja'] as const) {
      for (const key of requiredKeys) {
        const value = translate(locale, key, {
          task: 'Demo',
          count: 3,
          shortcut: '⌘↵',
        });
        expect(value).not.toBe(key);
        expect(value.trim().length).toBeGreaterThan(0);
      }

      const html = renderPalette(locale, 'macos');
      expect(html).toContain(translate(locale, 'commandPalette.title'));
    }
  });

  test('AppSidebar renders accessible Quick Actions trigger with platform shortcut hint', () => {
    const renderWithPlatform = (platform: ShortcutPlatform) =>
      renderToStaticMarkup(
        createElement(
          LocaleContext.Provider,
          {
            value: {
              locale: 'en',
              setLocale: () => {},
              t: tEn,
            },
          },
          createElement(AppSidebar, {
            tab: 'today',
            onChange: () => {},
            onOpenCommandPalette: () => {},
            platform,
          }),
        ),
      );

    const macHtml = renderWithPlatform('macos');
    expect(macHtml).toContain('data-command-palette-trigger="true"');
    expect(macHtml).toContain('aria-label="Quick actions (⌘K)"');
    expect(macHtml).toContain('>⌘K<');

    const winHtml = renderWithPlatform('other');
    expect(winHtml).toContain('aria-label="Quick actions (Ctrl+K)"');
    expect(winHtml).toContain('>Ctrl+K<');
  });
});
