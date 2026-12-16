/**
 * 傾斜地の断面図（SVG の文字列。DOM に依存しない）: 建物の中心を通る、前面道路から奥への断面。
 * 道路・擁壁・敷地の地面・宅盤（建物のまわりの GL）・建物（階ごとの箱と屋根）・隣地・冬至の正午の日差しを描く。
 * お客様向けに、高さは実寸の比（縦も横も同じ縮尺）、言葉は専門用語を避ける
 */
import type { BuildingModel, PlanSide } from './types';
import { floorName, groundFloorOf } from './basement';
import { DEFAULT_PAD_MM, buildingBox, evalTerrain, siteDepth, type Extents } from './siteTerrain';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface SectionOptions {
  /** 緯度（冬至の正午の太陽高度）。省略 = 35° */
  lat?: number;
  /** 道路の幅 (mm)。省略 = 6000 */
  roadWidthMm?: number;
  width?: number;
  height?: number;
}

export interface SectionProfile {
  /** u = 道路境界からの奥行 (m)。負は道路側。y = GL からの m */
  ground: { u: number; y: number }[];
  /** 擁壁（縦の線）: u と下・上の高さ */
  walls: { u: number; lo: number; hi: number }[];
  /** 建物の奥行の範囲 */
  building: { u0: number; u1: number } | null;
  depth: number;
  roadY: number;
}

/** 断面の地面の形（テストで固定する） */
export function sectionProfile(model: BuildingModel, ext: Extents, roadSide: PlanSide, roadWidthMm = 6000): SectionProfile | null {
  const t = model.siteLevels?.terrain;
  if (!t || !t.points.length) return null;
  const ev = evalTerrain(t, ext);
  const gl = t.glMm;
  const bb = buildingBox(model);
  const D = siteDepth(roadSide, ext) / 1000;
  const cx = bb ? (bb.minX + bb.maxX) / 2 : (ext.minX + ext.maxX) / 2;
  const cy = bb ? (bb.minY + bb.maxY) / 2 : (ext.minY + ext.maxY) / 2;
  /** 奥行 u (m) → 図面の点 */
  const at = (u: number): { x: number; y: number } => {
    const mm = u * 1000;
    if (roadSide === 'top') return { x: cx, y: ext.minY + mm };
    if (roadSide === 'bottom') return { x: cx, y: ext.maxY - mm };
    if (roadSide === 'left') return { x: ext.minX + mm, y: cy };
    return { x: ext.maxX - mm, y: cy };
  };
  const uOf = (x: number, y: number) => (roadSide === 'top' ? y - ext.minY : roadSide === 'bottom' ? ext.maxY - y : roadSide === 'left' ? x - ext.minX : ext.maxX - x) / 1000;
  let building: SectionProfile['building'] = null;
  const pad = (t.padMm ?? DEFAULT_PAD_MM) / 1000;
  if (bb) {
    const a = uOf(bb.minX, bb.minY);
    const b = uOf(bb.maxX, bb.maxY);
    building = { u0: Math.min(a, b), u1: Math.max(a, b) };
  }
  const opp: PlanSide = roadSide === 'top' ? 'bottom' : roadSide === 'bottom' ? 'top' : roadSide === 'left' ? 'right' : 'left';
  const roadY = (ev.road(roadSide, at(0).x, at(0).y) - gl) / 1000;
  const groundAt = (u: number): number => {
    if (u < 0) return roadY;
    if (u > D) {
      const p = at(D);
      return (ev.neighbor(opp, p.x, p.y) - gl) / 1000;
    }
    if (building && u >= building.u0 - pad && u <= building.u1 + pad) return 0;
    const p = at(u);
    return (ev.natural(p.x, p.y) - gl) / 1000;
  };
  const W = roadWidthMm / 1000;
  const us: number[] = [];
  const u0 = -Math.min(W, 6);
  const u1 = D + 3;
  for (let u = u0; u <= u1 + 1e-9; u += 0.1) us.push(Math.round(u * 1000) / 1000);
  const ground: SectionProfile['ground'] = [];
  const walls: SectionProfile['walls'] = [];
  let prev: number | null = null;
  for (const u of us) {
    const y = groundAt(u);
    if (prev != null && Math.abs(y - prev) >= 0.15) {
      walls.push({ u, lo: Math.min(y, prev), hi: Math.max(y, prev) });
      ground.push({ u, y: prev });
    }
    ground.push({ u, y });
    prev = y;
  }
  return { ground, walls, building, depth: D, roadY };
}

/** 冬至の正午の太陽高度（度） */
export function winterNoonAltitude(lat: number): number {
  return 90 - lat - 23.44;
}

/**
 * 断面図の SVG。sunFromBack = 太陽が奥の側にあるか（断面の向きと南の向きの内積の符号）、sunAlong = 断面の向きに沿う南の成分 (0〜1)
 */
