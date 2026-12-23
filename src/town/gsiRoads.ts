/** 国土地理院 最適化ベクトルタイルから、道路の中心線（RdCL）と道路縁（RdEdg = 実測の道の端）を取る */
import { lonLatToTile, metersPerDegree, tileToLonLat, toLocal } from '../sun/geo';
import { decodeMvt, type MvtLayer } from '../sun/mvt';
import type { EN, TownRoad } from './types';

export interface RoadData {
  roads: TownRoad[];
  edges: EN[][];
}

/** 幅員区分 → 代表の幅 (m)。vt_width は地図に描く線の太さなので使わない */
export function rankWidth(props: Record<string, string | number | boolean>): number {
  const rank = String(props['vt_rnkwidth'] ?? '');
  if (/19\.5m以上/.test(rank)) return 22;
  if (/13m-19\.5m/.test(rank)) return 16;
  if (/5\.5m-13m/.test(rank)) return 8;
  if (/3m-5\.5m/.test(rank)) return 4.5;
  if (/3m未満/.test(rank)) return 2.5;
  return 5;
}

/** タイル 1 枚 → 線 */
export function roadsFromTile(layers: Record<string, MvtLayer>, tx: number, ty: number, z: number, lat: number, lon: number, radius: number): RoadData {
  const out: RoadData = { roads: [], edges: [] };
  const read = (layer: MvtLayer | undefined, f: (pts: EN[], props: Record<string, string | number | boolean>) => void) => {
    for (const ft of layer?.features ?? []) {
      if (ft.type !== 2) continue;
      for (const part of ft.rings) {
        if (part.length < 2) continue;
        const pts = part.map(([px, py]) => {
          const ll = tileToLonLat(tx + px / layer!.extent, ty + py / layer!.extent, z);
          return toLocal(ll.lat, ll.lon, lat, lon);
        });
        if (pts.some((p) => Math.abs(p.e) <= radius * 1.25 && Math.abs(p.n) <= radius * 1.25)) f(pts, ft.props);
      }
    }
  };
  read(layers['RdCL'], (pts, props) => {
    // トンネル・建設中・徒歩道・石段は、車の通る舗装として描かない
    if (/トンネル|雪覆い/.test(String(props['vt_code'] ?? props['vt_state'] ?? '')) || /徒歩道|石段/.test(String(props['vt_rdctg'] ?? ''))) return;
    out.roads.push({ pts, width: rankWidth(props) });
  });
  read(layers['RdEdg'], (pts) => out.edges.push(pts));
  return out;
}

export async function fetchRoadData(lat: number, lon: number, radius: number, signal?: AbortSignal): Promise<RoadData> {
  const z = 16;
  const { mLat, mLon } = metersPerDegree(lat);
  const a = lonLatToTile(lon - radius / mLon, lat + radius / mLat, z);
  const b = lonLatToTile(lon + radius / mLon, lat - radius / mLat, z);
  const jobs: Promise<RoadData>[] = [];
  for (let ty = Math.floor(a.y); ty <= Math.floor(b.y); ty++)
    for (let tx = Math.floor(a.x); tx <= Math.floor(b.x); tx++)
      jobs.push(
        fetch(`https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/${z}/${tx}/${ty}.pbf`, { signal }).then(async (r) => {
          if (r.status === 404) return { roads: [], edges: [] };
          if (!r.ok) throw new Error(`道路の線を取得できませんでした (${r.status})`);
          return roadsFromTile(decodeMvt(new Uint8Array(await r.arrayBuffer())), tx, ty, z, lat, lon, radius);
        }),
      );
  const got = await Promise.all(jobs);
  return { roads: got.flatMap((g) => g.roads), edges: got.flatMap((g) => g.edges) };
}
