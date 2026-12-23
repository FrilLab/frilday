import { invokeBackend } from '../backend';
import { HAS_PREVIOUS, UNDO_RESTORE } from './vaultBackend';

export type DeviceStorage = { persisted: boolean; installed: boolean };

export function isInstalled(): boolean {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export async function getDeviceStorage(): Promise<DeviceStorage> {
  const persisted = (await navigator.storage?.persisted?.()) ?? false;
  return { persisted, installed: isInstalled() };
}

/** Ask the browser not to evict data. It may decline without a prompt. */
export async function requestPersistentStorage(): Promise<DeviceStorage> {
  await navigator.storage?.persist?.();
  return getDeviceStorage();
}

export function hasDataBeforeRestore(): Promise<boolean> {
  return invokeBackend<boolean>(HAS_PREVIOUS);
}

export function undoRestore(): Promise<void> {
  return invokeBackend<void>(UNDO_RESTORE);
}

/** Share sheet on iPhone ("Save to Files", AirDrop), download elsewhere. */
export async function handOffFile(fileName: string, contents: string): Promise<boolean> {
  const file = new File([contents], fileName, { type: 'application/json' });
  const touch = window.matchMedia('(pointer: coarse)').matches;
  if (touch && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return false;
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
