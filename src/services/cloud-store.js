const storageError = () => Error('Não foi possível salvar a conta neste aparelho.');

export function openCloudStore(origin, indexed = indexedDB) {
  return new Promise((resolve, reject) => {
    const request = indexed.open('jphinance-cloud', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onerror = () => reject(storageError());
    request.onblocked = () => reject(storageError());
    request.onsuccess = () => resolve(new CloudStore(request.result, origin));
  });
}

class CloudStore {
  constructor(database, origin) {
    this.database = database;
    this.origin = origin;
    database.onversionchange = () => database.close();
  }

  transaction(mode, action) {
    return new Promise((resolve, reject) => {
      const tx = this.database.transaction('state', mode);
      const store = tx.objectStore('state');
      let result, failure;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure ?? storageError());
      action(store, value => { result = value; }, error => { failure = error; tx.abort(); });
    });
  }

  profileKey(user) { return this.origin + '/account/' + user; }

  active() {
    return this.transaction('readonly', (store, finish) => {
      const selection = store.get(this.origin);
      selection.onsuccess = () => {
        if (!selection.result) return finish(null);
        const profile = store.get(this.profileKey(selection.result));
        profile.onsuccess = () => finish(profile.result ?? null);
      };
    });
  }

  profile(user) {
    return this.transaction('readonly', (store, finish) => {
      const request = store.get(this.profileKey(user));
      request.onsuccess = () => finish(request.result ?? null);
    });
  }

  update(user, modify, select) {
    return this.transaction('readwrite', (store, finish, fail) => {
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
