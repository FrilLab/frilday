import { CalendarDays } from 'lucide-react';
import { useContext } from 'react';
import type { PlanSource } from '../../../shared/types';
import { LocaleContext } from '../../../i18n/context';
import { Badge } from '../../../shared/ui';

export function PlanSourceBadge(props: {
  source?: PlanSource;
  unavailable?: boolean;
}) {
  const { t } = useContext(LocaleContext);
  if (props.source?.kind !== 'externalCalendar') return null;

  const label = props.unavailable
    ? t('plan.source.googleCalendarUnavailable')
    : t('plan.source.googleCalendar');

  return (
    <Badge
      tone={props.unavailable ? 'warning' : 'info'}
      title={label}
      aria-label={label}>
      <CalendarDays size={11} aria-hidden="true" />
      <span className="truncate max-w-36">{label}</span>
    </Badge>
  );
}
