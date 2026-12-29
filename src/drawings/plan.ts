/**
 * プレゼン用の清書平面図（SVG）
 * 部屋を色分けし、壁・建具・室名・帖数・寸法・方位を描く。
 */
import { isMidStair, stairRiseMm } from '../core/midLevels';
import { canopySpan } from '../core/canopy';
import { floorOffsetText, skipDecks, skipLabel, skipMarks, stepLines } from '../core/skipFloor';
import { midDrawnRooms, midHoles, midMarksAbove, midMarksBelow, voidWithoutMid } from '../core/midGeometry';
import { planDimTicks } from '../core/dims';
import { floorName } from '../core/basement';
import { postInWall } from '../core/posts';
import { floorAreaOf, floorAreaSummary, tsuboOf } from '../core/floorArea';
import { countedFloor, countedModel, skyMarks } from '../core/courtyard';
import { displayBuildArea, takeoff } from '../estimate/areas';
import { excludedFromFloorArea, type BuildingModel, type Floor, type RoomType, type Vec2, roomFloorOffsetMm } from '../core/types';
import { stairArrival, stairDrawing, stairFootprint, tiltTransform } from '../core/stairs';
import { leafOf, leafSymbol } from '../core/doorLeaf';
import { pointInPolygon, polygonCentroid } from '../core/geometry';
import { nichesOn } from '../core/niche';
import { isArcChord } from '../core/arcWalls';
import { planFurniture, type PlanItem } from '../scene/furniture';
import { boxAt, boxInside, placeLabel, type LabelBox } from './labelPlace';
import { buildBuilding } from '../scene/building';
import { buildLandscape, planExteriorOf, type LandscapePlan } from '../scene/landscape';
import { EXTERIOR_LABEL } from '../scene/exteriorItems';
import { EXTERIOR_STYLES } from '../styles/presets';
import { wrapSheet, svgTable, boxedTitle, type SheetInfo } from './sheet';

/** 外構（3D と同じ配置: 駐車場・アプローチ・植栽） */
const landscapeCache = new WeakMap<BuildingModel, LandscapePlan | null>();
function landscapeOf(model: BuildingModel): LandscapePlan | null {
  if (landscapeCache.has(model)) return landscapeCache.get(model)!;
  let lp: LandscapePlan | null = null;
  try {
    const ext = EXTERIOR_STYLES[0];
    const { meta } = buildBuilding(model, { exterior: ext });
    lp = buildLandscape(meta, ext, model.site, planExteriorOf(model), undefined, { town: false }).plan;
  } catch {
    lp = null;
  }
  landscapeCache.set(model, lp);
  return lp;
}

/** 樹木: ゆらぎのある輪郭の樹冠 */
function treeSvg(x: number, y: number, r: number, seed: number, trunkX = x, trunkY = y): string {
  const n = 28;
  const pts: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const k = 1 + 0.07 * Math.sin(a * 7 + seed) + 0.04 * Math.sin(a * 13 + seed * 2.3);
    pts.push(`${(x + Math.cos(a) * r * k).toFixed(0)},${(y + Math.sin(a) * r * k).toFixed(0)}`);
  }
  return (
    `<polygon points="${pts.join(' ')}" fill="#d3dfc4" fill-opacity="0.82" stroke="#8ea47c" stroke-width="12"/>` +
    `<circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${(r * 0.55).toFixed(0)}" fill="none" stroke="#a9bb98" stroke-width="7" stroke-dasharray="50 40"/>` +
    `<circle cx="${trunkX.toFixed(0)}" cy="${trunkY.toFixed(0)}" r="45" fill="#8ea47c"/>`
  );
}

/** 車（平面図の記号） */
function carSvg(x: number, y: number, dx: number, dy: number, hl = false): string {
  const L = 4600;
  const W = 1760;
  const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (hl) {
    // 御社の図面: 車は細い破線の外形（ボンネット・キャビン・トランクの 3 分割、タイヤ）
    const d = 'stroke="#444" stroke-width="7" stroke-dasharray="55 35" fill="none"';
    return (
      `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) rotate(${ang.toFixed(1)})">` +
      `<rect x="${-L / 2}" y="${-W / 2}" width="${L}" height="${W}" rx="380" ${d}/>` +
      `<path d="M${-L * 0.22} ${-W / 2 + 120} L${-L * 0.1} ${-W / 2 + 120} L${L * 0.12} ${-W / 2 + 120} L${L * 0.34} ${-W / 2 + 120}" ${d}/>` +
      `<rect x="${-L * 0.2}" y="${-W / 2 + 150}" width="${L * 0.48}" height="${W - 300}" rx="260" ${d}/>` +
      `<line x1="${L * 0.1}" y1="${-W / 2 + 150}" x2="${L * 0.1}" y2="${W / 2 - 150}" ${d}/>` +
      [-1, 1].flatMap((sy) => [-0.3, 0.3].map((k) => `<rect x="${(L * k - 330).toFixed(0)}" y="${(sy * (W / 2 - 140) - 110).toFixed(0)}" width="660" height="220" rx="60" ${d}/>`)).join('') +
      `</g>`
    );
  }
  return (
    `<g transform="translate(${x.toFixed(0)} ${y.toFixed(0)}) rotate(${ang.toFixed(1)})">` +
    `<rect x="${-L / 2}" y="${-W / 2}" width="${L}" height="${W}" rx="420" fill="#fff" stroke="#9a958e" stroke-width="12"/>` +
    `<rect x="${-L * 0.18}" y="${-W / 2 + 160}" width="${L * 0.42}" height="${W - 320}" rx="200" fill="none" stroke="#b5b0a8" stroke-width="10"/>` +
    `<line x1="${L * 0.24}" y1="${-W / 2 + 180}" x2="${L * 0.24}" y2="${W / 2 - 180}" stroke="#b5b0a8" stroke-width="10"/>` +
    `</g>`
  );
}

/** 家具の外形（モデルごとに1回だけ計算） */
const furnitureCache = new WeakMap<BuildingModel, Map<number, PlanItem[]>>();
function furnitureOf(model: BuildingModel, level: number): PlanItem[] {
  let m = furnitureCache.get(model);
  if (!m) {
    try {
      m = planFurniture(model);
    } catch {
      m = new Map();
    }
    furnitureCache.set(model, m);
  }
  return m.get(level) ?? [];
}

/** 家具を平面図の線で描く（高さの低いものから順に重ねる） */
function furnitureSvg(items: PlanItem[], hl = false): string {
  let s = '';
  const sorted = items.slice().sort((a, b) => a.top - b.top);
  for (const it of sorted) {
    const rug = it.key === 'f.rug';
    // 御社の図面は家具を細い線だけで描く（塗りなし）
    const fill = hl ? (rug ? 'none' : '#fff') : rug ? 'none' : it.key === 'f.bedding' || it.key.startsWith('f.fabric') ? '#fdfcfa' : it.key === 'f.counter' || it.key === 'f.cabinet' ? '#f4f1ec' : '#faf8f4';
    const stroke = hl ? (rug ? '#999' : '#444') : rug ? '#bdb5aa' : '#76716a';
    const dash = rug ? ' stroke-dasharray="60 40"' : '';
    if (it.shape === 'circle') {
      s += `<circle cx="${(it.cx * 1000).toFixed(0)}" cy="${(it.cz * 1000).toFixed(0)}" r="${(it.r * 1000).toFixed(0)}" fill="${fill}" stroke="${stroke}" stroke-width="9"${dash}/>`;
      continue;
    }
    const ax = it.ax;
    const az = it.az;
    const bx = -az;
    const bz = ax;
    const hw = (it.w * 1000) / 2;
    const hd = (it.d * 1000) / 2;
    const cx = it.cx * 1000;
    const cz = it.cz * 1000;
    const p = (sa: number, sb: number) => `${(cx + ax * hw * sa + bx * hd * sb).toFixed(0)},${(cz + az * hw * sa + bz * hd * sb).toFixed(0)}`;
    s += `<polygon points="${p(-1, -1)} ${p(1, -1)} ${p(1, 1)} ${p(-1, 1)}" fill="${fill}" stroke="${stroke}" stroke-width="9" stroke-linejoin="round"${dash}/>`;
  }
  return s;
}

const ROOM_COLORS: Partial<Record<RoomType, string>> = {
  ldk: '#f6e7cf',
  living: '#f6e7cf',
  dining: '#f6e7cf',
  kitchen: '#f3e1c4',
  japanese: '#e3e8c8',
  bedroom: '#e3ecf5',
  kids: '#f3e3ea',
  study: '#ece6f3',
  bath: '#dcecf1',
  washroom: '#dcecf1',
  toilet: '#dcecf1',
  entrance: '#e9e6e0',
  hall: '#f1efea',
  stairs: '#efece6',
  closet: '#ece8df',
  storage: '#ece8df',
  balcony: '#e4e4e4',
  porch: '#e4e4e4',
  garage: '#e4e4e4',
  carport: '#e4e4e4',
  parking: '#e4e4e4',
  deck: '#e9dfcf',
  terrace: '#e6e3dd',
  shed: '#ece8df',
  void: '#ffffff',
  other: '#f1efea',
};

/** 床の仕上げ（素材の表現）: 用途ごと */
type FloorFinish = 'wood' | 'tatami' | 'tile' | 'stone' | 'deck' | 'concrete' | 'none';
const FINISH: Partial<Record<RoomType, FloorFinish>> = {
  ldk: 'wood', living: 'wood', dining: 'wood', kitchen: 'wood', bedroom: 'wood', kids: 'wood', study: 'wood', hall: 'wood',
  closet: 'wood', storage: 'wood', other: 'wood', stairs: 'wood',
  japanese: 'tatami',
  bath: 'tile', washroom: 'tile', toilet: 'tile',
  entrance: 'stone', porch: 'stone',
  balcony: 'deck',
  garage: 'concrete', carport: 'concrete', parking: 'concrete', shed: 'concrete',
  deck: 'deck', terrace: 'stone',
  void: 'none',
};
const FINISH_FILL: Record<FloorFinish, string> = {
  wood: '#f1e8da',
  tatami: '#e6e7cb',
  tile: '#eceeef',
  stone: '#e3e0da',
  deck: '#e6ddcf',
  concrete: '#e8e7e4',
  none: '#ffffff',
};
/** 目地・板目のパターン（mm 単位。複数の図を1ページに並べても同じ定義なので ID は共通） */
const PLAN_DEFS =
  '<defs>' +
  '<pattern id="mp-wood-h" patternUnits="userSpaceOnUse" width="1820" height="150"><rect width="1820" height="150" fill="#f1e8da"/><line x1="0" y1="0" x2="1820" y2="0" stroke="#e1d3bf" stroke-width="7"/><line x1="0" y1="0" x2="0" y2="150" stroke="#e6dac8" stroke-width="5"/></pattern>' +
  '<pattern id="mp-wood-v" patternUnits="userSpaceOnUse" width="150" height="1820"><rect width="150" height="1820" fill="#f1e8da"/><line x1="0" y1="0" x2="0" y2="1820" stroke="#e1d3bf" stroke-width="7"/><line x1="0" y1="0" x2="150" y2="0" stroke="#e6dac8" stroke-width="5"/></pattern>' +
  '<pattern id="mp-tile" patternUnits="userSpaceOnUse" width="300" height="300"><rect width="300" height="300" fill="#eceeef"/><path d="M0 0H300M0 0V300" stroke="#dcdfe1" stroke-width="6" fill="none"/></pattern>' +
  '<pattern id="mp-stone" patternUnits="userSpaceOnUse" width="600" height="600"><rect width="600" height="600" fill="#e3e0da"/><path d="M0 0H600M0 0V600" stroke="#d2cec6" stroke-width="7" fill="none"/></pattern>' +
  '<pattern id="mp-deck" patternUnits="userSpaceOnUse" width="1000" height="120"><rect width="1000" height="120" fill="#e6ddcf"/><line x1="0" y1="0" x2="1000" y2="0" stroke="#d3c6b2" stroke-width="10"/></pattern>' +
  '</defs>';

export interface PlanSvgOptions {
  showDims?: boolean;
  showFurnitureHint?: boolean;
  /** 外構（駐車場・植栽）を描く（1階のみ。既定: 描く） */
  showLandscape?: boolean;
  /** 用途別の色分け（既定: 素材の表現） */
  colorCoded?: boolean;
  /** 家具（3D と同じ自動配置）を描く（既定: 描く） */
  showFurniture?: boolean;
  highlightRoomId?: string;
  /** 日照時間などのオーバーレイ（部屋ID → 色） */
  roomTint?: Record<string, string>;
  title?: string;
  /** 接道の表示（既定: 表示） */
  showRoad?: boolean;
  /** 柱（105 角）を描く（平面詳細図の表記。既定: 描かない） */
  showPosts?: boolean;
  /** 図枠（A3・表題欄・面積表・建具表）に入れる。省略時は図枠なし */
  sheet?: SheetInfo;
  /** 建具記号（W1・D1…）を描く（既定: 図枠ありのとき） */
  tags?: boolean;
  /** 断面図の切断線（ワールド m: 法線 (nx, nz)、d = 面上の点·n）。矢印は見る向き（−n） */
  sectionLines?: { nx: number; nz: number; d: number; label: string }[];
  /** 木造モジュールの格子（1 間 = 910 ごとの細い点線）を描く（既定: 図枠ありのとき） */
  showModuleGrid?: boolean;
  /** 背景を方眼紙（半間 455 の薄い格子と、1 間ごとの十字）にする。読み込み直後の確認表示用 */
  paper?: 'white' | 'grid';
  /** 赤で示す位置（木造チェックの「図面で見る」）。線は壁の区間、矩形は部屋・階段・空間 */
  marks?: PlanMark[];
  /**
   * 描き方。hl = 御社の図面の表記（グレーの壁と柱、引違い・縦すべりの窓記号、丸端部の寸法、室名＋(帖)、枠付きの図面名）、
   * color = 床の素材色と家具の色を付けた提案用。既定は hl
   */
  style?: 'hl' | 'color';
}

