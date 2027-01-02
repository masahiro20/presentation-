/**
 * 図面の「ページと階」の拾い。どの図が何階かを、平面図の見出し（assignFloorTitles）で決まらなかった分だけ、ほかの根拠で決める。
 *
 *  1. 見出しの言葉がちがう: 「2階電灯コンセント設備工事」「平面図-2F」「2F PLAN」、遠くに離れて書かれた見出し
 *  2. 見出しが無い: 玄関のある図は 1 階
 *  3. 同じ階の図が何枚もある（提案の平面図と詳細図・設備図を 1 つの PDF にまとめた）: 1 枚だけ使う
 *
 * どれでも決まらない図は配置順になる。そのことは floorSheetNotes で「見る所」に出す（黙って決めない）。
 */
import type { ReadingNote } from '../core/types';
import { floorName } from '../core/basement';
import { cleanRoomName } from './assemble';
import { readingOn } from './readingSwitches';
import { classifyRoomName, normalizeText, parseAreaLabel } from './labels';

interface SheetText {
  str: string;
  x: number;
  y: number;
  size: number;
}
interface SheetPlan {
  pageIndex: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  floorHint: number | null;
  /** 階を何で決めたか（平面図の見出しなら無し） */
  floorBy?: 'title' | 'entrance' | 'file';
  walls: { a: { x: number; y: number }; b: { x: number; y: number } }[];
  texts: SheetText[];
  detail?: boolean;
  scan?: boolean;
}
interface SheetPage {
  pageIndex: number;
  texts: SheetText[];
  /** 何枚かの PDF を一度に入れたときの、元のファイルの名前 */
  source?: string;
}

const off = (name: string) => !!(globalThis as Record<string, unknown>)[`__NO_${name}`];
/** 確かめ用: どの決まりが働いたか。globalThis.__sheetTrace に配列を置くと入る */
const trace = (s: string) => void (globalThis as { __sheetTrace?: string[] }).__sheetTrace?.push(s);

/** 平面図を下敷きにした図の名前（室名は無いことがあっても、間取りの図） */
const PLAN_WORDS = /平面|PLAN|プラン|間取|電灯|電気|照明|コンセント|幹線|弱電|配線|給排水|給水|換気|空調|設備|家具/;
/** 階の番号が入っていても、その階の間取りの見出しではない言葉 */
const NOT_TITLE = /伏|立面|断面|展開|求積|面積|矩計|延焼|ライン|[▽▼△▲±+＋=:：㎡]|天井|屋根|階高|階段|上部|下部|吹抜|FL|GL|参照|同じ|同様|から|より|まで|以上|以下|[,、，]/;
const KANJI: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4 };

/** 図面の名前の中の階（「2階電灯コンセント設備工事」「平面図-2F」→ 2）。間取りの図の名前でなければ null */
export function sheetFloor(raw: string): number | null {
  const s = normalizeText(raw).replace(/\s/g, '').replace(/[（(]?(S|縮尺)[:=：＝]?1[/／:：]\d+[)）]?$/i, '');
  if (s.length > 24 || NOT_TITLE.test(s) || !PLAN_WORDS.test(s)) return null;
  const all = [...s.matchAll(/(地下|B)?([1-4一二三四])(?:階|F(?!L))/g)];
  if (all.length !== 1) return null;
  const n = KANJI[all[0][2]] ?? Number(all[0][2]);
  return all[0][1] ? 1 - n : n;
}

