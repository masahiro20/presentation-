/**
 * ニッチ（壁のくぼみ）を、「ニッチ」の注記と、壁の中に描かれた浅い四角から読む。
 *
 * 平面詳細図の描き方: くぼみの奥の線は、仕上げの厚み（5〜30mm）だけ外に、少し長いもう 1 本の線を伴う。部屋に開いた側には、その線が無い。
 * これまでは、くぼみの所で壁の面の線が切れているのを「素通しの開口」と読み、3D の壁に向こうの部屋まで抜ける穴があいていた。
 * 注記と四角の両方があるときだけニッチにし、その場所の素通しの開口を取り消す（注記だけ・ふかし壁の中だけのものは置かない）。
 * 位置・幅・奥行は図面の線、下端と高さは注記にあればその値（「FL+800」「H750」）、無ければ標準の高さで仮に置き、要確認に出す。
 *
 * くぼみを作れない「ニッチ＋扉」なども、向こうの部屋へ抜ける開口が残るのは誤りなので、壁に戻して要確認に出す（fillNicheHoles）。
 *
 * globalThis.__NO_NICHE_MARKS = true で読まない（元の動き）。globalThis.__NO_NICHE_FILL = true で、作れないニッチの開口を残す。
 */
import type { HeightNote, Niche, Opening, Vec2, Wall } from '../core/types';
import { wallSpan } from '../core/niche';
import { leaderTips, noteBlock, type MarkText } from './shelfMarks';

type Seg = { a: Vec2; b: Vec2; dashed?: boolean };
type Line = { o: 'h' | 'v'; c: number; lo: number; hi: number };

/** 高さの書いていないニッチの、仮の下端（床から）と高さ (mm) */
export const NICHE_SILL = 1000;
export const NICHE_HEIGHT = 400;

const nfkc = (s: string) => s.normalize('NFKC').replace(/\s+/g, '');

/** ニッチの注記か（設計士の感想の文・扉の付くもの・ふかし壁は除く）。下端と高さが書いてあれば値も */
export function parseNicheLabel(lines: string[]): { sill?: number; height?: number } | null {
  const head = nfkc(lines[0] ?? '');
  if (!/ニッチ/.test(head) || /です|ます|扉|フカシ|ふかし/.test(head)) return null;
  const all = lines.map(nfkc).join('/');
  const s = /FL\+?(\d{3,4})(?!\d)/i.exec(all);
  const h = /(?:^|[^A-Z])H=?(\d{3,4})(?!\d)/i.exec(all);
  const [sill, height] = [s ? Number(s[1]) : NaN, h ? Number(h[1]) : NaN];
  return { ...(sill >= 100 && sill <= 2200 ? { sill } : {}), ...(height >= 100 && height <= 2400 ? { height } : {}) };
}

/** 壁の中の浅い四角（くぼみ）。mouth = 開いた側の線の位置、back = 奥の線の位置 */
export function recessBoxes(segs: Seg[]): { o: 'h' | 'v'; lo: number; hi: number; mouth: number; back: number }[] {
  const lines: Line[] = [];
  for (const s of segs) {
    const [dx, dy] = [Math.abs(s.a.x - s.b.x), Math.abs(s.a.y - s.b.y)];
    if (Math.max(dx, dy) < 180 || Math.max(dx, dy) > 2800 || Math.min(dx, dy) > 2) continue;
    const o = dy < dx ? 'h' : 'v';
    const [c, p, q] = o === 'h' ? [s.a.y, s.a.x, s.b.x] : [s.a.x, s.a.y, s.b.y];
    lines.push({ o, c, lo: Math.min(p, q), hi: Math.max(p, q) });
  }
  const skin = (l: Line, sg: number) => lines.some((q) => q.o === l.o && (q.c - l.c) * sg > 4 && (q.c - l.c) * sg < 32 && l.lo - q.lo > 3 && l.lo - q.lo < 32 && q.hi - l.hi > 3 && q.hi - l.hi < 32);
  const out: ReturnType<typeof recessBoxes> = [];
  for (const back of lines)
    for (const m of lines) {
      const d = Math.abs(m.c - back.c);
      if (m.o !== back.o || d < 60 || d > 200 || Math.abs(m.lo - back.lo) > 15 || Math.abs(m.hi - back.hi) > 15) continue;
      const sg = Math.sign(back.c - m.c);
      if (!skin(back, sg) || skin(m, -sg)) continue;
      if (!out.some((b) => b.o === back.o && Math.abs(b.back - back.c) < 6 && Math.abs(b.lo - back.lo) < 16 && Math.abs(b.hi - back.hi) < 16)) out.push({ o: back.o, lo: back.lo, hi: back.hi, mouth: m.c, back: back.c });
    }
  return out;
}

