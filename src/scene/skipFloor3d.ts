/**
 * スキップフロア（core/skipFloor.ts）の 3D: 床・段・手すりと、まわりの壁の足元・頭・開口の高さ。
 * 部屋の床の仕上げ・家具・天井は、今までの部屋の仕組み（building.ts・furniture.ts）が作る。
 */
import * as THREE from 'three';
import type { Floor, Opening, Vec2, Wall } from '../core/types';
import type { BuildingModel } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { MID_FLOOR_THICK, midLevelsOf, midOffset } from '../core/midLevels';
import { deckOfRoom, openSide, skipGuards, skipSteps, type SkipDeck } from '../core/skipFloor';
import type { MeshBuilder } from './meshBuilder';

const MM = 0.001;

/** スキップフロアに接する壁の直し（その階の床から mm） */
export interface SkipWallMod {
  /** 足元 */
  bottom?: number;
  /** 頭 */
  top?: number;
  /** 吹抜の側の手すりに替わる壁の、立つ床 */
  floor?: number;
}

/** 壁をスキップフロアの角で切り、区間ごとの足元・頭と、開口を上げ下げする量を出す。関わりの無い壁はそのまま返す */
export function splitAtSkip(model: BuildingModel, decks: SkipDeck[], f: Floor, w: Wall, ops: Opening[], ceilingMm: (w: Wall) => number): { w: Wall; ops: Opening[]; mod?: SkipWallMod; shift: Map<Opening, number> }[] {
  const none = new Map<Opening, number>();
  /** 開口を、床に合わせて上げ下げする（q = 写し）。頭の上に収まらない分は高さを詰める */
  const moved = (o: Opening, q: Opening, v: { mod?: SkipWallMod; lift: number }, head: number, shift: Map<Opening, number>): Opening => {
    let lift = o.kind === 'entrance' || o.kind === 'shutter' ? 0 : v.lift;
    // 外の壁の窓を下げるのは、上の階の床まで（下の階の壁には掛けない）。外へ出る戸は上の階の床のまま
    if (w.exterior && lift < 0) lift = o.kind === 'window' ? Math.max(lift, -o.sill) : 0;
    if (lift) q.height = Math.max(300, Math.min(o.height, head - lift - o.sill - 30));
    else if (v.mod?.top != null) q.height = Math.max(300, Math.min(o.height, head - o.sill - 30));
    if (lift) shift.set(q, lift);
    return q;
  };
  const mine = decks.filter((d) => d.g.level === f.level || (d.lo.level === f.level && d.m.in === 'up'));
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
  if (!mine.length || w.arc || L < 30) return [{ w, ops, shift: none }];
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const at = (t: number, o = 0): Vec2 => ({ x: w.a.x + u.x * t - u.y * o, y: w.a.y + u.y * t + u.x * o });
  const side = w.thickness / 2 + 80;
  const lower = model.floors.find((x) => x.level === f.level - 1);
  const up = model.floors.find((x) => x.level === f.level + 1);
  const look = (t: number) => {
    const s = [1, -1].map((k) => {
      const p = at(t, side * k);
      const room = f.rooms.find((r) => pointInPolygon(p, r.polygon));
      const deck = deckOfRoom(mine, room, f);
      const read = lower && !deck ? midLevelsOf(lower).find((m) => pointInPolygon(p, m.polygon)) : undefined;
      const over = mine.find((d) => d.lo.level === f.level && d.m.in === 'up' && pointInPolygon(p, d.room.polygon));
      return { room, deck, off: deck ? deck.room.floorOffset! : read ? midOffset(read, f.elevation - lower!.elevation) - (f.elevation - lower!.elevation) : 0, over };
    });
    const mod: SkipWallMod = {};
    const hasDeck = s.some((q) => q.deck);
    if (!w.exterior) {
      if (hasDeck) {
        const low = Math.min(...s.map((q) => q.off));
        if (low < 0) mod.bottom = low - MID_FLOOR_THICK;
        const d = s.find((q) => q.deck);
        if (s.some((q) => q.room?.type === 'void')) mod.floor = d!.off;
      }
      const over = s.map((q) => q.over).filter((d): d is SkipDeck => !!d);
      if (over.length && w.topMm == null) {
        const h = Math.min(...over.map((d) => d.h));
        const p = at(t);
        const wallAbove = up?.walls.some((q) => {
          const l = Math.hypot(q.b.x - q.a.x, q.b.y - q.a.y) || 1;
          const v = { x: (q.b.x - q.a.x) / l, y: (q.b.y - q.a.y) / l };
          const k = (p.x - q.a.x) * v.x + (p.y - q.a.y) * v.y;
          return Math.abs(v.x * u.y - v.y * u.x) < 0.1 && k > 0 && k < l && Math.abs((p.x - q.a.x) * v.y - (p.y - q.a.y) * v.x) < 130;
        });
        const open = s.some((q, i) => !q.over && openSide(up, at(t, side * (i ? -1 : 1))));
        mod.top = over.length === 2 || wallAbove || open ? h - MID_FLOOR_THICK : up!.elevation - f.elevation - 5;
      }
    }
    // 開口の下端: 室内の戸は高い側の床、窓・外の戸は室内の床に合わせる
    const real = s.filter((q) => q.room);
    const lift = !hasDeck || !real.length ? 0 : w.exterior ? (s.find((q) => q.deck)?.off ?? 0) : Math.max(...real.map((q) => q.off));
    return { mod: Object.keys(mod).length ? mod : undefined, lift };
  };
  // 外の壁は切らない（足元・頭は変わらない）。窓・戸だけを、室内の床に合わせて上げ下げする
  if (w.exterior) {
    const shift = new Map<Opening, number>();
    const list = ops.map((o) => moved(o, { ...o }, look((o.t0 + o.t1) / 2), ceilingMm(w), shift));
    return shift.size ? [{ w, ops: list, shift }] : [{ w, ops, shift: none }];
  }
  const cuts = new Set<number>();
  for (const d of mine)
    for (const p of d.room.polygon) {
      const t = Math.round((p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y);
      if (t > 60 && t < L - 60 && !ops.some((o) => t > o.t0 - 20 && t < o.t1 + 20)) cuts.add(t);
    }
  const ts = [0, ...[...cuts].sort((p, q) => p - q), L];
  type Part = { t0: number; t1: number; v: ReturnType<typeof look> };
  const parts: Part[] = [];
  for (let i = 0; i + 1 < ts.length; i++) {
    if (ts[i + 1] - ts[i] < 20) continue;
    const v = look((ts[i] + ts[i + 1]) / 2);
    const last = parts[parts.length - 1];
    if (last && JSON.stringify(last.v) === JSON.stringify(v)) last.t1 = ts[i + 1];
    else parts.push({ t0: ts[i], t1: ts[i + 1], v });
  }
  if (parts.length === 1 && !parts[0].v.mod && !parts[0].v.lift) return [{ w, ops, shift: none }];
  return parts.map(({ t0, t1, v }) => {
    const piece: Wall = parts.length === 1 ? { ...w } : { ...w, a: at(t0), b: at(t1), joinedA: t0 > 0 ? true : w.joinedA, joinedB: t1 < L ? true : w.joinedB };
    const shift = new Map<Opening, number>();
    const head = v.mod?.top ?? ceilingMm(piece);
    const list = ops
      .filter((o) => (o.t0 + o.t1) / 2 >= t0 && (o.t0 + o.t1) / 2 < t1)
      .map((o) => {
        return moved(o, { ...o, t0: Math.max(0, o.t0 - t0), t1: Math.min(t1 - t0, o.t1 - t0) }, v, head, shift);
      });
    return { w: piece, ops: list, mod: v.mod, shift };
  });
}

/** 段・手すり（床の仕上げと台は building.ts が部屋の床として張る） */
export function buildSkipExtras(mb: MeshBuilder, model: BuildingModel, decks: SkipDeck[], f: Floor, guard: (kind: 'steel' | 'half', pts: [THREE.Vector3, THREE.Vector3], y: number) => void): void {
  const y0 = f.elevation * MM;
  for (const d of decks) {
    if (d.lo.level !== f.level) continue;
    const steps = skipSteps(model, decks, d);
    for (const s of steps) {
      for (const t of s.treads) {
        const lo = new THREE.Vector3(t.rect.minX * MM, y0 + s.from * MM, t.rect.minY * MM);
        const hi = new THREE.Vector3(t.rect.maxX * MM, y0 + t.top * MM, t.rect.maxY * MM);
        mb.aabb('int.wall', lo.clone(), hi.clone().setY(hi.y - 0.03));
        mb.aabb('f.wood', lo.clone().setY(hi.y - 0.03), hi);
      }
      // 高さ 1m を超える段には手すり（建築基準法施行令 25 条: 高さ 1m 以下の部分には手すりの決まりが当たらない）
      if (s.to - s.from > 1000 && s.treads.length > 1) {
        const across = new THREE.Vector3(-s.dir.y, 0, s.dir.x);
        const mid = (q: (typeof s.treads)[number]) => new THREE.Vector3(((q.rect.minX + q.rect.maxX) / 2) * MM, y0 + q.top * MM, ((q.rect.minY + q.rect.maxY) / 2) * MM);
        const [p, q] = [mid(s.treads[0]), mid(s.treads[s.treads.length - 1])];
        for (const sg of [1, -1]) {
          const o = across.clone().multiplyScalar(sg * (s.width / 2 - 40) * MM);
          const [a, b] = [p.clone().add(o), q.clone().add(o)];
          for (const c of [a, b]) mb.box('f.metal', c, across, 0.02, 0.85, 0.02);
          const h = new THREE.Vector3(0, 0.85, 0);
          mb.tube('f.metal', a.clone().add(h), b.clone().add(h), 0.014, 0.014, 8);
          const m = new THREE.Vector3(0, 0.42, 0);
          mb.tube('f.metal', a.clone().add(m), b.clone().add(m), 0.006, 0.006, 8);
        }
      }
    }
    for (const g of skipGuards(model, decks, d, steps)) {
      const y = y0 + g.y * MM;
      guard(d.m.guard === 'half' ? 'half' : 'steel', [new THREE.Vector3(g.a.x * MM, y, g.a.y * MM), new THREE.Vector3(g.b.x * MM, y, g.b.y * MM)], y);
    }
  }
}
