/**
 * 庭・中庭に立つ独立壁（両側とも外の壁）と、その窓の決まり。
 *
 * 目的: 「中庭に光を落とすために、外に立てた壁に窓をあける」設計を、3D でも日照でも窓として扱う。
 *  - 独立壁はふつう目隠しの高さ（1.8 m）で止めるが、窓・開口がそれより上まであるときは、窓の上端より上まで壁を立ち上げる
 *    （以前は壁が 1.8 m で切れて、窓の枠とガラスだけが壁の上に飛び出していた）
 *  - 窓は「ガラス入り」（壁の芯に FIX のガラス。カーテン・水切りは付けない）か「素通し」（穴だけ）を選べる
 *  - どちらも日が通る（ガラスは影を落とさず、日当たりの計算の光線も通す。枠は止める）
 */
import { pointInPolygon } from './geometry';
import type { Floor, Opening, Wall } from './types';

/** 独立壁の既定の天端（地面から m）: 目隠しの塀の高さ */
export const FENCE_TOP_M = 1.8;
/** 窓・開口の上に残す壁（m） */
export const FENCE_HEAD_MARGIN_M = 0.3;
/** 立ち上げた壁が階の天端までこれ未満なら、階の天端まで届かせる（m） */
export const FENCE_STOREY_SNAP_M = 0.6;

/**
 * 独立壁の天端（m）。fl = その階の床の高さ（m。窓の腰高は床から測る）。
 * 窓が無ければ 1.8 m。あれば「いちばん高い窓の上端 ＋ 0.3 m」と 1.8 m の高い方。
 * 窓 = 種類「窓」と、腰高のある「開口」（素通しの窓）。戸・門（床からの開口）は数えない: 塀の出入り口は、
 * これまでどおり塀の高さのままの切れ目にする（門のまわりだけ壁が高くならないように）
 * storeyTop = その階の壁の天端（m）。立ち上げた壁がそこまであと少し（0.6 m 未満）なら、階の天端まで届かせる:
 * 上の階の下に立つ壁で、壁と上の階の間に細いすき間だけ残るのを避ける。階の天端より上へは出さない
 * （切り替え: globalThis.__NO_FENCE_WINDOW_TOP = true で以前の 1.8 m 固定）
 */
export function fenceTopM(fl: number, ops: Pick<Opening, 'kind' | 'sill' | 'height'>[], storeyTop?: number): number {
  let top = FENCE_TOP_M;
  if ((globalThis as { __NO_FENCE_WINDOW_TOP?: boolean }).__NO_FENCE_WINDOW_TOP) return top;
  for (const o of ops) {
    if (o.kind === 'window' || (o.kind === 'open' && o.sill > 0)) top = Math.max(top, fl + (o.sill + o.height) / 1000 + FENCE_HEAD_MARGIN_M);
  }
  if (top > FENCE_TOP_M && storeyTop != null && storeyTop > FENCE_TOP_M && top > storeyTop - FENCE_STOREY_SNAP_M) top = storeyTop;
  return top;
}

/**
 * 家の外に立つ壁か（3D の道具で庭・中庭に足した壁）: 外壁ではなく、壁の中ほどの両側とも建物の外形の外。
 * 外形が無い階（読み取り前）は false
 */
export function isGardenWall(f: Pick<Floor, 'outline'>, w: Pick<Wall, 'a' | 'b' | 'thickness' | 'exterior'>): boolean {
  if (w.exterior) return false;
  const loops = f.outline.filter((l) => l.length >= 3);
  if (!loops.length) return false;
  const dx = w.b.x - w.a.x;
  const dy = w.b.y - w.a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return false;
  const nx = -dy / len;
  const ny = dx / len;
  const off = w.thickness / 2 + 80;
  // 壁に沿って 3 か所（1/4・中ほど・3/4）の両側を見る: どこも外形の外なら家の外の壁
  for (const t of [0.25, 0.5, 0.75]) {
    const mx = w.a.x + dx * t;
    const my = w.a.y + dy * t;
    for (const sg of [1, -1]) {
      const p = { x: mx + nx * off * sg, y: my + ny * off * sg };
      if (loops.some((l) => pointInPolygon(p, l))) return false;
    }
  }
  return true;
}

/** 独立壁の窓がガラス入りか（素通し = 種類「開口」） */
export function gardenOpeningGlazed(op: Pick<Opening, 'kind'>): boolean {
  return op.kind === 'window';
}

/**
 * 独立壁の窓を「ガラス入り／素通し」に切り替える。位置・腰高・高さはそのまま。
 *  - ガラス入り: 種類「窓」。壁の芯に FIX のガラスだけ（interior。カーテン・水切りを付けない）
 *  - 素通し: 種類「開口」（穴だけ。枠もガラスも無い）
 */
export function setGardenOpeningGlazed(op: Opening, glazed: boolean): void {
  if (glazed) {
    op.kind = 'window';
    op.interior = true;
    op.sash = 'fix';
  } else {
    op.kind = 'open';
    delete op.interior;
    delete op.sash;
    delete op.windowStyle;
    delete op.heightFrom;
  }
}
