/**
 * 動画のカメラワーク
 *  - ウォークスルー: 道路 → アプローチ → 玄関 → 各部屋（ドア経由）→ 階段 → 2階
 *  - ドローン: 建物の周囲を旋回
 *  - 日照タイムラプス: 固定カメラで日の出から日没まで
 */
import { isMidStair, stairSpan } from '../core/midLevels';
import * as THREE from 'three';
import type { BuildingModel, Floor, Room } from '../core/types';
import { isHabitable } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import type { BuildingMeta } from '../scene/building';
import type { SiteInfo } from '../scene/landscape';
import type { Shot } from '../scene/shots';
import { stairLayout, stairFrame, tiltPoint, effectiveStepCount } from '../core/stairs';

export interface CamSample {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  fov: number;
  /** 0..1 黒へのフェード */
  fade: number;
  caption?: string;
  /** 日照タイムラプス用: 時刻 (h) */
  hour?: number;
  /** 扉の開き具合（開口 ID → 0〜1）。無い扉は閉。undefined = 通常表示 */
  doors?: Map<string, number>;
  /** 2 点透視（カメラ水平＋レンズシフト）で構える */
  architectural?: boolean;
  /** このコマの太陽（カットごとに変える動画用）。無ければそのまま */
  sunDir?: THREE.Vector3;
  /** カットの番号（太陽の切り替えなど、カットの変わり目の判定用） */
  cut?: number;
}

export interface CameraProgram {
  duration: number;
  sample(t: number): CamSample;
  /** 字幕の区間 */
  captions: { t0: number; t1: number; text: string }[];
  /** 立ち止まって見回す区間（ウォークスルーのみ）: 部屋の見せ場。ルームツアーのキーフレームはここから取る */
  holds?: { t0: number; t1: number; caption: string }[];
}

const MM = 0.001;

interface Link {
  a: string; // room id or 'outside'
  b: string;
  point: THREE.Vector3; // 開口中心（床レベル）
  normal: THREE.Vector3; // a → b 方向
  level: number;
  openingId: string;
  /** 扉がある（開口（垂れ壁だけ）なら false） */
  hasDoor: boolean;
  kind: string;
}

function roomAtPoint(f: Floor, x: number, y: number): Room | null {
  for (const r of f.rooms) if (pointInPolygon({ x, y }, r.polygon)) return r;
  return null;
}

function buildLinks(model: BuildingModel): Link[] {
  const links: Link[] = [];
  for (const f of model.floors) {
    const fl = f.elevation * MM;
    for (const o of f.openings) {
      if (o.kind === 'window') continue;
      const w = f.walls.find((w) => w.id === o.wallId);
      if (!w) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      const nx = -uy;
      const ny = ux;
      const t = (o.t0 + o.t1) / 2;
      const cx = w.a.x + ux * t;
      const cy = w.a.y + uy * t;
      const off = w.thickness / 2 + 250;
      const ra = roomAtPoint(f, cx + nx * off, cy + ny * off);
      const rb = roomAtPoint(f, cx - nx * off, cy - ny * off);
      const a = ra?.id ?? 'outside';
      const b = rb?.id ?? 'outside';
      if (a === b) continue;
      links.push({ a, b, point: new THREE.Vector3(cx * MM, fl, cy * MM), normal: new THREE.Vector3(-nx, 0, -ny), level: f.level, openingId: o.id, hasDoor: o.kind !== 'open', kind: o.kind });
    }
  }
  return links;
}

/** Catmull-Rom 曲線を弧長で等速に */
class Path {
  curve: THREE.CatmullRomCurve3;
  length: number;
  constructor(pts: THREE.Vector3[]) {
    const clean = pts.filter((p, i) => i === 0 || p.distanceTo(pts[i - 1]) > 0.05);
    this.curve = new THREE.CatmullRomCurve3(clean.length >= 2 ? clean : [pts[0], pts[0].clone().add(new THREE.Vector3(0.01, 0, 0))], false, 'centripetal');
    this.length = this.curve.getLength();
  }
  at(u: number) {
    return this.curve.getPointAt(Math.max(0, Math.min(1, u)));
  }
  /** 点に最も近い位置のパラメータ */
  nearest(p: THREE.Vector3): number {
    let best = 0;
    let bd = Infinity;
    const N = 60;
    for (let i = 0; i <= N; i++) {
      const d = this.at(i / N).distanceToSquared(p);
      if (d < bd) {
        bd = d;
        best = i / N;
      }
    }
    return best;
  }
}

interface Segment {
  kind: 'move' | 'hold' | 'cut';
  dur: number;
  path?: Path;
  /** hold: 視点を回す */
  pos?: THREE.Vector3;
  look0?: THREE.Vector3;
  look1?: THREE.Vector3;
  caption?: string;
  /** この区間で通る扉（パラメータ u で通過） */
  doors?: { id: string; u: number }[];
  /** hold 中に開けておく扉（覗き込み） */
  peek?: string;
  /** move: 視線の先読み距離（m）。階段では短く */
  lookDist?: number[];
  /** move: 視線の上下の係数（階段では上を向く） */
  lookPitch?: number;
}

