/**
 * 設備の点数の読み（parser/fixtureScore.ts）を、これまでの読みに合わせる（チケット 52）。
 *  - 同じ所に同じ種類がもう読めていれば、そのまま（大きさ・向きの細かい読みは前の読みのほうが詳しい）
 *  - 読めていなければ足す。便器・浴槽で、前の読みが別の所にあれば置き直す（1 部屋に 1 つなので、点の高いほうが正しい）
 *  - 同じ線の上に 2 種類を読んだ物（洗濯機の四角を洗面台、流しの台をソファ）は、点数の読みに譲る
 * 決め手が無い物は置かず、「要確認」に出す。
 */
import type { FurnitureItem, Room, Vec2 } from '../core/types';
import { pointInPolygon, polygonArea } from '../core/geometry';
import { findStoves, readKitchenParts, scoreBasins, scoreBaths, scoreToilets, scoreWashers, inOvalRow, type Hit, type KitchenRead, type Strip } from './fixtureScore';
import { onBasinCounter, basinAnyRoom, basinInAnyRoom, bowlOverWasher, isStool, plainTub, smallSink } from './fixtureMore';
import { classifyRoomName } from './labels';
import { withoutGlowRings, type ShapeArc, type ShapeSeg } from './fixtureShapes';

export interface FixtureResult {
  items: FurnitureItem[];
  notes: { text: string; x: number; y: number; roomId?: string }[];
  trace: string[];
}
type G = { __NO_CROSS_DASH?: boolean; __NO_OVAL_ROW?: boolean; __NO_UNNAMED_WET?: boolean; __NO_KITCHEN_REPLACE?: boolean; __NO_UNNAMED_KITCHEN?: boolean; __NO_WASHER_TWIN?: boolean; __NO_HATCH_BOX?: boolean; __NO_BASIN_COUNTER?: boolean; __NO_SCORE_TOILET?: boolean; __NO_SCORE_BATH?: boolean; __NO_SCORE_WASHER?: boolean; __NO_SCORE_BASIN?: boolean; __NO_SCORE_KITCHEN?: boolean };

const rotOf = (inward: Vec2) => Math.round((((Math.atan2(-inward.x, inward.y) * 180) / Math.PI) % 360) + 360) % 360;
const axes = (rot: number) => {
  const r = (rot * Math.PI) / 180;
  return { a: { x: Math.cos(r), y: Math.sin(r) }, n: { x: -Math.sin(r), y: Math.cos(r) } };
};
/** 家具の占める範囲の中心（背の中央から奥行の半分だけ部屋側） */
const centre = (it: FurnitureItem, depth: number): Vec2 => {
  const { n } = axes(it.rot);
  return { x: it.x + (n.x * depth) / 2, y: it.y + (n.y * depth) / 2 };
};
const d2 = (p: Vec2, q: Vec2) => Math.hypot(p.x - q.x, p.y - q.y);
/** まとまりの大きさ（長い方の半分）以内で重なるか */
const near = (h: Hit, p: Vec2, pad = 0) => d2(h.c, p) <= Math.max(h.along, h.depth) / 2 + pad;
/** 点の高い順に、重なるものを除いて残す */
function pick(hits: Hit[], min: number, max: number, taken: Hit[] = []): Hit[] {
  const out: Hit[] = [];
  for (const h of hits) {
    if (h.score < min || out.length >= max) break;
    if ([...out, ...taken].some((o) => d2(o.c, h.c) < (Math.max(o.along, o.depth) + Math.min(h.along, h.depth)) / 2)) continue;
    out.push(h);
  }
  return out;
}
/** 室名が無い・何の部屋か分からない区画（便器があれば便所） */
const PLAIN_ROOM = /^(通路|廊下|ホール|物入|収納|部屋|その他)?$/;
const KITCHEN_ROOM: Room['type'][] = ['ldk', 'kitchen', 'dining', 'living'];

