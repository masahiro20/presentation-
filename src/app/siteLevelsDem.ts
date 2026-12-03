/**
 * 国土地理院の標高タイルから敷地の高低差を推定する（日照のステップで建設地が決まっているとき）。
 * 建物の足元（1 階の外形の中）を設計 GL の基準にし、前面道路（境界の 3 m 外）と隣地（境界の 6 m 外）の標高との差を取る
 */
import * as THREE from 'three';
import type { BuildingModel, PlanSide, SiteLevels, SiteTerrain, Vec2 } from '../core/types';
import { glCandidates, siteCorners } from '../core/siteTerrain';
import { pointInPolygon } from '../core/geometry';
import { PLAN_SIDES, levelsFromSamples, roadSideOf, siteExtentsMm, type LevelSamples } from '../core/siteLevels';
import { DEM_LABEL, fetchHeightGrid, sampleHeight } from '../sunstudy/terrain';
import type { HeightGrid } from '../sunstudy/types';

/** 標本を取る点（図面座標 mm）: 建物の中・道路・辺ごとの隣地 */
export function levelSamplePoints(model: BuildingModel): { gl: Vec2[]; road: Vec2[]; neighbors: Partial<Record<PlanSide, Vec2[]>>; roadSide: PlanSide | null } | null {
  const roadSide = roadSideOf(model);
  const ext = siteExtentsMm(model, roadSide);
  if (!ext) return null;
  const f1 = model.floors.slice().sort((a, b) => a.level - b.level)[0];
  const loops = f1?.outline.filter((l) => l.length >= 3) ?? [];
  const gl: Vec2[] = [];
  if (loops.length) {
    const pts = loops.flat();
    const minX = Math.min(...pts.map((p) => p.x));
    const maxX = Math.max(...pts.map((p) => p.x));
    const minY = Math.min(...pts.map((p) => p.y));
    const maxY = Math.max(...pts.map((p) => p.y));
    const step = Math.max(1500, Math.min(maxX - minX, maxY - minY) / 4);
    for (let y = minY + step / 2; y < maxY; y += step) for (let x = minX + step / 2; x < maxX; x += step) if (loops.some((l) => pointInPolygon({ x, y }, l))) gl.push({ x, y });
    if (!gl.length) gl.push({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 });
  } else gl.push({ x: (ext.minX + ext.maxX) / 2, y: (ext.minY + ext.maxY) / 2 });
  /** 辺の外側 d mm に、辺に沿って 5 点 */
  const outside = (side: PlanSide, d: number): Vec2[] => {
    const out: Vec2[] = [];
    for (let i = 1; i <= 5; i++) {
      const t = i / 6;
      if (side === 'top') out.push({ x: ext.minX + (ext.maxX - ext.minX) * t, y: ext.minY - d });
      else if (side === 'bottom') out.push({ x: ext.minX + (ext.maxX - ext.minX) * t, y: ext.maxY + d });
      else if (side === 'left') out.push({ x: ext.minX - d, y: ext.minY + (ext.maxY - ext.minY) * t });
      else out.push({ x: ext.maxX + d, y: ext.minY + (ext.maxY - ext.minY) * t });
    }
    return out;
  };
  const neighbors: Partial<Record<PlanSide, Vec2[]>> = {};
  for (const s of PLAN_SIDES) if (s !== roadSide) neighbors[s] = outside(s, 6000);
  return { gl, road: roadSide ? outside(roadSide, 3000) : [], neighbors, roadSide };
}

/** 標高の格子から標本を引き、高低差にする（純粋な計算。テストで使う） */
export function levelsFromGrid(model: BuildingModel, grid: HeightGrid, toEN: (x: number, y: number) => { e: number; n: number }): SiteLevels | null {
  const pts = levelSamplePoints(model);
  if (!pts) return null;
  const take = (list: Vec2[]) =>
    list.map((p) => {
      const en = toEN(p.x, p.y);
      return sampleHeight(grid, en.e, en.n);
    });
  const samples: LevelSamples = { gl: take(pts.gl), road: take(pts.road), neighbors: {} };
  for (const s of PLAN_SIDES) if (pts.neighbors[s]) samples.neighbors[s] = take(pts.neighbors[s]!);
  return levelsFromSamples(samples, { resolutionM: grid.resolution, sourceLabel: DEM_LABEL[grid.source] ?? '国土地理院 標高タイル', roadSide: pts.roadSide ?? undefined });
}

/**
 * 標高タイルを取得して高低差を推定する。fromWorld はワールド座標（m）→ ピンからの東・北（m）（日照の SunContext.fromWorld）。
 * 図面座標 mm → ワールドは x/1000, z = y/1000
 */
