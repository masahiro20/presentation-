/**
 * 現況図（現況測量図）から、敷地の中の地形の高さの点を取り込む画面（「敷地の中の傾斜・段」から開く）。
 *
 * 手順（画面の上から）:
 *  1. 現況図を開く（CAD から出した PDF なら高さの文字を自動で拾う。スキャン・写真の画像は点を手で打つ）
 *  2. 敷地の角を 2 つ合わせる（どの角かを選び、図面のその角をクリック）→ 図面の位置が間取りの図面座標に重なる
 *  3. 高さの点を確かめる（オレンジ = 取り込む。クリックで外す／戻す。何も無い所をクリックすると点を足して高さを入れる）
 *  4. 基準（前面道路の路面）の図面上の高さ（既定 = いちばん低い点）→「取り込む」
 */
import { h, modal, toast } from './dom';
import type { BuildingModel, TerrainPoint, Vec2 } from '../core/types';
import { siteCorners, type Extents } from '../core/siteTerrain';
import { defaultDatum, findHeightLabels, similarityFrom2, similarityScale, snapLabels, surveyToTerrainPoints, type HeightLabel } from '../core/surveyHeights';
import { renderPdfPageWithTexts } from '../parser/browser';

interface Ctx {
  ext: Extents;
  roadSide: string;
}

const cornerName = (p: Vec2, ext: Extents, i: number): string => {
  const l = p.x - ext.minX < (ext.maxX - ext.minX) / 2;
  const t = p.y - ext.minY < (ext.maxY - ext.minY) / 2;
  return `${i + 1}: ${t ? (l ? '左上' : '右上') : l ? '左下' : '右下'}の角`;
};

