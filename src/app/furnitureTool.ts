/**
 * 3D 画面で家具・造作を置き直す道具（パースを見ながら「造作本棚をここに」「キッチンを Ⅱ 型に」）。
 * 右の操作バーの「家具」で開く。床をクリック → 置く、家具をクリック → 選んで型・形・幅・向きを変える。
 * 置き直した階は手配置（model.furniture）になり、平面図・見積（キッチンの型）にもつながる。
 */
import * as THREE from 'three';
import { FABRIC_COLORS, WOOD_TONES, roomFloorOffsetMm, type BuildingModel, type BuiltinVariant, type FabricColor, type Floor, type FurnitureItem, type FurnitureKind, type JoinerySpec, type Vec2 } from '../core/types';
import { distPointSegment, pointInPolygon } from '../core/geometry';
import { BUILTIN_VARIANTS, FURNITURE_LABEL, KITCHEN_TYPES, SOFA_SHAPES, LEG_SIDES, WASH_STYLES, clearDrawnKitchen, furnitureDims, furnitureItems } from '../scene/furniture';
import { furnitureGaps, mmText } from '../core/dims';
import { fitAlongWall, placeForMemo, relatedItem, viewpointFor } from '../core/memoPlace';
import type { DimLine3D, Handle3D, Viewer } from '../scene/viewer';
import { h, clear, toast } from './dom';
import { on, state } from './state';
import { focusOn } from '../core/focusSwitches';
import { ceilingAt, joineryFrom, joineryFromNiche, joineryLabel, sideWalls, slideJoinery, snapJoinery, syncJoineryNiches } from '../core/joinery';
import { joineryFields, joineryPalette, keepFocus, putJoinery } from './joineryPanel';

/** 幅（w）をハンドルで変えられる家具。キッチンは長さ（len = w + 0.3） */
const WIDTH_KINDS = new Set<FurnitureKind>(['sofa', 'bed', 'tv', 'rug', 'cupboard', 'dining', 'hanger', 'builtin', 'washstand', 'kitchen']);
/** 奥行（d）をハンドルで変えられる家具（L 型キッチンは袖の長さ） */
const DEPTH_KINDS = new Set<FurnitureKind>(['rug', 'builtin']);
const snapTo = (v: number, step: number) => Math.round(v / step) * step;
const normDeg = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

/** 壁に背を付けて置く家具（それ以外はクリックした点が中心） */
const WALL_KINDS = new Set<FurnitureKind>(['kitchen', 'cupboard', 'fridge', 'tv', 'bookshelf', 'desk', 'cabinet', 'sofa', 'bed', 'shoeCabinet', 'washstand', 'washer', 'toilet', 'mirror', 'nightstand', 'bath', 'builtin', 'hanger']);

/** 追加できる家具（造作は形ごとに並べる） */
const ADD_FURNITURE: FurnitureKind[] = ['sofa', 'dining', 'tv', 'rug', 'coffeeTable', 'desk', 'bookshelf', 'cupboard', 'hanger', 'washstand', 'bed', 'plant', 'chair', 'lowTable'];
/** 木の色味を選べる家具（木の部品がある物） */
const WOOD_KINDS = new Set<FurnitureKind>(['dining', 'coffeeTable', 'tv', 'chair', 'bed', 'nightstand', 'desk', 'cabinet', 'bookshelf', 'lowTable', 'shoeCabinet', 'cupboard', 'hanger', 'builtin', 'washstand']);
/** 張地の色を選べる家具 */
const FABRIC_KINDS = new Set<FurnitureKind>(['sofa', 'chair', 'bed', 'dining']);

interface Add {
  kind: FurnitureKind;
  variant?: BuiltinVariant;
  kitchenType?: FurnitureItem['kitchenType'];
  /** 寸法で作る造作（種類か型の名前と、寸法） */
  joinery?: { key: string; spec: JoinerySpec };
  /** コンセントの位置を入れる */
  outlet?: boolean;
}

