/**
 * 中庭の書き込みを読む（図面座標 mm。画面に依らない計算だけ）。
 *  - 「約30帖の中庭です」: 書いてある区画は中庭（上は空）
 *  - 「▼グランドアートウォール4.8m程を想定」: 中庭・庭を囲う塀の高さ（地面から）。書き込みにいちばん近い囲いの壁と、
 *    その壁に端でつながる囲いの壁だけに使う。家の壁の高さは変えない
 */
import { distPointSegment } from '../core/geometry';
import { wallStandsOutdoors } from '../core/gardenWall';
import type { Floor, Vec2, Wall } from '../core/types';
import { normalizeText } from './labels';

/** 「約30帖の中庭です」のように、ここが中庭だと言い切る書き込みか（「中庭向き」「中庭へ」「中庭が見えます」は違う） */
export function statesCourt(raw: string): boolean {
  const n = normalizeText(raw);
  return /(中庭|坪庭|光庭)(です|になります|とします|にします)[。!！]*$/.test(n) && !/(先|奥|隣|向こう|外|下|上|正面)(は|が|も)/.test(n);
}

/** 塀の高さの書き込み（mm。1〜6m だけ）。塀の名前と「数字＋m」が同じ文字列にあるものだけ */
export function fenceHeightNote(raw: string): number | null {
  const n = raw.normalize('NFKC').replace(/\s/g, '');
  const m = /(アートウォール|ウォール|目隠し壁|目隠し塀|塀)[^0-9]{0,6}(\d(?:\.\d+)?)m(?!m|2|²)/i.exec(n);
  if (!m) return null;
  const mm = Math.round(Number(m[2]) * 1000);
  return mm >= 1000 && mm <= 6000 ? mm : null;
}

type NoteFloor = Pick<Floor, 'level' | 'elevation' | 'outline' | 'rooms' | 'walls' | 'openings'>;
const at = (w: Wall, t: number, L: number): Vec2 => ({ x: w.a.x + ((w.b.x - w.a.x) * t) / L, y: w.a.y + ((w.b.y - w.a.y) * t) / L });
const lenOf = (w: Wall): number => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);

/** 家の壁の続きで 1 本に読んだ囲いの壁を、囲いの部分だけ別の壁に分ける（p = 囲いの角の側の端） */
function splitFenceTail(f: NoteFloor, w: Wall, p: Vec2): Wall | null {
  const L = lenOf(w);
  const fromB = Math.hypot(w.b.x - p.x, w.b.y - p.y) < Math.hypot(w.a.x - p.x, w.a.y - p.y);
  let run = 0;
  for (let s = w.thickness + 50; s < L; s += 50) {
    const t = fromB ? L - s : s;
    const [c, d] = [at(w, t - 25, L), at(w, t + 25, L)];
    if (!wallStandsOutdoors(f, { a: c, b: d, thickness: w.thickness })) break;
    run = s;
  }
  if (run < 300 || run > L - 300) return null;
  const cut = fromB ? L - run : run;
  const ops = f.openings.filter((o) => o.wallId === w.id);
  if (ops.some((o) => (fromB ? o.t1 > cut : o.t0 < cut))) return null;
  const mid = at(w, cut, L);
  const tail: Wall = { ...w, id: `${w.id}-g`, a: fromB ? mid : { ...w.a }, b: fromB ? { ...w.b } : mid, joinedA: true, joinedB: true };
  if (fromB) w.b = { ...mid };
  else {
    w.a = { ...mid };
    for (const o of ops) {
      o.t0 -= cut;
      o.t1 -= cut;
    }
  }
  f.walls.push(tail);
  return tail;
}

/** 囲いの塀の高さの書き込みを、中庭のある階の囲いの壁に入れる。読んだ高さ（mm）を返す */
export function applyFenceHeights(f: NoteFloor, texts: { str: string; x: number; y: number }[]): number[] {
  const read: number[] = [];
  if (f.level !== 1 || !f.rooms.some((r) => r.type === 'balcony' && /庭/.test(r.name))) return read;
  for (const t of texts) {
    const mm = fenceHeightNote(t.str);
    if (mm == null) continue;
    const free = f.walls.filter((w) => w.topMm == null && lenOf(w) >= 600 && wallStandsOutdoors(f, w));
    const first = free.map((w) => ({ w, d: distPointSegment(t, w.a, w.b) })).sort((p, q) => p.d - q.d)[0];
    if (!first || first.d > 3000) continue;
    const group = [first.w];
    for (let i = 0; i < group.length; i++) {
      const g = group[i];
      for (const w of [...f.walls]) {
        if (group.includes(w) || w.topMm != null) continue;
        const reach = (g.thickness + w.thickness) / 2 + 40;
        const p = [w.a, w.b].find((q) => distPointSegment(q, g.a, g.b) <= reach);
        if (!p) continue;
        if (free.includes(w)) group.push(w);
        else {
          const tail = splitFenceTail(f, w, p);
          if (tail) group.push(tail);
        }
      }
    }
    for (const w of group) w.topMm = mm - f.elevation;
    read.push(mm);
  }
  return read;
}