/** ページの文字から、階の見出しと位置。「2 階」「平 面 図」のように分かれて書き出された見出しは、同じ行の右の言葉とつないで読む */
export function floorLabels<T extends { str: string; size?: number; angle?: number; x?: number; y?: number; cx?: number; cy?: number }>(texts: T[]): { floor: number; text: T; plan: boolean }[] {
  const out: { floor: number; text: T; plan: boolean }[] = [];
  const at = (t: T) => ({ x: t.cx ?? t.x ?? 0, y: t.cy ?? t.y ?? 0 });
  for (const t of texts) {
    const s = normalizeText(t.str).replace(/\s/g, '');
    let word = s;
    let floor = sheetFloor(t.str);
    if (floor == null && t.size && /^(地下|B)?[1-4一二三四](階|F)$/.test(s)) {
      const p = at(t);
      const [ux, uy] = [Math.cos(t.angle ?? 0), Math.sin(t.angle ?? 0)];
      let best: { d: number; s: string } | null = null;
      for (const q of texts) {
        const c = at(q);
        const d = (c.x - p.x) * ux + (c.y - p.y) * uy;
        if (q === t || d <= 0 || d > t.size * 8 || Math.abs((c.y - p.y) * ux - (c.x - p.x) * uy) > t.size * 0.6) continue;
        if (!best || d < best.d) best = { d, s: normalizeText(q.str).replace(/\s/g, '') };
      }
      if (best) {
        word = s + best.s;
        floor = sheetFloor(word);
      }
    }
    if (floor != null) out.push({ floor, text: t, plan: /平面(詳細)?図|PLAN/.test(word) });
  }
  return out;
}

/** ファイルの名前の中の階（「山の家_2階平面図」「plan-2F」→ 2） */
export function fileFloor(name: string): number | null {
  const s = name.normalize('NFKC').replace(/\s/g, '').toUpperCase();
  const all = [...s.matchAll(/(地下|B)?([1-4一二三四])(?:階(?!建)|F(?![A-Z]))/g)];
  if (all.length !== 1) return null;
  const n = KANJI[all[0][2]] ?? Number(all[0][2]);
  return all[0][1] ? 1 - n : n;
}

const wallLen = (p: SheetPlan) => p.walls.reduce((s, w) => s + Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y), 0);
/** 建具・造作の札（「洋収納ドア1724」「0604、クローゼット用」）。室名と数えると、札の多い小さな図が「室名の多い図」になる */
const PART_TAG = /ドア|戸$|用$|\d{3,}/;
const roomNames = (p: SheetPlan) => p.texts.map((t) => cleanRoomName(t.str)).filter((n): n is string => !!n && classifyRoomName(n) != null && !(readingOn('sheetNames') && PART_TAG.test(n)));
/** 見出しから図までの遠さ。図面名は図の下に書くので、図の上にある見出しは図の高さ分だけ遠いとみなす */
function reach(p: SheetPlan, t: SheetText): number {
  const b = p.bbox;
  return Math.max(0, b.minX - t.x, t.x - b.maxX) * 3 + Math.max(0, b.minY - t.y, t.y - b.maxY) + (t.y < b.minY ? b.maxY - b.minY : 0);
}

/** 平面図の見出しで決まらなかった図に、階を付ける */
export function moreFloorTitles(plans: SheetPlan[], pages: SheetPage[]): void {
  if (!off('SHEET_TITLES'))
    for (const page of pages) {
      const onPage = plans.filter((p) => p.pageIndex === page.pageIndex);
      const big = Math.max(0, ...onPage.map(wallLen));
      // 小さな図（部分図・変更案）は階とみなさない
      const free = onPage.filter((p) => p.floorHint == null && wallLen(p) >= big * 0.4);
      if (!free.length) continue;
      const taken = new Set(onPage.map((p) => p.floorHint).filter((f) => f != null));
      const byFloor = new Map<number, SheetText[]>();
      for (const { floor: f, text: t } of floorLabels(page.texts)) if (!taken.has(f)) byFloor.set(f, [...(byFloor.get(f) ?? []), t]);
      // 残った見出しと残った図の数が同じときだけ（1 対 1 で決まる）。違うときは決めない
      if (byFloor.size !== free.length || free.length > 3) continue;
      const floors = [...byFloor.keys()];
      const cost = (p: SheetPlan, f: number) => Math.min(...byFloor.get(f)!.map((t) => reach(p, t)));
      let best: { order: number[]; sum: number } | null = null;
      const walk = (left: number[], order: number[], sum: number) => {
        if (!left.length) {
          if (!best || sum < best.sum) best = { order, sum };
          return;
        }
        for (const f of left) walk(left.filter((x) => x !== f), [...order, f], sum + cost(free[order.length], f));
      };
      walk(floors, [], 0);
      free.forEach((p, i) => {
        p.floorHint = best!.order[i];
        p.floorBy = 'title';
        trace(`見出し p${p.pageIndex + 1} → ${floorName(p.floorHint)}`);
      });
    }
  // 何枚かの PDF を一度に入れたとき: 図面に階が書かれていなければ、ファイルの名前の階
  if (!off('FILE_FLOOR'))
    for (const page of pages) {
      const f = page.source ? fileFloor(page.source) : null;
      const onPage = plans.filter((p) => p.pageIndex === page.pageIndex);
      if (f == null || onPage.length !== 1 || onPage[0].floorHint != null || plans.some((p) => p.floorHint === f)) continue;
      onPage[0].floorHint = f;
      onPage[0].floorBy = 'file';
      trace(`ファイル名 p${page.pageIndex + 1} → ${floorName(f)}`);
    }
  // 1 階の見出しがどこにも無く、玄関のある図が 1 つだけなら、それが 1 階（ページの順・左右の並びより確か）
  if (!off('ENTRANCE_FLOOR') && plans.length > 1 && !plans.some((p) => p.floorHint === 1)) {
    const ent = plans.filter((p) => p.texts.some((t) => {
      const n = cleanRoomName(t.str);
      return n != null && classifyRoomName(n) === 'entrance' && !/吹抜|上部/.test(t.str);
    }));
    if (ent.length === 1 && ent[0].floorHint == null) {
      ent[0].floorHint = 1;
      ent[0].floorBy = 'entrance';
      trace(`玄関 p${ent[0].pageIndex + 1} → 1階`);
    }
  }
}

