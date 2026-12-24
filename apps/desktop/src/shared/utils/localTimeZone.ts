export type LocalTimeZone = {
  id: string | null;
  offsets: Array<{ fromUnixSeconds: number; offsetMinutes: number }>;
};

const DAY = 86_400;

function localDay(ymd: string, addDays: number): number {
  const [year, month, day] = ymd.split('-').map(Number);
  return Math.floor(new Date(year, month - 1, day + addDays).getTime() / 1000);
}

/**
 * The device's UTC offsets around an import window, for the Rust importers,
 * which carry no time zone database. Clock changes are located to the second,
 * so events on both sides keep their local time.
 */
export function localTimeZone(
  startYmd: string,
  endYmd: string,
  offsetAt = (unixSeconds: number) =>
    -new Date(unixSeconds * 1000).getTimezoneOffset(),
): LocalTimeZone {
  const start = localDay(startYmd, -3);
  // A provider may read somewhat past the requested end; see CURSOR_SLACK_DAYS.
  const end = localDay(endYmd, 35);
  const offsets = [{ fromUnixSeconds: start, offsetMinutes: offsetAt(start) }];
  for (let day = start; day < end; day += DAY) {
    const before = offsetAt(day);
    const after = offsetAt(day + DAY);
    if (before === after) continue;
    let low = day;
    let high = day + DAY;
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (offsetAt(middle) === before) low = middle;
      else high = middle;
    }
    offsets.push({ fromUnixSeconds: high, offsetMinutes: after });
  }
  return { id: Intl.DateTimeFormat().resolvedOptions().timeZone || null, offsets };
}