function ease(t: number) {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

/** 扉の開き具合の時間変化: 通過の 1.4 秒前から開き始め、0.35 秒前に全開。通過 1.0 秒後から閉じ 2.2 秒後に閉まる */
function doorProfile(dt: number): number {
  if (dt < -1.4 || dt > 2.2) return 0;
  if (dt < -0.35) return ease((dt + 1.4) / 1.05);
  if (dt <= 1.0) return 1;
  return 1 - ease((dt - 1.0) / 1.2);
}

export function walkthroughProgram(model: BuildingModel, meta: BuildingMeta, site: SiteInfo, shots: Shot[]): CameraProgram {
  const links = buildLinks(model);
  const eye = 1.5;
  const speed = 0.85; // m/s（住宅の中をゆっくり歩く速さ）
  const rooms = new Map(meta.rooms.map((r) => [r.room.id, r]));
  const segs: Segment[] = [];
  let cur: THREE.Vector3;
  const ent = meta.entrance;
  const entLink = (ent && links.find((l) => l.openingId === ent.openingId)) ?? links.find((l) => (l.a === 'outside' || l.b === 'outside') && l.kind === 'entrance' && l.level === (ent?.level ?? l.level)) ?? links.find((l) => l.a === 'outside' || l.b === 'outside');

  const roomOf = (id: string) => rooms.get(id)?.room;
  const floorYOf = (id: string) => rooms.get(id)?.floorY ?? 0;
  /** 部屋グラフの最短経路（同じ階の扉・開口をたどる） */
  const shortestPath = (from: string, to: string): Link[] | null => {
    if (from === to) return [];
    const prev = new Map<string, { via: Link; from: string }>();
    const queue = [from];
    const seen = new Set([from]);
    while (queue.length) {
      const id = queue.shift()!;
      for (const l of links) {
        if (l.a === 'outside' || l.b === 'outside') continue;
        if (l.a !== id && l.b !== id) continue;
        const other = l.a === id ? l.b : l.a;
        if (seen.has(other)) continue;
        seen.add(other);
        prev.set(other, { via: l, from: id });
        if (other === to) {
          const out: Link[] = [];
          let c = to;
          while (c !== from) {
            const p = prev.get(c)!;
            out.unshift(p.via);
            c = p.from;
          }
          return out;
        }
        queue.push(other);
      }
    }
    return null;
  };

  const moveTo = (pts: THREE.Vector3[], doors: { id: string; point: THREE.Vector3 }[] = []) => {
    const path = new Path([cur, ...pts]);
    if (path.length < 0.1) return;
    // 加減速の分だけ少し長く（平均の速さを保つ）
    const base = Math.max(1.0, path.length / speed);
    const seg: Segment = { kind: 'move', dur: base + Math.min(0.7, base * 0.3), path };
    if (doors.length) seg.doors = doors.map((d) => ({ id: d.id, u: path.nearest(d.point) }));
    segs.push(seg);
    cur = pts[pts.length - 1];
  };

  /** 扉を通る 3 点（手前・扉・向こう） */
  const through = (l: Link, fromRoom: string, y: number) => {
    const d = l.normal.clone().multiplyScalar(l.a === fromRoom ? 1 : -1);
    return [l.point.clone().addScaledVector(d, -0.7).setY(y), l.point.clone().setY(y), l.point.clone().addScaledVector(d, 0.85).setY(y)];
  };

  const viewPoint = (id: string) => {
    const shot = shots.find((s) => s.roomId === id);
    const ri = rooms.get(id)!;
    if (shot) return { pos: shot.view.pos.clone().setY(ri.floorY + eye), look: shot.view.target.clone().setY(ri.floorY + 1.2) };
    const c = ri.center.clone().setY(ri.floorY + eye);
    return { pos: c, look: c.clone().add(new THREE.Vector3(1, -0.2, 0)) };
  };
  const shownRooms = new Set<string>();
  const showRoom = (id: string, dur = 3.2) => {
    const ri = rooms.get(id);
    if (!ri || shownRooms.has(id)) return;
    const vp = viewPoint(id);
    moveTo([vp.pos]);
    const lookDir = vp.look.clone().sub(vp.pos).setY(0).normalize();
    const l0 = vp.pos.clone().addScaledVector(lookDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), 0.5), 4).setY(ri.floorY + 1.25);
    const l1 = vp.pos.clone().addScaledVector(lookDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -0.5), 4).setY(ri.floorY + 1.25);
    const tatami = (ri.room.labeledTatami ?? ri.room.area / 1.62).toFixed(1);
    segs.push({ kind: 'hold', dur, pos: vp.pos, look0: l0, look1: l1, caption: `${ri.room.name}（${tatami}帖）` });
    shownRooms.add(id);
  };
  /** 扉の手前から覗き込む（浴室・小さな部屋） */
  const peekRoom = (l: Link, fromRoom: string, id: string) => {
    const ri = rooms.get(id);
    if (!ri || shownRooms.has(id)) return;
    const y = floorYOf(fromRoom) + eye;
    const d = l.normal.clone().multiplyScalar(l.a === fromRoom ? 1 : -1);
    const p0 = l.point.clone().addScaledVector(d, -0.9).setY(y);
    moveTo([p0]);
    const look = ri.center.clone().setY(ri.floorY + 1.1);
    segs.push({ kind: 'hold', dur: 2.2, pos: p0, look0: l.point.clone().setY(y - 0.1), look1: look, caption: `${ri.room.name}`, peek: l.hasDoor ? l.openingId : undefined });
    shownRooms.add(id);
  };
  /** 今いる部屋から目的の部屋まで扉をたどって歩く。戻り値: 到着できたか */
  let curRoom: string | null = null;
  const walkTo = (to: string): boolean => {
    if (!curRoom) return false;
    const path = shortestPath(curRoom, to);
    if (!path) return false;
    for (const l of path) {
      const from: string = curRoom!;
      const other: string = l.a === from ? l.b : l.a;
      const y = floorYOf(from) + eye;
      // 部屋の中心を経由して扉へ（壁沿いに斜めに突っ切らない）
      const ri = rooms.get(from);
      const pts = through(l, from, y);
      const doors = l.hasDoor ? [{ id: l.openingId, point: pts[1] }] : [];
      if (ri && cur.distanceTo(pts[0]) > 2.5) moveTo([ri.center.clone().setY(y)]);
      moveTo(pts, doors);
      curRoom = other;
    }
    return true;
  };

  // ---- 外から玄関へ ----
  const start = ent ? ent.pos.clone().addScaledVector(ent.outward, 9).setY(eye) : new THREE.Vector3(site.roadCenter.x, eye, site.roadCenter.z);
  cur = start;
  segs.push({ kind: 'hold', dur: 2.2, pos: start, look0: meta.bbox.getCenter(new THREE.Vector3()).setY(3.2), look1: (ent?.pos ?? meta.bbox.getCenter(new THREE.Vector3())).clone().setY(2.2), caption: 'ようこそ。まずは外観からご覧ください' });
  const f1 = model.floors[0];
  const f1y = (f1?.elevation ?? 0) * MM;
  if (ent && entLink) {
    const inside = entLink.a === 'outside' ? entLink.b : entLink.a;
    const porch = ent.pos.clone().addScaledVector(ent.outward, 1.5).setY(ent.pos.y + eye);
    moveTo([ent.pos.clone().addScaledVector(ent.outward, 4.5).setY(eye * 0.9 + ent.pos.y * 0.4), porch]);
    // 玄関ドアが開いて中へ
    const y = ent.pos.y + eye;
    moveTo([ent.pos.clone().setY(y), ent.pos.clone().addScaledVector(ent.outward, -1.0).setY(y)], [{ id: entLink.openingId, point: ent.pos.clone().setY(y) }]);
    segs.push({ kind: 'hold', dur: 1.2, pos: cur.clone(), look0: cur.clone().addScaledVector(ent.outward, -3).setY(y - 0.2), look1: cur.clone().addScaledVector(ent.outward, -3).setY(y - 0.2), caption: 'おじゃまします' });
    curRoom = inside;
  } else if (ent) {
    const porch = ent.pos.clone().addScaledVector(ent.outward, 1.6).setY(ent.pos.y + eye);
    moveTo([ent.pos.clone().addScaledVector(ent.outward, 4.5).setY(eye * 0.9 + ent.pos.y * 0.4), porch]);
    segs.push({ kind: 'cut', dur: 0.9, caption: 'おじゃまします' });
    cur = ent.pos.clone().addScaledVector(ent.outward, -1.1).setY(ent.pos.y + eye);
    const r = f1 && roomAtPoint(f1, cur.x / MM, cur.z / MM);
    curRoom = r?.id ?? meta.rooms.find((x) => x.room.type === 'entrance')?.room.id ?? null;
  } else {
    // 玄関が分からない図面: 玄関室か最初の部屋から
    const first = meta.rooms.find((x) => x.room.type === 'entrance') ?? meta.rooms.find((x) => x.room.type === 'hall') ?? meta.rooms.find((x) => isHabitable(x.room.type));
    segs.push({ kind: 'cut', dur: 0.9, caption: 'おじゃまします' });
    if (first) {
      cur = first.center.clone().setY(first.floorY + eye);
      curRoom = first.room.id;
    }
  }
  if (!curRoom) {
    const first = meta.rooms[0];
    if (first) {
      cur = first.center.clone().setY(first.floorY + eye);
      curRoom = first.room.id;
    }
  }

  // ---- 1 階: 玄関 → ホール → LDK → 和室 → 洗面・浴室 → 書斎・寝室 ----
  const tour = (level: number, order: string[], peekTypes: string[]) => {
    const here = meta.rooms.filter((r) => r.floor.level === level);
    const byType = (t: string) => here.filter((r) => r.room.type === t).sort((a, b) => b.room.area - a.room.area);
    for (const t of order) {
      for (const ri of byType(t)) {
        const id = ri.room.id;
        if (shownRooms.has(id) || !curRoom) continue;
        const small = ri.room.area < 4.5;
        if (peekTypes.includes(t) || (small && t !== 'entrance')) {
          // 隣の部屋まで行って扉から覗く
          const path = shortestPath(curRoom, id);
          if (!path || !path.length) continue;
          const last = path[path.length - 1];
          const before = path.length >= 2 ? (last.a === path[path.length - 2].a || last.a === path[path.length - 2].b ? last.a : last.b) : curRoom;
          if (before !== curRoom && !walkTo(before)) continue;
          peekRoom(last, before, id);
          continue;
        }
        if (!walkTo(id)) {
          // 扉がつながっていない（読み取りで開口が無い）部屋: 暗転してその部屋から再開
          segs.push({ kind: 'cut', dur: 0.8 });
          cur = ri.center.clone().setY(ri.floorY + eye);
          curRoom = id;
        }
        showRoom(id, t === 'ldk' || t === 'living' ? 3.6 : 3.0);
      }
    }
  };
  if (curRoom) {
    const startRi = rooms.get(curRoom);
    if (startRi && startRi.room.type === 'entrance') showRoom(curRoom, 2.0);
    tour(f1?.level ?? 1, ['hall', 'ldk', 'living', 'dining', 'kitchen', 'japanese', 'washroom', 'bath', 'study', 'bedroom', 'kids'], ['bath', 'toilet']);
  }

  // ---- 階段で 2 階へ ----
  const upper = model.floors.slice(1);
  const stair = f1?.stairs.find((s) => s.goesUp && !(isMidStair(s) && s.fromMid != null)) ?? f1?.stairs[0];
  if (!stair && upper.length) {
    // 階段が読み取れていない図面: 暗転して 2 階から
    const f2 = upper[0];
    const start2 = meta.rooms.filter((r) => r.floor === f2).sort((a, b) => (a.room.type === 'hall' ? -1 : 0) - (b.room.type === 'hall' ? -1 : 0) || b.room.area - a.room.area)[0];
    if (start2) {
      segs.push({ kind: 'cut', dur: 0.9, caption: '2階へ' });
      cur = start2.center.clone().setY(start2.floorY + eye);
      curRoom = start2.room.id;
      if (start2.room.type !== 'hall') showRoom(curRoom, 2.6);
      tour(f2.level, ['hall', 'ldk', 'living', 'bedroom', 'kids', 'study', 'japanese', 'washroom', 'bath', 'storage'], ['bath', 'toilet', 'storage']);
    }
  }
  if (stair && upper.length && curRoom) {
    const f2 = upper[0];
    const f2y = f2.elevation * MM;
    const sc = { x: (stair.minX + stair.maxX) / 2, y: (stair.minY + stair.maxY) / 2 };
    const stairRoom = f1 ? roomAtPoint(f1, sc.x, sc.y) : null;
    // 階段のある部屋（階段室が独立していなければ、階段に一番近い扉のある部屋）
    let target = stairRoom?.id ?? null;
    if (!target || !shortestPath(curRoom, target)) {
      const cands = meta.rooms.filter((r) => r.floor === f1 && shortestPath(curRoom!, r.room.id)).sort((a, b) => a.center.distanceTo(new THREE.Vector3(sc.x * MM, 0, sc.y * MM)) - b.center.distanceTo(new THREE.Vector3(sc.x * MM, 0, sc.y * MM)));
      target = cands[0]?.room.id ?? null;
    }
    if (target && walkTo(target)) {
      const F = stairFrame(stair);
      // 斜めに振れた階段は、実際の位置・向きに回す
      const at = (x: number, y: number) => tiltPoint(stair, { x, y });
      const o0 = at(F.o.x, F.o.y);
      const u1 = at(F.o.x + F.u.x, F.o.y + F.u.y);
      const dir = { x: u1.x - o0.x, y: u1.y - o0.y };
      const rise = f2y - f1y;
      const e0 = at(F.o.x + F.r.x * (F.Lt / 2) - F.u.x * 700, F.o.y + F.r.y * (F.Lt / 2) - F.u.y * 700);
      const entryPt = new THREE.Vector3(e0.x * MM, f1y + eye, e0.y * MM);
      moveTo([entryPt]);
      segs.push({ kind: 'hold', dur: 1.0, pos: entryPt, look0: entryPt.clone().add(new THREE.Vector3(dir.x, 0, dir.y).multiplyScalar(2.5)).setY(f1y + eye - 0.1), look1: entryPt.clone().add(new THREE.Vector3(F.u.x, 0.6, F.u.y).multiplyScalar(2.5)).setY(f1y + eye + 0.9), caption: '2階へ' });
      const climb: THREE.Vector3[] = [];
      // 途中の高さの床に着く階段は、床を渡って、そこから出る階段まで続けて昇る
      const next = isMidStair(stair) && stair.toMid != null ? f1!.stairs.find((s) => s.goesUp && s.fromMid === stair.toMid) : undefined;
      let lay = stairLayout(stair, effectiveStepCount(rise / MM || 2900, stair));
      for (const s of next ? [stair, next] : [stair]) {
        const sp = isMidStair(s) ? stairSpan(s, f1!, rise / MM) : null;
        lay = stairLayout(s, effectiveStepCount(rise / MM || 2900, s));
        const [h0, hs] = sp ? [sp.from * MM, (sp.to - sp.from) * MM] : [0, rise];
        for (const p of lay.pieces) {
          if (p.i % 2 && p.i !== lay.n) continue; // 2 段おきに点を打つ（なめらかに）
          const q = at((p.minX + p.maxX) / 2, (p.minY + p.maxY) / 2);
          climb.push(new THREE.Vector3(q.x * MM, f1y + eye + h0 + (hs * p.i) / lay.n, q.y * MM));
        }
        // 途中の床の上（着いた列の先と、出る列の手前。床の高さで渡る）
        if (s !== next && next && sp) {
          const L = lay.pieces[lay.pieces.length - 1];
          const G = stairFrame(next);
          const p0 = { x: (L.minX + L.maxX) / 2 + L.dir.x * 350, y: (L.minY + L.maxY) / 2 + L.dir.y * 350 };
          const p1 = { x: G.o.x + G.r.x * (G.Lt / 2) - G.u.x * 150, y: G.o.y + G.r.y * (G.Lt / 2) - G.u.y * 150 };
          for (const q of [p0, p1]) climb.push(new THREE.Vector3(q.x * MM, f1y + eye + sp.to * MM, q.y * MM));
        }
      }
      const last = lay.pieces[lay.pieces.length - 1];
      const t0 = at((last.minX + last.maxX) / 2 + last.dir.x * 900, (last.minY + last.maxY) / 2 + last.dir.y * 900);
      const top = new THREE.Vector3(t0.x * MM, f2y + eye, t0.y * MM);
      climb.push(top);
      moveTo(climb);
      const climbSeg = segs[segs.length - 1];
      if (climbSeg.kind === 'move') {
        climbSeg.lookDist = [0.9, 1.5, 2.1];
        climbSeg.lookPitch = 0.45;
        climbSeg.dur = Math.max(climbSeg.dur, (climbSeg.path?.length ?? 4) / 0.75);
      }
      // 2 階の最初の部屋 = 階段を上がった先の部屋（無ければ 2 階の階段室・ホール）
      const r2 = roomAtPoint(f2, top.x / MM, top.z / MM) ?? f2.rooms.find((r) => r.type === 'hall' || r.type === 'stairs') ?? f2.rooms[0];
      curRoom = r2?.id ?? null;
      if (curRoom) {
        const ri2 = rooms.get(curRoom);
        if (ri2 && ri2.room.type !== 'hall' && ri2.room.type !== 'stairs') showRoom(curRoom, 2.6);
        tour(f2.level, ['hall', 'ldk', 'living', 'bedroom', 'kids', 'study', 'japanese', 'washroom', 'bath', 'storage'], ['bath', 'toilet', 'storage']);
      }
    }
  }

  // ---- 時間割り当て ----
  let T = 0;
  const timed = segs.map((s) => {
    const t0 = T;
    T += s.dur;
    return { ...s, t0, t1: T };
  });
  const captions = timed.filter((s) => s.caption).map((s) => ({ t0: s.t0, t1: Math.max(s.t1, s.t0 + 2.5), text: s.caption! }));
  // 扉の通過時刻
  const doorEvents: { id: string; t: number }[] = [];
  const peeks: { id: string; t0: number; t1: number }[] = [];
  for (const s of timed) {
    for (const d of s.doors ?? []) doorEvents.push({ id: d.id, t: s.t0 + d.u * s.dur });
    if (s.peek) peeks.push({ id: s.peek, t0: s.t0, t1: s.t1 });
  }
  const lookAhead = (s: (typeof timed)[number], u: number) => {
    const p = s.path!.at(u);
    const L = Math.max(0.5, s.path!.length);
    // 1.5〜4m 先の点の平均方向（急な曲がり角で壁を向かないように）
    const dir = new THREE.Vector3();
    for (const d of s.lookDist ?? [1.5, 2.5, 3.5, 4.5]) {
      const a = s.path!.at(Math.min(1, u + d / L)).sub(p);
      if (a.lengthSq() > 1e-4) dir.add(a.normalize());
    }
    if (dir.lengthSq() < 1e-6) {
      const back = s.path!.at(Math.max(0, u - 0.5 / L));
      dir.copy(p).sub(back);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
    }
    dir.y *= s.lookPitch ?? 0.3;
    return p.clone().add(dir.normalize().multiplyScalar(3)).setY(p.y - 0.15 + (s.lookPitch ? 0.1 : 0));
  };
  /** 生のカメラ位置・視線（時刻 t）。sample() はこれを時間方向に平滑化して返す */
  const raw = (t: number): { pos: THREE.Vector3; target: THREE.Vector3; fade: number; seg: (typeof timed)[number] } => {
      const s = timed.find((x) => t >= x.t0 && t < x.t1) ?? timed[timed.length - 1];
      const u = Math.max(0, Math.min(1, (t - s.t0) / s.dur));
      let pos: THREE.Vector3;
      let target: THREE.Vector3;
      let fade = 0;
      if (s.kind === 'move') {
        // 歩き出しと立ち止まりは 0.7 秒かけて加減速（等速だとロボットのように見える）
        const r = Math.min(0.3, 0.7 / s.dur);
        const vmax = 1 / (1 - r);
        const e = u < r ? (vmax * u * u) / (2 * r) : u > 1 - r ? 1 - (vmax * (1 - u) * (1 - u)) / (2 * r) : vmax * (u - r / 2);
        pos = s.path!.at(Math.max(0, Math.min(1, e)));
        // 人の目線: 足取りに合わせたごくわずかな上下（±3mm）。ジンバルで撮った映像のように揺れはほぼ無し
        const gait = u < r ? u / r : u > 1 - r ? (1 - u) / r : 1;
        const ph = t * Math.PI * 2 * 0.9;
        pos.y += Math.sin(ph * 2) * 0.003 * gait;
        target = lookAhead(s, Math.max(0, Math.min(1, e)));
        // 前後の区間と視線をなめらかにつなぐ
        const idx = timed.indexOf(s);
        const prev = timed[idx - 1];
        const next = timed[idx + 1];
        if (prev?.kind === 'hold' && u < 0.25) target.lerp(prev.look1!, 1 - ease(u / 0.25));
        if (next?.kind === 'hold' && u > 0.75) target.lerp(next.look0!, ease((u - 0.75) / 0.25));
        // 歩き→歩き（廊下の突き当たりで引き返す等）は、向きが一瞬で変わらないように
        // 前の区間の終わり 1 秒と次の区間の始まり 1 秒をかけて向きを回す
        const rb = Math.min(0.35, 1.0 / s.dur);
        // 前の区間の終わりで半分、次の区間の始まりで残り半分を回す（境目でどちらも中間の向きになり、戻りが出ない）
        const turnTo = (from: THREE.Vector3, to: THREE.Vector3, k: number) => {
          const d = from.clone().normalize().lerp(to.clone().normalize(), Math.max(0, Math.min(1, k)));
          if (d.lengthSq() < 0.01) d.copy(to);
          return pos.clone().addScaledVector(d.normalize(), 3);
        };
        if (prev?.kind === 'move' && u < rb) target = turnTo(lookAhead(prev, 1).sub(prev.path!.at(1)), target.clone().sub(pos), 0.5 + 0.5 * ease(u / rb));
        if (next?.kind === 'move' && u > 1 - rb) target = turnTo(target.clone().sub(pos), lookAhead(next, 0).sub(next.path!.at(0)), 0.5 * ease((u - (1 - rb)) / rb));
      } else if (s.kind === 'hold') {
        pos = s.pos!.clone();
        target = s.look0!.clone().lerp(s.look1!, ease(u));
      } else {
        const idx = timed.indexOf(s);
        const prev = timed[idx - 1];
        const next = timed[idx + 1];
        pos = u < 0.5 ? (prev?.path?.at(1) ?? prev?.pos ?? cur).clone() : (next?.path?.at(0) ?? next?.pos ?? cur).clone();
        target = u < 0.5 ? (prev?.kind === 'move' ? lookAhead(prev, 1) : prev?.look1 ?? pos) : next?.kind === 'move' ? lookAhead(next, 0) : next?.look0 ?? pos;
        fade = 1 - Math.abs(u - 0.5) * 2;
      }
      return { pos, target, fade, seg: s };
  };
  return {
    duration: T,
    captions,
    holds: timed.filter((s) => s.kind === 'hold').map((s) => ({ t0: s.t0, t1: s.t1, caption: s.caption ?? '' })),
    sample(t: number): CamSample {
      const c0 = raw(t);
      const pos = c0.pos;
      let { target, fade } = c0;
      // 視線の向きは前後 ±0.6 秒の加重平均でなめらかに（手持ちではなくジンバル／ドリーの動き）。
      // 点ではなく向き（単位ベクトル）を平均する: 点を平均すると曲がり角で注視点が内側に寄り、
      // 近くを通るときに向きが急に振れる。同じ区間（カットをまたがない）の見本だけを混ぜる
      if (c0.seg.kind !== 'cut') {
        const acc = new THREE.Vector3();
        let wsum = 0;
        for (let k = -6; k <= 6; k++) {
          const tk = Math.max(0, Math.min(T - 1e-3, t + k * 0.1));
          const c = k === 0 ? c0 : raw(tk);
          if (c.seg.kind === 'cut' || c.pos.distanceToSquared(pos) > 2.25) continue;
          const d = c.target.clone().sub(c.pos);
          if (d.lengthSq() < 1e-6) continue;
          const w = 7 - Math.abs(k);
          acc.addScaledVector(d.normalize(), w);
          wsum += w;
        }
        if (wsum > 0 && acc.lengthSq() > 1e-6) target = pos.clone().addScaledVector(acc.normalize(), 3);
      }
      const cap = captions.find((c) => t >= c.t0 && t < c.t1);
      // 扉: 通過の前後だけ開く。覗き込みの間も開ける
      const doors = new Map<string, number>();
      for (const d of doorEvents) {
        const f = doorProfile(t - d.t);
        if (f > 0) doors.set(d.id, Math.max(doors.get(d.id) ?? 0, f));
      }
      for (const pk of peeks) {
        const f = t < pk.t0 - 1.0 ? 0 : t < pk.t0 ? ease((t - (pk.t0 - 1.0)) / 1.0) : t <= pk.t1 ? 1 : t < pk.t1 + 1.2 ? 1 - ease((t - pk.t1) / 1.2) : 0;
        if (f > 0) doors.set(pk.id, Math.max(doors.get(pk.id) ?? 0, f));
      }
      // 歩く目線は気持ち広角（縦 60° = 16:9 で水平約 92°）。廊下や LDK が広く見える
      return { pos, target, fov: 60, fade, caption: cap?.text, doors };
    },
  };
}

