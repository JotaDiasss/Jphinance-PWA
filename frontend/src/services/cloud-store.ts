import type { Session } from './cloud-api.js';
import type { VaultKeys } from './cloud-crypto.js';
import type { CloudState } from './cloud-sync.js';

export interface CloudProfile {
  user: string;
  session: Session | null;
  keys: VaultKeys | null;
  keyTag?: string;
  state: CloudState;
  legacy?: {keys: VaultKeys; state: CloudState} | null;
}
export type ActiveCloudProfile = CloudProfile & {session: Session; keys: VaultKeys};
export function isActiveProfile(profile: CloudProfile | null | undefined): profile is ActiveCloudProfile {
  return Boolean(profile?.session && profile.keys);
}

const storageError = () => Error('Não foi possível salvar a conta neste aparelho.');

export function openCloudStore(origin: string, indexed = indexedDB): Promise<CloudStore> {
  return new Promise((resolve, reject) => {
    const request = indexed.open('jphinance-cloud', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onerror = () => reject(storageError());
    request.onblocked = () => reject(storageError());
    request.onsuccess = () => resolve(new CloudStore(request.result, origin));
  });
}

export class CloudStore {
  constructor(private readonly database: IDBDatabase, readonly origin: string) {
    database.onversionchange = () => database.close();
  }

  transaction<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore, finish: (value: T) => void, fail: (error: unknown) => void) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      const tx = this.database.transaction('state', mode);
      const store = tx.objectStore('state');
      let result: T;
      let failure: unknown;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? storageError());
      action(store, value => { result = value; }, error => { failure = error; tx.abort(); });
    });
  }

  profileKey(user: string) { return this.origin + '/account/' + user; }

  active() {
    return this.transaction<CloudProfile | null>('readonly', (store, finish) => {
      const selection = store.get(this.origin);
      selection.onsuccess = () => {
        if (!selection.result) return finish(null);
        const profile = store.get(this.profileKey(selection.result));
        profile.onsuccess = () => finish(profile.result ?? null);
      };
    });
  }

  profile(user: string) {
    return this.transaction<CloudProfile | null>('readonly', (store, finish) => {
      const request = store.get(this.profileKey(user));
      request.onsuccess = () => finish(request.result ?? null);
    });
  }

  update<T extends CloudProfile>(user: string, modify: (profile: CloudProfile | undefined) => T, select?: boolean): Promise<T> {
    return this.transaction<T>('readwrite', (store, finish, fail) => {
      const key = this.profileKey(user);
      const request = store.get(key);
      request.onsuccess = () => {
        try {
          const next = modify(request.result);
          store.put(next, key);
          if (select === true) store.put(user, this.origin);
          else if (select === false) {
            const selection = store.get(this.origin);
            selection.onsuccess = () => {
              if (selection.result === user) store.delete(this.origin);
            };
          }
          finish(next);
        } catch (error) {
          fail(error);
        }
      };
    });
  }
}