/**
 * くぼみを作れなかったニッチの注記: 注記（か引出線の先）が前にあり、壁の中に閉じた四角（同じ長さの実線 2 本）が開口の幅いっぱいに描かれた開口は、
 * くぼみを読み違えたもの。壁に戻す。四角の無い開口（本物の通り抜け）と、窓・外壁は残す。
 * 扉の付くニッチの注記だけが対象: 「ふかし壁＋ニッチ」のくぼみは壁の手前のふかしの中にあり、そばの壁の閉じた四角は FIX 窓の枠だった（呼ぶ側で除く）
 */
export function fillNicheHoles(at: Vec2[], segs: Seg[], walls: Wall[], openings: Opening[]): Opening[] {
  if ((globalThis as { __NO_NICHE_FILL?: boolean }).__NO_NICHE_FILL) return [];
  return openings.filter((o) => {
    if (o.kind !== 'open' && o.kind !== 'door') return false;
    const w = walls.find((q) => q.id === o.wallId);
    const L = w ? Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) : 0;
    if (!w || w.exterior || L < 200) return false;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const tv = (p: Vec2) => ({ t: (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y, v: (p.y - w.a.y) * u.x - (p.x - w.a.x) * u.y });
    if (!at.map(tv).some((p) => p.t > o.t0 && p.t < o.t1 && Math.abs(p.v) < w.thickness / 2 + 400)) return false;
    const across = segs
      .filter((s) => !s.dashed)
      .map((s) => [tv(s.a), tv(s.b)])
      .filter(([p, q]) => Math.abs(p.v - q.v) < 3 && Math.abs(p.v) < w.thickness / 2 + 40)
      .map(([p, q]) => ({ v: p.v, lo: Math.min(p.t, q.t), hi: Math.max(p.t, q.t) }))
      .filter((l) => Math.min(l.hi, o.t1) - Math.max(l.lo, o.t0) > (o.t1 - o.t0) * 0.85 && l.hi - l.lo < (o.t1 - o.t0) * 1.4);
    return across.some((p) => across.some((q) => q.v - p.v >= 60 && q.v - p.v <= 200 && Math.abs(p.lo - q.lo) < 15 && Math.abs(p.hi - q.hi) < 15));
  });
}

