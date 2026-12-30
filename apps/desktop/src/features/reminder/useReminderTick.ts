import { useEffect, useEffectEvent, useRef } from 'react';
import { platformNotifications, platformRuntime } from '../../infrastructure/platform';
import { completeReminderNotification, reconcileTodayReminders } from '../../infrastructure/storage';
import { useLocale } from '../../i18n/useLocale';
import { hasBackend } from '../../infrastructure/backend';

function localDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function useReminderTick(): void {
  // A language change must not abandon a reminder already claimed in storage.
  const t = useEffectEvent(useLocale().t);
  const inFlight = useRef(false);

  useEffect(() => {
    if (!hasBackend()) return;
    let active = true;

    const check = async () => {
      if (!active || inFlight.current) return;
      if (platformRuntime.isWebClient() && document.hidden) return;
      inFlight.current = true;
      const now = new Date();
      const nowMillis = now.getTime();
      const date = localDate(now);
      const minuteOfDay = now.getHours() * 60 + now.getMinutes();
      try {
        const due = await reconcileTodayReminders(date, nowMillis, minuteOfDay);
        for (const reminder of due) {
          if (!active || !reminder.shouldNotify) continue;
          const permission = await platformNotifications.getPermission();
          if (permission !== 'granted' && permission !== 'system') {
            try {
              await completeReminderNotification(
                reminder.schedule.id,
                reminder.occurrence.date,
                false,
                reminder.delayed,
                Date.now(),
              );
            } catch (error) {
              console.error('Failed to record denied reminder permission', error);
            }
            continue;
          }

          try {
            const dispatched = await platformNotifications.sendTimerDone({
              title: t('reminder.notificationTitle'),
              body: reminder.delayed
                ? t('reminder.delayedNotification')
                : t('reminder.genericNotification'),
            });
            if (!dispatched) throw new Error('Notification dispatch was not available');
          } catch (error) {
            // Leave the claim uncompleted so reconciliation records a missed attempt.
            console.error('Local reminder notification dispatch failed', error);
            continue;
          }

          try {
            await completeReminderNotification(
              reminder.schedule.id,
              reminder.occurrence.date,
              true,
              reminder.delayed,
              Date.now(),
            );
          } catch (error) {
            console.error('Failed to record local reminder delivery', error);
          }
        }
      } catch (error) {
        console.error('Local reminder reconciliation failed', error);
      } finally {
        inFlight.current = false;
      }
    };

    // Let a discarded mount clean up before making a durable claim.
    queueMicrotask(() => void check());
    const interval = window.setInterval(() => void check(), 15_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      active = false;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
}
