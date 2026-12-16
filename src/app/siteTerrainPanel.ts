/**
 * 敷地の中の傾斜・段の入力（「敷地と道路の高低差」の中。図面読込の「接道・敷地」と日照の側パネルで共通）。
 *
 * 数分で入れられることを優先:
 *  - 雛形: 道路側と奥の高さで「坂」、段の位置を足して「雛壇」
 *  - 小さな敷地図: 角と高さの点・段の線・建物・宅盤を見ながら、クリックで点を足し、数字で直す
 *  - 設計 GL は候補のボタン（建物の位置の平均・低い所＝掘り込み・高い所・道路の高さ）
 *  - 側道の坂（両端の路面の高さ）・隣地との段差・宅盤の幅・掘り込み車庫の屋根
 *  - 建設地が決まっていれば、地理院の標高から下地
 * 高さはすべて「前面道路の路面（敷地の中央の前）= ±0」からの m で見せる（保存は mm）
 */
import { h, clear, toast } from './dom';
import { RETAINING_LABEL, type BuildingModel, type PlanSide, type RetainingKind, type SiteLevels, type SiteTerrain } from '../core/types';
import { PLAN_SIDES, planSideCompass, roadSideOf, siteExtentsMm } from '../core/siteLevels';
import { DEFAULT_PAD_MM, parkingAtRoadOf, buildingBox, evalTerrain, glCandidates, presetSlope, presetTerrace, siteCorners, siteDepth, syncLevelsFromTerrain, terrainSummary, type Extents } from '../core/siteTerrain';
import { terrainSectionSvg } from '../core/terrainSection';
import { BASEMENT_APRON_DROP_MM, basementShape } from '../core/basement';
import { openSurveyImport } from './surveyImportDialog';

export interface SiteTerrainPanelOptions {
  onChange: () => void;
  /** 地理院の標高から地形の下地を作る（建設地が決まっている画面で渡す）。成功したら true */
  estimate?: () => Promise<boolean>;
  /** 断面図の冬至の太陽の緯度 */
  lat?: number;
}

const m2 = (mm: number) => (mm / 1000).toFixed(2);
const signed = (mm: number) => `${mm >= 0 ? '+' : '−'}${(Math.abs(mm) / 1000).toFixed(2)} m`;
const toMm = (v: string) => {
  const x = parseFloat(v);
  return Number.isFinite(x) ? Math.round((x * 1000) / 10) * 10 : null;
};

/** m の数字の入力（2 桁）。変わったら mm で返す */
function mInput(mm: number, onChange: (mm: number) => void, width = 70): HTMLInputElement {
  return h('input', {
    type: 'number',
    step: 0.05,
    value: m2(mm),
    style: `width:${width}px`,
    onchange: (e: Event) => {
      const v = toMm((e.target as HTMLInputElement).value);
      if (v != null) onChange(v);
    },
  }) as HTMLInputElement;
}

export interface TerrainCtx {
  ext: Extents;
  roadSide: PlanSide;
}

export function terrainCtx(model: BuildingModel): TerrainCtx | null {
  const roadSide = roadSideOf(model) ?? 'bottom';
  const ext = siteExtentsMm(model, roadSide);
  return ext ? { ext, roadSide } : null;
}

/** 平ら → 傾斜あり にしたときの最初の地形: 今の「道路との差」を道路側にも奥にも（平らなまま。数字を直して坂にする） */
export function initialTerrain(model: BuildingModel, c: TerrainCtx): SiteTerrain {
  const lv = model.siteLevels;
  // 地下階のある建物（低い側 = 道路の側）: 3D の雛形の傾斜地に合わせ、道路側は地下の床の前の高さ（±0）、奥は設計 GL から始める
  const bs = lv?.roadMm == null ? basementShape(model) : null;
  const rise = bs && bs.lowSide === c.roadSide ? -bs.floorMm + BASEMENT_APRON_DROP_MM : 0;
  const gl = rise >= 300 ? rise : -(lv?.roadMm ?? 0);
  const pts = presetSlope(model, c.ext, c.roadSide, rise >= 300 ? 0 : gl, gl);
  const roads: Partial<Record<PlanSide, [number, number]>> = {};
  for (const r of model.site?.roads ?? []) if (r.side !== c.roadSide) roads[r.side] = [0, 0];
  return { points: pts, glMm: gl, ...(Object.keys(roads).length ? { roads } : {}) };
}

