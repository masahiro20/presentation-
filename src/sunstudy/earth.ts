/**
 * 日照だけ（sun.html）の「周辺の見た目」: Google 実写 3D（Google Earth と同じ写真測量の街並み）／PLATEAU の写真付き 3D。
 *
 * - 実写のタイルは本体と同じ GoogleEarthLayer（src/sun/googleEarth.ts）。scene.scene に直に置く（groups に入れないので、
 *   日照時間・日影図の計算には入らない。利用規約で形の取り出しは認められていないため、数値はこれまでどおり周辺建物の形で計算する）。
 * - 写真の面は照明も影も持たない（写真のまま）ので、そのままでは計画の家の影が写らない。実写を出している間は、
 *   地形（国土地理院の標高）と周辺建物の面を「影だけを描く透明な面」（ShadowMaterial）に差し替えて、写真の上に影を重ねる。
 *   影を落とすのは実写の建物・樹木と計画の家（周辺建物の箱・地形は落とさない: 実写と二重にならないように）。
 *   PLATEAU の写真付き 3D は照明を受ける面で、地面が無い（建物だけ）: 建物の面がそのまま影を受け、地形（航空写真）はそのまま残し、
 *   周辺建物の箱は描かない。
 * - 敷地の中の既存の建物・樹木は、敷地の輪郭（無ければ計画の家の外形 + 2 m）の範囲で地面に押しつぶす。
 * - 周辺建物を隠したとき（建物を選んで隠す・ポップアップ）と、敷地の中・計画の家に重なるため外した既存の建物は、
 *   実写の側でも足元の輪郭の範囲を押しつぶして消す（setEarthErase。環境を作り直すたびに渡す）。
 * - 画面の左下に Google のロゴ（文字）と著作権表記を出す（利用規約）。
 */
import * as THREE from 'three';
import { GoogleEarthLayer, type EarthCover, type EarthErase, type EarthFrame, type EarthStatus } from '../sun/googleEarth';
import type { AerialImage } from './types';
import { loadPlateauIndex, muniCodesAround } from '../sun/plateau';
import type { StudyScene } from './scene';
import { suspendTown } from './townLook';

export type EarthMode = 'off' | 'google' | 'plateau';

interface EarthCtl {
  layer: GoogleEarthLayer;
  mode: EarthMode;
  attr: HTMLDivElement;
  catcher: THREE.ShadowMaterial;
  /** PLATEAU のとき周辺建物の箱を消す材料（何も描かない） */
  hidden: THREE.MeshBasicMaterial;
  status: EarthStatus;
  listeners: Set<(s: EarthStatus) => void>;
}

const KEY = 'earthCtl';
const ERASE_KEY = 'earthErase';
const COVER_KEY = 'earthCover';

function ctl(scene: StudyScene): EarthCtl {
  let c = scene.userData[KEY] as EarthCtl | undefined;
  if (c) return c;
  const layer = new GoogleEarthLayer();
  scene.scene.add(layer.group);
  scene.scene.add(layer.coverGroup);
  const attr = document.createElement('div');
  attr.className = 'earth-attr';
  attr.style.display = 'none';
  scene.container.appendChild(attr);
  // 写真の上に重ねる影: 少しだけ手前に描いて（写真の地面と標高の面は数十 cm ずれる）、深さは書かない
  const catcher = new THREE.ShadowMaterial({ opacity: 0.42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -16 });
  catcher.color.set('#14161c');
  const hidden = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  c = { layer, mode: 'off', attr, catcher, hidden, status: { kind: 'idle' }, listeners: new Set() };
  scene.userData[KEY] = c;
  const cc = c;
  layer.onStatus = (s) => {
    cc.status = s;
    for (const f of cc.listeners) f(s);
  };
  layer.onChange = () => {
    const t = layer.attributions();
    attr.style.display = layer.active ? '' : 'none';
    attr.textContent = layer.active ? (layer.source === 'plateau' ? t : `Google${t ? ` ・ ${t}` : ''}`) : '';
    // 新しいタイルが届いた: 影も描き直す
    scene.invalidate();
  };
  scene.frameHooks.add(() => (layer.active ? layer.update(scene.camera, scene.renderer) : false));
  return c;
}

export function earthMode(scene: StudyScene): EarthMode {
  return (scene.userData[KEY] as EarthCtl | undefined)?.mode ?? 'off';
}

/** 実写のタイルの入れ物（囲んで消す道具で、写真の面に角を当てる）。出していなければ空 */
export function earthTargets(scene: StudyScene): THREE.Object3D[] {
  const c = scene.userData?.[KEY] as EarthCtl | undefined;
  return c?.layer.active ? [c.layer.group] : [];
}

