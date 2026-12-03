/**
 * 現況写真から、周辺建物の外壁・屋根の色を取る（日照の「周辺建物」の案内から）。
 * 写真を開き、1 回目のタップで外壁、2 回目で屋根（省略可）の色を取る。タップした所のまわり（写真の 1% 角）の平均色。
 * 白飛び・黒つぶれの画素は平均から外す（日の当たった白壁が真っ白、陰が真っ黒にならないように）
 */
import { h, modal, toast } from './dom';

export interface PhotoColors {
  wall?: string;
  roof?: string;
}

const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('')}`;

/** 画素の配列（RGBA）の、点 (x, y) のまわり半径 r の平均色。白飛び・黒つぶれを除く。取れなければ null */
export function averageColor(data: Uint8ClampedArray, width: number, height: number, x: number, y: number, r: number): string | null {
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let n = 0;
  const x0 = Math.max(0, Math.floor(x - r));
  const x1 = Math.min(width - 1, Math.ceil(x + r));
  const y0 = Math.max(0, Math.floor(y - r));
  const y1 = Math.min(height - 1, Math.ceil(y + r));
  for (let yy = y0; yy <= y1; yy++)
    for (let xx = x0; xx <= x1; xx++) {
      const i = (yy * width + xx) * 4;
      const R = data[i];
      const G = data[i + 1];
      const B = data[i + 2];
      const mx = Math.max(R, G, B);
      const mn = Math.min(R, G, B);
      if (mx > 250 || mn < 6) continue;
      sr += R;
      sg += G;
      sb += B;
      n++;
    }
  return n ? hex(sr / n, sg / n, sb / n) : null;
}

/** 写真のファイルを選ばせる（選ばなければ null） */
export function choosePhoto(): Promise<File | null> {
  return new Promise((resolve) => {
    const inp = h('input', { type: 'file', accept: 'image/*' }) as HTMLInputElement;
    inp.addEventListener('change', () => resolve(inp.files?.[0] ?? null));
    inp.click();
  });
}

/** 写真から色を取る画面。決めたら onDone（外壁・屋根の色） */
export async function pickColorsFromPhoto(file: File, title: string, onDone: (c: PhotoColors) => void): Promise<void> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    toast('この写真は開けませんでした（iPhone の HEIC はブラウザで開けないことがあります。JPEG で保存し直してください）', 'error', 8000);
    return;
  }
  // 色を取る用の原寸に近い画（長辺 1600 px まで）と、見せる用の大きさ
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const W = Math.round(bmp.width * scale);
  const H = Math.round(bmp.height * scale);
  const work = document.createElement('canvas');
  work.width = W;
  work.height = H;
  const wctx = work.getContext('2d', { willReadFrequently: true })!;
  wctx.drawImage(bmp, 0, 0, W, H);
  const px = wctx.getImageData(0, 0, W, H);
  const view = h('canvas', { style: 'max-width:100%;max-height:60vh;display:block;margin:0 auto;cursor:crosshair;border-radius:6px' }) as HTMLCanvasElement;
  view.width = W;
  view.height = H;
  const vctx = view.getContext('2d')!;
  const picked: PhotoColors = {};
  const marks: { x: number; y: number; label: string }[] = [];
  const sw = (label: string, c?: string) =>
    h('span', { style: 'display:inline-flex;align-items:center;gap:6px;margin-right:14px' }, h('span', { style: `display:inline-block;width:26px;height:18px;border-radius:4px;border:1px solid #ccc;background:${c ?? 'repeating-linear-gradient(45deg,#eee 0 4px,#fff 4px 8px)'}` }), `${label}${c ? '' : '（未）'}`);
  const status = h('div', { style: 'margin:8px 0 0;font-size:13px' });
  const guide = h('p', { class: 'hint', style: 'margin:0 0 8px' }, '1 回目: 外壁（日の当たっていない落ち着いた所）、2 回目: 屋根 をタップ。屋根が写っていなければ外壁だけで決めてください。');
  const redraw = () => {
    vctx.drawImage(work, 0, 0);
    const r = Math.max(6, Math.round(Math.max(W, H) * 0.01));
    for (const m of marks) {
      vctx.lineWidth = 3;
      vctx.strokeStyle = '#fff';
      vctx.strokeRect(m.x - r, m.y - r, r * 2, r * 2);
      vctx.lineWidth = 1.5;
      vctx.strokeStyle = '#e5531f';
      vctx.strokeRect(m.x - r, m.y - r, r * 2, r * 2);
      vctx.font = `${Math.max(14, Math.round(W / 50))}px sans-serif`;
      vctx.fillStyle = '#e5531f';
      vctx.fillText(m.label, m.x + r + 4, m.y + 5);
    }
    status.replaceChildren(sw('外壁', picked.wall), sw('屋根', picked.roof));
  };
  view.addEventListener('click', (e: MouseEvent) => {
    const rect = view.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * W;
    const y = ((e.clientY - rect.top) / rect.height) * H;
    const c = averageColor(px.data, W, H, x, y, Math.max(6, Math.max(W, H) * 0.01));
    if (!c) {
      toast('その所は白飛び・黒つぶれで色が取れません。少しずらしてタップしてください', 'info');
      return;
    }
    if (!picked.wall || (picked.wall && picked.roof)) {
      picked.wall = c;
      delete picked.roof;
      marks.length = 0;
      marks.push({ x, y, label: '外壁' });
    } else {
      picked.roof = c;
      marks.push({ x, y, label: '屋根' });
    }
    redraw();
  });
  redraw();
  modal(
    `${title}: 現況写真から色を取る`,
    h('div', null, guide, view, status),
    [
      { label: 'やめる' },
      {
        label: 'この色にする',
        primary: true,
        onClick: () => {
          if (!picked.wall && !picked.roof) {
            toast('写真の外壁をタップしてから決めてください', 'info');
            return;
          }
          onDone({ ...picked });
        },
      },
    ],
    true,
  );
}
