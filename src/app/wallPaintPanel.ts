/** 3D の「外壁の色」の道具: クリックした外壁の、箱・階・壁 1 枚ごとに仕上げを変える（データは core/wallPaints） */
import { floorName } from '../core/basement';
import { insideLoops, polygonArea } from '../core/geometry';
import { isGardenWall } from '../core/gardenWall';
import { rectsOutline } from '../core/rects';
import { distToLoops } from '../core/roofGrid';
import { clearPaints, finishAt, hasPaints, paintFinishes, paintOf, setPaint } from '../core/wallPaints';
import type { BuildingModel, Floor, Vec2, Wall } from '../core/types';
import { isHexFinish, paintName, paintPlace, paintProduct, paintProducts } from '../coordinate/wallPaint';
import type { RoofMass } from '../scene/roof';
import { h, toast } from './dom';
import { segButtons } from './roofPatchPanel';

export type PaintScope = 'box' | 'through' | 'floor' | 'wall';
export interface PaintSel {
  level: number;
  wallId: string;
  scope: PaintScope | null;
}

/** 外壁の、外へ向く向きと、内側へ 250mm 入れた点 */
export function wallFace(f: Floor, w: Wall): { n: Vec2; c: Vec2; q: Vec2 } {
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  let n = { x: -(w.b.y - w.a.y) / L, y: (w.b.x - w.a.x) / L };
  const c = { x: (w.a.x + w.b.x) / 2, y: (w.a.y + w.b.y) / 2 };
  const at = (d: number) => ({ x: c.x + n.x * d, y: c.y + n.y * d });
  if (insideLoops(at(250), f.outline) && !insideLoops(at(-250), f.outline)) n = { x: -n.x, y: -n.y };
  return { n, c, q: at(-250) };
}

/** 壁のある箱: その階の屋根の塊（下屋・分けた箱）、無ければ上の階の塊の真下。階ぜんぶと同じなら無し */
export function boxOfWall(masses: RoofMass[], f: Floor, w: Wall): Vec2[] | null {
  const { q } = wallFace(f, w);
  for (const ms of masses.filter((x) => x.level >= f.level && !x.omit && !x.manual).sort((a, b) => a.level - b.level)) {
    const loop = rectsOutline(ms.rects).filter((l) => insideLoops(q, [l])).sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)))[0];
    if (!loop) continue;
    if (f.outline.flat().every((p) => distToLoops(p, [loop]) < 200)) continue;
    return loop;
  }
  return null;
}

/** クリックした点にいちばん近い外壁（その高さの階 → 下の階 → すぐ上の階） */
export function pickPaintWall(m: BuildingModel, p: Vec2, zMm: number): { f: Floor; w: Wall } | null {
  const fs = m.floors.filter((f) => f.level >= 1).sort((a, b) => a.level - b.level);
  let k = 0;
  fs.forEach((f, i) => { if (zMm >= f.elevation - 255) k = i; });
  for (const f of [fs[k], ...fs.slice(0, k).reverse(), ...fs.slice(k + 1, k + 2)]) {
    if (!f) continue;
    let best: { w: Wall; d: number } | null = null;
    for (const w of f.walls) {
      if (!w.exterior && !isGardenWall(f, w)) continue;
      const d = distToLoops(p, [[w.a, w.b, w.b]]);
      if (d < 500 && (!best || d < best.d)) best = { w, d };
    }
    if (best) return { f, w: best.w };
  }
  return null;
}

export interface PaintPanelCtx {
  model: BuildingModel;
  sel: PaintSel | null;
  masses: () => RoofMass[];
  setScope: (s: PaintScope) => void;
  commit: () => void;
}

