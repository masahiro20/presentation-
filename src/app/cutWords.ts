/**
 * 写真仕上げ（画像生成 AI）の説明文のうち、「設計を 1 つずつ固定する」文を作る。画面・state には依らない（テストできる形）。
 *
 * 写真仕上げは、下絵で守った設計を変えてしまうことがある（階段の鉄の色・壁の色・キッチンの色・吊戸・巾木・
 * ダウンライト・クッション。docs/HOMELANDICK_STYLE.md 8 章）。お客様が最後に見るのは仕上げた写真なので、
 * 色は 3D の素材の色（#rrggbb と色の言葉・素材の名前）で、物の数は「下絵のとおり」で、説明文に書いて固定する。
 */
import { dayLampsShown } from '../styles/presets';
import type { InteriorStyle, TimeOfDay } from '../styles/presets';
import type { MatSpec } from '../styles/textures';
import type { StairBuild, StairLook } from '../core/types';
import type { DoorLook } from '../core/doorFinish';

type Words = { ja: string; en: string };

/** #rgb / #rrggbb → HSL（h: 0〜360、s・l: 0〜1） */
function hsl(hex: string): { h: number; s: number; l: number } {
  const m = hex.replace('#', '');
  const full = m.length === 3 ? m.split('').map((c) => c + c).join('') : m.padEnd(6, '0');
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-6) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: h * 60, s, l };
}

/** 色コードを 6 桁の小文字にそろえる */
export function hex6(hex: string): string {
  const m = hex.replace('#', '').toLowerCase();
  return '#' + (m.length === 3 ? m.split('').map((c) => c + c).join('') : m.padEnd(6, '0').slice(0, 6));
}

/**
 * 色の言い方（日本語・英語）。画像生成 AI は色コードだけでは色を外すことがあるので、言葉を添える。
 * 住宅の内装に出る色（白〜グレー〜黒、木の色、くすんだ緑・青）を言い分ける
 */
export function colorWords(hex: string): Words {
  const { h, s, l } = hsl(hex);
  // 色味の強さ（最大と最小の差）。白に近い色は、HSL の彩度が大きく出るので、差で見る
  const chroma = s * (1 - Math.abs(2 * l - 1));
  // 黄〜橙の側（生成り・グレージュ・木の色の並び）
  const warm = h >= 15 && h <= 75;
  // 無彩色: 色味がごく弱い（#9c9a95 のような、ほぼ灰色を「グレージュ」と呼ばない）。寒色・緑の側は、もう少し広く灰色に入れる
  if (chroma < 0.03 || (!warm && (chroma < 0.06 || (chroma < 0.1 && l > 0.8)))) {
    if (l >= 0.93) return { ja: '白', en: 'white' };
    if (l >= 0.84) return { ja: 'オフホワイト', en: 'off-white' };
    if (l >= 0.68) return { ja: '明るいグレー', en: 'light grey' };
    if (l >= 0.48) return { ja: 'グレー', en: 'mid grey' };
    if (l >= 0.28) return { ja: '濃いグレー', en: 'dark grey' };
    if (l >= 0.1) return { ja: 'チャコール', en: 'charcoal' };
    return { ja: '黒', en: 'black' };
  }
  // 生成り〜グレージュ: 灰色に黄みが少しだけ入った色（塗り壁・タイル・面材に多い）。木の色の言葉（オーク・茶）で呼ばない
  // （グレージュの塗り壁を「オークの茶色の塗り壁」と書くと、仕上げで壁が茶色くなる）
  if (warm && chroma < 0.13) {
    if (l >= 0.84) return { ja: '生成りの白', en: 'warm off-white' };
    if (l >= 0.68) return { ja: '明るいグレージュ', en: 'light greige (pale warm grey-beige)' };
    if (l >= 0.48) return { ja: 'グレージュ', en: 'greige (warm grey-beige)' };
    if (l >= 0.28) return { ja: '濃いグレージュ', en: 'dark taupe (dark warm grey)' };
    return { ja: 'こげ茶', en: 'very dark brown' };
  }
  if (h < 15 || h >= 330) return l < 0.35 ? { ja: '濃い赤茶', en: 'dark reddish brown' } : { ja: 'くすんだ赤', en: 'muted red' };
  if (h < 50) {
    if (l >= 0.8) return { ja: '明るいベージュ', en: 'light beige' };
    if (l >= 0.62) return { ja: '明るい木の色（ベージュ）', en: 'light tan / pale oak' };
    if (l >= 0.45) return { ja: '木の色（オーク）', en: 'mid oak brown' };
    if (l >= 0.28) return { ja: '濃い茶', en: 'dark brown' };
    return { ja: 'こげ茶', en: 'very dark brown' };
  }
  if (h < 75) return l >= 0.6 ? { ja: '砂色', en: 'sand' } : { ja: 'くすんだ黄土', en: 'muted ochre' };
  if (h < 170) return l >= 0.55 ? { ja: 'くすんだ明るい緑', en: 'pale muted green' } : { ja: 'くすんだ緑', en: 'muted green' };
  if (h < 265) return s < 0.28 ? (l >= 0.5 ? { ja: '青みのグレー', en: 'blue-grey' } : { ja: '濃い青みのグレー', en: 'dark blue-grey' }) : l >= 0.5 ? { ja: 'くすんだ青', en: 'muted blue' } : { ja: '紺', en: 'navy' };
  return { ja: 'くすんだ紫', en: 'muted purple' };
}

