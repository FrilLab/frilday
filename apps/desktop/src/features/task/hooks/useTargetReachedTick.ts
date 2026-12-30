import { useEffect, useEffectEvent, useRef } from 'react';
import { useFrilDayStore } from '../../../app/store/useFrilDayStore';
import { getNotifier } from '../../../app/di/notifierDI';
import { useLocale } from '../../../i18n/useLocale';
import { claimTimerTargetNotification } from '../../../infrastructure/storage';
import {
  platformNotifications,
  platformRuntime,
  platformSettings,
} from '../../../infrastructure/platform';

const TIMER_DONE_NOTIFY_KEY = 'settings.notifications.timerDone';

// Target feedback is a polling fallback for backgrounded/sleeping windows. It
// observes durable timestamps; it never changes session or completion state.
export function useTargetReachedTick() {
  // Use the current language without cancelling an in-flight notification.
  const t = useEffectEvent(useLocale().t);
  const hasRunningSession = useFrilDayStore((state) =>
    state.timeEntries.some(
      (timeEntry) =>
        timeEntry.endedAt == null && timeEntry.activeStartedAt != null,
    ),
  );
  const notifiedSessionIds = useRef(new Set<string>());
  const inFlight = useRef(false);

  useEffect(() => {
    if (!hasRunningSession) return;

    let active = true;

    const check = async () => {
      if (!active || inFlight.current) return;
      if (platformRuntime.isWebClient() && document.hidden) return;
      inFlight.current = true;

      try {
        const reachedTasks = await useFrilDayStore
          .getState()
          .checkTargetReached();

        for (const reachedTask of reachedTasks) {
          if (!active || notifiedSessionIds.current.has(reachedTask.sessionId)) {
            continue;
          }

          // Only remember a completed storage claim. A connection lost during
          // sleep can recover on the next tick without duplicating delivery.
          let firstNotification: boolean;
          try {
            firstNotification = await claimTimerTargetNotification(
              reachedTask.sessionId,
              Date.now(),
            );
          } catch {
            continue;
          }
          notifiedSessionIds.current.add(reachedTask.sessionId);
          if (!firstNotification || !active) continue;

          getNotifier().notify({
            level: 'warning',
            message: t('notify.targetReached.body', {
              task: reachedTask.title,
            }),
          });

          try {
            const notifyEnabled = await platformSettings.get<boolean>(
              TIMER_DONE_NOTIFY_KEY,
              true,
            );
            if (!notifyEnabled || !active) continue;

            await platformNotifications.sendTimerDone({
              title: t('reminder.notificationTitle'),
              body: t('reminder.timerTargetReached'),
            });
          } catch {
            // Native permission and delivery failures must not affect tracking.
          }
        }
      } finally {
        inFlight.current = false;
      }
    };

    const onVisibility = () => {
      if (!document.hidden) void check();
    };
    document.addEventListener('visibilitychange', onVisibility);
    void check();
    const id = window.setInterval(() => void check(), 1000);

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(id);
    };
  }, [hasRunningSession]);
}
