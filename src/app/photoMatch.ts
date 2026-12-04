/**
 * 現況写真と 3D を並べる・重ねる（日照の「周辺環境」の下）。
 *  - 写真を追加すると、EXIF の GPS・撮った向き・35mm 換算の焦点距離から、撮った位置・向き・画角を決める
 *    （GPS が無い写真は「3D で位置をクリック」→ 向きは ◀ ▶ で合わせる）
 *  - 3D の地面に、撮った位置のカメラの印（向きの付いた円すい）を置く = 地図の上で「この写真はここから撮った」
 *  - 「この写真の視点」: 3D のカメラを、撮った位置（地面から目の高さ 1.5 m）・向き・画角に合わせ、写真を半透明で重ねる（または横に並べる）
 *  - 向き・画角・目の高さ・上下の傾きを少しずつ直して、写真と 3D がぴったり重なる所を探せる（直した値は写真ごとに覚える。画面を開いている間）
 */
import * as THREE from 'three';
import { h, toast } from './dom';
import { readExif, verticalFovDeg, type PhotoExif } from '../core/exif';
import { toLocal } from '../sun/geo';
import { makeDraggable } from './floatPanel';
import type { Viewer } from '../scene/viewer';
import type { SunContext } from '../sun/context';

export interface MatchPhoto {
  id: string;
  name: string;
  url: string;
  aspect: number;
  exif: PhotoExif;
  /** 撮った位置（建設地のピンからの東・北 m）。決まっていなければ null */
  e: number | null;
  n: number | null;
  /** 撮った向き（度。真北から時計回り） */
  dir: number;
  /** 35mm 換算の焦点距離 (mm) */
  f35: number;
  /** 目の高さ（地面から m） */
  eye: number;
  /** 上下の傾き（度。上が +） */
  tilt: number;
  /** 位置の出どころ */
  source: 'gps' | 'click' | 'none';
}

export interface PhotoMatchDeps {
  v: Viewer;
  sc: SunContext;
  stage: HTMLElement;
  bottomBar?: HTMLElement | null;
  /** 建設地のピン（緯度・経度） */
  pin: () => { lat: number; lon: number };
  /** 3D の画面座標 → NDC */
  ndcAt: (x: number, y: number) => THREE.Vector2;
}

const photos: MatchPhoto[] = [];
let seq = 0;
/** 前に作った画面の後始末（ステップを出入りするたびに印・クリックの受け口が増えないように） */
let cleanupPrev: (() => void) | null = null;