/**
 * シネマ（カット割り）: 見どころカメラを 1 カット数秒のゆっくりしたドリーでつなぐ。
 * 参考にした建築の映像はほぼこの作り（長い一続きの歩きではなく、短い定速の移動の積み重ね）。
 *  - 外観: 横へのスライド／ゆっくり寄る、鳥瞰: 小さく旋回、内観: 寄る／スライド
 *  - 垂直線が倒れないよう外観・内観とも 2 点透視のまま動かす
 *  - カットの変わり目は短く黒を挟む。カットごとに見どころの太陽（朝・夕景）に切り替える
 */
export function cinematicProgram(shots: Shot[], cutSec = 5): CameraProgram {
  const ext = shots.filter((s) => s.kind === 'exterior' && !/夜景/.test(s.title));
  const aerial = shots.filter((s) => s.kind === 'aerial');
  const ints = shots.filter((s) => s.kind === 'interior');
  const evening = ext.filter((s) => /夕景/.test(s.title));
  const day = ext.filter((s) => !/夕景|朝/.test(s.title));
  const order: Shot[] = [...day.slice(0, 2), ...aerial.slice(0, 1), ...ints.slice(0, 5), ...evening.slice(0, 1)];
  if (!order.length) order.push(...shots.slice(0, 1));
  const up = new THREE.Vector3(0, 1, 0);
  const cuts = order.map((shot, i) => {
    const p0 = shot.view.pos.clone();
    const t0 = shot.view.target.clone();
    const dir = t0.clone().sub(p0);
    const dist = dir.length();
    dir.normalize();
    const right = new THREE.Vector3().crossVectors(dir, up).normalize();
    // 動きの種類: 外観は交互にスライドと寄り、鳥瞰は旋回、内観は寄りとスライドを交互に
    const motion: 'push' | 'slide' | 'orbit' = shot.kind === 'aerial' ? 'orbit' : i % 2 === 0 ? 'slide' : 'push';
    const amp = shot.kind === 'interior' ? 0.7 : shot.kind === 'aerial' ? 0 : 1.8;
    return { shot, p0, t0, dir, dist, right, motion, amp, t0s: i * cutSec, t1s: (i + 1) * cutSec };
  });
  const T = cuts.length * cutSec;
  const captions = cuts.map((c) => ({ t0: c.t0s + 0.5, t1: c.t1s - 0.4, text: c.shot.title.replace(/パース/g, '').replace(/[（）]/g, ' ').trim() }));
  return {
    duration: T,
    captions,
    sample(t: number): CamSample {
      const idx = Math.max(0, Math.min(cuts.length - 1, Math.floor(t / cutSec)));
      const c = cuts[idx];
      const u = Math.max(0, Math.min(1, (t - c.t0s) / cutSec));
      // ゆっくり始まりゆっくり止まる定速寄りの動き（サイン）
      const e = 0.5 - 0.5 * Math.cos(Math.PI * u);
      let pos = c.p0.clone();
      let target = c.t0.clone();
      if (c.motion === 'push') {
        pos.addScaledVector(c.dir, e * Math.min(1.5, c.dist * 0.08));
      } else if (c.motion === 'slide') {
        pos.addScaledVector(c.right, (e - 0.5) * c.amp);
        target.addScaledVector(c.right, (e - 0.5) * c.amp * 0.55);
      } else {
        const a = ((e - 0.5) * 10 * Math.PI) / 180;
        const rel = c.p0.clone().sub(c.t0);
        const x = rel.x * Math.cos(a) - rel.z * Math.sin(a);
        const z = rel.x * Math.sin(a) + rel.z * Math.cos(a);
        pos = c.t0.clone().add(new THREE.Vector3(x, rel.y, z));
      }
      const fin = 0.3;
      const fade = t - c.t0s < fin ? 1 - (t - c.t0s) / fin : c.t1s - t < fin ? 1 - (c.t1s - t) / fin : 0;
      const cap = captions.find((x) => t >= x.t0 && t < x.t1);
      return {
        pos,
        target,
        fov: c.shot.view.fov,
        fade: Math.max(0, Math.min(1, fade)),
        caption: cap?.text,
        architectural: !!c.shot.view.architectural,
        sunDir: c.shot.sunDir ?? undefined,
        cut: idx,
      };
    },
  };
}