/** 画面を開く。取り込んだら onApply（高さの点・基準の説明） */
export function openSurveyImport(model: BuildingModel, c: Ctx, onApply: (points: TerrainPoint[], note: string) => void): void {
  const corners = siteCorners(model, c.ext);
  type Pick = { label: HeightLabel; on: boolean };
  let picks: Pick[] = [];
  let canvas: HTMLCanvasElement | null = null;
  let pdfData: Uint8Array | null = null;
  let pageNo = 1;
  let numPages = 1;
  let mode: 'points' | 'A' | 'B' = 'points';
  const anchor: { A: Vec2 | null; B: Vec2 | null; ai: number; bi: number } = { A: null, B: null, ai: 0, bi: Math.min(1, corners.length - 1) };
  // 図面全体が枠に収まるように縮めて見せる（角を 2 つともクリックできるように）
  const view = h('canvas', { style: 'max-width:100%;max-height:56vh;width:auto;height:auto;display:block;margin:0 auto;cursor:crosshair;border:1px solid #ddd;border-radius:6px;background:#fff' }) as HTMLCanvasElement;
  const status = h('div', { class: 'hint', style: 'margin:6px 0' });
  const datumIn = h('input', { type: 'number', step: 0.01, style: 'width:100px' }) as HTMLInputElement;
  const list = h('div', { style: 'max-height:150px;overflow:auto;font-size:12.5px;display:grid;grid-template-columns:repeat(2, auto auto auto);justify-content:start;gap:2px 10px;align-items:center' });
  const pageSel = h('select', { style: 'display:none', onchange: () => void loadPdfPage(+pageSel.value) }) as HTMLSelectElement;
  const cornerSel = (which: 'A' | 'B') =>
    h(
      'select',
      { onchange: (e: Event) => { anchor[which === 'A' ? 'ai' : 'bi'] = +(e.target as HTMLSelectElement).value; draw(); } },
      ...corners.map((p, i) => h('option', { value: String(i), selected: i === (which === 'A' ? anchor.ai : anchor.bi) }, cornerName(p, c.ext, i))),
    );
  const modeBtns = {
    points: h('button', { class: 'btn sm', onclick: () => setMode('points') }, '高さの点'),
    A: h('button', { class: 'btn sm', onclick: () => setMode('A') }, '角 A をクリック'),
    B: h('button', { class: 'btn sm', onclick: () => setMode('B') }, '角 B をクリック'),
  };
  const setMode = (m: typeof mode) => {
    mode = m;
    for (const [k, b] of Object.entries(modeBtns)) b.classList.toggle('dark', k === m);
    draw();
  };

  const draw = () => {
    if (!canvas) {
      status.textContent = '現況図（PDF・画像）を開いてください。';
      return;
    }
    view.width = canvas.width;
    view.height = canvas.height;
    const g = view.getContext('2d')!;
    g.drawImage(canvas, 0, 0);
    const r = Math.max(6, Math.round(Math.max(view.width, view.height) / 220));
    g.font = `${Math.round(r * 2)}px sans-serif`;
    for (const p of picks) {
      g.beginPath();
      g.arc(p.label.x, p.label.y, r, 0, Math.PI * 2);
      g.lineWidth = 2;
      g.strokeStyle = p.on ? '#e5531f' : '#999';
      g.fillStyle = p.on ? 'rgba(229,83,31,0.25)' : 'rgba(150,150,150,0.15)';
      g.fill();
      g.stroke();
    }
    for (const k of ['A', 'B'] as const) {
      const a = anchor[k];
      if (!a) continue;
      g.lineWidth = 3;
      g.strokeStyle = '#1f6fe5';
      g.beginPath();
      g.moveTo(a.x - r * 2, a.y);
      g.lineTo(a.x + r * 2, a.y);
      g.moveTo(a.x, a.y - r * 2);
      g.lineTo(a.x, a.y + r * 2);
      g.stroke();
      g.fillStyle = '#1f6fe5';
      g.fillText(k, a.x + r * 2, a.y - r);
    }
    const on = picks.filter((p) => p.on);
    const tf = anchor.A && anchor.B ? similarityFrom2(anchor.A, anchor.B, corners[anchor.ai], corners[anchor.bi]) : null;
    const sc = anchor.A && anchor.B ? similarityScale(anchor.A, anchor.B, corners[anchor.ai], corners[anchor.bi]) : 0;
    status.textContent = `高さの点 ${on.length} 個（オレンジ）。${tf ? `位置合わせ済み（図面の 1 画素 = ${(sc / 1000).toFixed(3)} m）` : '角 A・B を合わせてください（どの角かを選んで、図面のその角をクリック）'}`;
    list.replaceChildren(
      ...on.flatMap((p) => [
        h('span', null, p.label.text),
        h('input', {
          type: 'number',
          step: 0.01,
          value: String(p.label.value),
          style: 'width:90px',
          onchange: (e: Event) => {
            const v = parseFloat((e.target as HTMLInputElement).value);
            if (Number.isFinite(v)) p.label.value = v;
          },
        }),
        h('button', { class: 'btn sm ghost', onclick: () => { p.on = false; draw(); } }, '外す'),
      ]),
    );
  };

  const setLabels = (labels: HeightLabel[]) => {
    picks = labels.map((l) => ({ label: l, on: true }));
    datumIn.value = picks.length ? String(defaultDatum(labels)) : '0';
  };

  const loadPdfPage = async (n: number) => {
    if (!pdfData) return;
    pageNo = n;
    const r = await renderPdfPageWithTexts(pdfData.slice(), n, 2200);
    canvas = r.canvas;
    numPages = r.numPages;
    // 高さの文字を、そばの測量の点の印（黒丸・小さな丸）に吸い付ける
    setLabels(snapLabels(findHeightLabels(r.texts), r.marks, r.markDist));
    pageSel.style.display = numPages > 1 ? '' : 'none';
    pageSel.replaceChildren(...Array.from({ length: numPages }, (_, i) => h('option', { value: String(i + 1), selected: i + 1 === pageNo }, `${i + 1} ページ`)));
    if (!picks.length) toast('このページから高さの文字を拾えませんでした（スキャンの PDF・画像）。図面の上をクリックして高さの点を打ってください', 'info', 8000);
    setMode(anchor.A && anchor.B ? 'points' : 'A');
  };

  const openFile = async (f: File) => {
    try {
      if (/\.pdf$/i.test(f.name) || f.type === 'application/pdf') {
        pdfData = new Uint8Array(await f.arrayBuffer());
        await loadPdfPage(1);
      } else {
        pdfData = null;
        const bmp = await createImageBitmap(f);
        const s = Math.min(1, 2200 / Math.max(bmp.width, bmp.height));
        const cv = document.createElement('canvas');
        cv.width = Math.round(bmp.width * s);
        cv.height = Math.round(bmp.height * s);
        cv.getContext('2d')!.drawImage(bmp, 0, 0, cv.width, cv.height);
        canvas = cv;
        setLabels([]);
        pageSel.style.display = 'none';
        setMode('A');
      }
    } catch (e) {
      toast(`現況図を開けませんでした: ${(e as Error).message}`, 'error', 8000);
    }
  };

  view.addEventListener('click', (e: MouseEvent) => {
    if (!canvas) return;
    const rect = view.getBoundingClientRect();
    const x = ((e.clientX - rect.left) / rect.width) * view.width;
    const y = ((e.clientY - rect.top) / rect.height) * view.height;
    if (mode === 'A' || mode === 'B') {
      anchor[mode] = { x, y };
      setMode(mode === 'A' ? 'B' : 'points');
      return;
    }
    // 近くの点を外す／戻す
    const r = Math.max(10, Math.max(view.width, view.height) / 120);
    const near = picks.find((p) => Math.hypot(p.label.x - x, p.label.y - y) < r);
    if (near) {
      near.on = !near.on;
      draw();
      return;
    }
    const v = prompt('この点の高さ（図面の値・m）を入れてください', datumIn.value || '0');
    const val = v == null ? NaN : parseFloat(v.normalize('NFKC'));
    if (!Number.isFinite(val)) return;
    picks.push({ label: { value: val, x, y, text: `${val.toFixed(2)}（手入力）` }, on: true });
    draw();
  });

  const fileIn = h('input', { type: 'file', accept: 'application/pdf,image/*', onchange: () => { const f = fileIn.files?.[0]; if (f) void openFile(f); } }) as HTMLInputElement;
  const body = h(
    'div',
    null,
    h('p', { class: 'hint', style: 'margin:0 0 6px' }, '① 現況図を開く → ② 敷地の角を 2 つ合わせる（角を選んで、図面のその角をクリック）→ ③ 高さの点を確かめる（オレンジ = 取り込む。点をクリックで外す・戻す、何も無い所をクリックで点を足す）→ ④ 基準（前面道路の路面）の高さを入れて「取り込む」'),
    h('div', { class: 'btn-row', style: 'flex-wrap:wrap;gap:6px;margin:0 0 6px;align-items:center' }, fileIn, pageSel),
    h('div', { class: 'btn-row', style: 'flex-wrap:wrap;gap:6px;margin:0 0 6px;align-items:center' }, modeBtns.points, modeBtns.A, cornerSel('A'), modeBtns.B, cornerSel('B')),
    view,
    status,
    h('div', { style: 'display:flex;gap:8px;align-items:center;font-size:13px;margin:4px 0' }, '基準（前面道路の路面）の図面上の高さ', datumIn, 'm'),
    list,
  );
  draw();
  modal(
    '現況図から高さの点を取り込む',
    body,
    [
      { label: 'やめる' },
      {
        label: '取り込む',
        primary: true,
        onClick: () => {
          const on = picks.filter((p) => p.on).map((p) => p.label);
          const tf = anchor.A && anchor.B ? similarityFrom2(anchor.A, anchor.B, corners[anchor.ai], corners[anchor.bi]) : null;
          if (!tf) {
            toast('敷地の角 A・B を図面の上で合わせてから取り込んでください', 'error', 6000);
            return false;
          }
          if (on.length < 1) {
            toast('取り込む高さの点がありません', 'error');
            return false;
          }
          const datum = parseFloat(datumIn.value);
          const pts = surveyToTerrainPoints(on, tf, Number.isFinite(datum) ? datum : defaultDatum(on));
          onApply(pts, `現況図から ${pts.length} 点（基準 ${Number.isFinite(datum) ? datum : defaultDatum(on)} m を ±0）`);
        },
      },
    ],
    true,
  );
}