/** 室名の下に (帖) を書く部屋（御社の図面: 居室・LDK・縁側・納戸・パントリーなど広さを示す部屋。水まわり・ホール・物入には書かない） */
const TATAMI_ROOMS = new Set<RoomType>(['ldk', 'living', 'dining', 'kitchen', 'japanese', 'bedroom', 'kids', 'study', 'other', 'washroom', 'closet', 'storage']);
/** 外部・吹抜の区画（中庭・坪庭・吹抜）: 御社の図面では対角線の × を描く */
const isOpenArea = (r: { type: RoomType; name: string }) => r.type === 'void' || ((r.type === 'balcony' || r.type === 'other') && /中庭|坪庭|パティオ|ライトコート|ドッグラン|吹抜|吹き抜け/.test(r.name));

export interface PlanMark {
  lines?: { a: Vec2; b: Vec2 }[];
  rects?: { minX: number; minY: number; maxX: number; maxY: number }[];
  label?: string;
}

export interface OpeningScheduleEntry {
  id: string;
  tag: string;
  kindJa: string;
  w: number;
  h: number;
  sill: number;
  /** 記号を置く位置（図面 mm。外壁は外側、内壁は +法線側） */
  x: number;
  y: number;
}

const OPENING_KIND_JA: Record<string, string> = { window: '窓', door: '片開き戸', sliding: '引戸', entrance: '玄関戸', open: '開口' };

/** 建具表: 窓は W1…、戸は D1…、開口は O1… の順に番号を付ける */
export function openingSchedule(f: Floor): OpeningScheduleEntry[] {
  const out: OpeningScheduleEntry[] = [];
  const counters: Record<string, number> = { W: 0, D: 0, O: 0 };
  const walls = f.walls.slice().sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  for (const w of walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 1) continue;
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const nx = -uy;
    const ny = ux;
    const sgn = w.exterior ? (w.outsideSign ?? 1) : 1;
    const ops = f.openings.filter((o) => o.wallId === w.id).sort((a, b) => a.t0 - b.t0);
    for (const o of ops) {
      const pre = o.kind === 'window' ? 'W' : o.kind === 'open' ? 'O' : 'D';
      counters[pre]++;
      const tm = (o.t0 + o.t1) / 2;
      const off = w.thickness / 2 + 420;
      out.push({
        id: o.id,
        tag: `${pre}${counters[pre]}`,
        kindJa: o.kind === 'window' && o.interior ? '室内窓' : o.windowStyle === 'hakidashi' ? '掃出し窓' : o.windowStyle === 'koshi' ? '腰窓' : o.windowStyle === 'high' ? '高窓' : o.windowStyle === 'small' ? '小窓' : OPENING_KIND_JA[o.kind] ?? o.kind,
        w: Math.round(o.t1 - o.t0),
        h: Math.round(o.height),
        sill: Math.round(o.sill),
        x: w.a.x + ux * tm + nx * off * sgn,
        y: w.a.y + uy * tm + ny * off * sgn,
      });
    }
  }
  return out;
}

/** 階の床面積（㎡）: 吹抜・バルコニー・ポーチ・車庫を除く（階段室の吹抜は床に数える） */
export function floorArea(f: Floor, floors: Floor[] = []): number {
  return floorAreaOf(f, floors);
}

/** 面積表（階別床面積・延床・建築面積・敷地面積・建蔽率・容積率） */
export function areaTableSvg(model: BuildingModel, x: number, y: number) {
  const rows: string[][] = [];
  // 階の床面積・延床: 図面の面積表の値（読めていれば）。延床は各階の合計（坪も各階の合計。core/floorArea.ts）。
  // 面積表が無いときは形から数える（中庭の真上の、空に開いた区画は入れない）。建築面積も中庭の真上を外した外形で
  const fa = floorAreaSummary(model);
  for (const r of fa.floors) rows.push([`${floorName(r.level)} 床面積`, `${r.area.toFixed(2)} ㎡`, `${r.tsubo.toFixed(2)} 坪`]);
  const total = fa.total;
  rows.push(['延床面積', `${total.toFixed(2)} ㎡`, `${fa.totalTsubo.toFixed(2)} 坪`]);
  if (fa.garageIncluded > 0.5) rows.push(['　うち車庫', `${fa.garageIncluded.toFixed(2)} ㎡`, `${tsuboOf(fa.garageIncluded).toFixed(2)} 坪`]);
  // 建築面積: 面積表の値、無ければ各階の外形を真上から重ねた面積（提案資料の建築概要・見積の拾いと同じ。estimate/areas.ts の displayBuildArea）
  const bld = displayBuildArea(model).area;
  rows.push(['建築面積', `${bld.toFixed(2)} ㎡`, `${tsuboOf(bld).toFixed(2)} 坪`]);
  const site = model.site?.areaM2;
  if (site) {
    rows.push(['敷地面積', `${site.toFixed(2)} ㎡`, `${tsuboOf(site).toFixed(2)} 坪`]);
    rows.push(['建蔽率', `${((bld / site) * 100).toFixed(1)} %`, '']);
    rows.push(['容積率', `${((total / site) * 100).toFixed(1)} %`, '']);
  }
  // 外壁面積・屋根面積（積算の拾いと同じ計算）
  try {
    const tk = takeoff(model, { grade: 'P', eavesMm: 100, pitch: 0.5, roofType: 'shed', solido: 'none' });
    rows.push(['外壁面積', `${tk.extWall.toFixed(1)} ㎡`, '']);
    rows.push(['屋根面積', `${tk.roofArea.toFixed(1)} ㎡`, '']);
  } catch {
    // 拾えない図面ではこの行を出さない
  }
  return svgTable(x, y, '面積表', [{ label: '項目', w: 3400 }, { label: '㎡', w: 2600, align: 'right' }, { label: '坪', w: 2400, align: 'right' }], rows, { fontSize: 260, rowH: 440 });
}

/** 建具表（この階） */
export function openingTableSvg(f: Floor, x: number, y: number, maxRows = 22) {
  const sch = openingSchedule(f);
  const rows = sch.slice(0, maxRows).map((e) => [e.tag, e.kindJa, `${e.w}`, `${e.h}`, e.sill ? `${e.sill}` : '-']);
  if (sch.length > maxRows) rows.push([`ほか ${sch.length - maxRows}`, '', '', '', '']);
  return svgTable(x, y, `建具表（${floorName(f.level)}）`, [{ label: '記号', w: 1300, align: 'center' }, { label: '種別', w: 2900 }, { label: 'W', w: 1300, align: 'right' }, { label: 'H', w: 1300, align: 'right' }, { label: '腰高', w: 1600, align: 'right' }], rows, { fontSize: 240, rowH: 400 });
}

export interface PlanParts {
  inner: string;
  vb: { x: number; y: number; w: number; h: number };
  defs: string;
}

export function floorPlanSvg(model: BuildingModel, f: Floor, opts: PlanSvgOptions = {}): string {
  const parts = floorPlanParts(model, f, opts);
  if (opts.sheet) {
    const at = areaTableSvg(model, 0, 0);
    const ot = openingTableSvg(countedFloor(model, f), 0, at.h + 700);
    const right = { svg: at.svg + ot.svg, w: Math.max(at.w, ot.w), h: at.h + 700 + ot.h };
    return wrapSheet(parts.inner, parts.vb, opts.sheet, { right, defs: parts.defs });
  }
  const vb = parts.vb;
  // 方眼紙: 半間（455）の薄い線と、1 間（910）の交点に小さな十字。格子は図面のモジュール（通り芯）に合わせる
  let paper = '';
  if (opts.paper === 'grid') {
    const mod = model.module;
    const step = mod?.size ?? 910;
    const half = step / 2;
    const px = ((mod?.phaseX ?? 0) % step + step) % step;
    const py = ((mod?.phaseY ?? 0) % step + step) % step;
    const id = `mp-paper-${f.level}`;
    paper =
      `<defs><pattern id="${id}" patternUnits="userSpaceOnUse" width="${step}" height="${step}" x="${px}" y="${py}">` +
      `<rect width="${step}" height="${step}" fill="#fbfbf9"/>` +
      `<path d="M${half} 0V${step}M0 ${half}H${step}" stroke="#e6ebef" stroke-width="5" fill="none"/>` +
      `<path d="M0 0H${step}M0 0V${step}" stroke="#d3dbe3" stroke-width="6" fill="none"/>` +
      `<path d="M0 ${-120}V120M${-120} 0H120M${step} ${-120}V120M${step - 120} 0H${step + 120}M0 ${step - 120}V${step + 120}M${-120} ${step}H120M${step} ${step - 120}V${step + 120}M${step - 120} ${step}H${step + 120}" stroke="#aebbc8" stroke-width="9" fill="none"/>` +
      `</pattern></defs>`;
  }
  const bg = opts.paper === 'grid' ? `url(#mp-paper-${f.level})` : '#fff';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb.x} ${vb.y} ${vb.w} ${vb.h}" font-family="'Noto Sans JP','Hiragino Sans','Yu Gothic',sans-serif">${parts.defs}${paper}<rect x="${vb.x}" y="${vb.y}" width="${vb.w}" height="${vb.h}" fill="${bg}"/>${parts.inner}</svg>`;
}

