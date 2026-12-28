/**
 * 柱の列から外れて付くサッシ（外付け・半外付けの窓）。
 *
 * 骨組みで描く図面では、窓は柱の芯の上ではなく、外側の面から外へ出して描くことが多い。
 * 柱と柱の間の、芯の上には線が無いので、窓のある所が「何も無い切れ目」になり、部屋が閉じなかった。
 * サッシは、端のそろった平行線 2 本（枠）の間に障子・ガラスの線がある、厚み 4〜22cm の帯。
 * 壁の面・仕上げの線は柱を越えて続くか、芯の両側に同じだけ並ぶので、当たらない。
 */

/** 通り（柱の列）に沿った線。o = 芯からの位置に使う座標、t0〜t1 = 通りの上の区間 */
export interface RowLine {
  o: number;
  t0: number;
  t1: number;
}

/** サッシの区間 t0〜t1 と、帯の位置 o0〜o1 */
export interface Sash {
  t0: number;
  t1: number;
  o0: number;
  o1: number;
}

/**
 * 柱の間が 4.2m より広い、サッシを方立で継いだガラスの面: 端から端まで、サッシが 35cm までのすき間で並ぶときだけ。
 * 返すのは左から順のサッシ（無ければ空）
 */
export function outsetSashRow(lines: readonly RowLine[], o: number, d: number, t0: number, t1: number): Sash[] {
  if (t1 - t0 <= 4200) {
    const one = outsetSash(lines, o, d, t0, t1);
    return one ? [one] : [];
  }
  if (t1 - t0 > 12000) return [];
  const out: Sash[] = [];
  for (let at = t0; t1 - at > 350; ) {
    let next: Sash | null = null;
    // 始まりが今の位置から 35cm までの線を起点に、その線の幅の分だけ見る
    for (const l of lines) {
      if (l.t0 < at - 60 || l.t0 > at + 350 || l.t1 > t1 + 60 || l.t1 - l.t0 < 380 || Math.abs(l.o - o) > d / 2 + 200) continue;
      const s = outsetSash(lines, o, d, Math.max(at, l.t0 - 30), Math.min(t1, l.t1 + 30));
      if (s && (!next || s.t1 - s.t0 > next.t1 - next.t0)) next = s;
    }
    if (!next) return [];
    out.push(next);
    at = next.t1;
  }
  return out;
}

/** 通りの芯 o・壁の厚み d の、柱の間 t0〜t1 にある、芯から外れたサッシの区間と帯の位置。無ければ null */
export function outsetSash(lines: readonly RowLine[], o: number, d: number, t0: number, t1: number): Sash | null {
  if (t1 - t0 < 420 || t1 - t0 > 4200 || (globalThis as { __NO_OUTSET_SASH?: boolean }).__NO_OUTSET_SASH) return null;
  const ins = lines.filter((l) => Math.abs(l.o - o) <= d / 2 + 200 && l.t0 > t0 - 60 && l.t1 < t1 + 60 && l.t1 - l.t0 >= 380);
  let best: Sash | null = null;
  for (const l of ins) {
    // 端のそろった線の束
    const band = ins.filter((m) => Math.abs(m.t0 - l.t0) <= 60 && Math.abs(m.t1 - l.t1) <= 60).sort((p, q) => p.o - q.o);
    const os = band.map((m) => m.o).filter((v, i, a) => !i || v - a[i - 1] >= 5);
    const s0 = Math.max(t0, Math.min(...band.map((m) => m.t0)));
    const s1 = Math.min(t1, Math.max(...band.map((m) => m.t1)));
    // 壁の面の線の切れ端も端がそろうことがあるので、帯の厚みに合う 2 本の組のうち、いちばん厚いもの
    for (const o0 of os)
      for (const o1 of os) {
        if (o1 - o0 < 40 || o1 - o0 > 220) continue;
        // 引違いの障子・ガラスは、左右の半分ずつに分けて描くことがある
        if (!ins.some((m) => m.o > o0 + 3 && m.o < o1 - 3 && m.t1 - m.t0 >= (l.t1 - l.t0) * 0.35 && m.t0 > l.t0 - 60 && m.t1 < l.t1 + 60)) continue;
        // 芯の両側に同じだけ並ぶ線は、壁の下地・仕上げ（芯の上のサッシは、柱の間の線としてもう読めている）
        if (Math.abs((o0 + o1) / 2 - o) < 20 && o1 - o0 <= d + 50) continue;
        if (!best || s1 - s0 > best.t1 - best.t0 + 1 || (s1 - s0 > best.t1 - best.t0 - 1 && o1 - o0 > best.o1 - best.o0)) best = { t0: s0, t1: s1, o0, o1 };
      }
  }
  return best;
}