export function readNicheMarks(texts: MarkText[], segs: Seg[], walls: Wall[], openings: Opening[], level: number): { niches: Niche[]; openings: Opening[]; notes: HeightNote[]; trace: string[] } {
  const res = { niches: [] as Niche[], openings, notes: [] as HeightNote[], trace: [] as string[] };
  if ((globalThis as { __NO_NICHE_MARKS?: boolean }).__NO_NICHE_MARKS) return res;
  for (const t of texts) {
    if (!/ニッチ/.test(nfkc(t.str))) continue;
    const label = parseNicheLabel(noteBlock(t, texts).map((q) => q.str));
    const near = segs.filter((s) => Math.abs(s.a.x - t.x) < 6000 && Math.abs(s.a.y - t.y) < 6000);
    const at = [...leaderTips(t, near), { x: t.x, y: t.y }];
    // くぼみを作らないとき: 読み違えの開口だけ壁に戻す
    const fill = () => {
      const s = nfkc(t.str);
      const holes = !/扉|戸/.test(s) || /です|ます|フカシ|ふかし/.test(s) ? [] : fillNicheHoles(at, near, walls, res.openings);
      if (!holes.length) return;
      res.openings = res.openings.filter((o) => !holes.includes(o));
      res.notes.push({ kind: 'nicheFilled', state: 'ask', text: nfkc(t.str), x: Math.round(t.x), y: Math.round(t.y) });
      say(`くぼみは作らず、壁を抜ける開口を壁に戻した（${holes.map((o) => `${o.kind} ${Math.round(o.t1 - o.t0)}`).join('・')}）`);
    };
    const say = (s: string) => res.trace.push(`${level}F ニッチの注記「${nfkc(t.str)}」: ${s}`);
    if (!label) {
      fill();
      continue;
    }
    const boxes = recessBoxes(near)
      .map((b) => {
        const gap = Math.min(
          ...at.map((p) => {
            const [u, v] = b.o === 'h' ? [p.x, p.y] : [p.y, p.x];
            return Math.hypot(Math.max(b.lo - u, u - b.hi, 0), Math.max(Math.min(b.mouth, b.back) - v, v - Math.max(b.mouth, b.back), 0));
          }),
        );
        return { b, gap };
      })
      .filter((x) => x.gap <= 300)
      .sort((p, q) => p.gap - q.gap);
    const b = boxes[0]?.b;
    if (!b) {
      say('壁の中のくぼみの線が見つからない');
      fill();
      continue;
    }
    const P = (u: number, v: number): Vec2 => (b.o === 'h' ? { x: u, y: v } : { x: v, y: u });
    const mid = P((b.lo + b.hi) / 2, (b.mouth + b.back) / 2);
    const host = walls.find((w) => wallSpan(w, P(b.lo, b.mouth), P(b.hi, b.mouth), mid));
    if (!host) {
      say('くぼみのある壁が無い（ふかし壁の中など）');
      fill();
      continue;
    }
    if (res.niches.some((n) => Math.hypot((n.a.x + n.b.x) / 2 - mid.x, (n.a.y + n.b.y) / 2 - mid.y) < 200)) continue;
    const [t0, t1] = wallSpan(host, P(b.lo, b.mouth), P(b.hi, b.mouth), mid)!;
    const on = res.openings.filter((o) => o.wallId === host.id && Math.min(o.t1, t1) - Math.max(o.t0, t0) > 30);
    // 線の切れ目を素通しと読んだ開口は、取り消す。窓・戸と重なるときは置かない
    const mine = on.filter((o) => o.kind === 'open' && Math.min(o.t1, t1) - Math.max(o.t0, t0) > (o.t1 - o.t0) * 0.5);
    if (mine.length < on.length) {
      say('窓・戸と重なる');
      fill();
      continue;
    }
    const dir = b.o === 'h' ? { x: 0, y: Math.sign(b.back - b.mouth) } : { x: Math.sign(b.back - b.mouth), y: 0 };
    const guess = label.sill == null || label.height == null;
    const niche: Niche = { id: `nc${level}_${res.niches.length + 1}`, a: P(b.lo, b.mouth), b: P(b.hi, b.mouth), dir, depth: Math.round(Math.abs(b.back - b.mouth)), sill: label.sill ?? NICHE_SILL, height: label.height ?? NICHE_HEIGHT, ...(guess ? { guess: true } : {}), text: nfkc(t.str) };
    res.niches.push(niche);
    if (mine.length) res.openings = res.openings.filter((o) => !mine.includes(o));
    if (guess) res.notes.push({ kind: 'niche', state: 'ask', text: niche.text!, x: Math.round(mid.x), y: Math.round(mid.y) });
    say(`幅 ${Math.round(b.hi - b.lo)}・奥行 ${niche.depth}・FL+${niche.sill}〜${niche.sill + niche.height}${guess ? '（高さは仮）' : ''}${mine.length ? '。素通しの開口を取り消し' : ''}`);
  }
  return res;
}
