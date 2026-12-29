/**
 * 平面図に書かれていない高さ・軒の出を、御社の設計ソフトの 3D データで測った標準と、平面図の描き分けから決める（すべて推定）。
 *
 * 学ぶ用の 3D データ 12 邸（採点だけに使う家は入れていない）で測った値:
 *   1 階の床 GL+570〜630（中央値 620）／階高 2,890〜3,200（中央値 3,000）／
 *   幅 1m 以上の横長の高窓は、ガラスの高さがどの家も 440（窓の高さ 500）
 * 立面図・断面図・札・造作で高さの分かっているものは変えない。どれも読み方のスイッチ（既定は切）で入れる。
 */
import type { Floor, Opening, Room, RoofPatch, Vec2, WindowStyle } from '../core/types';
import { insideLoops, pointInPolygon, polygonArea } from '../core/geometry';
import { roofLoops } from '../core/roofGrid';
import { OUTDOOR_TYPES } from '../core/types';
import { readingOn } from './readingSwitches';
import type { DashLine } from './eaveLines';

/** 1 階の床の高さ（GL から mm）と階高（mm）の標準 */
export const defaultFloor1 = (): number => (readingOn('houseHeights') ? 620 : 500);
export const defaultStorey = (): number => (readingOn('houseHeights') ? 3000 : 2900);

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

/** 下の屋根の線がこれだけ外壁の芯から出ていれば、軒の深い家とみなす（mm）。箱型の家は 0〜100 で描かれる */
const DEEP = 300;
/** 軒の深い家の軒の出（外壁の芯から mm）。3D データでは、軒のある家は 4 辺とも外壁の面から 930〜946、箱型は 20〜46 で、間はほとんど無い */
const EAVE = 1000;

/**
 * 上の階の平面図に描かれた下の屋根の線が、外壁から 300mm 以上出ている家は、図面に描かれない最上階の屋根も 4 辺に軒を出す（御社の標準の 910）。
 * 出ていない家（箱型）は、今までどおり外観の設定のまま。
 */
export function eavesFromPlanRoofs(model: { floors: Floor[]; roofPatches?: RoofPatch[] }): string[] {
  if (!readingOn('eavesFromPlan')) return [];
  const top = [...model.floors].sort((a, b) => b.level - a.level)[0];
  if (!top || (model.roofPatches ?? []).some((p) => p.level === top.level)) return [];
  let out = 0;
  for (const p of model.roofPatches ?? []) {
    if (p.source !== 'plan' || !p.id.startsWith('P') || !p.loop) continue;
    const low = model.floors.find((f) => f.level === p.level);
    const up = model.floors.find((f) => f.level === p.level + 1);
    if (!low) continue;
    const solid = [roofLoops(low), ...(up ? [roofLoops(up)] : [])];
    const inHouse = (q: Vec2) => solid.some((l) => insideLoops(q, l));
    p.loop.forEach((a, i) => {
      const b = p.loop![(i + 1) % p.loop!.length];
      const L = Math.hypot(b.x - a.x, b.y - a.y);
      if (L < 1800) return;
      const n = { x: -(b.y - a.y) / L, y: (b.x - a.x) / L };
      // 辺の 4 分の 3 以上の長さで、同じだけ内側に外壁があるときの、その深さ
      const depths: number[] = [];
      for (let k = 1; k < 10; k++) {
        const m = { x: a.x + ((b.x - a.x) * k) / 10, y: a.y + ((b.y - a.y) * k) / 10 };
        const s = insideLoops({ x: m.x + n.x * 30, y: m.y + n.y * 30 }, [p.loop!]) ? 1 : -1;
        for (let d = 0; d <= 1500; d += 50)
          if (inHouse({ x: m.x + n.x * s * d, y: m.y + n.y * s * d })) {
            depths.push(d);
            break;
          }
      }
      depths.sort((x, y) => x - y);
      if (depths.length >= 6) out = Math.max(out, depths[Math.floor(depths.length / 2)]);
    });
  }
  if (out < DEEP) return [];
  const loop = roofLoops(top).sort((a, b) => Math.abs(polygonArea(b)) - Math.abs(polygonArea(a)))[0];
  if (!loop) return [];
  const xs = loop.map((p) => p.x);
  const ys = loop.map((p) => p.y);
  let at = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  if (!insideLoops(at, [loop])) at = { x: loop[0].x + Math.sign(at.x - loop[0].x) * 300, y: loop[0].y + Math.sign(at.y - loop[0].y) * 300 };
  (model.roofPatches ??= []).push({ id: `T${top.level}-1`, level: top.level, at: { x: Math.round(at.x), y: Math.round(at.y) }, eavesBy: { n: EAVE, s: EAVE, e: EAVE, w: EAVE }, source: 'plan' });
  return [`平面図に描かれた下の屋根の軒が外壁から ${out}mm 出ているため、軒のある家とみて、最上階の屋根にも御社の標準の軒（910mm）を付けました（推定。3D・方眼の「屋根」の道具で直せます）`];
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