export function createFurnitureTool(v: Viewer, host: HTMLElement, onModelEdited: (rebuild?: boolean) => void, onActivate?: () => void) {
  const panel = h('div', { class: focusOn('joinery') ? 'furn-tool joinery' : 'furn-tool', hidden: true });
  host.appendChild(panel);
  let active = false;
  let sel: { level: number; id: string } | null = null;
  let add: Add | null = null;
  let moving = false;
  /** 選んだ家具を掴んで動かしている間の状態（元の位置と、いま置こうとしている位置） */
  let drag: { x0: number; y0: number; rot0: number; p0: THREE.Vector3; f: Floor; preview: { x: number; y: number; rot: number } | null } | null = null;

  const model = () => state.model as BuildingModel | null;
  const floorOf = (level: number): Floor | null => model()?.floors.find((f) => f.level === level) ?? null;
  const floorAt = (y: number): Floor | null => {
    const m = model();
    if (!m) return null;
    const fs = m.floors.slice().sort((a, b) => a.elevation - b.elevation);
    let f: Floor | null = fs[0] ?? null;
    for (const x of fs) if (x.elevation / 1000 <= y + 0.3) f = x;
    return f;
  };
  const itemsOf = (level: number): FurnitureItem[] => {
    const m = model()!;
    const ex = m.furniture?.find((o) => o.level === level);
    if (ex) return ex.items;
    return furnitureItems(m).get(level) ?? [];
  };
  /** 手配置の階にする（自動配置の結果を初期値に） */
  const explicit = (level: number): FurnitureItem[] => {
    const m = model()!;
    let ex = m.furniture?.find((o) => o.level === level);
    if (!ex) {
      ex = { level, items: itemsOf(level).map((it) => ({ ...it })) };
      m.furniture = [...(m.furniture ?? []), ex];
    }
    return ex.items;
  };
  const commit = () => {
    const m = model();
    if (!m) return;
    // ニッチは壁に穴を開けるので、建物ごと作り直す。ほかの造作・家具は家具だけ
    const rebuild = syncJoineryNiches(m);
    if (!rebuild) v.rebuildFurniture(m);
    onModelEdited(rebuild);
    render();
  };
  const selected = (): FurnitureItem | null => (sel ? itemsOf(sel.level).find((x) => x.id === sel!.id) ?? null : null);
  const editSel = (fn: (x: FurnitureItem) => void) => {
    if (!sel) return;
    const x = explicit(sel.level).find((q) => q.id === sel!.id);
    if (!x) return;
    fn(x);
    commit();
  };

  /** 点（mm）に最も近い壁に背を付ける位置と向き（maxD より遠い壁には付けない） */
  const snapToWall = (f: Floor, p: Vec2, maxD = 2500): { x: number; y: number; rot: number } | null => {
    let best: { d: number; q: Vec2; n: Vec2; t: number } | null = null;
    for (const w of f.walls) {
      const d = distPointSegment(p, w.a, w.b);
      if (d > maxD || (best && d >= best.d)) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
      const t = Math.max(0, Math.min(L, (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y));
      const q = { x: w.a.x + u.x * t, y: w.a.y + u.y * t };
      let n = { x: -u.y, y: u.x };
      if ((p.x - q.x) * n.x + (p.y - q.y) * n.y < 0) n = { x: -n.x, y: -n.y };
      best = { d, q, n, t: w.thickness };
    }
    if (!best) return null;
    const off = best.t / 2 + 5;
    // Frame の向き: along = (cos r, sin r)、inward = (-sin r, cos r)。inward を壁から部屋側へ
    const along = { x: best.n.y, y: -best.n.x };
    return { x: Math.round(best.q.x + best.n.x * off), y: Math.round(best.q.y + best.n.y * off), rot: Math.round((Math.atan2(along.y, along.x) * 180) / Math.PI) };
  };
  /** 点（mm）にある家具（足元の外形の中。小さい物を優先） */
  const itemAt = (level: number, p: Vec2, tol = 0.08, near = 0): FurnitureItem | null => {
    let best: { it: FurnitureItem; a: number } | null = null;
    let nearest: { it: FurnitureItem; d: number } | null = null;
    for (const it of itemsOf(level)) {
      const { w, d, v0 } = furnitureDims(it);
      const r = (it.rot * Math.PI) / 180;
      const dx = (p.x - it.x) / 1000;
      const dy = (p.y - it.y) / 1000;
      const u = dx * Math.cos(r) + dy * Math.sin(r);
      const vv = -dx * Math.sin(r) + dy * Math.cos(r);
      if (Math.abs(u) <= w / 2 + tol && vv >= v0 - tol && vv <= v0 + d + tol) {
        const a = w * d;
        if (!best || a < best.a) best = { it, a };
      }
      // 足元の外形からの距離（照明・フードなど足元より外に出ている部品をクリックしたときの拾い）
      const dist = Math.max(Math.abs(u) - w / 2, v0 - vv, vv - (v0 + d), 0);
      if (!nearest || dist < nearest.d) nearest = { it, d: dist };
    }
    if (best) return best.it;
    return near > 0 && nearest && nearest.d <= near ? nearest.it : null;
  };

  /** 家具の足元の外形（world m）。選択の枠・ドラッグ中の下見せに使う */
  const footprintWorld = (it: FurnitureItem, f: Floor, pos: { x: number; y: number; rot: number } = it): THREE.Vector3[] => {
    const { w, d, v0 } = furnitureDims(it);
    const r = (pos.rot * Math.PI) / 180;
    const cx = pos.x / 1000;
    const cz = pos.y / 1000;
    const room = f.rooms.find((rm) => pointInPolygon({ x: pos.x, y: pos.y }, rm.polygon));
    const y = f.elevation / 1000 + (room ? roomFloorOffsetMm(room) / 1000 : 0) + (it.joinery?.base ?? 0) / 1000;
    const P = (u: number, vv: number) => new THREE.Vector3(cx + u * Math.cos(r) - vv * Math.sin(r), y, cz + u * Math.sin(r) + vv * Math.cos(r));
    return [P(-w / 2, v0), P(w / 2, v0), P(w / 2, v0 + d), P(-w / 2, v0 + d)];
  };
  /** 家具の寸法の読み書き（ハンドル用）。幅はキッチンだけ len（= 幅 + 0.3）で持つ */
  const dimsOf = (it: FurnitureItem) => furnitureDims(it);
  const applyWidth = (x: FurnitureItem, w: number) => {
    if (x.kind === 'kitchen') x.len = +(w + 0.3).toFixed(2);
    else if (x.kind === 'bed') x.w = +(w - 0.06).toFixed(2);
    else x.w = +w.toFixed(2);
  };
  /**
   * CAD のハンドル: 回転（前面の先の丸）・幅（左右の辺の四角）・奥行（前面の四角）。
   * pos を渡すとその位置・寸法でのハンドル（ドラッグ中の下見せ）
   */
  const handlesFor = (it: FurnitureItem, f: Floor, pos: { x: number; y: number; rot: number } = it, dims: { w: number; d: number; v0: number } = dimsOf(it)): Handle3D[] => {
    if (it.joinery) return joineryHandles(it.joinery, f, pos);
    const { w, d, v0 } = dims;
    const r = (pos.rot * Math.PI) / 180;
    const cx = pos.x / 1000;
    const cz = pos.y / 1000;
    const room = f.rooms.find((rm) => pointInPolygon({ x: pos.x, y: pos.y }, rm.polygon));
    const y = f.elevation / 1000 + (room ? roomFloorOffsetMm(room) / 1000 : 0) + 0.05;
    const P = (u: number, vv: number) => new THREE.Vector3(cx + u * Math.cos(r) - vv * Math.sin(r), y, cz + u * Math.sin(r) + vv * Math.cos(r));
    const out: Handle3D[] = [{ id: 'rot', kind: 'rotate', pos: P(0, v0 + d + 0.45), title: 'ドラッグで回す（15° 刻み。Shift で自由）' }];
    if (WIDTH_KINDS.has(it.kind)) {
      out.push({ id: 'w+', kind: 'size', pos: P(w / 2, v0 + d / 2), title: 'ドラッグで幅を変える' }, { id: 'w-', kind: 'size', pos: P(-w / 2, v0 + d / 2), title: 'ドラッグで幅を変える' });
    }
    if (DEPTH_KINDS.has(it.kind) || (it.kind === 'kitchen' && it.kitchenType === 'l')) out.push({ id: 'd+', kind: 'size', pos: P(0, v0 + d), title: it.kind === 'kitchen' ? 'ドラッグで袖の長さを変える' : 'ドラッグで奥行を変える' });
    return out;
  };
  // ---- 寸法で作る造作のつまみ（幅・奥行・高さ・取付高さ。10mm 刻み、Shift で 1mm。壁・床・天井の近くで吸い付く） ----
  const roomAt = (f: Floor, pos: Vec2, rot: number) => {
    const r = (rot * Math.PI) / 180;
    const q = { x: pos.x - Math.sin(r) * 100, y: pos.y + Math.cos(r) * 100 };
    return f.rooms.find((rm) => pointInPolygon(q, rm.polygon));
  };
  const joineryPoint = (f: Floor, pos: { x: number; y: number; rot: number }) => {
    const r = (pos.rot * Math.PI) / 180;
    const room = roomAt(f, pos, pos.rot);
    const y0 = f.elevation / 1000 + (room ? roomFloorOffsetMm(room) / 1000 : 0);
    return (u: number, vv: number, y: number) => new THREE.Vector3((pos.x + u * Math.cos(r) - vv * Math.sin(r)) / 1000, y0 + y / 1000, (pos.y + u * Math.sin(r) + vv * Math.cos(r)) / 1000);
  };
  const joineryHandles = (s: JoinerySpec, f: Floor, pos: { x: number; y: number; rot: number }): Handle3D[] => {
    const P = joineryPoint(f, pos);
    const front = s.kind === 'niche' ? 0 : s.d;
    const mid = s.base + s.h / 2;
    const out: Handle3D[] = [
      { id: 'j:w+', kind: 'size', pos: P(s.w / 2, front, mid), title: '幅。横にドラッグ（10mm 刻み。Shift で 1mm）' },
      { id: 'j:w-', kind: 'size', pos: P(-s.w / 2, front, mid), title: '幅。横にドラッグ（10mm 刻み。Shift で 1mm）' },
      { id: 'j:top', kind: 'pitch', on: true, pos: P(0, front, s.base + s.h), title: '上端の高さ。上下にドラッグ' },
    ];
    if (s.kind !== 'niche') out.push({ id: 'j:d', kind: 'size', pos: P(s.w / 4, front, s.base + s.h), title: '奥行。手前・奥にドラッグ' });
    if (s.kind !== 'kitchenWall') out.push({ id: 'j:base', kind: 'pitch', pos: P(-s.w / 4, front, s.base), title: '取付高さ。上下にドラッグ（全体が動きます）' });
    return out;
  };
  let jdrag: { id: string; f: Floor; s0: JoinerySpec; p0: { x: number; y: number; rot: number }; at: THREE.Vector3; dir: THREE.Vector3; t0: number; preview: { s: JoinerySpec; x: number; y: number } | null } | null = null;
  /** 画面の点の視線に、軸（at + dir·t）がいちばん近づく t (m)。視線と軸がほぼ平行なら null */
  const alongAxis = (ndc: THREE.Vector2, at: THREE.Vector3, dir: THREE.Vector3): number | null => {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, v.camera);
    const { origin: o, direction: e } = rc.ray;
    const w = at.clone().sub(o);
    const b = dir.dot(e);
    const den = 1 - b * b;
    if (den < 0.01) return null;
    return (b * e.dot(w) - dir.dot(w)) / den;
  };
  const joineryDragStart = (hd: Handle3D, it: FurnitureItem, f: Floor, ndc: THREE.Vector2): boolean => {
    const s0 = structuredClone(it.joinery!);
    const r = (it.rot * Math.PI) / 180;
    const u = new THREE.Vector3(Math.cos(r), 0, Math.sin(r));
    const dir = hd.id === 'j:w+' ? u : hd.id === 'j:w-' ? u.negate() : hd.id === 'j:d' ? new THREE.Vector3(-Math.sin(r), 0, Math.cos(r)) : new THREE.Vector3(0, 1, 0);
    jdrag = { id: hd.id, f, s0, p0: { x: it.x, y: it.y, rot: it.rot }, at: hd.pos.clone(), dir, t0: alongAxis(ndc, hd.pos, dir) ?? 0, preview: null };
    return true;
  };
  const joineryDragMove = (ndc: THREE.Vector2) => {
    const j = jdrag;
    if (!j) return;
    const t = alongAxis(ndc, j.at, j.dir);
    if (t == null) return;
    const mm = (t - j.t0) * 1000;
    const step = v.dragMods.shift ? 1 : 10;
    const s = structuredClone(j.s0);
    let pos = { x: j.p0.x, y: j.p0.y };
    let label = '';
    /** 近く（30mm）に吸い付く先があればそこへ */
    const near = (val: number, to: (number | null)[]) => to.find((q): q is number => q != null && !v.dragMods.shift && Math.abs(val - q) < 30);
    if (j.id === 'j:w+' || j.id === 'j:w-') {
      const sg = j.id === 'j:w+' ? 1 : -1;
      const side = sideWalls(j.f, j.p0, s.d);
      const raw = j.s0.w + mm;
      const wall = sg > 0 ? side.right : side.left == null ? null : -side.left;
      s.w = Math.max(100, near(raw, [wall == null ? null : wall + j.s0.w / 2]) ?? snapTo(raw, step));
      pos = slideJoinery(j.p0, (sg * (s.w - j.s0.w)) / 2);
      s.known = [...new Set([...s.known, 'w'])];
      label = `幅 ${s.w.toLocaleString()} mm`;
    } else if (j.id === 'j:d') {
      s.d = Math.max(10, snapTo(j.s0.d + mm, step));
      s.known = [...new Set([...s.known, 'd'])];
      label = `奥行 ${s.d.toLocaleString()} mm`;
    } else {
      const r = (j.p0.rot * Math.PI) / 180;
      const ch = ceilingAt(j.f, { x: j.p0.x - Math.sin(r) * 100, y: j.p0.y + Math.cos(r) * 100 });
      const floating = s.kind === 'counter' && s.base > 0;
      if (j.id === 'j:top' && !floating) {
        const raw = j.s0.base + j.s0.h + mm;
        const top = near(raw, [ch]) ?? snapTo(raw, step);
        s.h = Math.max(6, top - s.base);
        s.known = [...new Set([...s.known, 'h'])];
        label = `上端 ${(s.base + s.h).toLocaleString()} mm${s.base + s.h === ch ? '（天井まで）' : ''}`;
      } else {
        const raw = j.s0.base + mm;
        s.base = Math.max(0, near(raw, [0, ch - s.h]) ?? snapTo(raw, step));
        s.known = [...new Set([...s.known, 'base', ...(floating ? ['h'] : [])])];
        label = floating ? `天端 ${(s.base + s.h).toLocaleString()} mm` : `取付高さ ${s.base.toLocaleString()} mm${s.base + s.h === ch ? '（天井付け）' : ''}`;
      }
    }
    j.preview = { s, ...pos };
    const it = selected();
    if (!it) return;
    const shown = { ...it, joinery: s };
    const at = { ...pos, rot: j.p0.rot };
    v.setSelection(joineryOutline(s, j.f, at), true);
    v.setHandles(joineryHandles(s, j.f, at));
    v.setDimLines(dimLinesFor(shown, j.f, at));
    v.setDragLabel(label);
  };
  const joineryDragEnd = (moved: boolean) => {
    const j = jdrag;
    jdrag = null;
    v.setDragLabel(null);
    if (!moved || !j?.preview) {
      showSel();
      return;
    }
    const pv = j.preview;
    editSel((x) => {
      putJoinery(x, pv.s);
      x.x = pv.x;
      x.y = pv.y;
    });
  };
  /** 造作の正面の枠（選択の印・ドラッグ中の下見せ） */
  const joineryOutline = (s: JoinerySpec, f: Floor, pos: { x: number; y: number; rot: number }): THREE.Vector3[] => {
    const P = joineryPoint(f, pos);
    const front = s.kind === 'niche' ? 0 : s.d;
    return [P(-s.w / 2, front, s.base), P(s.w / 2, front, s.base), P(s.w / 2, front, s.base + s.h), P(-s.w / 2, front, s.base + s.h)];
  };
  const outlineOf = (it: FurnitureItem, f: Floor, pos: { x: number; y: number; rot: number } = it) => (it.joinery ? joineryOutline(it.joinery, f, pos) : footprintWorld(it, f, pos));

  /** 選んでいる家具に枠・ハンドル・寸法線を出す（無ければ消す） */
  const showSel = () => {
    const it = selected();
    const f = it && sel ? floorOf(sel.level) : null;
    v.setSelection(it && f ? outlineOf(it, f) : null, !!it?.joinery);
    v.setHandles(it && f && active && !add ? handlesFor(it, f) : null);
    v.setDimLines(it && f && active && !add ? dimLinesFor(it, f) : null);
    if (it && f && active) v.onDimEdit = applyGapEdit;
  };
  /** ハンドルを掴んで回す・広げる間の状態 */
  let hdrag: { id: string; f: Floor; x0: number; y0: number; rot0: number; dims0: { w: number; d: number; v0: number }; preview: { x: number; y: number; rot: number; w: number; d: number } | null } | null = null;
  const handleDragStart = (ndc: THREE.Vector2 | undefined): boolean => {
    if (!ndc || !sel) return false;
    const hd = v.pickHandle(ndc);
    if (!hd) return false;
    const it = selected();
    const f = floorOf(sel.level);
    if (!it || !f) return false;
    if (it.joinery) return joineryDragStart(hd, it, f, ndc);
    hdrag = { id: hd.id, f, x0: it.x, y0: it.y, rot0: it.rot, dims0: dimsOf(it), preview: null };
    moving = false;
    return true;
  };
  const handleDragMove = (p: THREE.Vector3) => {
    if (!hdrag) return;
    const it = selected();
    if (!it) return;
    const { id, f, x0, y0, rot0, dims0 } = hdrag;
    const fine = v.dragMods.shift;
    const cx = x0 / 1000;
    const cz = y0 / 1000;
    const dx = p.x - cx;
    const dz = p.z - cz;
    let pv = { x: x0, y: y0, rot: rot0, w: dims0.w, d: dims0.d };
    let label = '';
    if (id === 'rot') {
      // ハンドルは前面（local +v）の先にあるので、その向き = rot + 90°
      const deg = (Math.atan2(dz, dx) * 180) / Math.PI - 90;
      const rot = normDeg(fine ? Math.round(deg) : snapTo(deg, 15));
      pv = { ...pv, rot };
      label = `${rot}°`;
    } else {
      const r = (rot0 * Math.PI) / 180;
      const u = dx * Math.cos(r) + dz * Math.sin(r);
      const vv = -dx * Math.sin(r) + dz * Math.cos(r);
      const step = fine ? 0.01 : 0.05;
      if (id === 'w+' || id === 'w-') {
        const far = dims0.w / 2;
        const raw = id === 'w+' ? u + far : -u + far;
        const w = Math.max(0.4, Math.min(6, snapTo(raw, step)));
        const shift = ((w - dims0.w) / 2) * (id === 'w+' ? 1 : -1);
        pv = { ...pv, w, x: Math.round(x0 + shift * Math.cos(r) * 1000), y: Math.round(y0 + shift * Math.sin(r) * 1000) };
        label = `${it.kind === 'kitchen' ? '長さ' : it.kind === 'hanger' ? '長さ' : '幅'} ${(it.kind === 'kitchen' ? w + 0.3 : w).toFixed(2)} m`;
      } else {
        const d = Math.max(0.15, Math.min(3, snapTo(vv - dims0.v0, step)));
        pv = { ...pv, d };
        label = `${it.kind === 'kitchen' ? '袖' : '奥行'} ${d.toFixed(2)} m`;
      }
    }
    hdrag.preview = pv;
    const dims = { w: pv.w, d: pv.d, v0: dims0.v0 };
    v.setSelection(footprintWorldDims(f, pv, dims));
    v.setHandles(handlesFor(it, f, pv, dims));
    v.setDimLines(dimLinesFor(it, f, pv, dims));
    v.setDragLabel(label);
  };
  const handleDragEnd = (moved: boolean) => {
    if (!hdrag) return;
    const d = hdrag;
    hdrag = null;
    if (!moved || !d.preview) {
      showSel();
      return;
    }
    const pv = d.preview;
    editSel((x) => {
      x.rot = pv.rot;
      if (d.id === 'w+' || d.id === 'w-') {
        applyWidth(x, pv.w);
        x.x = pv.x;
        x.y = pv.y;
      } else if (d.id === 'd+') x.d = +pv.d.toFixed(2);
    });
  };
  /** 寸法を指定した足元の外形（ドラッグ中の下見せ） */
  const footprintWorldDims = (f: Floor, pos: { x: number; y: number; rot: number }, dims: { w: number; d: number; v0: number }): THREE.Vector3[] => {
    const { w, d, v0 } = dims;
    const r = (pos.rot * Math.PI) / 180;
    const cx = pos.x / 1000;
    const cz = pos.y / 1000;
    const room = f.rooms.find((rm) => pointInPolygon({ x: pos.x, y: pos.y }, rm.polygon));
    const y = f.elevation / 1000 + (room ? roomFloorOffsetMm(room) / 1000 : 0);
    const P = (u: number, vv: number) => new THREE.Vector3(cx + u * Math.cos(r) - vv * Math.sin(r), y, cz + u * Math.sin(r) + vv * Math.cos(r));
    return [P(-w / 2, v0), P(w / 2, v0), P(w / 2, v0 + d), P(-w / 2, v0 + d)];
  };
  /**
   * 選んだ家具の寸法線（CAD・ウォークインホームの「選ぶと寸法が出る」）:
   * 幅 W・奥行 D（黒）と、背面・正面・左右の壁までの距離（青。壁芯の多角形から壁の半分の厚さ 60 を引いた、仕上げ面までの概算）。
   * 青の札はクリックして数値を打つと、その距離になるように家具が動く（applyGapEdit）
   */
  const dimLinesFor = (it: FurnitureItem, f: Floor, pos: { x: number; y: number; rot: number } = it, dims: { w: number; d: number; v0: number } = dimsOf(it)): DimLine3D[] => {
    const { w, d, v0 } = dims;
    const r = (pos.rot * Math.PI) / 180;
    const cx = pos.x / 1000;
    const cz = pos.y / 1000;
    const room = f.rooms.find((rm) => pointInPolygon({ x: pos.x, y: pos.y }, rm.polygon));
    const y = f.elevation / 1000 + (room ? roomFloorOffsetMm(room) / 1000 : 0) + 0.03;
    const P = (u: number, vv: number) => new THREE.Vector3(cx + u * Math.cos(r) - vv * Math.sin(r), y, cz + u * Math.sin(r) + vv * Math.cos(r));
    if (it.joinery) {
      const s = it.joinery;
      const Q = joineryPoint(f, pos);
      const front = s.kind === 'niche' ? 0 : s.d;
      const out: DimLine3D[] = [
        { id: 'w', a: Q(-s.w / 2, front, s.base + s.h + 60), b: Q(s.w / 2, front, s.base + s.h + 60), label: `W ${s.w.toLocaleString()}` },
        { id: 'h', a: Q(s.w / 2 + 60, front, s.base), b: Q(s.w / 2 + 60, front, s.base + s.h), label: `H ${s.h.toLocaleString()}` },
      ];
      if (s.kind !== 'niche') out.push({ id: 'd', a: Q(s.w / 2, 0, s.base + s.h + 60), b: Q(s.w / 2, s.d, s.base + s.h + 60), label: `D ${s.d.toLocaleString()}` });
      if (s.base > 0) out.push({ id: 'base', a: Q(-s.w / 2 - 60, front, 0), b: Q(-s.w / 2 - 60, front, s.base), label: `下 ${s.base.toLocaleString()}` });
      const side = sideWalls(f, pos, s.d);
      const gl = side.left == null ? 0 : -s.w / 2 - side.left;
      const gr = side.right == null ? 0 : side.right - s.w / 2;
      if (gl > 0.4 && gl < 12000) out.push({ id: 'gap:a', a: Q(-s.w / 2, front, s.base + s.h / 2), b: Q(side.left!, front, s.base + s.h / 2), label: (+gl.toFixed(1)).toLocaleString(), kind: 'gap', editable: true });
      if (gr > 0.4 && gr < 12000) out.push({ id: 'gap:b', a: Q(s.w / 2, front, s.base + s.h / 2), b: Q(side.right!, front, s.base + s.h / 2), label: (+gr.toFixed(1)).toLocaleString(), kind: 'gap', editable: true });
      return out;
    }
    const out: DimLine3D[] = [
      { id: 'w', a: P(-w / 2, v0 + d + 0.22), b: P(w / 2, v0 + d + 0.22), label: `W ${mmText(w * 1000)}` },
      { id: 'd', a: P(w / 2 + 0.22, v0), b: P(w / 2 + 0.22, v0 + d), label: `D ${mmText(d * 1000)}` },
    ];
    if (room) {
      const g = furnitureGaps(pos, dims, room.polygon, 60);
      const uDir = new THREE.Vector3(Math.cos(r), 0, Math.sin(r));
      const vDir = new THREE.Vector3(-Math.sin(r), 0, Math.cos(r));
      const gap = (id: string, val: number | null, a: THREE.Vector3, dir: THREE.Vector3) => {
        if (val == null || val < 10 || val > 12000) return;
        out.push({ id, a, b: a.clone().addScaledVector(dir, val / 1000), label: mmText(val), kind: 'gap', editable: true });
      };
      gap('gap:back', g.back, P(0, v0), vDir.clone().negate());
      gap('gap:front', g.front, P(0, v0 + d), vDir);
      gap('gap:a', g.sideA, P(-w / 2, v0 + d / 2), uDir.clone().negate());
      gap('gap:b', g.sideB, P(w / 2, v0 + d / 2), uDir);
    }
    return out;
  };
  /** 青の札（壁までの距離）に数値を打ったとき: その距離になるように家具を動かす */
  const applyGapEdit = (id: string, val: number) => {
    const it = selected();
    const f = sel ? floorOf(sel.level) : null;
    if (!it || !f) return;
    if (it.joinery) {
      const side = sideWalls(f, it, it.joinery.d);
      const half = it.joinery.w / 2;
      const du = id === 'gap:a' && side.left != null ? side.left + half + val : id === 'gap:b' && side.right != null ? side.right - half - val : null;
      if (du != null) editSel((x) => Object.assign(x, slideJoinery(x, du)));
      return;
    }
    const room = f.rooms.find((rm) => pointInPolygon({ x: it.x, y: it.y }, rm.polygon));
    if (!room) return;
    const g = furnitureGaps(it, dimsOf(it), room.polygon, 60);
    const key = id === 'gap:back' ? 'back' : id === 'gap:front' ? 'front' : id === 'gap:a' ? 'sideA' : id === 'gap:b' ? 'sideB' : null;
    if (!key) return;
    const cur = g[key];
    if (cur == null) return;
    const want = Math.max(0, Math.round(val));
    const delta = want - cur;
    const r = (it.rot * Math.PI) / 180;
    const u = { x: Math.cos(r), y: Math.sin(r) };
    const vv = { x: -Math.sin(r), y: Math.cos(r) };
    // 背面の空きを増やす = 部屋側（+v）へ、正面を増やす = 壁側（−v）へ、−u 側を増やす = +u へ、+u 側を増やす = −u へ
    const dir = key === 'back' ? vv : key === 'front' ? { x: -vv.x, y: -vv.y } : key === 'sideA' ? u : { x: -u.x, y: -u.y };
    editSel((x) => {
      x.x = Math.round(x.x + dir.x * delta);
      x.y = Math.round(x.y + dir.y * delta);
    });
    toast(`${labelOf(it)}を壁から ${mmText(want)} mm の位置にしました`, 'ok', 2000);
  };
  /** 矢印キーで 10 mm（Shift 100・Ctrl 半間）ずつ動かす。Delete で消す、Esc で選ぶのをやめる、R で 90° 回す（入力欄に文字を打っている間は効かせない） */
  const onKey = (e: KeyboardEvent) => {
    if (!active || !sel || add) return;
    const tg = e.target as HTMLElement | null;
    if (tg && (tg.tagName === 'INPUT' || tg.tagName === 'SELECT' || tg.tagName === 'TEXTAREA' || tg.isContentEditable)) return;
    const step = e.ctrlKey || e.metaKey ? (model()?.module?.grid ?? 455) : e.shiftKey ? 100 : 10;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };
    const mv = (dx: number, dy: number) => {
      handled();
      editSel((x) => {
        x.x += dx;
        x.y += dy;
      });
    };
    if (e.key === 'ArrowLeft') mv(-step, 0);
    else if (e.key === 'ArrowRight') mv(step, 0);
    else if (e.key === 'ArrowUp') mv(0, -step);
    else if (e.key === 'ArrowDown') mv(0, step);
    else if (e.key === 'Delete' || e.key === 'Backspace') {
      handled();
      const s = sel;
      const list = explicit(s.level);
      const i = list.findIndex((q) => q.id === s.id);
      if (i >= 0) list.splice(i, 1);
      sel = null;
      commit();
    } else if (e.key === 'Escape') {
      handled();
      sel = null;
      moving = false;
      render();
    } else if (e.key.toLowerCase() === 'r') {
      handled();
      editSel((x) => (x.rot = ((x.rot + (e.shiftKey ? -90 : 90) + 540) % 360) - 180));
    }
  };
  window.addEventListener('keydown', onKey, true);
  /** 選んだ家具の上で押したらドラッグ開始（道具を開いていて、その家具を選んでいるときだけ。それ以外はカメラ操作のまま）。先にハンドルを見る */
  /** 点（mm）から家具の足元の外形までの距離（m。中なら 0） */
  const itemDist = (it: FurnitureItem, p: Vec2): number => {
    const { w, d, v0 } = furnitureDims(it);
    const r = (it.rot * Math.PI) / 180;
    const dx = (p.x - it.x) / 1000;
    const dy = (p.y - it.y) / 1000;
    const u = dx * Math.cos(r) + dy * Math.sin(r);
    const vv = -dx * Math.sin(r) + dy * Math.cos(r);
    return Math.max(Math.abs(u) - w / 2, v0 - vv, vv - (v0 + d), 0);
  };
  const dragStart = (p: THREE.Vector3, ndc?: THREE.Vector2): boolean => {
    if (!active || add || !sel) return false;
    if (handleDragStart(ndc)) return true;
    const f = floorAt(p.y);
    if (!f || f.level !== sel.level) return false;
    const pt = { x: p.x * 1000, y: p.z * 1000 };
    // 選んでいる家具を優先: 押した面の点が足元の外形から 30cm 以内なら掴む
    // （背もたれの天端・フードなど、斜めから見ると足元の外形の外に当たる面を押しても掴める。下に敷いたラグに取られない）
    const cur = selected();
    const it = cur && itemDist(cur, pt) <= 0.3 ? cur : itemAt(f.level, pt, 0.08, 0.6);
    if (!it || it.id !== sel.id) return false;
    drag = { x0: it.x, y0: it.y, rot0: it.rot, p0: p.clone(), f, preview: null };
    moving = false;
    return true;
  };
  const dragMove = (p: THREE.Vector3, ndc?: THREE.Vector2) => {
    if (jdrag) {
      if (ndc) joineryDragMove(ndc);
      return;
    }
    if (hdrag) {
      handleDragMove(p);
      return;
    }
    if (!drag) return;
    const it = selected();
    if (!it) return;
    const raw = { x: drag.x0 + (p.x - drag.p0.x) * 1000, y: drag.y0 + (p.z - drag.p0.z) * 1000 };
    // 壁に背を付ける家具は、壁ぎわ（70cm 以内）まで持っていくと壁に吸着（向きも壁に沿う）。部屋の中では自由に動く
    const snap = it.joinery ? (it.joinery.kind === 'kitchenWall' ? null : snapJoinery(drag.f, it, raw, it.joinery.kind === 'niche' ? 2500 : 700)) : WALL_KINDS.has(it.kind) ? snapToWall(drag.f, raw, 700) : null;
    drag.preview = snap ?? { x: Math.round(raw.x), y: Math.round(raw.y), rot: drag.rot0 };
    v.setSelection(outlineOf(it, drag.f, drag.preview), !!it.joinery);
    v.setHandles(handlesFor(it, drag.f, drag.preview));
    v.setDimLines(dimLinesFor(it, drag.f, drag.preview));
  };
  const dragEnd = (_p: THREE.Vector3, moved: boolean) => {
    if (jdrag) {
      joineryDragEnd(moved);
      return;
    }
    if (hdrag) {
      handleDragEnd(moved);
      return;
    }
    if (!drag) return;
    const d = drag;
    drag = null;
    if (!moved || !d.preview) {
      showSel();
      return;
    }
    const pv = d.preview;
    const room = d.f.rooms.find((r) => pointInPolygon({ x: pv.x, y: pv.y }, r.polygon));
    editSel((x) => Object.assign(x, pv, { roomId: room?.id ?? x.roomId }));
  };

  const onPick = (pt: THREE.Vector3, ndc?: THREE.Vector2) => {
    const f = floorAt(pt.y);
    if (!f) return;
    const p = { x: pt.x * 1000, y: pt.z * 1000 };
    const room = f.rooms.find((r) => pointInPolygon(p, r.polygon));
    if (add || (moving && sel)) {
      if (add?.outlet) {
        const at = snapJoinery(f, { x: p.x, y: p.y, rot: 0 }, p, 600);
        if (!at) {
          toast('壁をクリックしてください', 'info');
          return;
        }
        const up = pt.y * 1000 - f.elevation - (room ? roomFloorOffsetMm(room) : 0);
        (f.outlets ??= []).push({ id: `c${Date.now().toString(36)}`, ...at, h: up > 80 ? snapTo(up, 50) : 250, kind: up > 900 && up < 1400 ? 'switch' : 'outlet' });
        commit();
        return;
      }
      const jn = add?.joinery?.spec ?? (add ? undefined : selected()?.joinery);
      if (jn) {
        // 作業台・腰壁・収納は部屋の中にも置ける（床をクリックしたとき、壁から 900mm より離れていれば、その場に）
        const free = jn.kind === 'shelf' || jn.kind === 'niche' ? 2500 : 900;
        const at = snapJoinery(f, { x: p.x, y: p.y, rot: 0, joinery: jn }, p, free) ?? { x: Math.round(p.x), y: Math.round(p.y), rot: snapJoinery(f, { x: p.x, y: p.y, rot: 0 }, p, 1e5)?.rot ?? 0 };
        const q = roomAt(f, at, at.rot);
        if (add) {
          const s = structuredClone(jn);
          // 壁の途中をクリックしたときは、棚・ニッチの下端をその高さに
          const up = pt.y * 1000 - f.elevation - (q ? roomFloorOffsetMm(q) : 0);
          if ((s.kind === 'shelf' || s.kind === 'niche') && up > 300) s.base = snapTo(up, 50);
          const x: FurnitureItem = { id: `u${Date.now().toString(36)}`, kind: 'builtin', ...at, roomId: q?.id };
          putJoinery(x, s);
          explicit(f.level).push(x);
          sel = { level: f.level, id: x.id };
          add = null;
          toast(`${labelOf(x)}を付けました。寸法は欄に mm で入れるか、印をドラッグで直せます`, 'ok', 3000);
        } else {
          const s = sel!;
          const x = explicit(s.level).find((o) => o.id === s.id);
          if (x) Object.assign(x, at, { roomId: q?.id ?? x.roomId });
          moving = false;
        }
        commit();
        return;
      }
      const kind = add ? add.kind : selected()?.kind;
      if (!kind) return;
      const wallish = WALL_KINDS.has(kind);
      const snap = wallish ? snapToWall(f, p) : null;
      const pos = snap ?? { x: Math.round(p.x), y: Math.round(p.y), rot: snapToWall(f, p)?.rot ?? 0 };
      if (add) {
        const list = explicit(f.level);
        const id = `u${Date.now().toString(36)}`;
        const defaults: Partial<FurnitureItem> = kind === 'builtin' ? { variant: add.variant ?? 'wallShelf' } : kind === 'kitchen' ? { len: 2.7, kitchenType: add.kitchenType ?? 'peninsula' } : kind === 'sofa' ? { w: 2.1 } : kind === 'tv' ? { w: 1.8 } : kind === 'rug' ? { w: 2.2, d: 1.6 } : kind === 'hanger' ? { w: 1.8 } : kind === 'washstand' ? { w: 0.9 } : {};
        list.push({ id, kind, ...pos, roomId: room?.id, ...defaults });
        sel = { level: f.level, id };
        add = null;
        toast(`${labelOf(list[list.length - 1])}を置きました。向き・幅はパネルで変えられます`, 'ok', 2500);
      } else if (sel) {
        const s = sel;
        const x = explicit(s.level).find((q) => q.id === s.id);
        if (x) Object.assign(x, pos, { roomId: room?.id ?? x.roomId });
        moving = false;
      }
      commit();
      return;
    }
    // 見ている物を優先: 家具でない物（窓・壁・床・外構の物）をクリックしたら、その物の道具へ
    if (ndc && v.onPickIdle) {
      const hit = v.pickHit(ndc);
      if (hit && hit.group !== 'furniture' && !(hit.group === 'building' && itemAt(f.level, p)) && v.onPickIdle(hit, ndc)) return;
    }
    const it = itemAt(f.level, p);
    sel = it ? { level: f.level, id: it.id } : null;
    render();
  };
  /** 壁の中のニッチ（家具ではなく壁の面に当たる）か */
  const nicheHere = (pt: THREE.Vector3): boolean => {
    const f = floorAt(pt.y);
    const it = f && itemAt(f.level, { x: pt.x * 1000, y: pt.z * 1000 }, 0.03);
    if (!f || it?.joinery?.kind !== 'niche') return false;
    const y = pt.y * 1000 - f.elevation;
    return y > it.joinery.base - 100 && y < it.joinery.base + it.joinery.h + 100;
  };
  /** 道具を開いていないときのクリック: その点に家具があれば道具を開いて選ぶ */
  const pickHere = (pt: THREE.Vector3): boolean => {
    const f = floorAt(pt.y);
    if (!f) return false;
    // 家具の面をクリックしたときは、足元の外形から 0.6m まで（照明の笠・フードなど張り出した部品）も同じ家具とみなす
    const it = itemAt(f.level, { x: pt.x * 1000, y: pt.z * 1000 }, 0.08, 0.6);
    if (!it) return false;
    if (!active) setActive(true);
    sel = { level: f.level, id: it.id };
    add = null;
    moving = false;
    render();
    return true;
  };

  const labelOf = (it: FurnitureItem) => (it.joinery ? joineryLabel(it.joinery.kind) : it.kind === 'builtin' ? BUILTIN_VARIANTS[it.variant ?? 'wallShelf'].label : FURNITURE_LABEL[it.kind]);
  const num = (label: string, value: number, step: number, min: number, max: number, set: (x: FurnitureItem, v: number) => void) =>
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('input', { type: 'number', step, min, max, value: +value.toFixed(2), onchange: (e: Event) => editSel((x) => set(x, +(e.target as HTMLInputElement).value)) }));
  const pick = <T extends string>(label: string, opts: [T, string][], cur: T, set: (x: FurnitureItem, v: T) => void) =>
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('select', { onchange: (e: Event) => editSel((x) => set(x, (e.target as HTMLSelectElement).value as T)) }, opts.map(([val, l]) => h('option', { value: val, selected: val === cur }, l))));

  /** 欄の変更を、いまの操作（Tab・ボタンを押す）が終わってから入れる。途中で描き直すと、次に打つ欄・押しかけのボタンが消える */
  const later: (() => void)[] = [];
  let pressing = false;
  const flush = () => {
    if (pressing) return;
    for (const run of later.splice(0)) run();
  };
  const editLater = (s: { level: number; id: string }, fn: (x: FurnitureItem) => void) => {
    later.push(() => {
      const x = explicit(s.level).find((q) => q.id === s.id);
      if (!x) return;
      fn(x);
      commit();
    });
    window.setTimeout(flush, 0);
  };
  panel.addEventListener('pointerdown', () => (pressing = true), true);
  for (const e of ['pointerup', 'pointercancel'])
    window.addEventListener(e, () => {
      if (!pressing) return;
      pressing = false;
      window.setTimeout(flush, 0);
    }, true);
  function render() {
    keepFocus(panel, draw);
  }
  function draw() {
    clear(panel);
    panel.hidden = !active;
    showSel();
    if (!active) return;
    panel.append(
      h('div', { class: 'furn-head' }, h('strong', null, '家具・造作'), h('button', { class: 'btn sm ghost', onclick: () => setActive(false) }, '閉じる')),
      h('p', { class: 'hint' }, add?.outlet ? 'コンセント・スイッチのある壁をクリック（もう一度ボタンを押すと終わり）' : add?.joinery ? `「${joineryLabel(add.joinery.spec.kind)}」: 付けたい壁をクリック` : add ? `「${add.kind === 'builtin' ? BUILTIN_VARIANTS[add.variant ?? 'wallShelf'].label : add.kind === 'kitchen' ? `キッチン（${KITCHEN_TYPES.find((k) => k[0] === add!.kitchenType)?.[1] ?? ''}）` : FURNITURE_LABEL[add.kind]}」: 置きたい壁ぎわの床をクリック` : moving ? '移す先の床をクリック（壁ぎわの家具は壁に付きます）' : sel && selected()?.joinery ? '寸法は mm で入れます（Tab で次へ）。四角の印 = 幅・奥行、上下の印 = 高さ・取付高さ。壁・床・天井の近くで吸い付きます' : sel ? '橙の枠が選んだ家具。掴んでドラッグで動かし、前の丸で回し、辺の四角で広げます（壁ぎわの家具は壁に沿います。Shift で細かく）。黒の札は幅・奥行、青の札は壁までの距離で、青をクリックして数値を打つとその位置に動きます。矢印キーで 10 mm（Shift 100・Ctrl 半間）ずつ動かせます' : '家具をクリックして選ぶ／下から選んで床をクリックで置く'),
    );
    const it = selected();
    if (it) {
      const box = h('div', { class: 'furn-sel' }, h('div', { class: 'field-label' }, labelOf(it)));
      box.append(
        h(
          'div',
          { class: 'btn-row' },
          h('button', { class: 'btn sm', onclick: () => editSel((x) => (x.rot = ((x.rot - 90 + 540) % 360) - 180)) }, '↶ 90°'),
          h('button', { class: 'btn sm', onclick: () => editSel((x) => (x.rot = ((x.rot + 90 + 540) % 360) - 180)) }, '↷ 90°'),
          h('button', { class: `btn sm ${moving ? 'dark' : ''}`, onclick: () => { moving = !moving; add = null; render(); } }, '移す'),
        ),
      );
      if (it.kind === 'kitchen') {
        box.append(
          pick('キッチンの型', KITCHEN_TYPES, it.kitchenType ?? 'peninsula', (x, val) => { x.kitchenType = val; clearDrawnKitchen(x); }),
          pick('コンロの位置（部屋側から見て）', [['right', '右'], ['left', '左']], it.stoveSide ?? 'right', (x, val) => (x.stoveSide = val)),
          pick('冷蔵庫', [['right', '右端'], ['left', '左端'], ['none', '置かない']], it.fridge ?? 'right', (x, val) => (x.fridge = val)),
          pick('レンジフード', [['on', 'あり'], ['off', 'なし']], it.hood === false ? 'off' : 'on', (x, val) => (x.hood = val === 'on')),
          num('長さ (m)', it.len ?? 3, 0.1, 1.5, 6, (x, val) => { x.len = val; clearDrawnKitchen(x); }),
        );
        if (it.kitchenType === 'l') box.append(num('袖の長さ (m)', it.d ?? 2.1, 0.1, 1.5, 2.8, (x, val) => (x.d = val)));
      }
      const jf = floorOf(sel!.level);
      if (it.joinery && jf)
        box.append(joineryFields({
          item: it, floor: jf, others: itemsOf(jf.level).filter((q) => q.id !== it.id),
          // 欄を出る動き（Tab）が終わってから描き直す（次に打つ欄を失わない）
          edit: (fn) => editLater(sel!, fn),
          refresh: render,
        }));
      if (focusOn('joinery') && !it.joinery && jf && joineryFrom(it, furnitureDims(it)))
        box.append(h('button', { class: 'btn sm block dark', onclick: () => editSel((x) => { const s = joineryFrom(x, furnitureDims(x)); if (!s) return; putJoinery(x, s); const at = snapJoinery(jf, x, x, 300); if (at) Object.assign(x, at); }) }, '寸法を mm で直せる造作にする'));
      if (it.kind === 'builtin' && !it.joinery) {
        const b = BUILTIN_VARIANTS[it.variant ?? 'wallShelf'];
        box.append(
          pick('造作の形', (Object.keys(BUILTIN_VARIANTS) as BuiltinVariant[]).map((k) => [k, BUILTIN_VARIANTS[k].label] as [BuiltinVariant, string]), it.variant ?? 'wallShelf', (x, val) => { x.variant = val; delete x.w; delete x.d; }),
          num('幅 (m)', it.w ?? b.w, 0.1, 0.4, 6, (x, val) => (x.w = val)),
          num('奥行 (m)', it.d ?? b.d, 0.05, 0.15, 0.8, (x, val) => (x.d = val)),
          h('p', { class: 'hint' }, b.note),
        );
      }
      if (['sofa', 'bed', 'tv', 'rug', 'cupboard', 'dining', 'hanger'].includes(it.kind)) box.append(num(it.kind === 'hanger' ? '長さ (m)' : '幅 (m)', furnitureDims(it).w, 0.1, 0.6, 6, (x, val) => (x.w = val)));
      if (it.kind === 'sofa' || it.kind === 'cupboard') {
        box.append(pick('形', SOFA_SHAPES as unknown as ['i' | 'l', string][], it.shape ?? 'i', (x, val) => (x.shape = val)));
        if (it.shape === 'l')
          box.append(
            pick(it.kind === 'sofa' ? 'カウチの側（部屋側から見て）' : '袖の側（部屋側から見て）', LEG_SIDES as unknown as ['left' | 'right', string][], it.legSide ?? 'right', (x, val) => (x.legSide = val)),
            num(it.kind === 'sofa' ? 'カウチの奥行 (m)' : '袖の長さ (m)', it.leg ?? (it.kind === 'sofa' ? 1.6 : 1.8), 0.1, it.kind === 'sofa' ? 1.2 : 0.9, 3, (x, val) => (x.leg = val)),
          );
      }
      if (it.kind === 'washstand') {
        box.append(
          num('幅 (m)', it.w ?? 0.77, 0.05, 0.6, 2.4, (x, val) => (x.w = val)),
          pick('作り', WASH_STYLES as unknown as ['unit' | 'custom', string][], it.washStyle ?? 'unit', (x, val) => (x.washStyle = val)),
        );
      }
      // 素材（木の色味・張地の色）: この家具だけ変える。標準はテイストの色
      if (WOOD_KINDS.has(it.kind)) box.append(pick('木の色味', WOOD_TONES, it.woodTone ?? 'natural', (x, val) => { if (val === 'natural') delete x.woodTone; else x.woodTone = val; }));
      if (FABRIC_KINDS.has(it.kind)) box.append(pick('張地の色', FABRIC_COLORS.map(([k, l]) => [k, l] as [FabricColor, string]), it.fabricColor ?? 'preset', (x, val) => { if (val === 'preset') delete x.fabricColor; else x.fabricColor = val; }));
      box.append(
        h('div', { class: 'btn-row' },
          it.joinery ? h('button', { class: 'btn sm', onclick: () => { const s = sel!; const x = structuredClone(it); x.id = `u${Date.now().toString(36)}`; Object.assign(x, slideJoinery(x, x.joinery!.w)); explicit(s.level).push(x); sel = { level: s.level, id: x.id }; commit(); } }, '複製') : null,
          h('button', { class: 'btn sm', onclick: () => { const s = sel!; const list = explicit(s.level); const i = list.findIndex((q) => q.id === s.id); if (i >= 0) list.splice(i, 1); sel = null; commit(); } }, '消す'),
          h('button', { class: 'btn sm ghost', onclick: () => { sel = null; moving = false; render(); } }, '選ぶのをやめる'),
        ),
      );
      panel.append(box);
    }
    const chip = (label: string, a: Add) =>
      h('button', { class: `btn sm ${add && add.kind === a.kind && add.variant === a.variant && add.kitchenType === a.kitchenType ? 'dark' : 'ghost'}`, onclick: () => { add = add && add.kind === a.kind && add.variant === a.variant && add.kitchenType === a.kitchenType ? null : a; moving = false; render(); } }, label);
    if (focusOn('joinery')) {
      const choose = (a: Add | null) => { add = a; moving = false; render(); };
      panel.append(joineryPalette((k) => add?.joinery?.key === k, (key, spec) => choose(add?.joinery?.key === key ? null : { kind: 'builtin', joinery: { key, spec } }), () => choose(add?.outlet ? null : { kind: 'builtin', outlet: true }), !!add?.outlet, render));
      const m = model();
      for (const f of m?.floors ?? []) {
        const read = (f.niches ?? []).filter((n) => !n.id.startsWith('jn:'));
        if (read.length)
          panel.append(h('div', { class: 'jn jn-list' }, h('div', { class: 'jn-label' }, `${f.level < 0 ? `地下 ${-f.level}` : f.level} 階の図面のニッチ`), read.map((n) => h('button', { class: 'btn sm', onclick: () => {
            const x = joineryFromNiche(f, n, `u${Date.now().toString(36)}`);
            explicit(f.level).push(x);
            f.niches = f.niches!.filter((q) => q !== n);
            sel = { level: f.level, id: x.id };
            commit();
          } }, `幅 ${Math.round(Math.hypot(n.b.x - n.a.x, n.b.y - n.a.y)).toLocaleString()} を直す`))));
        if (f.outlets?.length)
          panel.append(h('div', { class: 'jn jn-list' }, h('div', { class: 'jn-label' }, `${f.level < 0 ? `地下 ${-f.level}` : f.level} 階のコンセント・スイッチ（床からの高さ mm）`), f.outlets.map((o) => h('div', { class: 'jn-row' },
            h('input', { type: 'number', step: 5, 'data-k': o.id, value: o.h, 'aria-label': '床からの高さ', onchange: (e: Event) => { const val = +(e.target as HTMLInputElement).value; window.setTimeout(() => { o.h = Math.max(0, val); commit(); }, 0); } }),
            h('select', { 'aria-label': '種類', onchange: (e: Event) => { o.kind = (e.target as HTMLSelectElement).value as 'outlet' | 'switch'; commit(); } }, h('option', { value: 'outlet', selected: o.kind !== 'switch' }, 'コンセント'), h('option', { value: 'switch', selected: o.kind === 'switch' }, 'スイッチ')),
            h('button', { class: 'btn sm', onclick: () => { f.outlets = f.outlets!.filter((q) => q !== o); if (!f.outlets.length) delete f.outlets; commit(); } }, '消す')))));
      }
    }
    panel.append(
      h('div', { class: 'field-label', style: 'margin-top:8px' }, focusOn('joinery') ? 'そのほかの造作（形を選ぶだけ）' : '造作家具を置く'),
      h('div', { class: 'chips' }, (Object.keys(BUILTIN_VARIANTS) as BuiltinVariant[]).filter((k) => !focusOn('joinery') || ['wallShelf', 'shelfDesk', 'bench'].includes(k)).map((k) => chip(BUILTIN_VARIANTS[k].label.replace(/（.*$/, ''), { kind: 'builtin', variant: k }))),
      h('div', { class: 'field-label', style: 'margin-top:8px' }, 'キッチンを置く'),
      h('div', { class: 'chips' }, KITCHEN_TYPES.map(([k, l]) => chip(l.replace(/（.*$/, ''), { kind: 'kitchen', kitchenType: k }))),
      h('div', { class: 'field-label', style: 'margin-top:8px' }, '家具を置く'),
      h('div', { class: 'chips' }, ADD_FURNITURE.map((k) => chip(FURNITURE_LABEL[k], { kind: k }))),
    );
    const m = model();
    const manual = (m?.furniture ?? []).map((o) => o.level);
    if (manual.length)
      panel.append(
        h('button', { class: 'btn sm ghost block', style: 'margin-top:10px', onclick: () => { const mm = model(); if (!mm) return; mm.furniture = []; sel = null; commit(); } }, '自動配置に戻す（すべての階）'),
      );
  }

  function setActive(on: boolean) {
    active = on;
    if (on) onActivate?.();
    v.onPick = on ? onPick : null;
    if (!on) {
      sel = null;
      add = null;
      moving = false;
      hdrag = null;
      v.setHandles(null);
      v.setDimLines(null);
      if (v.onDimEdit === applyGapEdit) v.onDimEdit = null;
    }
    render();
    btn.classList.toggle('on', on);
  }

  // こだわりの参考資料（造作）から「この形を 3D に置く」: この道具を開いて、その形を置く状態にする
  // at があれば（図面のメモの場所）、その部屋の壁ぎわにそのまま置いて、見える位置へ寄る。置けなければクリックで置く状態にする
  on('place-builtin', (payload) => {
    const p = payload as { variant?: BuiltinVariant; at?: { level: number; x: number; y: number }; w?: number; d?: number; done?: () => void } | undefined;
    if (!p?.variant || !BUILTIN_VARIANTS[p.variant] || !model() || !host.isConnected) return;
    if (!active) setActive(true);
    sel = null;
    moving = false;
    const label = BUILTIN_VARIANTS[p.variant].label.replace(/（.*$/, '');
    const f = p.at ? floorOf(p.at.level) : null;
    /** 置いた造作が見える位置へ寄る（部屋の中から、壁に向かって。家具との間に壁が入らない所まで下がる） */
    const lookAt = (fl: Floor, at: { x: number; y: number; rot: number; roomId?: string }, w: number) => {
      const room = fl.rooms.find((x) => x.id === at.roomId);
      // 視線をさえぎる背の高い家具（本棚・壁面収納・冷蔵庫・キッチン）の外形。その後ろ・中には立たない
      const TALL = new Set<FurnitureKind>(['bookshelf', 'fridge', 'cupboard', 'kitchen', 'hanger', 'cabinet']);
      const blockers = itemsOf(fl.level)
        .filter((it) => !(it.x === at.x && it.y === at.y) && (TALL.has(it.kind) || (it.kind === 'builtin' && ['wallShelf', 'tallStorage', 'shelfDesk'].includes(it.variant ?? 'wallShelf'))))
        .map((it) => {
          const { w: iw, d: id, v0 } = furnitureDims(it);
          const rr = (it.rot * Math.PI) / 180;
          const al = { x: Math.cos(rr), y: Math.sin(rr) };
          const inw = { x: -Math.sin(rr), y: Math.cos(rr) };
          const pt = (u: number, vv: number) => ({ x: it.x + (al.x * u + inw.x * vv) * 1000, y: it.y + (al.y * u + inw.y * vv) * 1000 });
          return [pt(-iw / 2, v0), pt(iw / 2, v0), pt(iw / 2, v0 + id), pt(-iw / 2, v0 + id)];
        });
      const vp = viewpointFor(fl, room, at, w, blockers);
      const y0 = fl.elevation / 1000 + (room ? roomFloorOffsetMm(room) : 0) / 1000;
      v.setCutaway(null);
      v.flyTo({ pos: new THREE.Vector3(vp.x / 1000, y0 + 1.5, vp.y / 1000), target: new THREE.Vector3(at.x / 1000, y0 + 0.9, at.y / 1000), fov: 72 });
      return room;
    };
    // メモのそばに、同じ役目の家具がすでに読めている（「机 W2500」のそばの机）→ 新しく置かず、その家具を造作に置き換える
    const room0 = f && p.at ? f.rooms.find((r) => pointInPolygon(p.at!, r.polygon)) : null;
    const rel = f && p.at && room0 ? relatedItem(itemsOf(f.level), p.at, room0.id, p.variant, furnitureDims) : null;
    if (f && rel && room0) {
      const x = explicit(f.level).find((q) => q.id === rel.id);
      if (x) {
        const was = x.kind === 'builtin' ? BUILTIN_VARIANTS[x.variant ?? 'wallShelf'].label.replace(/（.*$/, '') : FURNITURE_LABEL[x.kind];
        const fit = fitAlongWall(room0, x, p.w ?? Math.max(furnitureDims(x).w, BUILTIN_VARIANTS[p.variant].w));
        // 机 → 造作のカウンターにするときは、椅子を 1 脚残す
        const seats = x.kind === 'desk' && (p.variant === 'counter' || p.variant === 'shelfDesk') ? 1 : x.seats;
        Object.assign(x, { kind: 'builtin', variant: p.variant, x: fit.x, y: fit.y, w: fit.w, roomId: room0.id, ...(p.d ? { d: p.d } : {}), ...(seats ? { seats } : {}) });
        sel = { level: f.level, id: x.id };
        add = null;
        commit();
        lookAt(f, x, fit.w);
        toast(`図面の「${was}」を「${label}」に置き換えました（幅 ${Math.round(fit.w * 1000).toLocaleString()}${p.d ? `・奥行 ${Math.round(p.d * 1000)}` : ''}）。ドラッグで動かし、寸法はパネルで変えられます`, 'ok', 8000);
        p.done?.();
        return;
      }
    }
    const spot = f && p.at ? placeForMemo(f, p.at, p.w ?? BUILTIN_VARIANTS[p.variant].w) : null;
    if (f && spot) {
      const list = explicit(f.level);
      const id = `u${Date.now().toString(36)}`;
      const base = BUILTIN_VARIANTS[p.variant];
      list.push({ id, kind: 'builtin', x: spot.x, y: spot.y, rot: spot.rot, roomId: spot.roomId, variant: p.variant, ...(Math.abs(spot.w - base.w) > 0.01 ? { w: spot.w } : {}), ...(p.d && Math.abs(p.d - base.d) > 0.01 ? { d: p.d } : {}) });
      sel = { level: f.level, id };
      add = null;
      commit();
      const room = lookAt(f, spot, spot.w);
      toast(`「${label}」を、図面のメモの場所（${room?.name.normalize('NFKC') ?? ''}の壁ぎわ）に置きました。ドラッグで動かし、幅・奥行はパネルで変えられます`, 'ok', 8000);
      p.done?.();
      return;
    }
    add = { kind: 'builtin', variant: p.variant };
    render();
    toast(`${p.at ? 'メモの場所には、この幅が入る壁が見つかりませんでした。' : ''}「${label}」を置きます。置きたい壁の近くの床をクリックしてください`, 'info', 8000);
    p.done?.();
  });

  const btn = h('button', { class: 'nav-btn', title: '家具・造作（パースを見ながら造作本棚を置く、キッチンの型を変える）\n床をクリックで置く、家具をクリックで選ぶ、選んだ家具はドラッグで動かす', onclick: () => setActive(!active) }, h('span', { class: 'ic' }, '▦'), '家具');
  /** 元に戻した後: 消えた家具の選択を外して、枠・つまみ・パネルを今のモデルに合わせる */
  const refresh = () => {
    if (sel && !selected()) sel = null;
    render();
  };
  return { button: btn, setActive, isActive: () => active, pickHere, nicheHere, dragStart, dragMove, dragEnd, refresh };
}
