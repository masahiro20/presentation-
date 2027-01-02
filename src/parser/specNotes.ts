/**
 * 建材・造作の仕様を何行かに分けて書いた注記を、室名として読まないようにする（スイッチ roomNames）。
 * 「ハンギングシステム、調整、／0604、クローゼット用（棚）」「洋収納ドア、両開、0812、／プレーン（ホワイト）／・床見切」のような注記は、
 * 途中の 1 行だけを見ると「クローゼット」「プレーン」という部屋に見える。
 * 行の中に「品番の数字と読点」があるもの・読点で終わる行の続き・「・」で始まる行は注記とし、頭に「※」を付ける（※の後ろは室名として見ない）
 */
import { normalizeText } from './labels';

interface Txt {
  str: string;
  x: number;
  y: number;
  size: number;
  angle: number;
}

const widthOf = (t: Txt) => [...t.str].reduce((n, c) => n + (c.charCodeAt(0) < 0x100 || (c >= '｡' && c <= 'ﾟ') ? 0.55 : 1), 0) * t.size;

export function markSpecNotes<T extends Txt>(texts: T[]): T[] {
  const note = new Set<T>();
  const tail = (t: T) => /[、､,，]$/.test(t.str.trim());
  for (const t of texts) {
    const s = normalizeText(t.str).replace(/､/g, '、');
    if (/^[・･]./.test(s) || (s.length >= 4 && (/\d{3,}、/.test(s) || /、[A-Z]*\d{3,}/.test(s) || (/、$/.test(s) && s.length >= 5)))) note.add(t);
  }
  if (!note.size) return texts;
  // 読点で終わる行の、すぐ下の行は続き
  const rows = texts.filter((t) => t.str.trim());
  for (let pass = 0; pass < 4; pass++) {
    let grown = false;
    for (const u of [...note]) {
      if (!tail(u)) continue;
      const [ux, uy] = [Math.cos(u.angle), Math.sin(u.angle)];
      for (const t of rows) {
        if (note.has(t) || Math.abs(t.size - u.size) > u.size * 0.12 || Math.abs(t.angle - u.angle) > 0.04) continue;
        const [dx, dy] = [t.x - u.x, t.y - u.y];
        const along = dx * ux + dy * uy;
        const down = -dx * uy + dy * ux;
        if (down < u.size * 0.7 || down > u.size * 2.2 || Math.abs(along) > Math.max(widthOf(t), widthOf(u)) / 2) continue;
        note.add(t);
        grown = true;
      }
    }
    if (!grown) break;
  }
  return texts.map((t) => (note.has(t) && !/^[※＊*]/.test(t.str.trim()) ? { ...t, str: `※${t.str}` } : t));
}
