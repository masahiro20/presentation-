/**
 * CAD の PDF では文字が1文字ずつ（または数文字ずつ）配置されていることが多い。
 * 同じ行に並ぶ断片・縦書きで積まれた1文字を、1つの語にまとめる。
 */
import type { RawText } from './pdfExtract';

const CJK = /^[぀-ヿ㐀-鿿ｦ-ﾟ々ー・（）()]$/;

function sameDir(a: RawText, b: RawText) {
  let d = Math.abs(a.angle - b.angle) % (Math.PI * 2);
  if (d > Math.PI) d = Math.PI * 2 - d;
  return d < 0.09;
}

/** これだけで 1 つの室名になっている語（末尾まで書き切ってある） */
const WHOLE_NAME = /^(洗面(所|室|脱衣(室|所)?)|脱衣(室|所|ランドリー)|ランドリー(ルーム)?|トイレ|便所|WC|浴室|UB|物入|収納|クローゼット|CLO?|FC|WIC|SC|SIC|パントリー|PANTRY|玄関|ホール|廊下|洋室|和室|寝室|主寝室|子供室|書斎|納戸)$/;
/** 1 つの文字で書き切ってある、長い収納の名前 */
const LONG_CLOSET = /^(ウォークイン|ウォークスルー|ファミリー|シューズ)(クローゼット|クローク)$/;
/** ほかの室名のうしろに続けて書くことの無い室名（「洗面」＋「脱衣室」のような複合の後ろ半分にならない） */
const LONE_NAME = /^(トイレ|便所|WC|UB|洗面脱衣(室|所)|脱衣ランドリー)$/;

/**
 * 小さな部屋が並ぶ所で、隣どうしの室名の字が、すき間なく 1 行に並んでいる（「洗面脱衣室」「トイレ」、「物入」「物入」）。
 * 1 語につなぐと、片方の部屋が「洗面脱衣室トイレ」、もう片方が名無し（通路と推定）になっていた（チケット 67）。
 * 元の断片がどちらも書き切った室名で、後ろが同じ語か、複合の後ろ半分にならない語のときだけ、つながない。切り替え: globalThis.__NO_NEIGHBOR_NAMES
 */
export function neighborNames(a: string, b: string): boolean {
  if ((globalThis as { __NO_NEIGHBOR_NAMES?: boolean }).__NO_NEIGHBOR_NAMES) return false;
  const w = (s: string) => s.normalize('NFKC').replace(/\s+/g, '').toUpperCase();
  const [p, q] = [w(a), w(b)];
  // 置く物の 1 字の札（「本」「机」）のすぐ隣に、書き切った収納の名前。「本ウォークインクローゼット」1 語になると、長すぎて説明文とみなされ、
  // 収納の名前が消えて廊下とひと続きになっていた。切り替え: globalThis.__NO_ITEM_LABEL
  if (!(globalThis as { __NO_ITEM_LABEL?: boolean }).__NO_ITEM_LABEL && /^[本机棚服靴傘犬猫]$/.test(p) && LONG_CLOSET.test(q)) return true;
  return WHOLE_NAME.test(p) && WHOLE_NAME.test(q) && (p === q || LONE_NAME.test(q) || LONE_NAME.test(p));
}

