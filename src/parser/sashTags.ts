/**
 * 平面図の窓の札（「天井付／FIX／07413」「FL+2430／16024」のように 2〜4 行に重ねた注記）から、窓の高さを読む。
 *
 * 札は設計士が決めた窓そのもの: 5 桁の呼称（上 3 桁×10 = 幅、下 2 桁 = 高さの記号）と、付ける高さ
 *  - 天付・天井付 = 上端が天井（部屋の CH。床の段差 FL-150 も見る）
 *  - 床付 = 下端が床
 *  - FL+2000 = サッシの上端（御社の実施図の書き方。腰の高さとして読むと、天井近くの窓が床から立ち上がった）。
 *    呼称の高さより小さい値（FL+900 の 1,170 の窓など）は上端になりえないので、下端
 * 札は窓から 0.5〜2.5m 離れて書かれ、近くに別の窓の札もある。1 枚の札は 1 つの窓にだけ、呼称の幅が合う近い窓から当てる。
 * 1 つの窓に「床付」と「天付」の 2 枚があるときは上下 2 段の窓（段窓）で、同じ区間に上の窓を足す。
 *
 * 元の動き（窓の 900mm 以内の文字を 1 つずつ拾う）に戻す切り替え: globalThis.__NO_SASH_TAGS
 */
import type { Opening, Room, Vec2, Wall } from '../core/types';
import { OUTDOOR_TYPES } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { parseCeilingMark, parseLevelMark } from './heightNotes';
import { styleFor } from './elevationWindows';
import { parseSashCode, parseSashKind } from './labels';

export interface TagText {
  str: string;
  x: number;
  y: number;
  size: number;
  angle: number;
}

export interface SashTag {
  code: string;
  width: number;
  height: number;
  /** 上端が天井／下端が床／FL+ の値。null = 高さの付け方の書き込みが無い */
  place: 'ceiling' | 'floor' | { fl: number } | null;
  kind: 'fix' | 'slide' | 'awning' | null;
  x: number;
  y: number;
}

const norm = (s: string) => s.normalize('NFKC').replace(/[\s()]/g, '');
/** 「天付」「天井付」。「物干し金物軒天付」のような長い文は札ではない */
const isCeilingMount = (s: string) => /^天井?付け?$/.test(s);
const isFloorMount = (s: string) => /^床付け?$/.test(s);
const flOf = (s: string): number | null => {
  const m = /^FL\+(\d{1,2},?\d{3}|\d{3})$/.exec(s);
  const v = m ? Number(m[1].replace(',', '')) : 0;
  return v >= 100 && v <= 6000 ? v : null;
};
const kindOf = (raw: string): SashTag['kind'] => {
  const s = norm(raw);
  if (/(横|縦|辷|すべり|滑)+(出し|り)?(窓|出窓)?$/.test(s) && /滑|すべり|辷/.test(s) && s.length <= 12) return 'awning';
  const k = parseSashKind(raw);
  return k === 'fix' ? 'fix' : k === 'sliding' ? 'slide' : null;
};

/** 札を集める: 5 桁の呼称と、その上下の行（同じ向き・中心がそろう・行間が文字の 3 倍以内） */
export function readSashTags(texts: TagText[]): SashTag[] {
  const out: SashTag[] = [];
  for (const t of texts) {
    const v = parseSashCode(t.str);
    if (!v) continue;
    const c = Math.cos(t.angle);
    const s = Math.sin(t.angle);
    let place: SashTag['place'] = null;
    let kind: SashTag['kind'] = null;
    let best = Infinity;
    let bestKind = Infinity;
    for (const q of texts) {
      if (q === t || Math.abs(Math.sin(q.angle - t.angle)) > 0.1) continue;
      const dx = q.x - t.x;
      const dy = q.y - t.y;
      const along = Math.abs(dx * c + dy * s);
      const across = Math.abs(-dx * s + dy * c);
      if (along > t.size * 1.2 || across > t.size * 3.2 || across < t.size * 0.5) continue;
      // 間に別の呼称がある行は、その札のもの
      if (texts.some((o) => o !== t && o !== q && parseSashCode(o.str) && Math.hypot(o.x - q.x, o.y - q.y) < across - 1 && Math.abs((o.x - t.x) * c + (o.y - t.y) * s) < t.size * 1.2)) continue;
      const n = norm(q.str);
      const fl = flOf(n);
      const p: SashTag['place'] = isCeilingMount(n) ? 'ceiling' : isFloorMount(n) ? 'floor' : fl != null ? { fl } : null;
      if (p && across < best) {
        best = across;
        place = p;
      }
      const k = kindOf(q.str);
      if (k && across < bestKind) {
        bestKind = across;
        kind = k;
      }
    }
    out.push({ code: norm(t.str), width: v.width, height: v.height, place, kind, x: t.x, y: t.y });
  }
  return out;
}

