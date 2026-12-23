import type { Tab } from '../../app/layout/HeaderTabs';
import { isExternalTask } from '../../domain/plan/standalonePlan';
import type { ActiveTimerPhase } from '../timer/activeTimerModel';
import type { Task, TaskDayState } from '../../shared/types';
import {
  formatShortcutLabel,
  getBuiltInShortcuts,
  type ShortcutPlatform,
} from './shortcuts';

export type TranslateFn = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export type CommandGroup = 'session' | 'plans' | 'memo' | 'navigation';

export type CommandConfirmation =
  | {
      kind: 'finish-session';
      taskId: string;
      taskTitle: string;
    }
  | {
      kind: 'switch-session';
      currentTaskId: string;
      currentTaskTitle: string;
      nextTaskId: string;
      nextTaskTitle: string;
    };

export type CommandAction =
  | { type: 'navigate'; tab: Tab }
  | { type: 'start-plan'; taskId: string }
  | { type: 'pause-session'; taskId: string }
  | { type: 'resume-session'; taskId: string }
  | { type: 'finish-session'; taskId: string }
  | { type: 'open-quick-memo'; defaultTaskId: string }
  | { type: 'open-mini-timer' };

export interface CommandPaletteItem {
  id: string;
  group: CommandGroup;
  title: string;
  subtitle?: string;
  badge?: string;
  badgeTone?: 'neutral' | 'info' | 'warning';
  shortcutHint?: string;
  keywords: readonly string[];
  action: CommandAction;
  confirmation?: CommandConfirmation;
}

export interface CommandPaletteStateInput {
  tab: Tab;
  todayTasks: readonly Task[];
  displayTasks: readonly Task[];
  taskDayStates: ReadonlyMap<string, TaskDayState>;
  runningTaskId: string | null;
  openTimerTaskId: string | null;
  activeTimerPhase: ActiveTimerPhase;
  miniTimerAvailable?: boolean;
  hasMemoForTask: (taskId: string) => boolean;
  platform: ShortcutPlatform;
  t: TranslateFn;
}

export interface CommandPaletteModel {
  items: CommandPaletteItem[];
  openSessionTask: Task | null;
  isRunningSession: boolean;
  isPausedSession: boolean;
  memoTargets: Task[];
}

export interface QuickMemoSession {
  taskId: string;
  date: string;
  draft: string;
}

export function createQuickMemoSession(input: {
  taskId: string;
  date: string;
  getMemoText: (taskId: string, date: string) => string;
}): QuickMemoSession {
  return {
    taskId: input.taskId,
    date: input.date,
    draft: input.getMemoText(input.taskId, input.date),
  };
}

export function switchQuickMemoTarget(
  session: QuickMemoSession,
  nextTaskId: string,
  getMemoText: (taskId: string, date: string) => string,
): QuickMemoSession {
  return {
    taskId: nextTaskId,
    date: session.date,
    draft: getMemoText(nextTaskId, session.date),
  };
}

export function isPlanStartableToday(
  task: Task,
  state: TaskDayState | undefined,
): boolean {
  if (!state?.scheduled) return false;
  if (state.planStatus === 'skipped') return false;
  if (state.completed) return false;
  if (isExternalTask(task) && task.source?.availability !== 'present') {
    return false;
  }
  return true;
}

export function getMemoTargets(
  openSessionTask: Task | null,
  todayTasks: readonly Task[],
): Task[] {
  const seen = new Set<string>();
  const targets: Task[] = [];
  if (openSessionTask) {
    seen.add(openSessionTask.id);
    targets.push(openSessionTask);
  }
  for (const task of todayTasks) {
    if (!seen.has(task.id)) {
      seen.add(task.id);
      targets.push(task);
    }
  }
  return targets;
}