/**
 * 同じ階の図が、別のページに何枚もあるとき（平面図のほかに、詳細図・電気設備図も入った PDF）は 1 枚だけ使う。
 * 2 枚目が「空いている階」に回って、2 階建てが 4 階建てになっていた。
 * 使うのは、室名のいちばん多い図の 7 割以上の室名がある図のうち、詳細図・設備図でないもの（同じならページの早いもの）
 */
export function oneSheetPerFloor<T extends SheetPlan>(plans: T[], pages: SheetPage[]): { plans: T[]; dropped: { plan: T; level: number; kept: T }[] } {
  if (off('ONE_SHEET')) return { plans, dropped: [] };
  const names = new Map(plans.map((p) => [p, roomNames(p)]));
  const rank = (p: T) => {
    const mine = pages.find((g) => g.pageIndex === p.pageIndex)?.texts.map((t) => normalizeText(t.str).replace(/\s/g, '')) ?? [];
    if (p.detail || mine.some((s) => /平面詳細図|詳細平面図/.test(s))) return 1;
    return mine.some((s) => sheetFloor(s) != null && !/平面|PLAN|プラン|間取/.test(s)) ? 0 : 2;
  };
  /** そのページの見出しのうち、まだ図の無い階（1 枚に 2 つの階の見出しがある図は、そちらの階かもしれない） */
  const spare = (p: T) => floorLabels(pages.find((g) => g.pageIndex === p.pageIndex)?.texts ?? []).map((l) => l.floor).filter((l) => !plans.some((q) => q.floorHint === l));
  /** そのページに、その階の平面図の見出しがあるか（見出しの無い配置図に描かれた間取りより、「1階平面図」のほうを使う） */
  const labeled = (p: T, f: number) => (readingOn('sheetNames') && floorLabels(pages.find((g) => g.pageIndex === p.pageIndex)?.texts ?? []).some((l) => l.plan && l.floor === f) ? 1 : 0);
  const dropped: { plan: T; level: number; kept: T }[] = [];
  const out = new Set(plans);
  for (const f of new Set(plans.map((p) => p.floorHint))) {
    const same = plans.filter((p) => p.floorHint === f);
    if (f == null || same.length < 2) continue;
    const most = Math.max(...same.map((p) => names.get(p)!.length));
    const kept = same.filter((p) => names.get(p)!.length >= most * 0.7).sort((a, b) => Math.min(1, spare(a).length) - Math.min(1, spare(b).length) || labeled(b, f) - labeled(a, f) || rank(b) - rank(a) || a.pageIndex - b.pageIndex)[0];
    for (const p of same) {
      if (p === kept || p.pageIndex === kept.pageIndex) continue;
      // 室名が半分も合わず、そのページにまだ図の無い階の見出しがある図は、2 枚目の図ではなくその階
      // （1 枚に 2 つの階の見出しがあって、隣の見出しを取っていた）。見出しが無ければ階を決めつけず、読まなかったことを知らせる
      const mine = names.get(p)!;
      const theirs = names.get(kept)!;
      const left = spare(p);
      if (left.length && mine.length >= 3 && theirs.length >= 3 && overlap(mine, theirs) < Math.min(mine.length, theirs.length) * 0.5) {
        p.floorHint = left[0];
        trace(`別の階 p${p.pageIndex + 1} → ${floorName(p.floorHint)}`);
        continue;
      }
      out.delete(p);
      dropped.push({ plan: p, level: f, kept });
    }
  }
  // 階の分からない図の室名が、もう読んだ階とほとんど同じ（室名 4 つ以上・8 割以上）なら、その階の 2 枚目の図
  for (const p of plans) {
    const mine = names.get(p)!;
    if (p.floorHint != null || mine.length < 4) continue;
    const kept = plans.find((q) => out.has(q) && q !== p && q.floorHint != null && q.pageIndex !== p.pageIndex && overlap(mine, names.get(q)!) >= Math.max(mine.length, names.get(q)!.length) * 0.8);
    if (!kept) continue;
    out.delete(p);
    dropped.push({ plan: p, level: kept.floorHint!, kept });
  }
  for (const d of dropped) trace(`同じ階 p${d.plan.pageIndex + 1} = p${d.kept.pageIndex + 1} ${floorName(d.level)}`);
  return { plans: plans.filter((p) => out.has(p)), dropped };
}

