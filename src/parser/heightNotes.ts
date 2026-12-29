/**
 * 図面の高さの書き込みを読む（CH=・天井高・FL±・+150・段差・小上がり H・階高・基礎を上げる・蹴上をそろえる・スキップ）。
 *
 * 決まり:
 *  - 高さと、どの部屋（どの階）の高さかが、どちらも図面の文字で決まるときだけ 3D に入れる（state: 'applied'）。
 *  - 高さが書いていない・どこまでの範囲か決まらない・「〜ほど」「もしくは」などの言い回しは、形を変えずに要確認にする（state: 'ask'）。
 *    高さか範囲の候補が図面の線から出せるときは、候補（value・rooms）だけ添える。入れるかどうかは人が決める。
 *  - 窓・戸のそばの「FL+900」は窓の腰高（assemble の parseFlOffset が使う）なので、床の高さとして読まない。GL からの高さも床の段差ではない。
 *
 * globalThis.__NO_HEIGHT_NOTES = true で読まない（元の動き）。
 */
import { floorOffsetByName, OUTDOOR_TYPES, type Floor, type HeightNote, type Opening, type Room, type RoomType, type Stair, type Vec2, type Wall } from '../core/types';
import { pointInPolygon } from '../core/geometry';
import { chFromFl } from '../core/ceilingHeight';

export interface NoteText {
  str: string;
  x: number;
  y: number;
  size: number;
}
type Seg = { a: Vec2; b: Vec2 };

const off = () => (globalThis as { __NO_HEIGHT_NOTES?: boolean }).__NO_HEIGHT_NOTES === true;
export const normNote = (s: string) => s.normalize('NFKC').replace(/[−–—‐]/g, '-').replace(/(\d),(\d{3})/g, '$1$2').trim();
const toMm = (v: string, unit?: string) => Math.round(parseFloat(v) * (/^m$/i.test(unit ?? '') || (/\./.test(v) && parseFloat(v) < 10) ? 1000 : /^cm$/i.test(unit ?? '') ? 10 : 1));

/** 床の段差として読める範囲（mm）。50 未満は見切り、1,500 超は階（中二階は名前で分かる）の高さ */
const STEP_MIN = 50;
const STEP_MAX = 1500;
/** 段差を付ける理由のある部屋の名前（印だけの「+150」を、この名前の部屋なら床の高さと読む） */
const RAISED_NAME = /小上|段上|スキップ|ダウン|ピット|中二階|畳コーナー|畳スペース|ステップ|ヌック/;
const LIVING: readonly RoomType[] = ['ldk', 'living', 'dining', 'kitchen', 'bedroom', 'kids', 'study', 'japanese'];

export type LevelMark = { value: number; strength: 'fl' | 'word' | 'bare'; signed: boolean };
/** 床の高さの文字か。GL からの高さ・寸法・窓の記号は null */
export function parseLevelMark(str: string): LevelMark | null {
  let s = normNote(str).replace(/\s+/g, '');
  // 「<FL-150>」「(FL+406.6)」: かっこで囲んだ書き方（室名・CH の下に添える）
  if (!(globalThis as { __NO_FL_BRACKET?: boolean }).__NO_FL_BRACKET) s = s.replace(/^[(<〈【[](FL[±+-]\d{1,4})(\.\d+)?[)>〉】\]]$/i, (_, v: string, d?: string) => (d && Number(d) >= 0.5 ? v.replace(/\d+$/, (n) => String(Number(n) + 1)) : v));
  if (/GL|KBM|BM/i.test(s)) return null;
  let m = /^(?:[1-4]階?)?(?:床)?FL?(?:=)?([±+-])(\d{1,4})(?:mm)?$/i.exec(s);
  if (m && /FL/i.test(s)) return { value: m[1] === '±' ? 0 : (m[1] === '-' ? -1 : 1) * Number(m[2]), strength: 'fl', signed: true };
  m = /^([±+-])(\d{1,4})(?:mm)?$/.exec(s);
  if (m) return m[1] === '±' && Number(m[2]) !== 0 ? null : { value: m[1] === '±' ? 0 : (m[1] === '-' ? -1 : 1) * Number(m[2]), strength: 'bare', signed: true };
  m = /^(?:小上がり|小上り|床|段差)(?:高さ|高|の高さ)?[H=:]*([+-]?)(\d{2,4})(mm|cm)?(上がり|上げ|UP|下がり|下げ|DOWN)?$/i.exec(s);
  if (m) {
    const down = m[1] === '-' || /下|DOWN/i.test(m[4] ?? '');
    const up = m[1] === '+' || /上|UP/i.test(m[4] ?? '') || /^小上/.test(s);
    return { value: (down ? -1 : 1) * toMm(m[2], m[3]), strength: 'word', signed: down || up };
  }
  m = /^(\d{2,4})(mm|cm)?(?:の)?(上がり|下がり|段差)$/.exec(s);
  if (m) return { value: (m[3] === '下がり' ? -1 : 1) * toMm(m[1], m[2]), strength: 'word', signed: m[3] !== '段差' };
  return null;
}

