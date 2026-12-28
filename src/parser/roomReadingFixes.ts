/**
 * 部屋の名前・帖数の読み直し（区画ができたあと、図面の文字だけを根拠に直す）
 *
 *  1. ペットのトイレ: 「ﾄｲﾚ」の文字が猫・ペットの文字（キャットウォーク・猫部屋…）と同じ区画にあれば、人のトイレではない
 *     （ガラス張りの猫部屋が、中の猫のトイレの「ﾄｲﾚ」でトイレになり、3D で LDK から便器が見えていた）。
 *     切り替え: globalThis.__NO_PET_TOILET
 *  2. 「P」1 文字の区画: 室名の無い区画として隣の部屋から推定した名前（玄関の隣 → シューズクローク）より、
 *     キッチン・LDK に接するならパントリー（図面の「ｐ」。玄関→パントリー→キッチンの買い物動線）。
 *     切り替え: globalThis.__NO_LONE_P_PANTRY
 *  3. 1 つの区画に同じ室名と帖数が 2 組（「洋室（4.5帖）」が 2 つ。将来仕切る子供室）: 帖数はその合計
 *     （4.5 帖と比べて「壁を読み落としています」と案内していた）。切り替え: globalThis.__NO_TWIN_LABEL_TATAMI
 *  4. 名前を「・」でつないだ区画（ホール・吹抜）で、後ろの名前の文字が区画の外（壁の上・隣の階段の中）にしか無いものは外す
 *     （階段の中壁の上に書かれた「吹抜」が、壁の升から近い区画としてホールに入っていた）。切り替え: globalThis.__NO_STRAY_NAME_PART
 */
import type { Room, RoomType, Stair } from '../core/types';
import { stairFootprint } from '../core/stairs';
import { pointInPolygon } from '../core/geometry';
import { classifyRoomName, normalizeText, parseAreaLabel } from './labels';

export interface RoomText {
  str: string;
  x: number;
  y: number;
}

const PET = /猫|ネコ|キャット|ペット|犬|ドッグ/;
const TATAMI_M2 = 1.62;

/** 区画の中の文字 */
function textsIn(r: Room, texts: RoomText[]): RoomText[] {
  return texts.filter((t) => pointInPolygon({ x: t.x, y: t.y }, r.polygon));
}

/** 軸平行の 2 多角形が辺を共有する（60mm 以内の同じ線上で 300mm 以上重なる） */
function touches(a: Room, b: Room): boolean {
  const pa = a.polygon;
  const pb = b.polygon;
  for (let i = 0; i < pa.length; i++) {
    const a0 = pa[i];
    const a1 = pa[(i + 1) % pa.length];
    for (let j = 0; j < pb.length; j++) {
      const b0 = pb[j];
      const b1 = pb[(j + 1) % pb.length];
      if (Math.abs(a0.x - a1.x) < 60 && Math.abs(b0.x - b1.x) < 60 && Math.abs(a0.x - b0.x) < 60) {
        if (Math.min(Math.max(a0.y, a1.y), Math.max(b0.y, b1.y)) - Math.max(Math.min(a0.y, a1.y), Math.min(b0.y, b1.y)) > 300) return true;
      } else if (Math.abs(a0.y - a1.y) < 60 && Math.abs(b0.y - b1.y) < 60 && Math.abs(a0.y - b0.y) < 60) {
        if (Math.min(Math.max(a0.x, a1.x), Math.max(b0.x, b1.x)) - Math.max(Math.min(a0.x, a1.x), Math.min(b0.x, b1.x)) > 300) return true;
      }
    }
  }
  return false;
}

/**
 * 名前を「・」でつないだ区画から、文字が区画の外にしか無い後ろの名前を外す（決まり 4）。
 * 階段を隣の部屋から分けたあとにも呼ぶ（分ける前は、階段の上の「吹抜」の文字がホールと同じ区画の中にある）
 */
export function dropStrayNameParts(rooms: Room[], texts: RoomText[]): void {
  for (const r of rooms) if (r.polygon.length >= 3) dropStrayNamePart(r, texts, textsIn(r, texts));
}

