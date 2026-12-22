/**
 * 壁沿いの細長いカウンターの記号を読む（造作の洗面カウンター・スタディカウンター）。
 *
 * ARCHITREND の初回プランは、ホールの造作洗面を「奥行 500〜700・長さ 1.2〜3.6m の長方形の中に、ボウル 1 つ
 * （角の丸い四角・楕円と排水口の小さな丸）」で、LDK のスタディカウンターを「同じくらいの帯の前に椅子 1 脚」で描く。
 * 文脈読み（context.ts）は長方形を候補に挙げるが、種類が決まらずに捨てていた:
 *   ホールの洗面カウンター → 1 階に洗面台が 1 つも無い家（11 邸の点検で 4 邸）、
 *   LDK の南壁のスタディカウンター（椅子 1 脚）→ 何も無い壁（椅子 2 脚以上の並びは symbols.ts が読む）。
 *
 * ここでは、種類の付かなかった長方形の候補のうち
 *   - 水まわり・ホール・玄関にあり、中にボウルの形があるもの → 造作の洗面台（washStyle: custom、幅 = 長さ）
 *   - 居室にあり、長手の辺が壁に付き、前に椅子が 1 脚以上あるもの → 造作のカウンター（席の数 = 椅子の数）
 * にする。コンロの輪（円弧 2 つ以上）・中に字のあるもの（「猫ちゃん」など）は、決められないので読まない。
 */
import type { FurnitureItem, Room, RoomType, Vec2 } from '../core/types';
import { distPointSegment, pointInPolygon } from '../core/geometry';

export interface CounterCand {
  id: number;
  cx: number;
  cy: number;
  w: number;
  h: number;
  inner: number;
  arcs?: number;
  roomId: string;
  kind?: string;
}

export interface CounterSeg {
  a: Vec2;
  b: Vec2;
  dashed?: boolean;
  source?: string;
}

/** 洗面カウンターを読む部屋（水まわり・ホール・玄関） */
const WASH_ROOMS: RoomType[] = ['hall', 'washroom', 'toilet', 'entrance'];
/** スタディカウンターを読む部屋（居室） */
const DESK_ROOMS: RoomType[] = ['ldk', 'living', 'dining', 'study', 'kids', 'bedroom', 'japanese'];
/** ホールの机（階段ホールのスタディコーナー）は、洗面のボウルが無く、前に椅子があるとき。`__NO_HALL_DESK` で以前の動き */
const hallDesk = () => !(globalThis as { __NO_HALL_DESK?: boolean }).__NO_HALL_DESK;

export interface CounterResult {
  items: FurnitureItem[];
  trace: string[];
}

/**
 * @param cands 文脈読みの長方形の候補（種類の付いたものは使わない）
 * @param segs 図面の線（ボウルの形を数える）
 * @param texts 図面の文字（中に字のある長方形は読まない）
 * @param chairs 椅子の位置（形で読めた椅子・椅子らしい小さな四角）
 * @param existing すでに読めている家具（同じ場所・同じ部屋の洗面台があれば足さない）
 */
