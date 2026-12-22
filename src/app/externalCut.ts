/**
 * 取り込んだ 3DS（ARCHITREND ZERO などの書き出し）で「屋根を外して室内の日なたを見る」ための見分けと切る高さ。
 *
 * PDF から起こした家の「屋根を外す」は、その階を腰の高さ（床 + CUT_HEIGHT）で切った模型（輪切り）。3DS でも同じ見え方にする:
 * その階の床の高さを 3DS の形から探し、そこから CUT_HEIGHT より上（屋根・天井・上の階・壁の上半分）を画面から外す。
 * 外した所も影は落とし続ける（表示だけを切る。日当たりの計算は 3DS 全体のまま）。
 *
 * 3DS の名前はあてにならない（マテリアルは PM36、オブジェクトは 007cn のような連番で、日本語の語が入っていないことが多い）。
 * そこで形で見分ける:
 *  - 床: 上を向いた水平な面（法線の上向き成分 0.97 以上・幅 0.3 m 以上 = 壁の天端は入れない）の面積が、
 *    図面のその階の床の高さ ±0.6 m の中でいちばん多い高さ
 *  - 屋根: 切る高さより上にまるごとある部品（オブジェクト × マテリアル）のうち、上を向いた面（水平・勾配とも）が 1 ㎡ 以上あるもの。
 *    名前・マテリアル名に屋根の語（屋根・roof・瓦・ガルバ など）があれば、上を向いた面が少なくても屋根とする
 * 見分けられなかったこと（床が無い・屋根が部品になっていない・切る高さより上に何も無い）は、画面の案内の文に出す。
 */

import { floorName } from '../core/basement';
/** 部品: 名前（オブジェクト名・マテリアル名）と、世界座標（m、y が上）の三角形（9 個の数 / 三角形） */
export interface CutPart {
  name: string;
  material: string;
  tris: ArrayLike<number>;
}

/** 屋根の語（オブジェクト名・マテリアル名）。連番の名前にはまず無いが、あれば手がかりにする */
export const ROOF_NAME_RE = /屋根|roof|ルーフ|ﾙｰﾌ|瓦|ｶﾞﾙﾊﾞ|ガルバ|軒天|破風|ケラバ|鼻隠/i;

/** 床と見なす: 法線の上向き成分 */
const FLOOR_NY = 0.97;
/** 屋根と見なす上向きの面: 法線の上向き成分（勾配 70° くらいまで） */
const ROOF_NY = 0.3;
/** 図面の床の高さから、3DS の床を探す範囲 (m) */
export const FLOOR_SEARCH_M = 0.6;
/** 床と見なす面の最小の幅 (m)。壁の天端（厚さ 0.1〜0.25 m）を床と取り違えないように */
const FLOOR_MIN_WIDTH = 0.3;
/** 床と見なす最小の面積 (㎡)。小さな棚板・窓台を床と取り違えないように */
const FLOOR_MIN_AREA = 2;
/** 屋根と見なす上向きの面の最小の面積 (㎡) */
const ROOF_MIN_AREA = 1;

export interface CutPlan {
  /** 3DS の中で見つけた、その階の床の高さ (m)。見つからなければ図面の高さ */
  floorY: number;
  /** 3DS の中で床を見つけたか */
  floorFound: boolean;
  /** 切る高さ (m) = floorY + cutHeight */
  cutY: number;
  /** 切る高さより上に面がある部品の数（外れて見える部品） */
  partsAbove: number;
  /** 屋根と見分けた部品の名前（「オブジェクト名（マテリアル名）」） */
  roofParts: string[];
  /** 3DS の一番上の高さ (m) */
  topY: number;
  /** この階より上に階がある（外すのは屋根と上の階） */
  upper: boolean;
  /** 図面のその階の床の高さ (m) */
  planFloorY: number;
}

/** 3DS の床と図面の床の高さの差がこれを超えたら、高さ合わせを確かめる案内を足す (m) */
export const FLOOR_MISMATCH_M = 0.3;

interface Stat {
  /** 上向きの水平な面の面積を、高さ 5 cm ごとに */
  floorBins: Map<number, number>;
  topY: number;
}