function overlap(a: string[], b: string[]): number {
  const left = [...b];
  let n = 0;
  for (const s of a) {
    const i = left.indexOf(s);
    if (i < 0) continue;
    left.splice(i, 1);
    n++;
  }
  return n;
}

/** 図面に名前だけが書かれている階（「3階平面図」の見出し）と、そのページ */
export function namedFloors(pages: { pageIndex: number; texts: { str: string }[] }[]): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const p of pages) for (const { floor: f, plan } of floorLabels(p.texts)) if (plan && !out.get(f)?.includes(p.pageIndex)) out.set(f, [...(out.get(f) ?? []), p.pageIndex]);
  return out;
}

/** 読めた階と図面の中身を比べて、「見つからない階」「決めきれなかったこと」を並べる（読み込みの「直す所・見る所」に出す） */
export function floorSheetNotes(o: {
  floors: { level: number; rooms: unknown[]; stairs: { goesUp?: boolean }[] }[];
  pages: { pageIndex: number; texts: { str: string }[]; segments?: unknown[]; images?: unknown[] }[];
  areaTable?: Record<number, number>;
  /** 階を配置順で仮に決めた階 */
  guessed?: number[];
  dropped?: { page: number; level: number; kept: number }[];
  scaleGuessed?: boolean;
  /** 画像の図面から読んだ（縮尺は denominator の推定） */
  scanned?: { denominator: number };
  /** 画像の図面から線と文字を起こして読んだ。guessed: 名前が読めず推定した部屋、fixed: あいまいな字を室名の言葉に直した物 */
  traced?: { denominator: number; guessed: string[]; fixed: string[] };
  /** 読まなかったページの数（ページの多い PDF） */
  skippedPages?: number;
}): ReadingNote[] {
  if (off('SHEET_NOTES')) return [];
  const out: ReadingNote[] = [];
  const have = new Set(o.floors.map((f) => f.level));
  if (!have.size) {
    const picture = o.pages.length > 0 && o.pages.every((p) => (p.segments?.length ?? 0) < 50 && (p.images?.length ?? 0) > 0);
    out.push(
      picture
        ? { id: 'unread', sev: 'fix', title: '画像の図面なので読めません', detail: 'CAD から出した PDF を読み込んでください' }
        : { id: 'unread', sev: 'fix', title: namedFloors(o.pages).size ? '平面図の壁が読めません' : '平面図が見つかりません', detail: 'CAD から出した平面図（1/100・1/50）の PDF を読み込んでください' },
    );
    return out;
  }
  {
    const named = namedFloors(o.pages);
    const why = new Map<number, string>();
    const lo = Math.min(1, ...have);
    const hi = Math.max(...have);
    for (let l = lo; l < hi; l++) if (!have.has(l)) why.set(l, `${floorName(hi)}の図はあります。`);
    for (const [k, v] of Object.entries(o.areaTable ?? {})) if (/^[1-4]$/.test(k) && v > 5 && !have.has(Number(k))) why.set(Number(k), `面積表には${floorName(Number(k))} ${v.toFixed(2)} ㎡とあります。`);
    for (const [l] of named) if (!have.has(l) && !why.has(l)) why.set(l, `「${floorName(l)}」の見出しはあります。`);
    const top = o.floors.find((f) => f.level === hi);
    const flat = o.pages.some((p) => p.texts.some((t) => /平屋|ロフト|小屋裏|屋上/.test(t.str)));
    if (!why.size && hi === 1 && o.floors.length === 1 && top?.stairs.some((s) => s.goesUp) && !flat) why.set(2, '1階に上る階段があります。');
    for (const [level, w] of [...why].sort((a, b) => a[0] - b[0])) {
      const at = named.get(level);
      out.push(
        at?.length
          ? { id: `floor-unread:${level}`, level, missing: true, sev: 'fix', title: `${floorName(level)}の壁が読めません`, detail: `${at.map((p) => p + 1).join('・')} ページ目に見出しはありますが、間取りを読めませんでした。CAD から出した平面図（1/100・1/50）の PDF を足して読み直すか、方眼で描いてください` }
          : { id: `floor-missing:${level}`, level, missing: true, sev: 'fix', title: `${floorName(level)}の図が見つかりません`, detail: `${w}${floorName(level)}の平面図の PDF を一緒に選んで読み直してください` },
      );
    }
  }
  for (const l of [...(o.guessed ?? [])].sort((a, b) => a - b)) if (have.has(l)) out.push({ id: `floor-guess:${l}`, level: l, sev: 'check', title: `${floorName(l)}の見出しが図面にありません`, detail: `図の並び順で${floorName(l)}としました。違う階なら、階の見出し（「2階平面図」など）のある PDF を読み込んでください` });
  for (const d of o.dropped ?? []) out.push({ id: `floor-dup:${d.page}`, sev: 'check', title: `${floorName(d.level)}の図が 2 枚あります（${d.kept + 1}・${d.page + 1} ページ目）`, detail: `${d.kept + 1} ページ目を使いました。${d.page + 1} ページ目が新しい図なら、そのページだけの PDF で読み直してください` });
  if (o.scanned) out.push({ id: 'scan', sev: 'check', title: '画像の図面から壁を読みました', detail: `室名の文字は読めないので、方眼で部屋名を入れてください。縮尺は約 1/${o.scanned.denominator} とみなしました。違うときは「読み込みのやり直し」で指定してください` });
  else if (o.traced) {
    const t = o.traced;
    out.push({
      id: 'scan',
      sev: 'check',
      title: '画像の図面から線と文字を起こして読みました',
      detail: `室名・戸・設備を図面と見比べてください。${t.guessed.length ? `名前が読めず、中の設備・広さ・となりから推定した部屋: ${t.guessed.join('・')}。` : ''}${t.fixed.length ? `字があいまいで、近い室名に直した所: ${t.fixed.join('・')}。` : ''}${o.scaleGuessed ? `縮尺は約 1/${t.denominator} とみなしました。違うときは「読み込みのやり直し」で指定してください` : ''}`,
    });
  } else if (o.scaleGuessed) out.push({ id: 'scale-guess', sev: 'check', title: '縮尺が図面から読めません', detail: '1/100 として読みました。違うときは「読み込みのやり直し」で縮尺を指定してください' });
  if (o.skippedPages) out.push({ id: 'pages-skipped', sev: 'check', title: `読んでいないページが ${o.skippedPages} ページあります`, detail: '平面図・立面図らしいページを選んで読みました。足りない階があれば、そのページだけの PDF も一緒に選んで読み直してください' });
  return out;
}

/** 室名・帖数の文字の数 */
export const roomTextCount = (texts: { str: string }[]) => texts.filter((t) => parseAreaLabel(t.str) != null || classifyRoomName(t.str) != null).length;