export function readFixtures(segs: ShapeSeg[], arcs0: ShapeArc[], rooms: Room[], texts: { str: string; x: number; y: number }[], items: FurnitureItem[], level: number, inStair: (p: Vec2) => boolean = () => false, traced = false, isName: (str: string) => boolean = (str) => classifyRoomName(str) != null): FixtureResult {
  const g = globalThis as G;
  const arcs = withoutGlowRings(arcs0);
  // 画像から起こした線は輪郭が切れ切れなので、少し足りない点でも採る
  const slack = traced ? 1.2 : 0;
  const notes: FixtureResult['notes'] = [];
  const trace: string[] = [];
  let out = [...items];
  let seq = 0;
  const id = () => `pf${level}_${++seq}`;
  const say = (r: Room, t: string) => trace.push(`${level}F ${r.name}: ${t}`);
  const put = (room: Room, h: Hit, extra: Partial<FurnitureItem> = {}) => out.push({ id: id(), kind: h.kind, x: Math.round(h.at.x), y: Math.round(h.at.y), rot: rotOf(h.inward), roomId: room.id, ...extra });
  const claimed: Hit[] = [];
  const outdoor = (r: Room) => ['balcony', 'terrace', 'porch', 'void', 'garage', 'stairs'].includes(r.type);

  /** 図面に室名の文字がある部屋（無ければ、いまの名前は推定） */
  const written = new Set(rooms.filter((r) => texts.some((t) => isName(t.str) && pointInPolygon(t, r.polygon))));
  /** ユニットバスの大きさの字（「1.0坪」「1616」） */
  const unitBathText = (r: Room) => texts.some((t) => /^(0\.75|1\.0|1\.25|1\.5)坪(用|タイプ)?$|^(1216|1316|1416|1616|1618|1620|1624)(サイズ|タイプ)?$/.test(t.str.normalize('NFKC').replace(/\s/g, '')) && pointInPolygon(t, r.polygon));

  for (const room of rooms) {
    if (outdoor(room)) continue;
    const nm = room.name.normalize('NFKC');
    const area = Math.abs(polygonArea(room.polygon)) / 1e6;
    // --- 便器 ---
    if (!g.__NO_SCORE_TOILET && area <= 16) {
      const named = room.type === 'toilet' || /トイレ|便所|WC/i.test(nm);
      const plain = !named && area >= 0.7 && area <= 3.4 && PLAIN_ROOM.test(nm) && ['hall', 'other', 'storage'].includes(room.type);
      if (named || plain) {
        const [h] = scoreToilets(room, segs, arcs, traced);
        // 名前の無い小部屋は、形だけで満点に近いとき（名前の点 −1 を含めて 5.4 以上）
        // 室名の文字が無い 2.6㎡ までの小部屋なら、ほかの記号（配線・コンセント）が輪郭に重なって欠けていても採る。奥行の足りない物は便器ではない
        const bare = plain && !g.__NO_UNNAMED_WET && !written.has(room);
        const wcOk = !bare || (h && h.depth >= 600);
        if (h && wcOk && !inStair(h.c) && h.score >= (named ? 6.9 : bare && area <= 2.6 ? 4.6 : 5.4) - slack) {
          claimed.push(h);
          const mine = out.filter((it) => it.kind === 'toilet' && (it.roomId === room.id || pointInPolygon(it, room.polygon)));
          if (!mine.some((it) => near(h, centre(it, 700), 150))) {
            out = out.filter((it) => !mine.includes(it));
            put(room, h);
            say(room, `便器 点${h.score.toFixed(1)} ${h.why}${mine.length ? '（前の読みを置き直し）' : ''}`);
          }
          if (plain) {
            say(room, `便器があるので「${room.name}」を便所に`);
            room.name = 'トイレ';
            room.type = 'toilet';
          }
        }
      }
    }
    // 室名の文字が無い 2.2〜5.5㎡ の区画に浴槽の形がある（または、ユニットバスの大きさの字と浴槽の四角がある）→ 浴室
    if (!g.__NO_UNNAMED_WET && room.type !== 'bath' && room.type !== 'toilet' && !written.has(room) && area >= 2.2 && area <= 5.5) {
      const [h] = scoreBaths(room, segs, arcs, traced);
      if (h && !inStair(h.c) && h.score >= (unitBathText(room) ? 3 : 5)) {
        say(room, `浴槽の形があるので「${room.name}」を浴室に（点${h.score.toFixed(1)} ${h.why}）`);
        room.name = '浴室';
        room.type = 'bath';
        out = out.filter((it) => it.roomId !== room.id);
        claimed.push(h);
        put(room, h, { len: +Math.min(1.8, Math.max(1.2, (h.along + 100) / 1000)).toFixed(2) });
      }
    }
    // --- 浴槽 ---
    if (!g.__NO_SCORE_BATH && (room.type === 'bath' || /UB|浴室|バスルーム/i.test(nm)) && area <= 12) {
      const [h] = scoreBaths(room, segs, arcs, traced);
      const noTub = !out.some((it) => it.kind === 'bath' && (it.roomId === room.id || pointInPolygon(it, room.polygon)));
      if (h && (h.score >= 6.9 - slack || (noTub && plainTub(h)))) {
        claimed.push(h);
        const mine = out.filter((it) => it.kind === 'bath' && it.roomId === room.id);
        if (!mine.some((it) => near(h, centre(it, 700)) && Math.abs(Math.cos(((it.rot - rotOf(h.inward)) * Math.PI) / 180)) > 0.7 && d2(h.c, centre(it, 700)) < 450)) {
          out = out.filter((it) => !mine.includes(it));
          put(room, h, { len: +Math.min(1.8, Math.max(1.2, (h.along + 100) / 1000)).toFixed(2) });
          say(room, `浴槽 点${h.score.toFixed(1)} ${h.why}${mine.length ? '（前の読みを置き直し）' : ''}`);
        }
      }
    }
  }

  // --- キッチン ---
  const zones: { room: Room; c: Vec2; r: number }[] = [];
  for (const room of rooms) {
    if (outdoor(room)) continue;
    for (const s of findStoves(room, segs, arcs)) zones.push({ room, c: s.c, r: 700 });
    // 室名の文字が無い広い部屋（電気図など）: コンロと流しが同じ台にそろっていれば台所のある部屋
    const bare = !g.__NO_UNNAMED_KITCHEN && !written.has(room) && !KITCHEN_ROOM.includes(room.type) && room.type !== 'bath' && Math.abs(polygonArea(room.polygon)) / 1e6 >= 6;
    if (g.__NO_SCORE_KITCHEN || (!bare && !KITCHEN_ROOM.includes(room.type))) continue;
    const parts = readKitchenParts(room, segs, arcs).filter((k) => {
      if (k.stoveStrip) return true;
      if (!k.sink || !k.sinkStrip) return false;
      // コンロの記号が無いとき: 流しの形がはっきりしているか、台所のある室名（LDK・DK・キッチン）で、島の奥行の台の中にある
      const D = k.sinkStrip.c1 - k.sinkStrip.c0;
      return k.sink.score >= 3.3 || (/D?K|キッチン|台所/i.test(room.name.normalize('NFKC')) && k.sink.score >= 2.2 && D >= 780 && D <= 1150);
    });
    parts.sort((p, q) => (q.sink?.score ?? 0) + (q.stoveStrip ? 3 : 0) - (p.sink?.score ?? 0) - (p.stoveStrip ? 3 : 0));
    const k = parts[0];
    if (!k) continue;
    if (bare) {
      if (!k.stoveStrip || !k.sinkStrip || !k.sink || k.sink.score < 4.5 || !sameStrip(k.stoveStrip, k.sinkStrip)) continue;
      const big = Math.abs(polygonArea(room.polygon)) / 1e6 >= 14;
      say(room, `コンロと流しの台があるので「${room.name}」を${big ? 'LDK' : 'キッチン'}に`);
      room.name = big ? 'LDK' : 'キッチン';
      room.type = big ? 'ldk' : 'kitchen';
    }
    const it = kitchenOf(k, id, traced);
    if (!it) continue;
    const mine = out.filter((o) => o.kind === 'kitchen' && o.roomId === room.id);
    // 読めているキッチンはそのまま。ただし、コンロと流しが同じ台にあるのに、並びの向きが台と直角の物は置き直す
    const turned = mine.length === 1 && k.stoveStrip && k.sinkStrip && sameStrip(k.stoveStrip, k.sinkStrip) && Math.abs(Math.cos(((mine[0].rot - it.rot) * Math.PI) / 180)) < 0.3;
    // 読めているキッチンの近く（台の中心から 1.6m）にコンロも流しも無く、はっきりした流しが台の上にほかにある → 読み違い（ソファの背・小さな流し）
    const partsAt = [k.stove?.c, k.sink && k.frame.back({ x: (k.sink.minX + k.sink.maxX) / 2, y: (k.sink.minY + k.sink.maxY) / 2 })].filter((p): p is Vec2 => !!p);
    const lost = !g.__NO_KITCHEN_REPLACE && mine.length === 1 && !!k.sinkStrip && (k.sink?.score ?? 0) >= 3.3 && !partsAt.some((p) => [centre(mine[0], 650), centre(mine[0], ((mine[0].d ?? 0.65) as number) * 2000)].some((c) => d2(c, p) < 1600));
    if (lost) say(room, `流し・コンロから離れたキッチンを置き直し`);
    if (mine.length && !turned && !lost) continue;
    // ほかの部屋にキッチンが読めていて、ここは室名に台所が無く、コンロも無い → 流しだけでは決めない
    if (!k.stoveStrip && !/D?K|キッチン|台所/i.test(room.name.normalize('NFKC')) && out.some((o) => o.kind === 'kitchen')) continue;
    out = out.filter((o) => !mine.includes(o));
    // 台・コンロの上に載る、ソファ・机・収納などの読み違い
    const strips = [k.stoveStrip, k.sinkStrip].filter((s): s is Strip => !!s);
    const onTop = (o: FurnitureItem) => {
      if (!['sofa', 'desk', 'builtin', 'cabinet', 'washstand', 'coffeeTable', 'lowTable', 'dining', 'bed', 'tv', 'cupboard'].includes(o.kind)) return false;
      const p = k.frame.to(centre(o, 500));
      return strips.some((s) => {
        const [u, v] = s.vertical ? [p.y, p.x] : [p.x, p.y];
        return v > s.c0 - 80 && v < s.c1 + 80 && u > s.a - 50 && u < s.b + 50;
      });
    };
    for (const o of out.filter(onTop)) say(room, `キッチンの台の上の ${o.kind} を外す`);
    out = out.filter((o) => !onTop(o));
    out.push({ ...it, roomId: room.id });
    say(room, `キッチン ${it.kitchenType} コンロ${k.stove ? k.stove.n : 0} 流し${k.sink ? k.sink.score.toFixed(1) : '-'}${turned ? '（向きを台に合わせて置き直し）' : ''}`);
    if (!k.stoveStrip) notes.push({ text: `${room.name}のキッチンは、流しのある台だけから読みました（コンロの記号が無いので、型・向きは要確認）`, x: Math.round(it.x), y: Math.round(it.y), roomId: room.id });
  }

  // --- 洗濯機・洗面 ---
  /** 室名の無い、浴室と壁 1 枚で接する 2〜7㎡ の部屋（脱衣室・ランドリー。設備図・電気図には室名が無い） */
  const besideBath = (r: Room): boolean => {
    const area = Math.abs(polygonArea(r.polygon)) / 1e6;
    if (written.has(r) || r.type === 'toilet' || area < 2 || area > 7) return false;
    const box = (q: Room) => { const [xs, ys] = [q.polygon.map((p) => p.x), q.polygon.map((p) => p.y)]; return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]; };
    const a = box(r);
    return rooms.some((o) => {
      if (o.type !== 'bath') return false;
      const b = box(o);
      const [ox, oy] = [Math.min(a[1], b[1]) - Math.max(a[0], b[0]), Math.min(a[3], b[3]) - Math.max(a[2], b[2])];
      return Math.min(ox, oy) > -250 && Math.max(ox, oy) > 700;
    });
  };
  /** 洗面を置く。70cm 以上の台があれば、その長さの造作の台 */
  const putBasin = (room: Room, h: Hit) => {
    const wide = h.top && h.top[1] - h.top[0] >= 700 && h.top[1] - h.top[0] <= 2600 ? h.top : null;
    const { a } = axes(rotOf(h.inward));
    const off = wide ? (wide[0] + wide[1]) / 2 : 0;
    put(room, { ...h, at: { x: h.at.x + a.x * off, y: h.at.y + a.y * off } }, wide ? { w: +((wide[1] - wide[0]) / 1000).toFixed(2), washStyle: 'custom', bowls: [+(-off / 1000).toFixed(2)] } : { w: +Math.max(0.5, (h.along + 60) / 1000).toFixed(2) });
  };
  const sinksNear = (p: Vec2) => zones.some((z) => d2(z.c, p) < 1900);
  for (const room of rooms) {
    // 階段の脇・吹抜・LDK と呼ばれている区画の手洗い（台とボウルの形がそろっているものだけ）
    if (!g.__NO_SCORE_BASIN && basinAnyRoom(room)) {
      const hs = scoreBasins(room, segs, arcs).filter((h) => !inStair(h.c) && basinInAnyRoom(h, room, out, zones.map((z) => z.c)));
      for (const h of pick(hs, 5, 2, claimed)) {
        if (inOvalRow(h, segs, arcs) || out.some((it) => near(h, centre(it, 550), 250) || (it.kind === 'washstand' && covers(it, h.c)))) continue;
        putBasin(room, h);
        claimed.push(h);
        say(room, `洗面 点${h.score.toFixed(1)} ${h.why}（部屋の名前によらず、台とボウルの形から）`);
      }
    }
    if (outdoor(room) || room.type === 'bath' || KITCHEN_ROOM.includes(room.type)) continue;
    let washers: Hit[] = [];
    if (!g.__NO_SCORE_WASHER) {
      washers = pick(scoreWashers(room, segs, arcs, texts, besideBath(room)).filter((h) => !inStair(h.c)), 6.5, 3, claimed);
      // 洗濯機と乾燥機: 同じ大きさの四角が壁ぎわに 2 つ並ぶ（破線・手描きで×印が切れていて、1 つずつでは点が足りない）
      if (!g.__NO_WASHER_TWIN && LAUNDRY_ROOM.test(room.name.normalize('NFKC'))) {
        // 台の中に 2 つ並んだ洗面ボウルではない
        const bowls = scoreBasins(room, segs, arcs).filter(bowlOverWasher);
        // ×印の四角がもう読めている部屋では、丸みの多い形（戸の開き）は組にしない。手描きの図では四角の線も揺れて丸みに数えられるので、×印が無ければ見る
        const marked = !g.__NO_CROSS_DASH && washers.some((h) => h.cross);
        const all = scoreWashers(room, segs, arcs, texts).filter((h) => (h.cross || !bowls.some((b) => d2(b.c, h.c) < 200)) && !inStair(h.c) && h.score >= 5.2 && Math.max(h.along, h.depth) >= 580 && (!marked || h.cross || (h.curve ?? 0) <= 0.2));
        const twin = (p: Hit, q: Hit) => {
          const L = Math.max(p.along, p.depth);
          const dx = Math.abs(p.c.x - q.c.x);
          const dy = Math.abs(p.c.y - q.c.y);
          return Math.abs(L - Math.max(q.along, q.depth)) < L * 0.12 && Math.min(dx, dy) < 120 && Math.max(dx, dy) > L * 0.95 && Math.max(dx, dy) < L * 1.5;
        };
        const readAt = (h: Hit) => out.find((it) => it.kind === 'washer' && near(h, centre(it, 700), -100));
        const free = (h: Hit) => ![...claimed, ...washers].some((o) => d2(o.c, h.c) < Math.max(o.along, o.depth) * 0.8);
        for (const p of all) {
          const q = all.find((o) => o !== p && twin(p, o) && (washers.includes(o) || readAt(o) || (p.score >= 5.9 && o.score >= 5.9)));
          if (!q) continue;
          for (const h of [p, q]) if (free(h)) washers.push(h);
        }
      }
      // 1m 以上の洗面カウンターの上の、×印も字も無い四角は、流し・ボウル
      washers = washers.filter((h) => !onBasinCounter(h, room, out));
      claimed.push(...washers);
      // ×印の四角が読めた部屋の、大きさだけで当てた洗濯機（戸の開き・点検口の四角）
      const cross = washers.filter((h) => h.cross);
      if (cross.length && !g.__NO_CROSS_DASH) {
        const stray = out.filter((it) => it.kind === 'washer' && it.id.startsWith('pc') && it.roomId === room.id && !washers.some((h) => near(h, centre(it, 700), 100)));
        for (const _ of stray) say(room, `×印の四角がほかにあるので、大きさだけで当てた洗濯機を外す`);
        out = out.filter((it) => !stray.includes(it));
      }
      for (const h of washers) {
        // 同じ四角を洗面台・便器と読んだもの
        const wrong = out.filter((it) => (it.kind === 'washstand' || it.kind === 'toilet') && it.roomId === room.id && near(h, centre(it, 550), -120));
        for (const w of wrong) say(room, `洗濯機の四角と同じ所の ${w.kind} を外す`);
        out = out.filter((it) => !wrong.includes(it));
        if (out.some((it) => (it.kind === 'washer' || it.kind === 'fridge') && near(h, centre(it, 700), 100))) continue;
        put(room, h, { w: +Math.min(0.85, Math.max(0.55, h.along / 1000)).toFixed(2) });
        say(room, `洗濯機 点${h.score.toFixed(1)} ${h.why}`);
      }
      // 四角の中の字が換気の機械・分電盤などの「洗濯機」
      out = out.filter((it) => {
        if (it.kind !== 'washer' || it.roomId !== room.id) return true;
        const c = centre(it, 700);
        const w = texts.filter((t) => d2(t, c) < 420).map((t) => t.str.normalize('NFKC'));
        if (!g.__NO_HATCH_BOX && !w.some((t) => /洗濯|乾燥/.test(t)) && (w.some((t) => /点検口/.test(t)) || hatchFrame(segs, c) || scoreWashers(room, segs, arcs, texts).some((h) => d2(h.c, c) < 250 && hatchFrame(segs, h.c)))) {
          say(room, `点検口の四角は洗濯機ではない`);
          return false;
        }
        if (!w.some((t) => /換気|熱交/.test(t)) || w.some((t) => /洗濯|乾燥/.test(t))) return true;
        say(room, `「${w.join('・')}」の四角は洗濯機ではない`);
        return false;
      });
    }
    if (g.__NO_SCORE_BASIN) continue;
    const hs = scoreBasins(room, segs, arcs).filter((h) => !inStair(h.c) && (!sinksNear(h.c) || smallSink(h, room)));
    const nm = room.name.normalize('NFKC');
    const crossed = scoreWashers(room, segs, arcs, texts).filter((w) => w.cross);
    const laundryOnly = /ランドリ|脱衣|洗濯/.test(nm) && !/洗面/.test(nm);
    // 決め手のある洗面ボウルと同じ所の、×印の無い「洗濯機」（輪郭の大きさだけで当てたもの）
    for (const h of pick(hs, 7.4, 2, claimed)) {
      const sure = bowlOverWasher(h) && !crossed.some((w) => d2(w.c, h.c) < 350);
      if (h.score < 7.9 && !sure) continue;
      const wrong = out.filter((it) => it.kind === 'washer' && (sure || it.id.startsWith('pc')) && it.roomId === room.id && near(h, centre(it, 600)));
      for (const w of wrong) say(room, `洗面ボウルと同じ所の ${w.kind} を外す`);
      out = out.filter((it) => !wrong.includes(it));
    }
    for (const h of pick(hs, g.__NO_BASIN_COUNTER ? 5.9 : 5.2, 2, claimed)) {
      // 室名が水まわりでなくても（ホールの手洗い・玄関の化粧台）、台の中のボウル・壁に付いた化粧台の形がそろっていれば採る
      const counter = !g.__NO_BASIN_COUNTER && !!h.firm && (h.shape ?? 0) >= 5.2 && ((!!h.top && h.top[1] - h.top[0] >= 700) || !!h.unit) && ['hall', 'entrance', 'storage', 'other', 'washroom'].includes(room.type);
      // 床の高さの札（楕円の中の「+716」「FL±0」）は化粧台ではない
      if (counter && h.score < 6.9 && texts.some((t) => d2(t, h.c) < 200 && /^(FL)?[+±\-−]\s?\d{1,4}$|^CH[=:]?\d/i.test(t.str.normalize('NFKC').trim()))) continue;
      const sk = smallSink(h, room);
      if (!sk && ((h.score < (h.firm ? 6.9 : 5.9) && !counter) || h.along < (counter ? 330 : 380))) continue;
      if (isStool(h, room)) continue;
      // 同じ楕円が 3 つ以上並ぶ置物はボウルではない
      if (!g.__NO_OVAL_ROW && inOvalRow(h, segs, arcs)) continue;
      // 四角だけの物は、70cm 以上の台の中にあるときだけ
      if (!h.firm && !(h.top && h.top[1] - h.top[0] >= 750)) continue;
      const wet = (it: FurnitureItem) => (it.kind === 'washstand' || it.kind === 'washer' || it.kind === 'toilet' || it.kind === 'kitchen' || it.kind === 'fridge') && (near(h, centre(it, 550), 250) || (it.kind === 'washstand' && covers(it, h.c)));
      if (out.some(wet)) continue;
      if (!h.firm && laundryOnly) {
        notes.push({ text: `${room.name}の台の中の四角（${Math.round(h.along)}×${Math.round(h.depth)}）は、流しか物を置く所か図面だけでは決まらないので、何も置いていません（要確認）`, x: Math.round(h.c.x), y: Math.round(h.c.y), roomId: room.id });
        continue;
      }
      putBasin(room, h);
      claimed.push(h);
      say(room, `洗面 点${h.score.toFixed(1)} ${h.why}`);
    }
  }
  return { items: out, notes, trace };
}