const BIN = 0.05;

function stats(parts: CutPart[]): Stat {
  const floorBins = new Map<number, number>();
  let topY = -Infinity;
  for (const p of parts) {
    const t = p.tris;
    for (let i = 0; i + 8 < t.length; i += 9) {
      const ax = t[i], ay = t[i + 1], az = t[i + 2];
      const bx = t[i + 3], by = t[i + 4], bz = t[i + 5];
      const cx = t[i + 6], cy = t[i + 7], cz = t[i + 8];
      topY = Math.max(topY, ay, by, cy);
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const nx = uy * vz - uz * vy;
      const ny = uz * vx - ux * vz;
      const nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz);
      if (len < 1e-9) continue;
      // 上を向いた水平な面だけ（下を向いた面 = 下の階の天井・床の板の裏は数えない。数えると 1 階の天井を 2 階の床と取り違える）
      if (ny / len < FLOOR_NY) continue;
      // 細い面（壁・手すり壁の天端、框）は床にしない: 三角形の「高さ」（面積 × 2 ÷ 一番長い辺）が FLOOR_MIN_WIDTH 未満
      const e = Math.max(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz), Math.hypot(cx - bx, cy - by, cz - bz));
      if (len / e < FLOOR_MIN_WIDTH) continue;
      const k = Math.round((ay + by + cy) / 3 / BIN);
      floorBins.set(k, (floorBins.get(k) ?? 0) + len / 2);
    }
  }
  return { floorBins, topY };
}

/**
 * その階の床を 3DS の中から探す: 図面の床の高さ planFloorY ±FLOOR_SEARCH_M の中で、水平な面の面積がいちばん多い高さ
 * （±15 cm にまとめて数える。床の仕上げの段差・框が近くに並ぶので、まとめた中でいちばん多い 5 cm の段を床にする）
 */
export function findFloorY(parts: CutPart[], planFloorY: number, st = stats(parts)): number | null {
  let best: { y: number; score: number } | null = null;
  const k0 = Math.floor((planFloorY - FLOOR_SEARCH_M) / BIN);
  const k1 = Math.ceil((planFloorY + FLOOR_SEARCH_M) / BIN);
  for (let k = k0; k <= k1; k++) {
    let score = 0;
    for (let j = k - 3; j <= k + 3; j++) score += st.floorBins.get(j) ?? 0;
    const here = st.floorBins.get(k) ?? 0;
    // 窓の中心は床の段そのものに置く（面積の無い段を中心にしない）
    if (here <= 0) continue;
    // 同じ点数なら図面の高さに近い方
    if (!best || score > best.score + 1e-6 || (Math.abs(score - best.score) <= 1e-6 && Math.abs(k * BIN - planFloorY) < Math.abs(best.y - planFloorY))) best = { y: k * BIN, score };
  }
  if (!best || best.score < FLOOR_MIN_AREA) return null;
  // 窓の中でいちばん面積の多い段（床の上面）
  const kc = Math.round(best.y / BIN);
  let ky = kc;
  for (let j = kc - 3; j <= kc + 3; j++) if ((st.floorBins.get(j) ?? 0) > (st.floorBins.get(ky) ?? 0)) ky = j;
  return ky * BIN;
}

