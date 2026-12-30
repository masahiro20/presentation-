/**
 * 平面図に書かれていない窓の高さを、御社の設計の 3D データで測った標準と、平面図の描き分けから決める（すべて推定）。
 *
 * 3D データ 12 邸（採点だけに使う家は入れていない）で測った値: 幅 1m 以上の横長の高窓は、ガラスの高さがどの家も 440（窓の高さ 500）。
 * 立面図・断面図・札・造作で高さの分かっているものは変えない。
 */
import type { Floor, Opening, Room, WindowStyle } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { OUTDOOR_TYPES } from '../core/types';
import { readingOn } from './readingSwitches';
import type { DashLine } from './eaveLines';

/** 横長の高窓とみなす幅（mm） */
const WIDE = 1000;
const SLIM = 500;
const slim = { windowStyle: 'high' as WindowStyle, sill: 1900, height: SLIM };
const tall = { windowStyle: 'hakidashi' as WindowStyle, sill: 0, height: 2200 };
/** 床までの窓にしない部屋（水まわり・収納・台所の前・車庫） */
const NOT_TALL = ['bath', 'toilet', 'washroom', 'closet', 'storage', 'kitchen', 'garage'];

/** その窓の室内側の部屋（外の部屋しか無ければ null） */
function insideRoom(f: Floor, o: Opening): Room | null {
  const w = f.walls.find((x) => x.id === o.wallId);
  if (!w) return null;
  const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  const t = (o.t0 + o.t1) / 2;
  const at = (s: number): Room | null => {
    const p = { x: w.a.x + u.x * t - u.y * s, y: w.a.y + u.y * t + u.x * s };
    return f.rooms.find((r) => r.polygon.length >= 3 && pointInPolygon(p, r.polygon)) ?? null;
  };
  const d = w.thickness / 2 + 150;
  return [at(d), at(-d)].find((r) => r && !OUTDOOR_TYPES.includes(r.type)) ?? null;
}

/**
 * 平面図の描き分けと標準の寸法で、窓の高さを決め直す。ほかの決まり（parser/windowHeights）のあとに呼ぶ。
 *  - windowBySymbol: 開き方の三角を描き分けている図面（三角の窓が 2 つ以上）で、三角のある幅 1m 以上の窓 = 天井際の横長、
 *    1 階の三角の無い幅 1m 以上の窓 = 床から天井まで
 *  - slimHighWindow: 幅 1m 以上の高窓の高さを 500 に
 */
export function windowsByHouseStandard(floors: Floor[]): string[] {
  const free = floors.flatMap((f) => f.openings.filter((o) => o.kind === 'window' && !o.interior && !o.heightFrom && f.walls.find((w) => w.id === o.wallId)?.exterior).map((o) => ({ f, o, w: o.t1 - o.t0 })));
  const notes: string[] = [];
  const marked = floors.reduce((n, f) => n + f.openings.filter((o) => o.kind === 'window' && o.sash === 'awning').length, 0) >= 2;
  if (readingOn('windowBySymbol') && marked) {
    let up = 0;
    let down = 0;
    for (const { f, o, w } of free) {
      if (w < WIDE) continue;
      if (o.sash === 'awning') {
        if (o.windowStyle === 'high') continue;
        Object.assign(o, { windowStyle: 'high', sill: 1700, height: 700 });
        up++;
      } else if (f.level === 1 && o.windowStyle !== 'hakidashi') {
        const r = insideRoom(f, o);
        if (!r || NOT_TALL.includes(r.type)) continue;
        Object.assign(o, tall);
        down++;
      }
    }
    if (up || down) notes.push(`窓の開き方の印から: 三角のある横長の窓 ${up} か所を天井際の高窓に、1 階の印の無い大きな窓 ${down} か所を床から天井までの窓にしました（高さは推定）`);
  }
  if (readingOn('slimHighWindow')) {
    // 開き方を描き分けている図面で三角の無い 2 階の窓（吹抜の FIX など）は、もっと背の高いものが混じるので触らない
    let n = 0;
    for (const { o, w } of free)
      if (o.windowStyle === 'high' && w >= WIDE && o.height > SLIM && (o.sash === 'awning' || !marked)) {
        Object.assign(o, slim);
        n++;
      }
    if (n) notes.push(`横長の高窓 ${n} か所の高さを、御社の標準の ${SLIM}mm にしました（推定）`);
  }
  return notes;
}

/**
 * 駐車枠（四方を破線で囲んだ 1.7〜3.4m × 4.0〜6.8m の四角。並んだ枠は左右の線が通しで引かれる）と、
 * その中の線（車の輪郭）を外す。軒先の線にしない
 */
export function withoutParking(lines: DashLine[]): DashLine[] {
  if (!readingOn('parkingNotEaves')) return lines;
  const near = (a: number, b: number) => Math.abs(a - b) <= 220;
  const drop = new Set<DashLine>();
  const hs = lines.filter((l) => l.axis === 'h');
  const vs = lines.filter((l) => l.axis === 'v');
  for (const a of hs)
    for (const b of hs) {
      const h = b.c - a.c;
      const w = a.hi - a.lo;
      if (h <= 0 || !near(a.lo, b.lo) || !near(a.hi, b.hi)) continue;
      const [s, l] = [Math.min(h, w), Math.max(h, w)];
      if (s < 1700 || s > 3400 || l < 4000 || l > 6800) continue;
      const sides = vs.filter((v) => v.lo <= a.c + 220 && v.hi >= b.c - 220 && (near(v.c, a.lo) || near(v.c, a.hi)));
      if (new Set(sides.map((v) => near(v.c, a.lo))).size < 2) continue;
      for (const x of [a, b, ...sides]) drop.add(x);
      for (const x of hs) if (x.c > a.c && x.c < b.c && x.lo >= a.lo - 220 && x.hi <= a.hi + 220) drop.add(x);
      for (const x of vs) if (x.c > a.lo && x.c < a.hi && x.lo >= a.c - 220 && x.hi <= b.c + 220) drop.add(x);
    }
  return lines.filter((l) => !drop.has(l));
}
