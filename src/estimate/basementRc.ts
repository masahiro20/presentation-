/**
 * 地下（RC 造）の拾いと、その数量の式。地下のある家だけに使う（無い家は拾わない＝見積は変わらない）。
 *
 * 式と係数の出どころ: 社内の積算の「面」のシートにある計算メモ（RC ガレージ・深基礎・掘削と山留め）。
 *   ガレージ 7,300×7,300・内法 2,500 → 躯体 66.87㎥、深基礎 30m×H2,800 → 33.66㎥、
 *   山留め 30m×4.0m = 120㎡、掘削 460㎥、埋戻し 150㎥。この 5 つが下の式で出ることを tests/basementRc.test.ts で固定する。
 *   メモに式があるもの: 底盤・天井スラブ・壁の厚み、深基礎の壁とハンチ、山留めの面積。
 *   メモに「約」の数だけがあるもの（前面の梁柱・地中梁と増厚・掘削・埋戻し）は、その数になる係数に直した（長さ・面積に比例させる）。
 *
 * 図面だけでは決まらない数量（山留め・深基礎の長さ、掘削の深さなど）は推定。画面の「数量」で直せる。
 */
import type { BuildingModel, Vec2 } from '../core/types';
import { basementFloors, basementShape, hasBasement } from '../core/basement';
import { pointInPolygon } from '../core/geometry';

/** 底盤・天井スラブ・壁の厚み (m) */
export const RC_BASE_T = 0.35;
export const RC_SLAB_T = 0.3;
export const RC_WALL_T = 0.3;
/** 前面（車の出入口の面）の梁・柱: 7.3m で約 6.25㎥ */
export const RC_FRONT_PER_M = 6.25 / 7.3;
/** 地下の RC 階段: 1 ヵ所で約 3.00㎥ */
export const RC_STAIR = 3;
/** 地中梁・局部の増厚: 床 53.29㎡ で約 7.00㎥ */
export const RC_BEAM_PER_M2 = 7 / 53.29;
/** 深基礎: 壁厚 0.25m、斜めハンチ 0.40㎡、下部の基礎梁ハンチ 0.22×0.20÷2 */
export const DEEP_WALL_T = 0.25;
export const DEEP_HAUNCH = 0.4 + (0.22 * 0.2) / 2;
/** 掘削: 地下の外形のまわりに見る余掘りの幅 (m)。53.29㎡・30m・深さ 4.0m で約 460㎥ */
export const DIG_MARGIN = (460 / 4 - 53.29) / 30;
/** 埋戻し: 山留め 120㎡ で約 150㎥ */
export const BACKFILL_PER_M2 = 150 / 120;

/** 地下の数量（Areas に足す欄） */
export interface RcAreas {
  /** 地下の外形の面積 (㎡) */
  rcArea: number;
  /** 地下の内法の高さ = 天井高 (m) */
  rcInnerH: number;
  /** RC の壁の長さ (m)。車の出入口の面は除く（梁・柱で数える） */
  rcWallLen: number;
  /** 車の出入口の面の長さ (m) */
  rcFront: number;
  /** 地下の RC 階段の数 */
  rcStairs: number;
  /** 深基礎の長さ (m)・高さ (m) */
  rcDeepLen: number;
  rcDeepH: number;
  /** 山留めの長さ (m)・掘削の深さ (m) */
  rcShoreLen: number;
  rcDigDepth: number;
  /** 建築面積のうち地下の躯体が基礎を兼ねる分 (㎡)。木造の基礎の行から引く */
  rcFoundCut: number;
  /** 地上に出る RC の壁の面積 (㎡)。塗り仕上げ */
  rcExposed: number;
  /** 地下の車庫の床 (㎡)。躯体で数えるので施工面積には入れない */
  rcGarage: number;
}

type RcIn = Partial<RcAreas>;
const v = (n: number | undefined) => n ?? 0;

