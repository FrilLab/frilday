import { create } from 'zustand';
import { invokeBackend } from '../infrastructure/backend';
import { platformSettings } from '../infrastructure/platform';
import { publishToast } from '../infrastructure/notification/ToastBus';
import { message } from '../i18n/current';
import { useQuickMemo } from '../features/journal/quickMemo';
import { flushPendingWrites, useFrilDayStore } from './store/useFrilDayStore';

const preference = 'settings.desktop.checkForUpdates';
type Status = 'idle' | 'checking' | 'current' | 'installing' | 'active' | 'pending' | 'backup' | 'failed';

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
  if (!getState().enabled || ['checking', 'installing'].includes(getState().status)) return;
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

export async function installUpdate(version: string) {
  const state = getState();
  if (!state.enabled || version !== state.version || state.status === 'installing') return;
  setState({ status: 'installing' });
  try {
    await flushPendingWrites();
    const { errorMsg, timeEntries } = useFrilDayStore.getState();
    const memo = useQuickMemo.getState();
    if (errorMsg || memo.text.trim() || memo.saving) return setState({ status: 'pending' });
    if (timeEntries.some((entry) => entry.endedAt == null)) return setState({ status: 'active' });
    await invokeBackend('desktop_install_update', { version });
  } catch (error) {
    setState({ status: error === 'active' || error === 'backup' ? error : 'failed' });
  }
}
