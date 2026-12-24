import { toYmd } from './date';

const PAST_DAYS = 90;
const FUTURE_DAYS = 365;

/** Inclusive dates every calendar import reads unless the person changes them. */
export function defaultCalendarWindow(now = new Date()): {
  startYmd: string;
  endYmd: string;
} {
  const start = new Date(now);
  const end = new Date(now);
  start.setDate(start.getDate() - PAST_DAYS);
  end.setDate(end.getDate() + FUTURE_DAYS);
  return { startYmd: toYmd(start), endYmd: toYmd(end) };
}