/** 部品の三角形が、高さ y より上にまるごとあるか・上に出ている面があるか・上を向いた面の面積 */
function partAbove(p: CutPart, y: number): { whole: boolean; any: boolean; upArea: number } {
  const t = p.tris;
  let whole = t.length >= 9;
  let any = false;
  let upArea = 0;
  for (let i = 0; i + 8 < t.length; i += 9) {
    const lo = Math.min(t[i + 1], t[i + 4], t[i + 7]);
    const hi = Math.max(t[i + 1], t[i + 4], t[i + 7]);
    if (hi > y + 1e-4) any = true;
    if (lo < y - 1e-4) {
      whole = false;
      continue;
    }
    const ux = t[i + 3] - t[i], uy = t[i + 4] - t[i + 1], uz = t[i + 5] - t[i + 2];
    const vx = t[i + 6] - t[i], vy = t[i + 7] - t[i + 1], vz = t[i + 8] - t[i + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    // 上を向いた面（水平・勾配）。壁（鉛直の面）・軒天（下向き）は入れない
    if (len > 1e-9 && ny / len >= ROOF_NY) upArea += len / 2;
  }
  return { whole, any, upArea };
}

/**
 * 「屋根を外す」の切り方を決める。planFloorY = 図面のその階の床の高さ（世界座標 m）、cutHeight = 床からの切る高さ、
 * topPlanFloorY = 図面のいちばん上の階の床の高さ（省略時は planFloorY = この階がいちばん上）。
 * 屋根は「いちばん上の階の腰の高さより上にまるごとある部品」から見分ける（下の階を切ったときに、上の階の床・家具を屋根と数えない）
 */
export function planExternalCut(parts: CutPart[], planFloorY: number, cutHeight: number, topPlanFloorY = planFloorY): CutPlan {
  const st = stats(parts);
  const found = findFloorY(parts, planFloorY, st);
  const floorY = found ?? planFloorY;
  const cutY = floorY + cutHeight;
  const topFloor = topPlanFloorY > planFloorY + 1e-6 ? (findFloorY(parts, topPlanFloorY, st) ?? topPlanFloorY) : floorY;
  const roofY = Math.max(cutY, topFloor + cutHeight);
  let partsAbove = 0;
  const roofParts: string[] = [];
  for (const p of parts) {
    const a = partAbove(p, cutY);
    if (!a.any) continue;
    partsAbove++;
    const r = roofY > cutY ? partAbove(p, roofY) : a;
    if (!r.whole) continue;
    if (r.upArea >= ROOF_MIN_AREA || ROOF_NAME_RE.test(p.name) || ROOF_NAME_RE.test(p.material)) roofParts.push(p.material ? `${p.name}（${p.material}）` : p.name);
  }
  return { floorY, floorFound: found != null, cutY, partsAbove, roofParts, topY: Number.isFinite(st.topY) ? st.topY : floorY, upper: topPlanFloorY > planFloorY + 1e-6, planFloorY };
}

const m1 = (v: number) => v.toFixed(1);

/**
 * 画面に出す案内の文（屋根を外したとき）。何を見分けて、何を外したか。見分けられなかったことも書く
 */
export function cutMessage(level: number, plan: CutPlan, multi: boolean): { text: string; kind: 'ok' | 'info' } {
  const lv = multi ? `${floorName(level)}` : '';
  if (plan.partsAbove === 0) {
    return {
      text: `取り込んだ 3DS には、${lv ? `${lv}の` : ''}床から腰の高さ（${m1(plan.cutY)} m）より上の部分がありません。屋根の無いデータか、3DS の高さが図面と合っていません（3DS の「1階の床の高さ」を確かめてください）`,
      kind: 'info',
    };
  }
  const floor = plan.floorFound ? `3DS の${lv}床（高さ ${m1(plan.floorY)} m）` : `図面の${lv}床の高さ（${m1(plan.floorY)} m。3DS の中に床の面が見つからなかったため）`;
  const rest = plan.upper ? '上の階と、この階の壁の上半分' : 'この階の壁の上半分・天井';
  const roof = plan.roofParts.length
    ? `屋根（3DS の部品 ${plan.roofParts.length} 個）と${rest}`
    : `屋根は部品として見分けられなかったので（壁と同じ部品に入っている・上を向いた面が無い）、その高さより上（屋根・${rest}）をまとめて`;
  const d = plan.floorY - plan.planFloorY;
  const off = plan.floorFound && Math.abs(d) > FLOOR_MISMATCH_M;
  const warn = off ? `。3DS の床が図面の${lv}床より ${m1(Math.abs(d))} m ${d > 0 ? '高い' : '低い'}位置にあります（地下のある家などで 3DS の高さがずれているかもしれません。3DS の「1階の床の高さ」を確かめてください）` : '';
  return { text: `${floor}から腰の高さで切り、${roof}を外しました。外した所も影は落とします${warn}`, kind: plan.floorFound && plan.roofParts.length && !off ? 'ok' : 'info' };
}