/** 横方向（文字の進行方向）の連結 */
function mergeRuns(texts: RawText[]): RawText[] {
  const items = texts.map((t) => ({ ...t }));
  const used = new Uint8Array(items.length);
  const out: RawText[] = [];
  // 進行方向の座標でソート
  const proj = (t: RawText) => t.cx * Math.cos(t.angle) + t.cy * Math.sin(t.angle);
  const order = items.map((_, i) => i).sort((i, j) => proj(items[i]) - proj(items[j]));
  for (const i of order) {
    if (used[i]) continue;
    used[i] = 1;
    let cur = items[i];
    for (;;) {
      const ux = Math.cos(cur.angle);
      const uy = Math.sin(cur.angle);
      const endX = cur.cx + (ux * cur.width) / 2;
      const endY = cur.cy + (uy * cur.width) / 2;
      let best = -1;
      let bestGap = Infinity;
      for (const j of order) {
        if (used[j]) continue;
        const t = items[j];
        if (!sameDir(cur, t)) continue;
        const r = t.size / cur.size;
        if (r < 0.8 || r > 1.25) continue;
        const sx = t.cx - (ux * t.width) / 2;
        const sy = t.cy - (uy * t.width) / 2;
        // 進行方向の隙間と、行のずれ
        const gap = (sx - endX) * ux + (sy - endY) * uy;
        const off = Math.abs(-(t.cy - cur.cy) * ux + (t.cx - cur.cx) * uy);
        if (off > cur.size * 0.3) continue;
        if (gap < -cur.size * 0.3 || gap > cur.size * 0.45) continue;
        if (neighborNames(cur.str, t.str)) continue;
        if (gap < bestGap) {
          bestGap = gap;
          best = j;
        }
      }
      if (best < 0) break;
      used[best] = 1;
      const t = items[best];
      const sx = cur.cx - (ux * cur.width) / 2;
      const sy = cur.cy - (uy * cur.width) / 2;
      const ex = t.cx + (ux * t.width) / 2;
      const ey = t.cy + (uy * t.width) / 2;
      const width = (ex - sx) * ux + (ey - sy) * uy;
      cur = { str: cur.str + (bestGap > cur.size * 0.25 && /[A-Za-z0-9]$/.test(cur.str) && /^[A-Za-z0-9]/.test(t.str) ? ' ' : '') + t.str, cx: (sx + ex) / 2, cy: (sy + ey) / 2, size: Math.max(cur.size, t.size), width, angle: cur.angle };
    }
    out.push(cur);
  }
  return out;
}

/** 縦書き（1文字ずつ上から下へ積まれた日本語）の連結 */
function mergeVertical(texts: RawText[]): RawText[] {
  const single = (t: RawText) => [...t.str].length === 1 && CJK.test(t.str) && Math.abs(t.angle) < 0.09;
  const items = texts.slice();
  const used = new Uint8Array(items.length);
  const out: RawText[] = [];
  const order = items.map((_, i) => i).sort((i, j) => items[i].cy - items[j].cy);
  for (const i of order) {
    if (used[i]) continue;
    used[i] = 1;
    const t0 = items[i];
    if (!single(t0)) {
      out.push(t0);
      continue;
    }
    const col = [t0];
    let last = t0;
    for (;;) {
      let best = -1;
      let bestDy = Infinity;
      for (const j of order) {
        if (used[j]) continue;
        const t = items[j];
        if (!single(t)) continue;
        const r = t.size / last.size;
        if (r < 0.8 || r > 1.25) continue;
        if (Math.abs(t.cx - last.cx) > last.size * 0.3) continue;
        const dy = t.cy - last.cy;
        if (dy < last.size * 0.7 || dy > last.size * 1.5) continue;
        if (dy < bestDy) {
          bestDy = dy;
          best = j;
        }
      }
      if (best < 0) break;
      used[best] = 1;
      last = items[best];
      col.push(last);
    }
    if (col.length === 1) {
      out.push(t0);
      continue;
    }
    const top = col[0].cy - col[0].size / 2;
    const bot = last.cy + last.size / 2;
    // 縦書きの語は「上から下」を1語として扱う（向きは縦）
    out.push({ str: col.map((c) => c.str).join(''), cx: col.reduce((s, c) => s + c.cx, 0) / col.length, cy: (top + bot) / 2, size: col[0].size, width: bot - top, angle: Math.PI / 2 });
  }
  return out;
}

/** 2 行に分けて書いた室名の 1 行目（それだけでは部屋の一部の言葉）と 2 行目 */
const NAME_HEAD = /^(ファミリー|ウォークイン|ウォーク・?スルー|ウォークスルー|シューズ(イン)?|階段下|床下|土間|玄関|脱衣|洗面|洗濯|ランドリー|リネン|パウダー|サニタリー|ユーティリティー?|プレイ|フリー|ワーク|スタディー?|ホビー|インナー|ルーフ|サービス|サン|ゲスト|マルチ|小屋裏|屋根裏|家事|書庫|パントリー)・?$/;
const NAME_TAIL = /^(クローゼット|クロゼット|クローク|クロ[ーｰ]?ク|収納庫?|ルーム|スペース|コーナー|バルコニー|テラス|室|所|ポーチ|ホール|ランドリー(ルーム)?|倉庫|脱衣(室|所)|洗面(室|所)?)[0-9①-⑳]?$/;