export function terrainSectionSvg(model: BuildingModel, ext: Extents, roadSide: PlanSide, opts: SectionOptions = {}): string | null {
  const prof = sectionProfile(model, ext, roadSide, opts.roadWidthMm);
  if (!prof) return null;
  const Wpx = opts.width ?? 720;
  const Hpx = opts.height ?? 300;
  const floors = model.floors.slice().sort((a, b) => a.level - b.level);
  // 屋根の頂部は、立面図・3D から最高高さが分かるときだけ描く（分からなければ最上階の上端まで）
  const eaveTop = floors.length ? (floors[floors.length - 1].elevation + floors[floors.length - 1].height) / 1000 : 6;
  const topH = Math.max(eaveTop, (model.heights?.maxHeight ?? 0) / 1000);
  const ys = prof.ground.map((g) => g.y);
  const yMin = Math.min(...ys, 0) - 0.8;
  const yMax = Math.max(...ys, prof.building ? topH : 0) + 1.2;
  const uMin = prof.ground[0].u;
  const uMax = prof.ground[prof.ground.length - 1].u;
  const padL = 18;
  const padR = 18;
  const padT = 34;
  const padB = 40;
  const sc = Math.min((Wpx - padL - padR) / (uMax - uMin), (Hpx - padT - padB) / (yMax - yMin));
  const X = (u: number) => padL + (u - uMin) * sc;
  const Y = (y: number) => Hpx - padB - (y - yMin) * sc;
  const f = (v: number) => v.toFixed(1);
  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Wpx} ${Hpx}" width="100%" style="font-family:'Noto Sans JP',sans-serif">`);
  out.push(`<rect width="${Wpx}" height="${Hpx}" fill="#fbfaf7"/>`);
  // 空と地面
  const gpath = prof.ground.map((g, i) => `${i ? 'L' : 'M'}${f(X(g.u))},${f(Y(g.y))}`).join(' ');
  out.push(`<path d="${gpath} L${f(X(uMax))},${f(Hpx)} L${f(X(uMin))},${f(Hpx)} Z" fill="#e6ddcc"/>`);
  out.push(`<path d="${gpath}" fill="none" stroke="#7a6a52" stroke-width="2"/>`);
  // 道路の路面
  out.push(`<line x1="${f(X(uMin))}" y1="${f(Y(prof.roadY))}" x2="${f(X(0))}" y2="${f(Y(prof.roadY))}" stroke="#555" stroke-width="4"/>`);
  out.push(`<text x="${f((X(uMin) + X(0)) / 2)}" y="${f(Y(prof.roadY) + 18)}" font-size="12" text-anchor="middle" fill="#444">道路</text>`);
  // 擁壁
  for (const w of prof.walls) {
    const hgt = w.hi - w.lo;
    out.push(`<rect x="${f(X(w.u) - 3)}" y="${f(Y(w.hi))}" width="6" height="${f(hgt * sc)}" fill="#9aa0a6" stroke="#6b7177"/>`);
    out.push(`<text x="${f(X(w.u) + 6)}" y="${f(Y((w.hi + w.lo) / 2) + 4)}" font-size="11" fill="#3d4247">擁壁 ${hgt.toFixed(1)} m</text>`);
  }
  // 建物（階ごとの箱と屋根）
  if (prof.building) {
    const { u0, u1 } = prof.building;
    for (const fl of floors) {
      const y0 = fl.elevation / 1000;
      const y1 = (fl.elevation + fl.height) / 1000;
      out.push(`<rect x="${f(X(u0))}" y="${f(Y(y1))}" width="${f((u1 - u0) * sc)}" height="${f((y1 - y0) * sc)}" fill="#ffffff" stroke="#2f3a45" stroke-width="1.5"/>`);
      out.push(`<text x="${f((X(u0) + X(u1)) / 2)}" y="${f(Y((y0 + y1) / 2) + 4)}" font-size="12" text-anchor="middle" fill="#2f3a45">${floorName(fl.level)}</text>`);
    }
    // 基礎（GL から 1 階の床まで）
    const fl1 = Math.max(0, (groundFloorOf({ floors })?.elevation ?? 500) / 1000);
    out.push(`<rect x="${f(X(u0))}" y="${f(Y(fl1))}" width="${f((u1 - u0) * sc)}" height="${f(fl1 * sc)}" fill="#c9c6bf" stroke="#2f3a45" stroke-width="1"/>`);
    const eave = floors.length ? (floors[floors.length - 1].elevation + floors[floors.length - 1].height) / 1000 : 6;
    if (topH > eave + 0.3) out.push(`<path d="M${f(X(u0) - 6)},${f(Y(eave))} L${f((X(u0) + X(u1)) / 2)},${f(Y(topH))} L${f(X(u1) + 6)},${f(Y(eave))}" fill="none" stroke="#2f3a45" stroke-width="1.5"/>`);
    // GL の印
    out.push(`<line x1="${f(X(u0) - 26)}" y1="${f(Y(0))}" x2="${f(X(u1) + 26)}" y2="${f(Y(0))}" stroke="#b4621e" stroke-dasharray="4 3"/>`);
    out.push(`<text x="${f((X(u0) + X(u1)) / 2)}" y="${f(Y(0) + 15)}" font-size="11" text-anchor="middle" fill="#b4621e">建物の地盤（GL）</text>`);
  }
  // 高さの目安（道路から GL まで）
  const dRoad = -prof.roadY;
  if (Math.abs(dRoad) >= 0.1) out.push(`<text x="${f(X(0) + 4)}" y="${f(Math.min(Y(0), Y(prof.roadY)) - 6)}" font-size="12" fill="#2f3a45">道路から ${dRoad > 0 ? '+' : '−'}${Math.abs(dRoad).toFixed(1)} m</text>`);
  // 冬至の正午の日差し（南の向きの成分で傾きを変える）
  const sun = sectionSun(model, roadSide, opts.lat ?? 35);
  if (!sun && prof.building) out.push(`<text x="${Wpx - padR}" y="18" font-size="11.5" text-anchor="end" fill="#777">断面が東西の向きのため、冬至の正午の日差しは平面の日照の図でご覧ください</text>`);
  if (sun && prof.building) {
    const { fromBack, altDeg } = sun;
    const tan = Math.tan((altDeg * Math.PI) / 180);
    const fl1 = Math.max(0, (groundFloorOf({ floors })?.elevation ?? 500) / 1000);
    const face = fromBack ? prof.building.u1 : prof.building.u0;
    const yT = fl1 + 1.0;
    // 光の線: 窓（1 階の床 +1 m）から太陽の側へ。地面・擁壁に当たれば、そこで止めて赤
    const dirU = fromBack ? 1 : -1;
    let blocked = false;
    let uEnd = fromBack ? uMax : uMin;
    for (let d = 0.2; d < 60; d += 0.1) {
      const u = face + dirU * d;
      if (u < uMin || u > uMax) break;
      const yRay = yT + d * tan;
      const g = prof.ground.reduce((best, p) => (Math.abs(p.u - u) < Math.abs(best.u - u) ? p : best), prof.ground[0]);
      if (g.y >= yRay) {
        blocked = true;
        uEnd = u;
        break;
      }
    }
    const yEnd = yT + Math.abs(uEnd - face) * tan;
    const col = blocked ? '#c0392b' : '#e0a100';
    out.push(`<line x1="${f(X(face))}" y1="${f(Y(yT))}" x2="${f(X(uEnd))}" y2="${f(Y(yEnd))}" stroke="${col}" stroke-width="2" stroke-dasharray="6 4"/>`);
    out.push(`<circle cx="${f(X(face))}" cy="${f(Y(yT))}" r="3" fill="${col}"/>`);
    out.push(`<text x="${fromBack ? Wpx - padR : padL}" y="18" font-size="12" text-anchor="${fromBack ? 'end' : 'start'}" fill="${col}">冬至の正午の日差し（高さ ${Math.round(altDeg)}°）${blocked ? ': 坂・擁壁にさえぎられます' : ': 1 階の窓まで届きます'}</text>`);
  }
  // 縮尺の目盛（5 m）
  const bar = 5 * sc;
  out.push(`<line x1="${padL}" y1="${Hpx - 12}" x2="${f(padL + bar)}" y2="${Hpx - 12}" stroke="#555" stroke-width="2"/><text x="${f(padL + bar + 6)}" y="${Hpx - 8}" font-size="11" fill="#555">5 m（縦横同じ縮尺）</text>`);
  out.push(`<text x="${Wpx - padR}" y="${Hpx - 8}" font-size="11" text-anchor="end" fill="#555">${esc('断面: 道路 → 奥（建物の中心を通る）')}</text>`);
  out.push('</svg>');
  return out.join('');
}

/** 断面に投影した冬至の正午の太陽: 奥の側から差すか、見かけの高さ（度）。断面が東西向きで南の成分が小さいときは null */
export function sectionSun(model: BuildingModel, roadSide: PlanSide, lat: number): { fromBack: boolean; altDeg: number } | null {
  const a = (model.northAngleDeg * Math.PI) / 180;
  // 図面の上から時計回りに真北。南の向き（図面の x 右・y 下）
  const south = { x: -Math.sin(a), y: Math.cos(a) };
  const axis = roadSide === 'top' ? { x: 0, y: 1 } : roadSide === 'bottom' ? { x: 0, y: -1 } : roadSide === 'left' ? { x: 1, y: 0 } : { x: -1, y: 0 };
  const c = south.x * axis.x + south.y * axis.y;
  if (Math.abs(c) < 0.25) return null;
  const alt = winterNoonAltitude(lat);
  const altP = (Math.atan(Math.tan((alt * Math.PI) / 180) / Math.abs(c)) * 180) / Math.PI;
  return { fromBack: c > 0, altDeg: altP };
}