/**
 * 素材の言い方（3D の素材の種類から）。
 * @param part 部位: 'front' = キッチンの扉・側面、'top' = 天板。3D では塗り・塗り壁の模様で描いていても、
 *   扉や天板を「塗り壁」と書かない（マットな面材・天板と言う）
 */
export function materialWords(s: MatSpec, part?: 'front' | 'top'): Words {
  switch (s.pattern) {
    case 'wood':
    case 'woodFloor':
    case 'herringbone':
    case 'woodSiding':
      return { ja: '木', en: 'wood' };
    case 'tileFloor':
      return { ja: 'タイル', en: 'tile' };
    case 'marble':
    case 'stone':
      return part ? { ja: '石目', en: 'stone look' } : { ja: '石', en: 'stone' };
    case 'concrete':
      return part ? { ja: 'モルタル調', en: 'mortar look' } : { ja: 'モルタル', en: 'mortar / concrete' };
    case 'solido':
      return { ja: 'セメント板', en: 'fibre-cement board' };
    default:
      break;
  }
  // 扉・天板は、塗り・塗り壁の模様で描いていても面材として言う
  if (part === 'front') return { ja: 'マットな面材', en: 'matte flat panel' };
  if (part === 'top') return { ja: 'マットな天板', en: 'matte solid worktop' };
  return s.pattern === 'plaster' || s.pattern === 'stucco' ? { ja: '塗り壁', en: 'matte plaster' } : { ja: 'マットな塗装', en: 'matte paint' };
}

/** 「#f1efea（生成りの白・塗り壁）」 */
export function swatch(s: MatSpec, part?: 'front' | 'top'): Words {
  const c = colorWords(s.color);
  const m = materialWords(s, part);
  return { ja: `${hex6(s.color)}（${c.ja}・${m.ja}）`, en: `${hex6(s.color)} (${c.en}, ${m.en})` };
}

/** 2 つの素材が、説明文の言葉として同じに見えるか（素材の言葉が同じで、色の言葉が同じか、色がごく近い） */
export function sameLook(a: MatSpec, b: MatSpec): boolean {
  if (materialWords(a).en !== materialWords(b).en) return false;
  if (colorWords(a.color).en === colorWords(b.color).en) return true;
  const ch = (hex: string) => [1, 3, 5].map((i) => parseInt(hex6(hex).slice(i, i + 2), 16));
  const ca = ch(a.color);
  const cb = ch(b.color);
  return Math.max(...ca.map((v, i) => Math.abs(v - cb[i]))) <= 32;
}

/** 背面収納の言い方: 腰の高さのカウンターだけか、吊戸・トール付きか（3D の形と同じにする。以前は、いつも「吊戸あり」と書いていた） */
export function cupboardLook(kind: 'counter' | 'mix'): Words {
  return kind === 'counter'
    ? {
        ja: '腰の高さのカウンター（取っ手なしの平らな扉）と、壁の棚板 2 枚だけ。その上の壁は空けたまま（吊戸・背の高い収納は付けない）',
        en: 'a low, waist-height back counter only (flat fronts, no handles) with two thin wooden shelves on the wall; the wall above stays empty — no wall cabinets, no tall units',
      }
    : {
        ja: 'カウンター・吊戸・背の高い収納（下絵のとおりの数と位置。足さない）',
        en: 'flat-front back counter with wall cabinets and a tall unit exactly as in the image (do not add more)',
      };
}

