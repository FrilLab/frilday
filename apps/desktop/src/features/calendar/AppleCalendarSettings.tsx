import { useContext } from 'react';
import { LocaleContext } from '../../i18n/context';
import type { LinkedCalendarState } from '../../infrastructure/tauri/calendarProvider';
import {
  CalendarProviderSettings,
  type CalendarProviderActions,
} from './CalendarProviderSettings';

/** Permissions only System Settings can change. */
const GUIDANCE = ['denied', 'restricted', 'writeOnly'];

export function AppleCalendarSettings(props: {
  actions: CalendarProviderActions<LinkedCalendarState>;
}) {
  const { t } = useContext(LocaleContext);
  return (
    <CalendarProviderSettings
      actions={props.actions}
      messages="settings.appleCalendar"
      renderStatus={({ permission }) =>
        permission &&
        GUIDANCE.includes(permission) && (
          <p className="rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-3 py-2 text-xs text-[var(--status-warning-fg)]">
            {t(`settings.appleCalendar.${permission}`)}
          </p>
        )
      }
    />
  );
}
