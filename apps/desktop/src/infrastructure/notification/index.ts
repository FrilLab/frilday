import { isTauri } from '../tauri/runtime';

export type NotifyPermission = 'granted' | 'denied' | 'prompt' | 'unsupported';

export async function getNotifyPermission(): Promise<NotifyPermission> {
  try {
    if (isTauri()) {
      const notification = await import('@tauri-apps/plugin-notification');
      return (await notification.isPermissionGranted()) ? 'granted' : 'prompt';
    }
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    if (Notification.permission === 'granted' || Notification.permission === 'denied') {
      return Notification.permission;
    }
    return 'prompt';
  } catch {
    return 'unsupported';
  }
}

export async function requestNotifyPermission(): Promise<NotifyPermission> {
  try {
    if (isTauri()) {
      const notification = await import('@tauri-apps/plugin-notification');
      const result = await notification.requestPermission();
      if (result === 'granted' || result === 'denied') return result;
      if (result === 'default') return 'prompt';
      return 'unsupported';
    }

    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }

    const result = await Notification.requestPermission();
    if (result === 'granted' || result === 'denied' || result === 'default') {
      return result === 'default' ? 'prompt' : result;
    }
    return 'unsupported';
  } catch {
    return 'unsupported';
  }
}

export async function sendTimerDoneNotification(payload: {
  title: string;
  body: string;
}): Promise<boolean> {
  if (isTauri()) {
    const notification = await import('@tauri-apps/plugin-notification');
    await notification.sendNotification({
      title: payload.title,
      body: payload.body,
    });
    return true;
  }

  if (typeof window === 'undefined' || !('Notification' in window)) return false;
  if (Notification.permission !== 'granted') return false;

  // An installed iPhone app may only notify through its service worker.
  const registration = await navigator.serviceWorker?.getRegistration();
  if (registration) {
    await registration.showNotification(payload.title, {
      body: payload.body,
      icon: './icon-192.png',
    });
    return true;
  }
  new Notification(payload.title, { body: payload.body });
  return true;
}