/** 巾木の言い方: 選んでいなければ「見せない」（御社のご提案: 壁が床にそのまま当たる）。選んであれば、その細い巾木だけ */
export function baseboardLook(chosen: boolean): Words {
  return chosen
    ? { ja: '高さ 30mm ほどの細い巾木だけ（太くしない）', en: 'a very thin baseboard (about 30 mm high) only; do not make it taller' }
    : { ja: '巾木は見せない（壁が床にそのまま当たり、細い影の線だけ）。巾木を足さない', en: 'no visible baseboard: the walls meet the floor with a thin shadow line only; do not add a baseboard' };
}

export interface InteriorLockInput {
  /** いまの内装（コーディネートで選んだ商品を反映した後。coordinate/catalog の interiorFor） */
  int: InteriorStyle;
  /** 室内の戸の色: 省略 = 壁になじませる（壁と同じ色）／'wood' = 木／'preset' = 内装の建具の色／'#rrggbb' = 手で選んだ色 */
  doorColor?: string;
  /**
   * このカットの部屋に面した戸の写り方（core/doorFinish.ts の doorLooksOfRoom。戸ごとに選んだ仕上げと、決まりで決まる LDK の入口のガラス戸）。
   * 省略時は、家全体の決まりの板の戸だけとして書く
   */
  doorLooks?: DoorLook[];
  /** 木の戸の木・ガラスの戸の框（scene/doorFinish.ts の doorWoodSpec・doorFrameSpec）。省略時は造作の木・黒い枠 */
  doorWood?: MatSpec;
  doorFrame?: MatSpec;
  tod: TimeOfDay;
  /** LDK（居間・食堂・キッチン）のカットか */
  ldk: boolean;
  /** 水まわり（洗面・浴室・トイレ）のカットか: 色の固定は書かない（物を足さない、だけ） */
  wet?: boolean;
  /** 内装の床（LDK・居室の床の素材）が写る部屋か。和室（畳）・玄関（土間）では false */
  floor?: boolean;
  /** 階段が写るカットか */
  stair?: boolean;
  stairBuild?: StairBuild;
  /** 階段ごとのこだわり指定（踏板の色・鉄の色）。指定のある所は、そちらの文に任せる */
  stairLook?: StairLook;
  /** コーディネートで巾木を選んであるか */
  baseboardChosen?: boolean;
  /**
   * このカットの部屋に、アクセントの素材の面があるか（building の accentRoomIdsOf）。
   * true = ある（「色の違う 1 面だけ」と書く）／false = 無い（アクセントの色は書かず、「壁は 1 色。濃い壁を足さない」と書く）／
   * 省略 = 部屋が分からないカット（下絵で色の違う面だけ、と書く）
   */
  accent?: boolean;
}

/** 戸の素材（materials.ts の int.door と同じ決め方） */
function doorSpec(i: InteriorStyle, doorColor?: string): MatSpec {
  if (!doorColor) return { ...i.wall, pattern: 'paint' };
  if (doorColor === 'wood') return { pattern: 'wood', color: '#b89572' };
  if (doorColor === 'preset') return i.door;
  return { pattern: 'paint', color: doorColor };
}

/**
 * 内観のカットの「固定する設計」の文。色（床・壁・天井・戸・キッチン・階段）、巾木、天井の器具、ラグ・小物。
 * 説明文の最後に足す
 */
