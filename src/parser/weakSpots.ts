/**
 * 読み取りの根拠が弱い所（読み方のスイッチ weakSpotMarks）。読みは変えず、場所と理由だけを Floor.weakSpots に残す。
 * 画面の印（core/readingDoubt.ts）がこれを読む。
 *
 *  - 文字と記号が食い違う開口: 引戸と読んだ所に開き戸の弧がある／戸に通り口の印が無い／印があるのに戸が無い／ほかの窓には札があるのに札が無い
 *  - 根拠の少ない壁: 図面のほかの壁は塗ってあるのに、塗りも柱の印も無い
 *  - 手がかり無しで引いた境: 名前のある 2 室の間に、壁も戸も線も床の高さの違いも無い
 */
import type { Floor, Opening, Room, Vec2, Wall, WeakSpot } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { parseLevelMark } from './heightNotes';
import { readOpeningTags } from './openingTags';
import { leafRuns } from './leafRuns';
import { detectPassMarks, marksCrossing } from './passMarks';
import { connectionAcross, sharedEdges } from './tatamiCheck';
import { wallEvidence, type EvidenceWall } from './wallEvidence';
import type { Arc, Seg } from './walls';
import { intervalsLength, mergeIntervals, pointInPolygon } from '../core/geometry';

const len = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

interface Drawn {
  segs: Seg[];
  arcs: Arc[];
  texts: { str: string; x: number; y: number; angle: number; size: number }[];
  wallPolys: Vec2[][];
}