/** 点検口: 実線の四角の外に、2〜8cm 離れて同じ中心の枠がもう 1 つある（大きさ 42〜70cm） */
function hatchFrame(segs: ShapeSeg[], c: Vec2): boolean {
  const near4 = (r0: number, r1: number) => {
    // 中心からの 4 方向それぞれに、中心を挟んで直交する線がある距離
    const hit: number[][] = [[], [], [], []];
    for (const s of segs) {
      if (s.dashed || s.source === 'fill') continue;
      const h = Math.abs(s.a.y - s.b.y) < 5;
      const v = Math.abs(s.a.x - s.b.x) < 5;
      if (h === v) continue;
      const [lo, hi, o] = h ? [Math.min(s.a.x, s.b.x) - c.x, Math.max(s.a.x, s.b.x) - c.x, s.a.y - c.y] : [Math.min(s.a.y, s.b.y) - c.y, Math.max(s.a.y, s.b.y) - c.y, s.a.x - c.x];
      if (Math.abs(o) < r0 || Math.abs(o) > r1 || lo > -r0 * 0.7 || hi < r0 * 0.7 || hi - lo > r1 * 2.4) continue;
      hit[(h ? 0 : 2) + (o > 0 ? 1 : 0)].push(Math.abs(o));
    }
    return hit;
  };
  const hit = near4(150, 380);
  return hit.every((d) => d.some((p) => d.some((q) => q - p >= 20 && q - p <= 85)));
}
const LAUNDRY_ROOM = /ランドリ|洗濯|脱衣|家事|洗面/;