export function interiorLock(o: InteriorLockInput): Words {
  const i = o.int;
  const ja: string[] = [];
  const en: string[] = [];
  if (!o.wet) {
    const cj: string[] = [];
    const ce: string[] = [];
    const doorJa: string[] = [];
    const doorEn: string[] = [];
    const add = (labelJa: string, labelEn: string, s: MatSpec, part?: 'front' | 'top') => {
      const w = swatch(s, part);
      cj.push(`${labelJa} ${w.ja}`);
      ce.push(`${labelEn} ${w.en}`);
    };
    if (o.floor) add('床', 'floor', i.floor);
    add('壁', 'walls', i.wall);
    add('天井', 'ceiling', o.ldk ? (i.ceilingMain ?? i.ceiling) : i.ceiling);
    // 戸: 写っている戸の仕上げごとに色を固定する（戸ごとに選んだ木の戸・ガラスの戸を、板の戸の色で塗りつぶさせない）
    const looks: DoorLook[] = o.doorLooks?.length ? o.doorLooks : ['flat'];
    const flat = doorSpec(i, o.doorColor);
    const blend: MatSpec = { ...i.wall, pattern: 'paint' };
    const one = looks.length === 1;
    if (looks.includes('flat')) add(one ? '室内の戸' : '室内の板の戸', one ? 'interior doors' : 'solid interior doors', flat);
    if (looks.includes('blend') && !(looks.includes('flat') && sameLook(flat, blend))) add(one ? '室内の戸' : '壁になじむ戸', one ? 'interior doors' : 'flush doors finished like the walls', blend);
    if (looks.includes('wood')) add(one ? '室内の戸（木目は縦）' : '木の戸（木目は縦）', one ? 'interior doors (vertical grain)' : 'wooden doors (vertical grain)', o.doorWood ?? { ...i.furniture.wood, pattern: 'wood' });
    const frame = o.doorFrame ? swatch(o.doorFrame) : { ja: '黒', en: 'black' };
    if (looks.includes('glass')) {
      doorJa.push(`ガラスの戸は、${frame.ja}の細い枠に透明なガラスのまま（板の戸に変えない・枠を太くしない・格子を足さない）。`);
      doorEn.push(`The glazed door keeps its thin ${frame.en} frame and clear glass: do not turn it into a solid door, thicken the frame or add glazing bars.`);
    }
    if (looks.includes('frosted')) {
      doorJa.push(`すりガラスの戸は、${frame.ja}の細い枠に乳白のすりガラスのまま（透明なガラスにしない・板の戸に変えない）。`);
      doorEn.push(`The frosted-glass door keeps its thin ${frame.en} frame and translucent frosted glass: do not make the glass clear and do not turn it into a solid door.`);
    }
    if (o.ldk) {
      add('キッチンの扉・側面', 'kitchen fronts and side panels', i.furniture.cabinet, 'front');
      add('キッチンの天板', 'kitchen worktop', i.furniture.counter, 'top');
    }
    if (o.stair) {
      // 階段の鉄・木の骨組み（materials.ts: 鉄骨 = f.metal、白い指定 = f.steelWhite、木のスケルトン = f.paintBlack）
      const frame = o.stairLook?.frame === 'white' ? '#eceae5' : o.stairBuild === 'woodSkeleton' ? '#242424' : !o.stairBuild || o.stairBuild === 'steel' ? i.furniture.metal : null;
      if (frame) {
        const c = colorWords(frame);
        cj.push(`階段の桁・手すり ${hex6(frame)}（${c.ja}）`);
        ce.push(`stair stringers and balustrade ${hex6(frame)} (${c.en})`);
      }
      // 踏板: こだわり指定があればそちらの文。無ければ床に合わせた木（materials.ts の stairWoodSpec と同じ）
      if (!o.stairLook?.tread) {
        const woodFloor = i.floor.pattern === 'woodFloor' || i.floor.pattern === 'herringbone';
        add('階段の踏板', 'stair treads', { ...(woodFloor ? i.floor : i.furniture.wood), pattern: 'wood' });
      }
    }
    ja.push(`色の固定（この色のまま。塗り替えない・別の素材にしない）: ${cj.join('、')}。`);
    en.push(`Fixed colours — keep exactly, do not recolour or swap the material: ${ce.join('; ')}.`);
    ja.push(...doorJa);
    en.push(...doorEn);
    // 素材ボードは、選んでいない部位を既定の商品の見本で載せることがある。食い違ったときにどちらを取るかを決めておく
    // （1 つの依頼の中で「素材ボードと同じ色に」と「この色のまま」が食い違うと、仕上げがどちらかへ振れる）
    ja.push('上の商品名・同梱の素材ボードと、この色の固定が食い違って見えるときは、色の固定と下絵の色を優先する。');
    en.push('If a product name above or the attached material board seems to disagree with these fixed colours, the fixed colours and the base image win.');
    // アクセントの壁: その部屋に、アクセントの素材の面があるときだけ色を書く。面の無い部屋のカットに書くと、仕上げで濃い壁が足される
    const accentDiffers = !!i.accentWall && (hex6(i.accentWall.color) !== hex6(i.wall.color) || materialWords(i.accentWall).en !== materialWords(i.wall).en);
    if (accentDiffers && o.accent !== false) {
      const w = swatch(i.accentWall!);
      ja.push(`アクセントの壁は、下絵で色の違う 1 面だけ ${w.ja}。ほかの壁へ広げない。`);
      en.push(`The accent wall is only the one wall that is a different colour in the image, ${w.en}; do not spread it to other walls.`);
    } else {
      ja.push('この部屋の壁は、どの面も上の壁の色 1 色。色の濃い壁・石やタイルや板を張った壁を足さない（開口の奥に、別の部屋の色の違う壁が下絵に見えていれば、それはそのまま）。');
      en.push('Every wall of this room is the single wall colour above: do not add an accent wall, a darker wall, or stone, tile or timber cladding on any wall (if a differently coloured wall of another room is visible through an opening in the image, leave it exactly as it is).');
    }
    const bb = baseboardLook(!!o.baseboardChosen);
    ja.push(`${bb.ja}。`);
    en.push(`${bb.en[0].toUpperCase()}${bb.en.slice(1)}.`);
    if (o.ldk) {
      // 昼も、明るいテイストの 3D は器具（小さな丸）を見せる（2026-12-22 実物の家に寄せた）。説明文も 3D と同じにする
      if (o.tod === 'evening' || o.tod === 'night' || dayLampsShown(i)) {
        ja.push('天井の照明は、下絵にある位置の小さな器具だけ（数を増やさない・等間隔の格子に並べない）。');
        en.push('Ceiling lights only where they are in the image (small recessed fixtures in tight groups); do not add more and do not arrange them in a grid.');
      } else {
        ja.push('リビング・ダイニング・キッチンの天井に、ダウンライトなどの器具を描かない（天井は 1 枚の平らな面。下絵にある間接照明の光の帯はそのまま）。');
        en.push('No recessed downlights or other light fixtures on the living / dining / kitchen ceiling: it stays one clean, uninterrupted plane (keep any indirect cove light that is in the image).');
      }
    }
  }
  ja.push(`ラグは敷かない。下絵に無いクッション・掛け布・本・器・花器・植物・小物を足さない。${o.ldk && !o.wet ? 'キッチンの天板の上には何も置かない。' : ''}`);
  en.push(`No rug. Do not add cushions, throws, books, bowls, vases, plants or any other objects that are not in the image.${o.ldk && !o.wet ? ' The kitchen worktop stays completely empty.' : ''}`);
  return { ja: ja.join(''), en: en.join(' ') };
}

