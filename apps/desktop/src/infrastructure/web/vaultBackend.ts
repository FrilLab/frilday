import { VaultConflictError, type VaultStore } from './vaultStore';

/** The generated wasm-bindgen class, described here so type checks need no build. */
export interface WasmVault {
  dispatch(command: string, payload: string): string;
  isDirty(): boolean;
  snapshot(): string;
  free(): void;
}

export type OpenVault = (state?: string) => WasmVault;

const MAX_ATTEMPTS = 5;
const RESTORE = 'restore_readable_backup';
/** Undo of the last restore; handled here because it swaps the stored bytes. */
export const UNDO_RESTORE = 'web_undo_restore';
export const HAS_PREVIOUS = 'web_has_previous';

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Runs commands one at a time and returns only after a change is stored. If
 * storing fails, the in-memory vault is dropped so the UI never continues from
 * state that would vanish on the next launch.
 *
 * Tabs coordinate only through the stored revision. Do not add Web Locks: in
 * WebKit, a page that unloads while holding one can leave later loads of this
 * origin hanging, which would strand an installed app.
 */
export function createVaultBackend(store: VaultStore, openVault: OpenVault) {
  let vault: WasmVault | null = null;
  let revision = -1;

  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task, task);
    tail = result.catch(() => {});
    return result;
  };

  const drop = () => {
    vault?.free();
    vault = null;
    revision = -1;
  };

  const current = async (): Promise<WasmVault> => {
    if (vault && (await store.readRevision()) === revision) return vault;
    drop();
    const stored = await store.read();
    vault = openVault(stored?.state);
    revision = stored?.revision ?? 0;
    return vault;
  };

  const undoRestore = async () => {
    const previous = await store.readPrevious();
    if (previous == null) throw new Error('There is no earlier data to bring back.');
    const active = await current();
    const data = JSON.parse(active.dispatch('load_app_data', '{}')) as {
      timeEntries: Array<{ endedAt: string | null }>;
    };
    if (data.timeEntries.some((entry) => entry.endedAt == null)) {
      throw new Error('Finish the current timer first.');
    }
    openVault(previous).free(); // Refuse unreadable bytes before replacing.
    await store.write(revision, previous, active.snapshot());
    drop();
  };

  const run = async (command: string, payload: string): Promise<unknown> => {
    const active = await current();
    const previous = command === RESTORE ? active.snapshot() : undefined;
    let output: string;
    try {
      output = active.dispatch(command, payload);
    } catch (error) {
      throw toError(error);
    }
    if (active.isDirty()) {
      try {
        revision = await store.write(revision, active.snapshot(), previous);
      } catch (error) {
        drop();
        throw toError(error);
      }
    }
    return JSON.parse(output) as unknown;
  };

  return {
    invoke: (command: string, payload: Record<string, unknown> = {}): Promise<unknown> =>
      inOrder(async () => {
        if (command === HAS_PREVIOUS) return (await store.readPrevious()) != null;
        if (command === UNDO_RESTORE) return undoRestore();
        const encoded = JSON.stringify(payload);
        for (let attempt = 1; ; attempt += 1) {
          try {
            return await run(command, encoded);
          } catch (error) {
            // Nothing was written, so apply the command to the newer state.
            if (!(error instanceof VaultConflictError) || attempt === MAX_ATTEMPTS) throw error;
          }
        }
      }),
    /** True when another tab stored something this one has not loaded. */
    isStale: () =>
      inOrder(async () => revision >= 0 && (await store.readRevision()) !== revision),
  };
}
