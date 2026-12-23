/**
 * 建物の種類の見分け（three に依らない純粋な関数）。
 * 使う根拠の順: PLATEAU の用途 → 地図記号（学校・寺社）→ 国土地理院の種別（堅ろう・高層・無壁舎）→ 足元の大きさ・形・階数（推測）
 */
import { area2, boundRect, ringSigned } from './geom';
import type { EN, MapSpot, TownBuilding } from './types';

/** house 戸建て / apartment 共同住宅 / office 事務所・宿泊・中高層の雑居 / shop 低層の店 / works 工場・倉庫・車庫 / school 学校・公共 / shed 農小屋・物置 / canopy 壁の無い屋根 */
export type HouseClass = 'house' | 'apartment' | 'office' | 'shop' | 'works' | 'school' | 'shed' | 'canopy';

export interface Kind {
  cls: HouseClass;
  /** 1 階が店（併用住宅・街なかの中高層） */
  storefront?: boolean;
}

export function kindOf(b: Pick<TownBuilding, 'usage' | 'storeys' | 'ring' | 'height' | 'label' | 'ridge' | 'eave'>, near: { school?: boolean; dense?: number } = {}): Kind {
  if ((globalThis as { __NO_townKind?: boolean }).__NO_townKind) return { cls: 'house' };
  const area = Math.abs(area2(b.ring)) / 2;
  const u = b.usage ?? '';
  const st = b.storeys ?? Math.max(1, Math.round((b.height - 0.4) / 3.1));
  if (/無壁舎|カーポート/.test(b.label ?? '')) return { cls: 'canopy' };
  if (near.school && area > 90) return { cls: 'school' };
  if (u && !/不明|その他/.test(u)) {
    if (/共同住宅/.test(u)) return st >= 3 || area > 180 ? { cls: 'apartment', storefront: /併用/.test(u) } : { cls: 'house' };
    if (/併用住宅/.test(u)) return st <= 3 && area <= 260 ? { cls: 'house', storefront: /店舗/.test(u) } : { cls: 'office', storefront: true };
    if (/住宅/.test(u)) return st <= 3 && area <= 460 ? { cls: 'house' } : { cls: st >= 3 ? 'apartment' : 'house' };
    if (/文教|厚生/.test(u)) return area > 260 ? { cls: 'school' } : { cls: 'office' };
    if (/工場|倉庫|運輸|供給|処理/.test(u)) return area < 45 && st <= 1 ? { cls: 'shed' } : st >= 3 && area < 420 && (near.dense ?? 0) > 0.3 ? { cls: 'office' } : { cls: 'works' };
    if (/農林/.test(u)) return { cls: area < 90 ? 'shed' : 'works' };
    if (/商業|店舗/.test(u)) return st <= 3 ? { cls: 'shop' } : { cls: 'office', storefront: true };
    return st <= 2 && area < 90 ? { cls: 'shop' } : { cls: 'office', storefront: (near.dense ?? 0) > 0.3 };
  }
  const dense = near.dense ?? 0;
  // 用途が分からない: 大きさと階数から（推測）
  if (/高層/.test(b.label ?? '') || st >= 7) return { cls: 'apartment', storefront: dense > 0.35 };
  if (/堅ろう/.test(b.label ?? '')) {
    if (area < 60 && st <= 2) return { cls: 'shed' };
    if (area > 900) return { cls: 'school' };
    return dense > 0.33 ? { cls: 'office', storefront: true } : { cls: 'apartment' };
  }
  if (st >= 4) return area > 170 ? { cls: 'apartment', storefront: dense > 0.35 } : { cls: 'office', storefront: true };
  if (area < 26) return { cls: 'shed' };
  if (area <= 230 && b.height <= 10.5) return b.height < 4.6 && area < 34 ? { cls: 'shed' } : { cls: 'house' };
  const r = boundRect(b.ring);
  // 細長い 2 階建て = 木造・軽量鉄骨のアパート。ゆったりした農家の母屋は 330 ㎡くらいまで
  if (st <= 3 && area <= 480 && r.long / Math.max(1, r.short) > 2.3 && r.short < 11.5) return { cls: 'apartment' };
  if (area <= 340 && st <= 2 && r.short < 15) return { cls: 'house' };
  if (st >= 3 && area < 700) return { cls: 'apartment' };
  if (dense > 0.33 && area < 500) return { cls: 'office' };
  // 凹凸のある平たい大きな建物は、園舎・診療所・集会所などの形。長方形なら倉庫・工場の形
  return { cls: r.short > 8 && area / (r.long * r.short) < 0.86 ? 'school' : 'works' };
}

/** 学校の記号に当たる建物の番号: 記号を含む建物と、そのまわりの大きな建物（渡り廊下・体育館でつながる） */
export function schoolBuildings(buildings: Pick<TownBuilding, 'id' | 'ring' | 'height'>[], spots: MapSpot[] | undefined): Set<string> {
  const out = new Set<string>();
  for (const s of spots ?? []) {
    if (s.kind !== 'school') continue;
    const near = buildings.map((b) => ({ b, d: ringSigned(s.p, b.ring), a: Math.abs(area2(b.ring)) / 2 })).filter((x) => x.d < 75 && x.a > 90);
    // 一番近い大きな建物から、12 m 以内でつながる大きな建物
    const big = near.filter((x) => x.a > 260).sort((p, q) => p.d - q.d);
    if (!big.length || big[0].d > 45) continue;
    const got = [big[0]];
    for (let i = 0; i < got.length && got.length < 14; i++) for (const x of near) if (!got.includes(x) && (x.a > 260 || touches(got[i].b.ring, x.b.ring, 3)) && touches(got[i].b.ring, x.b.ring, 14)) got.push(x);
    for (const x of got) out.add(x.b.id);
  }
  return out;
}

function touches(a: EN[], b: EN[], d: number): boolean {
  return a.some((p) => ringSigned(p, b) < d) || b.some((p) => ringSigned(p, a) < d);
}
