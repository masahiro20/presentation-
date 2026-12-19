/**
 * 素材ボード: コーディネートで選んだ商品の見本（実物写真があればそれ、無ければ 3D と同じ質感イメージ）を
 * 部位の名前・メーカー・商品名・色と一緒に 1 枚の画像に並べる。
 * カット集に同梱し、画像生成 AI（Nano Banana Pro）に下絵と一緒に「参考画像」として渡すためのもの
 * （文字で「オーク」と書くより、実物の板の写真を見せた方が仕上がりの色・木目が決まる）。
 */
import { FINISH_CATEGORIES, selectedProduct, stylesFor, type Product } from '../coordinate/catalog';
import { lookOf, materialOf, specOf, textureChip } from '../coordinate/samples';
import { colorWords, hex6, materialWords, sameLook } from './cutWords';
import type { DesignOptions } from '../styles/presets';
import type { MatSpec } from '../styles/textures';
import { state } from './state';

export interface BoardEntry {
  catId: string;
  label: string;
  product: Product;
  url?: string;
  real: boolean;
}

/** ボードに載せる部位（設備は載せない。見た目に関わる順） */
const ORDER = ['extWall', 'accent', 'roof', 'soffit', 'sash', 'entDoor', 'entFloor', 'floor', 'wall', 'accentWall', 'ceiling', 'door', 'baseboard', 'stair', 'kitchen', 'cupboard', 'pendant', 'wetFloor', 'washWall', 'vanity', 'bath'];

/** 選んでいなくても既定の商品が 3D に反映される部位（catalog の stylesFor と同じ）。ここは今までどおり商品の見本を載せる */
const APPLIED_BY_DEFAULT = new Set(['kitchen', 'cupboard']);

/**
 * 選んでいない部位に、3D の素材（テイストの素材）を載せるか。
 * 3D は、選んでいない部位をテイストの素材のまま描く。既定の商品（オークの床・白いクロス）がそれと違う見た目のとき、
 * 既定の商品の見本を載せると、同じ依頼の中の説明文（3D の色で固定）・下絵と食い違う（タイルの床のテイストに「オークの床」の見本）。
 * そのときは 3D の素材を返す。同じ見た目・選んである・3D に関わらない部位は null（今までどおり商品を載せる）
 */
export function tasteLookFor(catId: string, d: DesignOptions): MatSpec | null {
  if (d.finishes?.[catId] || APPLIED_BY_DEFAULT.has(catId)) return null;
  const cat = FINISH_CATEGORIES.find((c) => c.id === catId);
  if (!cat) return null;
  const styles = stylesFor(d);
  // 室内の戸: 選んでいなければ、3D は壁になじむ色（materials.ts の int.door）。色を手で決めてあれば、そのまま商品を載せる
  if (catId === 'door' && d.specPatch?.doorColor) return null;
  const now = catId === 'door' ? ({ ...styles.int.wall, pattern: 'paint' } as MatSpec) : specOf(catId, styles);
  if (!now) return null;
  const p = selectedProduct(cat, d);
  // 「なし」の商品（アクセントなし）が既定でも、テイストにアクセントの素材があれば 3D には出る
  const byDefault = p.apply ? materialOf(catId, p, d) : undefined;
  if (byDefault && sameLook(now, byDefault)) return null;
  // 見た目に関わらない商品（apply の無い設備）は、そのまま
  if (!p.apply) return null;
  return now;
}

/** 3D の素材（テイストの素材）を、ボードの 1 枚として載せるための名前（商品は未選択） */
function tasteProduct(catId: string, spec: MatSpec): Product {
  const c = colorWords(spec.color);
  const m = materialWords(spec);
  return { id: `taste.${catId}`, maker: 'テイストの仕上げ', name: `${c.ja}（${m.ja}）`, code: `商品は未選択 ${hex6(spec.color)}`, swatch: [spec.color] };
}

export function boardEntries(samples: Record<string, string> | undefined): BoardEntry[] {
  const out: BoardEntry[] = [];
  for (const id of ORDER) {
    const cat = FINISH_CATEGORIES.find((c) => c.id === id);
    if (!cat) continue;
    const label = cat.label.replace(/（.*?）/g, '');
    // 巾木: 選んでいなければ 3D には巾木を描かず、説明文にも「巾木は見せない」と書く。白い巾木の見本だけが載ると、仕上げで巾木が足される
    if (id === 'baseboard' && !state.design.finishes?.baseboard) continue;
    // 選んでいない部位で、既定の商品が 3D と違う見た目なら、3D の素材の見本を載せる（説明文・下絵と同じ色にする）
    const taste = tasteLookFor(id, state.design);
    if (taste) {
      out.push({ catId: id, label, product: tasteProduct(id, taste), url: chip(taste), real: false });
      continue;
    }
    const p = selectedProduct(cat, state.design);
    if (/^(acc|aw)\.none$/.test(p.id)) continue;
    // 実物写真があれば部位を問わず載せる（キッチン・浴室・照明はメーカーの商品写真が事務所の既定に入る）
    const look = lookOf(id, p, state.design, samples);
    out.push({ catId: id, label, product: p, url: look?.url, real: !!look?.real });
  }
  return out;
}

