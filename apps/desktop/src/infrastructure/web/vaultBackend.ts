import { VaultConflictError, VaultError } from './errors';
import type { VaultStore } from './vaultStore';

/** The generated wasm-bindgen class, described here so type checks need no build. */
export interface WasmVault {
  dispatch(command: string, payload: string): string;
  isDirty(): boolean;
  snapshot(): string;
  free(): void;
}

export type OpenVault = (state?: string) => WasmVault;

const MAX_ATTEMPTS = 5;
const SETTLE_MS = 50;
const PREVIEW = 'preview_readable_backup';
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
export function createVaultBackend(
  store: VaultStore,
  openVault: OpenVault,
  changedElsewhere?: () => void,
) {
  let vault: WasmVault | null = null;
  let revision = -1;
  let previewRevision: number | null = null;
  let undoRevision: number | null = null;

  let tail: Promise<unknown> = Promise.resolve();
  const inOrder = <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task, task);
    tail = result.catch(() => {});
    return result;
  };

  const drop = () => {
    const dropped = vault;
    vault = null;
    // Remember the last durable revision even after a failed write. A
    // cleared store must not silently turn an existing day into a fresh one.
    try {
      dropped?.free();
    } catch {
      // A vault that crashed cannot be released. The stored data is unaffected.
    }
  };

  /** The core reports every expected problem, so a refusal here means damage. */
  const openStored = (state: string | undefined, code: 'unreadable' | 'undoUnreadable') => {
    try {
      return openVault(state);
    } catch (error) {
      throw new VaultError(code, error);
    }
  };

  const current = async (replace = false): Promise<WasmVault> => {
    if (vault) {
      if ((await store.readRevision()) === revision) return vault;
      // A replacement needs fresh confirmation if another window saved first.
      if (replace) throw new VaultConflictError();
      changedElsewhere?.();
    }
    const stored = await store.read();
    if ((stored?.revision ?? 0) < revision) throw new VaultError('cleared');
    drop();
    vault = openStored(stored?.state, 'unreadable');
    revision = stored?.revision ?? 0;
    return vault;
  };

  const undoRestore = async () => {
    const active = await current(true);
    if (undoRevision != null && undoRevision !== revision) throw new VaultConflictError();
    // Read the earlier state after capturing the revision. A concurrent swap
    // will now fail the compare-and-write instead of restoring the wrong file.
    const previous = await store.readPrevious();
    if (previous == null) throw new VaultError('nothingToUndo');
    const data = JSON.parse(active.dispatch('load_app_data', '{}')) as {
      timeEntries: Array<{ endedAt: string | null }>;
    };
    if (data.timeEntries.some((entry) => entry.endedAt == null)) {
      throw new VaultError('timerActive');
    }
    // Refuse unreadable bytes before replacing.
    openStored(previous, 'undoUnreadable').free();
    await store.write(revision, previous, active.snapshot());
    undoRevision = null;
    drop();
  };

  const run = async (command: string, payload: string): Promise<unknown> => {
    const active = await current(command === RESTORE);
    if (command === RESTORE && previewRevision != null && previewRevision !== revision) {
      throw new VaultConflictError();
    }
    const previous = command === RESTORE ? active.snapshot() : undefined;
    let output: string;
    try {
      output = active.dispatch(command, payload);
    } catch (error) {
      // The core rejects with text and changes nothing. Anything else is a
      // crash that leaves this copy unusable, so reopen from what is stored.
      if (typeof error !== 'string') drop();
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
    if (command === PREVIEW) previewRevision = revision;
    if (command === RESTORE) {
      previewRevision = null;
      undoRevision = null;
    }
    return JSON.parse(output) as unknown;
  };

  return {
    invoke: (command: string, payload: Record<string, unknown> = {}): Promise<unknown> =>
      inOrder(async () => {
        if (command === HAS_PREVIOUS) {
          await current();
          undoRevision = revision;
          return (await store.readPrevious()) != null;
        }
        const encoded = JSON.stringify(payload);
        for (let attempt = 1; ; attempt += 1) {
          try {
            if (command === UNDO_RESTORE) return await undoRestore();
            return await run(command, encoded);
          } catch (error) {
            if (!(error instanceof VaultConflictError)) throw error;
            changedElsewhere?.();
            // Ordinary edits can be replayed. Never replay a whole-vault
            // replacement over new work without renewed confirmation.
            if (command === RESTORE || command === UNDO_RESTORE || attempt === MAX_ATTEMPTS) {
              throw error;
            }
          }
        }
      }),
    /** Load the stored data, failing before any screen shows an empty day. */
    open: (): Promise<void> => inOrder(async () => void (await current())),
    /**
     * Resolves once every started action is stored. Later commands wait until
     * the returned function is called, so a reload cannot interrupt a write.
     */
    hold: async (): Promise<() => void> => {
      // One tap can take several commands, each sent after the one before it
      // resolves. Continue only when nothing followed the last one.
      for (let last: unknown; last !== tail; ) {
        last = tail;
        await last;
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
      }
      return new Promise((held) => {
        void inOrder(() => new Promise<void>((release) => held(release)));
      });
    },
    /** True when another tab stored something this one has not loaded. */
    isStale: () =>
      inOrder(async () => revision >= 0 && (await store.readRevision()) !== revision),
  };
}