export async function estimateSiteLevelsFromDem(model: BuildingModel, fromWorld: (p: THREE.Vector3) => { e: number; n: number }, pin: { lat: number; lon: number }, opts: { onProgress?: (msg: string) => void; signal?: AbortSignal } = {}): Promise<SiteLevels | null> {
  const grid = await fetchHeightGrid(pin.lat, pin.lon, 80, { signal: opts.signal, onProgress: opts.onProgress });
  return levelsFromGrid(model, grid, (x, y) => fromWorld(new THREE.Vector3(x / 1000, 0, y / 1000)));
}

/**
 * 標高の格子から、敷地の中の傾斜の下地（SiteTerrain）を作る（純粋な計算。テストで使う）。
 * 高さの基準は前面道路の路面（敷地の中央の前、境界の 3 m 外）= ±0。敷地の角と、中の点（約 5 m おき・25 点まで）に高さの点、
 * 道路の両端の路面、設計 GL は建物の位置の平均。5 m メッシュの誤差（±25 cm）より小さい起伏は丸める
 */
export function terrainFromGrid(model: BuildingModel, grid: HeightGrid, toEN: (x: number, y: number) => { e: number; n: number }): SiteTerrain | null {
  const roadSide = roadSideOf(model) ?? 'bottom';
  const ext = siteExtentsMm(model, roadSide);
  if (!ext) return null;
  const hAt = (x: number, y: number) => {
    const en = toEN(x, y);
    return sampleHeight(grid, en.e, en.n);
  };
  const outside = (side: PlanSide, u: number, d: number): Vec2 => {
    if (side === 'top') return { x: ext.minX + (ext.maxX - ext.minX) * u, y: ext.minY - d };
    if (side === 'bottom') return { x: ext.minX + (ext.maxX - ext.minX) * u, y: ext.maxY + d };
    if (side === 'left') return { x: ext.minX - d, y: ext.minY + (ext.maxY - ext.minY) * u };
    return { x: ext.maxX + d, y: ext.minY + (ext.maxY - ext.minY) * u };
  };
  const r0 = outside(roadSide, 0.5, 3000);
  const datum = hAt(r0.x, r0.y);
  if (!Number.isFinite(datum)) return null;
  const rel = (v: number) => Math.round(((v - datum) * 1000) / 50) * 50;
  const points: SiteTerrain['points'] = [];
  for (const p of siteCorners(model, ext)) {
    const v = hAt(p.x, p.y);
    if (Number.isFinite(v)) points.push({ x: Math.round(p.x), y: Math.round(p.y), mm: rel(v), label: '角（標高から）' });
  }
  const w = ext.maxX - ext.minX;
  const hh = ext.maxY - ext.minY;
  const nx = Math.max(1, Math.min(5, Math.round(w / 5000)));
  const ny = Math.max(1, Math.min(5, Math.round(hh / 5000)));
  for (let i = 1; i < nx + 1; i++)
    for (let j = 1; j < ny + 1; j++) {
      if (nx === 1 && ny === 1 && (i !== 1 || j !== 1)) continue;
      const x = ext.minX + (w * i) / (nx + 1);
      const y = ext.minY + (hh * j) / (ny + 1);
      const v = hAt(x, y);
      if (Number.isFinite(v)) points.push({ x: Math.round(x), y: Math.round(y), mm: rel(v), label: '中（標高から）' });
    }
  if (!points.length) return null;
  const roads: Partial<Record<PlanSide, [number, number]>> = {};
  const sides = new Set<PlanSide>([roadSide, ...(model.site?.roads ?? []).map((r) => r.side)]);
  for (const s of sides) {
    const a = outside(s, 0.05, 3000);
    const b = outside(s, 0.95, 3000);
    const va = hAt(a.x, a.y);
    const vb = hAt(b.x, b.y);
    if (Number.isFinite(va) && Number.isFinite(vb)) roads[s] = [rel(va), rel(vb)];
  }
  const t: SiteTerrain = { points, glMm: 0, roads, datum: `前面道路の路面（${DEM_LABEL[grid.source] ?? '国土地理院 標高タイル'}から）` };
  t.glMm = glCandidates(t, model, ext, roadSide).average;
  return t;
}

/** 標高タイルを取得して、敷地の中の傾斜の下地を作る */
export async function estimateSiteTerrainFromDem(model: BuildingModel, fromWorld: (p: THREE.Vector3) => { e: number; n: number }, pin: { lat: number; lon: number }, opts: { onProgress?: (msg: string) => void; signal?: AbortSignal } = {}): Promise<SiteTerrain | null> {
  const grid = await fetchHeightGrid(pin.lat, pin.lon, 80, { signal: opts.signal, onProgress: opts.onProgress });
  return terrainFromGrid(model, grid, (x, y) => fromWorld(new THREE.Vector3(x / 1000, 0, y / 1000)));
}