/** 質感イメージ（画面の無い所では作れないので、色見本の帯に任せる） */
function chip(spec: MatSpec): string | undefined {
  try {
    return typeof document === 'undefined' ? undefined : textureChip(spec);
  } catch {
    return undefined;
  }
}

const loadImage = (url: string) =>
  new Promise<HTMLImageElement | null>((res) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => res(null);
    im.src = url;
  });

/** 素材ボードを JPEG の data URL にする（幅 W px。4 列） */
export async function renderMaterialBoard(entries: BoardEntry[], W = 1800): Promise<string> {
  const cols = 4;
  const pad = 28;
  const tileW = Math.floor((W - pad * (cols + 1)) / cols);
  const imgH = Math.round(tileW * 0.62);
  const textH = 92;
  const tileH = imgH + textH;
  const rows = Math.ceil(entries.length / cols);
  const headH = 80;
  const H = headH + pad + rows * (tileH + pad);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#f4f2ee';
  g.fillRect(0, 0, W, H);
  g.fillStyle = '#222';
  g.font = `600 ${Math.round(W / 56)}px 'Noto Sans JP','Hiragino Sans','Yu Gothic',sans-serif`;
  g.fillText(`${state.name || ''}　素材ボード（仕上げの見本）`, pad, headH * 0.62);
  g.font = `${Math.round(W / 95)}px 'Noto Sans JP','Hiragino Sans','Yu Gothic',sans-serif`;
  g.fillStyle = '#666';
  g.fillText('MATERIAL BOARD — reference for the finishing AI: match these colors and textures', pad, headH * 0.62 + Math.round(W / 60));
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const x = pad + (i % cols) * (tileW + pad);
    const y = headH + pad + Math.floor(i / cols) * (tileH + pad);
    g.fillStyle = '#fff';
    g.fillRect(x, y, tileW, tileH);
    g.strokeStyle = 'rgba(0,0,0,0.12)';
    g.strokeRect(x + 0.5, y + 0.5, tileW - 1, tileH - 1);
    const im = e.url ? await loadImage(e.url) : null;
    if (im) {
      // 中央をトリミングして枠いっぱいに
      const r = Math.max(tileW / im.width, imgH / im.height);
      const sw = tileW / r;
      const sh = imgH / r;
      g.drawImage(im, (im.width - sw) / 2, (im.height - sh) / 2, sw, sh, x, y, tileW, imgH);
    } else {
      // 見本画像が無い部位は色見本の帯
      const sw = e.product.swatch.length ? e.product.swatch : ['#ccc'];
      const w = tileW / sw.length;
      sw.forEach((c, k) => {
        g.fillStyle = c;
        g.fillRect(x + k * w, y, w, imgH);
      });
    }
    if (e.real) {
      g.fillStyle = 'rgba(0,0,0,0.6)';
      g.fillRect(x + 8, y + 8, 56, 22);
      g.fillStyle = '#fff';
      g.font = `600 13px 'Noto Sans JP','Hiragino Sans',sans-serif`;
      g.fillText('実物', x + 16, y + 24);
    }
    g.fillStyle = '#777';
    g.font = `${Math.round(tileW / 26)}px 'Noto Sans JP','Hiragino Sans','Yu Gothic',sans-serif`;
    g.fillText(e.label, x + 12, y + imgH + 26);
    g.fillStyle = '#222';
    g.font = `600 ${Math.round(tileW / 21)}px 'Noto Sans JP','Hiragino Sans','Yu Gothic',sans-serif`;
    const name = `${e.product.maker}　${e.product.name}`;
    g.fillText(fit(g, name, tileW - 24), x + 12, y + imgH + 54);
    g.fillStyle = '#555';
    g.font = `${Math.round(tileW / 26)}px 'Noto Sans JP','Hiragino Sans','Yu Gothic',sans-serif`;
    g.fillText(fit(g, [e.product.code, e.product.color].filter(Boolean).join('　'), tileW - 24), x + 12, y + imgH + 78);
  }
  return cv.toDataURL('image/jpeg', 0.9);
}

function fit(g: CanvasRenderingContext2D, t: string, w: number): string {
  if (g.measureText(t).width <= w) return t;
  let s = t;
  while (s.length > 1 && g.measureText(s + '…').width > w) s = s.slice(0, -1);
  return s + '…';
}