/** 札の付け方 → 下端・上端（床から mm）。ceiling = その部屋の、窓の床からの天井高。null = 高さが決まらない */
export function tagSpan(tag: SashTag, ceiling: number, flIsHead: boolean): { sill: number; head: number } | null {
  if (tag.place === 'floor') return { sill: 0, head: tag.height };
  if (tag.place === 'ceiling') return { sill: Math.max(0, ceiling - tag.height), head: ceiling };
  if (tag.place) {
    const fl = tag.place.fl;
    const head = fl >= tag.height - 60 && (fl >= 1800 || flIsHead);
    return head ? { sill: Math.max(0, fl - tag.height), head: fl } : { sill: fl, head: fl + tag.height };
  }
  return null;
}

const REACH = 2600;

export interface SashTagResult {
  tags: number;
  /** 高さを決めた窓 */
  set: number;
  /** 段窓の上の窓として足した数 */
  stacked: number;
  notes: string[];
}

/**
 * 隣り合う 2 つの窓を 1 つに読んだ所を分ける: 1 つの札の幅では合わず、壁に沿って並ぶ 2 枚の札の幅を足すと合う窓。
 * 端の窓は、読めた区間の両端にそろえる。間の壁は 60〜500mm
 */
function splitByTags(f: { walls: Wall[]; openings: Opening[] }, tags: SashTag[]): number {
  const fits = (o: Opening, t: SashTag) => o.t1 - o.t0 - t.width >= -90 && o.t1 - o.t0 - t.width <= Math.max(170, t.width * 0.1);
  let n = 0;
  for (const o of [...f.openings]) {
    if (o.kind !== 'window' || o.interior || o.heightFrom || tags.some((t) => fits(o, t))) continue;
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w?.exterior) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const near = tags
      .map((t) => ({ t, s: (t.x - w.a.x) * u.x + (t.y - w.a.y) * u.y, d: Math.abs(-(t.x - w.a.x) * u.y + (t.y - w.a.y) * u.x) }))
      .filter((q) => q.d <= REACH && q.s > o.t0 - 200 && q.s < o.t1 + 200)
      // もっと近くに幅の合う窓がある札は、その窓のもの
      .filter((q) => !f.openings.some((p) => p !== o && p.wallId === o.wallId && fits(p, q.t) && q.s > p.t0 && q.s < p.t1))
      .sort((a, b) => a.s - b.s);
    if (near.length !== 2 || near[1].s - near[0].s < 400) continue;
    const [a, b] = near;
    const wa = a.t.width + 60;
    const wb = b.t.width + 60;
    const gap = o.t1 - o.t0 - wa - wb;
    if (gap < 60 || gap > 500) continue;
    // 札の位置が、分けた窓の並びと合っている
    if (a.s > o.t0 + wa + gap || b.s < o.t1 - wb - gap) continue;
    f.openings.push({ ...o, id: `${o.id}s`, t0: o.t1 - wb });
    o.t1 = o.t0 + wa;
    n++;
  }
  return n;
}

/**
 * 札を外まわりの窓に当てて、高さ・開き方を書き入れる（openings を書き換える）。
 * swung = 開き戸の円弧が描いてある開口。玄関の候補でも、円弧があれば札はテラスドア・勝手口のもので、窓にはしない
 */
