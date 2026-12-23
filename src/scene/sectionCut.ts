/**
 * 断面パースの切る位置と、題・説明文。
 *
 * - 切る位置: 切断面が壁の厚みの中を通る（壁を長手に切って、白い板が奥の部屋を隠す）所と、
 *   切断面のすぐ奥（0.35m 以内）に平行な壁が立つ所（部屋の奥行きが無く、壁の面が画面を占める）を避けて、
 *   決めた位置の近くへずらす。決めた位置がどちらにも当たらなければ動かさない。
 * - 題・説明文: 実際に切った部屋の名前から組む（以前は「階段や吹抜のつながり」「LDK の奥行き」の決まり文で、
 *   LDK を通らない断面にも LDK と書いていた）。
 *
 * - 見せ場: 直交方向の断面（と、階段の無い家の 1 枚目）が主室（LDK など）も吹抜も通らないときは、
 *   主室・吹抜をいちばん長く通る位置へ移す（断面が玄関・ホール・個室だけを切って、家の見せ場が 1 枚も写らないのを避ける）。
 *   もう通っている断面は動かさない。
 *
 * globalThis.__NO_SECTION_SETTLE で位置の見直しを、__NO_SECTION_SHOWPIECE で見せ場への移動を、
 * __NO_SECTION_TEXT で題・説明文の組み立てを切る（以前の振る舞い）。
 */
import { midBox, midLevelsOf } from '../core/midLevels';
import { floorName } from '../core/basement';
import { pointInPolygon } from '../core/geometry';
import type { BuildingModel, Room, Stair } from '../core/types';
import { isHabitable } from '../core/types';
import { MM } from './building';
import { sectionAlongWalls } from './shotRepair';
import { planStairs } from '../core/stairPlan';

export interface SectionPlane {
  nx: number;
  nz: number;
  d: number;
}

/** 切断面のすぐ奥に、面と平行に立つ壁の長さ（m）。その壁の面が画面を占め、部屋の奥行きが写らない */
export const SECTION_NEAR_WALL = 0.35;
export function sectionBlankFace(model: BuildingModel, sec: SectionPlane): number {
  let total = 0;
  for (const f of model.floors)
    for (const w of f.walls) {
      const dx = (w.b.x - w.a.x) * MM;
      const dz = (w.b.y - w.a.y) * MM;
      const L = Math.hypot(dx, dz);
      if (L < 0.9) continue;
      if (Math.abs((dx * sec.nx + dz * sec.nz) / L) > 0.08) continue;
      const s = ((w.a.x + w.b.x) / 2) * MM * sec.nx + ((w.a.y + w.b.y) / 2) * MM * sec.nz - sec.d;
      // 残る側（−n）にある壁の、カメラに向いた面までの距離
      const face = -(s + (w.thickness / 2) * MM);
      if (face > 0 && face < SECTION_NEAR_WALL) total += L;
    }
  return +total.toFixed(2);
}

/**
 * 切る位置を見直す（d0 の近く、lo〜hi の中で）。壁に沿って切れず、すぐ奥の壁の面が少ない所。
 * d0 がそのままで良ければ d0 を返す（良い断面は変えない）
 */
export function settleSection(model: BuildingModel, n: { nx: number; nz: number }, d0: number, lo: number, hi: number): number {
  if ((globalThis as { __NO_SECTION_SETTLE?: boolean }).__NO_SECTION_SETTLE) return d0;
  const along = (d: number) => sectionAlongWalls(model, { ...n, d });
  const blank = (d: number) => sectionBlankFace(model, { ...n, d });
  const clear = (d: number) => along(d) === 0 && along(d - 0.05) === 0 && along(d + 0.05) === 0;
  if (along(d0) === 0 && blank(d0) < 1) return d0;
  let best = d0;
  let bestCost = along(d0) > 0 ? Infinity : blank(d0);
  for (let k = 1; k * 0.05 <= Math.max(d0 - lo, hi - d0) + 1e-6; k++)
    for (const sg of [1, -1]) {
      const d = +(d0 + sg * k * 0.05).toFixed(3);
      if (d < lo || d > hi || !clear(d)) continue;
      const cost = blank(d) + 0.5 * Math.abs(d - d0);
      if (cost < bestCost - 1e-6) {
        best = d;
        bestCost = cost;
      }
    }
  return best;
}

/** 主室（家族が集まる部屋）の種類 */
const MAIN_TYPES = new Set(['ldk', 'living', 'dining', 'kitchen']);
/** 見せ場をこれだけ通っていれば、その断面は動かさない（m） */
export const SHOWPIECE_ENOUGH = 1.8;
/** 移す先は、見せ場をこれ以上通ること（m） */
export const SHOWPIECE_WORTH = 2.5;