/**
 * 街並み（下絵の動画用）: 道路を歩いて計画中の家に近づき、そのままドローンで上がって街ごと見下ろす。
 * 1 本つながりのカメラ（カット無し・黒を挟まない）。video-to-video の AI は構図を守るので、
 * 周辺建物（PLATEAU の灰色の箱）と家の位置関係がそのまま実写風の映像になる。
 *  - 前半（約 45%）: 目線の高さ（1.55m）で道路の家側を歩き、はじめは道の先を見ていて、だんだん家の方を向く
 *  - 後半: 家の前から上がりながら引いて、家を中心に 70° 回り込み、街ごと見下ろす
 */
export function streetProgram(meta: BuildingMeta, site: SiteInfo, duration = 16): CameraProgram {
  const c = meta.bbox.getCenter(new THREE.Vector3());
  const size = meta.bbox.getSize(new THREE.Vector3());
  const road = new THREE.Vector3(site.roadDir.x, 0, site.roadDir.z).normalize();
  const along = new THREE.Vector3(-road.z, 0, road.x);
  // 歩く位置は道路の向こう側の車線（中心線より 0.8m 先。幅 4m 以上の道路なら路面の上）: 家に近すぎると壁しか映らないので、道路越しに家を見る（参考の投稿も向かいの歩道から）
  const lane = site.roadCenter.clone().setY(0).addScaledVector(road, 0.8);
  // 家の道路側の面の中央
  const half = Math.abs(road.x) * size.x * 0.5 + Math.abs(road.z) * size.z * 0.5;
  const front = c.clone().setY(0).addScaledVector(road, half);
  const EYE = 1.55;
  const walkFrom = lane.clone().addScaledVector(along, -22);
  // 家の正面より少し手前で止まる（斜めから見る方が家の形が分かる）
  const walkTo = lane.clone().addScaledVector(along, -3);
  const lookHouse = c.clone().setY(Math.max(2, meta.topY * 0.4));
  const split = 0.45;
  const smooth = (x: number) => x * x * (3 - 2 * x);
  const R = Math.max(size.x, size.z) * 1.6 + 14;
  const TOP = Math.max(22, meta.topY * 3 + 10);
  // ドローンの出発点（歩きの終点）を家の中心からの角度・距離で表す
  const d0 = walkTo.clone().sub(c.clone().setY(0));
  const a0 = Math.atan2(d0.z, d0.x);
  const r0 = d0.length();
  // 回り込む向き: 道の先（歩いてきた向きの先）側へ
  const turn = Math.sign(-Math.sin(a0) * along.x + Math.cos(a0) * along.z) || 1;
  return {
    duration,
    captions: [],
    sample(t: number): CamSample {
      const u = Math.max(0, Math.min(1, t / duration));
      if (u < split) {
        const w = u / split;
        const e = w < 0.15 ? smooth(w / 0.15) * 0.15 : w;
        const pos = walkFrom.clone().lerp(walkTo, e).setY(EYE);
        // 視線: 道の先 → 家（後半でゆっくり向く）
        const ahead = pos.clone().addScaledVector(along, 14).setY(EYE - 0.2);
        const k = smooth(Math.max(0, Math.min(1, (w - 0.3) / 0.6)));
        const target = ahead.lerp(lookHouse, k);
        return { pos, target, fov: 58, fade: 0 };
      }
      const wr = (u - split) / (1 - split);
      const w = smooth(wr);
      const a = a0 + turn * w * (70 * Math.PI) / 180;
      const r = r0 + (R - r0) * w;
      // 高さは先に上がる（道路の上で 2 階建ての屋根より高くなってから回り込む。向かいの家に突っ込まない）
      const y = EYE + (TOP - EYE) * (1 - Math.pow(1 - wr, 2.5));
      const pos = new THREE.Vector3(c.x + Math.cos(a) * r, y, c.z + Math.sin(a) * r);
      const target = lookHouse.clone().lerp(front.clone().setY(0), w * 0.6);
      return { pos, target, fov: 58 - 8 * w, fade: 0 };
    },
  };
}

