import { create } from 'zustand';
import { invokeBackend } from '../infrastructure/backend';
import { platformSettings } from '../infrastructure/platform';
import { publishToast } from '../infrastructure/notification/ToastBus';
import { message } from '../i18n/current';
import { beforeRestart, hasPendingChanges, PendingChanges } from './restart';
import { flushPendingWrites, useFrilDayStore } from './store/useFrilDayStore';

const preference = 'settings.desktop.checkForUpdates';
type Status = 'idle' | 'checking' | 'current' | 'downloading' | 'installing' | 'active' | 'pending' | 'backup' | 'failed';

export const useDesktopUpdates = create(() => ({
  enabled: false,
  automatic: false,
  saving: false,
  status: 'idle' as Status,
  version: null as string | null,
}));
const { getState, setState } = useDesktopUpdates;

let initialized = false;

export async function initializeUpdates() {
  if (initialized) return;
  initialized = true;
  try {
    if (!(await invokeBackend<boolean>('desktop_updates_enabled'))) return;
    const automatic = (await platformSettings.get(preference, false)) === true;
    setState({ enabled: true, automatic });
    if (automatic) await checkUpdates(true);
  } catch {
    // Update availability must never interfere with local startup.
  }
}

export async function setAutomatic(automatic: boolean) {
  setState({ saving: true });
  try {
    await platformSettings.set(preference, automatic);
    setState({ automatic });
  } catch {
    setState({ status: 'failed' });
  } finally {
    setState({ saving: false });
  }
}

export async function checkUpdates(startup = false) {
  if (!getState().enabled || ['checking', 'downloading', 'installing'].includes(getState().status)) return;
  setState({ status: 'checking', version: null });
  try {
    const version = await invokeBackend<string | null>('desktop_check_update');
    setState({ version, status: version ? 'idle' : 'current' });
    if (startup && version) {
      publishToast({ level: 'info', message: message('settings.updates.available', { version }) });
    }
  } catch {
    setState({ status: 'failed' });
  }
}

function checkReady() {
  if (hasPendingChanges()) throw new PendingChanges();
  if (useFrilDayStore.getState().timeEntries.some((entry) => entry.endedAt == null)) {
    throw new Error('active');
  }
}

export async function installUpdate(version: string, signal?: AbortSignal) {
  const state = getState();
  if (!state.enabled || version !== state.version ||
      state.status === 'downloading' || state.status === 'installing' || signal?.aborted) return;
  setState({ status: 'downloading' });
  let rid: number | undefined;
  try {
    await flushPendingWrites();
    checkReady();
    if (signal?.aborted) return;
    rid = await invokeBackend<number>('desktop_download_update', { version });
    if (signal?.aborted) return;

    // A download can take minutes. Do not carry a stale view of drafts, write
    // failures or the timer into the final install command.
    await beforeRestart('install', async () => {
      checkReady();
      if (signal?.aborted) return;
      setState({ status: 'installing' });
      await invokeBackend('desktop_install_update', { version, rid });
    });
  } catch (error) {
    const code = error instanceof Error ? error.message : error;
    const status = error instanceof PendingChanges ? 'pending'
      : code === 'active' || code === 'backup' ? code : 'failed';
    setState({ status });
  } finally {
    if (rid !== undefined) {
      // The installer consumes the handle. This also releases unclaimed bytes
      // when the user cancelled or a later readiness check stopped the restart.
      await invokeBackend('desktop_discard_update', { rid }).catch(() => {});
    }
    if (signal?.aborted && getState().status !== 'installing') setState({ status: 'idle' });
  }
}
