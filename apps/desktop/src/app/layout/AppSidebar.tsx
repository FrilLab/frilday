import { useContext } from 'react';
import {
  CalendarCheck,
  CalendarCog,
  CalendarDays,
  Settings,
} from 'lucide-react';
import clsx from 'clsx';
import { LocaleContext } from '../../i18n/context';

export type Tab = 'today' | 'manage' | 'schedule' | 'settings';

interface NavItem {
  id: Tab;
  labelKey: string;
  icon: typeof CalendarCheck;
}

const BRAND_WORDMARK_SRC = `${import.meta.env?.BASE_URL ?? './'}frilday.svg`;

const PRIMARY_NAV: readonly NavItem[] = [
  { id: 'today', labelKey: 'common.today', icon: CalendarCheck },
  { id: 'schedule', labelKey: 'common.schedule', icon: CalendarDays },
  { id: 'manage', labelKey: 'common.manage', icon: CalendarCog },
];

export function AppSidebar(props: {
  tab: Tab;
  onChange: (tab: Tab) => void;
  hasRunningSession?: boolean;
  hasPausedSession?: boolean;
}) {
  const { t } = useContext(LocaleContext);
  const { tab, onChange, hasRunningSession, hasPausedSession } = props;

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
      aria-label="Primary navigation"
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
        <div className="space-y-1">{PRIMARY_NAV.map(renderButton)}</div>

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