export function buildCommandPaletteModel(
  input: CommandPaletteStateInput,
): CommandPaletteModel {
  const {
    tab,
    todayTasks,
    displayTasks,
    taskDayStates,
    runningTaskId,
    openTimerTaskId,
    activeTimerPhase,
    miniTimerAvailable = false,
    hasMemoForTask,
    platform,
    t,
  } = input;

  const builtInShortcuts = getBuiltInShortcuts(platform);
  const shortcutById = new Map(
    builtInShortcuts.map((shortcut) => [
      shortcut.id,
      formatShortcutLabel(shortcut, platform),
    ]),
  );

  const openSessionTask =
    openTimerTaskId != null
      ? displayTasks.find((task) => task.id === openTimerTaskId) ??
        todayTasks.find((task) => task.id === openTimerTaskId) ??
        null
      : null;

  const isRunningSession =
    openSessionTask != null &&
    (runningTaskId === openSessionTask.id || activeTimerPhase === 'running');
  const isPausedSession = openSessionTask != null && !isRunningSession;

  const items: CommandPaletteItem[] = [];

  // 1. Active session controls (only valid actions for the current Session state)
  if (openSessionTask && isRunningSession) {
    items.push({
      id: `session:pause:${openSessionTask.id}`,
      group: 'session',
      title: t('commandPalette.actions.pauseSession', {
        task: openSessionTask.title,
      }),
      subtitle: t('timer.running'),
      shortcutHint: shortcutById.get('timer-pause'),
      keywords: [
        'pause',
        'stop',
        'timer',
        'session',
        openSessionTask.title,
        t('timer.pause'),
        t('timer.running'),
      ],
      action: { type: 'pause-session', taskId: openSessionTask.id },
    });

    items.push({
      id: `session:finish:${openSessionTask.id}`,
      group: 'session',
      title: t('commandPalette.actions.finishSession', {
        task: openSessionTask.title,
      }),
      subtitle: t('commandPalette.actions.finishSessionHint'),
      shortcutHint: shortcutById.get('timer-finish'),
      keywords: [
        'finish',
        'complete',
        'end',
        'stop',
        'timer',
        'session',
        openSessionTask.title,
        t('timer.finish'),
      ],
      action: { type: 'finish-session', taskId: openSessionTask.id },
      confirmation: {
        kind: 'finish-session',
        taskId: openSessionTask.id,
        taskTitle: openSessionTask.title,
      },
    });
  } else if (openSessionTask && isPausedSession) {
    items.push({
      id: `session:resume:${openSessionTask.id}`,
      group: 'session',
      title: t('commandPalette.actions.resumeSession', {
        task: openSessionTask.title,
      }),
      subtitle: t('timer.paused'),
      keywords: [
        'resume',
        'continue',
        'start',
        'timer',
        'session',
        openSessionTask.title,
        t('timer.resume'),
        t('timer.paused'),
      ],
      action: { type: 'resume-session', taskId: openSessionTask.id },
    });

    items.push({
      id: `session:finish:${openSessionTask.id}`,
      group: 'session',
      title: t('commandPalette.actions.finishSession', {
        task: openSessionTask.title,
      }),
      subtitle: t('commandPalette.actions.finishSessionHint'),
      keywords: [
        'finish',
        'end',
        'stop',
        'timer',
        'session',
        openSessionTask.title,
        t('timer.finish'),
      ],
      action: { type: 'finish-session', taskId: openSessionTask.id },
      confirmation: {
        kind: 'finish-session',
        taskId: openSessionTask.id,
        taskTitle: openSessionTask.title,
      },
    });
  }

  // 2. Today's executable Plans (starting another Plan is disallowed while a
  //    Session is paused, per documented single-open-Session transition rules)
  if (!isPausedSession) {
    const minuteShort = t('time.minuteShort');
    for (const task of todayTasks) {
      if (task.id === openTimerTaskId) continue;
      const state = taskDayStates.get(task.id);
      if (!isPlanStartableToday(task, state)) continue;

      const plannedMinutes = state ? state.plannedMinutes : task.durationMinutes;
      const actualMinutes = state?.actualMinutes ?? 0;
      const subtitle =
        plannedMinutes != null
          ? `${actualMinutes}${minuteShort} / ${plannedMinutes}${minuteShort}`
          : `${actualMinutes}${minuteShort} · ${t('task.noTargetShort')}`;

      const requiresSwitch = isRunningSession && openSessionTask != null;

      items.push({
        id: `plan:start:${task.id}`,
        group: 'plans',
        title: t('commandPalette.actions.startPlan', { task: task.title }),
        subtitle,
        badge: requiresSwitch
          ? t('commandPalette.badges.switch')
          : actualMinutes > 0
            ? t('time.resume')
            : undefined,
        badgeTone: requiresSwitch ? 'warning' : 'neutral',
        keywords: [
          'start',
          'plan',
          'timer',
          'today',
          task.title,
          task.description,
          t('time.start'),
          t('task.plan'),
          ...(isExternalTask(task) ? ['calendar', 'google'] : []),
        ].filter(Boolean),
        action: { type: 'start-plan', taskId: task.id },
        confirmation:
          requiresSwitch && openSessionTask
            ? {
                kind: 'switch-session',
                currentTaskId: openSessionTask.id,
                currentTaskTitle: openSessionTask.title,
                nextTaskId: task.id,
                nextTaskTitle: task.title,
              }
            : undefined,
      });
    }
  }

  // 3. Quick memo entry (only when at least one Today or open-Session task exists)
  const memoTargets = getMemoTargets(openSessionTask, todayTasks);
  if (memoTargets.length > 0) {
    const defaultTarget = memoTargets[0];
    const hasExistingMemo = hasMemoForTask(defaultTarget.id);
    items.push({
      id: `memo:quick:${defaultTarget.id}`,
      group: 'memo',
      title: t('commandPalette.actions.quickMemo'),
      subtitle: defaultTarget.title,
      badge: hasExistingMemo ? t('commandPalette.badges.hasMemo') : undefined,
      badgeTone: 'info',
      keywords: [
        'memo',
        'note',
        'quick memo',
        'journal',
        t('common.memo'),
        t('commandPalette.actions.quickMemo'),
        ...memoTargets.map((target) => target.title),
      ],
      action: { type: 'open-quick-memo', defaultTaskId: defaultTarget.id },
    });
  }

  // 4. Navigation commands (Today, Schedule, Review, Manage, Settings)
  const navSpecs: Array<{
    tab: Tab;
    titleKey: string;
    shortcutHint?: string;
    extraKeywords: string[];
  }> = [
    {
      tab: 'today',
      titleKey: 'commandPalette.actions.openToday',
      shortcutHint: shortcutById.get('timer-today'),
      extraKeywords: ['today', 'home', 'timer', t('common.today')],
    },
    {
      tab: 'schedule',
      titleKey: 'commandPalette.actions.openSchedule',
      extraKeywords: ['schedule', 'week', 'plan', 'calendar', t('common.schedule')],
    },
    {
      tab: 'review',
      titleKey: 'commandPalette.actions.openReview',
      extraKeywords: ['review', 'actual', 'variance', t('common.review')],
    },
    {
      tab: 'manage',
      titleKey: 'commandPalette.actions.openManage',
      extraKeywords: ['manage', 'routines', 'tasks', t('common.manage')],
    },
    {
      tab: 'settings',
      titleKey: 'commandPalette.actions.openSettings',
      extraKeywords: [
        'settings',
        'preferences',
        'theme',
        'language',
        t('common.settings'),
      ],
    },
  ];

  for (const nav of navSpecs) {
    items.push({
      id: `nav:${nav.tab}`,
      group: 'navigation',
      title: t(nav.titleKey),
      badge: tab === nav.tab ? t('commandPalette.badges.current') : undefined,
      badgeTone: 'neutral',
      shortcutHint: nav.shortcutHint,
      keywords: [...nav.extraKeywords, 'go to', 'open', 'navigate'],
      action: { type: 'navigate', tab: nav.tab },
    });
  }

  if (miniTimerAvailable) {
    items.push({
      id: 'nav:mini-timer',
      group: 'navigation',
      title: t('commandPalette.actions.openMiniTimer'),
      keywords: ['mini timer', 'mini', 'timer window', 'picture in picture'],
      action: { type: 'open-mini-timer' },
    });
  }

  return {
    items,
    openSessionTask,
    isRunningSession,
    isPausedSession,
    memoTargets,
  };
}

