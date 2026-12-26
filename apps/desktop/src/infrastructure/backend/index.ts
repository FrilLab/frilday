import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { isTauri } from '../tauri/runtime';
import { message } from '../../i18n/current';

type Invoke = (command: string, payload?: Record<string, unknown>) => Promise<unknown>;

let webInvoke: Invoke | null = null;

/** Installed by the PWA entry before the app starts. Desktop never calls it. */
export function registerWebBackend(invoke: Invoke | null): void {
  webInvoke = invoke;
}

/** Whether plans and time can be read and stored on this device. */
export function hasBackend(): boolean {
  return isTauri() || webInvoke != null;
}

export function isWebClient(): boolean {
  return !isTauri() && webInvoke != null;
}

/** One transport for shared commands: Tauri IPC, or the WASM vault. */
export async function invokeBackend<T>(
  command: string,
  payload?: Record<string, unknown>,
): Promise<T> {
  if (isTauri()) return tauriInvoke<T>(command, payload);
  if (webInvoke) return (await webInvoke(command, payload)) as T;
  throw new Error(message('error.noStorage'));
}
