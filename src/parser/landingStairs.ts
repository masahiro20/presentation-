/**
 * 踊り場で折り返す階段の、昇り始めの列だけが「短い直階段」に読まれたものを直す。
 *
 * 下の階の図に、階段室の幅いっぱいの数段（切断線は無い）と、その先の踊り場（段の線の無い床）が描かれ、
 * 上の階の図に、折り返して戻ってくる半分の幅の列が描かれている階段がある。
 * 下の階は 1 列の直階段なので、上がり切るまでの段（13 段以上）を数段ぶんの長さに詰めて、踏面が 88mm になっていた。
 *
 * 図面の根拠がそろうときだけ、踊り場まで含めた折り返し階段にする（どれか 1 つでも欠ければ何もしない）:
 *  - 下の階: 段の線の間隔（踏面）が読めていて、長さがその整数倍。その段数では蹴上 230 でも階高の 6 割に届かない
 *  - 下の階: 列の先に、同じ「階段」の部屋の床が 700〜1,500 続く（踊り場）
 *  - 上の階: 同じ辺が降り口の列が、幅の半分・片側に寄って、同じ端（踊り場の縁）から始まっている
 * 途中の床の高さ（中二階）までは持てないので、直したことと、確かめてほしいことを知らせに出す。
 * 元の動きに戻す切り替え: globalThis.__NO_LANDING_FOLD
 */
import type { Floor, Stair } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { MAX_RISER, stairFrame } from '../core/stairs';

export function foldAtLanding(floors: Floor[], warnings?: string[]): number {
  if ((globalThis as { __NO_LANDING_FOLD?: boolean }).__NO_LANDING_FOLD) return 0;
  let done = 0;
  for (let i = 0; i + 1 < floors.length; i++) {
    const rise = floors[i].height || 2900;
    for (const lo of floors[i].stairs) {
      if (!lo.goesUp || lo.kind !== 'straight' || lo.steps || !lo.treadPitch || lo.treadPitch < 180 || lo.treadPitch > 300) continue;
      const F = stairFrame(lo);
      const k = F.Ls / lo.treadPitch;
      const drawn = Math.round(k);
      if (drawn < 2 || Math.abs(k - drawn) > 0.15 || F.Lt < 1500 || F.Lt > 2800 || (drawn + 1) * MAX_RISER >= rise * 0.6) continue;
      const at = (s: number, t: number) => ({ x: F.o.x + F.u.x * s + F.r.x * t, y: F.o.y + F.u.y * s + F.r.y * t });
      // 列の先の、同じ「階段」の部屋の床（踊り場）の奥行。幅の 3 か所とも続いていること
      const room = floors[i].rooms.find((r) => r.type === 'stairs' && pointInPolygon(at(F.Ls / 2, F.Lt / 2), r.polygon));
      if (!room) continue;
      const depth = Math.min(
        ...[0.2, 0.5, 0.8].map((v) => {
          let d = 0;
          while (d <= 1600 && pointInPolygon(at(F.Ls + d + 1, F.Lt * v), room.polygon)) d += 1;
          return d;
        }),
      );
      if (depth < 700 || depth > 1500) continue;
      // 上の階の、戻ってくる列: 位置を昇り口からの s・右向きの t に直して見る
      const local = (st: Stair) => {
        const ps = [
          { x: st.minX, y: st.minY },
          { x: st.maxX, y: st.maxY },
        ].map((p) => ({ s: (p.x - F.o.x) * F.u.x + (p.y - F.o.y) * F.u.y, t: (p.x - F.o.x) * F.r.x + (p.y - F.o.y) * F.r.y }));
        return { s0: Math.min(ps[0].s, ps[1].s), s1: Math.max(ps[0].s, ps[1].s), t0: Math.min(ps[0].t, ps[1].t), t1: Math.max(ps[0].t, ps[1].t) };
      };
      const back = floors[i + 1].stairs
        .filter((u) => !u.goesUp && u.entry === lo.entry)
        .map((u) => ({ u, ...local(u) }))
        .find((b) => {
          const w = b.t1 - b.t0;
          const side = Math.abs(b.t0) <= 200 !== Math.abs(b.t1 - F.Lt) <= 200;
          return side && w >= 600 && w <= F.Lt * 0.65 && Math.abs(b.s1 - F.Ls) <= 300 && b.s0 <= F.Ls * 0.5;
        });
      if (!back) continue;
      // 戻る列が右側なら、右へ折り返す
      const turn: 'left' | 'right' = Math.abs(back.t1 - F.Lt) <= 200 ? 'right' : 'left';
      const over = -back.s0;
      const land = Math.round(depth);
      if (lo.entry === 'w') lo.maxX += land;
      else if (lo.entry === 'e') lo.minX -= land;
      else if (lo.entry === 'n') lo.maxY += land;
      else lo.minY -= land;
      lo.kind = 'u';
      lo.turn = turn;
      if (over >= 300) lo.overrun = Math.abs(Math.round(over / 455) * 455 - over) <= 100 ? Math.round(over / 455) * 455 : Math.round(over);
      // 段数: 昇り始めの列（図面の線の数）＋踊り場＋戻る列（長さ ÷ 踏面の間隔）＋上がり切りの 1 段
      const n = drawn + 1 + Math.round((F.Ls + (lo.overrun ?? 0)) / lo.treadPitch) + 1;
      if (rise / n <= MAX_RISER && n <= 22) lo.steps = n;
      back.u.turn = turn;
      // 上の階の側は、踊り場から戻る列の端まで（下の階の階段の範囲＋伸びた分）を同じ階段の範囲にする
      const reach = { minX: lo.minX, minY: lo.minY, maxX: lo.maxX, maxY: lo.maxY };
      const e = lo.overrun ?? 0;
      if (lo.entry === 'w') reach.minX -= e;
      else if (lo.entry === 'e') reach.maxX += e;
      else if (lo.entry === 'n') reach.minY -= e;
      else reach.maxY += e;
      Object.assign(back.u, reach, { kind: 'u' });
      done++;
      (globalThis as { __stairTrace?: string[] }).__stairTrace?.push(`${floors[i].level}F 踊り場で折り返す階段: 昇り始め ${drawn} 段＋踊り場 ${land}mm＋戻る列 ${Math.round(F.Ls + (lo.overrun ?? 0))}mm turn=${turn} steps=${lo.steps ?? '-'}`);
      warnings?.push(
        `${floors[i].level}階: 階段は、図の ${drawn} 段（踏面 ${Math.round(lo.treadPitch)}mm）の先が踊り場で、${floors[i + 1].level}階の図の半分の幅の列へ折り返す形に読みました（${lo.steps ? `約 ${lo.steps} 段・` : ''}${drawn} 段だけでは${floors[i + 1].level}階まで届かないため）。途中に高さの違う床（中二階）があるときは形が違います。方眼の「階段」で段数と着く位置を確かめてください`,
      );
    }
  }
  return done;
}