export function photoMatchPanel(d: PhotoMatchDeps): HTMLElement {
  cleanupPrev?.();
  const box = h('div', { class: 'photo-match' });
  const markers = new THREE.Group();
  markers.name = 'photo-markers';
  d.v.scene.add(markers);
  let active: MatchPhoto | null = null;
  let overlay: HTMLImageElement | null = null;
  let ctl: HTMLElement | null = null;
  let saved: { pos: THREE.Vector3; target: THREE.Vector3; fov: number } | null = null;
  let picking: MatchPhoto | null = null;
  let side = false;
  let opacity = 0.5;

  const groundAt = (x: number, z: number) => {
    const sc = d.sc as unknown as { terrainActive: boolean; terrainYWorld: (x: number, z: number) => number };
    if (sc.terrainActive) return sc.terrainYWorld(x, z);
    return d.v.state?.site?.groundAt?.(x, z) ?? 0;
  };
  const worldOf = (p: MatchPhoto) => {
    const w = d.sc.toWorld(p.e!, p.n!);
    w.y = groundAt(w.x, w.z);
    return w;
  };
  const dirWorld = (p: MatchPhoto) => {
    const a = (p.dir * Math.PI) / 180;
    const o = d.sc.toWorld(p.e!, p.n!);
    const t = d.sc.toWorld(p.e! + Math.sin(a) * 10, p.n! + Math.cos(a) * 10);
    return t.sub(o).setY(0).normalize();
  };

  // ---- 地面のカメラの印 ----
  const coneGeo = new THREE.ConeGeometry(0.55, 1.4, 16);
  coneGeo.rotateX(Math.PI / 2); // 先を +z に
  const poleGeo = new THREE.CylinderGeometry(0.06, 0.06, 1.5, 8);
  const mat = new THREE.MeshBasicMaterial({ color: '#e5531f' });
  const matOn = new THREE.MeshBasicMaterial({ color: '#1f6fe5' });
  const drawMarkers = () => {
    for (const c of [...markers.children]) markers.remove(c);
    for (const p of photos) {
      if (p.e == null || p.n == null) continue;
      const g = new THREE.Group();
      const base = worldOf(p);
      const pole = new THREE.Mesh(poleGeo, p === active ? matOn : mat);
      pole.position.set(0, 0.75, 0);
      const cone = new THREE.Mesh(coneGeo, p === active ? matOn : mat);
      cone.position.set(0, 1.6, 0);
      // 円すいの先（+z）を撮った向きへ
      const dw = dirWorld(p);
      cone.rotation.y = Math.atan2(dw.x, dw.z);
      g.add(pole, cone);
      g.position.copy(base);
      g.userData.noShadow = true;
      g.traverse((o) => {
        o.userData.noShadow = true;
        (o as THREE.Mesh).castShadow = false;
      });
      g.visible = !(active === p && ctl); // 写真の視点から見ている間は、その印は隠す
      markers.add(g);
    }
    d.v.invalidate();
  };

  // ---- 写真の視点 ----
  const applyCamera = (p: MatchPhoto) => {
    const pos = worldOf(p);
    pos.y += p.eye;
    const dw = dirWorld(p);
    const t = Math.tan((p.tilt * Math.PI) / 180);
    const target = pos.clone().addScaledVector(dw, 10);
    target.y += t * 10;
    d.v.applyView({ pos, target, fov: verticalFovDeg(p.f35, p.aspect) });
    d.v.invalidate();
  };
  const placeOverlay = () => {
    if (!overlay || !active) return;
    overlay.style.opacity = side ? '0' : String(opacity);
  };
  const closeMatch = () => {
    overlay?.remove();
    overlay = null;
    ctl?.remove();
    ctl = null;
    if (saved) d.v.applyView({ pos: saved.pos, target: saved.target, fov: saved.fov });
    saved = null;
    active = null;
    drawMarkers();
    render();
  };
  const openMatch = (p: MatchPhoto) => {
    if (p.e == null || p.n == null) {
      toast('この写真は撮った位置が分かりません。「3D で位置をクリック」で決めてください', 'info', 6000);
      return;
    }
    if (!saved) saved = { pos: d.v.camera.position.clone(), target: (d.v as unknown as { controls: { target: THREE.Vector3 } }).controls.target.clone(), fov: d.v.camera.fov };
    active = p;
    overlay?.remove();
    // 写真は画面の高さいっぱい・真ん中（3D の縦の画角を写真に合わせているので、縦に重なる）
    overlay = h('img', { src: p.url, alt: '', style: 'position:absolute;top:0;left:50%;height:100%;width:auto;transform:translateX(-50%);pointer-events:none;z-index:4;mix-blend-mode:normal' }) as HTMLImageElement;
    d.stage.appendChild(overlay);
    applyCamera(p);
    buildCtl();
    placeOverlay();
    drawMarkers();
    render();
  };
  const nudge = (fn: (p: MatchPhoto) => void) => {
    if (!active) return;
    fn(active);
    applyCamera(active);
    drawMarkers();
    refreshCtl?.();
  };
  let refreshCtl: (() => void) | null = null;
  const buildCtl = () => {
    ctl?.remove();
    const p = active!;
    const readout = h('div', { class: 'hint', style: 'margin:4px 0' });
    const sideImg = h('img', { src: p.url, alt: '', style: 'width:100%;border-radius:6px;display:none;margin:4px 0' }) as HTMLImageElement;
    refreshCtl = () => {
      readout.textContent = `向き ${Math.round(((p.dir % 360) + 360) % 360)}°（北から時計回り）・画角 ${p.f35} mm 相当・目の高さ ${p.eye.toFixed(1)} m・傾き ${p.tilt.toFixed(0)}°${p.source === 'gps' ? '・位置は写真の GPS' : p.source === 'click' ? '・位置は 3D でクリック' : ''}`;
      sideImg.style.display = side ? 'block' : 'none';
    };
    const btn = (label: string, title: string, fn: (p: MatchPhoto) => void) => h('button', { class: 'btn sm', title, onclick: (e: MouseEvent) => nudge((q) => (e.shiftKey ? [0, 1, 2, 3, 4].forEach(() => fn(q)) : fn(q))) }, label);
    const opIn = h('input', { type: 'range', min: 0, max: 100, value: Math.round(opacity * 100), style: 'width:120px', oninput: (e: Event) => { opacity = +(e.target as HTMLInputElement).value / 100; placeOverlay(); } });
    ctl = h(
      'div',
      { class: 'pop sunnb-pop photo-match-ctl', style: 'max-width:380px' },
      h('div', { class: 'sunnb-pop-head' }, h('h5', null, `📷 ${p.name}`), h('button', { class: 'icon-btn', title: '閉じる（元の視点に戻る）', onclick: closeMatch }, '×')),
      h('div', { class: 'row' }, h('button', { class: `btn sm${side ? '' : ' dark'}`, onclick: () => { side = false; buildCtl(); placeOverlay(); } }, '重ねる'), h('button', { class: `btn sm${side ? ' dark' : ''}`, onclick: () => { side = true; buildCtl(); placeOverlay(); } }, '並べる'), side ? null : h('span', { style: 'display:inline-flex;gap:4px;align-items:center;font-size:12px' }, '写真の濃さ', opIn)),
      sideImg,
      h('div', { class: 'row' }, '向き', btn('◀', '左へ 1°（Shift で 5°）', (q) => (q.dir -= 1)), btn('▶', '右へ 1°（Shift で 5°）', (q) => (q.dir += 1)), '傾き', btn('▲', '上へ 1°', (q) => (q.tilt += 1)), btn('▼', '下へ 1°', (q) => (q.tilt -= 1))),
      h('div', { class: 'row' }, '画角', btn('広く', '焦点距離を 1 mm 短く（広角へ）', (q) => (q.f35 = Math.max(10, q.f35 - 1))), btn('狭く', '焦点距離を 1 mm 長く', (q) => (q.f35 = Math.min(200, q.f35 + 1))), '目の高さ', btn('－', '0.1 m 下げる', (q) => (q.eye = Math.max(0.3, q.eye - 0.1))), btn('＋', '0.1 m 上げる', (q) => (q.eye = Math.min(20, q.eye + 0.1)))),
      h('div', { class: 'row' }, h('button', { class: 'btn sm', title: '3D の地面をクリックして、撮った位置を置き直します', onclick: () => startPick(p) }, '位置を 3D でクリック')),
      readout,
      h('p', { class: 'hint', style: 'margin:2px 0 0' }, '電柱・塀の角・隣の家の角など、写真と 3D で同じ物が重なるように向き・画角を合わせます。合わせた値はこの写真に覚えます。'),
    );
    d.stage.appendChild(ctl);
    ctl.style.left = '12px';
    ctl.style.top = '64px';
    ctl.style.zIndex = '30';
    makeDraggable(ctl, d.stage, { bottomBar: d.bottomBar });
    refreshCtl();
  };

  // ---- 3D をクリックして位置を決める ----
  const canvas = d.v.renderer.domElement;
  let downAt: { x: number; y: number } | null = null;
  const onDown = (e: PointerEvent) => {
    if (picking && e.button === 0) downAt = { x: e.clientX, y: e.clientY };
  };
  const onUp = (e: PointerEvent) => {
    if (!picking || !downAt || e.button !== 0) return;
    const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 5;
    downAt = null;
    if (moved) return;
    const ndc = d.ndcAt(e.clientX, e.clientY);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, d.v.camera);
    // 地形・航空写真 → 敷地まわりの地面 → 平らな地面（GL）の順に当てる
    const land = rc.intersectObject(d.v.groups.landscape, true).find((x) => x.object.visible && /^l\.(ground|far|road)/.test(String(x.object.userData.matKey ?? '')));
    const hit = d.sc.pickAerial(ndc) ?? land?.point ?? rc.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (!hit) return;
    const en = d.sc.fromWorld(hit);
    const p = picking;
    picking = null;
    canvas.style.cursor = '';
    p.e = Math.round(en.e * 10) / 10;
    p.n = Math.round(en.n * 10) / 10;
    p.source = 'click';
    toast(`撮った位置を置きました（向きは ◀ ▶ で合わせます）`, 'ok');
    drawMarkers();
    render();
    if (active === p) applyCamera(p);
    else openMatch(p);
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointerup', onUp);
  const startPick = (p: MatchPhoto) => {
    picking = p;
    canvas.style.cursor = 'crosshair';
    if (ctl) closeMatch();
    toast('3D の地面（撮った場所）をクリックしてください。視点はドラッグで動かせます', 'info', 6000);
  };

  // ---- 写真を追加 ----
  const addFiles = async (files: FileList | File[]) => {
    const pin = d.pin();
    let n = 0;
    for (const f of Array.from(files)) {
      if (!/^image\//.test(f.type) && !/\.(jpe?g|png|webp)$/i.test(f.name)) continue;
      const buf = await f.arrayBuffer();
      const exif = readExif(buf);
      const url = URL.createObjectURL(f);
      const size = await new Promise<{ w: number; h: number }>((res) => {
        const im = new Image();
        im.onload = () => res({ w: im.naturalWidth, h: im.naturalHeight });
        im.onerror = () => res({ w: 4, h: 3 });
        im.src = url;
      });
      const hasGps = exif.lat != null && exif.lon != null;
      const en = hasGps ? toLocal(exif.lat!, exif.lon!, pin.lat, pin.lon) : null;
      const far = en ? Math.hypot(en.e, en.n) > 600 : false;
      photos.push({
        id: `ph${++seq}`,
        name: f.name.replace(/\.[^.]+$/, ''),
        url,
        aspect: size.w / Math.max(1, size.h),
        exif,
        e: en && !far ? Math.round(en.e * 10) / 10 : null,
        n: en && !far ? Math.round(en.n * 10) / 10 : null,
        dir: exif.direction ?? 0,
        f35: exif.focal35 ?? 26,
        eye: 1.5,
        tilt: 0,
        source: en && !far ? 'gps' : 'none',
      });
      if (far) toast(`${f.name}: 写真の GPS が建設地から 600 m 以上離れているので、位置は使いません（3D でクリックして決めてください）`, 'info', 8000);
      n++;
    }
    if (!n) toast('JPEG・PNG の写真を選んでください（iPhone の HEIC はブラウザで開けないことがあります）', 'info', 6000);
    drawMarkers();
    render();
  };
  const fileIn = h('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none', onchange: () => { if (fileIn.files?.length) void addFiles(fileIn.files); fileIn.value = ''; } }) as HTMLInputElement;

  const render = () => {
    box.replaceChildren(
      h('p', { class: 'hint', style: 'margin:0 0 6px' }, '現地で撮った写真を入れると、撮った場所に印を置き、同じ位置・向き・画角の 3D に写真を重ねて見比べられます（iPhone の写真は位置・向きが入っています）。'),
      h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: () => fileIn.click() }, '📷 現況写真を追加'), fileIn),
      ...photos.map((p) =>
        h(
          'div',
          { style: `display:flex;gap:8px;align-items:center;margin:6px 0;padding:4px;border-radius:6px;${p === active ? 'background:#eef3fb' : ''}` },
          h('img', { src: p.url, alt: '', style: 'width:64px;height:48px;object-fit:cover;border-radius:4px;cursor:pointer', onclick: () => openMatch(p) }),
          h(
            'div',
            { style: 'flex:1;min-width:0;font-size:12.5px' },
            h('div', { style: 'white-space:nowrap;overflow:hidden;text-overflow:ellipsis' }, p.name),
            h('div', { class: 'hint', style: 'margin:0' }, p.e == null ? '撮った位置: 未設定' : `撮った位置: ${p.source === 'gps' ? '写真の GPS' : '3D でクリック'}${p.exif.direction != null ? '・向きあり' : '・向きは手で'}`),
          ),
          h('button', { class: 'btn sm', disabled: p.e == null, onclick: () => openMatch(p) }, '視点'),
          h('button', { class: 'btn sm ghost', title: '3D の地面をクリックして撮った位置を決める', onclick: () => startPick(p) }, '位置'),
          h('button', { class: 'btn sm ghost', title: '一覧から外す', onclick: () => { if (active === p) closeMatch(); photos.splice(photos.indexOf(p), 1); URL.revokeObjectURL(p.url); drawMarkers(); render(); } }, '✕'),
        ),
      ),
    );
  };
  render();
  drawMarkers();
  cleanupPrev = () => {
    canvas.removeEventListener('pointerdown', onDown);
    canvas.removeEventListener('pointerup', onUp);
    overlay?.remove();
    ctl?.remove();
    markers.removeFromParent();
  };
  return box;
}