export function readCounterSymbols(cands: CounterCand[], segs: CounterSeg[], texts: { str: string; x: number; y: number }[], rooms: Room[], chairs: Vec2[], existing: FurnitureItem[], level: number): CounterResult {
  const items: FurnitureItem[] = [];
  const trace: string[] = [];
  // `__NO_COUNTER_SYMBOLS` で以前の動き（読まない）
  if ((globalThis as { __NO_COUNTER_SYMBOLS?: boolean }).__NO_COUNTER_SYMBOLS) return { items, trace };
  let seq = 0;
  const used: CounterCand[] = [];
  const box = (c: CounterCand) => ({
    minX: c.cx - c.w / 2,
    maxX: c.cx + c.w / 2,
    minY: c.cy - c.h / 2,
    maxY: c.cy + c.h / 2,
  });
  for (const c of cands) {
    if (c.kind) continue;
    const L = Math.max(c.w, c.h);
    const S = Math.min(c.w, c.h);
    if (L < 1200 || L > 3800 || S < 500 || S > 730) continue;
    const room = rooms.find((r) => r.id === c.roomId) ?? rooms.find((r) => pointInPolygon({ x: c.cx, y: c.cy }, r.polygon));
    if (!room) continue;
    const b = box(c);
    // 同じ長方形の二重の線（外形と内側の線）
    if (used.some((u) => Math.abs(u.cx - c.cx) < 60 && Math.abs(u.cy - c.cy) < 60 && Math.abs(Math.max(u.w, u.h) - L) < 120)) continue;
    // 中に字がある（「猫ちゃん」「ベンチ」など）→ 何の台か字が決める。ここでは読まない
    // 洗面・手洗い・カウンター・机の字は、台そのものの名前（読む根拠）。`__NO_COUNTER_WORDS` で以前の動き（字があれば読まない）
    const ownWord = (str: string) => !(globalThis as { __NO_COUNTER_WORDS?: boolean }).__NO_COUNTER_WORDS && /洗面|手洗|カウンター|スタディ|デスク|机/.test(str.normalize('NFKC'));
    if (texts.some((t) => t.x > b.minX && t.x < b.maxX && t.y > b.minY && t.y < b.maxY && !/^[\d,.\s]+$/.test(t.str) && !ownWord(t.str))) continue;
    // すでに読めた家具が上にある
    if (existing.some((it) => it.x > b.minX - 120 && it.x < b.maxX + 120 && it.y > b.minY - 120 && it.y < b.maxY + 120 && it.kind !== 'plant' && it.kind !== 'chair')) continue;
    const longX = c.w >= c.h;
    const edgeDist = (p: Vec2) => {
      let d = Infinity;
      for (let i = 0; i < room.polygon.length; i++) d = Math.min(d, distPointSegment(p, room.polygon[i], room.polygon[(i + 1) % room.polygon.length]));
      return d;
    };
    const sideA = longX ? { x: c.cx, y: b.minY } : { x: b.minX, y: c.cy };
    const sideB = longX ? { x: c.cx, y: b.maxY } : { x: b.maxX, y: c.cy };
    const dA = edgeDist(sideA);
    const dB = edgeDist(sideB);
    // 長手の辺が壁（部屋の輪郭）に付いている（壁の半分の厚み＋ 120 以内）
    if (Math.min(dA, dB) > 200) continue;
    const backIsA = dA <= dB;
    const back = backIsA ? sideA : sideB;
    const front = backIsA ? sideB : sideA;
    const inward = {
      x: Math.sign(front.x - back.x),
      y: Math.sign(front.y - back.y),
    };
    const along = { x: inward.y, y: -inward.x };
    const rot = Math.round(((Math.atan2(along.y, along.x) * 180) / Math.PI + 360) % 360);
    // 中の線: 短い線（丸い角・排水口の丸）の数
    const inside = (p: Vec2) => p.x > b.minX + 15 && p.x < b.maxX - 15 && p.y > b.minY + 15 && p.y < b.maxY - 15;
    const innerSegs = segs.filter((sg) => !sg.dashed && sg.source !== 'fill' && inside(sg.a) && inside(sg.b));
    const shortN = innerSegs.filter((sg) => Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y) < 60).length;
    // ボウル: 中に、奥行の 45〜90%・長さ 300〜800 の閉じた形（小さな長方形の候補か、短い線の集まり）
    const bowlRect = cands.some((o) => {
      if (o === c) return false;
      const ob = box(o);
      if (ob.minX < b.minX - 10 || ob.maxX > b.maxX + 10 || ob.minY < b.minY - 10 || ob.maxY > b.maxY + 10) return false;
      const oS = Math.min(o.w, o.h);
      const oL = Math.max(o.w, o.h);
      return oL >= 300 && oL <= 800 && oS >= S * 0.45 && oS <= S * 0.95;
    });
    // 丸いボウル: 中の線のうち、閉じた輪（角の丸い四角・楕円。どの端点も 2 本以上の線につながる）で、
    // 長さ 250〜800・幅が奥行の 4 割以上のもの。戸の開きの弧（開いた線）・椅子の座面（はみ出す）は数えない
    const roundBowl = shortN >= 8 && closedLoops(innerSegs).some((lp) => lp.L >= 250 && lp.L <= 800 && lp.S >= S * 0.4 && lp.short >= 4);
    const arcs = c.arcs ?? 0;
    if (WASH_ROOMS.includes(room.type)) {
      const isWash = (bowlRect || roundBowl) && arcs < 2 && c.inner <= 260;
      // ボウルの無いホールの台は、前に椅子があれば机（下の決まり）
      if (!isWash && !(hallDesk() && room.type === 'hall' && !bowlRect && !roundBowl)) continue;
      // 同じ部屋にもう洗面台がある
      if (isWash && [...existing, ...items].some((it) => it.kind === 'washstand' && it.roomId === room.id)) continue;
      if (isWash) {
        // 同じ奥行で長手に続く台（ボウルの脇の作業台を別の長方形で描いたもの）は、ひと続きのカウンター。`__NO_COUNTER_JOIN` で以前の動き
        let lo = -L / 2;
        let hi = L / 2;
        if (!(globalThis as { __NO_COUNTER_JOIN?: boolean }).__NO_COUNTER_JOIN) {
          for (const o of cands) {
            if (o === c || o.kind || o.roomId !== c.roomId) continue;
            const oS = longX ? o.h : o.w;
            const oL = longX ? o.w : o.h;
            if (Math.abs(oS - S) > 60 || Math.abs(longX ? o.cy - c.cy : o.cx - c.cx) > 60 || oL < 250 || oL > 1500) continue;
            const t = longX ? o.cx - c.cx : o.cy - c.cy;
            if (Math.abs(t - oL / 2 - hi) <= 60) hi = t + oL / 2;
            else if (Math.abs(t + oL / 2 - lo) <= 60) lo = t - oL / 2;
            else continue;
            used.push(o);
          }
        }
        const shift = (lo + hi) / 2;
        const bx = back.x + (longX ? shift : 0);
        const by = back.y + (longX ? 0 : shift);
        items.push({
          id: `pw${level}_${++seq}`,
          kind: 'washstand',
          washStyle: 'custom',
          x: Math.round(bx),
          y: Math.round(by),
          rot,
          roomId: room.id,
          w: +(Math.min(3600, hi - lo) / 1000).toFixed(2),
        });
        used.push(c);
        trace.push(`${level}F ${room.name}: 壁沿いの長方形 ${Math.round(S)}×${Math.round(L)}（中にボウル ${bowlRect ? '四角' : `丸い線 ${shortN}`}）→ 造作の洗面台`);
        continue;
      }
    }
    if (DESK_ROOMS.includes(room.type) || (hallDesk() && (room.type === 'hall' || room.type === 'other'))) {
      // シンク・コンロの形がある台はキッチン（ここでは読まない）。机の下に入れた椅子の線は数えない（手前 4 割は見ない）
      const backHalf = (p: Vec2) => (p.x - back.x) * inward.x + (p.y - back.y) * inward.y < S * 0.6;
      const sinkN = innerSegs.filter((sg) => backHalf(sg.a) && backHalf(sg.b) && Math.hypot(sg.b.x - sg.a.x, sg.b.y - sg.a.y) < 60).length;
      if (bowlRect || sinkN >= 8 || arcs >= 1 || c.inner > 60) continue;
      const inFront = (p: Vec2) => {
        const u = (p.x - c.cx) * along.x + (p.y - c.cy) * along.y;
        const v = (p.x - front.x) * inward.x + (p.y - front.y) * inward.y;
        return Math.abs(u) <= L / 2 && v >= -250 && v <= 600;
      };
      const seats = chairs.filter(inFront);
      // 同じ椅子を二重に数えない（形の椅子と四角の候補が同じ所）
      const uniq: Vec2[] = [];
      for (const p of seats) if (!uniq.some((q) => Math.hypot(q.x - p.x, q.y - p.y) < 300)) uniq.push(p);
      if (!uniq.length) continue;
      items.push({
        id: `pw${level}_${++seq}`,
        kind: 'builtin',
        variant: 'counter',
        x: Math.round(back.x),
        y: Math.round(back.y),
        rot,
        roomId: room.id,
        w: +(L / 1000).toFixed(2),
        d: +(S / 1000).toFixed(2),
        seats: Math.min(8, Math.floor(L / 550), uniq.length),
      });
      used.push(c);
      trace.push(`${level}F ${room.name}: 壁沿いの長方形 ${Math.round(S)}×${Math.round(L)}・前に椅子 ${uniq.length} 脚 → 造作のカウンター`);
    }
  }
  return { items, trace };
}

