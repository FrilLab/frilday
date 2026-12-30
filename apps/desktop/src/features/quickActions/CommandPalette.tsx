import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarCheck,
  CalendarCog,
  CalendarDays,
  ClipboardCheck,
  Check,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  Search,
  Settings,
  StickyNote,
  X,
} from 'lucide-react';
import clsx from 'clsx';
import type { Tab } from '../../app/layout/HeaderTabs';
import { LocaleContext } from '../../i18n/context';
import type { Task, TaskDayState } from '../../shared/types';
import { Badge, Button, Dialog, Select, Textarea } from '../../shared/ui';
import type { ActiveTimerPhase } from '../timer/activeTimerModel';
import {
  buildCommandPaletteModel,
  createQuickMemoSession,
  filterCommandPaletteItems,
  groupCommandPaletteItems,
  moveActiveIndex,
  switchQuickMemoTarget,
  type CommandAction,
  type CommandConfirmation,
  type CommandGroup,
  type CommandPaletteItem,
  type QuickMemoSession,
} from './commandPaletteModel';
import {
  detectShortcutPlatform,
  isImeComposingEvent,
  isSubmitShortcutEvent,
  type ShortcutPlatform,
} from './shortcuts';
import { useCommandPaletteShortcut } from './useCommandPaletteShortcut';

export interface CommandPaletteProps {
  open: boolean;
  onOpen: () => void;
  shortcutEnabled: boolean;
  onClose: () => void;
  tab: Tab;
  onNavigate: (tab: Tab) => void;
  todayYmd: string;
  todayTasks: readonly Task[];
  displayTasks: readonly Task[];
  taskDayStates: ReadonlyMap<string, TaskDayState>;
  runningTaskId: string | null;
  openTimerTaskId: string | null;
  openSessionId: string | null;
  activeTimerPhase: ActiveTimerPhase;
  getMemoText: (taskId: string, date: string) => string;
  onSaveMemo: (input: { taskId: string; date: string; text: string }) => void | Promise<boolean>;
  onStartTimer: (task: Task, options?: { skipSwitchConfirm?: boolean }) => void;
  onPauseTimer: (task: Task) => void;
  onResumeTimer: (task: Task) => void;
  onFinishTimer: (task: Task) => void;
  onOpenMiniTimer: () => void;
  miniTimerAvailable: boolean;
  platform?: ShortcutPlatform;
}

type PaletteMode =
  | { kind: 'search' }
  | { kind: 'confirm'; confirmation: CommandConfirmation; action: CommandAction; sessionId: string | null }
  | ({ kind: 'memo' } & QuickMemoSession);

const GROUP_LABEL_KEYS: Record<CommandGroup, string> = {
  session: 'commandPalette.groups.session',
  plans: 'commandPalette.groups.plans',
  memo: 'commandPalette.groups.memo',
  navigation: 'commandPalette.groups.navigation',
};

function CommandIcon({ action }: { action: CommandAction }) {
  switch (action.type) {
    case 'pause-session':
      return <Pause size={15} aria-hidden="true" />;
    case 'resume-session':
      return <RotateCcw size={15} aria-hidden="true" />;
    case 'finish-session':
      return <Check size={15} aria-hidden="true" />;
    case 'start-plan':
      return <Play size={15} aria-hidden="true" />;
    case 'open-quick-memo':
      return <StickyNote size={15} aria-hidden="true" />;
    case 'open-mini-timer':
      return <PictureInPicture2 size={15} aria-hidden="true" />;
    case 'navigate':
      if (action.tab === 'today') {
        return <CalendarCheck size={15} aria-hidden="true" />;
      }
      if (action.tab === 'schedule') {
        return <CalendarDays size={15} aria-hidden="true" />;
      }
      if (action.tab === 'review') {
        return <ClipboardCheck size={15} aria-hidden="true" />;
      }
      if (action.tab === 'manage') {
        return <CalendarCog size={15} aria-hidden="true" />;
      }
      return <Settings size={15} aria-hidden="true" />;
  }
}

type DismissInterceptor = (back: boolean) => boolean;

interface CommandPaletteContentProps
  extends Omit<CommandPaletteProps, 'open' | 'onOpen' | 'shortcutEnabled'> {
  searchInputRef: RefObject<HTMLInputElement | null>;
  resolvedPlatform: ShortcutPlatform;
  interceptDismissRef: RefObject<DismissInterceptor | null>;
}

