import { describe, expect, test } from 'bun:test';
import {
  createVaultBackend,
  HAS_PREVIOUS,
  UNDO_RESTORE,
  type WasmVault,
} from '../src/infrastructure/web/vaultBackend';
import { VaultConflictError, type VaultStore } from '../src/infrastructure/web/vaultStore';

/** Counts `add` commands; enough to observe storage ordering and failure. */
function openFake(state?: string): WasmVault {
  let value = Number(state ?? 0);
  let dirty = false;
  return {
    dispatch(command, payload) {
      if (command === 'fail') throw 'rejected by the core';
      if (command === 'load_app_data') return JSON.stringify({ timeEntries: [] });
      if (command !== 'get') {
        value = command === 'add' ? value + 1 : Number(JSON.parse(payload).contents);
        dirty = true;
      }
      return JSON.stringify(value);
    },
    isDirty: () => dirty,
    snapshot() {
      dirty = false;
      return String(value);
    },
    free() {},
  };
}

function memoryStore() {
  const db = { revision: 0, state: null as string | null, previous: null as string | null };
  const control = { failWrites: false };
  const store: VaultStore = {
    readRevision: async () => db.revision,
    read: async () =>
      db.state == null ? null : { revision: db.revision, state: db.state },
    readPrevious: async () => db.previous,
    async write(expected, state, previous) {
      await Promise.resolve();
      if (control.failWrites) throw new Error('quota');
      if (expected !== db.revision) throw new VaultConflictError('conflict');
      db.revision += 1;
      db.state = state;
      if (previous != null) db.previous = previous;
      return db.revision;
    },
  };
  return { db, control, store };
}

const open = (store: VaultStore) =>
  createVaultBackend(store, openFake);

describe('web vault storage', () => {
  test('stores concurrent changes in order and reopens them', async () => {
    const { db, store } = memoryStore();
    const backend = open(store);
    await Promise.all([backend.invoke('add'), backend.invoke('add'), backend.invoke('add')]);
    expect(db).toMatchObject({ revision: 3, state: '3' });
    expect(await open(store).invoke('get')).toBe(3);
  });

  test('a failed write is reported and never shown as saved', async () => {
    const { control, store } = memoryStore();
    const backend = open(store);
    await backend.invoke('add');
    control.failWrites = true;
    await expect(backend.invoke('add')).rejects.toThrow('quota');
    control.failWrites = false;
    expect(await backend.invoke('get')).toBe(1);
  });

  test('core errors reject and later commands still run', async () => {
    const backend = open(memoryStore().store);
    await expect(backend.invoke('fail')).rejects.toThrow('rejected by the core');
    expect(await backend.invoke('add')).toBe(1);
  });

  test('two tabs build on each other instead of overwriting', async () => {
    const { store } = memoryStore();
    const first = open(store);
    const second = open(store);
    await first.invoke('add');
    await second.invoke('add');
    expect(await first.isStale()).toBe(true);
    expect(await first.invoke('add')).toBe(3);

    // Simultaneous changes from both tabs are all kept.
    await Promise.all([first.invoke('add'), second.invoke('add'), first.invoke('add')]);
    expect(await open(store).invoke('get')).toBe(6);
  });

  test('restore keeps the replaced data until it is undone', async () => {
    const { store } = memoryStore();
    const backend = open(store);
    await backend.invoke('add');
    expect(await backend.invoke(HAS_PREVIOUS)).toBe(false);
    await backend.invoke('restore_readable_backup', { contents: '40' });
    expect(await backend.invoke('get')).toBe(40);
    await backend.invoke(UNDO_RESTORE);
    expect(await backend.invoke('get')).toBe(1);
    await backend.invoke(UNDO_RESTORE);
    expect(await backend.invoke('get')).toBe(40);
  });
});