export function earthStatus(scene: StudyScene): EarthStatus {
  return (scene.userData[KEY] as EarthCtl | undefined)?.status ?? { kind: 'idle' };
}

/** 状態の知らせを受ける（戻り値で外す） */
export function onEarthStatus(scene: StudyScene, f: (s: EarthStatus) => void): () => void {
  const c = ctl(scene);
  c.listeners.add(f);
  return () => c.listeners.delete(f);
}

/** sun.html のワールド: 原点 = ピン（地面 y=0）、x = 東、-z = 北 */
export function studyEarthFrame(lat: number, lon: number): EarthFrame {
  return { lat, lon, origin: new THREE.Vector3(0, 0, 0), east: new THREE.Vector3(1, 0, 0), north: new THREE.Vector3(0, 0, -1) };
}

/** 敷地の周りの市区の PLATEAU 写真付き LOD2（3D Tiles）の URL。無ければ理由を投げる */
async function plateauTexUrls(lat: number, lon: number): Promise<string[]> {
  const [idx, codes] = await Promise.all([loadPlateauIndex(), muniCodesAround(lat, lon, 1200)]);
  const urls: string[] = [];
  for (const cd of codes) {
    const set = idx.areas[cd]?.sets.find((x) => x.lod >= 2 && x.tex);
    if (set) urls.push(/^https?:/.test(set.url) ? set.url : idx.urlPrefix + set.url);
  }
  if (!urls.length) throw new Error('この地域の PLATEAU には写真の質感つきの 3D がまだありません（箱形だけの市区）。「Google 実写 3D」をお使いください');
  return urls;
}

/**
 * 周辺の見た目を切り替える。sitePoly = 押しつぶす範囲（ピンからの東・北 m）。
 * 失敗したら（キーが無い・API が無効など）'off' に戻し、理由を状態（error）で知らせる
 */
export async function setEarthMode(
  scene: StudyScene,
  mode: EarthMode,
  o: { lat: number; lon: number; key: string; sitePoly: { e: number; n: number }[] | null; ground?: { ellipH?: number; guess?: number } },
): Promise<void> {
  const c = ctl(scene);
  c.layer.stop();
  c.mode = mode;
  c.layer.setErase((scene.userData[ERASE_KEY] as EarthErase[] | undefined) ?? []);
  c.layer.setCover((scene.userData[COVER_KEY] as EarthCover | null | undefined) ?? null);
  if (mode !== 'off') {
    let urls: string[] | undefined;
    // 検証用: window.__earthTilesetUrl があれば Google の代わりにその 3D Tiles を敷く
    const testUrl = (globalThis as { __earthTilesetUrl?: string }).__earthTilesetUrl;
    if (mode === 'plateau' || testUrl) {
      try {
        urls = testUrl ? [testUrl] : await plateauTexUrls(o.lat, o.lon);
      } catch (e) {
        c.mode = 'off';
        c.layer.onStatus?.({ kind: 'error', message: (e as Error).message });
        applyEarthLook(scene);
        return;
      }
    }
    // PLATEAU: 周辺の PLATEAU の建物の足元の楕円体高から地面を決める（無ければ目安から測り直す）。Google はタイルの地面を測る
    const plateau = !!urls;
    // 検証用: window.__earthTilesetAs = 'google' なら、キー無しのタイル（PLATEAU）を Google と同じ扱い（地面の高さにならす・航空写真をかぶせる）で敷く
    const asGoogle = (globalThis as { __earthTilesetAs?: string }).__earthTilesetAs === 'google';
    await c.layer.start(o.key, studyEarthFrame(o.lat, o.lon), o.sitePoly, {
      urls,
      source: plateau && !asGoogle ? 'plateau' : 'google',
      groundEllipH: plateau ? o.ground?.ellipH : undefined,
      groundGuess: plateau ? o.ground?.guess : undefined,
    });
    if (c.layer.status.kind === 'error') {
      const err = c.layer.status;
      c.layer.stop();
      c.mode = 'off';
      c.layer.onStatus?.(err);
    }
  }
  c.layer.onChange?.();
  applyEarthLook(scene);
}

/** 建物を動かした・敷地を直したとき: 押しつぶす範囲を合わせる */
export function setEarthSite(scene: StudyScene, sitePoly: { e: number; n: number }[] | null): void {
  const c = scene.userData[KEY] as EarthCtl | undefined;
  if (c?.layer.active && sitePoly && sitePoly.length >= 3) c.layer.setSite(sitePoly);
}

