/**
 * 斜めの壁に沿った直階段（チケット 46）。
 *
 * 階段の読み（assemble.ts）は縦横の段の線だけを見るので、敷地なりに斜めに振れた階段は、「階段」の部屋だけが読めて 3D に立たなかった。
 * 図面の根拠: 「階段」の部屋の中に、同じ向き・同じ間隔（170〜330mm）の段の線が 6 本以上並び、近くに UP / DN の字がある。
 * 読んだ階段は、傾きを戻した四角（軸平行）と傾きの角度（Stair.tilt）で持つ。踊り場・曲がりの付く斜めの階段は、段の並びの所だけを直階段にする。
 */
import type { Floor, Room, Stair, Vec2 } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { translateFloor } from '../core/floorAlign';
import { mergeAxisLines, type AxLine, type LineSeg } from './lineSofas';

export interface TiltedStairResult {
  stairs: Stair[];
  trace: string[];
}

/** 同じ間隔で並ぶ段の線（いちばん長い並び） */
export function treadLadder(lines: AxLine[]): { c0: number; c1: number; n: number; pitch: number; a: number; b: number } | null {
  const ls = lines.filter((l) => l.b - l.a >= 550 && l.b - l.a <= 1600).sort((p, q) => p.c - q.c);
  let best: { c0: number; c1: number; n: number; pitch: number; a: number; b: number } | null = null;
  for (let i = 0; i < ls.length; i++) {
    for (let j = i + 1; j < ls.length; j++) {
      const pitch = ls[j].c - ls[i].c;
      if (pitch < 170) continue;
      if (pitch > 330) break;
      const over = (p: AxLine, q: AxLine) => Math.min(p.b, q.b) - Math.max(p.a, q.a) >= 0.7 * Math.min(p.b - p.a, q.b - q.a);
      if (!over(ls[i], ls[j])) continue;
      const run = [ls[i], ls[j]];
      for (let k = j + 1; k < ls.length; k++) {
        const last = run[run.length - 1];
        const d = ls[k].c - last.c;
        if (d > pitch + 25) break;
        if (Math.abs(d - pitch) <= 25 && over(last, ls[k])) run.push(ls[k]);
      }
      if (best && run.length <= best.n) continue;
      const med = (v: number[]) => v.sort((p, q) => p - q)[Math.floor(v.length / 2)];
      best = { c0: run[0].c, c1: run[run.length - 1].c, n: run.length, pitch: (run[run.length - 1].c - run[0].c) / (run.length - 1), a: med(run.map((l) => l.a)), b: med(run.map((l) => l.b)) };
    }
  }
  return best && best.n >= 6 ? best : null;
}

