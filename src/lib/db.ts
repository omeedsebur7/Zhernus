import type { HistoryRecord } from '../types';

const DB_NAME = 'zhernus_subtitles_db';
const DB_VERSION = 1;
const STORE_NAME = 'history';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);

    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt', { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('نەتوانرا بنکەدراوەی ناوخۆیی (IndexedDB) بکرێتەوە.'));
    };
  });

  return dbPromise;
}

export async function getCachedSubtitles(id: string): Promise<HistoryRecord | null> {
  try {
    const db = await openDb();
    return await new Promise<HistoryRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = () => resolve((req.result as HistoryRecord | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

export async function saveCachedSubtitles(record: HistoryRecord): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Non-fatal if browser blocks IndexedDB in strict incognito
  }
}

export async function updateCachedCueLine(
  recordId: string,
  cueId: number,
  newTranslatedText: string
): Promise<void> {
  const existing = await getCachedSubtitles(recordId);
  if (!existing) return;

  const updatedCues = existing.cues.map((c) =>
    c.id === cueId ? { ...c, translatedText: newTranslatedText } : c
  );

  await saveCachedSubtitles({
    ...existing,
    cues: updatedCues,
    updatedAt: Date.now(),
  });
}

export async function listSubtitleHistory(): Promise<HistoryRecord[]> {
  try {
    const db = await openDb();
    return await new Promise<HistoryRecord[]>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as HistoryRecord[]) || [];
        items.sort((a, b) => b.updatedAt - a.updatedAt);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteSubtitleHistoryItem(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore if unavailable
  }
}
