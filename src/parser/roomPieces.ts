/**
 * 1 つの部屋が 2 つの区画に分かれて読まれた所を、1 室に戻す（どの区画とどの区画かを選ぶだけ。升目の付け替えは assemble.ts）
 *
 *  1. 帖数の書いてある部屋が足りず、戸・開口でつながる名前の無い区画（または帖数の照合で同じ部屋とした区画）を足すと、書いてある帖数に合う:
 *     折れ戸で仕切った洗濯機の並びが「リネン庫（推定）1.8 帖」になり、洗面脱衣ランドリーが 7.3 帖のうち 5.6 帖しか無かった。
 *     袖壁の間が大きく開いた仕事部屋（14 帖）が 9.2 帖と 5.1 帖の「仕事部屋」2 室になり、資料の面積が合わなかった。
 *     足すのは、名前の書いていない区画と、床の上に張り出した「ロフト」の札の区画（間に壁が無いものだけ。ロフトの下も部屋の床で、
 *     図面の帖数はそこまで含めて書いてある）。ロフトの札だけの切り替え: globalThis.__NO_LOFT_PIECE
 *  2. 戸の無い口だけが 1 つある、半帖ほどの名前の無い区画 = その部屋のくぼみ（洗面台・机のニッチ）。
 *
 * 壁・戸はそのまま残す（図面に描いてある折れ戸・袖壁は 3D でも立つ）。切り替え: globalThis.__NO_ROOM_PIECES
 */
import type { Opening, Room, RoomType, Wall } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { connectionAcross, sharedEdges } from './tatamiCheck';

const TATAMI_M2 = 1.62;
const NOT_A_PIECE: RoomType[] = ['toilet', 'bath', 'stairs', 'void', 'garage', 'entrance', 'hall', ...OUTDOOR_TYPES];

export interface RoomPiece {
  keep: Room;
  gone: Room;
  why: 'tatami' | 'nook';
}

/** renamed = 帖数の照合（reconcileTatami）が同じ部屋の名前にした区画の id */
export function findRoomPiece(rooms: Room[], walls: Wall[], openings: Opening[], renamed: Set<string> = new Set()): RoomPiece | null {
  if ((globalThis as { __NO_ROOM_PIECES?: boolean }).__NO_ROOM_PIECES) return null;
  const across = (a: Room, b: Room, tol = 60) => {
    let len = 0;
    let open = 0;
    let wall = false;
    for (const e of sharedEdges(a.polygon, b.polygon, tol)) {
      len += e.len;
      const c = connectionAcross(e, walls, openings);
      open += c.openingLen;
      wall = wall || c.wall;
    }
    return { len, open, wall };
  };
  const off = globalThis as { __NO_LOFT_PIECE?: boolean };
  /** 名前の書いていない区画（用途を推定したもの・仮の名前「室」のもの） */
  const nameless = (o: Room) => !o.labeledTatami && (o.inferred || (o.name === '室' && !off.__NO_LOFT_PIECE));
  const loft = (o: Room) => !o.labeledTatami && !off.__NO_LOFT_PIECE && /ロフト$/.test(o.name);
  // 1. 帖数
  for (const r of rooms) {
    const T = r.labeledTatami;
    if (!T || T < 3 || NOT_A_PIECE.includes(r.type)) continue;
    const got = r.area / TATAMI_M2;
    const lack = T - got;
    // ロフトの下は浅いことが多い（ふとんロフト 1 帖ほど）
    if (lack < Math.max(0.5, T * 0.1)) continue;
    const enough = lack >= Math.max(0.8, T * 0.12);
    let best: { o: Room; err: number; loft: boolean } | null = null;
    for (const o of rooms) {
      // 名前の書いてある部屋は足さない（帖数の照合で同じ部屋としたものは除く）。LDK はキッチン側・リビング側の役割を付けるので、区画のまま
      const same = renamed.has(o.id) && o.name === r.name && r.type !== 'ldk';
      if (o === r || NOT_A_PIECE.includes(o.type) || !(loft(o) || (enough && (same || nameless(o))))) continue;
      // ロフトの縁の線は壁ではないので、2 つの区画の外形が線の分だけ離れている
      const c = across(r, o, loft(o) ? 160 : 60);
      if (c.len < 600 || (loft(o) ? c.wall : c.open < c.len * 0.45)) continue;
      const err = Math.abs(got + o.area / TATAMI_M2 - T);
      // 間に壁の無いロフトの下を、戸の向こうの区画より先に
      if (err <= T * 0.06 && (!best || (loft(o) && !best.loft) || (loft(o) === best.loft && err < best.err))) best = { o, err, loft: loft(o) };
    }
    if (best) return { keep: r, gone: best.o, why: 'tatami' };
  }
  // 2. 戸の無い口だけのくぼみ
  for (const o of rooms) {
    if (!o.inferred || o.labeledTatami || o.area > 1.3 || NOT_A_PIECE.includes(o.type)) continue;
    const links = rooms.filter((r) => r !== o).map((r) => ({ r, c: across(r, o) })).filter((q) => q.c.open > 0);
    if (links.length !== 1) continue;
    const { r, c } = links[0];
    if (NOT_A_PIECE.includes(r.type) || c.open < 450) continue;
    // 口は「開口」（戸の無い所）だけ
    const doorless = sharedEdges(r.polygon, o.polygon).every((e) => connectionAcross(e, walls, openings.filter((p) => p.kind !== 'open')).openingLen === 0);
    if (doorless) return { keep: r, gone: o, why: 'nook' };
  }
  return null;
}