export function wallPaintControls(ctx: PaintPanelCtx): (HTMLElement | string)[] {
  const { model: m, sel } = ctx;
  const f = sel && m.floors.find((x) => x.level === sel.level);
  const w = f?.walls.find((x) => x.id === sel!.wallId);
  const used = paintFinishes(m);
  const list = used.length
    ? [
        h('div', { class: 'field-label', style: 'margin-top:12px' }, '塗り分けた所'),
        ...used.map((x) => h('div', { class: 'paint-row' }, dot(x), h('div', null, h('div', { class: 'paint-place' }, paintPlace(m, x)), h('div', null, paintName(x))))),
        h('div', { class: 'btn-row', style: 'margin-top:8px' }, h('button', { class: 'btn sm ghost', onclick: () => { clearPaints(m); toast('塗り分けをすべて元に戻しました', 'ok'); ctx.commit(); } }, '塗り分けをすべて元に戻す')),
      ]
    : [];
  if (!f || !w) return [h('p', { class: 'hint keep' }, '塗りたい外壁を押してください。'), ...list];

  const box = boxOfWall(ctx.masses(), f, w);
  const { n, c, q } = wallFace(f, w);
  const others = box ? m.floors.filter((x) => x !== f && x.level >= 1 && insideLoops(q, x.outline)) : [];
  const scopes: { v: PaintScope; label: string; title: string }[] = [
    ...(box ? [{ v: 'box' as const, label: 'この箱', title: `${floorName(f.level)}の、この箱の外壁だけ` }] : []),
    ...(others.length ? [{ v: 'through' as const, label: '箱を上下とも', title: 'この箱の外壁を、上下の階も通して' }] : []),
    { v: 'floor', label: `${floorName(f.level)}ぜんぶ`, title: `${floorName(f.level)}の外壁ぜんぶ` },
    { v: 'wall', label: 'この壁', title: 'クリックした壁 1 枚だけ' },
  ];
  const scope = sel!.scope && scopes.some((s) => s.v === sel!.scope) ? sel!.scope : scopes[0].v;
  const now = finishAt(m, c, n, f.elevation + 1000, w);
  const apply = (finish: string | null) => {
    if (scope === 'wall') {
      if (finish) { w.finish = finish; delete w.accent; } else delete w.finish;
    } else if (scope === 'floor') setPaint(m, f.level, undefined, finish);
    else for (const x of scope === 'through' ? [f, ...others] : [f]) setPaint(m, x.level, box!, finish);
    const left = finish ? undefined : finishAt(m, c, n, f.elevation + 1000, w);
    toast(finish ? `${scopes.find((s) => s.v === scope)!.label}を ${paintName(finish)} にしました` : left ? 'この範囲の色を外しました（ほかの範囲で決めた色が残っています）' : '元の外壁に戻しました', 'ok', 2500);
    ctx.commit();
  };
  const groups = new Map<string, ReturnType<typeof paintProducts>>();
  for (const p of paintProducts()) groups.set(p.name, [...(groups.get(p.name) ?? []), p]);
  const len = Math.round(Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y));
  return [
    h('div', { class: 'furn-sel' }, h('div', { class: 'field-label' }, `${floorName(f.level)}の外壁（長さ ${len.toLocaleString()}）`), h('div', { class: 'paint-row' }, ...(now ? [dot(now)] : []), h('span', null, `今の色: ${now ? paintName(now) : '家の外壁のまま'}`))),
    h('div', { class: 'field-label' }, '塗る範囲'),
    segButtons(scopes, scope, (x) => ctx.setScope(x as PaintScope)),
    ...(box ? [] : [h('p', { class: 'hint' }, '「屋根」の道具で屋根を分けると、箱ごとに塗れます。')]),
    ...[...groups].flatMap(([name, ps]) => [
      h('div', { class: 'field-label', style: 'margin-top:8px' }, name.replace(/^塗り壁材 /, '')),
      h('div', { class: 'paint-grid' }, ...ps.map((p) => h('button', { class: now === p.id ? 'on' : '', title: paintName(p.id), 'aria-pressed': String(now === p.id), onclick: () => apply(p.id) }, h('span', { class: 'paint-chip', style: `background:${p.swatch[0]}` }), h('span', { class: 'nm' }, p.color ?? p.name)))),
    ]),
    h('label', { class: 'paint-row', style: 'margin-top:12px' }, h('input', { type: 'color', class: 'paint-any', value: now && isHexFinish(now) ? now : (now && paintProduct(now)?.swatch[0]) || '#cbbfab', onchange: (e: Event) => apply((e.target as HTMLInputElement).value) }), h('span', null, '見本に無い色を選ぶ')),
    h('div', { class: 'btn-row', style: 'margin-top:8px' }, h('button', { class: 'btn sm ghost', disabled: scope === 'wall' ? !w.finish : !(scope === 'floor' ? paintOf(m, f.level) : paintOf(m, f.level, box!)), onclick: () => apply(null) }, 'この範囲を元の外壁に戻す')),
    ...(hasPaints(m) ? list : []),
  ];
}

const dot = (finish: string) => h('span', { class: 'paint-dot', style: `background:${isHexFinish(finish) ? finish : (paintProduct(finish)?.swatch[0] ?? '#ccc')}` });