/** 線の集まりのうち、輪（角の丸い四角・楕円）になっているものの外形と、短い線（60 未満）の数 */
function closedLoops(segs: CounterSeg[]): { L: number; S: number; short: number }[] {
  const key = (p: Vec2) => `${Math.round(p.x / 4)},${Math.round(p.y / 4)}`;
  const at = new Map<string, number[]>();
  segs.forEach((sg, i) => {
    for (const p of [sg.a, sg.b]) {
      const k = key(p);
      const l = at.get(k) ?? [];
      l.push(i);
      at.set(k, l);
    }
  });
  const seen = new Uint8Array(segs.length);
  const out: { L: number; S: number; short: number }[] = [];
  for (let i = 0; i < segs.length; i++) {
    if (seen[i]) continue;
    const comp: number[] = [];
    const stack = [i];
    seen[i] = 1;
    while (stack.length) {
      const j = stack.pop()!;
      comp.push(j);
      for (const p of [segs[j].a, segs[j].b])
        for (const k of at.get(key(p)) ?? [])
          if (!seen[k]) {
            seen[k] = 1;
            stack.push(k);
          }
    }
    if (comp.length < 4) continue;
    const xs = comp.flatMap((j) => [segs[j].a.x, segs[j].b.x]);
    const ys = comp.flatMap((j) => [segs[j].a.y, segs[j].b.y]);
    const x0 = Math.min(...xs);
    const y0 = Math.min(...ys);
    const w = Math.max(...xs) - x0;
    const h = Math.max(...ys) - y0;
    // 輪になっている: 外形の 4 辺のどれにも、縁のそば（短い方の 15%）を辺に沿って走る線が、辺の長さの 55% 以上ある。
    // 角の丸い四角・楕円は 4 辺とも長く沿い、戸の開きの扇形の弧は 2 辺でかすかに触れるだけ
    // （丸い角を階段状の細かい線で描く図面は、継ぎ目に行き止まりの線が多いので、端点のつながりでは見ない）
    const m = Math.min(w, h) * 0.15 + 5;
    const rel = comp.map((j) => ({
      a: { x: segs[j].a.x - x0, y: segs[j].a.y - y0 },
      b: { x: segs[j].b.x - x0, y: segs[j].b.y - y0 },
    }));
    /** 縁のそばの線（両端とも帯の中）の、辺の向きへの長さの合計（重なりは数え過ぎるので辺の長さで頭打ち） */
    const cover = (near: (q: Vec2) => boolean, along: (q: Vec2) => number) => rel.filter((sg) => near(sg.a) && near(sg.b)).reduce((t, sg) => t + Math.abs(along(sg.b) - along(sg.a)), 0);
    const ring =
      cover(
        (q) => q.x < m,
        (q) => q.y,
      ) >=
        h * 0.55 &&
      cover(
        (q) => q.x > w - m,
        (q) => q.y,
      ) >=
        h * 0.55 &&
      cover(
        (q) => q.y < m,
        (q) => q.x,
      ) >=
        w * 0.55 &&
      cover(
        (q) => q.y > h - m,
        (q) => q.x,
      ) >=
        w * 0.55;
    if (!ring) continue;
    out.push({
      L: Math.max(w, h),
      S: Math.min(w, h),
      short: comp.filter((j) => Math.hypot(segs[j].b.x - segs[j].a.x, segs[j].b.y - segs[j].a.y) < 60).length,
    });
  }
  return out;
}

