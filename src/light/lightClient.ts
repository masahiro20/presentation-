/**
 * 光の計算係（scripts/blender/light_server.py。この PC の中だけで動く）とのやりとりと、計算した光の控え。
 * 控えは、このブラウザの中（IndexedDB）に新しい順に 8 件まで。同じ形・同じ日時の案件を開き直したら、計算し直さずに貼る。
 */
export const HELPER = 'http://127.0.0.1:8790';

export interface HelperStatus {
  ok: boolean;
  engine: string | null;
  job: { id: string; kind: string; state: 'idle' | 'running' | 'done' | 'failed'; text: string; seconds: number };
}

/** 計算係が動いているか。動いていなければ null（数秒で返る） */
export async function helperStatus(): Promise<HelperStatus | null> {
  try {
    const r = await fetch(`${HELPER}/ping`, { signal: AbortSignal.timeout(4000) });
    return r.ok ? ((await r.json()) as HelperStatus) : null;
  } catch {
    return null;
  }
}

/** 依頼を渡す。返り値は依頼の番号 */
export async function startHelper(kind: 'light' | 'shot', glb: ArrayBuffer, job: unknown, samples?: number): Promise<string> {
  const head = new TextEncoder().encode(JSON.stringify({ job, samples }));
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0, head.length, true);
  const r = await fetch(`${HELPER}/run/${kind}`, { method: 'POST', body: new Blob([size.buffer, head, glb]) });
  const j = (await r.json()) as { id?: string; error?: string };
  if (!j.id) throw new Error(j.error ?? '依頼できませんでした');
  return j.id;
}

/** 終わるまで待って、結果を受け取る。途中の言葉は say に渡す */
export async function waitHelper(id: string, say: (text: string, seconds: number) => void, alive: () => boolean): Promise<ArrayBuffer | null> {
  for (let lost = 0; alive(); ) {
    const s = await helperStatus();
    if (!s) {
      if (++lost > 5) throw new Error('計算係とのつながりが切れました');
    } else {
      lost = 0;
      // ほかの依頼に替わった
      if (s.job.id !== id) return null;
      if (s.job.state === 'failed') throw new Error(s.job.text || '計算が止まりました');
      if (s.job.state === 'done') return (await fetch(`${HELPER}/result/${id}`)).arrayBuffer();
      // 数字の多い途中経過は計算係の画面に残し、ここでは最初のひと言だけ
      say(s.job.text.split(/[ :]/)[0], s.job.seconds);
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return null;
}

export const stopHelper = () => fetch(HELPER, { method: 'DELETE' }).catch(() => undefined);

const DB = 'madori-light';
const KEEP = 8;

function store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return new Promise((ok, ng) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('light', { keyPath: 'key' });
    r.onsuccess = () => ok(r.result.transaction('light', mode).objectStore('light'));
    r.onerror = () => ng(r.error);
  });
}
const done = <T>(r: IDBRequest<T>) => new Promise<T>((ok, ng) => ((r.onsuccess = () => ok(r.result)), (r.onerror = () => ng(r.error))));

/** 控えが使えない環境（プライベートウィンドウなど）では、何もせずに進む */
export async function keepLight(key: string, file: ArrayBuffer): Promise<void> {
  try {
    await done((await store('readwrite')).put({ key, file, at: Date.now() }));
    const all = (await done((await store('readonly')).getAll())) as { key: string; at: number }[];
    for (const o of all.sort((a, b) => b.at - a.at).slice(KEEP)) await done((await store('readwrite')).delete(o.key));
  } catch {
    // 控えが残らないだけ
  }
}
export async function keptLight(key: string): Promise<ArrayBuffer | null> {
  try {
    const file = ((await done((await store('readonly')).get(key))) as { file: ArrayBuffer } | undefined)?.file;
    return file?.byteLength ? file : null;
  } catch {
    return null;
  }
}
