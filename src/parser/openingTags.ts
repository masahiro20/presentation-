/**
 * 窓の札を、弧や線の形より強い根拠にする（読み方のスイッチ openingTagFirst）。
 *
 *  1. 品番（5 桁の呼称、尺の呼称「JK2045L」）や「FIX」「横辷り」「引違い」の札が付いた開口は窓。開いた線（弧）が描かれていても窓
 *     - 高さが 1.9m 以上の呼称（勝手口・テラスドア）で、窓の名前の無い札は、窓の根拠にしない
 *  2. 外壁の窓の半分以上（4 か所以上）に札がある図面で、札の無い「窓」:
 *     - 倉庫・車庫・土間に面した、戸の幅の線の建具は引戸
 *     - 壁の帯の中に線があるだけ（確信度 0.7 以下）のものは窓にしない
 */
import type { Opening, Room, Vec2, Wall } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { parseSashCode, parseSashKind } from './labels';
import type { TagText } from './sashTags';

export interface OpeningTag {
  width: number;
  height: number;
  /** 窓の名前（FIX・すべり出し・引違い）が付いているか */
  named: boolean;
  /** 「×2」「×3」 */
  count: number;
  x: number;
  y: number;
}

const SHAKU = 303;
const clean = (s: string) => s.normalize('NFKC').replace(/[()\s]/g, '');
const windowWord = (s: string) => /^FIX|^はめ殺|^嵌め殺|辷り|すべり出し|(横|縦)滑り|引違/i.test(s) || parseSashKind(s) === 'fix';
/** 尺の呼称: 英字 2 文字＋幅 2 桁＋高さ 2 桁（尺の 10 倍）。JK2045 = 2.0 尺 × 4.5 尺 */
function shakuCode(s: string): { width: number; height: number; count: number } | null {
  const m = /^[A-Z]{2}(\d{2})(\d{2})[A-Z]{0,2}(?:[×xX*](\d))?$/.exec(s);
  if (!m) return null;
  const width = (Number(m[1]) / 10) * SHAKU;
  const height = (Number(m[2]) / 10) * SHAKU;
  return width >= 300 && width <= 3700 && height >= 300 && height <= 2500 ? { width, height, count: Number(m[3] ?? 1) } : null;
}

export function readOpeningTags(texts: TagText[]): OpeningTag[] {
  const out: OpeningTag[] = [];
  for (const t of texts) {
    const s = clean(t.str);
    // 「16507 Fix窓」のように 1 行に書いた札
    const one = /^(\d{5,6})(.*)$/.exec(s);
    // 6 桁は幅・高さとも 3 桁（060057 = 600 × 570）
    const six = one?.[1].length === 6 ? { width: Number(one[1].slice(0, 3)) * 10, height: Number(one[1].slice(3)) * 10 } : null;
    const five = six && six.width >= 300 && six.width <= 4500 && six.height >= 200 && six.height <= 2700 ? six : one?.[1].length === 6 ? null : parseSashCode(one ? one[1] : s);
    const shaku = five ? null : shakuCode(s);
    const v = five ?? shaku;
    if (!v || out.some((q) => Math.abs(q.x - t.x) < 40 && Math.abs(q.y - t.y) < 40)) continue;
    const c = Math.cos(t.angle);
    const n = Math.sin(t.angle);
    const named =
      (!!one && windowWord(one[2])) ||
      texts.some((q) => {
        if (q === t || Math.abs(Math.sin(q.angle - t.angle)) > 0.1 || !windowWord(clean(q.str))) return false;
        const along = Math.abs((q.x - t.x) * c + (q.y - t.y) * n);
        const across = Math.abs(-(q.x - t.x) * n + (q.y - t.y) * c);
        return along <= t.size * 1.6 && across <= t.size * 2 && across >= t.size * 0.5;
      });
    out.push({ ...v, named, count: shaku?.count ?? 1, x: t.x, y: t.y });
  }
  return out;
}

const STORE: Room['type'][] = ['storage', 'garage', 'carport'];