/**
 * 壁沿いの小さなコンロ台（ミニキッチン）: 奥行 550〜720・長さ 1.2〜2.7m の長方形の中に、コンロの輪が 2 つ以上。
 * ホール・物入（給湯室）・その他の部屋のもの（LDK のキッチンは文脈読みが読む）。2 世帯の上の階の住戸・事務所の給湯室で、
 * コンロと流しの台が読まれず、何も無い壁になっていた。
 * `__NO_KITCHENETTE` で以前の動き（読まない）
 */
export function readKitchenettes(cands: CounterCand[], sinks: Vec2[], rooms: Room[], existing: FurnitureItem[], level: number): CounterResult {
  const items: FurnitureItem[] = [];
  const trace: string[] = [];
  if ((globalThis as { __NO_KITCHENETTE?: boolean }).__NO_KITCHENETTE) return { items, trace };
  let seq = 0;
  for (const c of cands) {
    if (c.kind || (c.arcs ?? 0) < 2) continue;
    const L = Math.max(c.w, c.h);
    const S = Math.min(c.w, c.h);
    if (L < 1200 || L > 2700 || S < 550 || S > 720) continue;
    const room = rooms.find((r) => r.id === c.roomId);
    if (!room || !['hall', 'storage', 'other'].includes(room.type)) continue;
    if ([...existing, ...items].some((it) => it.kind === 'kitchen' && Math.hypot(it.x - c.cx, it.y - c.cy) < 2600)) continue;
    const longX = c.w >= c.h;
    const edgeDist = (p: Vec2) => {
      let d = Infinity;
      for (let i = 0; i < room.polygon.length; i++) d = Math.min(d, distPointSegment(p, room.polygon[i], room.polygon[(i + 1) % room.polygon.length]));
      return d;
    };
    const sideA = longX ? { x: c.cx, y: c.cy - c.h / 2 } : { x: c.cx - c.w / 2, y: c.cy };
    const sideB = longX ? { x: c.cx, y: c.cy + c.h / 2 } : { x: c.cx + c.w / 2, y: c.cy };
    const dA = edgeDist(sideA);
    const dB = edgeDist(sideB);
    if (Math.min(dA, dB) > 200) continue;
    const back = dA <= dB ? sideA : sideB;
    const front = dA <= dB ? sideB : sideA;
    const inward = {
      x: Math.sign(front.x - back.x),
      y: Math.sign(front.y - back.y),
    };
    const along = { x: inward.y, y: -inward.x };
    const rot = Math.round(((Math.atan2(along.y, along.x) * 180) / Math.PI + 360) % 360);
    // 流しの記号のある側の反対がコンロ
    const sink = sinks.find((p) => Math.abs(p.x - c.cx) <= c.w / 2 + 60 && Math.abs(p.y - c.cy) <= c.h / 2 + 60);
    const sinkU = sink ? (sink.x - c.cx) * along.x + (sink.y - c.cy) * along.y : 0;
    const stoveSide: 'left' | 'right' = sinkU > 0 ? 'left' : 'right';
    items.push({
      id: `pk${level}_${++seq}`,
      kind: 'kitchen',
      kitchenType: 'wall',
      x: Math.round(back.x),
      y: Math.round(back.y),
      rot,
      roomId: room.id,
      len: +Math.max(2.3, (L + 300) / 1000).toFixed(2),
      ...((globalThis as { __NO_DRAWN_KITCHEN?: boolean }).__NO_DRAWN_KITCHEN ? {} : { drawnLen: +(L / 1000).toFixed(2) }),
      stoveSide,
      fridge: 'none',
      hood: false,
    });
    trace.push(`${level}F ${room.name}: 壁沿いの長方形 ${Math.round(S)}×${Math.round(L)}（コンロの輪 ${c.arcs}）→ 壁付けのミニキッチン`);
  }
  return { items, trace };
}