/** 「天井低い」「下がり天井」「CH2400」「天井高 2.6m」。value が無ければ高さは書いていない */
export function parseCeilingMark(str: string): { value?: number; low: boolean } | null {
  const s = normNote(str).replace(/\s+/g, '');
  const m = /(?:天井高さ?|天井|CH)[=:]?(\d(?:\.\d+)?m|\d{4})(?!\d)/i.exec(s);
  const value = m ? toMm(m[1].replace(/m$/i, ''), /m$/i.test(m[1]) ? 'm' : undefined) : undefined;
  const low = /天井(?:高さ?)?が?低い|下がり天井|下り天井|下げ天井|天井(?:を)?下げ/.test(s);
  if (value == null && !low) return null;
  return { ...(value != null && value >= 1200 && value <= 6000 ? { value } : {}), low };
}

const roomAt = (rooms: Room[], p: Vec2) => rooms.find((r) => r.type !== 'void' && r.polygon.length >= 3 && pointInPolygon(p, r.polygon));
const indoor = (r: Room) => r.type !== 'void' && !OUTDOOR_TYPES.includes(r.type);
const at = (r: Room) => ({ x: r.labelPos.x, y: r.labelPos.y, name: r.name });

/** 壁や天井に付ける物の名前。床の高さの印がこのすぐそばにあれば、その物の取付の高さ */
const FIXTURE = /ニッチ|スイッチ|コンセント|笠木|手摺|手すり|棚|物干|カウンター|吊戸|腰壁|垂壁|垂れ壁|照明|ブラケット|鏡|ミラー|水栓|リモコン|インターホン|エアコン|開口|下端|上端|天端|取付/;
function ofFixture(t: NoteText, texts: NoteText[]): boolean {
  return texts.some((q) => q !== t && FIXTURE.test(normNote(q.str)) && Math.abs(q.y - t.y) <= Math.max(t.size, q.size) * 1.8 && Math.abs(q.x - t.x) <= Math.max(t.size, q.size) * 6);
}