/** 地形を変えたあとの共通の後始末（今までの高低差の値を作り直す） */
export function commitTerrain(model: BuildingModel, c: TerrainCtx) {
  const lv = model.siteLevels;
  if (!lv?.terrain) return;
  syncLevelsFromTerrain(lv, c.ext, c.roadSide);
}

/** 小さな敷地図（SVG の文字列）。点に番号、段の線、建物と宅盤、道路の側 */
function mapSvg(model: BuildingModel, t: SiteTerrain, c: TerrainCtx, sel: number | null): { svg: string; toPlan: (sx: number, sy: number) => { x: number; y: number } } {
  const { ext } = c;
  const W = 300;
  const Hh = 220;
  const pad = 26;
  const sc = Math.min((W - pad * 2) / Math.max(1, ext.maxX - ext.minX), (Hh - pad * 2) / Math.max(1, ext.maxY - ext.minY));
  const ox = (W - (ext.maxX - ext.minX) * sc) / 2;
  const oy = (Hh - (ext.maxY - ext.minY) * sc) / 2;
  const X = (x: number) => ox + (x - ext.minX) * sc;
  const Y = (y: number) => oy + (y - ext.minY) * sc;
  const ev = evalTerrain(t, ext);
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${Hh}" width="100%" style="max-width:${W * 1.4}px;cursor:crosshair;font-family:sans-serif">`];
  // 地面の高さの色（低い = 緑、高い = 茶）
  const N = 18;
  let lo = Infinity;
  let hi = -Infinity;
  const cells: { x: number; y: number; v: number }[] = [];
  for (let i = 0; i < N; i++)
    for (let j = 0; j < N; j++) {
      const x = ext.minX + ((ext.maxX - ext.minX) * (i + 0.5)) / N;
      const y = ext.minY + ((ext.maxY - ext.minY) * (j + 0.5)) / N;
      const v = ev.natural(x, y);
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
      cells.push({ x, y, v });
    }
  const cw = ((ext.maxX - ext.minX) / N) * sc;
  const ch = ((ext.maxY - ext.minY) / N) * sc;
  for (const q of cells) {
    const u = hi - lo > 1 ? (q.v - lo) / (hi - lo) : 0.5;
    const r = Math.round(150 + 70 * u);
    const g = Math.round(190 - 40 * u);
    const b = Math.round(140 - 40 * u);
    out.push(`<rect x="${(X(q.x) - cw / 2).toFixed(1)}" y="${(Y(q.y) - ch / 2).toFixed(1)}" width="${(cw + 0.5).toFixed(1)}" height="${(ch + 0.5).toFixed(1)}" fill="rgb(${r},${g},${b})"/>`);
  }
  // 敷地の形
  const corners = siteCorners(model, ext);
  out.push(`<polygon points="${corners.map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ')}" fill="none" stroke="#333" stroke-width="1.5"/>`);
  // 道路の側
  const rs = c.roadSide;
  const lab = (side: PlanSide, text: string) => {
    const mx = side === 'left' ? X(ext.minX) - 14 : side === 'right' ? X(ext.maxX) + 14 : (X(ext.minX) + X(ext.maxX)) / 2;
    const my = side === 'top' ? Y(ext.minY) - 8 : side === 'bottom' ? Y(ext.maxY) + 16 : (Y(ext.minY) + Y(ext.maxY)) / 2;
    out.push(`<text x="${mx.toFixed(1)}" y="${my.toFixed(1)}" font-size="11" text-anchor="middle" fill="#444"${side === 'left' || side === 'right' ? ` transform="rotate(-90 ${mx.toFixed(1)} ${my.toFixed(1)})"` : ''}>${text}</text>`);
  };
  lab(rs, '前面道路（±0）');
  for (const r of model.site?.roads ?? []) if (r.side !== rs) lab(r.side, '道路');
  // 建物と宅盤
  const bb = buildingBox(model);
  if (bb) {
    const p = (t.padMm ?? DEFAULT_PAD_MM) * sc;
    out.push(`<rect x="${(X(bb.minX) - p).toFixed(1)}" y="${(Y(bb.minY) - p).toFixed(1)}" width="${((bb.maxX - bb.minX) * sc + p * 2).toFixed(1)}" height="${((bb.maxY - bb.minY) * sc + p * 2).toFixed(1)}" fill="rgba(255,255,255,0.35)" stroke="#b4621e" stroke-dasharray="3 2"/>`);
    out.push(`<rect x="${X(bb.minX).toFixed(1)}" y="${Y(bb.minY).toFixed(1)}" width="${((bb.maxX - bb.minX) * sc).toFixed(1)}" height="${((bb.maxY - bb.minY) * sc).toFixed(1)}" fill="rgba(255,255,255,0.75)" stroke="#2f3a45"/>`);
    out.push(`<text x="${((X(bb.minX) + X(bb.maxX)) / 2).toFixed(1)}" y="${((Y(bb.minY) + Y(bb.maxY)) / 2 + 4).toFixed(1)}" font-size="11" text-anchor="middle" fill="#2f3a45">建物 GL ${signed(t.glMm)}</text>`);
  }
  // 段の線
  for (const s of t.steps ?? []) {
    const dx = s.b.x - s.a.x;
    const dy = s.b.y - s.a.y;
    const L = Math.hypot(dx, dy) || 1;
    const k = 1e6;
    out.push(`<line x1="${X(s.a.x - (dx / L) * k).toFixed(1)}" y1="${Y(s.a.y - (dy / L) * k).toFixed(1)}" x2="${X(s.a.x + (dx / L) * k).toFixed(1)}" y2="${Y(s.a.y + (dy / L) * k).toFixed(1)}" stroke="${s.kind === 'slope' ? '#4f8a3a' : '#555'}" stroke-width="3" stroke-dasharray="${s.kind === 'slope' ? '5 3' : ''}" clip-path="url(#site)"/>`);
  }
  out.push(`<clipPath id="site"><polygon points="${corners.map((p) => `${X(p.x).toFixed(1)},${Y(p.y).toFixed(1)}`).join(' ')}"/></clipPath>`);
  // 高さの点
  t.points.forEach((p, i) => {
    const on = i === sel;
    out.push(`<circle cx="${X(p.x).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="${on ? 6 : 4.5}" fill="${on ? '#b4621e' : '#fff'}" stroke="#222" stroke-width="1.2" data-pt="${i}"/>`);
    const right = X(p.x) > W * 0.6;
    const below = Y(p.y) < 18;
    out.push(`<text x="${(X(p.x) + (right ? -7 : 7)).toFixed(1)}" y="${(Y(p.y) + (below ? 15 : -6)).toFixed(1)}" font-size="10.5" text-anchor="${right ? 'end' : 'start'}" fill="#111" stroke="#fff" stroke-width="2.5" paint-order="stroke">${i + 1}: ${signed(p.mm)}</text>`);
  });
  out.push('</svg>');
  return { svg: out.join(''), toPlan: (sx, sy) => ({ x: ext.minX + (sx - ox) / sc, y: ext.minY + (sy - oy) / sc }) };
}

