import { hasBackend, isWebClient } from '../backend';
import { appDb } from '../tauri/db';
import { isTauri } from '../tauri/runtime';
import { getSetting, setDesktopSettingIfMissing, setSetting } from '../tauri/store';
import {
  requestNotifyPermission,
  getNotifyPermission,
  sendTimerDoneNotification,
  type NotifyPermission,
} from '../notification';
import { message } from '../../i18n/current';

function formatError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return message('error.unknown');
  }
}

export const platformRuntime = {
  isNativeDesktop(): boolean {
    return isTauri();
  },
  isWebClient,
};

export const platformSettings = {
  get: getSetting,
  set: setSetting,
  setOnDesktopIfMissing: setDesktopSettingIfMissing,
};

export const platformNotifications = {
  getPermission: getNotifyPermission,
  requestPermission: requestNotifyPermission,
  sendTimerDone: sendTimerDoneNotification,
};

export async function initializePlatform(): Promise<string | null> {
  if (!hasBackend()) {
    return null;
  }

  try {
    await appDb.init();
    return null;
  } catch (error) {
    console.error('App DB initialization failed', error);
    return `${message('error.database')} ${formatError(error)}`;
  }
}

export type { NotifyPermission };
