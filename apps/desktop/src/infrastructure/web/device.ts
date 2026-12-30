import { invokeBackend } from '../backend';
import { HAS_PREVIOUS, UNDO_RESTORE } from './vaultBackend';

export type DeviceStorage = {
  persisted: boolean;
  installed: boolean;
  /** Whether this browser can be asked to protect the data at all. */
  canProtect: boolean;
};

export function isInstalled(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export async function getDeviceStorage(): Promise<DeviceStorage> {
  const installed = isInstalled();
  try {
    const storage = navigator.storage as StorageManager | undefined;
    return {
      persisted: (await storage?.persisted?.().catch(() => false)) ?? false,
      installed,
      canProtect: typeof storage?.persist === 'function',
    };
  } catch {
    // A restricted browser can reject access to the storage manager itself.
    return { installed, persisted: false, canProtect: false };
  }
}

/** Ask the browser not to evict data. It may decline without a prompt. */
export async function requestPersistentStorage(): Promise<DeviceStorage> {
  try {
    await navigator.storage?.persist?.();
  } catch {
    // Keep showing the actual protection state and backup controls.
  }
  return getDeviceStorage();
}

export function hasDataBeforeRestore(): Promise<boolean> {
  return invokeBackend<boolean>(HAS_PREVIOUS);
}

export function undoRestore(): Promise<void> {
  return invokeBackend<void>(UNDO_RESTORE);
}

/**
 * Share sheet on iPhone ("Save to Files", AirDrop), download elsewhere.
 * Returns false when the person closes the sheet without choosing.
 */
export async function handOffFile(
  fileName: string,
  contents: string,
  type = 'application/json',
): Promise<boolean> {
  const file = new File([contents], fileName, { type });
  const touch = window.matchMedia('(pointer: coarse)').matches;
  try {
    if (touch && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      return true;
    }
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    // Closed, or a second tap while the sheet is still open.
    if (name === 'AbortError' || name === 'InvalidStateError') return false;
    // Fall through if the share capability check or the share itself failed.
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