export function applySashTags(f: { level: number; walls: Wall[]; openings: Opening[]; rooms: Room[] }, texts: TagText[], defaultCeiling = 2400, swung: (o: Opening) => boolean = () => false): SashTagResult {
  const res: SashTagResult = { tags: 0, set: 0, stacked: 0, notes: [] };
  if ((globalThis as { __NO_SASH_TAGS?: boolean }).__NO_SASH_TAGS) return res;
  const uniq = texts.filter((t, i) => texts.findIndex((q) => q.str === t.str && Math.abs(q.x - t.x) < 5 && Math.abs(q.y - t.y) < 5) === i);
  const tags = readSashTags(uniq).filter((t) => t.place);
  res.tags = tags.length;
  if (!tags.length) return res;
  // FL+ の値が上端の書き方か: 1,800 以上の値（下端なら窓が天井を越える）がある図面は、ほかの FL+ も上端
  const flIsHead = tags.some((t) => t.place && typeof t.place === 'object' && t.place.fl >= 1800);
  const outdoor = (r: Room | undefined) => !r || OUTDOOR_TYPES.includes(r.type);
  const roomAt = (p: Vec2) => f.rooms.find((r) => r.polygon.length >= 3 && pointInPolygon(p, r.polygon));
  if (splitByTags(f, tags)) res.notes.push(`${f.level}階: 隣り合う窓を 1 つに読んでいた所を、窓の札の幅で分けました（方眼で確かめてください）`);
  const cands: { tag: SashTag; o: Opening; cost: number; ceiling: number }[] = [];
  for (const o of f.openings) {
    if ((o.kind !== 'window' && o.kind !== 'entrance' && o.kind !== 'door') || o.interior || o.heightFrom) continue;
    const w = f.walls.find((x) => x.id === o.wallId);
    if (!w) continue;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const n = { x: -u.y, y: u.x };
    const width = o.t1 - o.t0;
    const mid = { x: w.a.x + u.x * ((o.t0 + o.t1) / 2), y: w.a.y + u.y * ((o.t0 + o.t1) / 2) };
    const side = (sg: number) => roomAt({ x: mid.x + n.x * sg * (w.thickness / 2 + 150), y: mid.y + n.y * sg * (w.thickness / 2 + 150) });
    const rooms = [side(1), side(-1)];
    // 室内どうしの建具は、窓の札の相手ではない
    if (!w.exterior && !outdoor(rooms[0]) && !outdoor(rooms[1])) continue;
    const inside = w.exterior && w.outsideSign ? side(-w.outsideSign) : rooms.find((r) => !outdoor(r));
    let ceiling = inside?.ceilingHeight ?? defaultCeiling;
    if (inside && inside.ceilingHeight == null) {
      const inRoom = uniq.filter((t) => pointInPolygon(t, inside.polygon));
      const ch = inRoom.map((t) => parseCeilingMark(t.str.replace(/[()（）]/g, ''))?.value).find((v) => v != null);
      if (ch != null) {
        // 天井高はその部屋の床から。床が下がっている部屋（玄関 FL-150）は、階の床からの高さに直す
        const lv = inRoom.map((t) => parseLevelMark(t.str.replace(/[()（）]/g, ''))).find((m) => m?.strength === 'fl' && Math.abs(m.value) <= 600);
        ceiling = ch + (lv?.value ?? 0);
      }
    }
    for (const tag of tags) {
      // サッシの呼称の幅は枠の内のり。平面図の開口は枠の外で 0〜100 広い
      const dw = width - tag.width;
      if (dw < -90 || dw > Math.max(170, tag.width * 0.1)) continue;
      // 開き戸に当たるのは、開き方が窓の名前でない札（勝手口・テラスドア）だけ
      if ((o.kind === 'door' || (o.kind === 'entrance' && swung(o))) && tag.kind) continue;
      const dx = tag.x - mid.x;
      const dy = tag.y - mid.y;
      const along = Math.abs(dx * u.x + dy * u.y);
      const across = Math.abs(dx * n.x + dy * n.y);
      const over = Math.max(0, along - width / 2);
      if (across > REACH || over > 700) continue;
      cands.push({ tag, o, ceiling, cost: across + over * 1.5 + along * 0.4 + Math.abs(dw - 50) * 2 });
    }
  }
  cands.sort((p, q) => p.cost - q.cost);
  const used = new Set<SashTag>();
  const taken = new Map<Opening, { tag: SashTag; sill: number; head: number }[]>();
  // 1 巡目 = 窓ごとに 1 枚。2 巡目 = 残った札で、高さの重ならないもの（段窓）
  for (const round of [1, 2])
    for (const c of cands) {
      if (used.has(c.tag)) continue;
      const mine = taken.get(c.o) ?? [];
      if (mine.length !== round - 1) continue;
      const sp = tagSpan(c.tag, c.ceiling, flIsHead);
      if (!sp || sp.head - sp.sill < 250) continue;
      if (round === 2) {
        const m = mine[0];
        // 上の窓: 「天付」と、床付・FL+ の組だけ。天井より高い所まで窓がある（吹抜・勾配天井）ときは、下の窓のすぐ上に載せる
        const upper = c.tag.place === 'ceiling' ? sp : m.tag.place === 'ceiling' ? m : null;
        const lower = upper === sp ? m : sp;
        if (!upper || c.tag.place === m.tag.place) continue;
        if (upper.sill < lower.head + 30) {
          const h = upper.head - upper.sill;
          upper.sill = lower.head + 60;
          upper.head = upper.sill + h;
          res.notes.push(`${f.level}階: 上下 2 段の窓（${c.tag.code}・${m.tag.code}）は、「天井付」の窓が下の窓と重なるので、下の窓のすぐ上に置きました（高さは推定。立面図・3D で確かめてください）`);
        }
      }
      used.add(c.tag);
      taken.set(c.o, [...mine, { tag: c.tag, ...sp }]);
    }
  for (const [o, list] of taken) {
    if (o.kind === 'door' || (o.kind === 'entrance' && swung(o))) {
      // 勝手口・テラスドア: 呼称の高さだけを使う（戸のまま）
      o.height = Math.round(list[0].head - list[0].sill);
      continue;
    }
    list.sort((p, q) => p.sill - q.sill);
    list.forEach((s, i) => {
      const sill = Math.round(s.sill);
      const height = Math.round(s.head - s.sill);
      const patch = { kind: 'window' as const, sill, height, windowStyle: styleFor(undefined, sill, height, o.t1 - o.t0), heightFrom: 'note' as const, ...(s.tag.kind ? { sash: s.tag.kind } : {}) };
      if (i === 0) Object.assign(o, patch);
      else {
        f.openings.push({ ...o, ...patch, id: `${o.id}u` });
        res.stacked++;
      }
      res.set++;
    });
  }
  if (res.set) res.notes.unshift(`${f.level}階: 平面図の窓の札（呼称・天井付・床付・FL+）から、窓 ${res.set} か所の高さを読みました${res.stacked ? `（うち ${res.stacked} か所は上下 2 段の窓の上の窓）` : ''}`);
  res.notes = [...new Set(res.notes)];
  return res;
}

/**
 * 上に階のある階で、札で読めた窓の上端が階高より上にあるもの（吹抜・天井の高い下屋の高窓）の知らせ。
 * 3D は階の壁を階高で切るので、窓の上が切れて見える。階高や屋根は勝手に変えない
 */
export function headsAboveStorey(floors: { level: number; height: number; walls: Wall[]; openings: Opening[] }[]): string[] {
  return floors.slice(0, -1).flatMap((f) => {
    const n = f.openings.filter((o) => o.kind === 'window' && !o.interior && o.heightFrom === 'note' && o.sill + o.height > f.height && f.walls.some((w) => w.id === o.wallId && w.exterior)).length;
    return n ? [`${f.level}階: 高い所の窓 ${n} か所は、上端が階高（${f.height.toLocaleString()}）より上にあり、3D では上が切れて見えます。この部分の屋根が高い設計か、確かめてください`] : [];
  });
}
