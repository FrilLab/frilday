import { registerWebBackend } from '../backend';
import { createIndexedDbStore } from './vaultStore';
import { createVaultBackend, type WasmVault } from './vaultBackend';

type WasmModule = {
  default: () => Promise<unknown>;
  WebVault: new (state?: string) => WasmVault;
};

let waitingWorker: ServiceWorker | null = null;
const updateListeners = new Set<() => void>();

export function subscribeToUpdate(listener: () => void): () => void {
  updateListeners.add(listener);
  return () => updateListeners.delete(listener);
}

export function isUpdateReady(): boolean {
  return waitingWorker != null;
}

/** Switch versions only when the person asks, never in the middle of work. */
export function applyUpdate(): void {
  navigator.serviceWorker.addEventListener(
    'controllerchange',
    () => window.location.reload(),
    { once: true },
  );
  waitingWorker?.postMessage('activate');
}

async function registerServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.register('./sw.js', {
    updateViaCache: 'none',
  });
  const offer = (worker: ServiceWorker | null) => {
    if (!worker || !navigator.serviceWorker.controller) return;
    waitingWorker = worker;
    updateListeners.forEach((listener) => listener());
  };
  offer(registration.waiting);
  registration.addEventListener('updatefound', () => {
    const worker = registration.installing;
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed') offer(worker);
    });
  });
}

export async function startWebClient(): Promise<void> {
  const url = new URL('wasm/frilday_web.js', document.baseURI).href;
  const wasm = (await import(/* @vite-ignore */ url)) as WasmModule;
  await wasm.default();

  const backend = createVaultBackend(
    createIndexedDbStore(),
    (state) => new wasm.WebVault(state),
  );
  registerWebBackend(backend.invoke);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    void backend
      .isStale()
      .then((stale) => {
        if (stale) window.location.reload();
      })
      .catch(() => {});
  });
  void registerServiceWorker().catch((error) => {
    console.error('Offline support could not be enabled', error);
  });
}