export function droneProgram(meta: BuildingMeta, duration = 14): CameraProgram {
  const c = meta.bbox.getCenter(new THREE.Vector3());
  const size = meta.bbox.getSize(new THREE.Vector3());
  const R = Math.max(size.x, size.z) * 1.35 + 6;
  const H = meta.topY * 1.6 + 3;
  return {
    duration,
    captions: [{ t0: 0.5, t1: 4, text: '外観 360°' }],
    sample(t: number) {
      const u = t / duration;
      const a = -Math.PI * 0.35 + u * Math.PI * 2 * 0.9;
      const r = R * (1.15 - 0.15 * Math.sin(u * Math.PI));
      const pos = new THREE.Vector3(c.x + Math.cos(a) * r, H * (0.8 + 0.4 * Math.sin(u * Math.PI)), c.z + Math.sin(a) * r);
      return { pos, target: c.clone().setY(meta.topY * 0.35), fov: 45, fade: Math.max(0, 1 - t / 0.6, 1 - (duration - t) / 0.6) };
    },
  };
}

export function sunTimelapseProgram(meta: BuildingMeta, fromH: number, toH: number, duration = 12, view?: { pos: THREE.Vector3; target: THREE.Vector3 }): CameraProgram {
  const c = meta.bbox.getCenter(new THREE.Vector3());
  const size = meta.bbox.getSize(new THREE.Vector3());
  const R = Math.max(size.x, size.z) * 1.6 + 8;
  const pos = view?.pos ?? new THREE.Vector3(c.x + R * 0.6, R * 1.1, c.z + R * 0.9);
  const target = view?.target ?? c.clone().setY(1);
  return {
    duration,
    captions: [],
    sample(t: number) {
      const u = t / duration;
      const hour = fromH + (toH - fromH) * u;
      const hh = Math.floor(hour);
      const mm = Math.floor((hour - hh) * 60);
      return { pos, target, fov: 45, fade: 0, hour, caption: `${hh}:${String(mm).padStart(2, '0')}` };
    },
  };
}