/** 躯体の部位ごとのコンクリート (㎥) */
export function rcParts(a: RcIn): { label: string; formula: string; m3: number }[] {
  const [A, H, L, F, S] = [v(a.rcArea), v(a.rcInnerH), v(a.rcWallLen), v(a.rcFront), v(a.rcStairs)];
  return [
    { label: '底盤 350', formula: `${A.toFixed(2)} ㎡ × 0.35`, m3: A * RC_BASE_T },
    { label: '天井スラブ 300', formula: `${A.toFixed(2)} ㎡ × 0.30`, m3: A * RC_SLAB_T },
    { label: '壁 300', formula: `${L.toFixed(2)} m × ${H.toFixed(2)} m × 0.30`, m3: L * H * RC_WALL_T },
    { label: '前面の梁・柱', formula: `${F.toFixed(2)} m × ${RC_FRONT_PER_M.toFixed(3)} ㎥/m`, m3: F * RC_FRONT_PER_M },
    { label: 'RC 階段', formula: `${S} ヵ所 × ${RC_STAIR.toFixed(2)} ㎥`, m3: S * RC_STAIR },
    { label: '地中梁・増厚', formula: `${A.toFixed(2)} ㎡ × ${RC_BEAM_PER_M2.toFixed(4)}`, m3: A * RC_BEAM_PER_M2 },
  ];
}
/** RC 躯体 (㎥) */
export const rcVolume = (a: RcIn): number => rcParts(a).reduce((s, p) => s + p.m3, 0);
/** 深基礎 (㎥) */
export const deepVolume = (a: RcIn): number => (v(a.rcDeepLen) > 0 ? v(a.rcDeepLen) * (v(a.rcDeepH) * DEEP_WALL_T + DEEP_HAUNCH) : 0);
/** 山留めの面積 (㎡) */
export const shoreArea = (a: RcIn): number => v(a.rcShoreLen) * v(a.rcDigDepth);
/** 掘削 (㎥) */
export const digVolume = (a: RcIn): number => (v(a.rcArea) + v(a.rcShoreLen) * DIG_MARGIN) * v(a.rcDigDepth);
/** 埋戻し (㎥) */
export const backfillVolume = (a: RcIn): number => shoreArea(a) * BACKFILL_PER_M2;

/** 地下の外形の辺（根拠の図に描く） */
export interface RcEdge {
  a: Vec2;
  b: Vec2;
  /** m */
  len: number;
  /** 車の出入口の面か */
  front: boolean;
  /** 深基礎を見る区間（外側に 1 階の木造だけが載る）の長さ (m) */
  deep: number;
  /** その区間の両端と外向き（図に描く） */
  deepRuns: { a: Vec2; b: Vec2; out: Vec2 }[];
}

const loopLen = (a: Vec2, b: Vec2) => Math.hypot(b.x - a.x, b.y - a.y);
const inLoops = (loops: Vec2[][], p: Vec2) => loops.reduce((c, l) => (pointInPolygon(p, l) ? !c : c), false);

/** 切り替え（前の見積と比べるとき用）: 地下の RC の拾いと、地下のある家の外まわりの拾い直しを止める */
export const rcOff = () => !!(globalThis as { __NO_RC_BASEMENT?: boolean }).__NO_RC_BASEMENT;

/** 地下のある家の拾いか（RC の行を出し、外壁・屋根などは地上の階だけで拾う） */
export const rcHouse = (model: Pick<BuildingModel, 'floors'>): boolean => hasBasement(model) && !rcOff();

/** 地下 1 階の外形の辺。車の出入口の面・深基礎の区間つき */
export function rcEdges(model: BuildingModel): RcEdge[] {
  const shape = basementShape(model);
  if (!shape) return [];
  const f1 = model.floors.find((f) => f.level === 1);
  const cars = shape.open.filter((o) => o.kind === 'car');
  const out: RcEdge[] = [];
  for (const l of shape.outline)
    l.forEach((a, i) => {
      const b = l[(i + 1) % l.length];
      const L = loopLen(a, b);
      if (L < 1) return;
      const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
      const n = { x: -u.y, y: u.x };
      // 車の出入口: 開口のまん中がこの辺の上（壁芯のずれ 400 まで）で、向きも同じ
      const front = cars.some((o) => {
        const m = { x: (o.a.x + o.b.x) / 2 - a.x, y: (o.a.y + o.b.y) / 2 - a.y };
        const t = m.x * u.x + m.y * u.y;
        return Math.abs(m.x * n.x + m.y * n.y) < 400 && t > 0 && t < L && Math.abs(o.out.x * n.x + o.out.y * n.y) > 0.9;
      });
      let k = 0;
      const runs: { i0: number; i1: number; sg: number }[] = [];
      const N = Math.max(1, Math.round(L / 100));
      if (f1 && !front)
        for (let j = 0; j < N; j++) {
          const p = { x: a.x + (b.x - a.x) * ((j + 0.5) / N), y: a.y + (b.y - a.y) * ((j + 0.5) / N) };
          const sg = inLoops(shape.outline, { x: p.x + n.x * 150, y: p.y + n.y * 150 }) ? -1 : 1;
          if (inLoops(f1.outline, { x: p.x + n.x * sg * 500, y: p.y + n.y * sg * 500 })) {
            k++;
            const last = runs[runs.length - 1];
            if (last && last.i1 === j) last.i1 = j + 1;
            else runs.push({ i0: j, i1: j + 1, sg });
          }
        }
      const at = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      out.push({ a, b, len: L / 1000, front, deep: ((L / 1000) * k) / N, deepRuns: runs.map((r) => ({ a: at(r.i0 / N), b: at(r.i1 / N), out: { x: n.x * r.sg, y: n.y * r.sg } })) });
    });
  return out;
}