/** 平面図の中身（図枠に流し込む用）。図枠に入れる時は外構・道路を描かない（図面としての密度を優先） */
export function floorPlanParts(model: BuildingModel, f: Floor, opts: PlanSvgOptions = {}): PlanParts {
  // 図枠に入れるとき（御社の提案図面）: 敷地境界線と車は描く（紙いっぱいに敷地が載る）。舗装の塗りは描かない
  const sheetMode = !!opts.sheet;
  const hl = (opts.style ?? 'hl') === 'hl';
  // 中庭の真上の「部屋ではない区画」は、部屋として描かない（3D と同じ判定）。外構・家具は元のモデルで作る（どちらも同じ判定を中で通す）
  const counted = countedModel(model);
  f = countedFloor(model, f);
  const pts = f.outline.flat().concat(f.walls.flatMap((w) => [w.a, w.b]));
  const minX = Math.min(...pts.map((p) => p.x));
  const maxX = Math.max(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  const maxY = Math.max(...pts.map((p) => p.y));
  const pad = 2300;
  const vb = { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 + 900 };
  let s = '';
  /** 上の階の吹抜の範囲（「上部吹抜」の文字を、室名のあとで置く）。中庭の真上（この階には床が無い）は「中庭（上は空）」「吹抜（屋根なし）」 */
  const voidLabels: { poly: Vec2[]; text: string; size?: number; at?: Vec2 }[] = [];
  /** 途中の高さの床（core/midGeometry.ts）を部屋として足した、描くための部屋。途中の床が無ければ f.rooms のまま */
  /** 途中の床の中の、上から k の所（狭い床に 2 行並べるので、文字の場所は決め打ち） */
  const midAt = (poly: Vec2[], k: number, dy: number): Vec2 => {
    const ys = poly.map((p) => p.y);
    return { x: polygonCentroid(poly).x, y: Math.min(...ys) + (Math.max(...ys) - Math.min(...ys)) * k + dy };
  };
  const drawnRooms = midDrawnRooms(counted, f);
  const decks = skipDecks(counted);
  const skip = decks.length ? skipMarks(counted, f) : null;
  const land = f.level === 1 && opts.showLandscape !== false ? landscapeOf(model) : null;
  // 外構の舗装（駐車場・アプローチ）と車
  if (land) {
    if (!sheetMode)
      for (const pv of land.paving) {
        const pts = pv.pts.map((q) => `${(q.x * 1000).toFixed(0)},${(q.z * 1000).toFixed(0)}`).join(' ');
        // 庭のウッドデッキは木の色（板の向きまでは描かない）
        s += pv.key === 'l.approach' ? `<polygon points="${pts}" fill="url(#mp-stone)" stroke="#c9c4bc" stroke-width="10"/>` : pv.key === 'l.deck' ? `<polygon points="${pts}" fill="#e8dccb" stroke="#c4b49c" stroke-width="10"/>` : `<polygon points="${pts}" fill="#ebe9e5" stroke="#cfcbc4" stroke-width="10"/>`;
      }
    for (const c of land.cars) s += carSvg(c.x * 1000, c.z * 1000, c.dirX, c.dirZ, hl);
    // 手で置いた外構の物（フェンス・BBQ・ベンチ・物置など）: 向きに沿った長方形と名前
    for (const it of land.items) {
      const cx = it.x * 1000;
      const cy = it.z * 1000;
      const w = it.w * 1000;
      const d = Math.max(it.d, 0.12) * 1000;
      const fill = it.kind === 'fence' ? '#8a6a4a' : it.kind === 'planter' ? '#c9d8b8' : '#fff';
      s += `<g transform="translate(${cx.toFixed(0)} ${cy.toFixed(0)}) rotate(${it.rot.toFixed(0)})"><rect x="${(it.kind === 'fence' ? 0 : -w / 2).toFixed(0)}" y="${(-d / 2).toFixed(0)}" width="${w.toFixed(0)}" height="${d.toFixed(0)}" fill="${fill}" stroke="#333" stroke-width="8"/></g>`;
      if (it.kind !== 'fence' && it.kind !== 'light') s += `<text x="${cx.toFixed(0)}" y="${(cy + d / 2 + 180).toFixed(0)}" font-size="130" text-anchor="middle" fill="#555">${EXTERIOR_LABEL[it.kind].replace(/（.*$/, '')}</text>`;
    }
  }
  // 部屋
  for (const r of drawnRooms) {
    const fin = FINISH[r.type] ?? 'wood';
    const xs0 = r.polygon.map((p) => p.x);
    const ys0 = r.polygon.map((p) => p.y);
    const wide = Math.max(...xs0) - Math.min(...xs0) >= Math.max(...ys0) - Math.min(...ys0);
    const pat = fin === 'wood' ? `url(#mp-wood-${wide ? 'h' : 'v'})` : fin === 'tile' ? 'url(#mp-tile)' : fin === 'stone' ? 'url(#mp-stone)' : fin === 'deck' ? 'url(#mp-deck)' : FINISH_FILL[fin];
    const fill = opts.roomTint?.[r.id] ?? (opts.colorCoded ? ROOM_COLORS[r.type] ?? '#f1efea' : hl ? '#fff' : pat);
    const stroke = opts.highlightRoomId === r.id ? '#d9822b' : 'none';
    s += `<polygon points="${r.polygon.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}" fill="${fill}" stroke="${stroke}" stroke-width="${stroke === 'none' ? 0 : 60}"/>`;
    if (hl && isOpenArea(r)) {
      // 中庭・吹抜: 外接枠の対角線（御社の図面の表記）
      const x0 = Math.min(...xs0);
      const x1 = Math.max(...xs0);
      const y0 = Math.min(...ys0);
      const y1 = Math.max(...ys0);
      s += `<path d="M${x0.toFixed(0)} ${y0.toFixed(0)}L${x1.toFixed(0)} ${y1.toFixed(0)}M${x1.toFixed(0)} ${y0.toFixed(0)}L${x0.toFixed(0)} ${y1.toFixed(0)}" fill="none" stroke="#333" stroke-width="5"/>`;
    }
    if (r.type === 'japanese') {
      // 畳割り（簡易）
      const xs = r.polygon.map((p) => p.x);
      const ys = r.polygon.map((p) => p.y);
      const x0 = Math.min(...xs);
      const x1 = Math.max(...xs);
      const y0 = Math.min(...ys);
      const y1 = Math.max(...ys);
      const tc = hl ? '#999' : '#b9bf96';
      for (let x = x0 + 910; x < x1 - 100; x += 910) s += `<line x1="${x}" y1="${y0}" x2="${x}" y2="${y1}" stroke="${tc}" stroke-width="${hl ? 7 : 12}"/>`;
      for (let y = y0 + 1820; y < y1 - 100; y += 1820) s += `<line x1="${x0}" y1="${y}" x2="${x1}" y2="${y}" stroke="${tc}" stroke-width="${hl ? 7 : 12}"/>`;
    }
  }
  // 途中の高さの床: 縁の手すりの線と高さ（下の階の床から）
  for (const m of midMarksBelow(counted, f)) {
    for (const [a, b] of m.guards) s += `<line x1="${a.x.toFixed(0)}" y1="${a.y.toFixed(0)}" x2="${b.x.toFixed(0)}" y2="${b.y.toFixed(0)}" stroke="#333" stroke-width="22"/>`;
    voidLabels.push({ poly: m.polygon, text: m.text, size: 150, at: midAt(m.polygon, 0.5, 270) }); // 真ん中の室名の下
  }
  // 中庭の真上（この階には床も屋根も無い）: 対角線の ×（中庭・吹抜と同じ表記）と、「中庭（上は空）」「吹抜（屋根なし）」の文字
  for (const m of skyMarks(f)) {
    if (m.polygon.length < 3) continue;
    const mx = m.polygon.map((p) => p.x);
    const my = m.polygon.map((p) => p.y);
    const x0 = Math.min(...mx).toFixed(0);
    const x1 = Math.max(...mx).toFixed(0);
    const y0 = Math.min(...my).toFixed(0);
    const y1 = Math.max(...my).toFixed(0);
    s += `<path d="M${x0} ${y0}L${x1} ${y1}M${x1} ${y0}L${x0} ${y1}" fill="none" stroke="${hl ? '#333' : '#8a8a8a'}" stroke-width="5"/>`;
    // 文字は室名と同じ大きさ（お客様が「部屋ではなく中庭」と読めるように。下の階の中庭の室名と揃える）
    voidLabels.push({ poly: m.polygon, text: m.label, size: 240 });
  }
  // 上の階の吹抜（この階から見上げる範囲）: 破線で囲み「上部吹抜」（木造の平面図の一般的な表記。御社の図面も同じ）
  {
    const upperF = counted.floors.find((u) => u.level === f.level + 1);
    const midOver = midMarksAbove(counted, f);
    const haloS = `stroke="#fff" stroke-width="40" stroke-linejoin="round" paint-order="stroke"`;
    if (upperF)
      for (const v of upperF.rooms) {
        if (v.type !== 'void' || v.polygon.length < 3) continue;
        const open = midOver.length ? voidWithoutMid(v.polygon, midHoles(counted, upperF)) : v.polygon;
        const pts = open.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ');
        s += `<polygon points="${pts}" fill="none" stroke="#333" stroke-width="${hl ? 7 : 9}" stroke-dasharray="150 90"/>`;
        // 「上部吹抜」の文字は、室名を置いたあとで、室名・家具と重ならない所に置く（下の室名の所）
        voidLabels.push({ poly: open, text: '上部吹抜' });
      }
    // 頭の上を渡る途中の高さの床（この階の床からの高さ）
    for (const m of midOver) {
      s += `<polygon points="${m.polygon.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}" fill="none" stroke="#333" stroke-width="${hl ? 7 : 9}" stroke-dasharray="150 90"/>`;
      voidLabels.push({ poly: m.polygon, text: `上部${m.name}`, size: 150, at: midAt(m.polygon, 0.2, 0) }, { poly: m.polygon, text: m.text, size: 150, at: midAt(m.polygon, 0.2, 190) });
    }
    // 頭の上を渡るスキップフロア（上の階の図の部屋）
    for (const d of skip?.over ?? []) {
      s += `<polygon points="${d.room.polygon.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}" fill="none" stroke="#333" stroke-width="${hl ? 7 : 9}" stroke-dasharray="150 90"/>`;
      voidLabels.push({ poly: d.room.polygon, text: `上部 ${d.room.name}`, size: 150, at: midAt(d.room.polygon, 0.12, 60) }, { poly: d.room.polygon, text: skipLabel(d), size: 150, at: midAt(d.room.polygon, 0.12, 250) });
    }
    // 手で足した庇: 壁の外面から出る範囲を破線で（平面図の庇の表記）
    for (const c of model.canopies ?? []) {
      if (c.level !== f.level) continue;
      const w = f.walls.find((x) => x.id === c.wallId);
      if (!w) continue;
      const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
      const ux = (w.b.x - w.a.x) / L;
      const uy = (w.b.y - w.a.y) / L;
      let sg = w.outsideSign ?? 0;
      if (!sg) {
        const mid = { x: w.a.x + ux * ((c.t0 + c.t1) / 2), y: w.a.y + uy * ((c.t0 + c.t1) / 2) };
        const inside = (k: number) => f.outline.some((l) => pointInPolygon({ x: mid.x - uy * k * (w.thickness / 2 + 350), y: mid.y + ux * k * (w.thickness / 2 + 350) }, l));
        sg = inside(1) && !inside(-1) ? -1 : 1;
      }
      const nx = -uy * sg;
      const ny = ux * sg;
      const [t0, t1] = canopySpan(c, L);
      const d0 = w.thickness / 2;
      const d1 = d0 + c.depth;
      const P = (t: number, d: number) => `${(w.a.x + ux * t + nx * d).toFixed(0)},${(w.a.y + uy * t + ny * d).toFixed(0)}`;
      s += `<polygon points="${[P(t0, d0), P(t1, d0), P(t1, d1), P(t0, d1)].join(' ')}" fill="none" stroke="#555" stroke-width="${hl ? 6 : 8}" stroke-dasharray="120 70"/>`;
      if (t1 - t0 >= 900 && c.depth >= 600) {
        const cx = w.a.x + ux * ((t0 + t1) / 2) + nx * ((d0 + d1) / 2);
        const cy = w.a.y + uy * ((t0 + t1) / 2) + ny * ((d0 + d1) / 2);
        s += `<text x="${cx.toFixed(0)}" y="${(cy + 50).toFixed(0)}" font-size="140" text-anchor="middle" fill="#555" ${haloS}>庇</text>`;
      }
    }
    // 床の段差の線（小上がり・ダウンリビングの框）: 床の高さが違う部屋どうしの境。壁がある所は壁の線が上に描かれる
    for (const r of f.rooms) {
      if (!r.floorOffset) continue;
      const here = roomFloorOffsetMm(r);
      const P = r.polygon;
      for (let i = 0; i < P.length; i++) {
        const a = P[i];
        const b = P[(i + 1) % P.length];
        const L = Math.hypot(b.x - a.x, b.y - a.y);
        if (L < 200) continue;
        const nx = -(b.y - a.y) / L;
        const ny = (b.x - a.x) / L;
        const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const inSide = pointInPolygon({ x: m.x + nx * 150, y: m.y + ny * 150 }, P) ? 1 : -1;
        const other = f.rooms.find((q) => q !== r && pointInPolygon({ x: m.x - nx * inSide * 200, y: m.y - ny * inSide * 200 }, q.polygon));
        if (!other || Math.abs(roomFloorOffsetMm(other) - here) < 20) continue;
        const lowSide = roomFloorOffsetMm(other) < here ? -inSide : inSide;
        s += `<line x1="${a.x.toFixed(0)}" y1="${a.y.toFixed(0)}" x2="${b.x.toFixed(0)}" y2="${b.y.toFixed(0)}" stroke="#222" stroke-width="10"/>`;
        s += `<line x1="${(a.x + nx * lowSide * 70).toFixed(0)}" y1="${(a.y + ny * lowSide * 70).toFixed(0)}" x2="${(b.x + nx * lowSide * 70).toFixed(0)}" y2="${(b.y + ny * lowSide * 70).toFixed(0)}" stroke="#222" stroke-width="4"/>`;
      }
    }
  }
  // スキップフロアの縁の手すりと、上り下りの段（段数は高低差からの推定）
  for (const [a, b] of skip?.guards ?? []) s += `<line x1="${a.x.toFixed(0)}" y1="${a.y.toFixed(0)}" x2="${b.x.toFixed(0)}" y2="${b.y.toFixed(0)}" stroke="#333" stroke-width="22"/>`;
  for (const st of skip?.steps ?? []) {
    const l = stepLines(st);
    const ink = hl ? '#111' : '#777';
    if (st.treads.length) s += `<rect x="${st.rect.minX.toFixed(0)}" y="${st.rect.minY.toFixed(0)}" width="${(st.rect.maxX - st.rect.minX).toFixed(0)}" height="${(st.rect.maxY - st.rect.minY).toFixed(0)}" fill="${hl ? '#fff' : '#f7f5f0'}" stroke="none"/>`;
    for (const [a, b] of l.lines) s += `<line x1="${a.x.toFixed(0)}" y1="${a.y.toFixed(0)}" x2="${b.x.toFixed(0)}" y2="${b.y.toFixed(0)}" stroke="${ink}" stroke-width="${hl ? 6 : 8}"/>`;
    const n = { x: -st.dir.y, y: st.dir.x };
    const tip = [l.to, { x: l.to.x - st.dir.x * 110 + n.x * 45, y: l.to.y - st.dir.y * 110 + n.y * 45 }, { x: l.to.x - st.dir.x * 110 - n.x * 45, y: l.to.y - st.dir.y * 110 - n.y * 45 }];
    s += `<line x1="${l.from.x.toFixed(0)}" y1="${l.from.y.toFixed(0)}" x2="${l.to.x.toFixed(0)}" y2="${l.to.y.toFixed(0)}" stroke="${ink}" stroke-width="${hl ? 8 : 10}"/>`;
    s += `<polygon points="${tip.map((q) => `${q.x.toFixed(0)},${q.y.toFixed(0)}`).join(' ')}" fill="${ink}"/>`;
    s += `<text transform="translate(${(l.at.x + n.x * 130).toFixed(0)} ${(l.at.y + n.y * 130).toFixed(0)}) rotate(${st.dir.y ? 90 : 0})" font-size="${hl ? 140 : 150}" text-anchor="middle" dominant-baseline="middle" fill="${ink}" stroke="#fff" stroke-width="40" paint-order="stroke">${l.text}</text>`;
  }
  // 家具
  if (opts.showFurniture !== false) s += furnitureSvg(furnitureOf(model, f.level), hl);
  // 階段（CAD の表記: 段鼻の線・側桁・歩行線（○→矢じり）・UP/DN と段数・切断線。切断線より上は破線）
  // 下の階から昇ってくる階段で、この階の「降りる階段」として持っていないもの（3 階建ての途中の階）。切り替え: globalThis.__NO_PLAN_ARRIVAL
  const lower = (globalThis as { __NO_PLAN_ARRIVAL?: boolean }).__NO_PLAN_ARRIVAL ? undefined : model.floors.find((q) => q.level === f.level - 1);
  const ups = f.stairs.filter((q) => q.goesUp && !isMidStair(q));
  const arrivals = (lower?.stairs ?? []).flatMap((lo) => {
    if (!lo.goesUp || isMidStair(lo)) return [];
    const area = (q: typeof lo) => (q.maxX - q.minX) * (q.maxY - q.minY);
    const drawn = f.stairs.some((q) => {
      const ix = Math.min(q.maxX, lo.maxX) - Math.max(q.minX, lo.minX);
      const iy = Math.min(q.maxY, lo.maxY) - Math.max(q.minY, lo.minY);
      return !q.goesUp && ix > 0 && iy > 0 && ix * iy > Math.min(area(q), area(lo)) * 0.3;
    });
    const a = drawn ? null : stairArrival(lo, stairRiseMm(lo, lower, lower!.height || 2900), ups, f.height || 2900);
    return a ? [{ lo, a }] : [];
  });
  for (const { lo, a } of arrivals) {
    const ink = hl ? '#111' : '#777';
    if (!hl) for (const r of [...stairFootprint(lo), ...(a.up ? [a.up.stair] : [])]) s += `<rect x="${r.minX}" y="${r.minY}" width="${r.maxX - r.minX}" height="${r.maxY - r.minY}" fill="#f7f5f0" stroke="none"/>`;
    for (const q of a.lines) s += `<line x1="${q.a.x.toFixed(0)}" y1="${q.a.y.toFixed(0)}" x2="${q.b.x.toFixed(0)}" y2="${q.b.y.toFixed(0)}" stroke="${ink}" stroke-width="${hl ? 6 : 8}"/>`;
  }
  /** 降りる階段の歩行線・○・矢じり・文字は、重なる昇る階段の下地より上に描く */
  const arrivalMarks = arrivals
    .map(({ a }) => {
      const ink = hl ? '#111' : '#777';
      return (
        `<path d="${a.walkPath}" fill="none" stroke="${ink}" stroke-width="${hl ? 8 : 10}" stroke-linejoin="round"/>` +
        `<circle cx="${a.start.x.toFixed(0)}" cy="${a.start.y.toFixed(0)}" r="${hl ? 45 : 50}" fill="#fff" stroke="${ink}" stroke-width="${hl ? 8 : 10}"/>` +
        `<polygon points="${a.arrow.map((q) => `${q.x.toFixed(0)},${q.y.toFixed(0)}`).join(' ')}" fill="${ink}"/>` +
        `<text transform="translate(${a.label.x.toFixed(0)} ${a.label.y.toFixed(0)}) rotate(${a.label.angle})" font-size="${hl ? 150 : 160}" text-anchor="middle" dominant-baseline="middle" fill="${ink}"${hl ? '' : ' stroke="#fff" stroke-width="40" paint-order="stroke"'}>${a.label.text}</text>`
      );
    })
    .join('');
  for (const st of f.stairs) {
    // 途中の高さの床から昇る階段は、この階では頭の上（上の階の図に描く）
    if (st.goesUp && isMidStair(st) && st.fromMid != null) continue;
    const dr = stairDrawing(st, stairRiseMm(st, st.goesUp ? f : model.floors.find((q) => q.level === f.level - 1), f.height || 2900), { cut: hl || arrivals.some(({ a }) => a.up?.stair === st) });
    // 下からの階段が見えている所では、切断線より上の破線と、その先の歩行線を描かない
    for (const { a } of arrivals) {
      const hidden = (q: { a: { x: number; y: number }; b: { x: number; y: number }; above: boolean }) => q.above && a.covers({ x: (q.a.x + q.b.x) / 2, y: (q.a.y + q.b.y) / 2 });
      dr.risers = dr.risers.filter((q) => !hidden(q));
      dr.edges = dr.edges.filter((q) => !hidden(q));
      if (a.up?.stair === st) Object.assign(dr, { walkPath: a.up.walkPath, arrow: a.up.arrow });
    }
    const ink = hl ? "#111" : "#777";
    const thin = hl ? 6 : 8;
    const seg = (q: { a: { x: number; y: number }; b: { x: number; y: number }; above: boolean }, wd: number) =>
      `<line x1="${q.a.x.toFixed(0)}" y1="${q.a.y.toFixed(0)}" x2="${q.b.x.toFixed(0)}" y2="${q.b.y.toFixed(0)}" stroke="${q.above ? "#999" : ink}" stroke-width="${wd}"${q.above ? " stroke-dasharray=\"70 50\"" : ""}/>`;
    if (st.tilt) s += `<g transform="${tiltTransform(st)}">`;
    // 下地（塗り）: 御社の図面は塗りなし。提案図面では薄く
    if (!hl && !arrivals.some(({ a }) => a.up?.stair === st)) s += `<rect x="${st.minX}" y="${st.minY}" width="${st.maxX - st.minX}" height="${st.maxY - st.minY}" fill="#f7f5f0" stroke="none"/>`;
    if (dr.well) s += `<rect x="${dr.well.minX.toFixed(0)}" y="${dr.well.minY.toFixed(0)}" width="${(dr.well.maxX - dr.well.minX).toFixed(0)}" height="${(dr.well.maxY - dr.well.minY).toFixed(0)}" fill="${hl ? "#fff" : "#ece9e2"}" stroke="${ink}" stroke-width="${thin}"/>`;
    if (dr.wall) s += `<rect x="${dr.wall.minX.toFixed(0)}" y="${dr.wall.minY.toFixed(0)}" width="${(dr.wall.maxX - dr.wall.minX).toFixed(0)}" height="${(dr.wall.maxY - dr.wall.minY).toFixed(0)}" fill="${hl ? "#151515" : "#2b2b2b"}" stroke="none"/>`;
    for (const e of dr.edges) s += seg(e, hl ? 8 : 10);
    for (const r of dr.risers) s += seg(r, thin);
    s += `<path d="${dr.walkPath}" fill="none" stroke="${ink}" stroke-width="${hl ? 8 : 10}" stroke-linejoin="round"/>`;
    s += `<circle cx="${dr.start.x.toFixed(0)}" cy="${dr.start.y.toFixed(0)}" r="${hl ? 45 : 50}" fill="#fff" stroke="${ink}" stroke-width="${hl ? 8 : 10}"/>`;
    s += `<polygon points="${dr.arrow.map((q) => `${q.x.toFixed(0)},${q.y.toFixed(0)}`).join(" ")}" fill="${ink}"/>`;
    if (dr.cut) s += `<polyline points="${dr.cut.map((q) => `${q.x.toFixed(0)},${q.y.toFixed(0)}`).join(" ")}" fill="none" stroke="${ink}" stroke-width="7"/>`;
    s += `<text transform="translate(${dr.label.x.toFixed(0)} ${dr.label.y.toFixed(0)}) rotate(${dr.label.angle.toFixed(0)})" font-size="${hl ? 150 : 160}" text-anchor="middle" dominant-baseline="middle" fill="${ink}"${hl ? "" : ` stroke="#fff" stroke-width="40" paint-order="stroke"`}>${dr.label.text}</text>`;
    if (st.tilt) s += '</g>';
  }
  s += arrivalMarks;
  // 木造モジュールの格子（1 間ごと。部屋の上・壁の下に薄く）
  const mod = model.module;
  if (mod && (opts.showModuleGrid ?? false)) {
    const step = mod.size;
    const gx0 = mod.phaseX + Math.floor((minX - mod.phaseX) / step) * step;
    const gy0 = mod.phaseY + Math.floor((minY - mod.phaseY) / step) * step;
    let g = '';
    for (let x = gx0; x <= maxX + step; x += step) g += `M${x.toFixed(0)} ${(minY - 600).toFixed(0)}V${(maxY + 600).toFixed(0)}`;
    for (let y = gy0; y <= maxY + step; y += step) g += `M${(minX - 600).toFixed(0)} ${y.toFixed(0)}H${(maxX + 600).toFixed(0)}`;
    s += `<path d="${g}" fill="none" stroke="#9b9589" stroke-width="7" stroke-dasharray="70 90" stroke-opacity="0.55"/>`;
  }
  // 壁（開口部を抜いて描く）
  for (const w of f.walls) {
    const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
    if (L < 1) continue;
    const ux = (w.b.x - w.a.x) / L;
    const uy = (w.b.y - w.a.y) / L;
    const nx = -uy;
    const ny = ux;
    const ops = f.openings.filter((o) => o.wallId === w.id).sort((a, b) => a.t0 - b.t0);
    const solid: [number, number][] = [];
    let cur = 0;
    for (const o of ops) {
      if (o.t0 > cur) solid.push([cur, o.t0]);
      cur = Math.max(cur, o.t1);
    }
    if (cur < L) solid.push([cur, L]);
    const h = w.thickness / 2;
    // 腰壁・手すり壁（天端 1.5m 未満）: 平面図は床から 1m ほどで切った図なので、切られない低い壁は塗りつぶさず、
    // 薄い色の帯に輪郭線で描く（黒塗りにすると天井までの壁に見えて、開いた空間が閉じて読める）
    const low = !w.exterior && w.topMm != null && w.topMm < 1500;
    // R 壁の弦: 両端を円の半径の向きに切って、隣の弦とすき間なくつなぐ（腰壁は、弦ごとの輪郭ではなく内外の 2 本の線で）
    if (isArcChord(w) && ops.length === 0) {
      const c = w.arc!;
      const rad = (q: { x: number; y: number }) => {
        const l = Math.hypot(q.x - c.cx, q.y - c.cy) || 1;
        return { x: (q.x - c.cx) / l, y: (q.y - c.cy) / l };
      };
      const ra = rad(w.a);
      const rb = rad(w.b);
      const pt = (q: { x: number; y: number }, r: { x: number; y: number }, sgn: number) => `${(q.x + r.x * h * sgn).toFixed(0)},${(q.y + r.y * h * sgn).toFixed(0)}`;
      const quad = `${pt(w.a, ra, 1)} ${pt(w.b, rb, 1)} ${pt(w.b, rb, -1)} ${pt(w.a, ra, -1)}`;
      if (low) {
        const ln = (p0: string, p1: string) => `<line x1="${p0.split(',')[0]}" y1="${p0.split(',')[1]}" x2="${p1.split(',')[0]}" y2="${p1.split(',')[1]}" stroke="#151515" stroke-width="10" stroke-linecap="round"/>`;
        s += `<polygon points="${quad}" fill="#d9d2c4" stroke="#d9d2c4" stroke-width="3"/>`;
        s += ln(pt(w.a, ra, 1), pt(w.b, rb, 1)) + ln(pt(w.a, ra, -1), pt(w.b, rb, -1));
        if (!w.joinedA) s += ln(pt(w.a, ra, 1), pt(w.a, ra, -1));
        if (!w.joinedB) s += ln(pt(w.b, rb, 1), pt(w.b, rb, -1));
      } else {
        s += hl ? `<polygon points="${quad}" fill="#151515" stroke="#151515" stroke-width="4"/>` : `<polygon points="${quad}" fill="#2b2b2b" stroke="#2b2b2b" stroke-width="3"/>`;
      }
      continue;
    }
    for (const [t0, t1] of solid) {
      const p = (t: number, sgn: number) => `${(w.a.x + ux * t + nx * h * sgn).toFixed(0)},${(w.a.y + uy * t + ny * h * sgn).toFixed(0)}`;
      if (low) {
        s += `<polygon points="${p(t0, 1)} ${p(t1, 1)} ${p(t1, -1)} ${p(t0, -1)}" fill="#d9d2c4" stroke="#151515" stroke-width="10"/>`;
        continue;
      }
      // 御社の提案図面（1/100）: 壁は黒塗り（柱・間柱は描かない。柱は平面詳細図 1/50 の表記）
      s += hl ? `<polygon points="${p(t0, 1)} ${p(t1, 1)} ${p(t1, -1)} ${p(t0, -1)}" fill="#151515" stroke="#151515" stroke-width="4"/>` : `<polygon points="${p(t0, 1)} ${p(t1, 1)} ${p(t1, -1)} ${p(t0, -1)}" fill="#2b2b2b"/>`;
    }
    // ニッチ（壁のくぼみ）: 部屋に開いた側から、くぼみの奥行だけ壁の塗りを抜く
    for (const c of low ? [] : nichesOn(f, w, ops)) {
      const sg = nx * c.niche.dir.x + ny * c.niche.dir.y > 0 ? -1 : 1;
      const deep = Math.min(c.niche.depth, w.thickness - 25);
      const p = (t: number, d: number) => `${(w.a.x + ux * t + nx * (h - d) * sg).toFixed(0)},${(w.a.y + uy * t + ny * (h - d) * sg).toFixed(0)}`;
      s += `<polygon points="${p(c.op.t0, -4)} ${p(c.op.t1, -4)} ${p(c.op.t1, deep)} ${p(c.op.t0, deep)}" fill="#fff"/>`;
    }
    // 柱（105 角）: 平面詳細図の表記（showPosts のときだけ）。腰壁には柱を描かない
    if (hl && opts.showPosts && !low) {
      const posts: number[] = [0, L];
      for (const o of ops) if (o.kind === 'window') posts.push(o.t0, o.t1);
      for (const t of posts) {
        const cx = w.a.x + ux * t;
        const cy = w.a.y + uy * t;
        const q = [
          [cx + ux * 52 + nx * 52, cy + uy * 52 + ny * 52],
          [cx - ux * 52 + nx * 52, cy - uy * 52 + ny * 52],
          [cx - ux * 52 - nx * 52, cy - uy * 52 - ny * 52],
          [cx + ux * 52 - nx * 52, cy + uy * 52 - ny * 52],
        ];
        s += `<polygon points="${q.map(([x, y]) => `${x.toFixed(0)},${y.toFixed(0)}`).join(' ')}" fill="#1a1a1a" stroke="#000" stroke-width="5"/>`;
      }
    }
    // 建具（設計図の表記: 窓 = 枠の2線＋ガラス、開き戸 = 扉と軌跡、引戸 = 2枚の戸を少しずらして）
    for (const o of ops) {
      const a = { x: w.a.x + ux * o.t0, y: w.a.y + uy * o.t0 };
      const b = { x: w.a.x + ux * o.t1, y: w.a.y + uy * o.t1 };
      const len = o.t1 - o.t0;
      const P = (t: number, off: number) => ({ x: a.x + ux * t + nx * off, y: a.y + uy * t + ny * off });
      const leaf = (t0: number, t1: number, off: number, th: number) => {
        const q = [P(t0, off - th / 2), P(t1, off - th / 2), P(t1, off + th / 2), P(t0, off + th / 2)];
        return `<polygon points="${q.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}" fill="#fff" stroke="#222" stroke-width="10"/>`;
      };
      if (o.kind === 'window' && hl) {
        // 御社の図面の窓記号: 壁の内外面の線、引違いは 2 枚のガラス線をずらして、縦すべり出しは外に三角、FIX は 1 本線
        const ln = (p0: { x: number; y: number }, p1: { x: number; y: number }, wd = 7, col = '#111') => `<line x1="${p0.x.toFixed(0)}" y1="${p0.y.toFixed(0)}" x2="${p1.x.toFixed(0)}" y2="${p1.y.toFixed(0)}" stroke="${col}" stroke-width="${wd}"/>`;
        for (const k of [-1, 1]) s += ln(P(0, h * k), P(len, h * k));
        const style = o.windowStyle ?? (len >= 1600 ? 'hakidashi' : len >= 1200 ? 'koshi' : 'small');
        // 室内窓（部屋と部屋の間のガラス）は FIX の 1 本線
        const sliding = !o.interior && (style === 'hakidashi' || style === 'koshi' || (style !== 'small' && style !== 'slit' && style !== 'high' && len >= 1200));
        if (sliding) {
          const g = Math.min(28, h * 0.4);
          s += ln(P(0, -g), P(len * 0.53, -g)) + ln(P(len * 0.47, g), P(len, g));
          s += ln(P(len * 0.53, -g), P(len * 0.53, g)) + ln(P(len * 0.47, -g), P(len * 0.47, g));
        } else {
          s += ln(P(0, 0), P(len, 0));
          if (!o.interior && (style === 'small' || style === 'slit')) {
            // 縦すべり出し窓: 外側に開く三角（頂点が外）
            const out = w.exterior ? (w.outsideSign ?? 1) : 1;
            const a0 = P(0, h * out);
            const a1 = P(len, h * out);
            const ap = P(len / 2, (h + Math.min(len * 0.45, 420)) * out);
            s += `<polygon points="${a0.x.toFixed(0)},${a0.y.toFixed(0)} ${ap.x.toFixed(0)},${ap.y.toFixed(0)} ${a1.x.toFixed(0)},${a1.y.toFixed(0)}" fill="none" stroke="#111" stroke-width="6"/>`;
          }
        }
        for (const t of [0, len]) s += ln(P(t, -h), P(t, h));
      } else if (o.kind === 'window') {
        // 枠（壁の内外面）とガラス
        for (const k of [-1, 1]) {
          const p0 = P(0, h * k);
          const p1 = P(len, h * k);
          s += `<line x1="${p0.x}" y1="${p0.y}" x2="${p1.x}" y2="${p1.y}" stroke="#333" stroke-width="9"/>`;
        }
        const g0 = P(0, 0);
        const g1 = P(len, 0);
        s += `<line x1="${g0.x}" y1="${g0.y}" x2="${g1.x}" y2="${g1.y}" stroke="#5f8fb0" stroke-width="16"/>`;
        for (const t of [0, len]) {
          const e0 = P(t, -h);
          const e1 = P(t, h);
          s += `<line x1="${e0.x}" y1="${e0.y}" x2="${e1.x}" y2="${e1.y}" stroke="#333" stroke-width="9"/>`;
        }
      } else if (leafOf(o)) {
        // 両開き・親子（向かい合う 1/4 円）・折れ戸（くの字）: 図面の記号と同じ形で描く（core/doorLeaf.ts）
        const side = o.swingSide ?? 1;
        const sym = leafSymbol(o);
        const xy = (q: { t: number; n: number }) => {
          const p = P(q.t, (q.n + h) * side);
          return `${p.x.toFixed(0)},${p.y.toFixed(0)}`;
        };
        for (const arc of sym.arcs) s += `<polyline points="${arc.map(xy).join(' ')}" fill="none" stroke="${hl ? '#333' : '#555'}" stroke-width="${hl ? 5 : 6}"/>`;
        for (const [p0, p1] of sym.leaves) s += `<polyline points="${xy(p0)} ${xy(p1)}" fill="none" stroke="${hl ? '#111' : '#222'}" stroke-width="${hl ? 10 : 14}" stroke-linecap="round"/>`;
        // 開口の両端の枠（壁の厚みを横切る細線）
        for (const t of [0, len]) s += `<line x1="${P(t, -h).x.toFixed(0)}" y1="${P(t, -h).y.toFixed(0)}" x2="${P(t, h).x.toFixed(0)}" y2="${P(t, h).y.toFixed(0)}" stroke="${hl ? '#111' : '#333'}" stroke-width="${hl ? 6 : 9}"/>`;
      } else if (o.kind === 'door' || o.kind === 'entrance') {
        const hingeAtStart = o.hingeAtStart !== false;
        const hinge = hingeAtStart ? a : b;
        const strike = hingeAtStart ? b : a;
        const side = o.swingSide ?? 1;
        const tip = { x: hinge.x + nx * len * side, y: hinge.y + ny * len * side };
        // 扉の板（厚みのある細い長方形。吊元側を壁の面にそろえる）と、戸先の軌跡（細線の 1/4 円）
        const tk = o.kind === 'entrance' ? 50 : 40;
        const dirU = hingeAtStart ? 1 : -1;
        const hb = { x: hinge.x + nx * h * side, y: hinge.y + ny * h * side };
        const lp = [
          hb,
          { x: hb.x + ux * dirU * tk, y: hb.y + uy * dirU * tk },
          { x: tip.x + ux * dirU * tk, y: tip.y + uy * dirU * tk },
          tip,
        ];
        // 戸先の軌跡: 吊元を中心にした 1/4 円を、開いた位置（tip）から閉じた位置（strike）まで点で描く。
        // （SVG の A コマンドは同じ半径の円が 2 つあり、中心が吊元と逆側になって膨らみが反対を向くことがあった）
        {
          const a0 = Math.atan2(tip.y - hinge.y, tip.x - hinge.x);
          let a1 = Math.atan2(strike.y - hinge.y, strike.x - hinge.x);
          while (a1 - a0 > Math.PI) a1 -= Math.PI * 2;
          while (a1 - a0 < -Math.PI) a1 += Math.PI * 2;
          const N = 14;
          const arc: string[] = [];
          for (let k = 0; k <= N; k++) {
            const ang = a0 + ((a1 - a0) * k) / N;
            arc.push(`${(hinge.x + Math.cos(ang) * len).toFixed(0)},${(hinge.y + Math.sin(ang) * len).toFixed(0)}`);
          }
          s += `<polyline points="${arc.join(' ')}" fill="none" stroke="${hl ? '#333' : '#555'}" stroke-width="${hl ? 5 : 6}"/>`;
        }
        if (hl) {
          // JIS 平面表示記号「片開き戸」: 吊元から戸先へ 90° 開いた扉の線と、戸先の軌跡（1/4 円）。開口の両端は壁面を横切る細線（枠）
          s += `<line x1="${hb.x.toFixed(0)}" y1="${hb.y.toFixed(0)}" x2="${tip.x.toFixed(0)}" y2="${tip.y.toFixed(0)}" stroke="#111" stroke-width="10"/>`;
          for (const t of [0, len]) s += `<line x1="${P(t, -h).x.toFixed(0)}" y1="${P(t, -h).y.toFixed(0)}" x2="${P(t, h).x.toFixed(0)}" y2="${P(t, h).y.toFixed(0)}" stroke="#111" stroke-width="6"/>`;
        } else {
          s += `<polygon points="${lp.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}" fill="#fff" stroke="#222" stroke-width="9"/>`;
        }
      } else if (o.kind === 'shutter') {
        // シャッター: 両端の枠と、壁芯に沿う太い破線（巻き上げ式。図面の約束に合わせて「S」は書かない）
        for (const t of [0, len]) {
          const e0 = P(t, -h);
          const e1 = P(t, h);
          s += `<line x1="${e0.x.toFixed(0)}" y1="${e0.y.toFixed(0)}" x2="${e1.x.toFixed(0)}" y2="${e1.y.toFixed(0)}" stroke="#333" stroke-width="9"/>`;
        }
        const p0 = P(0, 0);
        const p1 = P(len, 0);
        s += `<line x1="${p0.x.toFixed(0)}" y1="${p0.y.toFixed(0)}" x2="${p1.x.toFixed(0)}" y2="${p1.y.toFixed(0)}" stroke="#111" stroke-width="${hl ? 14 : 12}" stroke-dasharray="90 50"/>`;
      } else if (o.kind === 'sliding') {
        // 開口の両端の枠（壁の厚みを横切る細線）
        for (const t of [0, len]) {
          const e0 = P(t, -h);
          const e1 = P(t, h);
          s += `<line x1="${e0.x.toFixed(0)}" y1="${e0.y.toFixed(0)}" x2="${e1.x.toFixed(0)}" y2="${e1.y.toFixed(0)}" stroke="#333" stroke-width="9"/>`;
        }
        // 引違い（幅 1.2m 以上）は2枚、狭いものは片引きの1枚
        const th = 36;
        const off = Math.min(h * 0.5, 28);
        if (hl) {
          // JIS 平面表示記号: 引違い戸 = 2 枚の戸を前後にずらして中央で重ねる／片引き戸 = 戸 1 枚（戸当たり側に細い溝線）
          const seg = (t0: number, t1: number, o: number, wd = 9) => {
            const p0 = P(t0, o);
            const p1 = P(t1, o);
            return `<line x1="${p0.x.toFixed(0)}" y1="${p0.y.toFixed(0)}" x2="${p1.x.toFixed(0)}" y2="${p1.y.toFixed(0)}" stroke="#111" stroke-width="${wd}"/>`;
          };
          const g = Math.min(h * 0.45, 34);
          if (len >= 1200) s += seg(0, len * 0.54, -g) + seg(len * 0.46, len, g);
          else {
            // 片引き: 戸の線（部屋側）と、開けたときの戸の位置（壁に沿う細い破線）。吊元の向きに合わせて戸袋側を決める
            const side = o.swingSide ?? 1;
            const pocketAtStart = o.hingeAtStart === false;
            s += seg(0, len, g * side) + seg(0, len, 0, 4);
            const q0 = P(pocketAtStart ? -len : len, g * side * 1.9);
            const q1 = P(pocketAtStart ? 0 : len * 2, g * side * 1.9);
            s += `<line x1="${q0.x.toFixed(0)}" y1="${q0.y.toFixed(0)}" x2="${q1.x.toFixed(0)}" y2="${q1.y.toFixed(0)}" stroke="#555" stroke-width="5" stroke-dasharray="60 40"/>`;
          }
        } else if (len >= 1200) {
          s += leaf(0, len * 0.53, -off, th);
          s += leaf(len * 0.47, len, off, th);
        } else {
          s += leaf(0, len, off, th);
        }
      } else if (o.kind === 'open' && hl) {
        // 開口（戸なし）: 壁の切れ目に枠の細線だけ
        for (const t of [0, len]) s += `<line x1="${P(t, -h).x.toFixed(0)}" y1="${P(t, -h).y.toFixed(0)}" x2="${P(t, h).x.toFixed(0)}" y2="${P(t, h).y.toFixed(0)}" stroke="#111" stroke-width="6"/>`;
      }
    }
  }
  // 修正画面で置いた柱: 壁から離れた柱（独立柱・張り出しの足元）は塗りの□（丸柱は●）、通し柱は○で囲む（JIS の表記）。
  // 壁の中の管柱は 1/100 の提案図面では描かない（平面詳細図 showPosts のときは描く）
  const postsHere = [...(f.posts ?? []), ...(model.floors.find((x) => x.level === 1 && f.level > 1)?.posts ?? []).filter((p) => p.kind === 'toshi')];
  for (const p of postsHere) {
    const inWall = postInWall(p, f.walls);
    if (inWall && p.kind === 'kuda' && !opts.showPosts) continue;
    const r = p.size / 2;
    s += p.round
      ? `<circle cx="${p.x}" cy="${p.y}" r="${r}" fill="#151515"/>`
      : `<rect x="${p.x - r}" y="${p.y - r}" width="${p.size}" height="${p.size}" fill="#151515"/>`;
    if (p.kind === 'toshi') s += `<circle cx="${p.x}" cy="${p.y}" r="${(r * 1.9).toFixed(0)}" fill="none" stroke="#151515" stroke-width="10"/>`;
  }
  // 植栽
  if (land) {
    if (sheetMode) {
      // 御社の図面: 樹木は細い線の円（輪郭を少し揺らす）と幹の点。低木は描かない
      const bnd = model.site?.bounds;
      land.trees.forEach((t0, i) => {
        // 壁ぎわの木は、壁にかぶらない樹冠の円（中心を壁と反対へ寄せたもの）で描く。幹の点は根もとに
        const t = t0.sym ?? t0;
        const r = t.r * 1000;
        // 図面名の枠や敷地の外に掛かる木は描かない（提案図の密度を優先）
        if (t.z * 1000 + r > maxY + 1200) return;
        if (bnd && ((bnd.left != null && t.x * 1000 - r < bnd.left) || (bnd.right != null && t.x * 1000 + r > bnd.right) || (bnd.top != null && t.z * 1000 - r < bnd.top) || (bnd.bottom != null && t.z * 1000 + r > bnd.bottom))) return;
        const n = 36;
        const pts: string[] = [];
        for (let k = 0; k < n; k++) {
          const a = (k / n) * Math.PI * 2;
          const kk = 1 + 0.06 * Math.sin(a * 6 + i) + 0.03 * Math.sin(a * 11 + i * 2.1);
          pts.push(`${(t.x * 1000 + Math.cos(a) * r * kk).toFixed(0)},${(t.z * 1000 + Math.sin(a) * r * kk).toFixed(0)}`);
        }
        s += `<polygon points="${pts.join(' ')}" fill="none" stroke="#444" stroke-width="6" stroke-dasharray="40 28"/>`;
        s += `<circle cx="${(t0.x * 1000).toFixed(0)}" cy="${(t0.z * 1000).toFixed(0)}" r="40" fill="#444"/>`;
      });
    } else {
      land.shrubs.forEach((t, i) => (s += `<circle cx="${(t.x * 1000).toFixed(0)}" cy="${(t.z * 1000).toFixed(0)}" r="${(t.r * 1000).toFixed(0)}" fill="#c9d8b8" fill-opacity="0.85" stroke="#93a982" stroke-width="10"/>` + (i < 0 ? '' : '')));
      land.trees.forEach((t, i) => (s += treeSvg((t.sym ?? t).x * 1000, (t.sym ?? t).z * 1000, (t.sym ?? t).r * 1000, i * 1.7 + 0.4, t.x * 1000, t.z * 1000)));
    }
  }
  // 室名（全角英数字は半角に。部屋に収まる大きさで、家具に重なっても読めるよう白い縁取り）。
  // 置き場所は図面に書かれていた位置が基本。家具の記号・ほかの文字と重なるときは、部屋の中の空いた所へ少し動かす（labelPlace.ts）
  const furnBoxes: LabelBox[] =
    opts.showFurniture !== false
      ? furnitureOf(model, f.level)
          .filter((it) => it.key !== 'f.rug')
          .map((it) => {
            if (it.shape === 'circle') return { x0: (it.cx - it.r) * 1000, y0: (it.cz - it.r) * 1000, x1: (it.cx + it.r) * 1000, y1: (it.cz + it.r) * 1000 };
            const ex = (Math.abs(it.ax) * it.w + Math.abs(it.az) * it.d) * 500;
            const ey = (Math.abs(it.az) * it.w + Math.abs(it.ax) * it.d) * 500;
            return { x0: it.cx * 1000 - ex, y0: it.cz * 1000 - ey, x1: it.cx * 1000 + ex, y1: it.cz * 1000 + ey };
          })
      : [];
  for (const st of skip?.steps ?? []) furnBoxes.push({ x0: st.rect.minX, y0: st.rect.minY, x1: st.rect.maxX, y1: st.rect.maxY });
  const takenBoxes: LabelBox[] = [];
  for (const r of drawnRooms) {
    if (r.type === 'stairs') continue;
    const name = r.name.normalize('NFKC');
    // 名前の無い区画（線の読み違いの隙間）は書かない
    if (!name.trim()) continue;
    const c0 = r.labelPos ?? polygonCentroid(r.polygon);
    const xs = r.polygon.map((p) => p.x);
    const ys = r.polygon.map((p) => p.y);
    const rw = Math.max(...xs) - Math.min(...xs);
    const rh = Math.max(...ys) - Math.min(...ys);
    const big = r.area > 4;
    // 室名は紙の上で 2.4〜3.1mm（1/100）。以前の 2.1〜2.7mm は画面で小さすぎた
    const fs1 = Math.max(160, Math.min(big ? 310 : 240, (rw * 0.86) / textEm(name), rh * 0.3));
    const tatami = r.labeledTatami ?? r.area / 1.62;
    // 御社の図面: 室名の下に (7帖)・(29.4帖)。居室と LDK など広さを示す部屋だけ。整数なら小数を付けない
    const showTatami = hl && TATAMI_ROOMS.has(r.type) && r.area >= 2.0 && rh >= 900;
    const tj = Math.abs(tatami - Math.round(tatami)) < 0.08 ? `${Math.round(tatami)}` : tatami.toFixed(1);
    const chars = [...name];
    const nameW = textEm(name) * fs1 + (chars.length - 1) * fs1 * (hl ? 0.08 : 0.06);
    // 幅の狭い部屋（半間の物入など）で横書きが収まらないときは、縦に積む（英数字だけの名前は 90° 回す）
    const vertical = !showTatami && !(big && !hl) && !r.floorOffset && chars.length >= 2 && nameW > rw - 130 && rh - 200 > chars.length * 170;
    if (vertical) {
      const fv = Math.max(150, Math.min(240, (rw - 130) * 0.8, (rh - 200) / (chars.length * 1.08)));
      const hv = `stroke="#fff" stroke-width="${Math.round(fv * 0.22)}" stroke-linejoin="round" paint-order="stroke"`;
      const cx = c0.x;
      const fill = hl ? '#111' : '#2a2a2a';
      if (/^[\x20-\x7e]+$/.test(name)) {
        s += `<text x="${cx}" y="${c0.y + fv * 0.35}" font-size="${fv.toFixed(0)}" text-anchor="middle" fill="${fill}" transform="rotate(-90 ${cx} ${c0.y})" ${hv}>${esc(name)}</text>`;
      } else {
        chars.forEach((ch, i) => {
          const y = c0.y + (i - (chars.length - 1) / 2) * fv * 1.08 + fv * 0.35;
          s += `<text x="${cx}" y="${y.toFixed(0)}" font-size="${fv.toFixed(0)}" text-anchor="middle" fill="${fill}" ${hv}>${esc(ch === 'ー' || ch === '-' ? '｜' : ch)}</text>`;
        });
      }
      takenBoxes.push({ x0: cx - fv * 0.6, x1: cx + fv * 0.6, y0: c0.y - chars.length * fv * 0.56, y1: c0.y + chars.length * fv * 0.56 });
      continue;
    }
    // 横書きが部屋の幅に収まらない長い名前（脱衣ランドリー・ファミリークローゼット）は、字の種類の変わり目で 2 行に分ける
    const ls = hl ? 0.08 : 0.06;
    let lines = [name];
    if (nameW > rw - 130 && chars.length >= 5 && rh > fs1 * 3.4) lines = splitRoomName(name) ?? lines;
    // 2 行にしたら、その行の長さに合う大きさまで戻す（1 行に収めようとして最小まで縮んでいる）
    const fsBase = lines.length > 1 ? Math.max(160, Math.min(big ? 310 : 240, (rw * 0.86) / Math.max(...lines.map(textEm)), rh * 0.22)) : fs1;
    const two = showTatami || (big && !hl);
    // 文字の大きさ → 文字の箱（基準点から見た範囲）: 室名・(帖)・FL±
    const metrics = (fz: number) => {
      const widthOf = (t: string) => textEm(t) * fz + ([...t].length - 1) * fz * ls;
      const up = (lines.length - 1) * fz * 1.12;
      const tatamiW = showTatami ? textEm(`(${tj}帖)`) * fz * 0.82 : big && !hl ? textEm(`${tatami.toFixed(1)}帖`) * fz * 0.68 : 0;
      // 左右は壁の厚みの半分（部屋の輪郭は壁の芯）だけ余裕を見る: 字が壁の黒い帯に掛からない
      const half = Math.max(...lines.map(widthOf), tatamiW) / 2 + fz * 0.12 + 70;
      // 室名の最後の行のベースライン（基準点から）。(帖) の無い 2 行の名前は、2 行の中央を基準点に合わせる
      const nameY = (hl ? (showTatami ? -fz * 0.15 : fz * 0.35) : big ? -30 : fz * 0.35) + (two ? 0 : up / 2);
      const rel: LabelBox = { x0: -half, x1: half, y0: nameY - up - fz * 0.87, y1: r.floorOffset ? fz * (two ? (hl ? 1.8 : 1.86) : 1.3) : two ? fz * (hl ? 1.08 : 1.12) : nameY + fz * 0.25 };
      return { nameY, rel };
    };
    const tryAt = (fz: number) => {
      const m = metrics(fz);
      const at = placeLabel({ at: c0, rel: m.rel, within: r.polygon, obstacles: furnBoxes, taken: takenBoxes });
      return { fz, ...m, at, fits: boxInside(boxAt(at, m.rel), r.polygon) };
    };
    // 部屋の幅は外接の四角で測っているので、L 字の部屋・細い廊下では文字が壁に掛かることがある。
    // そのときは遠くへ動かす前に、文字を小さくして元の位置の近くに収める（最小は 1.6 mm 相当）
    let lay = tryAt(fsBase);
    if (!lay.fits)
      for (const k of [0.86, 0.74, 0.64, 0.55]) {
        const fz = Math.max(160, fsBase * k);
        if (fz > lay.fz - 1) continue;
        const t = tryAt(fz);
        if (t.fits) {
          lay = t;
          break;
        }
      }
    const { fz: fs, nameY, rel, at: c } = lay;
    const halo = `stroke="#fff" stroke-width="${Math.round(fs * 0.22)}" stroke-linejoin="round" paint-order="stroke"`;
    takenBoxes.push(boxAt(c, rel));
    const nameSvg = (fill: string, extra: string) =>
      lines.map((t, i) => `<text x="${c.x}" y="${(c.y + nameY - (lines.length - 1 - i) * fs * 1.12).toFixed(0)}" font-size="${fs.toFixed(0)}" text-anchor="middle" fill="${fill}"${extra} letter-spacing="${(fs * ls).toFixed(0)}" ${halo}>${esc(t)}</text>`).join('');
    if (hl) {
      s += nameSvg('#111', '');
      if (showTatami) s += `<text x="${c.x}" y="${c.y + fs * 0.85}" font-size="${(fs * 0.82).toFixed(0)}" text-anchor="middle" fill="#111" ${halo}>(${tj}帖)</text>`;
      // 床の段差: 「FL+400」（小上がり・ダウンリビング・中二階。玄関の土間は書かない）
      if (r.floorOffset) s += `<text x="${c.x}" y="${(c.y + fs * (showTatami ? 1.6 : 1.1)).toFixed(0)}" font-size="${(fs * 0.68).toFixed(0)}" text-anchor="middle" fill="#111" ${halo}>${floorOffsetText(decks, f, r)}</text>`;
      continue;
    }
    s += nameSvg('#2a2a2a', ' font-weight="500"');
    if (big) s += `<text x="${c.x}" y="${c.y + fs * 0.95}" font-size="${(fs * 0.68).toFixed(0)}" text-anchor="middle" fill="#7a7a7a" ${halo}>${tatami.toFixed(1)}帖</text>`;
    if (r.floorOffset) s += `<text x="${c.x}" y="${(c.y + fs * (big ? 1.7 : 1.1)).toFixed(0)}" font-size="${(fs * 0.62).toFixed(0)}" text-anchor="middle" fill="#7a7a7a" ${halo}>${floorOffsetText(decks, f, r)}</text>`;
  }
  // 「上部吹抜」: 吹抜の範囲の中で、室名・家具と重ならない所に（範囲の重心が基本）
  for (const { poly, text: vText, size: vSize = 170, at: fixed } of voidLabels) {
    const k = vSize / 170;
    const cc = polygonCentroid(poly);
    const vx = poly.map((p) => p.x);
    const vy = poly.map((p) => p.y);
    const vw = Math.max(...vx) - Math.min(...vx);
    const vh = Math.max(...vy) - Math.min(...vy);
    const vHalo = `stroke="#fff" stroke-width="40" stroke-linejoin="round" paint-order="stroke"`;
    // 幅の狭い吹抜（階段まわり・廊下の上）は縦に積む: 横書きのままだと、吹抜の外の室名に重なる
    if (vw < 1000 && vh > 1300 && !fixed) {
      const vChars = [...vText];
      const half = (vChars.length * 190 * k) / 2 + 20;
      const rel: LabelBox = { x0: -120 * k, x1: 120 * k, y0: -half, y1: half };
      const at = placeLabel({ at: cc, rel, within: poly, obstacles: furnBoxes, taken: takenBoxes, reach: 3200 });
      takenBoxes.push(boxAt(at, rel));
      vChars.forEach((ch, i) => (s += `<text x="${at.x.toFixed(0)}" y="${(at.y + (i - (vChars.length - 1) / 2) * 190 * k + 60 * k).toFixed(0)}" font-size="${vSize}" text-anchor="middle" fill="#333" ${vHalo}>${ch}</text>`));
      continue;
    }
    const halfW = Math.max(420, (textEm(vText) * 184 * k) / 2 + 40);
    const rel: LabelBox = { x0: -halfW, x1: halfW, y0: -130 * k, y1: 110 * k };
    const at = fixed ?? placeLabel({ at: { x: cc.x, y: cc.y + 60 }, rel, within: poly, obstacles: furnBoxes, taken: takenBoxes, reach: 3200 });
    takenBoxes.push(boxAt(at, rel));
    s += `<text x="${at.x.toFixed(0)}" y="${at.y.toFixed(0)}" font-size="${vSize}" text-anchor="middle" fill="#333" letter-spacing="${(14 * k).toFixed(0)}" ${vHalo}>${esc(vText)}</text>`;
  }
  // 寸法（外壁の通り芯ごとの寸法と全体寸法。道路・敷地境界と重なりにくい側に）
  let dimsBelow = false;
  if (opts.showDims !== false) {
    const op = f.outline.flat();
    const src = op.length ? op : pts;
    // 寸法線は壁全体（外形に入らないガレージ・袖壁も）の外に置く。刻みは外形の角
    const ox0 = Math.min(minX, ...src.map((p) => p.x));
    const ox1 = Math.max(maxX, ...src.map((p) => p.x));
    const oy0 = Math.min(minY, ...src.map((p) => p.y));
    const oy1 = Math.max(maxY, ...src.map((p) => p.y));
    const edges = model.floors[0] === f ? model.site?.edges ?? [] : [];
    // 側ごとの空き（建物の外形から敷地境界・道路までの距離）
    const clearance = (side: 'top' | 'bottom' | 'left' | 'right') => {
      let best = Infinity;
      for (const e of edges)
        for (let i = 0; i <= 20; i++) {
          const x = e.a.x + ((e.b.x - e.a.x) * i) / 20;
          const y = e.a.y + ((e.b.y - e.a.y) * i) / 20;
          if (side === 'top' && x > ox0 && x < ox1 && y < oy0) best = Math.min(best, oy0 - y);
          if (side === 'bottom' && x > ox0 && x < ox1 && y > oy1) best = Math.min(best, y - oy1);
          if (side === 'left' && y > oy0 && y < oy1 && x < ox0) best = Math.min(best, ox0 - x);
          if (side === 'right' && y > oy0 && y < oy1 && x > ox1) best = Math.min(best, x - ox1);
        }
      return best;
    };
    // 御社の図面: 寸法は四周に入れる（外壁の通り芯ごとの寸法と、その外に全体寸法）
    void clearance;
    dimsBelow = true;
    const uniq = (v: number[]) => {
      const out: number[] = [];
      for (const x of [...v].sort((p, q) => p - q)) if (!out.length || x - out[out.length - 1] > 150) out.push(x);
      return out;
    };
    const fmt = (v: number) => (hl ? Math.round(v).toLocaleString('en-US') : `${Math.round(v)}`);
    // 辺ごとに、その辺から見える外形の角だけを刻む（反対側の凹凸の通り芯まで拾うと、寸法が細切れになる）
    const near = (side: 'top' | 'bottom' | 'left' | 'right') => {
      const tol = 1300;
      if (side === 'top') return uniq(src.filter((p) => p.y - oy0 < tol).map((p) => p.x));
      if (side === 'bottom') return uniq(src.filter((p) => oy1 - p.y < tol).map((p) => p.x));
      if (side === 'left') return uniq(src.filter((p) => p.x - ox0 < tol).map((p) => p.y));
      return uniq(src.filter((p) => ox1 - p.x < tol).map((p) => p.y));
    };
    // 寸法の数字は外形（外壁の通り芯）と、外形の外まで伸びる長い壁（壁で囲った車庫・ピロティ）の通り芯から作る。
    // 壁の端（角を埋めるために壁厚の半分だけ伸ばした端・外形の外の短い袖壁・柱の印）は、寸法線を置く位置（壁全体の外）にだけ使う。
    // 以前は壁の端まで測っていて、全幅 15,015 の家が 15,550 と出ていた
    // （__NO_OUTLINE_DIMS で元の動き）
    const byOutline = op.length > 0 && !(globalThis as { __NO_OUTLINE_DIMS?: boolean }).__NO_OUTLINE_DIMS;
    for (const side of ['top', 'bottom'] as const) {
      const ticks = byOutline ? planDimTicks(f, side) : [];
      const xsC = ticks.length >= 2 ? ticks : uniq([ox0, ox1, ...near(side)]);
      const x0 = xsC[0];
      const x1 = xsC[xsC.length - 1];
      const hy = (k: number) => (side === 'top' ? oy0 - 600 - k * 500 : oy1 + 600 + k * 500);
      const two = xsC.length > 2;
      if (two) for (let i = 0; i + 1 < xsC.length; i++) s += dimLine(xsC[i], hy(0), xsC[i + 1], hy(0), fmt(xsC[i + 1] - xsC[i]), false, side === 'bottom', hl);
      s += dimLine(x0, hy(two ? 1 : 0), x1, hy(two ? 1 : 0), fmt(x1 - x0), false, side === 'bottom', hl);
      for (const x of xsC) s += `<line x1="${x}" y1="${side === 'top' ? oy0 - 150 : oy1 + 150}" x2="${x}" y2="${hy(two ? 1 : 0) + (side === 'top' ? -100 : 100)}" stroke="#999" stroke-width="6"/>`;
    }
    for (const side of ['left', 'right'] as const) {
      const ticks = byOutline ? planDimTicks(f, side) : [];
      const ysC = ticks.length >= 2 ? ticks : uniq([oy0, oy1, ...near(side)]);
      const y0 = ysC[0];
      const y1 = ysC[ysC.length - 1];
      const vx = (k: number) => (side === 'left' ? ox0 - 600 - k * 500 : ox1 + 600 + k * 500);
      const two = ysC.length > 2;
      if (two) for (let i = 0; i + 1 < ysC.length; i++) s += dimLine(vx(0), ysC[i], vx(0), ysC[i + 1], fmt(ysC[i + 1] - ysC[i]), true, side === 'right', hl);
      s += dimLine(vx(two ? 1 : 0), y0, vx(two ? 1 : 0), y1, fmt(y1 - y0), true, side === 'right', hl);
      for (const y of ysC) s += `<line x1="${side === 'left' ? ox0 - 150 : ox1 + 150}" y1="${y}" x2="${vx(two ? 1 : 0) + (side === 'left' ? -100 : 100)}" y2="${y}" stroke="#999" stroke-width="6"/>`;
    }
  }
  // 敷地境界線（図面の「道路境界線」「隣地境界線」）: 1階のみ
  const siteEdges = model.floors[0] === f && opts.showRoad !== false ? model.site?.edges : undefined;
  if (siteEdges?.length) {
    const c = { x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
    const w0 = model.site!.roads[0]?.widthMm;
    const ext = { minX: vb.x, minY: vb.y, maxX: vb.x + vb.w, maxY: vb.y + vb.h };
    // 図面の境界線は角を越えて伸びて描かれていることが多い（道路境界線など）。敷地の外接枠で切って角までにする
    const bnd = model.site!.bounds;
    const clipEdge = (e: (typeof siteEdges)[number]) => {
      if (!hl || bnd.left == null || bnd.right == null || bnd.top == null || bnd.bottom == null) return e;
      const box = { x0: bnd.left - 250, x1: bnd.right + 250, y0: bnd.top - 250, y1: bnd.bottom + 250 };
      let t0 = 0;
      let t1 = 1;
      const dx = e.b.x - e.a.x;
      const dy = e.b.y - e.a.y;
      for (const [p, q] of [
        [-dx, e.a.x - box.x0],
        [dx, box.x1 - e.a.x],
        [-dy, e.a.y - box.y0],
        [dy, box.y1 - e.a.y],
      ]) {
        if (Math.abs(p) < 1e-9) {
          if (q < 0) return e;
          continue;
        }
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t);
        else t1 = Math.min(t1, t);
      }
      if (t0 >= t1) return e;
      return { ...e, a: { x: e.a.x + dx * t0, y: e.a.y + dy * t0 }, b: { x: e.a.x + dx * t1, y: e.a.y + dy * t1 } };
    };
    for (const e0 of siteEdges) {
      const e = clipEdge(e0);
      const L = Math.hypot(e.b.x - e.a.x, e.b.y - e.a.y);
      if (L < 1) continue;
      const u = { x: (e.b.x - e.a.x) / L, y: (e.b.y - e.a.y) / L };
      let n = { x: -u.y, y: u.x };
      const m = { x: (e.a.x + e.b.x) / 2, y: (e.a.y + e.b.y) / 2 };
      if (n.x * (m.x - c.x) + n.y * (m.y - c.y) < 0) n = { x: -n.x, y: -n.y };
      let deg = (Math.atan2(u.y, u.x) * 180) / Math.PI;
      if (deg > 90) deg -= 180;
      if (deg < -90) deg += 180;
      if (hl) {
        // 御社の図面: 境界線は一点鎖線の細線。外側に「道路境界線」「隣地境界線」、内側に辺長（m、小数 3 桁）
        s += `<line x1="${e.a.x.toFixed(0)}" y1="${e.a.y.toFixed(0)}" x2="${e.b.x.toFixed(0)}" y2="${e.b.y.toFixed(0)}" stroke="#222" stroke-width="9" stroke-dasharray="320 70 50 70"/>`;
        for (const p of [e.a, e.b]) s += `<circle cx="${p.x.toFixed(0)}" cy="${p.y.toFixed(0)}" r="26" fill="#fff" stroke="#222" stroke-width="7"/>`;
        if (L > 1800) {
          const lab = e.kind === 'road' ? `道路境界線${w0 ? `（幅員 ${(w0 / 1000).toFixed(1)}m）` : ''}` : '隣地境界線';
          const to = { x: m.x + n.x * 190, y: m.y + n.y * 190 };
          const ti = { x: m.x - n.x * 150, y: m.y - n.y * 150 };
          const up = n.y < 0 || (Math.abs(n.y) < 1e-6 && n.x < 0); // 法線が上向き（紙の上側）なら外側の文字は上に
          s += `<text x="${to.x.toFixed(0)}" y="${to.y.toFixed(0)}" font-size="195" text-anchor="middle" dy="${up ? 0 : 170}" fill="#222" transform="rotate(${deg.toFixed(1)} ${to.x.toFixed(0)} ${to.y.toFixed(0)})">${esc(lab)}</text>`;
          s += `<text x="${ti.x.toFixed(0)}" y="${ti.y.toFixed(0)}" font-size="195" text-anchor="middle" dy="${up ? 170 : 0}" fill="#222" transform="rotate(${deg.toFixed(1)} ${ti.x.toFixed(0)} ${ti.y.toFixed(0)})">${(L / 1000).toFixed(3)}</text>`;
        }
        for (const p of [e.a, e.b]) {
          ext.minX = Math.min(ext.minX, p.x - 500);
          ext.minY = Math.min(ext.minY, p.y - 500);
          ext.maxX = Math.max(ext.maxX, p.x + 500);
          ext.maxY = Math.max(ext.maxY, p.y + 500);
        }
        continue;
      }
      if (e.kind === 'road') {
        const D = 900;
        const q = [e.a, e.b, { x: e.b.x + n.x * D, y: e.b.y + n.y * D }, { x: e.a.x + n.x * D, y: e.a.y + n.y * D }];
        s += `<polygon points="${q.map((p) => `${p.x.toFixed(0)},${p.y.toFixed(0)}`).join(' ')}" fill="#e4e2de"/>`;
        const tp = { x: m.x + n.x * D * 0.5, y: m.y + n.y * D * 0.5 };
        if (L > 2500) s += `<text x="${tp.x.toFixed(0)}" y="${tp.y.toFixed(0)}" font-size="230" text-anchor="middle" dy="80" fill="#555" transform="rotate(${deg.toFixed(1)} ${tp.x.toFixed(0)} ${tp.y.toFixed(0)})">${esc(`道路${w0 ? `（幅員${(w0 / 1000).toFixed(1)}m）` : ''}`)}</text>`;
        for (const p of q) {
          ext.minX = Math.min(ext.minX, p.x - 300);
          ext.minY = Math.min(ext.minY, p.y - 300);
          ext.maxX = Math.max(ext.maxX, p.x + 300);
          ext.maxY = Math.max(ext.maxY, p.y + 300);
        }
      }
      s += `<line x1="${e.a.x.toFixed(0)}" y1="${e.a.y.toFixed(0)}" x2="${e.b.x.toFixed(0)}" y2="${e.b.y.toFixed(0)}" stroke="${e.kind === 'road' ? '#555' : '#888'}" stroke-width="${e.kind === 'road' ? 24 : 14}" stroke-dasharray="200 60 30 60"/>`;
      for (const p of [e.a, e.b]) {
        ext.minX = Math.min(ext.minX, p.x - 300);
        ext.minY = Math.min(ext.minY, p.y - 300);
        ext.maxX = Math.max(ext.maxX, p.x + 300);
        ext.maxY = Math.max(ext.maxY, p.y + 300);
      }
    }
    vb.x = ext.minX;
    vb.y = ext.minY;
    vb.w = ext.maxX - ext.minX;
    // 下に図面名の枠が入る分（建物の下端から約 2.2m 下に置く）
    vb.h = Math.max(ext.maxY, maxY + 3300) - ext.minY;
  }
  // 接道（1階のみ）: 道路側に帯と幅員を表示
  if (!siteEdges?.length && model.site?.roads.length && model.floors[0] === f && opts.showRoad !== false) {
    for (const r of model.site.roads) {
      const bnd = model.site.bounds[r.side];
      const label = `道路${r.widthMm ? `（幅員${(r.widthMm / 1000).toFixed(1)}m）` : ''}`;
      const depth = 700;
      const horiz = r.side === 'top' || r.side === 'bottom';
      const edge = r.side === 'top' ? minY : r.side === 'bottom' ? maxY : r.side === 'left' ? minX : maxX;
      const sign = r.side === 'top' || r.side === 'left' ? -1 : 1;
      // 寸法線・方位記号・図面名と重ならない位置。敷地境界が分かればその位置（6m まで）
      const gap = Math.min(6000, Math.max(r.side === 'bottom' ? 2100 : 1500, bnd != null ? (bnd - edge) * sign : 0));
      const p0 = edge + sign * gap;
      const p1 = p0 + sign * depth;
      const [a0, a1] = horiz ? [minX - 600, maxX + 600] : [minY - 600, maxY + 600];
      if (horiz) {
        s += `<rect x="${a0}" y="${Math.min(p0, p1)}" width="${a1 - a0}" height="${depth}" fill="#e4e2de"/>`;
        s += `<line x1="${a0}" y1="${p0}" x2="${a1}" y2="${p0}" stroke="#777" stroke-width="14" stroke-dasharray="200 60 30 60"/>`;
        s += `<text x="${(a0 + a1) / 2}" y="${(p0 + p1) / 2 + 80}" font-size="230" text-anchor="middle" fill="#555">${esc(label)}</text>`;
      } else {
        s += `<rect x="${Math.min(p0, p1)}" y="${a0}" width="${depth}" height="${a1 - a0}" fill="#e4e2de"/>`;
        s += `<line x1="${p0}" y1="${a0}" x2="${p0}" y2="${a1}" stroke="#777" stroke-width="14" stroke-dasharray="200 60 30 60"/>`;
        const cx = (p0 + p1) / 2;
        const cy = (a0 + a1) / 2;
        s += `<text x="${cx}" y="${cy}" font-size="230" text-anchor="middle" fill="#555" transform="rotate(${sign > 0 ? 90 : -90} ${cx} ${cy})" dy="80">${esc(label)}</text>`;
      }
      // 表示範囲を広げる
      const far = Math.max(p0, p1) + 300;
      const near = Math.min(p0, p1) - 300;
      if (r.side === 'right') vb.w = Math.max(vb.w, far - vb.x);
      if (r.side === 'bottom') vb.h = Math.max(vb.h, far - vb.y);
      if (r.side === 'left' && near < vb.x) {
        vb.w += vb.x - near;
        vb.x = near;
      }
      if (r.side === 'top' && near < vb.y) {
        vb.h += vb.y - near;
        vb.y = near;
      }
    }
  }
  // 方位
  // 方位（四周の寸法線の外、右上の角）
  s += northArrow(maxX + 1700, minY - 1500, model.northAngleDeg);
  const title = opts.title ?? (hl ? `${floorName(f.level)} 平面図` : `${floorName(f.level)}平面図`);
  // 図面名・床面積・スケール（図面の下。寸法線の下側に置かれた場合はその下）
  const ty = maxY + (dimsBelow ? 2200 : 1500);
  const tx = (minX + maxX) / 2;
  // 床面積: 図面の面積表の値（読めていれば）。形から数えた値のときは「（参考）約」（吹抜・屋外は入れない）
  const fr = floorAreaSummary(model).floors.find((r) => r.level === f.level);
  const areaNote = !fr ? '' : fr.source === 'count' ? `床面積（参考）約 ${fr.area.toFixed(1)}㎡（${fr.tsubo.toFixed(1)}坪${fr.garageIncluded && fr.garage > 0.5 ? `・うち車庫 ${fr.garage.toFixed(1)}㎡` : ''}）` : `床面積 ${fr.area.toFixed(2)}㎡（${fr.tsubo.toFixed(2)}坪）`;
  if (hl) {
    // 御社の図面: 枠に入れた「1階 平面図 S:1/100」（図枠に入れるときは実際の縮尺に置き換わる）
    s += boxedTitle(tx, ty - 300, `${title} S:1/${opts.sheet ? '{{SCALE}}' : '100'}`, 300);
    // 床面積は図面名の枠と縮尺バーの間に（前は縮尺バーと同じ高さで、バーの上に字が重なっていた）
    if (!opts.sheet) s += `<text x="${tx}" y="${ty + 430}" font-size="170" text-anchor="middle" fill="#777">${areaNote}</text>`;
  } else {
    s += `<text x="${tx}" y="${ty}" font-size="300" text-anchor="middle" fill="#222" font-weight="600" letter-spacing="40">${esc(title)}</text>`;
    s += `<text x="${tx}" y="${ty + 380}" font-size="170" text-anchor="middle" fill="#777">${areaNote}</text>`;
  }
  // 縮尺バー: 図枠に入れないとき（御社の表記）は、床面積の行の分だけ下げる
  const barDown = hl && !opts.sheet ? 200 : 0;
  s += scaleBar(tx - 2500, ty + 620 + barDown);
  vb.h = Math.max(vb.h, ty + 1100 + barDown - vb.y);
  // 建具記号（建具表と対応）
  if (opts.tags === true) {
    for (const e of openingSchedule(f)) {
      s += `<circle cx="${e.x.toFixed(0)}" cy="${e.y.toFixed(0)}" r="200" fill="#fff" stroke="#333" stroke-width="10"/>`;
      s += `<text x="${e.x.toFixed(0)}" y="${(e.y + 55).toFixed(0)}" font-size="150" text-anchor="middle" fill="#222">${esc(e.tag)}</text>`;
    }
  }
  // 断面図の切断線（A-A など）
  if (opts.sectionLines?.length) {
    const bx0 = minX - 700;
    const bx1 = maxX + 700;
    const by0 = minY - 700;
    const by1 = maxY + 700;
    for (const sl of opts.sectionLines) {
      const n = { x: sl.nx, y: sl.nz };
      const d = sl.d * 1000;
      const t = { x: -n.y, y: n.x };
      const p0 = { x: n.x * d, y: n.y * d };
      // 矩形との交点（パラメータ範囲）
      let tMin = -Infinity;
      let tMax = Infinity;
      for (const [c0, c1, pc, tc] of [
        [bx0, bx1, p0.x, t.x],
        [by0, by1, p0.y, t.y],
      ] as const) {
        if (Math.abs(tc) < 1e-9) continue;
        const a = (c0 - pc) / tc;
        const b = (c1 - pc) / tc;
        tMin = Math.max(tMin, Math.min(a, b));
        tMax = Math.min(tMax, Math.max(a, b));
      }
      if (!(tMax > tMin)) continue;
      const A = { x: p0.x + t.x * tMin, y: p0.y + t.y * tMin };
      const B = { x: p0.x + t.x * tMax, y: p0.y + t.y * tMax };
      s += `<line x1="${A.x.toFixed(0)}" y1="${A.y.toFixed(0)}" x2="${B.x.toFixed(0)}" y2="${B.y.toFixed(0)}" stroke="#111" stroke-width="22" stroke-dasharray="500 200 80 200"/>`;
      // 両端に見る向き（−n）の矢印と記号
      for (const E of [A, B]) {
        const ex = E.x - n.x * 450;
        const ey = E.y - n.y * 450;
        s += `<line x1="${E.x.toFixed(0)}" y1="${E.y.toFixed(0)}" x2="${ex.toFixed(0)}" y2="${ey.toFixed(0)}" stroke="#111" stroke-width="30"/>`;
        const hx = ex - n.x * 180;
        const hy = ey - n.y * 180;
        s += `<polygon points="${(ex - n.x * 60 + t.x * 130).toFixed(0)},${(ey - n.y * 60 + t.y * 130).toFixed(0)} ${(ex - n.x * 60 - t.x * 130).toFixed(0)},${(ey - n.y * 60 - t.y * 130).toFixed(0)} ${hx.toFixed(0)},${hy.toFixed(0)}" fill="#111"/>`;
        s += `<text x="${(E.x + t.x * 0 + n.x * 330).toFixed(0)}" y="${(E.y + n.y * 330 + 90).toFixed(0)}" font-size="260" font-weight="700" text-anchor="middle" fill="#111">${esc(sl.label)}</text>`;
      }
    }
  }
  // 木造チェックの赤表示（一番上に描く）
  if (opts.marks?.length) {
    const RED = '#d7263d';
    for (const mk of opts.marks) {
      let lx = NaN;
      let ly = NaN;
      for (const r of mk.rects ?? []) {
        s += `<rect x="${r.minX.toFixed(0)}" y="${r.minY.toFixed(0)}" width="${(r.maxX - r.minX).toFixed(0)}" height="${(r.maxY - r.minY).toFixed(0)}" fill="${RED}" fill-opacity="0.08" stroke="${RED}" stroke-width="40" stroke-dasharray="180 100"/>`;
        if (Number.isNaN(lx)) {
          lx = (r.minX + r.maxX) / 2;
          ly = r.minY - 120;
        }
      }
      for (const l of mk.lines ?? []) {
        s += `<line x1="${l.a.x.toFixed(0)}" y1="${l.a.y.toFixed(0)}" x2="${l.b.x.toFixed(0)}" y2="${l.b.y.toFixed(0)}" stroke="${RED}" stroke-width="70" stroke-linecap="round" stroke-dasharray="220 140" opacity="0.85"/>`;
        if (Number.isNaN(lx)) {
          lx = (l.a.x + l.b.x) / 2;
          ly = (l.a.y + l.b.y) / 2 - 160;
        }
      }
      if (mk.label && !Number.isNaN(lx)) {
        s += `<text x="${lx.toFixed(0)}" y="${ly.toFixed(0)}" font-size="230" font-weight="700" text-anchor="middle" fill="${RED}" stroke="#fff" stroke-width="60" paint-order="stroke" stroke-linejoin="round">${esc(mk.label)}</text>`;
      }
    }
  }
  return { inner: s, vb, defs: PLAN_DEFS };
}

function cross(ax: number, ay: number, bx: number, by: number) {
  return ax * by - ay * bx;
}

function esc(s: string) {
  return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
}

/** 文字幅の目安（全角 = 1、半角 = 0.6） */
/**
 * 長い室名を 2 行に分ける位置: 字の種類（漢字・カタカナ・ひらがな・英数字）が変わる所のうち、真ん中にいちばん近い所。
 * 「脱衣ランドリー」→ 脱衣／ランドリー、「ファミリークローゼット」は字の種類が変わらないので分けない（null）
 */
export function splitRoomName(name: string): [string, string] | null {
  const cs = [...name];
  // 中黒は前の字と同じ種類として扱わず、区切りそのもの（中黒の前後どちらでも分けられる）
  const cls = (ch: string) => (ch === '・' ? 'p' : /[\u30a0-\u30ff]/.test(ch) ? 'k' : /[\u3040-\u309f]/.test(ch) ? 'h' : /[\x20-\x7e]/.test(ch) ? 'a' : 'j');
  let best = -1;
  let bd = Infinity;
  for (let i = 2; i <= cs.length - 2; i++) {
    if (cls(cs[i - 1]) === cls(cs[i])) continue;
    const d = Math.abs(i - cs.length / 2);
    if (d < bd) {
      bd = d;
      best = i;
    }
  }
  if (best < 0) return null;
  // 行の変わり目に来た中黒・スペースは落とす（「キャットウォーク・」「猫部屋」→「キャットウォーク」「猫部屋」）
  const trim = (t: string) => t.replace(/^[・\s]+|[・\s]+$/g, '');
  const a = trim(cs.slice(0, best).join(''));
  const b = trim(cs.slice(best).join(''));
  return a && b ? [a, b] : null;
}

function textEm(t: string): number {
  let w = 0;
  for (const ch of t) w += /[\x20-\x7e｡-ﾟ]/.test(ch) ? 0.6 : 1;
  return Math.max(1, w);
}

function dimLine(x1: number, y1: number, x2: number, y2: number, label: string, vertical: boolean, flip = false, hl = false) {
  let s = `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${hl ? '#222' : '#555'}" stroke-width="8"/>`;
  for (const [x, y] of [
    [x1, y1],
    [x2, y2],
  ])
    // 御社の図面は寸法の端を小さな丸で描く
    s += hl ? `<circle cx="${x}" cy="${y}" r="34" fill="#fff" stroke="#222" stroke-width="10"/>` : `<line x1="${x - 55}" y1="${y + 55}" x2="${x + 55}" y2="${y - 55}" stroke="#333" stroke-width="14"/>`;
  const L = Math.hypot(x2 - x1, y2 - y1);
  // 御社の図面: 寸法の文字は紙の上で約 1.8mm（1/100 で 180）
  const fs = Math.min(hl ? 200 : 150, Math.max(90, L / 4.2));
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const d = flip ? -70 : 70;
  const col = hl ? '#222' : '#444';
  if (vertical) s += `<text x="${cx - d}" y="${cy}" font-size="${fs.toFixed(0)}" fill="${col}" text-anchor="middle" transform="rotate(-90 ${cx - d} ${cy})" dy="${flip ? fs * 0.75 : 0}">${label}</text>`;
  else s += `<text x="${cx}" y="${cy - d}" font-size="${fs.toFixed(0)}" fill="${col}" text-anchor="middle" dy="${flip ? fs * 0.75 : 0}">${label}</text>`;
  return s;
}

/** スケールバー（0〜5m） */
function scaleBar(x: number, y: number): string {
  let s = '';
  for (let i = 0; i < 5; i++) s += `<rect x="${x + i * 1000}" y="${y}" width="1000" height="90" fill="${i % 2 ? '#fff' : '#333'}" stroke="#333" stroke-width="10"/>`;
  for (const m of [0, 1, 2, 5]) s += `<text x="${x + m * 1000}" y="${y + 260}" font-size="130" text-anchor="middle" fill="#555">${m}${m === 5 ? 'm' : ''}</text>`;
  return s;
}

export function northArrow(x: number, y: number, angleDeg: number, r = 380) {
  return `<g transform="translate(${x} ${y}) rotate(${angleDeg})"><circle r="${r}" fill="none" stroke="#333" stroke-width="18"/><path d="M0 ${-r * 1.05} L${r * 0.32} ${r * 0.55} L0 ${r * 0.3} L${-r * 0.32} ${r * 0.55} Z" fill="#333"/><text y="${-r * 1.25}" font-size="${r * 0.7}" text-anchor="middle" fill="#333" font-weight="bold">N</text></g>`;
}