/**
 * 2 行に分けて書いた室名（「ファミリー／クローゼット」「階段下／収納」）を 1 つの語にする。
 * 前は行ごとに別の室名として読み、「クローゼット」だけの部屋・「階段下」と「収納」の 2 部屋になっていた（チケット 62）。
 * 1 行目が単独では室名にならない言葉か、2 行目と合わせて 1 つの室名になる組だけ。切り替え: globalThis.__NO_TWO_LINE_NAME
 */
export function mergeTwoLineNames(texts: RawText[]): RawText[] {
  if ((globalThis as { __NO_TWO_LINE_NAME?: boolean }).__NO_TWO_LINE_NAME) return texts;
  const word = (t: RawText) => t.str.normalize('NFKC').replace(/\s+/g, '').replace(/([ァ-ヺ])[-－‐―−]/g, '$1ー');
  const heads: number[] = [];
  const tails: number[] = [];
  texts.forEach((t, i) => {
    const w = word(t);
    if (NAME_HEAD.test(w)) heads.push(i);
    if (NAME_TAIL.test(w)) tails.push(i);
  });
  if (!heads.length || !tails.length) return texts;
  const drop = new Set<number>();
  const out = texts.slice();
  for (const i of heads) {
    if (drop.has(i)) continue;
    const h = texts[i];
    const ux = Math.cos(h.angle);
    const uy = Math.sin(h.angle);
    let best = -1;
    let bd = Infinity;
    for (const j of tails) {
      if (j === i || drop.has(j)) continue;
      const t = texts[j];
      const r = t.size / h.size;
      if (r < 0.85 || r > 1.18 || !sameDir(h, t)) continue;
      const along = (t.cx - h.cx) * ux + (t.cy - h.cy) * uy;
      const down = -(t.cx - h.cx) * uy + (t.cy - h.cy) * ux;
      if (down < h.size * 0.8 || down > h.size * 1.8 || down >= bd) continue;
      // 中央・左・右のどれかがそろっている
      const dl = Math.abs(along - t.width / 2 + h.width / 2);
      const dr = Math.abs(along + t.width / 2 - h.width / 2);
      if (Math.min(Math.abs(along), dl, dr) > h.size * 0.7) continue;
      bd = down;
      best = j;
    }
    if (best < 0) continue;
    const t = texts[best];
    drop.add(best);
    out[i] = { ...h, str: h.str.trim().replace(/・$/, '') + t.str.trim(), cx: (h.cx + t.cx) / 2, cy: (h.cy + t.cy) / 2, width: Math.max(h.width, t.width) };
  }
  return drop.size ? out.filter((_, i) => !drop.has(i)) : texts;
}

/**
 * 太字に見せるため、同じ文字を少しずつずらして何度も重ねて描いた物（1 つの室名が 7 つ）を 1 つにする。切り替え: globalThis.__NO_TEXT_DEDUPE
 */
export function dropOverprint(texts: RawText[]): RawText[] {
  if ((globalThis as { __NO_TEXT_DEDUPE?: boolean }).__NO_TEXT_DEDUPE) return texts;
  const by = new Map<string, RawText[]>();
  return texts.filter((t) => {
    const list = by.get(t.str) ?? by.set(t.str, []).get(t.str)!;
    if (list.some((q) => sameDir(q, t) && Math.abs(q.size - t.size) < t.size * 0.1 && Math.hypot(q.cx - t.cx, q.cy - t.cy) < t.size * 0.2)) return false;
    list.push(t);
    return true;
  });
}

export function mergeTextFragments(texts: RawText[]): RawText[] {
  if (texts.length < 2 || texts.length > 20000) return texts;
  return mergeTwoLineNames(dropOverprint(mergeVertical(mergeRuns(texts))));
}