/**
 * 外観のカットの「固定する設計」の文: 外の天井の木（玄関の庇の裏・ポーチの天井、軒の深い家は軒天）。
 * 3D はここを内装の木と同じ色の板で描くが、説明文の「軒天」は選んだ商品（既定は塗りのボード）の言葉なので、
 * 書いておかないと仕上げで木が塗りつぶされる。木を描いていない家（庇もポーチも無く、軒も浅い）には書かない
 */
export function exteriorLock(o: { board: MatSpec; underCanopy: boolean; eavesWood: boolean }): Words | null {
  if (!o.underCanopy && !o.eavesWood) return null;
  const w = swatch(o.board);
  const whereJa = [o.underCanopy ? '玄関の庇の裏・ポーチの天井' : '', o.eavesWood ? '軒天' : ''].filter(Boolean).join('・');
  const whereEn = [o.underCanopy ? 'the underside of the entrance canopy and the porch ceiling' : '', o.eavesWood ? 'the eaves soffit' : ''].filter(Boolean).join(' and ');
  return {
    ja: `外の天井の固定: ${whereJa}は、下絵のとおり木の板 ${w.ja}。上の「軒天」の商品の言葉と違って見えるときは、こちらと下絵を優先する（塗りつぶさない）。外壁には、下絵で木になっていない所に木を張らない。`,
    en: `Fixed: ${whereEn} ${o.underCanopy ? 'are' : 'is'} timber boarding exactly as in the image, ${w.en}; where this differs from the soffit product named above, this and the base image win — do not paint it over. Do not add timber cladding to exterior walls that are not timber in the image.`,
  };
}
