import { describe, expect, test } from 'bun:test';
import {
  createVaultBackend,
  HAS_PREVIOUS,
  UNDO_RESTORE,
  type WasmVault,
} from '../src/infrastructure/web/vaultBackend';
import { toVaultError, VaultConflictError, VaultError } from '../src/infrastructure/web/errors';
import type { VaultStore } from '../src/infrastructure/web/vaultStore';
import { setCurrentLocale } from '../src/i18n/current';

/** Counts `add` commands; enough to observe storage ordering and failure. */
function openFake(state?: string): WasmVault {
  let value = Number(state ?? 0);
  if (Number.isNaN(value)) throw 'Stored data could not be read';
  let dirty = false;
  return {
    dispatch(command, payload) {
      if (command === 'fail') throw 'rejected by the core';
      if (command === 'crash') throw new WebAssembly.RuntimeError('unreachable');
      // Odd values stand for a day with an unfinished timer.
      if (command === 'load_app_data') {
        return JSON.stringify({ timeEntries: [{ endedAt: value % 2 ? null : 'done' }] });
      }
      if (command !== 'get' && command !== 'preview_readable_backup') {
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
  const control = { failWrites: false, conflicts: 0, writes: 0 };
  const store: VaultStore = {
    readRevision: async () => db.revision,
    read: async () =>
      db.state == null ? null : { revision: db.revision, state: db.state },
    readPrevious: async () => db.previous,
    async write(expected, state, previous) {
      await Promise.resolve();
      control.writes += 1;
      if (control.failWrites) throw new VaultError('full');
      if (control.conflicts > 0) {
        control.conflicts -= 1;
        throw new VaultConflictError();
      }
      if (expected !== db.revision) throw new VaultConflictError();
      db.revision += 1;
      db.state = state;
      if (previous != null) db.previous = previous;
      return db.revision;
    },
    readRaw: async () => db.state,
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
    await expect(backend.invoke('add')).rejects.toMatchObject({ code: 'full' });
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

  test('a refused command stores nothing', async () => {
    const { control, db, store } = memoryStore();
    const backend = open(store);
    await expect(backend.invoke('fail')).rejects.toThrow();
    await backend.invoke('get');
    expect(control.writes).toBe(0);
    expect(db).toMatchObject({ revision: 0, state: null });
  });

  test('a crash reopens from what is stored', async () => {
    const backend = open(memoryStore().store);
    await backend.invoke('add');
    await expect(backend.invoke('crash')).rejects.toThrow('unreachable');
    expect(await backend.invoke('add')).toBe(2);
  });

  test('a conflict is retried on the newer state, then reported', async () => {
    const { control, db, store } = memoryStore();
    const backend = open(store);
    control.conflicts = 4;
    expect(await backend.invoke('add')).toBe(1);
    expect(control.writes).toBe(5);

    control.conflicts = 99;
    control.writes = 0;
    await expect(backend.invoke('add')).rejects.toBeInstanceOf(VaultConflictError);
    expect(control.writes).toBe(5);
    expect(db).toMatchObject({ revision: 1, state: '1' });
  });

  test('only a window that loaded older data is stale', async () => {
    const { store } = memoryStore();
    const first = open(store);
    expect(await first.isStale()).toBe(false);
    await first.open();
    expect(await first.isStale()).toBe(false);
    await open(store).invoke('add');
    expect(await first.isStale()).toBe(true);
    await first.invoke('get');
    expect(await first.isStale()).toBe(false);
  });

  test('a suspended window cannot populate a cleared store with old edits', async () => {
    const { store, db } = memoryStore();
    const backend = open(store);
    await backend.invoke('add');
    await expect(backend.invoke('crash')).rejects.toThrow('unreachable');
    db.revision = 0;
    db.state = null;
    await expect(backend.invoke('add')).rejects.toMatchObject({ code: 'cleared' });
    await expect(backend.invoke('get')).rejects.toMatchObject({ code: 'cleared' });
    expect(db).toMatchObject({ revision: 0, state: null });
    expect(await open(store).invoke('get')).toBe(0);
  });

  test('unreadable data fails at open and is left in place', async () => {
    const { db, store } = memoryStore();
    db.revision = 3;
    db.state = 'damaged';
    const backend = open(store);
    await expect(backend.open()).rejects.toMatchObject({ code: 'unreadable' });
    await expect(backend.invoke('add')).rejects.toMatchObject({ code: 'unreadable' });
    expect(db).toMatchObject({ revision: 3, state: 'damaged' });
    expect(await store.readRaw()).toBe('damaged');
  });

  test('restore keeps the replaced data until it is undone', async () => {
    const { store } = memoryStore();
    const backend = open(store);
    await backend.invoke('add');
    await backend.invoke('add');
    expect(await backend.invoke(HAS_PREVIOUS)).toBe(false);
    await expect(backend.invoke(UNDO_RESTORE)).rejects.toMatchObject({ code: 'nothingToUndo' });
    await backend.invoke('restore_readable_backup', { contents: '40' });
    expect(await backend.invoke('get')).toBe(40);
    await backend.invoke(UNDO_RESTORE);
    expect(await backend.invoke('get')).toBe(2);
    await backend.invoke(UNDO_RESTORE);
    expect(await backend.invoke('get')).toBe(40);
  });

  test('undo refuses an unfinished timer and unreadable data', async () => {
    const { db, store } = memoryStore();
    const backend = open(store);
    await backend.invoke('restore_readable_backup', { contents: '41' });
    await expect(backend.invoke(UNDO_RESTORE)).rejects.toMatchObject({ code: 'timerActive' });
    await backend.invoke('add');
    db.previous = 'damaged';
    await expect(backend.invoke(UNDO_RESTORE)).rejects.toMatchObject({ code: 'undoUnreadable' });
    expect(db).toMatchObject({ state: '42', previous: 'damaged' });
  });

  test('hold waits for a whole action, then keeps later commands waiting', async () => {
    const { db, store } = memoryStore();
    const backend = open(store);
    // One tap: the second command is sent only after the first one resolves.
    const action = backend.invoke('get').then(() => backend.invoke('add'));
    const release = await backend.hold();
    expect(db.state).toBe('1');
    await action;

    let later = false;
    const next = backend.invoke('add').then(() => (later = true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(later).toBe(false);
    release();
    await next;
    expect(db.state).toBe('2');
  });
});

describe('web vault errors', () => {
  test('browser failures become messages in the chosen language', () => {
    const quota = new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    setCurrentLocale('ko');
    expect(toVaultError(quota)).toMatchObject({ code: 'full', cause: quota });
    expect(toVaultError(quota).message).toContain('저장 공간');
    setCurrentLocale('ja');
    expect(toVaultError(new DOMException('lost', 'UnknownError')).message).toContain('ストレージ');
    setCurrentLocale('en');
    expect(toVaultError(null).code).toBe('storage');
    const known = new VaultError('blocked');
    expect(toVaultError(known)).toBe(known);
  });
});

for (const command of ['restore_readable_backup', UNDO_RESTORE]) {
  test(`${command} never retries a replacement over another writer`, async () => {
    const { db, control, store } = memoryStore();
    const backend = open(store);
    await backend.invoke('restore_readable_backup', { contents: '20' });
    control.conflicts = 1;
    await expect(backend.invoke(command, { contents: '30' })).rejects.toBeInstanceOf(VaultConflictError);
    expect(db).toEqual({ state: '20', previous: '0', revision: 1 });
    expect(control.writes).toBe(2);
  });

  test(`${command} refuses a stale confirmation even after another read`, async () => {
    const { db, store } = memoryStore();
    let changes = 0;
    const first = createVaultBackend(store, openFake, () => changes++);
    await first.invoke('restore_readable_backup', { contents: '20' });
    await first.invoke(command === UNDO_RESTORE ? HAS_PREVIOUS : 'preview_readable_backup');
    await open(store).invoke('restore_readable_backup', { contents: '24' });
    expect(await first.invoke('get')).toBe(24);
    expect(changes).toBe(1);
    await expect(first.invoke(command, { contents: '30' })).rejects.toBeInstanceOf(VaultConflictError);
    expect(db).toEqual({ state: '24', previous: '20', revision: 2 });
  });
}

test('undo detects a swap made while reading the previous copy', async () => {
  const { db, store } = memoryStore();
  const first = open(store);
  await first.invoke('restore_readable_backup', { contents: '20' });
  const readPrevious = store.readPrevious;
  store.readPrevious = async () => {
    await open(store).invoke('restore_readable_backup', { contents: '24' });
    return readPrevious();
  };
  await expect(first.invoke(UNDO_RESTORE)).rejects.toBeInstanceOf(VaultConflictError);
  expect(db).toEqual({ state: '24', previous: '20', revision: 2 });
});
