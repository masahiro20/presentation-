/**
 * よく使う 12 点の素材の一覧（寸法・目地・柄の強さ・ひも付く品番）と、部位への割り当て。描く側は heroMaterials.ts（three.js を使わないのはこちらだけ）。
 * 長さはすべて mm。メーカーの資料で確かめていないことは guess に書く。
 */
import type { MatSpec } from './textures';

export type HeroId = 'oak158' | 'oak150' | 'mocha158' | 'denver600' | 'qtz598' | 'wideMortar' | 'clothWhite' | 'mortex' | 'solido600' | 'oakVeneer' | 'inoxVib' | 'jolypate' | 'oakEnd';

/** 写真 1 枚が写している範囲と、その中の板の並び */
export interface HeroPhoto {
  id: string;
  /** 写真 1 枚が覆う長さ (mm) */
  mm: number;
}

interface Base {
  label: string;
  /** コーディネートの商品 id（src/coordinate/catalog.ts）。この 12 点は品番にひも付く */
  products: string[];
  photo: HeroPhoto;
  /** 写真の柄の強さ（1 = そのまま） */
  detail: number;
  /** 板・タイル 1 枚ごとの明るさの差（±） */
  vary: number;
  /** 凹凸の強さ */
  bump: number;
  /** 粗さのむら */
  roughVary: number;
  /** 表面の薄い艶の層（塗装・釉薬） */
  coat?: [number, number];
  /** 寸法・色のうち、メーカーの資料で確かめていないもの */
  guess?: string;
}
export interface PlankDef extends Base {
  kind: 'plank';
  w: number;
  /** いちばん長い板。乱尺はこの長さの中で 2 枚に割る */
  len: number;
  random: boolean;
  /** 板の端の面取り（片側 mm） */
  bevel: number;
}
export interface TileDef extends Base {
  kind: 'tile';
  w: number;
  h: number;
  joint: number;
  /** 目地の色（面の色に掛ける明るさ） */
  jointShade: number;
  /** 割付: そろえる（芋）・半分ずらす（馬） */
  bond: 'stack' | 'half';
  bevel: number;
}
export interface PlainDef extends Base {
  kind: 'plain';
  /** ゆるい濃淡（±）と、その大きさ (mm) */
  cloud: [number, number];
}
export interface VeneerDef extends Base {
  kind: 'veneer';
  /** 突板 1 枚の幅（はぎ合わせ）。0 = 継ぎなし */
  leaf: number;
}
export interface MetalDef extends Base {
  kind: 'metal';
}
/** 木口（板の端の断面）: 年輪と導管の穴。写真は使わず計算で描く */
export interface EndDef extends Base {
  kind: 'end';
}
export type HeroDef = PlankDef | TileDef | PlainDef | VeneerDef | MetalDef | EndDef;

/** 板の写真: 1 枚に 8 枚の板が横に並び、どの板も途中に継ぎ目が 1 か所ある（画素で測った位置）。継ぎ目をまたがない所だけを使う */
export const BOARDS = { id: 'laminate_floor_02', px: 1024, first: 66, step: 128, joints: [60, 930, 771, 596, 922, 769, 616, 210] };

const plank = (o: Partial<PlankDef> & Pick<PlankDef, 'label' | 'products' | 'w'>): PlankDef => ({
  kind: 'plank', photo: { id: BOARDS.id, mm: (o.w / BOARDS.step) * BOARDS.px }, detail: 1, vary: 0.1, bump: 0.9, roughVary: 0.7, len: 1820, random: true, bevel: 0.8, coat: [0.12, 0.5],
  guess: '板の長さの並びは見立て（乱尺の実際の長さは、商品ごとに確かめる）', ...o,
});
const tile = (o: Partial<TileDef> & Pick<TileDef, 'label' | 'products' | 'w' | 'h'>): TileDef => ({
  kind: 'tile', photo: { id: 'concrete_floor_02', mm: 1500 }, detail: 0.16, vary: 0.018, bump: 0.3, roughVary: 0.4, joint: 3, jointShade: 0.55, bond: 'stack', bevel: 1, coat: [0.1, 0.45],
  guess: '柄の細かさは見立て（メーカーの見本で合わせる）', ...o,
});