/** RC の壁どうしの出隅の数（壁の厚みの重なり 0.3m を 1 か所ずつ引く） */
function wallCorners(edges: RcEdge[]): number {
  let n = 0;
  edges.forEach((e) => {
    const next = edges.find((x) => x !== e && x.a.x === e.b.x && x.a.y === e.b.y);
    if (!next || e.front || next.front) return;
    const cross = ((e.b.x - e.a.x) * (next.b.y - next.a.y) - (e.b.y - e.a.y) * (next.b.x - next.a.x)) / (e.len * next.len * 1e6);
    const area = edges.reduce((s, x) => s + x.a.x * x.b.y - x.b.x * x.a.y, 0);
    if (Math.abs(cross) > 0.5 && Math.sign(cross) === Math.sign(area)) n++;
  });
  return n;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * 図面から地下の数量を拾う。garage = 地下の車庫の床、unionAll / unionUp = 地下を入れた／地上の階だけの外形の重ね合わせ、
 * build = 拾いの建築面積（面積表の値のことがある）
 */
export function rcTakeoff(model: BuildingModel, at: { garage: number; unionAll: number; unionUp: number; build: number; rcArea: number }): RcAreas {
  const edges = rcEdges(model);
  const b1 = basementFloors(model)[0];
  const per = edges.reduce((s, e) => s + e.len, 0);
  const front = edges.filter((e) => e.front).reduce((s, e) => s + e.len, 0);
  const innerH = b1.ceilingHeight / 1000;
  const depth = Math.max(0, -b1.elevation / 1000);
  // 建築面積が地下の張り出し（1 階の外に出る地下）を入れた値か、地上の階だけの値かで、引く面積を変える
  const withBasement = Math.abs(at.build - at.unionAll) <= Math.abs(at.build - at.unionUp);
  return {
    rcArea: r2(at.rcArea),
    rcInnerH: r2(innerH),
    rcWallLen: r2(Math.max(0, per - front - RC_WALL_T * wallCorners(edges))),
    rcFront: r2(front),
    rcStairs: b1.rooms.filter((r) => r.type === 'stairs').length || (b1.stairs?.length ? 1 : 0),
    rcDeepLen: r2(edges.reduce((s, e) => s + e.deep, 0)),
    rcDeepH: r2(innerH + RC_SLAB_T),
    rcShoreLen: r2(per),
    rcDigDepth: r2(depth + RC_BASE_T),
    rcFoundCut: r2(Math.max(0, withBasement ? at.rcArea : at.rcArea - (at.unionAll - at.unionUp))),
    rcExposed: r2(front * depth),
    rcGarage: r2(at.garage),
  };
}

/** 欄の説明。est = 図面だけでは決まらない（推定）。how = どう出したか */
export const RC_FIELDS: { key: keyof RcAreas; label: string; unit: string; est?: boolean; how: string }[] = [
  { key: 'rcArea', label: '地下の外形の面積', unit: '㎡', how: '地下の外壁の芯で囲んだ面積' },
  { key: 'rcInnerH', label: '地下の天井高（内法）', unit: 'm', how: '地下の部屋の天井高' },
  { key: 'rcWallLen', label: '地下の RC の壁の長さ', unit: 'm', how: '地下の外周 − 車の出入口の面 − 角の重なり 0.3m' },
  { key: 'rcFront', label: '車の出入口の面の長さ', unit: 'm', how: 'シャッターのある面。壁でなく梁・柱で数える' },
  { key: 'rcStairs', label: '地下の RC 階段', unit: 'ヵ所', how: '地下の階の階段。1 ヵ所 3.0㎥' },
  { key: 'rcDeepLen', label: '深基礎の長さ', unit: 'm', est: true, how: '地下の外周のうち、すぐ外側に 1 階の木造だけが載る長さ。構造の検討で変わる' },
  { key: 'rcDeepH', label: '深基礎の高さ', unit: 'm', est: true, how: '地下の天井高 ＋ 天井スラブ 0.3m' },
  { key: 'rcShoreLen', label: '山留めの長さ', unit: 'm', est: true, how: '地下の外周の全周。道路側など山留めの要らない面があれば引く' },
  { key: 'rcDigDepth', label: '掘削の深さ（平均）', unit: 'm', est: true, how: '設計 GL から地下の床まで ＋ 底盤 0.35m。敷地の高低差は見ていない' },
  { key: 'rcFoundCut', label: '基礎工事から除く面積', unit: '㎡', how: '建築面積のうち地下の躯体が基礎を兼ねる分' },
  { key: 'rcExposed', label: '地上に出る RC の壁', unit: '㎡', est: true, how: '車の出入口の面 × 地下の床から設計 GL まで。横の面は敷地の高低差で決まるので入れていない' },
  { key: 'rcGarage', label: '地下の車庫 ※施工面積に入れない', unit: '㎡', how: '躯体（RC）で数えるので、施工面積（木造の単価が掛かる）には入れない' },
];
export const rcField = (key: string) => RC_FIELDS.find((f) => f.key === key);
