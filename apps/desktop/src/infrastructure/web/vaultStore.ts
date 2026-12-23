/** Durable bytes for the WASM vault. IndexedDB transactions are atomic. */
export type StoredVault = { revision: number; state: string };

export interface VaultStore {
  readRevision(): Promise<number>;
  read(): Promise<StoredVault | null>;
  /** Throws VaultConflictError, writing nothing, if another tab stored first. */
  write(expectedRevision: number, state: string, previous?: string): Promise<number>;
  readPrevious(): Promise<string | null>;
}

export class VaultConflictError extends Error {}

const DATABASE = 'frilday';
const STORE = 'vault';

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(source.error);
  });
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const source = indexedDB.open(DATABASE, 1);
    source.onupgradeneeded = () => source.result.createObjectStore(STORE);
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(source.error);
    source.onblocked = () => reject(new Error('Close other FrilDay tabs and try again.'));
  });
}

export function createIndexedDbStore(): VaultStore {
  let connection: Promise<IDBDatabase> | null = null;
  const database = () => {
    connection ??= open().then((db) => {
      // iOS can drop the connection while the app is in the background.
      db.onclose = () => {
        connection = null;
      };
      db.onversionchange = () => {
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

  return {
    async readRevision() {
      const store = (await transaction('readonly')).objectStore(STORE);
      return ((await request(store.get('revision'))) as number | undefined) ?? 0;
    },
    async read() {
      const store = (await transaction('readonly')).objectStore(STORE);
      const [revision, state] = await Promise.all([
        request(store.get('revision')) as Promise<number | undefined>,
        request(store.get('state')) as Promise<string | undefined>,
      ]);
      return revision == null || state == null ? null : { revision, state };
    },
    async readPrevious() {
      const store = (await transaction('readonly')).objectStore(STORE);
      return ((await request(store.get('previous'))) as string | undefined) ?? null;
    },
    async write(expectedRevision, state, previous) {
      const active = await transaction('readwrite');
      const done = new Promise<void>((resolve, reject) => {
        active.oncomplete = () => resolve();
        active.onabort = () => reject(active.error ?? new Error('Storage was interrupted.'));
      });
      done.catch(() => {});
      const store = active.objectStore(STORE);
      const revision =
        ((await request(store.get('revision'))) as number | undefined) ?? 0;
      if (revision !== expectedRevision) {
        active.abort();
        throw new VaultConflictError('FrilDay changed in another tab. Try again.');
      }
      store.put(expectedRevision + 1, 'revision');
      store.put(state, 'state');
      if (previous != null) store.put(previous, 'previous');
      await done;
      return expectedRevision + 1;
    },
  };
}
