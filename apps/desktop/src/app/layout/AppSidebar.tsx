import { useContext, useMemo } from 'react';
import {
  CalendarCheck,
  CalendarCog,
  CalendarDays,
  ClipboardCheck,
  Search,
  Settings,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../i18n/context';
import {
  detectShortcutPlatform,
  getCommandPaletteShortcutLabel,
  type ShortcutPlatform,
} from '../../features/quickActions/shortcuts';

export type Tab = 'today' | 'manage' | 'schedule' | 'review' | 'settings';

interface NavItem {
  id: Tab;
  labelKey: string;
  icon: typeof CalendarCheck;
}

const BRAND_WORDMARK_SRC = `${import.meta.env?.BASE_URL ?? './'}frilday.svg`;

const PRIMARY_NAV: readonly NavItem[] = [
  { id: 'today', labelKey: 'common.today', icon: CalendarCheck },
  { id: 'schedule', labelKey: 'common.schedule', icon: CalendarDays },
  { id: 'review', labelKey: 'common.review', icon: ClipboardCheck },
  { id: 'manage', labelKey: 'common.manage', icon: CalendarCog },
];

export function AppSidebar(props: {
  tab: Tab;
  onChange: (tab: Tab) => void;
  hasRunningSession?: boolean;
  hasPausedSession?: boolean;
  onOpenCommandPalette?: () => void;
  platform?: ShortcutPlatform;
}) {
  const { t } = useContext(LocaleContext);
  const {
    tab,
    onChange,
    hasRunningSession,
    hasPausedSession,
    onOpenCommandPalette,
    platform,
  } = props;
  const resolvedPlatform = useMemo(
    () => platform ?? detectShortcutPlatform(),
    [platform],
  );
  const paletteShortcut = getCommandPaletteShortcutLabel(resolvedPlatform);

  const renderButton = (item: NavItem) => {
    const Icon = item.icon;
    const active = tab === item.id;
    const label = t(item.labelKey);
    const showSessionDot =
      item.id === 'today' && (hasRunningSession || hasPausedSession);

    return (
      <button
        key={item.id}
        type="button"
        data-nav-tab={item.id}
        onClick={() => onChange(item.id)}
        aria-current={active ? 'page' : undefined}
        aria-label={label}
        title={label}
        className={clsx(
          'relative flex h-9 w-full items-center justify-center rounded-md px-2 text-sm font-medium transition-colors min-[960px]:justify-start min-[960px]:gap-2.5 min-[960px]:px-2.5',
          active
            ? 'bg-[var(--surface-active)] text-[var(--text-primary)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)]',
        )}>
        <Icon size={17} className="shrink-0" aria-hidden="true" />
        <span className="hidden truncate min-[960px]:inline">{label}</span>
        {showSessionDot && (
          <span
            className={clsx(
              'absolute top-1.5 right-1.5 size-2 rounded-full min-[960px]:static min-[960px]:ml-auto',
              hasRunningSession
                ? 'bg-[var(--accent-progress)]'
                : 'bg-[var(--status-warning-bar)]',
            )}
            aria-label={
              hasRunningSession ? t('timer.running') : t('timer.paused')
            }
          />
        )}
      </button>
    );
  };

  return (
    <aside
      aria-label={t('common.primaryNavigation')}
      className="flex h-full w-14 shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--surface-shell)] select-none min-[960px]:w-48">
      <div className="hidden h-12 shrink-0 items-center overflow-hidden border-b border-[var(--border-subtle)] px-3.5 min-[960px]:flex">
        <img
          src={BRAND_WORDMARK_SRC}
          alt="FrilDay"
          width={310}
          height={100}
          draggable={false}
          decoding="async"
          className="block h-7 w-auto max-w-full shrink-0 object-contain"
        />
      </div>

      <nav className="flex min-h-0 flex-1 flex-col justify-between p-2">
        <div className="space-y-1">
          {onOpenCommandPalette && (
            <button
              type="button"
              data-command-palette-trigger="true"
              onClick={onOpenCommandPalette}
              aria-label={`${t('commandPalette.trigger')} (${paletteShortcut})`}
              title={`${t('commandPalette.trigger')} (${paletteShortcut})`}
              className="mb-2 flex h-8 w-full items-center justify-center rounded-md border border-[var(--border-default)] bg-[var(--surface-base)] px-2 text-xs font-medium text-[var(--text-secondary)] transition-colors motion-reduce:transition-none hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--text-primary)] min-[960px]:justify-between min-[960px]:px-2.5">
              <span className="flex min-w-0 items-center gap-2">
                <Search size={14} className="shrink-0" aria-hidden="true" />
                <span className="hidden truncate min-[960px]:inline">
                  {t('commandPalette.trigger')}
                </span>
              </span>
              <kbd className="hidden shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--surface-muted)] px-1 py-0.5 font-mono text-[10px] text-[var(--text-muted)] min-[960px]:inline">
                {paletteShortcut}
              </kbd>
            </button>
          )}
          {PRIMARY_NAV.map(renderButton)}
        </div>

        <div className="border-t border-[var(--border-subtle)] pt-2">
          {renderButton({
            id: 'settings',
            labelKey: 'common.settings',
            icon: Settings,
          })}
        </div>
      </nav>
    </aside>
  );
}
