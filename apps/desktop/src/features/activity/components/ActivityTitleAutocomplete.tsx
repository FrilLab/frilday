import {
  useContext,
  useId,
  useMemo,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import clsx from 'clsx';
import { LocaleContext } from '../../../i18n/context';
import {
  rankActivitySuggestions,
  type ActivitySuggestion,
} from '../../../domain/activity/activityAutocomplete';

export interface ActivityTitleAutocompleteProps {
  id?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (nextValue: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  maxLength?: number;
  autoFocus?: boolean;
  suggestions: readonly ActivitySuggestion[];
  excludeRoutineId?: string | null;
  /** Allow explicitly linking a selected Routine suggestion (e.g. one-off plan creation). */
  allowRoutineLink?: boolean;
  onSelectSuggestion: (
    suggestion: ActivitySuggestion,
    options: { linkToRoutine: boolean },
  ) => void;
}

export function ActivityTitleAutocomplete(
  props: ActivityTitleAutocompleteProps,
) {
  const { t } = useContext(LocaleContext);
  const {
    id,
    inputRef,
    value,
    onChange,
    onBlur,
    placeholder,
    maxLength = 80,
    autoFocus,
    suggestions,
    excludeRoutineId,
    allowRoutineLink = false,
    onSelectSuggestion,
  } = props;

  const listboxId = useId();
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const ranked = useMemo(
    () =>
      rankActivitySuggestions(suggestions, value, {
        excludeRoutineId,
        limit: 7,
      }),
    [suggestions, value, excludeRoutineId],
  );

  const isMenuVisible = open && ranked.length > 0;
  const boundedIndex =
    isMenuVisible && activeIndex >= 0 && activeIndex < ranked.length
      ? activeIndex
      : -1;

  const pick = (suggestion: ActivitySuggestion, linkToRoutine: boolean) => {
    onSelectSuggestion(suggestion, { linkToRoutine });
    setOpen(false);
    setActiveIndex(-1);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;

    if (event.key === 'ArrowDown') {
      if (ranked.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev + 1) % ranked.length);
      return;
    }

    if (event.key === 'ArrowUp') {
      if (ranked.length === 0) return;
      event.preventDefault();
      setOpen(true);
      setActiveIndex((prev) => (prev <= 0 ? ranked.length - 1 : prev - 1));
      return;
    }

    if (event.key === 'Escape' && isMenuVisible) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      setActiveIndex(-1);
      return;
    }

    if (event.key === 'Enter' && isMenuVisible && boundedIndex >= 0) {
      const selected = ranked[boundedIndex];
      if (selected) {
        event.preventDefault();
        pick(selected, allowRoutineLink && selected.kind === 'routine');
      }
      return;
    }

    if (event.key === 'Tab' && isMenuVisible) {
      setOpen(false);
      setActiveIndex(-1);
    }
  };

  const formatDurationTag = (minutes: number | null) =>
    minutes == null
      ? t('task.noTargetShort')
      : `${minutes}${t('time.minuteShort')}`;

  return (
    <div className="relative">
      <input
        ref={inputRef}
        id={id}
        type="text"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={isMenuVisible}
        aria-controls={isMenuVisible ? listboxId : undefined}
        aria-activedescendant={
          isMenuVisible && boundedIndex >= 0
            ? `${listboxId}-opt-${boundedIndex}`
            : undefined
        }
        autoComplete="off"
        autoFocus={autoFocus}
        maxLength={maxLength}
        value={value}
        placeholder={placeholder}
        // Not on focus: dialogs focus this first, and the list covers the next fields.
        onClick={() => setOpen(true)}
        onBlur={() => {
          setOpen(false);
          setActiveIndex(-1);
          onBlur?.();
        }}
        onChange={(event) => {
          onChange(event.target.value);
          setOpen(true);
          setActiveIndex(-1);
        }}
        onKeyDown={handleKeyDown}
        className="h-9 w-full rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] transition-colors hover:border-[var(--border-strong)] focus:border-[var(--border-strong)] focus:outline-none disabled:opacity-50"
      />

      {isMenuVisible && (
        <ul
          id={listboxId}
          role="listbox"
          aria-label={t('autocomplete.suggestionsLabel')}
          className="scroll-region absolute right-0 left-0 z-30 mt-1 max-h-56 overflow-y-auto rounded-md border border-[var(--border-default)] bg-[var(--surface-elevated)] py-1 shadow-sm">
          {ranked.map((item, index) => {
            const active = index === boundedIndex;
            const daysText =
              item.kind === 'routine' &&
              item.hasDuplicateRoutineTitle &&
              item.daysOfWeek &&
              item.daysOfWeek.length > 0
                ? item.daysOfWeek.map((day) => t(`time.day.${day}`)).join(', ')
                : null;

            return (
              <li
                key={item.id}
                id={`${listboxId}-opt-${index}`}
                role="option"
                aria-selected={active}
                onMouseDown={(event) => {
                  // Prevent input blur before selection fires.
                  event.preventDefault();
                }}
                onMouseEnter={() => setActiveIndex(index)}
                className={clsx(
                  'flex items-center justify-between gap-2 px-2.5 py-1.5 text-xs transition-colors motion-reduce:transition-none',
                  active
                    ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
                    : 'text-[var(--text-primary)] hover:bg-[var(--surface-hover)]',
                )}>
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() =>
                    pick(item, allowRoutineLink && item.kind === 'routine')
                  }
                  className="flex min-w-0 flex-1 flex-col justify-center text-left">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium">{item.title}</span>
                    <span className="shrink-0 text-[10px] text-[var(--text-muted)]">
                      {item.kind === 'routine'
                        ? item.isArchived
                          ? t('common.archived')
                          : t('schedule.routine')
                        : t('autocomplete.recent')}
                    </span>
                  </span>
                  {daysText && (
                    <span className="truncate text-[10px] text-[var(--text-muted)]">
                      {daysText}
                    </span>
                  )}
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                  <span className="tabular-nums text-[11px] text-[var(--text-secondary)]">
                    {formatDurationTag(item.durationMinutes)}
                  </span>
                  {allowRoutineLink && item.kind === 'routine' && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(event) => {
                        event.stopPropagation();
                        pick(item, false);
                      }}
                      title={t('autocomplete.reuseTitleOnlyHint')}
                      className="rounded border border-[var(--border-default)] bg-[var(--surface-base)] px-1.5 py-0.5 text-[10px] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]">
                      {t('autocomplete.titleOnly')}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