/** 窓・戸のそばの文字か（壁に沿って開口の幅＋350、壁から 900 以内。assemble の窓の注記と同じ見方） */
function nearOpening(p: Vec2, walls: Wall[], openings: Opening[]): boolean {
  return openings.some((o) => {
    const w = walls.find((x) => x.id === o.wallId);
    if (!w || o.kind !== 'window') return false;
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
    const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
    const t = (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
    const n = Math.abs((p.x - w.a.x) * -u.y + (p.y - w.a.y) * u.x);
    return n <= 900 && t >= o.t0 - 350 && t <= o.t1 + 350;
  });
}

/**
 * 範囲を示す線と矢印: 文字のそばの矢印（縦の線）が、家を横切る横の線（一点鎖線）から文字の側へ向いているとき、線より文字の側の部屋。
 * 線が 4m 以上続いていること。横向き（縦の線と横の矢印）も同じ
 */
function roomsBeyondLine(t: NoteText, rooms: Room[], segs: Seg[]): Room[] {
  for (const horiz of [true, false]) {
    const P = (p: Vec2) => (horiz ? { u: p.x, v: p.y } : { u: p.y, v: p.x });
    const T = P(t);
    const S = segs.map((s) => ({ a: P(s.a), b: P(s.b) }));
    for (const r of S) {
      // 矢印の軸: 線に直角、長さ 300〜2,000、文字の幅の中
      if (Math.abs(r.a.u - r.b.u) > 15) continue;
      const len = Math.abs(r.a.v - r.b.v);
      if (len < 300 || len > 2000 || Math.abs(r.a.u - T.u) > 1800) continue;
      const [near, far] = Math.abs(r.a.v - T.v) < Math.abs(r.b.v - T.v) ? [r.a, r.b] : [r.b, r.a];
      if (Math.abs(near.v - T.v) > t.size * 3 || Math.sign(near.v - T.v) !== Math.sign(far.v - T.v)) continue;
      // 矢印の根元を通る線（同じ高さに並ぶ線を足した長さ）
      const line = S.filter((q) => Math.abs(q.a.v - q.b.v) < 15 && Math.abs(q.a.v - far.v) < 40);
      if (!line.some((q) => Math.min(q.a.u, q.b.u) <= far.u + 60 && Math.max(q.a.u, q.b.u) >= far.u - 60)) continue;
      if (line.reduce((s, q) => s + Math.abs(q.a.u - q.b.u), 0) < 4000) continue;
      const side = Math.sign(T.v - far.v);
      return rooms.filter((rm) => indoor(rm) && rm.type !== 'stairs' && rm.polygon.every((p) => (P(p).v - far.v) * side >= -250));
    }
  }
  return [];
}

/**
 * 1 つの階の書き込み。決まるものは部屋に入れ（ceilingHeight・floorOffset）、結果を返す。
 * すでに天井高の注記を読んだ部屋（applyCeilingNotes）の値は変えない
 */
export function readFloorHeightNotes(f: { rooms: Room[]; walls: Wall[]; openings: Opening[]; stairs: Stair[] }, inner: NoteText[], segs: Seg[] = [], around: NoteText[] = []): HeightNote[] {
  if (off()) return [];
  const out: HeightNote[] = [];
  const { rooms } = f;
  // 部屋の外に書かれた「天井低い H2200」も拾う（建物から 3.5m 以内。隣の階の図の文字は、その図の中にあるので拾わない）
  const ps = rooms.flatMap((r) => r.polygon);
  const [x0, x1, y0, y1] = [Math.min(...ps.map((p) => p.x)), Math.max(...ps.map((p) => p.x)), Math.min(...ps.map((p) => p.y)), Math.max(...ps.map((p) => p.y))];
  const has = new Set(inner.map((t) => `${t.str}|${Math.round(t.x)}|${Math.round(t.y)}`));
  const near = around.filter((t) => t.x > x0 - 3500 && t.x < x1 + 3500 && t.y > y0 - 3500 && t.y < y1 + 3500 && !has.has(`${t.str}|${Math.round(t.x)}|${Math.round(t.y)}`) && !roomAt(rooms, t));
  const texts = [...inner, ...near];
  const used = new Set<NoteText>();
  const explicit = new Set<Room>();
  const ceil = texts.map((t) => ({ t, c: parseCeilingMark(t.str) })).filter((x) => x.c) as { t: NoteText; c: { value?: number; low: boolean } }[];

  // ---- 天井高 ----
  for (const { t, c } of ceil.filter((x) => x.c.value != null)) {
    const r = roomAt(rooms, t);
    if (!r || !indoor(r)) continue;
    explicit.add(r);
    const fresh = r.ceilingHeight == null;
    // 階の天井高と同じ値も書いておく（立面図・御社の実例で階の天井高を変えても、書いてある部屋は図面の高さのまま）
    if (fresh) r.ceilingHeight = c.value;
    out.push({ kind: 'ceiling', state: 'applied', text: normNote(t.str), x: t.x, y: t.y, value: r.ceilingHeight, rooms: [at(r)] });
  }
  for (const { t, c } of ceil.filter((x) => x.c.value == null)) {
    // 同じ行のすぐ右の「H2200」が高さ
    const h = texts.find((q) => q !== t && /^C?H[=:]?\d{4}$/i.test(normNote(q.str).replace(/\s+/g, '')) && Math.abs(q.y - t.y) < t.size * 0.8 && q.x > t.x && q.x - t.x < t.size * (t.str.length + 6));
    const v = h ? Number(normNote(h.str).replace(/\D/g, '')) : undefined;
    const value = v && v >= 1200 && v <= 6000 ? v : undefined;
    if (h) used.add(h);
    const text = normNote(t.str) + (h ? ` ${normNote(h.str)}` : '');
    const r = roomAt(rooms, t);
    if (r && indoor(r) && value != null) {
      if (r.ceilingHeight == null) r.ceilingHeight = value;
      explicit.add(r);
      out.push({ kind: 'ceiling', state: 'applied', text, x: t.x, y: t.y, value: r.ceilingHeight, rooms: [at(r)] });
      continue;
    }
    if (r && indoor(r)) {
      out.push({ kind: 'lowCeiling', state: 'ask', text, x: t.x, y: t.y, rooms: [at(r)] });
      continue;
    }
    // 部屋の外に書いてある: 線と矢印で範囲が分かれば候補に。範囲を決めるのは人（部屋ごとに書いた高さが優先）
    const target = roomsBeyondLine(t, rooms, segs).filter((q) => !explicit.has(q) && q.ceilingHeight == null);
    out.push({ kind: 'lowCeiling', state: 'ask', text, x: t.x, y: t.y, ...(value != null ? { value } : {}), ...(target.length ? { rooms: target.map(at) } : {}) });
  }

  // ---- 勾配天井 ----
  // 「勾配天井」「CH 4000〜」: 高い側・低い側の高さと範囲がそろって読める図面は無いので、3D の天井は平らなまま、階ごとに 1 件の要確認に出す。
  // 「上部勾配天井」（吹抜の下の階の注記）は、上の階の図の注記で数える。globalThis.__NO_SLOPE_ASK = true で出さない
  if (!(globalThis as { __NO_SLOPE_ASK?: boolean }).__NO_SLOPE_ASK) {
    const slope: { t: NoteText; text: string }[] = [];
    for (const t of inner) {
      const s = normNote(t.str).replace(/\s+/g, '');
      if (!/^勾配天井|^天井勾配/.test(s) && !/^\(?(?:CH|天井高)[=:]?\d{4}[~〜～]/i.test(s)) continue;
      if (slope.some((q) => Math.hypot(q.t.x - t.x, q.t.y - t.y) < 300)) continue;
      // 同じ注記のすぐ脇に書いた高さ（「H2400〜3400」）
      const h = texts.find((q) => q !== t && /^C?H[=:]?\d{4}[~〜～]\d{4}$/i.test(normNote(q.str).replace(/\s+/g, '')) && Math.hypot(q.x - t.x, q.y - t.y) < t.size * 6);
      slope.push({ t, text: s.replace(/[()]/g, '') + (h ? ` ${normNote(h.str)}` : '') });
    }
    if (slope.length) out.push({ kind: 'slopeCeiling', state: 'ask', text: [...new Set(slope.map((q) => q.text))].join('・'), x: slope[0].t.x, y: slope[0].t.y, rooms: slope.map(({ t }) => ({ x: t.x, y: t.y, name: (rooms.find((r) => pointInPolygon(t, r.polygon)) ?? { name: '' }).name })) });
  }

  // ---- 床の高さ ----
  const marks = texts
    .map((t) => ({ t, m: parseLevelMark(t.str), r: roomAt(rooms, t) }))
    .filter((x): x is { t: NoteText; m: LevelMark; r: Room } => !!x.m && !!x.r && !used.has(x.t))
    // 物の取付の高さ（「スイッチニッチ／FL+1300」「笠木／FL+1100」のように、物の名前のすぐ下・横に書いた値）は床の高さではない。
    // LDK の床が 1.3m 持ち上がり、窓も床の下になっていた。切り替え: globalThis.__NO_FIXTURE_LEVEL
    .filter((x) => (globalThis as { __NO_FIXTURE_LEVEL?: boolean }).__NO_FIXTURE_LEVEL || x.m.strength !== 'fl' || RAISED_NAME.test(normNote(x.r.name)) || !ofFixture(x.t, texts))
    .filter((x) => !nearOpening(x.t, f.walls, f.openings) || x.m.value === 0);
  // 「+150」だけの印は、同じ図に ±0 か FL の印があるとき（床の高さを書き分けた図）か、段差のある名前の部屋のときだけ床の高さ
  // （かっこの「(FL-150)」は室名ごとの添え書きなので、段の脇の「+150」（手前の床からの上がり）を床の高さと読む根拠にはしない）
  const levelled = marks.some((x) => (x.m.strength === 'fl' && !/^[(<〈【[]/.test(normNote(x.t.str))) || (x.m.strength === 'bare' && x.m.value === 0));
  const byRoom = new Map<Room, typeof marks>();
  for (const x of marks) if (x.m.value !== 0) byRoom.set(x.r, [...(byRoom.get(x.r) ?? []), x]);
  const stepped = new Set<Room>();
  for (const [r, xs] of byRoom) {
    const v = xs[0].m.value;
    const same = xs.every((x) => x.m.value === v);
    const strong = xs.some((x) => x.m.strength === 'fl' || (x.m.strength === 'word' && x.m.signed) || (x.m.strength === 'bare' && (levelled || RAISED_NAME.test(normNote(r.name)))));
    const inRange = Math.abs(v) >= STEP_MIN && Math.abs(v) <= STEP_MAX;
    const base = { text: xs.map((x) => normNote(x.t.str)).join('・'), x: xs[0].t.x, y: xs[0].t.y, rooms: [at(r)] };
    if (!inRange) continue;
    stepped.add(r);
    // 同じ部屋に ±0 もある（段の上と下で書き分けた 1 室。LDK の中の小上がり）: どこからが段かは文字だけでは決まらない
    const mixed = !(globalThis as { __NO_FL_BRACKET?: boolean }).__NO_FL_BRACKET && marks.some((x) => x.r === r && x.m.value === 0 && x.m.strength === 'fl') && Math.sign(floorOffsetByName(r.name) ?? 0) !== Math.sign(v);
    if (same && strong && !mixed && indoor(r) && r.type !== 'stairs') {
      r.floorOffset = v;
      out.push({ ...base, kind: 'level', state: 'applied', value: v });
    } else if (indoor(r) && r.type !== 'stairs') out.push({ ...base, kind: 'level', state: 'ask', ...(same ? { value: v } : {}) });
  }

  // ---- 居室の中の UP・DN（階段の無い所）: 床に段差がある。高さは書いていない ----
  for (const t of texts) {
    if (!/^(UP|DN|DOWN)$/i.test(normNote(t.str).replace(/[\s.]/g, ''))) continue;
    const r = roomAt(rooms, t);
    if (!r || !LIVING.includes(r.type) || stepped.has(r) || r.floorOffset) continue;
    const gap = (s: Stair) => Math.hypot(Math.max(s.minX - t.x, 0, t.x - s.maxX), Math.max(s.minY - t.y, 0, t.y - s.maxY));
    if (f.stairs.some((s) => gap(s) < 1500)) continue;
    if (rooms.some((q) => q.type === 'stairs' && q.polygon.some((p) => Math.hypot(p.x - t.x, p.y - t.y) < 1500))) continue;
    stepped.add(r);
    out.push({ kind: 'step', state: 'ask', text: normNote(t.str), x: t.x, y: t.y, rooms: [at(r)] });
  }

  // ---- スキップフロア・中二階 ----
  for (const t of texts) {
    if (!/スキップフロア|スキップ階|中二階|中2階/.test(normNote(t.str))) continue;
    const r = roomAt(rooms, t);
    if (r?.floorOffset) continue;
    out.push({ kind: 'skip', state: 'ask', text: normNote(t.str).slice(0, 40), x: t.x, y: t.y, ...(r ? { rooms: [at(r)] } : {}) });
    break;
  }
  return out;
}

/** 平面図のページの、家ぜんたいの高さの書き込み（階高・1 階の床・基礎・蹴上） */
export interface HouseHeightNotes {
  /** 階（1 = 1 階）→ 階高 */
  story: Map<number, { value: number; text: string }>;
  /** 階の名前の無い階高（どの階か決まらない） */
  storyAny?: { value: number; text: string };
  /** 「段数：16段」。階の名前の無い階高とそろって書いてあれば、その階高は階段の昇る高さ */
  steps?: number;
  floor1?: { value: number; text: string };
  /** 「基礎を〜上げる」: value = 上げる量（書いてあるとき）。definite = 言い切っている */
  footing?: { value?: number; text: string };
  /** 「蹴上をそろえる」 */
  riser?: { text: string };
}
export function readHouseHeightNotes(strs: string[]): HouseHeightNotes {
  const out: HouseHeightNotes = { story: new Map() };
  if (off()) return out;
  for (const raw of strs) {
    const s = normNote(raw).replace(/\s+/g, '');
    let m = /^(?:([1-4])(?:階|F))?(?:の)?階高[=:は]?(\d(?:\.\d+)?m|\d{4})(?:mm)?$/i.exec(s);
    if (m) {
      const v = toMm(m[2].replace(/m$/i, ''), /m$/i.test(m[2]) ? 'm' : undefined);
      if (v >= 2000 && v <= 4500) {
        if (m[1]) out.story.set(Number(m[1]), { value: v, text: normNote(raw) });
        else out.storyAny ??= { value: v, text: normNote(raw) };
      }
      continue;
    }
    m = /^(?:階段)?段数[=:は]?(\d{1,2})段?$/.exec(s);
    if (m) {
      out.steps ??= Number(m[1]);
      continue;
    }
    m = /^(?:1(?:階|F)?(?:床高?)?FL|1階床高?|1階の?床)[=:は]?(?:設計)?GL\+(\d{3,4})(?:mm)?$/i.exec(s);
    if (m) {
      const v = Number(m[1]);
      if (v >= 100 && v <= 1800) out.floor1 ??= { value: v, text: normNote(raw) };
      continue;
    }
    if (/基礎/.test(s) && /上げ|高く|嵩上げ|かさ上げ/.test(s)) {
      const q = /(\d{2,4})(mm|cm)?(?:ほど|程度|くらい|ぐらい)?(?:上げ|高く)/i.exec(s);
      const v = q ? toMm(q[1], q[2]) : undefined;
      if (!out.footing || (out.footing.value == null && v != null)) out.footing = { text: normNote(raw).replace(/^[・※*]+/, ''), ...(v && v >= 50 && v <= 1500 ? { value: v } : {}) };
      continue;
    }
    if (/蹴上/.test(s) && /そろえ|揃え|合わせ|同じ/.test(s)) out.riser ??= { text: normNote(raw) };
  }
  return out;
}

/**
 * 階段の表（「1F〜2F・踏面・蹴上」の見出しと、その下の数字）から階高を読む。
 * 階段の昇る高さ = 階高。昇る高さ ÷ 蹴上 が段数（8〜20 の整数）になるときだけ採る（列の読み違い・別の表を除く）。
 * globalThis.__NO_STAIR_TABLE = true で読まない
 */
export function storyFromStairTable(texts: { str: string; cx: number; cy: number; size: number }[], out: HouseHeightNotes): void {
  if (off() || (globalThis as { __NO_STAIR_TABLE?: boolean }).__NO_STAIR_TABLE) return;
  const ts = texts.map((t) => ({ ...t, s: normNote(t.str).replace(/\s+/g, '') }));
  const below = (h: (typeof ts)[number]) =>
    ts
      .filter((t) => /^\d+(?:\.\d+)?$/.test(t.s) && t.cy > h.cy + h.size * 0.5 && t.cy < h.cy + h.size * 4 && Math.abs(t.cx - h.cx) < h.size * 2.5)
      .sort((a, b) => a.cy - b.cy)[0];
  for (const h of ts) {
    const m = /^([1-3])(?:F|階)[~〜～-]([2-4])(?:F|階)$/i.exec(h.s);
    if (!m || Number(m[2]) !== Number(m[1]) + 1 || out.story.has(Number(m[1]))) continue;
    const rise = below(h);
    const head = ts.filter((t) => /^蹴上げ?$/.test(t.s) && Math.abs(t.cy - h.cy) < h.size).sort((a, b) => Math.abs(a.cx - h.cx) - Math.abs(b.cx - h.cx))[0];
    const riser = head && below(head);
    if (!rise || !riser) continue;
    const [v, r] = [Number(rise.s), Number(riser.s)];
    const steps = Math.round(v / r);
    if (v < 2000 || v > 4500 || r < 130 || r > 230 || steps < 8 || steps > 20 || Math.abs(v - steps * r) > steps * 0.06 + 1) continue;
    out.story.set(Number(m[1]), { value: Math.round(v), text: `階段の表 ${h.s} ${v.toLocaleString('ja-JP')}（蹴上 ${r}）` });
  }
}

/** 天井の上に要る、床組み・屋根の厚みの目安（mm） */
const OVER_CEILING = 300;
/**
 * 階高が図面に無い階（標準の 2,900 のまま）で、その高さに納まらない天井高が書いてあるとき、階高を「天井高 + 300」まで上げる。
 * 天井高は図面の文字・階高は仮の値なので、食い違ったら図面の文字を生かす（仮の階高のままだと、間仕切りが屋根の上に出る）。
 * 上が吹抜・上の階の載らない部屋（高天井）は、この階の階高では決まらないので数えない（平屋・最上階は屋根を受けるので数える）。
 * 上げた階高は推定なので、要確認に出す。globalThis.__NO_STORY_FIT = true で元の動き
 */
export function fitGuessedStories(floors: Floor[], drawn: (level: number) => boolean): string[] {
  if (off() || (globalThis as { __NO_STORY_FIT?: boolean }).__NO_STORY_FIT) return [];
  const ups = floors.filter((f) => f.level >= 1).sort((a, b) => a.level - b.level);
  const words: string[] = [];
  ups.forEach((f, i) => {
    if (drawn(f.level)) return;
    const up = ups[i + 1];
    let high: Room | null = null;
    for (const r of f.rooms) {
      if (!r.ceilingHeight || (up && r.type === 'void') || OUTDOOR_TYPES.includes(r.type)) continue;
      if (up) {
        const over = up.rooms.find((q) => pointInPolygon(r.labelPos, q.polygon));
        if (!over || over.type === 'void' || r.ceilingHeight > 3600) continue;
      }
      if (!high || r.ceilingHeight > high.ceilingHeight!) high = r;
    }
    if (!high) return;
    const need = Math.ceil((high.ceilingHeight! + OVER_CEILING) / 10) * 10;
    if (need <= f.height || (!up && need > 6000)) return;
    const was = f.height;
    f.height = need;
    const p = { x: high.labelPos.x, y: high.labelPos.y };
    f.heightNotes = [...(f.heightNotes ?? []), { kind: 'storyFit', state: 'ask', house: true, text: `${high.name} CH ${chFromFl(high, high.ceilingHeight!)}`, ...p, value: need, was, rooms: [{ ...p, name: high.name }] }];
    words.push(`${f.level}階の階高は図面に無いので推定です。標準の ${was.toLocaleString()} では「${high.name}」の天井高 ${chFromFl(high, high.ceilingHeight!).toLocaleString()} が納まらないため、${need.toLocaleString()} にしました（要確認）`);
  });
  if (words.length) for (let i = 1; i < ups.length; i++) ups[i].elevation = ups[i - 1].elevation + ups[i - 1].height;
  return words;
}

/**
 * 家ぜんたいの書き込みを当てる。階と高さがどちらも書いてある階高・「1FL=GL+600」は入れる。基礎を上げる・蹴上をそろえるは要確認。
 * hasElevation: 立面図から高さを読めている（立面図の値を優先し、食い違うときだけ要確認）
 */
export function applyHouseHeightNotes(floors: Floor[], notes: HouseHeightNotes, hasElevation: boolean): string[] {
  if (off()) return [];
  const words: string[] = [];
  const ups = floors.filter((f) => f.level >= 1).sort((a, b) => a.level - b.level);
  const g = ups[0];
  if (!g) return words;
  const add = (f: Floor, n: HeightNote) => (f.heightNotes = [...(f.heightNotes ?? []), n]);
  const c = { x: g.rooms[0]?.labelPos.x ?? 0, y: g.rooms[0]?.labelPos.y ?? 0 };
  let moved = false;
  for (const [level, n] of notes.story) {
    const f = ups.find((x) => x.level === level);
    if (!f) continue;
    if (hasElevation) {
      if (Math.abs(f.height - n.value) > 30) add(f, { kind: 'story', state: 'ask', house: true, text: n.text, ...c, value: n.value, was: f.height });
      continue;
    }
    f.height = n.value;
    moved = true;
    add(f, { kind: 'story', state: 'applied', house: true, text: n.text, ...c, value: n.value });
    words.push(`${level} 階の階高 ${n.value.toLocaleString()}`);
  }
  if (notes.storyAny && !hasElevation && !notes.story.size) {
    // 平屋なら階は 1 つしか無い。2 階建てで段数とそろって書いてあり、1 段が 150〜230mm になるなら、1 階から 2 階へ昇る高さ = 1 階の階高
    const riser = notes.steps ? notes.storyAny.value / notes.steps : 0;
    const byStair = ups.length === 2 && riser >= 150 && riser <= 230 && !(globalThis as { __NO_STAIR_STORY?: boolean }).__NO_STAIR_STORY;
    if (byStair) moved = true;
    if (ups.length === 1 || byStair) {
      g.height = notes.storyAny.value;
      add(g, { kind: 'story', state: 'applied', house: true, text: notes.storyAny.text, ...c, value: notes.storyAny.value });
      words.push(`階高 ${notes.storyAny.value.toLocaleString()}`);
    } else add(g, { kind: 'story', state: 'ask', house: true, text: notes.storyAny.text, ...c, value: notes.storyAny.value, was: g.height });
  }
  if (notes.floor1) {
    if (!hasElevation) {
      g.elevation = notes.floor1.value;
      moved = true;
      add(g, { kind: 'floor1', state: 'applied', house: true, text: notes.floor1.text, ...c, value: notes.floor1.value });
      words.push(`1 階床 GL+${notes.floor1.value}`);
    } else if (Math.abs(g.elevation - notes.floor1.value) > 30) add(g, { kind: 'floor1', state: 'ask', house: true, text: notes.floor1.text, ...c, value: notes.floor1.value, was: g.elevation });
  }
  if (moved) for (let i = 1; i < ups.length; i++) ups[i].elevation = ups[i - 1].elevation + ups[i - 1].height;
  // 立面図・「1FL=GL+」で 1 階の床の高さが決まっていれば、基礎のメモは済んだこと
  if (notes.footing && !hasElevation && !notes.floor1) add(g, { kind: 'footing', state: 'ask', house: true, text: notes.footing.text, ...c, was: g.elevation, ...(notes.footing.value != null ? { value: notes.footing.value } : {}) });
  if (notes.riser && !hasElevation) add(g, { kind: 'riser', state: 'ask', house: true, text: notes.riser.text, ...c });
  return words;
}