export function weakSpots(f: Pick<Floor, 'walls' | 'openings' | 'rooms' | 'planItems'>, plan: Drawn): WeakSpot[] {
  const out: WeakSpot[] = [];
  const marks = detectPassMarks(plan.segs, plan.arcs);
  const byId = new Map(f.walls.map((w) => [w.id, w]));
  const spans = f.openings.flatMap((o) => {
    const w = byId.get(o.wallId);
    if (!w) return [];
    const L = len(w.a, w.b) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const at = (t: number) => ({ x: w.a.x + u.x * t, y: w.a.y + u.y * t });
    return [{ o, w, u, a: at(o.t0), b: at(o.t1), mid: at((o.t0 + o.t1) / 2) }];
  });
  type Span = (typeof spans)[number];
  const isDoor = (o: Opening) => o.kind === 'door' || o.kind === 'sliding' || o.kind === 'entrance';
  const doors = spans.filter((s) => isDoor(s.o));
  const add = (rule: WeakSpot['rule'], at: Vec2, reason: string, target?: WeakSpot['target']) => out.push({ rule, at, reason, ...(target ? { target } : {}) });
  const word = { door: '開き戸', sliding: '引戸', entrance: '玄関ドア', window: '窓', shutter: 'シャッター', open: '開口' } as const;

  // 通り口の印と戸
  const hasMark = (s: Span) => marksCrossing(marks, s.w.a, s.w.b, s.o.t0, s.o.t1, 40) > 0;
  const usesMarks = doors.length >= 4 && doors.filter(hasMark).length >= doors.length * 0.7;
  // 開き戸の弧: 一方の端が開口の端（閉じた戸の先）、もう一方が、反対の端（吊元）から戸の幅だけ離れた所（開いた戸の先。45 度で止めて描くこともある）
  const swings = (s: Span, q: Arc) => {
    const w = s.o.t1 - s.o.t0;
    return [[q.p0, q.p3], [q.p3, q.p0]].some(([tip, open]) =>
      [[s.a, s.b], [s.b, s.a]].some(([jamb, hinge]) => {
        const d = { x: open.x - hinge.x, y: open.y - hinge.y };
        const out = Math.abs(-d.x * s.u.y + d.y * s.u.x);
        return len(tip, jamb) < 170 && Math.abs(Math.hypot(d.x, d.y) - w) < w * 0.25 && out > w * 0.55;
      }),
    );
  };
  // ほかの開き戸の弧は数えない
  const arcOf = (s: Span) => plan.arcs.some((q) => swings(s, q) && !doors.some((k) => k !== s && k.o.kind !== 'sliding' && swings(k, q)));
  const runs = leafRuns(plan.segs, marks);
  /** 引戸の板: 開口の線の上を通る、幅の 7 割から 1.4 倍の実線 */
  const leafOf = (s: Span) => {
    const h = Math.abs(s.u.x) > 0.99;
    if (!h && Math.abs(s.u.y) < 0.99) return true;
    const [k, o] = h ? (['y', 'x'] as const) : (['x', 'y'] as const);
    if (runs.some((r) => r.h === h && Math.abs(r.o - s.mid[k]) < 130 && Math.min(r.t1, Math.max(s.a[o], s.b[o])) - Math.max(r.t0, Math.min(s.a[o], s.b[o])) > 300)) return true;
    const w = s.o.t1 - s.o.t0;
    return plan.segs.some((q) => q.source === 'stroke' && !q.dashed && Math.abs(q.a[k] - q.b[k]) < 3 && Math.abs(q.a[k] - s.mid[k]) < 130 && len(q.a, q.b) > w * 0.7 && len(q.a, q.b) < w * 1.4 && Math.abs((q.a[o] + q.b[o]) / 2 - s.mid[o]) < w);
  };
  for (const s of doors) {
    const f0 = { mark: !usesMarks || hasMark(s), arc: arcOf(s), leaf: leafOf(s), conf: s.o.confidence ?? 1 };
    const me = { type: 'opening', id: s.o.id } as const;
    if (!f0.mark && (f0.conf <= 0.7 || (s.o.kind === 'door' && !f0.arc))) add('door-no-mark', s.mid, `ほかの戸には通り口の印があるのに、この${word[s.o.kind]}には印がなく、線もはっきりしません`, me);
    else if (s.o.kind === 'sliding' && f0.arc) add('kind-clash', s.mid, '引戸と読みましたが、弧も描かれています。開き戸か折れ戸かもしれません', me);
    else if (s.o.kind === 'door' && !f0.arc && !f0.leaf && f0.conf <= 0.7) add('kind-clash', s.mid, '開き戸と読みましたが、弧も戸の線も描かれていません', me);
  }
  // 札で書き分ける図面の、札の無い窓
  const wins = spans.filter((s) => s.o.kind === 'window' && s.w.exterior);
  const tags = readOpeningTags(plan.texts as never);
  const tagOf = (s: Span) => tags.some((t) => Math.abs(s.o.t1 - s.o.t0 - t.width) < Math.max(200, t.width * 0.15) && Math.abs((t.x - s.mid.x) * s.u.x + (t.y - s.mid.y) * s.u.y) < (s.o.t1 - s.o.t0) / 2 + 700 && Math.abs(-(t.x - s.mid.x) * s.u.y + (t.y - s.mid.y) * s.u.x) < 2600);
  const tagged = wins.filter(tagOf).length;
  if (tagged >= 4 && tagged >= wins.length * 0.5) for (const s of wins) if (!tagOf(s) && s.o.t1 - s.o.t0 < 560) add('window-no-tag', s.mid, 'ほかの窓には大きさの札があるのに、この幅の狭い窓には札がありません。壁の線を読んだかもしれません', { type: 'opening', id: s.o.id });

  // 根拠の少ない壁
  const ev = f.walls.map((w) => {
    const L = len(w.a, w.b) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const n = { x: -u.y, y: u.x };
    const t0 = w.a.x * u.x + w.a.y * u.y;
    const e: EvidenceWall = { a: w.a, b: w.b, u, n, d: w.thickness, t0, t1: t0 + L, o: w.a.x * n.x + w.a.y * n.y, openings: f.openings.filter((o) => o.wallId === w.id).map((o) => ({ t0: t0 + o.t0, t1: t0 + o.t1, kind: o.kind })), joinedA: !!w.joinedA, joinedB: !!w.joinedB };
    return { w, L, e: wallEvidence(e, plan.segs, plan.wallPolys, []) };
  });
  const total = ev.reduce((s, q) => s + q.e.solid, 0);
  const filled = ev.reduce((s, q) => s + q.e.solid * q.e.fill, 0);
  for (const q of ev) {
    const mid = { x: (q.w.a.x + q.w.b.x) / 2, y: (q.w.a.y + q.w.b.y) / 2 };
    if (q.e.solid < 450) continue;
    // 部屋に面していない壁（門塀・車の絵）は見ない
    const n = { x: -(q.w.b.y - q.w.a.y) / q.L, y: (q.w.b.x - q.w.a.x) / q.L };
    if (![250, -250].some((k) => f.rooms.some((r) => pointInPolygon({ x: mid.x + n.x * k, y: mid.y + n.y * k }, r.polygon)))) continue;
    if (plan.texts.some((t) => /^薄壁$/.test(t.str.normalize('NFKC').replace(/\s/g, '')) && len(t, mid) < 700)) continue;
    if (filled > total * 0.7 && q.e.fill < 0.15 && !q.e.posts) add('bare-wall', mid, 'ほかの壁は塗ってあるのに、ここは線だけです。壁か、腰壁・手すりか見てください', { type: 'wall', id: q.w.id });
  }

  // 部屋の用途と合わない設備・足りない設備
  const items = f.planItems ?? [];
  const roomAt = (p: Vec2) => f.rooms.find((r) => pointInPolygon(p, r.polygon));
  for (const it of items) {
    const r = roomAt(it);
    const odd = it.kind === 'toilet' ? !r || !['toilet', 'washroom', 'bath'].includes(r.type) : it.kind === 'washstand' ? !!r && ['storage', 'closet', 'other', ...OUTDOOR_TYPES].includes(r.type) : false;
    if (odd) add('odd-fixture', { x: it.x, y: it.y }, `${it.kind === 'toilet' ? '便器' : '洗面台'}と読みましたが、${r ? `「${r.name}」の中です` : '部屋の外です'}。ほかの物の形かもしれません`, r ? { type: 'room', id: r.id } : undefined);
  }

  // 手がかり無しで引いた境
  const level = (r: Room) => plan.texts.map((t) => ({ t, v: parseLevelMark(t.str.replace(/\s+/g, '')) })).find((q) => q.v?.strength === 'fl' && pointInPolygon(q.t, r.polygon))?.v?.value;
  const inner = f.rooms.filter((r) => !OUTDOOR_TYPES.includes(r.type) && r.type !== 'stairs' && r.type !== 'void');
  inner.forEach((a, i) =>
    inner.slice(i + 1).forEach((b) => {
      const plain = f.openings.filter((o) => o.kind === 'open');
      for (const e of sharedEdges(a.polygon, b.polygon)) {
        if (e.len < 600 || connectionAcross(e, f.walls as Wall[], plain).wall) continue;
        const h = Math.abs(e.p.y - e.q.y) < 60;
        const [k, o] = h ? (['y', 'x'] as const) : (['x', 'y'] as const);
        const [lo, hi] = [Math.min(e.p[o], e.q[o]), Math.max(e.p[o], e.q[o])];
        const on = plan.segs.filter((s) => Math.abs(s.a[k] - s.b[k]) < 3 && Math.abs(s.a[k] - e.p[k]) < 90).map((s) => [Math.max(lo, Math.min(s.a[o], s.b[o])), Math.min(hi, Math.max(s.a[o], s.b[o]))] as [number, number]).filter(([p, q]) => q > p);
        const drawn = intervalsLength(mergeIntervals(on, 60));
        const [la, lb] = [level(a), level(b)];
        if (drawn > e.len * 0.6 || (la != null && lb != null && la !== lb)) continue;
        add('bare-border', { x: (e.p.x + e.q.x) / 2, y: (e.p.y + e.q.y) / 2 }, `「${a.name}」と「${b.name}」の間に壁も戸も線もありません。境の位置は推定です`, { type: 'room', id: a.id });
      }
    }),
  );
  return out;
}