/**
 * 部屋の中にある階段（LDK の中の階段など）の「階段」の字が、部屋の名前の後ろに付いたもの（「LDK・階段」）を外す。
 * 階段そのものは別に読めているときだけ。切り替え: globalThis.__NO_STAIR_NAME_PART
 * 「木製スケルトン階段」のような階段の種類も同じ（切り替え: globalThis.__NO_STAIR_KIND_NAME）
 */
export function dropStairNamePart(rooms: Room[], stairs: { minX: number; minY: number; maxX: number; maxY: number }[]): void {
  if ((globalThis as { __NO_STAIR_NAME_PART?: boolean }).__NO_STAIR_NAME_PART) return;
  for (const r of rooms) {
    const parts = r.name.split('・');
    const keep = parts.filter((nm, i) => i === 0 || !((globalThis as { __NO_STAIR_KIND_NAME?: boolean }).__NO_STAIR_KIND_NAME ? /^階段$/ : /階段$/).test(normalizeText(nm)));
    if (r.type === 'stairs' || keep.length === parts.length) continue;
    if (stairs.some((st) => pointInPolygon({ x: (st.minX + st.maxX) / 2, y: (st.minY + st.maxY) / 2 }, r.polygon))) r.name = keep.join('・');
  }
}

/**
 * 名前を推定で付けた区画（図面の文字が割り当たらなかった区画）が、読み取った階段の範囲の中にすっぽり入っていれば、階段の吹抜にする（決まり 5）。
 * 折り返し階段の、下の階から昇ってくる列の上（図面は「吹抜」。入れ子の四角の線で囲まれている）が名前の無い区画になり、
 * キッチンの隣なので「パントリー」と推定していた（階段の吹抜に床が張られていた）。切り替え: globalThis.__NO_STAIR_WELL_VOID
 */
export function voidInsideStairs(rooms: Room[], stairs: { minX: number; minY: number; maxX: number; maxY: number }[]): number {
  if ((globalThis as { __NO_STAIR_WELL_VOID?: boolean }).__NO_STAIR_WELL_VOID) return 0;
  const TOL = 150;
  let n = 0;
  for (const r of rooms) {
    if (!r.inferred || r.polygon.length < 3 || r.type === 'stairs' || r.type === 'void') continue;
    const inside = stairs.some((st) => r.polygon.every((p) => p.x >= st.minX - TOL && p.x <= st.maxX + TOL && p.y >= st.minY - TOL && p.y <= st.maxY + TOL));
    if (!inside) continue;
    // 段のある列そのもの（区画が 1 つの列の 7 割以上を占め、その階段にほかの「階段」の区画が無い）は、吹抜ではなく階段。
    // かね折れ階段の片方の列だけが、手すりの線で分かれて名前の無い区画になっている（切り替え __NO_STAIR_LEG_ROOM）
    const leg = (globalThis as { __NO_STAIR_LEG_ROOM?: boolean }).__NO_STAIR_LEG_ROOM
      ? undefined
      : stairs.find((st) => 'kind' in st && st.kind === 'l' && stairFootprint(st as Stair).some((q) => {
          const xs = r.polygon.map((p) => p.x);
          const ys = r.polygon.map((p) => p.y);
          const w = Math.min(q.maxX, Math.max(...xs)) - Math.max(q.minX, Math.min(...xs));
          const h = Math.min(q.maxY, Math.max(...ys)) - Math.max(q.minY, Math.min(...ys));
          return w > 0 && h > 0 && w * h >= (q.maxX - q.minX) * (q.maxY - q.minY) * 0.7;
        }) && !rooms.some((o) => o.type === 'stairs' && o.labelPos.x > st.minX && o.labelPos.x < st.maxX && o.labelPos.y > st.minY && o.labelPos.y < st.maxY)) as Stair | undefined;
    if (leg) {
      r.name = '階段';
      r.type = 'stairs';
      r.stairDir = leg.goesUp ? 'up' : 'down';
      delete r.inferred;
      n++;
      continue;
    }
    r.name = '吹抜';
    r.type = 'void';
    n++;
  }
  return n;
}