export function tagsBeforeArcs(f: { walls: Wall[]; openings: Opening[]; rooms: Room[] }, texts: TagText[]): string[] {
  const notes: string[] = [];
  const tags = readOpeningTags(texts);
  if (!tags.length) return notes;
  const walls = new Map(f.walls.map((w) => [w.id, w]));
  const place = (o: Opening) => {
    const w = walls.get(o.wallId);
    if (!w) return null;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (o.t0 + o.t1) / 2;
    return { w, u, mid: { x: w.a.x + u.x * t, y: w.a.y + u.y * t }, width: o.t1 - o.t0 };
  };
  const pairs: { o: Opening; tag: OpeningTag; cost: number }[] = [];
  for (const o of f.openings) {
    const p = place(o);
    if (!p || o.kind === 'shutter') continue;
    for (const tag of tags) {
      const dw = p.width - tag.width;
      // 高さが 1.9m に届かない呼称の開口は、人の出入りする戸ではない（玄関の候補でも窓）
      if (o.kind === 'entrance' && tag.height >= 1900) continue;
      if (dw < -90 || dw > Math.max(170, tag.width * 0.1)) continue;
      const dx = tag.x - p.mid.x;
      const dy = tag.y - p.mid.y;
      const over = Math.max(0, Math.abs(dx * p.u.x + dy * p.u.y) - p.width / 2);
      const across = Math.abs(-dx * p.u.y + dy * p.u.x);
      if (across > 2600 || over > 700) continue;
      pairs.push({ o, tag, cost: across + over * 1.5 + Math.abs(dw - 50) * 2 });
    }
  }
  pairs.sort((a, b) => a.cost - b.cost);
  const left = new Map(tags.map((t) => [t, t.count]));
  const own = new Map<Opening, OpeningTag>();
  for (const { o, tag } of pairs) {
    if (own.has(o) || !left.get(tag)) continue;
    own.set(o, tag);
    left.set(tag, left.get(tag)! - 1);
  }
  let turned = 0;
  for (const [o, tag] of own) {
    if (o.kind === 'window' || (!tag.named && tag.height >= 1900)) continue;
    // 開いた線が描かれた開口・線の読めなかった開口。室内の引戸は、窓の名前のある札のときだけ
    if (o.kind === 'sliding' && !tag.named) continue;
    const sill = Math.max(0, 2000 - Math.round(tag.height));
    Object.assign(o, { kind: 'window', sill, height: Math.round(tag.height), windowStyle: sill < 300 ? 'hakidashi' : 'koshi' });
    delete o.hingeAtStart;
    delete o.swingSide;
    turned++;
  }
  (globalThis as { __tagTrace?: string[] }).__tagTrace?.push(...tags.map((t) => `札 ${Math.round(t.width)}x${Math.round(t.height)} ${t.named ? '名' : ''}x${t.count} 残${left.get(t)} @${Math.round(t.x)},${Math.round(t.y)}`), ...f.openings.map((o) => `${o.kind} ${Math.round(o.t1 - o.t0)} 確${o.confidence} 外${walls.get(o.wallId)?.exterior} ${own.has(o) ? '札' : '-'} @${place(o) ? `${Math.round(place(o)!.mid.x)},${Math.round(place(o)!.mid.y)}` : ''}`));
  if (turned) notes.push(`窓の札（品番・FIX など）が付いた開口 ${turned} か所を、開いた線の有無によらず窓として読みました`);

  // 札で書き分けている図面: 外壁の窓の半分以上（4 か所以上）に札がある
  const outer = f.openings.filter((o) => o.kind === 'window' && walls.get(o.wallId)?.exterior);
  const tagged = outer.filter((o) => own.has(o)).length;
  if (tagged < 4 || tagged < outer.length * 0.5) return notes;
  const spare = tags.filter((t) => left.get(t));
  // 札の幅の半分ほどしか読めていない窓: 同じ壁の札の側へ、札の幅まで伸ばす（ほかの開口の手前まで）
  let widened = 0;
  for (const o of outer) {
    if (own.has(o)) continue;
    const p = place(o)!;
    const tag = spare.find((t) => {
      const dx = t.x - p.mid.x;
      const dy = t.y - p.mid.y;
      return left.get(t) && t.named && p.width < t.width * 0.7 && Math.abs(dx * p.u.x + dy * p.u.y) <= t.width && Math.abs(-dx * p.u.y + dy * p.u.x) <= 1500;
    });
    if (!tag) continue;
    const dir = (tag.x - p.mid.x) * p.u.x + (tag.y - p.mid.y) * p.u.y > 0 ? 1 : -1;
    const t0 = dir > 0 ? o.t0 : o.t1 - tag.width;
    const t1 = dir > 0 ? o.t0 + tag.width : o.t1;
    const L = Math.hypot(p.w.b.x - p.w.a.x, p.w.b.y - p.w.a.y);
    if (t0 < 0 || t1 > L || f.openings.some((q) => q !== o && q.wallId === o.wallId && q.t0 < t1 && q.t1 > t0)) continue;
    o.t0 = t0;
    o.t1 = t1;
    own.set(o, tag);
    left.set(tag, 0);
    widened++;
  }
  if (widened) notes.push(`札の幅より狭く読んでいた窓 ${widened} か所を、札の幅に合わせました`);
  /** 近くに、まだ当てていない札らしい文字がある（読めない書き方の札のこともある） */
  const nearTag = (q: Vec2) => spare.some((t) => left.get(t) && Math.hypot(t.x - q.x, t.y - q.y) < 2600) || texts.some((t) => Math.hypot(t.x - q.x, t.y - q.y) < 2600 && (windowWord(clean(t.str)) || /^\d{5}$/.test(clean(t.str))) && !tags.some((g) => !left.get(g) && Math.hypot(g.x - t.x, g.y - t.y) < 500));
  const roomAt = (q: Vec2) => f.rooms.find((r) => pointInPolygon(q, r.polygon));
  const drop = new Set<Opening>();
  for (const o of outer) {
    if (own.has(o) || o.heightFrom) continue;
    const p = place(o)!;
    const side = (s: number) => roomAt({ x: p.mid.x - p.u.y * s, y: p.mid.y + p.u.x * s });
    const inner = side(p.w.thickness / 2 + 150) ?? side(-p.w.thickness / 2 - 150);
    if (inner && STORE.includes(inner.type) && p.width >= 1200 && (o.confidence ?? 1) > 0.7) {
      Object.assign(o, { kind: 'sliding', sill: 0, height: 2000 });
      delete o.windowStyle;
      notes.push(`${inner.name}: 札の無い、幅の広い建具を引戸として読みました（要確認）`);
    } else if ((o.confidence ?? 1) <= 0.7 && !nearTag(p.mid)) drop.add(o);
  }
  if (drop.size) {
    for (let i = f.openings.length - 1; i >= 0; i--) if (drop.has(f.openings[i])) f.openings.splice(i, 1);
    notes.push(`窓に札を付けている図面で、札の無い細い線 ${drop.size} か所は窓にしていません（要確認）`);
  }
  return notes;
}
