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
  const storage = navigator.storage as StorageManager | undefined;
  return {
    persisted: (await storage?.persisted?.().catch(() => false)) ?? false,
    installed: isInstalled(),
    canProtect: typeof storage?.persist === 'function',
  };
}

/** Ask the browser not to evict data. It may decline without a prompt. */
export async function requestPersistentStorage(): Promise<DeviceStorage> {
  await navigator.storage?.persist?.().catch(() => false);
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
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (error) {
      const name = (error as { name?: unknown } | null)?.name;
      // Closed, or a second tap while the sheet is still open.
      if (name === 'AbortError' || name === 'InvalidStateError') return false;
      // Fall through: a share needs a recent tap, a download does not.
    }
  }
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}
