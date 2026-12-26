/** Whole minutes as people read them: 45m, 1h, 1h 27m. */
export function formatDuration(
  minutes: number,
  t: (key: string) => string,
): string {
  const value = Math.max(0, Math.floor(minutes || 0));
  const hours = Math.floor(value / 60);
  const remainder = value % 60;

  if (hours === 0) return `${remainder}${t('time.minuteShort')}`;
  if (remainder === 0) return `${hours}${t('time.hourShort')}`;
  return `${hours}${t('time.hourShort')} ${remainder}${t('time.minuteShort')}`;
}