function scoreCommandItem(
  item: CommandPaletteItem,
  normalizedQuery: string,
  tokens: readonly string[],
): number {
  const title = item.title.toLocaleLowerCase();
  const subtitle = (item.subtitle ?? '').toLocaleLowerCase();
  const keywords = item.keywords.map((keyword) => keyword.toLocaleLowerCase());
  const haystack = `${title} ${subtitle} ${keywords.join(' ')}`;

  for (const token of tokens) {
    if (!haystack.includes(token)) {
      return -1;
    }
  }

  if (title === normalizedQuery) return 100;
  if (title.startsWith(normalizedQuery)) return 80;
  if (title.includes(normalizedQuery)) return 60;
  if (keywords.some((keyword) => keyword === normalizedQuery)) return 50;
  if (keywords.some((keyword) => keyword.startsWith(normalizedQuery))) return 40;
  if (subtitle.includes(normalizedQuery)) return 30;
  return 10;
}

export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
): CommandPaletteItem[] {
  const normalized = query.trim().toLocaleLowerCase();
  if (!normalized) return [...items];

  const tokens = normalized.split(/\s+/).filter(Boolean);
  const scored: Array<{
    item: CommandPaletteItem;
    score: number;
    index: number;
  }> = [];

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const score = scoreCommandItem(item, normalized, tokens);
    if (score >= 0) {
      scored.push({ item, score, index });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  return scored.map((entry) => entry.item);
}

export function moveActiveIndex(
  currentIndex: number,
  delta: number,
  total: number,
): number {
  if (total <= 0) return -1;
  if (currentIndex < 0 || currentIndex >= total) {
    return delta >= 0 ? 0 : total - 1;
  }
  return (currentIndex + delta + total) % total;
}

export function groupCommandPaletteItems(
  items: readonly CommandPaletteItem[],
): Array<{ group: CommandGroup; items: CommandPaletteItem[] }> {
  const order: CommandGroup[] = ['session', 'plans', 'memo', 'navigation'];
  const grouped = new Map<CommandGroup, CommandPaletteItem[]>();

  for (const item of items) {
    const bucket = grouped.get(item.group);
    if (bucket) {
      bucket.push(item);
    } else {
      grouped.set(item.group, [item]);
    }
  }

  return order
    .map((group) => ({ group, items: grouped.get(group) ?? [] }))
    .filter((entry) => entry.items.length > 0);
}