/**
 * 実写 3D で消す建物（隠した周辺建物・敷地の既存の建物）。実写を出していないときも覚えておき、出したときに押しつぶす
 */
export function setEarthErase(scene: StudyScene, list: EarthErase[]): void {
  if (!scene.userData) return;
  scene.userData[ERASE_KEY] = list;
  const c = scene.userData[KEY] as EarthCtl | undefined;
  c?.layer.setErase(list);
}

/**
 * 消した所（敷地の範囲・1 棟ずつ消した範囲）にかぶせる航空写真。null で外す。実写を出していないときも覚えておく。
 * 写真のテクスチャは、同じ画像なら使い回す（環境を作り直すたびに作らない）
 */
export function setEarthCover(scene: StudyScene, aerial: AerialImage | null): void {
  if (!scene.userData) return;
  const prev = scene.userData[COVER_KEY] as (EarthCover & { canvas?: unknown }) | null | undefined;
  let next: (EarthCover & { canvas?: unknown }) | null = null;
  if (aerial && typeof document !== 'undefined') {
    if (prev && prev.canvas === aerial.canvas && prev.west === aerial.west && prev.east === aerial.east && prev.south === aerial.south && prev.north === aerial.north) next = prev;
    else {
      const tex = new THREE.CanvasTexture(aerial.canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      next = { tex, west: aerial.west, east: aerial.east, south: aerial.south, north: aerial.north, canvas: aerial.canvas };
    }
  }
  if (prev && prev !== next) prev.tex.dispose();
  scene.userData[COVER_KEY] = next;
  const c = scene.userData[KEY] as EarthCtl | undefined;
  c?.layer.setCover(next);
}

/**
 * 実写を出している間: 地形・周辺建物の面を「影だけ描く面」に（影は落とさない）。消したら元の材料に戻す。
 * 周辺環境を作り直したあと（rebuildEnvironment）にも呼ぶ
 */
export function applyEarthLook(scene: StudyScene): void {
  // テストの簡易シーン（userData・groups の無いもの）では何もしない
  const c = scene.userData?.[KEY] as EarthCtl | undefined;
  if (!c) return;
  const on = c.mode !== 'off' && c.layer.active;
  // 材料を入れ替える前に、想定の街並みを引っ込めて元の材料に戻す（実写と二重に出さない）
  if (on) suspendTown(scene, true);
  // Google は地面（地形・道路・庭）まで写真の 3D なので、地形も影だけの面に。PLATEAU は建物だけで地面が無いので、地形（航空写真）はそのまま
  const terrainToo = on && c.layer.source === 'google';
  for (const g of [scene.groups.terrain, scene.groups.neighbors])
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.userData.shadowOnly) return;
      const ud = m.userData as { earthSaved?: { mat: THREE.Material | THREE.Material[]; cast: boolean } };
      if (on && (terrainToo || g !== scene.groups.terrain)) {
        if (!ud.earthSaved) ud.earthSaved = { mat: m.material, cast: m.castShadow };
        // Google: 写真の上に影だけ重ねる。PLATEAU: 写真付きの建物が影を受けるので、箱は描かない（影も落とさない）
        m.material = terrainToo ? c.catcher : c.hidden;
        m.castShadow = false;
        m.receiveShadow = true;
      } else if (ud.earthSaved) {
        m.material = ud.earthSaved.mat;
        m.castShadow = ud.earthSaved.cast;
        delete ud.earthSaved;
      }
    });
  if (!on) suspendTown(scene, false);
  scene.invalidate();
}

/**
 * ピンの地面の楕円体高（m）。周辺の PLATEAU の建物（足元の楕円体高 − 足元の標高 = その場所のジオイド高）の中央値に、ピンの標高を足す。
 * 建物の情報が無ければ ellipH は無く、guess（標高 + 日本のジオイド高の目安 37 m）だけ
 */
export function pinGroundEllipH(groundElevTP: number | null | undefined, plateauAttrs: ({ baseEllipH?: number; zmin?: number } | undefined)[]): { ellipH?: number; guess: number } {
  const tp = groundElevTP ?? 0;
  const geoids = plateauAttrs
    .filter((a): a is { baseEllipH: number; zmin: number } => !!a && Number.isFinite(a.baseEllipH) && Number.isFinite(a.zmin))
    .map((a) => a.baseEllipH - a.zmin)
    .filter((g) => g > 15 && g < 60)
    .sort((a, b) => a - b);
  if (!geoids.length) return { guess: tp + 37 };
  const g = geoids[geoids.length >> 1];
  return { ellipH: tp + g, guess: tp + g };
}
