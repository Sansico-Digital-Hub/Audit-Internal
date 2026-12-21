import { api } from './client';

export interface QueuedAudit {
  id: string;
  src: 'p' | 'd';
  body: Record<string, unknown>;
  photos: { n: number; data: string }[];
  uploaded: string[];
  createdAt: number;
}

const DB_NAME = 'audit-internal-offline';
const STORE = 'audits';

function openDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

export const enqueueAudit = (item: QueuedAudit) => withStore('readwrite', (s) => s.put(item));
export const saveQueued = (item: QueuedAudit) => withStore('readwrite', (s) => s.put(item));
export const removeQueued = (id: string) => withStore('readwrite', (s) => s.delete(id));
export const listQueued = () => withStore<QueuedAudit[]>('readonly', (s) => s.getAll());

let flushing: Promise<{ synced: number; pending: number }> | null = null;

export function flushAuditQueue(onProgress?: (message: string) => void) {
  if (flushing) return flushing;
  const run = async () => {
    const items = (await listQueued()).sort((a, b) => a.createdAt - b.createdAt);
    let synced = 0;
    for (const item of items) {
      try {
        const uploaded = item.photos.map((_, i) => item.uploaded?.[i] || '');
        for (let i = 0; i < item.photos.length; i++) {
          if (uploaded[i]) continue;
          const photo = item.photos[i];
          onProgress?.(`Mengunggah foto ${i + 1}/${item.photos.length}…`);
          const result = await api<{ id: string }>('/api/photos', {
            method: 'POST',
            body: JSON.stringify({
              auditId: item.body.id,
              auditSrc: item.src,
              n: photo.n,
              kind: 'photos',
              data: photo.data,
            }),
          });
          uploaded[i] = result.id;
          item.uploaded = uploaded;
          await saveQueued(item);
        }
        const baseFinds = (item.body.finds as Record<string, { photos?: string[] }> | undefined) || {};
        const photoMap = new Map<string, string[]>();
        item.photos.forEach((photo, i) => {
          if (!uploaded[i]) return;
          const n = String(photo.n);
          photoMap.set(n, [...(photoMap.get(n) || []), uploaded[i]]);
        });
        const finds: Record<string, unknown> = {};
        for (const [n, f] of Object.entries(baseFinds)) {
          finds[n] = { ...f, photos: photoMap.get(n) || [] };
        }
        await api(item.src === 'd' ? '/api/daudits' : '/api/audits', {
          method: 'POST',
          body: JSON.stringify({ ...item.body, finds }),
        });
        await removeQueued(item.id);
        synced++;
      } catch {
        onProgress?.('Masih offline. Antrean akan dicoba lagi saat online.');
        break;
      }
    }
    const pending = (await listQueued()).length;
    return { synced, pending };
  };
  flushing = run().finally(() => {
    flushing = null;
  });
  return flushing;
}