/**
 * 切断線が見せ場を通る長さ（m）: 主室（いちばん広い主室の 6 割以上の広さのもの）を通る長さ + 吹抜を通る長さの半分。
 * 小さな「リビング」扱いの部屋（多目的室など）だけを通っても見せ場にしない
 */
export function sectionShowpiece(model: BuildingModel, sec: SectionPlane): number {
  const mains = model.floors.flatMap((f) => f.rooms.filter((r) => MAIN_TYPES.has(r.type)));
  const big = Math.max(0, ...mains.map((r) => r.area || 0));
  let L = 0;
  for (const r of mains) if ((r.area || 0) >= big * 0.6) L += cutLength(r.polygon, sec);
  for (const f of model.floors) for (const r of f.rooms) if (r.type === 'void') L += 0.5 * cutLength(r.polygon, sec);
  return +L.toFixed(2);
}

/**
 * 見せ場を通らない断面を、見せ場をいちばん長く通る位置へ移す（lo〜hi の中。壁に沿って切れず、すぐ奥に壁の面が立たない所）。
 * d0 が見せ場を SHOWPIECE_ENOUGH 以上通っていれば d0 のまま。移す先が SHOWPIECE_WORTH に届かなければ d0 のまま
 */
export function showpieceSection(model: BuildingModel, n: { nx: number; nz: number }, d0: number, lo: number, hi: number): number {
  if ((globalThis as { __NO_SECTION_SHOWPIECE?: boolean }).__NO_SECTION_SHOWPIECE) return d0;
  const show = (d: number) => sectionShowpiece(model, { ...n, d });
  if (show(d0) >= SHOWPIECE_ENOUGH) return d0;
  const along = (d: number) => sectionAlongWalls(model, { ...n, d });
  let best = d0;
  let bestScore = -Infinity;
  for (let d = Math.ceil(lo / 0.05) * 0.05; d <= hi + 1e-6; d = +(d + 0.05).toFixed(3)) {
    if (along(d) > 0 || along(d - 0.05) > 0 || along(d + 0.05) > 0) continue;
    const sh = show(d);
    if (sh < SHOWPIECE_WORTH) continue;
    const score = sh - 0.3 * sectionBlankFace(model, { ...n, d }) - 0.05 * Math.abs(d - d0);
    if (score > bestScore + 1e-6) {
      best = d;
      bestScore = score;
    }
  }
  return best;
}

/** 切断線が通る長さ（m）。多角形（mm）と、平面の直線 x·nx + y·nz = d（m） */
function cutLength(poly: { x: number; y: number }[], sec: SectionPlane): number {
  const u = { x: -sec.nz, y: sec.nx };
  const ts: number[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const fa = (a.x * sec.nx + a.y * sec.nz) * MM - sec.d;
    const fb = (b.x * sec.nx + b.y * sec.nz) * MM - sec.d;
    if ((fa < 0) === (fb < 0)) continue;
    const k = fa / (fa - fb);
    ts.push(((a.x + (b.x - a.x) * k) * u.x + (a.y + (b.y - a.y) * k) * u.y) * MM);
  }
  ts.sort((p, q) => p - q);
  let L = 0;
  for (let i = 0; i + 1 < ts.length; i++) {
    const t = (ts[i] + ts[i + 1]) / 2;
    const p = { x: (sec.nx * sec.d + u.x * t) / MM, y: (sec.nz * sec.d + u.y * t) / MM };
    if (pointInPolygon(p, poly)) L += ts[i + 1] - ts[i];
  }
  return L;
}

/** 断面に写る部屋として説明文に出すか（収納・トイレ・機械室のような小部屋は出さない） */
const SHOWN = (r: Room) => isHabitable(r.type) || r.type === 'entrance' || r.type === 'hall' || r.type === 'void';
/** 説明文に出す室名。「ＬＤＫ（リビング側）」「ＬＤＫ（キッチン側）」のような末尾のかっこ書きは落とす（同じ部屋を 2 回書かない） */
const roomWord = (r: Room) => (r.type === 'void' ? '吹抜' : (r.name || '').trim().replace(/[（(][^（()）]*[）)]$/, '').trim());