export function siteTerrainPanel(model: BuildingModel, opts: SiteTerrainPanelOptions): HTMLElement {
  const box = h('div', { class: 'site-terrain' });
  let sel: number | null = null;
  // 雛形の数字: 今の地形の道路側・奥の高さ・段の位置から（作り直されても入れた値が戻らないように）
  let quick = { front: 0, back: 2000, depth: 0, kind: 'stone' as RetainingKind };
  {
    const c0 = terrainCtx(model);
    const t0 = model.siteLevels?.terrain;
    if (c0 && t0?.points.length) {
      const ev = evalTerrain(t0, c0.ext);
      const D0 = siteDepth(c0.roadSide, c0.ext);
      const mid = (u: number) => {
        const { ext, roadSide: rs } = c0;
        const cx = (ext.minX + ext.maxX) / 2;
        const cy = (ext.minY + ext.maxY) / 2;
        return rs === 'top' ? { x: cx, y: ext.minY + u } : rs === 'bottom' ? { x: cx, y: ext.maxY - u } : rs === 'left' ? { x: ext.minX + u, y: cy } : { x: ext.maxX - u, y: cy };
      };
      const f = mid(0);
      const b = mid(D0);
      quick.front = Math.round(ev.natural(f.x, f.y) / 10) * 10;
      quick.back = Math.round(ev.natural(b.x, b.y) / 10) * 10;
      const st = t0.steps?.[0];
      if (st) {
        const p = { x: (st.a.x + st.b.x) / 2, y: (st.a.y + st.b.y) / 2 };
        const rs = c0.roadSide;
        quick.depth = Math.round((rs === 'top' ? p.y - c0.ext.minY : rs === 'bottom' ? c0.ext.maxY - p.y : rs === 'left' ? p.x - c0.ext.minX : c0.ext.maxX - p.x) / 10) * 10;
        quick.kind = st.kind ?? 'rc';
      }
    }
  }
  const ctx = () => terrainCtx(model);
  const edit = (fn: (t: SiteTerrain, lv: SiteLevels) => void) => {
    const c = ctx();
    const lv = model.siteLevels;
    if (!c || !lv?.terrain) return;
    fn(lv.terrain, lv);
    lv.source = 'manual';
    commitTerrain(model, c);
    opts.onChange();
    render();
  };
  const render = () => {
    clear(box);
    const c = ctx();
    if (!c) {
      box.append(h('p', { class: 'hint' }, '建物の外形が読めていないため、敷地の中の傾斜は入れられません。'));
      return;
    }
    const lv = model.siteLevels;
    const t = lv?.terrain;
    const north = model.northAngleDeg;
    box.append(
      h('div', { class: 'field-label', style: 'margin-top:12px' }, '敷地の中の傾斜・段（坂の土地・雛壇）'),
      h(
        'div',
        { class: 'btn-row' },
        h('button', { class: `btn sm${t ? '' : ' primary'}`, onclick: () => {
          if (!model.siteLevels?.terrain) return;
          delete model.siteLevels.terrain;
          delete model.siteLevels.roadMm;
          delete model.siteLevels.neighborMm;
          // 「平ら」を選んだ敷地には、地形を読み込んでも現況の地形を自動で入れない
          model.siteLevels.terrainDismissed = true;
          opts.onChange();
          render();
          toast('敷地の中は平ら（設計 GL）に戻しました', 'ok');
        } }, '平ら'),
        h('button', { class: `btn sm${t ? ' primary' : ''}`, onclick: () => {
          if (model.siteLevels?.terrain) return;
          const lv2 = (model.siteLevels ??= {});
          delete lv2.terrainDismissed;
          lv2.terrain = initialTerrain(model, c);
          quick = { front: lv2.terrain.glMm, back: lv2.terrain.glMm + 2000, depth: 0, kind: 'stone' };
          lv2.source = 'manual';
          commitTerrain(model, c);
          opts.onChange();
          render();
        } }, '傾斜・段あり'),
      ),
    );
    if (!t) {
      box.append(h('p', { class: 'hint', style: 'margin:4px 0 0' }, '道路側が低く奥へ上がる土地、擁壁で段になった土地は「傾斜・段あり」。道路側と奥の高さだけで形になり、3D の地面・擁壁と日当たりの計算に入ります。'));
      if (opts.estimate) box.append(estimateBtn());
      return;
    }
    // ---- 雛形 ----
    const D = siteDepth(c.roadSide, c.ext);
    box.append(
      h('p', { class: 'hint', style: 'margin:4px 0 6px' }, `高さはすべて「前面道路（${planSideCompass(c.roadSide, north)}）の路面 = ±0」からの m。敷地の奥行 ${(D / 1000).toFixed(1)} m`),
      h(
        'div',
        { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:13px' },
        '道路側の地面',
        mInput(quick.front, (v) => (quick.front = v)),
        '奥の地面',
        mInput(quick.back, (v) => (quick.back = v)),
        h('button', { class: 'btn sm', title: '敷地の角に、道路側から奥へ一様に上がる（下がる）高さの点を置き直します', onclick: () => edit((tt) => {
          tt.points = presetSlope(model, c.ext, c.roadSide, quick.front, quick.back);
          tt.steps = [];
          sel = null;
        }) }, '坂にする'),
      ),
      h(
        'div',
        { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:13px;margin-top:6px' },
        '段の位置: 道路から',
        mInput(quick.depth || Math.round(D / 2 / 100) * 100, (v) => (quick.depth = v), 64),
        'm',
        h('select', { onchange: (e: Event) => (quick.kind = (e.target as HTMLSelectElement).value as RetainingKind) }, ...(Object.keys(RETAINING_LABEL) as RetainingKind[]).map((k) => h('option', { value: k, selected: k === quick.kind }, RETAINING_LABEL[k]))),
        h('button', { class: 'btn sm', title: '道路側の段（道路側の高さ）と奥の段（奥の高さ）を、擁壁（または法面）で分けます', onclick: () => edit((tt) => {
          const r = presetTerrace(model, c.ext, c.roadSide, quick.front, quick.back, quick.depth || Math.round(D / 2 / 100) * 100, quick.kind);
          tt.points = r.points;
          tt.steps = r.steps;
          sel = null;
        }) }, '雛壇にする'),
      ),
    );
    // 現況図（測量図）の高さの点を取り込む
    box.append(
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:6px' },
        h(
          'button',
          {
            class: 'btn sm',
            title: '現況測量図の PDF（または画像）から高さの数字を拾い、敷地の角 2 つで位置を合わせて、高さの点にします',
            onclick: () =>
              openSurveyImport(model, c, (pts, note) =>
                edit((tt, lv) => {
                  tt.points = pts;
                  tt.steps = [];
                  tt.roads = { ...(tt.roads ?? {}), [c.roadSide]: [0, 0] };
                  tt.glMm = glCandidates(tt, model, c.ext, c.roadSide).average;
                  lv.note = note;
                  sel = null;
                  toast(`${note}。建物の地盤は平均 ${signed(tt.glMm)} にしました（下の候補で直せます）`, 'ok', 8000);
                }),
              ),
          },
          '📐 現況図から高さの点を取り込む',
        ),
      ),
    );
    // ---- 敷地図と点の一覧 ----
    const mp = mapSvg(model, t, c, sel);
    const mapBox = h('div', { class: 'terrain-map', style: 'margin-top:8px;border:1px solid #ddd;border-radius:6px;background:#fff', html: mp.svg });
    mapBox.addEventListener('click', (e: MouseEvent) => {
      const svg = mapBox.querySelector('svg');
      if (!svg) return;
      const target = e.target as Element;
      const idx = target.getAttribute?.('data-pt');
      if (idx != null) {
        sel = +idx;
        render();
        return;
      }
      const pt = svg.createSVGPoint();
      pt.x = e.clientX;
      pt.y = e.clientY;
      const ctm = svg.getScreenCTM();
      if (!ctm) return;
      const p = pt.matrixTransform(ctm.inverse());
      const q = mp.toPlan(p.x, p.y);
      edit((tt) => {
        const ev = evalTerrain(tt, c.ext);
        tt.points.push({ x: Math.round(q.x / 10) * 10, y: Math.round(q.y / 10) * 10, mm: Math.round(ev.natural(q.x, q.y) / 10) * 10, label: '測量の点' });
        sel = tt.points.length - 1;
      });
    });
    box.append(mapBox, h('p', { class: 'hint', style: 'margin:2px 0 4px' }, '図をクリックすると高さの点を足せます（高さは今の地面の値。下の一覧で直す）。点を押すと選べます。点線の枠は建物のまわりを GL で平らにする範囲です。'));
    const list = h('div', { style: 'display:grid;grid-template-columns:auto 1fr auto;gap:4px 8px;align-items:center;font-size:12.5px;max-height:180px;overflow:auto' });
    t.points.forEach((p, i) => {
      list.append(
        h('span', { style: `font-weight:${i === sel ? 700 : 400};cursor:pointer`, onclick: () => { sel = i; render(); } }, `${i + 1}. ${p.label ?? '点'}`),
        mInput(p.mm, (v) => edit((tt) => { tt.points[i].mm = v; })),
        h('button', { class: 'btn sm ghost', title: 'この点を消す', disabled: t.points.length <= 1, onclick: () => edit((tt) => { tt.points.splice(i, 1); sel = null; }) }, '✕'),
      );
    });
    box.append(list);
    if (t.steps?.length) {
      box.append(h('div', { style: 'font-size:12.5px;margin-top:6px' }, ...t.steps.map((s, i) => h('span', { style: 'display:inline-flex;gap:6px;align-items:center;margin-right:10px' }, `段 ${i + 1}:`, h('select', { onchange: (e: Event) => edit((tt) => { tt.steps![i].kind = (e.target as HTMLSelectElement).value as RetainingKind; }) }, ...(Object.keys(RETAINING_LABEL) as RetainingKind[]).map((k) => h('option', { value: k, selected: k === (s.kind ?? 'rc') }, RETAINING_LABEL[k]))), h('button', { class: 'btn sm ghost', onclick: () => edit((tt) => { tt.steps!.splice(i, 1); }) }, '段を消す')))));
    }
    // ---- 設計 GL ----
    const cand = glCandidates(t, model, c.ext, c.roadSide);
    const glBtn = (label: string, mm: number, title: string) => h('button', { class: `btn sm${t.glMm === mm ? ' primary' : ''}`, title, onclick: () => edit((tt) => { tt.glMm = mm; }) }, `${label} ${signed(mm)}`);
    box.append(
      h('div', { class: 'field-label', style: 'margin-top:10px' }, '建物の地盤（設計 GL）'),
      h('div', { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:13px' }, mInput(t.glMm, (v) => edit((tt) => { tt.glMm = v; })), 'm'),
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:4px;flex-wrap:wrap' },
        glBtn('平均', cand.average, '建物の位置の地面の平均に合わせる（切り土と盛り土がつり合う）'),
        glBtn('低い所', cand.low, '建物の位置でいちばん低い所（道路側を掘り込む・ビルトインガレージ）'),
        glBtn('高い所', cand.high, '建物の位置でいちばん高い所（盛り土で上げる）'),
        glBtn('道路の高さ', cand.road, '前面道路の路面に合わせる（建物ごと道路の高さ。奥は擁壁で受ける）'),
      ),
    );
    // ---- 道路・隣地・宅盤 ----
    const roadsRows: HTMLElement[] = [];
    const ends = (s: PlanSide) => (s === 'top' || s === 'bottom' ? ['左端', '右端'] : ['上端', '下端']);
    const roadSides = new Set<PlanSide>([c.roadSide, ...(model.site?.roads ?? []).map((r) => r.side)]);
    for (const s of PLAN_SIDES) {
      if (!roadSides.has(s)) continue;
      const r = t.roads?.[s] ?? [0, 0];
      const [e0, e1] = ends(s);
      roadsRows.push(
        h('span', null, `${planSideCompass(s, north)}の道路の路面`),
        h('span', { style: 'display:inline-flex;gap:4px;align-items:center;flex-wrap:wrap' }, e0, mInput(r[0], (v) => edit((tt) => { tt.roads = { ...(tt.roads ?? {}), [s]: [v, tt.roads?.[s]?.[1] ?? 0] }; }), 62), e1, mInput(r[1], (v) => edit((tt) => { tt.roads = { ...(tt.roads ?? {}), [s]: [tt.roads?.[s]?.[0] ?? 0, v] }; }), 62)),
      );
    }
    for (const s of PLAN_SIDES) {
      if (roadSides.has(s)) continue;
      roadsRows.push(h('span', null, `${planSideCompass(s, north)}の隣地との段差`), h('span', { style: 'display:inline-flex;gap:4px;align-items:center' }, mInput(t.neighborStepMm?.[s] ?? 0, (v) => edit((tt) => {
        const nb = { ...(tt.neighborStepMm ?? {}) };
        if (v) nb[s] = v;
        else delete nb[s];
        tt.neighborStepMm = Object.keys(nb).length ? nb : undefined;
      }), 62), 'm（＋は隣地が高い）'));
    }
    box.append(
      h('div', { class: 'field-label', style: 'margin-top:10px' }, '道路の坂・隣地'),
      h('div', { style: 'display:grid;grid-template-columns:auto 1fr;gap:4px 10px;align-items:center;font-size:12.5px' }, ...roadsRows),
      h(
        'div',
        { style: 'display:flex;gap:6px;align-items:center;flex-wrap:wrap;font-size:12.5px;margin-top:6px' },
        '建物のまわりを GL で平らにする幅',
        h('select', { onchange: (e: Event) => edit((tt) => { const v = +(e.target as HTMLSelectElement).value; if (v === DEFAULT_PAD_MM) delete tt.padMm; else tt.padMm = v; }) }, ...[600, 1000, 1500, 2000, 3000].map((v) => h('option', { value: String(v), selected: (t.padMm ?? DEFAULT_PAD_MM) === v }, `${(v / 1000).toFixed(1)} m`))),
      ),
      ...(parkingAtRoadOf(lv, c.ext, c.roadSide)
        ? [h('label', { class: 'check', title: '道路の高さに下げた駐車場に屋根（床版）を掛け、上を敷地の高さの庭・通路にします（掘り込み車庫）' }, h('input', { type: 'checkbox', checked: !!t.garageRoof, onchange: (e: Event) => edit((tt) => { if ((e.target as HTMLInputElement).checked) tt.garageRoof = true; else delete tt.garageRoof; }) }), ' 駐車場に屋根を掛ける（掘り込み車庫）')]
        : []),
    );
    // ---- 確認: 説明と断面図 ----
    const lines = terrainSummary(t, c.ext, c.roadSide);
    box.append(h('div', { class: 'hint', style: 'margin:8px 0 0;line-height:1.7' }, ...lines.flatMap((l, i) => (i ? [h('br'), l] : [l]))));
    const roadW = model.site?.roads.find((r) => r.side === c.roadSide)?.widthMm;
    const sec = terrainSectionSvg(model, c.ext, c.roadSide, { lat: opts.lat, roadWidthMm: roadW });
    if (sec) box.append(h('div', { class: 'terrain-section', style: 'margin-top:6px;border:1px solid #e3ded4;border-radius:6px;overflow:hidden', html: sec }));
    if (opts.estimate) box.append(estimateBtn());
  };
  const estimateBtn = () =>
    h(
      'div',
      { class: 'btn-row', style: 'margin-top:8px' },
      h(
        'button',
        {
          class: 'btn sm',
          title: '国土地理院の標高タイル（1〜5 m メッシュ）から、敷地の角と中の点の高さ・道路の両端の高さを拾って下地にします（擁壁の段は消えるので、測量・現地で直してください）',
          onclick: async (e: Event) => {
            const btn = e.currentTarget as HTMLButtonElement;
            btn.disabled = true;
            const label = btn.textContent;
            btn.textContent = '標高を取得しています…';
            try {
              const ok = await opts.estimate!();
              if (ok) render();
            } catch (err) {
              toast(`標高から下地を作れませんでした: ${(err as Error).message}`, 'error', 6000);
            } finally {
              btn.disabled = false;
              btn.textContent = label;
            }
          },
        },
        '標高データから傾斜の下地を作る（国土地理院）',
      ),
    );
  render();
  return box;
}
