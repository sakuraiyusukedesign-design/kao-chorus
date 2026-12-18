// IndexedDB に顔画像（PNG）と録音（PCM）を保存する
export interface FaceRecord {
  id: string;
  createdAt: number;
  png: ArrayBuffer;
  /** 録音中に撮った3コマ（PNG）。古い登録データには無い */
  frames?: ArrayBuffer[];
  pcm: Float32Array;
  sampleRate: number;
}

const DB_NAME = 'kao-chorus';
const STORE = 'faces';
export const MAX_FACES = 8;

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export async function getAllFaces(): Promise<FaceRecord[]> {
  const all = await run<FaceRecord[]>('readonly', (s) => s.getAll() as IDBRequest<FaceRecord[]>);
  return all.sort((a, b) => a.createdAt - b.createdAt);
}
export const putFace = (r: FaceRecord) => run('readwrite', (s) => s.put(r));
export const deleteFace = (id: string) => run('readwrite', (s) => s.delete(id));