/** 切断面が階段（立てる形）を通るか（踏板の幅の中を、縁から 0.1m 以上入って） */
export function sectionThroughStair(st: Pick<Stair, 'minX' | 'maxX' | 'minY' | 'maxY'>, sec: SectionPlane): boolean {
  const fs = [
    [st.minX, st.minY],
    [st.maxX, st.minY],
    [st.minX, st.maxY],
    [st.maxX, st.maxY],
  ].map(([x, y]) => x * MM * sec.nx + y * MM * sec.nz - sec.d);
  return Math.min(...fs) < -0.1 && Math.max(...fs) > 0.1;
}

/** 実際に切った部屋（階ごと、通る長さの長い順に 3 つまで。3 階建て以上は 2 つまで） */
export function sectionRooms(model: BuildingModel, sec: SectionPlane): { level: number; names: string[] }[] {
  const out: { level: number; names: string[] }[] = [];
  for (const f of model.floors) {
    let hits = f.rooms
      .filter(SHOWN)
      .map((r) => ({ r, L: cutLength(r.polygon, sec) }))
      .filter((h) => h.L >= 0.9 && roomWord(h.r))
      .sort((a, b) => b.L - a.L);
    // 居室・吹抜を切っている階では、玄関・ホールは書かない（説明文が長くなり、見せたい部屋が埋もれる）
    const main = hits.filter((h) => h.r.type !== 'hall' && h.r.type !== 'entrance');
    if (main.length && !(globalThis as { __NO_SECTION_TEXT_SHORT?: boolean }).__NO_SECTION_TEXT_SHORT) hits = main;
    const names: string[] = [];
    for (const h of hits) {
      const w = roomWord(h.r);
      if (!names.includes(w)) names.push(w);
      // 3 階建て以上は、階ごとに 2 つまで（説明文が長くなりすぎない）
      if (names.length >= (model.floors.length >= 3 ? 2 : 3)) break;
    }
    if (names.length) out.push({ level: f.level, names });
  }
  return out;
}

/** 断面の題と説明文（実際に切った部屋と、階段・吹抜を通るか から組む）。組めなければ null（決まり文のまま） */
export function sectionText(model: BuildingModel, sec: SectionPlane, id: string, stairs: Pick<Stair, 'minX' | 'maxX' | 'minY' | 'maxY'>[]): { title: string; caption: string } | null {
  if ((globalThis as { __NO_SECTION_TEXT?: boolean }).__NO_SECTION_TEXT) return null;
  const rooms = sectionRooms(model, sec);
  if (!rooms.length) return null;
  const stair = stairs.some((s) => sectionThroughStair(s, sec));
  const atrium = rooms.some((r) => r.names.includes('吹抜'));
  // 途中の高さの床（中間のホール・スキップフロア）を切っているときは、それも言う
  const mid = model.floors.flatMap((f) => midLevelsOf(f)).find((m) => sectionThroughStair(midBox(m.polygon), sec));
  const where = rooms.map((r) => `${floorName(r.level)}の${r.names.join('・')}`).join('、');
  const multi = model.floors.length > 1;
  const tail = stair
    ? '天井の高さと、階段でつながる上下の階の関係がわかります。'
    : atrium
      ? '天井の高さと、吹抜でつながる上下の階の関係がわかります。'
      : multi
        ? '天井の高さと、上下の階の重なりがわかります。'
        : '天井の高さと、部屋の奥行きがわかります。';
  const title = id === 'section-2' ? '断面パース（直交方向）' : stair ? '断面パース（階段まわり）' : '断面パース';
  return { title, caption: `${stair ? '階段と、' : ''}${mid ? `途中の高さの${mid.name ?? '床'}、` : ''}${where}を縦に切った断面。${tail}` };
}

/** 断面のカットの題・説明文を、今の切る位置で組み直す（自動の直しで切る位置をずらしたあとにも使う） */
export function retitleSection<T extends { id: string; kind: string; title: string; caption: string; section?: SectionPlane }>(model: BuildingModel, shot: T): T {
  if (shot.kind !== 'section' || !shot.section) return shot;
  const noPlan = !!(globalThis as { __NO_SECTION_STAIR_PLAN?: boolean }).__NO_SECTION_STAIR_PLAN;
  const planned = noPlan ? [] : planStairs(model).stairs.map((p) => p.stair);
  // 以前の振る舞い（__NO_SECTION_SKIP_UNBUILT）では、立てていない階段も図面の形で「階段まわり」にしていた
  const raw = noPlan || (!planned.length && (globalThis as { __NO_SECTION_SKIP_UNBUILT?: boolean }).__NO_SECTION_SKIP_UNBUILT);
  const stairs = raw ? model.floors.flatMap((f) => f.stairs) : planned;
  const t = sectionText(model, shot.section, shot.id, stairs);
  return t ? { ...shot, ...t } : shot;
}