function dropStrayNamePart(r: Room, texts: RoomText[], inside: RoomText[]): void {
  if ((globalThis as { __NO_STRAY_NAME_PART?: boolean }).__NO_STRAY_NAME_PART || !r.name.includes('・')) return;
  const parts = r.name.split('・');
  const norm = (x: string) => normalizeText(x);
  const keep = parts.filter((nm, i) => i === 0 || inside.some((t) => norm(t.str).includes(norm(nm))) || !texts.some((t) => norm(t.str).includes(norm(nm))));
  if (keep.length < parts.length) r.name = keep.join('・');
}

/** 部屋の名前・帖数を図面の文字で直す。rooms を書き換え、注記（警告）の文を返す */
export function fixRoomReadings(rooms: Room[], texts: RoomText[], level: number): string[] {
  const out: string[] = [];
  const g = globalThis as { __NO_PET_TOILET?: boolean; __NO_LONE_P_PANTRY?: boolean; __NO_TWIN_LABEL_TATAMI?: boolean; __NO_STRAY_NAME_PART?: boolean };
  for (const r of rooms) {
    if (r.polygon.length < 3) continue;
    const inside = textsIn(r, texts);
    // 4. 区画の外にしか文字の無い、つないだ名前の後ろの部分
    dropStrayNamePart(r, texts, inside);
    // 1. ペットのトイレ
    if (!g.__NO_PET_TOILET && r.type === 'toilet') {
      const pet = inside.find((t) => PET.test(normalizeText(t.str)) && normalizeText(t.str).length <= 12);
      if (pet) {
        const from = r.name;
        r.name = pet.str.normalize('NFKC').trim();
        r.type = 'other';
        r.inferred = false;
        out.push(`${level}階: 「${from}」の文字は「${r.name}」と同じ区画にあるので、ペット用（人のトイレではない）として読みました。違うときは、方眼で部屋の用途を直してください`);
        continue;
      }
    }
    // 2. 「P」1 文字の区画 → パントリー
    if (!g.__NO_LONE_P_PANTRY && (r.inferred || r.name === '室' || r.name === '収納') && r.area <= 6) {
      const lone = inside.some((t) => normalizeText(t.str) === 'P');
      const kitchenSide: RoomType[] = ['ldk', 'kitchen', 'dining'];
      if (lone && rooms.some((o) => o !== r && kitchenSide.includes(o.type) && touches(r, o))) {
        const from = r.name;
        r.name = 'パントリー';
        r.type = 'storage';
        r.inferred = false;
        out.push(`${level}階: 「P」の文字の区画（${from} と推定していた）は、キッチンに接するのでパントリーとして読みました`);
        continue;
      }
    }
    // 3. 同じ室名と帖数が 2 組
    if (!g.__NO_TWIN_LABEL_TATAMI && r.labeledTatami) {
      const tats = inside.map((t) => parseAreaLabel(t.str)).map((a) => a?.tatami ?? (a?.m2 ? a.m2 / TATAMI_M2 : undefined)).filter((v): v is number => !!v);
      const names = inside.filter((t) => classifyRoomName(t.str) != null);
      const same = names.length >= 2 && names.every((t) => normalizeText(t.str) === normalizeText(names[0].str));
      if (same && tats.length === names.length) {
        const sum = tats.reduce((s, v) => s + v, 0);
        const got = r.area / TATAMI_M2;
        if (Math.abs(sum - got) < Math.abs(r.labeledTatami - got)) {
          out.push(`${level}階 ${r.name}: 壁の無い 1 つの区画に「${r.name}」が ${names.length} つ（${tats.map((v) => `${v}帖`).join('・')}）あるので、合わせて ${Math.round(sum * 10) / 10} 帖の 1 室として読みました（将来仕切る部屋など）`);
          r.labeledTatami = Math.round(sum * 100) / 100;
        }
      }
    }
  }
  return out;
}
