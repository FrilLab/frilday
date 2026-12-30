import { create } from 'zustand';
import { registerWebBackend } from '../backend';
import { createUpdater, type UpdateState } from './updater';
import { createIndexedDbStore } from './vaultStore';
import { createVaultBackend, type WasmVault } from './vaultBackend';

type WasmModule = {
  default: () => Promise<unknown>;
  WebVault: new (state?: string) => WasmVault;
};

// A refresh must never silently discard an editor or an unsubmitted note.
export const useWebChanges = create(() => ({ stale: false }));
const changedElsewhere = () => useWebChanges.setState({ stale: true });

let backend: ReturnType<typeof createVaultBackend> | null = null;
// Created on start, not on import, so the desktop bundle stays free of it.
let updater: ReturnType<typeof createUpdater> | null = null;

export function subscribeToUpdate(listener: () => void): () => void {
  return updater?.subscribe(listener) ?? (() => {});
}

export function getUpdateState(): UpdateState {
  return updater?.state() ?? 'none';
}

export async function refreshWebData(): Promise<void> {
  await backend?.hold();
  window.location.reload();
}

export async function applyUpdate(): Promise<void> {
  await updater?.apply();
}

async function registerServiceWorker(): Promise<void> {
  if (!updater) return;
  const registration = await navigator.serviceWorker.register('./sw.js', {
    updateViaCache: 'none',
  });
  updater.watch(registration);
  // An installed app can stay open for days without a navigation, which is the
  // only time the browser looks for a new version by itself.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') registration.update().catch(() => {});
  });
}

/** The stored bytes, for keeping a copy when FrilDay cannot open them. */
export function readStoredCopy(): Promise<string | null> {
  return createIndexedDbStore().readRaw();
}

async function openVaultBackend(): Promise<void> {
  const url = new URL('wasm/frilday_web.js', document.baseURI).href;
  const wasm = (await import(/* @vite-ignore */ url)) as WasmModule;
  await wasm.default();

  const opened = createVaultBackend(
    createIndexedDbStore(),
    (state) => new wasm.WebVault(state),
    changedElsewhere,
  );
  await opened.open();
  backend = opened;
  registerWebBackend(opened.invoke);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    void opened
      .isStale()
      .then((stale) => {
        if (stale) changedElsewhere();
      })
      .catch(() => {});
  });
}

export async function startWebClient(): Promise<void> {
  if ('serviceWorker' in navigator) {
    updater ??= createUpdater({
      container: navigator.serviceWorker,
      hold: () => backend?.hold() ?? Promise.resolve(() => {}),
      reload: () => window.location.reload(),
    });
  }
  try {
    await openVaultBackend();
  } finally {
    // Also after a failure: a fixed version must still be able to arrive.
    void registerServiceWorker().catch((error) => {
      console.error('Offline support could not be enabled', error);
    });
  }
}
