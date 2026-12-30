/** `ready` until the person asks, then `applying`, then a reload or `failed`. */
export type UpdateState = 'none' | 'ready' | 'applying' | 'failed';

type Options = {
  container: Pick<ServiceWorkerContainer, 'controller' | 'addEventListener'>;
  /** Waits for stored changes and keeps new ones waiting until released. */
  hold: () => Promise<() => void>;
  reload: () => void;
  timeoutMs?: number;
};

function within<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('The update did not finish in time')), timeoutMs);
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

/** A suspended IndexedDB request must not leave the app inert. Even a lock
 * acquired after a timeout must be released without triggering a late reload. */
export async function reloadWhenStored(
  { hold, reload, timeoutMs = 15_000 }: Omit<Options, 'container'>,
  activate?: () => Promise<void>,
) {
  const holding = hold();
  try {
    await within(holding, timeoutMs);
    if (activate) await within(activate(), timeoutMs);
    // Keep new commands waiting while the old page unloads.
    reload();
  } catch (error) {
    void holding.then((release) => release(), () => {});
    throw error;
  }
}

/** Switches versions only when the person asks, never in the middle of a write. */
export function createUpdater({ container, hold, reload, timeoutMs = 15_000 }: Options) {
  let state: UpdateState = 'none';
  let registration: ServiceWorkerRegistration | null = null;
  const listeners = new Set<() => void>();
  const set = (next: UpdateState) => {
    state = next;
    listeners.forEach((listener) => listener());
  };

  // The first worker takes over a page that had none. That is not an update.
  let controlled = container.controller != null;
  let switched = false;
  let onSwitched = () => {};
  const switching = new Promise<void>((resolve) => {
    onSwitched = resolve;
  });
  container.addEventListener('controllerchange', () => {
    if (!controlled) {
      controlled = true;
      return;
    }
    switched = true;
    onSwitched();
    // Another window switched versions. This one keeps its unsaved text and
    // offers the reload instead of forcing it.
    if (state !== 'applying') set('ready');
  });

  const track = (worker: ServiceWorker | null) => {
    if (!worker) return;
    const offer = () => {
      if (worker.state === 'installed' && container.controller && state !== 'applying') {
        set('ready');
      }
    };
    worker.addEventListener('statechange', offer);
    offer();
  };

  return {
    state: () => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch(next: ServiceWorkerRegistration): void {
      registration = next;
      next.addEventListener('updatefound', () => track(next.installing));
      track(next.waiting);
      track(next.installing);
    },
    async apply(): Promise<void> {
      if (state !== 'ready' && state !== 'failed') return;
      set('applying');
      try {
        await reloadWhenStored({ hold, reload, timeoutMs }, async () => {
          if (switched) return;
          registration?.waiting?.postMessage('activate');
          await switching;
        });
      } catch (error) {
        console.error('The update could not be applied', error);
        set('failed');
      }
    },
  };
}
