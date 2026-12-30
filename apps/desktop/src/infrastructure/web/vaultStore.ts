import { toVaultError, VaultConflictError, VaultError } from './errors';

/** Durable bytes for the WASM vault. IndexedDB transactions are atomic. */
export type StoredVault = { revision: number; state: string };

export interface VaultStore {
  readRevision(): Promise<number>;
  read(): Promise<StoredVault | null>;
  /** Throws VaultConflictError, writing nothing, if another tab stored first. */
  write(expectedRevision: number, state: string, previous?: string): Promise<number>;
  readPrevious(): Promise<string | null>;
  /** Whatever is stored, even if FrilDay cannot open it. */
  readRaw(): Promise<string | null>;
}

const DATABASE = 'frilday';
const STORE = 'vault';

function checkedRevision(value: unknown): number {
  if (value == null) return 0;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new VaultError('unreadable');
  }
  return value;
}

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(source.error);
  });
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const source = indexedDB.open(DATABASE, 1);
    let blocked = false;
    source.onupgradeneeded = () => source.result.createObjectStore(STORE);
    source.onsuccess = () => {
      // A blocked request may still finish after the error screen is shown.
      if (blocked) source.result.close();
      else resolve(source.result);
    };
    source.onerror = () => reject(source.error);
    source.onblocked = () => {
      blocked = true;
      reject(new VaultError('blocked'));
    };
  });
}

export function createIndexedDbStore(): VaultStore {
  let connection: Promise<IDBDatabase> | null = null;
  let deleted = false;
  const database = () => {
    if (deleted) throw new VaultError('cleared');
    connection ??= open().then((db) => {
      // iOS can drop the connection while the app is in the background.
      db.onclose = () => {
        connection = null;
      };
      db.onversionchange = (event) => {
        // Do not recreate a cleared database from an old window.
        if (event.newVersion === null) deleted = true;
        db.close();
        connection = null;
      };
      return db;
    });
    connection.catch(() => {
      connection = null;
    });
    return connection;
  };
  const transaction = async (mode: IDBTransactionMode) => {
    try {
      return (await database()).transaction(STORE, mode, { durability: 'strict' });
    } catch {
      connection = null;
      return (await database()).transaction(STORE, mode, { durability: 'strict' });
    }
  };
  // A lost connection can also surface on the request itself. Reads change
  // nothing, so they may simply run again on a new connection.
  const reading = async <T>(read: (store: IDBObjectStore) => Promise<T>): Promise<T> => {
    const attempt = async () => read((await transaction('readonly')).objectStore(STORE));
    try {
      return await attempt().catch((error: unknown) => {
        if (error instanceof VaultError) throw error;
        connection = null;
        return attempt();
      });
    } catch (error) {
      throw toVaultError(error);
    }
  };

  return {
    readRevision: () =>
      reading(async (store) => checkedRevision(await request(store.get('revision')))),
    read: () =>
      reading(async (store) => {
        const [revision, state] = await Promise.all([
          request<unknown>(store.get('revision')),
          request<unknown>(store.get('state')),
        ]);
        if (revision == null && state == null) return null;
        // Half a record is damage, not a new installation.
        if (typeof revision !== 'number' || typeof state !== 'string') {
          throw new VaultError('unreadable');
        }
        return { revision: checkedRevision(revision), state };
      }),
    readPrevious: () =>
      reading(async (store) => (await request<string | undefined>(store.get('previous'))) ?? null),
    readRaw: () =>
      reading(async (store) => {
        const state = await request<unknown>(store.get('state'));
        if (state == null) return null;
        return typeof state === 'string' ? state : JSON.stringify(state);
      }),
    async write(expectedRevision, state, previous) {
      try {
        const active = await transaction('readwrite');
        const done = new Promise<void>((resolve, reject) => {
          active.oncomplete = () => resolve();
          active.onabort = () => reject(active.error ?? new VaultError('storage'));
        });
        done.catch(() => {});
        const store = active.objectStore(STORE);
        const revision = checkedRevision(await request(store.get('revision')));
        if (revision !== expectedRevision) throw new VaultConflictError();
        const next = checkedRevision(revision + 1);
        try {
          store.put(next, 'revision');
          store.put(state, 'state');
          if (previous != null) store.put(previous, 'previous');
        } catch (error) {
          // A synchronous put failure does not abort earlier requests.
          // Never commit a new revision without its data or rollback copy.
          active.abort();
          throw error;
        }
        await done;
        return next;
      } catch (error) {
        throw toVaultError(error);
      }
    },
  };
}
