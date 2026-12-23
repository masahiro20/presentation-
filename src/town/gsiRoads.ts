/** 国土地理院 最適化ベクトルタイルから、道路の中心線（RdCL）・道路縁（RdEdg = 実測の道の端）・水面（WA）・地図記号（Anno）を取る */
import { lonLatToTile, metersPerDegree, tileToLonLat, toLocal } from '../sun/geo';
import { decodeMvt, type MvtLayer } from '../sun/mvt';
import type { EN, MapSpot, SpotKind, TownRoad } from './types';

export interface RoadData {
  roads: TownRoad[];
  edges: EN[][];
  water?: EN[][];
  spots?: MapSpot[];
}

/** 地図記号の番号 → 使われ方。施設の名前は持たない（学校かどうかだけを見る） */
const SYMBOL: Record<number, SpotKind> = { 6311: 'paddy', 6312: 'field', 6313: 'field', 6314: 'orchard', 6327: 'wild', 3212: 'school', 3213: 'school', 3214: 'school', 3215: 'public', 3218: 'public', 3231: 'temple', 3232: 'temple' };
/** 徒歩道・石段・庭園の道など（車の通らない道）の種別 */
const FOOT = new Set([2711, 2712, 2713, 2714, 2721, 2722, 2723, 2731, 2732, 2733]);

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
export function roadsFromTile(layers: Record<string, MvtLayer>, tx: number, ty: number, z: number, lat: number, lon: number, radius: number): Required<RoadData> {
  const out: Required<RoadData> = { roads: [], edges: [], water: [], spots: [] };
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
    const code = Number(props['vt_code'] ?? 0);
    // トンネル・建設中・徒歩道・石段は、車の通る舗装として描かない
    if (code === 2704 || code === 2714 || code === 2734) return;
    if (/トンネル|雪覆い/.test(String(props['vt_code'] ?? props['vt_state'] ?? '')) || /徒歩道|石段/.test(String(props['vt_rdctg'] ?? ''))) return;
    out.roads.push(FOOT.has(code) ? { pts, width: Math.min(3, rankWidth(props)), foot: true } : { pts, width: rankWidth(props) });
  });
  read(layers['RdEdg'], (pts) => out.edges.push(pts));
  const wa = layers['WA'];
  for (const ft of wa?.features ?? []) {
    if (ft.type !== 3) continue;
    for (const part of ft.rings) {
      const ring = part.map(([px, py]) => {
        const ll = tileToLonLat(tx + px / wa!.extent, ty + py / wa!.extent, z);
        return toLocal(ll.lat, ll.lon, lat, lon);
      });
      if (ring.length >= 3 && ring.some((p) => Math.abs(p.e) <= radius * 1.4 && Math.abs(p.n) <= radius * 1.4)) out.water.push(ring);
    }
  }
  const an = layers['Anno'];
  for (const ft of an?.features ?? []) {
    const kind = SYMBOL[Number(ft.props['vt_code'] ?? 0)];
    const q = ft.rings?.[0]?.[0];
    if (!kind || !q) continue;
    const ll = tileToLonLat(tx + q[0] / an!.extent, ty + q[1] / an!.extent, z);
    const p = toLocal(ll.lat, ll.lon, lat, lon);
    if (Math.hypot(p.e, p.n) < radius * 1.6) out.spots.push({ p, kind });
  }
  return out;
}

export async function fetchRoadData(lat: number, lon: number, radius: number, signal?: AbortSignal): Promise<RoadData> {
  const z = 16;
  const { mLat, mLon } = metersPerDegree(lat);
  const a = lonLatToTile(lon - radius / mLon, lat + radius / mLat, z);
  const b = lonLatToTile(lon + radius / mLon, lat - radius / mLat, z);
  const jobs: Promise<Required<RoadData>>[] = [];
  for (let ty = Math.floor(a.y); ty <= Math.floor(b.y); ty++)
    for (let tx = Math.floor(a.x); tx <= Math.floor(b.x); tx++)
      jobs.push(
        fetch(`https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/${z}/${tx}/${ty}.pbf`, { signal }).then(async (r) => {
          if (r.status === 404) return { roads: [], edges: [], water: [], spots: [] };
          if (!r.ok) throw new Error(`道路の線を取得できませんでした (${r.status})`);
          return roadsFromTile(decodeMvt(new Uint8Array(await r.arrayBuffer())), tx, ty, z, lat, lon, radius);
        }),
      );
  const got = await Promise.all(jobs);
  return { roads: got.flatMap((g) => g.roads), edges: got.flatMap((g) => g.edges), water: got.flatMap((g) => g.water), spots: got.flatMap((g) => g.spots) };
}
