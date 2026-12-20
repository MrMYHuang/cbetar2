const cbetardb = 'cbetardb';
// Increase this if a new store is added.
const version = 4;
const dataStore = 'store';
// Increase this if font store content is changed.
const twKaiFontVersion = 7;
const fontStore = 'font';
export const juanCacheStore = 'juanCache';
const storeNames = [dataStore, fontStore, juanCacheStore];
let dbOpenReq: IDBOpenDBRequest;
let db: IDBDatabase;
let dbIsReady = false;
let openPromise: Promise<void> | null = null;

async function ready() {
  if (dbIsReady) {
    return;
  }

  return open();
}

async function open() {
  if (dbIsReady) {
    return;
  }

  if (openPromise) {
    return openPromise;
  }

  openPromise = new Promise<void>((ok, fail) => {
    try {
      dbOpenReq = indexedDB.open(cbetardb, version);
    } catch (err) {
      openPromise = null;
      fail(err);
      return;
    }

    const attachVersionChangeHandler = (database: IDBDatabase) => {
      database.onversionchange = () => {
        database.close();
        dbIsReady = false;
        openPromise = null;
      };
    };

    // Init store in indexedDB if necessary.
    dbOpenReq.onupgradeneeded = async (ev: IDBVersionChangeEvent) => {
      db = (ev.target as any).result as IDBDatabase;
      attachVersionChangeHandler(db);

      let objectStore: IDBObjectStore | undefined;
      for (let i = 0; i < storeNames.length; i++) {
        const s = storeNames[i];
        if (db.objectStoreNames.contains(s)) {
          continue;
        }

        objectStore = db.createObjectStore(s);
      }

      await new Promise<void>((ok, fail) => {
        if (!objectStore) {
          ok();
          return;
        }

        objectStore.transaction.oncomplete = () => {
          ok();
        };
        objectStore.transaction.onerror = (ev) => {
          fail(`createObjectStore error: ${(ev.target as any).error}`);
        };
      });

      dbIsReady = true;
      console.log(`IndexedDB upgraded to version: ${version}`);
    };

    dbOpenReq.onsuccess = (ev: Event) => {
      db = (ev.target as any).result as IDBDatabase;
      attachVersionChangeHandler(db);
      if (db.version === version) {
        dbIsReady = true;
      }
      ok();
      console.log(`IndexedDB opened successfully.`);
    };

    dbOpenReq.onblocked = () => {
      openPromise = null;
      fail('IndexedDB open blocked by another connection.');
    };

    dbOpenReq.onerror = (ev: Event) => {
      openPromise = null;
      fail('Fail to create IndexedDB.');
    };
  });

  return openPromise;
}

async function clear() {
  for (let i = 0; i < storeNames.length; i++) {
    await clearStore(storeNames[i]);
  }
}

async function clearStore(store: string) {
  return new Promise<void>((ok, fail) => {
    const transWrite = db.transaction([store], 'readwrite')
    const reqWrite = transWrite.objectStore(store).clear();
    reqWrite.onsuccess = (_ev: any) => ok();
    reqWrite.onerror = (_ev: any) => fail(`Clear IndexedDB failed: ${(_ev.target as any).error}`);
  });
}

async function saveFile(fileName: string, data: any, store: string = dataStore) {
  await ready();

  return new Promise<void>((ok, fail) => {
    try {
      const transWrite = db.transaction([store], 'readwrite')
      const reqWrite = transWrite.objectStore(store).put(data, fileName);
      reqWrite.onsuccess = (_ev: any) => ok();
      reqWrite.onerror = (_ev: Event) => fail(`File ${fileName} saving failed: ${(_ev.target as any).error}`);
    } catch (err) {
      fail(err);
    }
  });
}

async function removeFile(fileName: string, store: string = dataStore) {
  await ready();

  return new Promise<void>((ok, fail) => {
    try {
      const transWrite = db.transaction([store], 'readwrite');
      const reqWrite = transWrite.objectStore(store).delete(fileName);
      reqWrite.onsuccess = (_ev: any) => ok();
      reqWrite.onerror = (_ev: any) => fail(`File ${fileName} removing failed: ${(_ev.target as any).error}`);
    } catch (err) {
      fail(err);
    }
  });
}

async function checkKey(key: string, store: string = dataStore) {
  await ready();

  return new Promise(function (ok, fail) {
    try {
      const trans = db.transaction([store], 'readonly');
      let req = trans.objectStore(store).getKey(key);
      req.onsuccess = async function (_ev) {
        const data = req.result;
        if (!data) {
          return fail(`Key ${key} not found in IndexedDB`);
        }
        return ok(data);
      };
    } catch (err) {
      fail(err);
    }
  });
}

async function getFile<T>(fileName: string, store: string = dataStore): Promise<T> {
  await ready();

  return new Promise(function (ok, fail) {
    try {
      const trans = db.transaction([store], 'readonly');
      let req = trans.objectStore(store).get(fileName);
      req.onsuccess = async function (_ev) {
        const data = req.result;
        if (!data) {
          return fail(`File ${fileName} not found in IndexedDB.`);
        }
        return ok(data as T);
      };
      req.onerror = (ev: Event) => fail(`File ${fileName} reading failed: ${(ev.target as any).error}`);
    } catch (err) {
      fail(err);
    }
  });
}

async function getAllKeys(store: string = dataStore): Promise<IDBValidKey[]> {
  await ready();

  return new Promise(function (ok, fail) {
    try {
      const trans = db.transaction([store], 'readonly');
      const req = trans.objectStore(store).getAllKeys();
      req.onsuccess = () => ok(req.result);
      req.onerror = (ev: Event) => fail(`Get all keys from ${store} failed: ${(ev.target as any).error}`);
    } catch (err) {
      fail(err);
    }
  });
}

const IndexedDbFuncs = {
  cbetardb,
  dataStore,
  twKaiFontVersion,
  fontStore,
  juanCacheStore,
  open,
  clear,
  clearStore,
  saveFile,
  removeFile,
  getFile,
  checkKey,
  getAllKeys,
}

export default IndexedDbFuncs;