function CommandPaletteContent(props: CommandPaletteContentProps) {
  const {
    onClose,
    tab,
    onNavigate,
    todayYmd,
    todayTasks,
    displayTasks,
    taskDayStates,
    runningTaskId,
    openTimerTaskId,
    openSessionId,
    activeTimerPhase,
    getMemoText,
    onSaveMemo,
    onStartTimer,
    onPauseTimer,
    onResumeTimer,
    onFinishTimer,
    onOpenMiniTimer,
    miniTimerAvailable,
    searchInputRef,
    resolvedPlatform,
    interceptDismissRef,
  } = props;

  const { t } = useContext(LocaleContext);
  const listboxId = useId();
  const baseOptionId = useId();
  const memoSelectId = useId();
  const memoTextareaId = useId();
  const confirmDescriptionId = useId();

  const [mode, setMode] = useState<PaletteMode>({ kind: 'search' });
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [savingMemo, setSavingMemo] = useState(false);
  const [memoFailed, setMemoFailed] = useState(false);

  const canLeaveMemo = useCallback(() => {
    if (mode.kind !== 'memo') return true;
    if (savingMemo) return false;
    return mode.draft === getMemoText(mode.taskId, mode.date)
      || window.confirm(t('common.confirmDiscard'));
  }, [getMemoText, mode, savingMemo, t]);

  // Escape returns to the results. The backdrop, close button and keyboard
  // toggle dismiss the entire palette. All exits share the same draft guard.
  useLayoutEffect(() => {
    interceptDismissRef.current = (back) => {
      if (!canLeaveMemo()) return true;
      if (back && mode.kind !== 'search') {
        setMode({ kind: 'search' });
        return true;
      }
      return false;
    };
    return () => {
      interceptDismissRef.current = null;
    };
  }, [interceptDismissRef, mode.kind, canLeaveMemo]);

  const optionRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const cancelConfirmRef = useRef<HTMLButtonElement>(null);
  const memoTextareaRef = useRef<HTMLTextAreaElement>(null);
  const previousModeKindRef = useRef<PaletteMode['kind']>('search');

  const hasMemoForTask = useCallback(
    (taskId: string) => Boolean(getMemoText(taskId, todayYmd).trim()),
    [getMemoText, todayYmd],
  );

  const model = useMemo(
    () =>
      buildCommandPaletteModel({
        tab,
        todayTasks,
        displayTasks,
        taskDayStates,
        runningTaskId,
        openTimerTaskId,
        activeTimerPhase,
        miniTimerAvailable,
        hasMemoForTask,
        platform: resolvedPlatform,
        t,
      }),
    [
      tab,
      todayTasks,
      displayTasks,
      taskDayStates,
      runningTaskId,
      openTimerTaskId,
      activeTimerPhase,
      miniTimerAvailable,
      hasMemoForTask,
      resolvedPlatform,
      t,
    ],
  );

  const filteredItems = useMemo(
    () => filterCommandPaletteItems(model.items, query),
    [model.items, query],
  );

  const groupedItems = useMemo(
    () => groupCommandPaletteItems(filteredItems),
    [filteredItems],
  );

  const flatItems = useMemo(
    () => groupedItems.flatMap((group) => group.items),
    [groupedItems],
  );

  const activeIndex =
    flatItems.length === 0
      ? -1
      : Math.min(Math.max(selectedIndex, 0), flatItems.length - 1);
  const activeItem = activeIndex >= 0 ? flatItems[activeIndex] : null;
  const activeOptionId = activeItem
    ? `${baseOptionId}-${activeItem.id}`
    : undefined;

  useEffect(() => {
    const previousKind = previousModeKindRef.current;
    previousModeKindRef.current = mode.kind;

    if (mode.kind === 'confirm') {
      cancelConfirmRef.current?.focus();
    } else if (mode.kind === 'memo') {
      const textarea = memoTextareaRef.current;
      if (textarea) {
        textarea.focus();
        const end = textarea.value.length;
        textarea.setSelectionRange(end, end);
      }
    } else if (previousKind !== 'search') {
      searchInputRef.current?.focus();
    }
  }, [mode.kind, searchInputRef]);

  useEffect(() => {
    if (mode.kind !== 'search' || !activeItem) return;
    const node = optionRefs.current.get(activeItem.id);
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [activeItem, mode.kind]);

  const findTaskById = useCallback(
    (taskId: string): Task | null =>
      displayTasks.find((candidate) => candidate.id === taskId) ??
      todayTasks.find((candidate) => candidate.id === taskId) ??
      null,
    [displayTasks, todayTasks],
  );

  const runAction = useCallback(
    (action: CommandAction, confirmed: boolean) => {
      switch (action.type) {
        case 'navigate': {
          onNavigate(action.tab);
          onClose();
          return;
        }
        case 'pause-session': {
          const task = findTaskById(action.taskId);
          if (task) onPauseTimer(task);
          onClose();
          return;
        }
        case 'resume-session': {
          const task = findTaskById(action.taskId);
          if (task) {
            onResumeTimer(task);
            onNavigate('today');
          }
          onClose();
          return;
        }
        case 'finish-session': {
          const task = findTaskById(action.taskId);
          if (task) onFinishTimer(task);
          onClose();
          return;
        }
        case 'start-plan': {
          const task = findTaskById(action.taskId);
          if (task) {
            onStartTimer(task, { skipSwitchConfirm: confirmed });
            onNavigate('today');
          }
          onClose();
          return;
        }
        case 'open-quick-memo': {
          setMemoFailed(false);
          setMode({
            kind: 'memo',
            ...createQuickMemoSession({
              taskId: action.defaultTaskId,
              date: todayYmd,
              getMemoText,
            }),
          });
          return;
        }
        case 'open-mini-timer': {
          onOpenMiniTimer();
          onClose();
          return;
        }
      }
    },
    [
      findTaskById,
      getMemoText,
      onClose,
      onFinishTimer,
      onNavigate,
      onOpenMiniTimer,
      onPauseTimer,
      onResumeTimer,
      onStartTimer,
      setMode,
      todayYmd,
    ],
  );

  const selectItem = useCallback(
    (item: CommandPaletteItem) => {
      if (item.confirmation) {
        setMode({
          kind: 'confirm',
          confirmation: item.confirmation,
          action: item.action,
          sessionId: openSessionId,
        });
        return;
      }
      runAction(item.action, false);
    },
    [runAction, setMode, openSessionId],
  );

  const handleSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposingEvent(event.nativeEvent)) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setSelectedIndex(moveActiveIndex(activeIndex, 1, flatItems.length));
      return;
    }

    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setSelectedIndex(moveActiveIndex(activeIndex, -1, flatItems.length));
      return;
    }

    if (event.key === 'Enter' && activeItem) {
      event.preventDefault();
      selectItem(activeItem);
    }
  };

  if (mode.kind === 'confirm') {
    const { confirmation } = mode;
    const changed = mode.sessionId !== openSessionId;
    const isFinish = confirmation.kind === 'finish-session';
    const titleText = isFinish
      ? t('commandPalette.confirm.finishTitle')
      : t('commandPalette.confirm.switchTitle');
    const bodyText =
      confirmation.kind === 'finish-session'
        ? t('note.finishConfirm', { title: confirmation.taskTitle })
        : t('timer.switchConfirm', {
            current: confirmation.currentTaskTitle,
            next: confirmation.nextTaskTitle,
          });
    const confirmLabel = isFinish
      ? t('commandPalette.confirm.finishAction')
      : t('commandPalette.confirm.switchAction');

    return (
      <div
        className="space-y-4 p-4"
        role="group"
        aria-describedby={confirmDescriptionId}>
        <div className="flex items-start gap-3">
          <span
            className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning-fg)]"
            aria-hidden="true">
            <AlertTriangle size={16} />
          </span>
          <div className="min-w-0 space-y-1">
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              {titleText}
            </h3>
            <p
              id={confirmDescriptionId}
              className="whitespace-pre-line text-xs leading-relaxed text-[var(--text-secondary)]">
              {changed ? t('commandPalette.confirm.sessionChanged') : bodyText}
            </p>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button
            ref={cancelConfirmRef}
            variant="secondary"
            size="sm"
            onClick={() => setMode({ kind: 'search' })}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={changed}
            onClick={() => runAction(mode.action, true)}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    );
  }

  if (mode.kind === 'memo') {
    // Never transfer an open draft to a different plan when its target disappears.
    const selectedTask = findTaskById(mode.taskId);
    const memoTargets =
      selectedTask &&
      !model.memoTargets.some((target) => target.id === selectedTask.id)
        ? [selectedTask, ...model.memoTargets]
        : model.memoTargets;
    const backToActions = () => {
      if (canLeaveMemo()) setMode({ kind: 'search' });
    };
    const capturedDate = mode.date;
    const saveShortcutLabel =
      resolvedPlatform === 'macos' ? '⌘↵' : 'Ctrl+Enter';

    const saveMemoAndClose = async () => {
      if (!selectedTask || savingMemo) return;
      setSavingMemo(true);
      try {
        const saved = await onSaveMemo({
          taskId: mode.taskId,
          date: capturedDate,
          text: mode.draft,
        });
        setMemoFailed(saved === false);
        if (saved !== false) onClose();
      } finally {
        setSavingMemo(false);
      }
    };

    return (
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <Button
              variant="ghost"
              size="xs"
              onClick={backToActions}
              aria-label={t('commandPalette.backToCommands')}>
              <ArrowLeft size={13} aria-hidden="true" />
              {t('commandPalette.back')}
            </Button>
            <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
              {t('commandPalette.memo.title')}
            </span>
          </div>
          <span className="shrink-0 tabular-nums text-[11px] text-[var(--text-muted)]">
            {capturedDate}
          </span>
        </div>

        {selectedTask && memoTargets.length > 1 ? (
          <div className="space-y-1">
            <label
              htmlFor={memoSelectId}
              className="block text-xs font-medium text-[var(--text-secondary)]">
              {t('commandPalette.memo.targetLabel')}
            </label>
            <Select
              id={memoSelectId}
              value={mode.taskId}
              disabled={savingMemo}
              onChange={(event) => {
                const nextTaskId = event.target.value;
                if (nextTaskId === mode.taskId || !canLeaveMemo()) return;
                setMemoFailed(false);
                setMode({
                  kind: 'memo',
                  ...switchQuickMemoTarget(mode, nextTaskId, getMemoText),
                });
              }}>
              {memoTargets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.title}
                </option>
              ))}
            </Select>
          </div>
        ) : (
          selectedTask && (
            <p className="text-xs text-[var(--text-secondary)]">
              {selectedTask.title}
            </p>
          )
        )}

        <div className="space-y-1">
          <label
            htmlFor={memoTextareaId}
            className="block text-xs font-medium text-[var(--text-secondary)]">
            {t('task.memo')}
          </label>
          <Textarea
            ref={memoTextareaRef}
            id={memoTextareaId}
            rows={3}
            value={mode.draft}
            readOnly={savingMemo}
            placeholder={t('task.memoPlaceholder')}
            onChange={(event) =>
              setMode({
                ...mode,
                draft: event.target.value,
              })
            }
            onKeyDown={(event) => {
              if (isSubmitShortcutEvent(event.nativeEvent, resolvedPlatform)) {
                event.preventDefault();
                saveMemoAndClose();
              }
            }}
            className="text-sm"
          />
          <p className="text-[11px] text-[var(--text-muted)]">
            {t('commandPalette.memo.hint', { shortcut: saveShortcutLabel })}
          </p>
          {(memoFailed || !selectedTask) && <p role="alert" className="text-xs text-[var(--status-danger-fg)]">{t('error.saveMemo')}</p>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-3">
          <Button
            variant="ghost"
            size="sm"
            onClick={backToActions}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="primary"
            size="sm"
            disabled={!selectedTask || savingMemo}
            onClick={saveMemoAndClose}>
            {t('common.save')}
          </Button>
        </div>
      </div>
    );
  }

  let runningFlatIndex = 0;

  return (
    <div className="flex min-h-0 flex-col">
      {/* Search combobox */}
      <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <Search
          size={15}
          className="shrink-0 text-[var(--text-muted)]"
          aria-hidden="true"
        />
        <input
          ref={searchInputRef}
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          aria-label={t('commandPalette.searchLabel')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelectedIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
          placeholder={t('commandPalette.searchPlaceholder')}
          spellCheck={false}
          autoComplete="off"
          className="min-w-0 flex-1 bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
        />
        {query.length > 0 && (
          <button
            type="button"
            onClick={() => {
              setQuery('');
              setSelectedIndex(0);
              searchInputRef.current?.focus();
            }}
            aria-label={t('task.clearSearch')}
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-[var(--text-muted)] transition-colors motion-reduce:transition-none hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]">
            <X size={13} aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Paused-session policy hint so users know why starting another Plan is withheld */}
      {model.isPausedSession && model.openSessionTask && (
        <div className="border-b border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3.5 py-2 text-[11px] text-[var(--text-secondary)]">
          {t('timer.pausedSwitchBlocked', {
            current: model.openSessionTask.title,
          })}
        </div>
      )}

      {/* Command results listbox */}
      <div
        id={listboxId}
        role="listbox"
        aria-label={t('commandPalette.resultsLabel')}
        className="scroll-region max-h-80 overflow-y-auto p-1.5">
        {groupedItems.length === 0 ? (
          <div className="px-3 py-8 text-center text-xs text-[var(--text-muted)]">
            {t('commandPalette.empty')}
          </div>
        ) : (
          groupedItems.map(({ group, items }) => {
            const groupLabelId = `${listboxId}-group-${group}`;
            return (
              <div
                key={group}
                role="group"
                aria-labelledby={groupLabelId}
                className="mb-1.5 last:mb-0">
                <div
                  id={groupLabelId}
                  className="px-2.5 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                  {t(GROUP_LABEL_KEYS[group])}
                </div>
                <div className="space-y-0.5">
                  {items.map((item) => {
                    const itemIndex = runningFlatIndex;
                    runningFlatIndex += 1;
                    const isSelected = itemIndex === activeIndex;
                    const optionId = `${baseOptionId}-${item.id}`;

                    return (
                      <button
                        key={item.id}
                        ref={(node) => {
                          if (node) {
                            optionRefs.current.set(item.id, node);
                          } else {
                            optionRefs.current.delete(item.id);
                          }
                        }}
                        id={optionId}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        tabIndex={-1}
                        onMouseEnter={() => setSelectedIndex(itemIndex)}
                        onMouseDown={(event) => {
                          // Prevent stealing focus from combobox before click runs
                          event.preventDefault();
                        }}
                        onClick={() => selectItem(item)}
                        className={clsx(
                          'flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-sm transition-colors motion-reduce:transition-none',
                          isSelected
                            ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
                        )}>
                        <span className="flex min-w-0 flex-1 items-center gap-2.5">
                          <span
                            className={clsx(
                              'shrink-0',
                              isSelected
                                ? 'text-[var(--text-primary)]'
                                : 'text-[var(--text-muted)]',
                            )}>
                            <CommandIcon action={item.action} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium text-[var(--text-primary)]">
                              {item.title}
                            </span>
                            {item.subtitle && (
                              <span className="block truncate tabular-nums text-[11px] text-[var(--text-muted)]">
                                {item.subtitle}
                              </span>
                            )}
                          </span>
                        </span>

                        <span className="flex shrink-0 items-center gap-1.5">
                          {item.badge && (
                            <Badge tone={item.badgeTone ?? 'neutral'}>
                              {item.badge}
                            </Badge>
                          )}
                          {item.shortcutHint && (
                            <kbd className="rounded border border-[var(--border-default)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-secondary)]">
                              {item.shortcutHint}
                            </kbd>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Screen-reader live result summary + compact keyboard affordance footer */}
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true">
        {flatItems.length === 0
          ? t('commandPalette.empty')
          : t('commandPalette.resultsCount', { count: flatItems.length })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] bg-[var(--surface-subtle)] px-3.5 py-2 text-[11px] text-[var(--text-muted)]">
        <span className="flex items-center gap-3">
          <span>{t('commandPalette.hints.navigate')}</span>
          <span>{t('commandPalette.hints.select')}</span>
          <span>{t('commandPalette.hints.close')}</span>
        </span>
      </div>
    </div>
  );
}

export function CommandPalette(props: CommandPaletteProps) {
  const { open, onOpen, onClose, shortcutEnabled, platform, ...rest } = props;
  const { t } = useContext(LocaleContext);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const interceptDismissRef = useRef<DismissInterceptor | null>(null);
  const resolvedPlatform = useMemo(
    () => platform ?? detectShortcutPlatform(),
    [platform],
  );

  const requestClose = useCallback(() => {
    if (!interceptDismissRef.current?.(false)) onClose();
  }, [onClose]);

  useCommandPaletteShortcut({
    enabled: shortcutEnabled,
    isOpen: open,
    onOpen,
    onClose: requestClose,
    platform: resolvedPlatform,
  });

  const handleEscapeKeyDown = useCallback((event: KeyboardEvent) => {
    if (interceptDismissRef.current?.(true)) {
      event.preventDefault();
    }
  }, []);

  return (
    <Dialog
      open={open}
      onClose={requestClose}
      title={t('commandPalette.title')}
      closeLabel={t('common.close')}
      maxWidthClassName="max-w-lg"
      bodyClassName="!p-0 overflow-x-hidden"
      initialFocusRef={searchInputRef}
      onEscapeKeyDown={handleEscapeKeyDown}>
      {open && (
        <CommandPaletteContent
          {...rest}
          onClose={onClose}
          searchInputRef={searchInputRef}
          resolvedPlatform={resolvedPlatform}
          interceptDismissRef={interceptDismissRef}
        />
      )}
    </Dialog>
  );
}