function covers(it: FurnitureItem, p: Vec2): boolean {
  const { a, n } = axes(it.rot);
  const u = (p.x - it.x) * a.x + (p.y - it.y) * a.y;
  const v = (p.x - it.x) * n.x + (p.y - it.y) * n.y;
  return Math.abs(u) <= ((it.w ?? 0.9) * 1000) / 2 + 80 && v >= -150 && v <= 800;
}
const sameStrip = (p: Strip, q: Strip) => p.vertical === q.vertical && Math.abs(p.c0 - q.c0) < 60 && Math.abs(p.c1 - q.c1) < 60 && p.a < q.b && q.a < p.b;

/** コンロ・流しの台から、キッチンの型と位置 */
function kitchenOf(k: KitchenRead, id: () => string, traced = false): FurnitureItem | null {
  const f = k.frame;
  const dirOf = (v: Vec2) => {
    const o = f.back({ x: 0, y: 0 });
    const p = f.back(v);
    return { x: p.x - o.x, y: p.y - o.y };
  };
  /** 台 s を、背 = back の側（−1: 小さい座標の側、1: 大きい側）で置く。返す right(u) は、台の中心から見て並びの右向きか */
  const lay = (s: Strip, back: -1 | 1) => {
    const inward = s.vertical ? { x: -back, y: 0 } : { x: 0, y: -back };
    const along = { x: inward.y, y: -inward.x };
    const mid = (s.a + s.b) / 2;
    return { rot: rotOf(dirOf(inward)), inward, sg: s.vertical ? along.y : along.x, mid, pt: (c: number, u: number) => f.back(s.vertical ? { x: c, y: u } : { x: u, y: c }) };
  };
  const st = k.stove ? f.to(k.stove.c) : null;
  const sk = k.sink ? { x: (k.sink.minX + k.sink.maxX) / 2, y: (k.sink.minY + k.sink.maxY) / 2 } : null;
  const lenOf = (s: Strip) => +Math.min(3.6, Math.max(1.5, (s.b - s.a) / 1000)).toFixed(2);
  const u = (s: Strip, p: Vec2) => (s.vertical ? p.y : p.x);
  const mk = (s: Strip, back: -1 | 1, at: Vec2, extra: Partial<FurnitureItem>): FurnitureItem => {
    const l = lay(s, back);
    const right = st ? (u(s, st) - l.mid) * l.sg > 0 : sk ? (u(s, sk) - l.mid) * l.sg < 0 : true;
    return { id: id(), kind: 'kitchen', x: Math.round(at.x), y: Math.round(at.y), rot: l.rot, stoveSide: right ? 'right' : 'left', fridge: 'none', ...extra };
  };
  const wallBack = (s: Strip): -1 | 1 | 0 => (Math.min(s.wall0, s.wall1) > 160 ? 0 : s.wall0 <= s.wall1 ? -1 : 1);
  const A = k.stoveStrip;
  const B = k.sinkStrip;
  // Ⅱ型: 壁ぎわのコンロの台と、平行に向かい合う流しの台
  if (A && B && !sameStrip(A, B) && A.vertical === B.vertical && wallBack(A) && !wallBack(B)) {
    const back = wallBack(A) as -1 | 1;
    const l = lay(A, back);
    const w = back < 0 ? A.c0 : A.c1;
    const d = Math.abs((B.c0 + B.c1) / 2 - w);
    if (d >= 1100 && d <= 2800) {
      const m = (B.a + B.b) / 2;
      const off = (v: number) => +(((v - m) * l.sg) / 1000).toFixed(2);
      return mk(B, back, l.pt(w, m), { kitchenType: 'two', d: +(d / 1000).toFixed(2), len: +Math.min(3.4, Math.max(2.3, (B.b - B.a + 500) / 1000)).toFixed(2), drawnLen: lenOf(B), backLen: +Math.min(6, (A.b - A.a) / 1000).toFixed(2), backOff: off((A.a + A.b) / 2), stoveOff: off(u(A, st!)) });
    }
  }
  // L 型: 流しの台と、直角につながるコンロの台
  if (A && B && A.vertical !== B.vertical && st && sk) {
    const v = B.vertical ? st.x : st.y;
    const back: -1 | 1 = v > (B.c0 + B.c1) / 2 ? -1 : 1;
    const l = lay(B, back);
    const w = back < 0 ? B.c0 : B.c1;
    const far = back < 0 ? A.b - w : w - A.a;
    return mk(B, back, l.pt(w, l.mid), { kitchenType: 'l', len: +Math.min(3.6, Math.max(2.1, (B.b - B.a + 650) / 1000 + 0.3)).toFixed(2), d: +Math.min(2.8, Math.max(1.5, far / 1000)).toFixed(2) });
  }
  const s = A && B && !sameStrip(A, B) ? A : (A ?? B);
  if (!s) return null;
  const back = wallBack(s);
  if (back) {
    const len = Math.min(3.4, lenOf(s) + 0.3);
    const mid = (s.a + s.b) / 2;
    // 画像の図面は、台の線が続きの棚・冷蔵庫置場の線までつながって長く読める。台所は、コンロが中に入る所に置く（切り替え: globalThis.__NO_SCAN_STOVE_IN）
    const reach = len * 500 - 450;
    const at = traced && st && !(globalThis as { __NO_SCAN_STOVE_IN?: boolean }).__NO_SCAN_STOVE_IN ? Math.min(u(s, st) + reach, Math.max(u(s, st) - reach, mid)) : mid;
    return mk(s, back, lay(s, back).pt(back < 0 ? s.c0 : s.c1, at), { kitchenType: 'wall', len, drawnLen: lenOf(s) });
  }
  // 壁から離れた台: 通路（0.6m 以上）を挟んで近い壁の側が、作業する側
  const g0 = s.wall0 >= 600 ? s.wall0 : Infinity;
  const g1 = s.wall1 >= 600 ? s.wall1 : Infinity;
  const bk: -1 | 1 = g0 <= g1 ? -1 : 1;
  const gap = Math.min(g0, g1);
  const D = s.c1 - s.c0;
  const dist = gap <= 2200 ? gap + D / 2 - 60 : 1520;
  const l = lay(s, bk);
  const cc = (s.c0 + s.c1) / 2;
  return mk(s, bk, l.pt(cc + bk * dist, l.mid), { kitchenType: gap <= 2200 ? 'peninsula' : 'island', len: +Math.min(3.4, Math.max(2.2, (s.b - s.a + 400) / 1000)).toFixed(2), d: +(dist / 1000).toFixed(2), drawnLen: lenOf(s) });
}
