/** 外壁の塗り分けに使う仕上げ（商品 id か #rrggbb）の、色・名前・見積の行 */
import { FINISH_CATEGORIES, type Product } from './catalog';
import { floorName } from '../core/basement';
import type { BuildingModel } from '../core/types';
import type { ExteriorStyle } from '../styles/presets';
import type { MatSpec } from '../styles/textures';

const products = (cat: string) => FINISH_CATEGORIES.find((c) => c.id === cat)?.products ?? [];
/** 塗り分けに選べる商品（外壁と、アクセント外壁の「なし」以外） */
export const paintProducts = (): Product[] => [...products('extWall'), ...products('accent').filter((p) => p.id !== 'acc.none')];
export const paintProduct = (finish: string): Product | undefined => paintProducts().find((p) => p.id === finish);
export const isHexFinish = (finish: string): boolean => /^#[0-9a-f]{6}$/i.test(finish);

/** 3D の素材。色だけの指定は、家の外壁の肌理のまま色を替える */
export function paintSpec(finish: string, ext: ExteriorStyle): MatSpec {
  if (isHexFinish(finish)) return { ...ext.wall, color: finish, color2: undefined };
  const p = paintProduct(finish);
  if (!p?.apply) return ext.wall;
  const s = { ext: JSON.parse(JSON.stringify(ext)) as ExteriorStyle };
  (p.apply as (s: { ext: ExteriorStyle }) => void)(s);
  return finish.startsWith('acc.') ? (s.ext.accent ?? ext.wall) : s.ext.wall;
}

/** 材料のキー（英数字と - _ だけ）と、仕上げの行き来 */
export const PAINT_KEY = 'ext.accent:paint-';
export const paintKey = (finish: string): string => PAINT_KEY + finish.replace(/\./g, '_').replace('#', 'x');
export const finishOfKey = (key: string): string => key.slice(PAINT_KEY.length).replace(/^x(?=[0-9a-f]{6}$)/i, '#').replace(/_/g, '.');

export const paintName = (finish: string): string => {
  const p = paintProduct(finish);
  return p ? `${p.name.replace(/^塗り壁材 /, '')} ${p.color ?? ''}`.trim() : isHexFinish(finish) ? `指定色 ${finish.toUpperCase()}` : '外壁';
};

/** 見積の数え方: 塗り壁・鋼板はその行、SOLIDO と杉板は SOLIDO の行（今のアクセント外壁と同じ仮置き）、色だけの指定は家の外壁と同じ行 */
export const paintLine = (finish: string): 'ext.jolypat' | 'ext.sto' | 'ext.gl' | 'solido' | null =>
  finish.startsWith('acc.') ? 'solido' : ((paintProduct(finish)?.estimate?.line as 'ext.jolypat' | 'ext.sto' | 'ext.gl' | undefined) ?? null);

/** その仕上げを塗った場所の言葉: 「2階の箱」「1階ぜんぶ」「1階の壁 2 枚」 */
export function paintPlace(m: Pick<BuildingModel, 'floors' | 'wallPaints'>, finish: string): string {
  const out: string[] = [];
  for (const f of [...m.floors].sort((a, b) => a.level - b.level)) {
    const ps = (m.wallPaints ?? []).filter((p) => p.level === f.level && p.finish === finish);
    const nWalls = f.walls.filter((w) => w.finish === finish).length;
    if (ps.some((p) => !p.loop)) out.push(`${floorName(f.level)}${(m.wallPaints ?? []).some((p) => p.level === f.level && p.finish !== finish) ? 'のほかの所' : 'ぜんぶ'}`);
    else if (ps.length) out.push(`${floorName(f.level)}の箱${ps.length > 1 ? ` ${ps.length} つ` : ''}`);
    if (nWalls) out.push(`${floorName(f.level)}の壁 ${nWalls} 枚`);
  }
  return out.join('・');
}

/** 立面図の丸数字（外部仕上表の行名と同じ）。①は家の外壁、④はアクセント外壁 */
export const paintMark = (i: number): string => ['②', '③', '⑤', '⑥', '⑦', '⑧', '⑨'][i] ?? '';