export const HEROES: Record<HeroId, HeroDef> = {
  oak158: plank({ label: 'オーク挽板 W158 クリア', products: ['floor.iemon.clear'], w: 158 }),
  oak150: plank({ label: 'ホワイトオーク W150 オイル', products: ['floor.prairie.whiteoak'], w: 150, coat: [0, 0.6], bevel: 1 }),
  mocha158: plank({ label: 'オーク挽板 W158 モカ', products: ['floor.iemon.mocha'], w: 158, detail: 0.85 }),
  denver600: tile({ label: 'デンバーストン 600角', products: ['floor.denver', 'ent.denver', 'wet.denver'], w: 600, h: 600 }),
  qtz598: tile({ label: '磁器質タイル 598角 ストーンホワイト', products: ['floor.hirata.qtz', 'ent.hirata.qtz'], w: 598, h: 598, joint: 3, jointShade: 0.3, detail: 0.09 }),
  wideMortar: tile({ label: 'フロアタイル ワイドモルタル', products: ['floor.sangetsu.widemortar', 'wet.sangetsu.is2071'], w: 914, h: 914, joint: 0.5, jointShade: 0.6, bevel: 0.4, photo: { id: 'painted_plaster_wall', mm: 2200 }, detail: 0.75, bump: 0.12, coat: [0, 0.6] }),
  clothWhite: { kind: 'plain', label: 'ビニールクロス ホワイト', products: ['wall.cloth.white'], photo: { id: 'painted_plaster_wall', mm: 420 }, detail: 0.06, vary: 0, bump: 1.1, roughVary: 0.3, cloud: [0.006, 2400], guess: '織り・凹凸の細かさは見立て' },
  mortex: { kind: 'plain', label: 'モールテックス', products: ['floor.mortex', 'aw.mortex.grey'], photo: { id: 'painted_plaster_wall', mm: 1900 }, detail: 0.42, vary: 0, bump: 0.14, roughVary: 0.9, cloud: [0.045, 900], guess: 'コテむらの強さは職人・見本で変わる' },
  solido600: tile({ label: 'SOLIDO 600×600 灰', products: ['aw.solido', 'acc.solido.grey'], w: 600, h: 600, joint: 3, jointShade: 0.35, photo: { id: 'concrete_floor_02', mm: 1300 }, detail: 0.24, vary: 0.05, bump: 0.6, coat: undefined, bevel: 0.6 }),
  oakVeneer: { kind: 'veneer', label: 'オーク突板 クリア', products: ['door.custom.oak', 'kitchen.custom.oak', 'cup.custom.oak'], photo: { id: 'oak_veneer_01', mm: 1300 }, detail: 0.62, vary: 0.03, bump: 0.5, roughVary: 0.4, leaf: 200, coat: [0.06, 0.45] },
  inoxVib: { kind: 'metal', label: 'ステンレス バイブレーション', products: ['kitchen.hl.line.white', 'kitchen.hl.line.darkgrey', 'kitchen.custom.oak', 'kitchen.custom.mortex'], photo: { id: 'painted_plaster_wall', mm: 300 }, detail: 0, vary: 0, bump: 0, roughVary: 0 },
  oakEnd: { kind: 'end', label: 'オークの木口', products: [], photo: { id: 'oak_veneer_01', mm: 400 }, detail: 0.25, vary: 0, bump: 0.2, roughVary: 0.2 },
  jolypate: { kind: 'plain', label: 'ジョリパット ミーティア 中間グレー', products: ['ext.jp.mid'], photo: { id: 'white_plaster_02', mm: 800 }, detail: 0.16, vary: 0, bump: 1, roughVary: 0.6, cloud: [0.01, 3000], guess: '粒の大きさは見立て' },
};

/** この 12 点が使う写真 */
export const heroPhotoIds = (): string[] => [...new Set(Object.values(HEROES).map((d) => d.photo.id))];

/** 床・壁の割付（コーディネートの「張り方」）。起点は建物の原点（図面の左上の壁の芯）からの mm */
export interface HeroLay {
  /** 板を流す向き: 図面の縦（既定）・横 */
  turn?: boolean;
  /** 板の継ぎ目: 乱尺・半分ずらし・1/3 ずらし */
  stagger?: 'random' | 'half' | 'third';
  ox?: number;
  oy?: number;
}

/** 商品 → 素材を貼る所（コーディネートで選んだとき、その部位に質感を付ける） */
const SLOT: [RegExp, string[]][] = [
  [/^floor\./, ['int.floor']],
  [/^wet\./, ['int.wetFloor']],
  [/^ent\./, ['int.entranceFloor']],
  [/^wall\./, ['int.wall']],
  [/^aw\./, ['int.accentWall']],
  [/^ext\./, ['ext.wall']],
  [/^acc\./, ['ext.accent']],
  [/^door\./, ['int.door']],
  [/^(kitchen|cup)\./, ['int.furniture.cabinet', 'int.furniture.counter']],
];
const BY_PRODUCT = new Map<string, HeroId[]>();
for (const [id, d] of Object.entries(HEROES) as [HeroId, HeroDef][]) for (const p of d.products) BY_PRODUCT.set(p, [...(BY_PRODUCT.get(p) ?? []), id]);