export function readTiltedStairs(segs: LineSeg[], rooms: Room[], texts: { str: string; x: number; y: number }[], have: Stair[], level: number): TiltedStairResult {
  const trace: string[] = [];
  const stairs: Stair[] = [];
  // `__NO_TILTED_STAIR` で以前の動き（読まない）
  if ((globalThis as { __NO_TILTED_STAIR?: boolean }).__NO_TILTED_STAIR) return { stairs, trace };
  for (const room of rooms) {
    if (room.type !== 'stairs') continue;
    const xs = room.polygon.map((p) => p.x);
    const ys = room.polygon.map((p) => p.y);
    const bb = { minX: Math.min(...xs) - 150, maxX: Math.max(...xs) + 150, minY: Math.min(...ys) - 150, maxY: Math.max(...ys) + 150 };
    if (have.some((s) => pointInPolygon({ x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 }, room.polygon))) continue;
    const mine = segs.filter((s) => !s.dashed && s.source !== 'fill' && [s.a, s.b].every((p) => p.x >= bb.minX && p.x <= bb.maxX && p.y >= bb.minY && p.y <= bb.maxY) && pointInPolygon({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 }, room.polygon));
    // 傾き: 部屋の中の線の向き（90 度で割った余り）で、長さの合計がいちばん多いもの
    const votes = new Map<number, number>();
    const angleOf = (s: LineSeg) => {
      const d = ((Math.atan2(s.b.y - s.a.y, s.b.x - s.a.x) * 180) / Math.PI + 360) % 90;
      return d > 45 ? d - 90 : d;
    };
    for (const s of mine) {
      const L = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y);
      if (L < 250) continue;
      const k = Math.round(angleOf(s));
      votes.set(k, (votes.get(k) ?? 0) + L);
    }
    const top = [...votes].sort((p, q) => q[1] - p[1])[0];
    if (!top || Math.abs(top[0]) < 3) continue;
    const near = mine.filter((s) => Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) >= 250 && Math.abs(angleOf(s) - top[0]) < 1.6);
    const total = near.reduce((t, s) => t + Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y), 0);
    const tilt = near.reduce((t, s) => t + angleOf(s) * Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y), 0) / total;
    const r = (tilt * Math.PI) / 180;
    const back = (p: Vec2): Vec2 => ({ x: p.x * Math.cos(r) + p.y * Math.sin(r), y: -p.x * Math.sin(r) + p.y * Math.cos(r) });
    const fwd = (p: Vec2): Vec2 => ({ x: p.x * Math.cos(r) - p.y * Math.sin(r), y: p.x * Math.sin(r) + p.y * Math.cos(r) });
    // 傾きを戻した線の、わずかなずれ（PDF の丸め）はならす
    const turned = mine.map((s) => {
      const a = back(s.a);
      const b = back(s.b);
      const flat = Math.abs(a.y - b.y) <= 6 ? { a: { x: a.x, y: (a.y + b.y) / 2 }, b: { x: b.x, y: (a.y + b.y) / 2 } } : Math.abs(a.x - b.x) <= 6 ? { a: { x: (a.x + b.x) / 2, y: a.y }, b: { x: (a.x + b.x) / 2, y: b.y } } : { a, b };
      return { ...s, ...flat };
    });
    const { h, v } = mergeAxisLines(turned, 25);
    const lh = treadLadder(h);
    const lv = treadLadder(v);
    const vertical = (lh?.n ?? 0) >= (lv?.n ?? 0); // 昇る向きが（傾きを戻した図で）縦
    const ladder = vertical ? lh : lv;
    if (!ladder) continue;
    const rect = vertical ? { minX: ladder.a, maxX: ladder.b, minY: ladder.c0, maxY: ladder.c1 } : { minX: ladder.c0, maxX: ladder.c1, minY: ladder.a, maxY: ladder.b };
    // UP = 昇り口・DN = 降り口のそばの字（部屋から 1.5m 以内。段の並びの端に近いほう）
    const word = texts
      .map((t) => ({ t, up: /^(UP|上|昇)$/i.test(t.str.normalize('NFKC').trim()), dn: /^(DN|DOWN|下|降)$/i.test(t.str.normalize('NFKC').trim()), p: back(t) }))
      .filter((w) => (w.up || w.dn) && w.p.x > rect.minX - 1500 && w.p.x < rect.maxX + 1500 && w.p.y > rect.minY - 1800 && w.p.y < rect.maxY + 1800)
      .map((w) => {
        const at = vertical ? w.p.y : w.p.x;
        return { ...w, end: Math.abs(at - ladder.c0) < Math.abs(at - ladder.c1) ? 0 : 1, d: Math.min(Math.abs(at - ladder.c0), Math.abs(at - ladder.c1)) };
      })
      .sort((p, q) => p.d - q.d)[0];
    if (!word) {
      trace.push(`${level}F ${room.name}: 斜めの段の線 ${ladder.n} 本はあるが、UP / DN の字が無いので読まない`);
      continue;
    }
    const c = fwd({ x: (rect.minX + rect.maxX) / 2, y: (rect.minY + rect.maxY) / 2 });
    const W = (rect.maxX - rect.minX) / 2;
    const H = (rect.maxY - rect.minY) / 2;
    stairs.push({
      id: `F${level}-T${stairs.length + 1}`,
      minX: Math.round(c.x - W),
      maxX: Math.round(c.x + W),
      minY: Math.round(c.y - H),
      maxY: Math.round(c.y + H),
      kind: 'straight',
      entry: vertical ? (word.end ? 's' : 'n') : word.end ? 'e' : 'w',
      goesUp: word.up,
      treadPitch: Math.round(ladder.pitch * 10) / 10,
      tilt: Math.round(tilt * 10) / 10,
    });
    trace.push(`${level}F ${room.name}: ${tilt.toFixed(1)} 度振れた段の線 ${ladder.n} 本（間隔 ${Math.round(ladder.pitch)}）→ 斜めの直階段`);
  }
  return { stairs, trace };
}

/**
 * 上下階の図に同じ斜めの階段（傾き・幅・段の間隔・長さが同じで、下が UP・上が DN）があれば、下の階を動かして重ねる。
 * 斜めの階段は 1 本の同じ物なので、壁の重なり（似た平行な壁が何本もある）より確かな根拠。戻り値は動かした下の階の階数と量
 */
export function alignByTiltedStairs(floors: Floor[]): { level: number; d: Vec2 } | null {
  if ((globalThis as { __NO_TILTED_STAIR_ALIGN?: boolean }).__NO_TILTED_STAIR_ALIGN) return null;
  const mid = (s: Stair) => ({ x: (s.minX + s.maxX) / 2, y: (s.minY + s.maxY) / 2 });
  for (const lo of floors) {
    // 地下の図だけ: 地上の階どうしは、面積表・部屋・窓など別の根拠で決めている（floorAlignEvidence.ts）
    if (lo.level >= 1) continue;
    const up = floors.find((f) => f.level === lo.level + 1);
    for (const a of lo.stairs.filter((s) => s.tilt && s.goesUp)) {
      const b = up?.stairs.filter((s) => s.tilt && !s.goesUp && Math.abs(s.tilt - a.tilt!) < 1.5 && Math.abs(s.maxX - s.minX - a.maxX + a.minX) < 60 && Math.abs(s.maxY - s.minY - a.maxY + a.minY) < 60);
      if (b?.length !== 1) continue;
      const d = { x: Math.round(mid(b[0]).x - mid(a).x), y: Math.round(mid(b[0]).y - mid(a).y) };
      if (Math.hypot(d.x, d.y) < 50 || Math.hypot(d.x, d.y) > 3000) continue;
      for (const f of floors) if (f.level <= lo.level) translateFloor(f, d);
      return { level: lo.level, d };
    }
  }
  return null;
}