/** その素材が、その質感で描ける作りか（木の床に石の質感を付けない） */
function fits(s: MatSpec, d: HeroDef): boolean {
  if (d.kind === 'metal') return (s.metalness ?? 0) > 0.6;
  if ((s.metalness ?? 0) > 0.6) return false;
  if (d.kind === 'plank') return s.pattern === 'woodFloor';
  if (d.kind === 'tile') return s.pattern === 'tileFloor' || s.pattern === 'solido';
  if (d.kind === 'veneer') return s.pattern === 'wood';
  return s.pattern === 'plaster' || s.pattern === 'stucco' || s.pattern === 'concrete';
}

type Styles = { ext: unknown; int: unknown };
const at = (s: Styles, path: string): MatSpec | undefined => path.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], s) as MatSpec | undefined;

/** 商品を選んだ部位: その商品が 12 点にあれば質感を付け、無ければ（テイストの既定で付いていた）質感を外す */
export function tagProduct(s: Styles, product: string): void {
  for (const [re, paths] of SLOT) {
    if (!re.test(product)) continue;
    for (const p of paths) {
      const m = at(s, p);
      if (!m) continue;
      const id = BY_PRODUCT.get(product)?.find((h) => fits(m, HEROES[h]));
      if (id) m.hero = id;
      // 食器棚の「キッチンと同じ」は、キッチンで付けた質感のまま
      else if (!product.startsWith('cup.') || (m.hero && !fits(m, HEROES[m.hero]))) delete m.hero;
    }
  }
}

/** 白いクロスの明るさか（これより暗い壁・天井のテイストは、グレーの塗り壁の見本） */
const lightTone = (hex?: string): boolean => !!hex && [1, 3, 5].reduce((a, i) => a + parseInt(hex.slice(i, i + 2), 16), 0) / 3 > 205;

/** 商品を選んでいない部位（テイストの既定）: 色・板幅はテイストのまま、いちばん近い 12 点の質感を使う */
export function tagTaste(s: Styles): void {
  const set = (p: string, id: HeroId) => {
    const m = at(s, p);
    if (m && fits(m, HEROES[id])) m.hero = id;
  };
  for (const p of ['int.floor', 'int.wetFloor', 'int.entranceFloor']) {
    set(p, 'oak158');
    set(p, 'denver600');
  }
  for (const p of ['int.wall', 'int.privateWall', 'int.ceiling', 'int.ceilingMain', 'int.privateCeiling']) set(p, lightTone(at(s, p)?.color) ? 'clothWhite' : 'mortex');
  set('int.accentWall', 'mortex');
  for (const p of ['int.accentWall', 'int.door', 'int.furniture.wood', 'int.furniture.cabinet', 'int.furniture.counter', 'ext.entranceDoor']) set(p, 'oakVeneer');
  for (const p of ['int.furniture.counter', 'int.furniture.cabinet']) set(p, 'inoxVib');
  for (const p of ['ext.wall', 'ext.accent']) {
    set(p, 'jolypate');
    set(p, 'solido600');
  }
}

/** 割付を選べる部位 → 素材を貼る所 */
export const LAY_SLOT: Record<string, string> = { floor: 'int.floor', entFloor: 'int.entranceFloor', wetFloor: 'int.wetFloor', accentWall: 'int.accentWall', accent: 'ext.accent' };

/** 選んだ割付を素材に付ける（板・タイルの 12 点だけ） */
export function applyLayouts(s: Styles, lays: Record<string, HeroLay> | undefined): void {
  for (const [cat, lay] of Object.entries(lays ?? {})) {
    const m = LAY_SLOT[cat] ? at(s, LAY_SLOT[cat]) : undefined;
    const k = m?.hero && HEROES[m.hero].kind;
    if (m && (k === 'plank' || k === 'tile')) m.lay = { ...lay };
  }
}
/** その部位に今貼っている 12 点（板・タイル）。割付の欄を出すかどうかに使う */
export function layTarget(s: Styles, cat: string): { def: PlankDef | TileDef; lay: HeroLay } | null {
  const m = LAY_SLOT[cat] ? at(s, LAY_SLOT[cat]) : undefined;
  const d = m?.hero && HEROES[m.hero];
  return m && d && (d.kind === 'plank' || d.kind === 'tile') ? { def: d, lay: m.lay ?? {} } : null;
}

const STAGGER: Record<NonNullable<HeroLay['stagger']>, string> = { random: '乱尺', half: '半分ずらし', third: '1/3ずらし' };
/** 仕様決定書に書く割付（既定のままなら空） */
export function layNote(lay: HeroLay | undefined): string {
  if (!lay) return '';
  const t = [lay.turn ? '張る向き: 図面の横' : '', lay.stagger ? `継ぎ目: ${STAGGER[lay.stagger]}` : '', lay.ox || lay.oy ? `割付の起点: 横${lay.ox ?? 0}・縦${lay.oy ?? 0}mm` : ''].filter(Boolean);
  return t.join('、');
}
