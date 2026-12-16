/**
 * 読み込んだ 3D データ（3DS など）の「ガラス」の見分けと、手での指定。
 *
 * 決まり: ガラスは日が通る（影を落とさない・日当たりの計算の光線も通す）。枠・方立・壁は止める。
 * 以前は「ガラスも影を落とす」（日照だけのツール）と「ガラスは通す」（プレゼンツール）で分かれていて、
 * 見分けも 2 か所に別々の決まりがあった。ここに 1 本にまとめる（importModel.ts・externalBuilding.ts が使う）。
 *
 * 見分け（部品 = オブジェクト × マテリアル ごと）:
 *  1. マテリアルの情報があるとき（名前がある、または透けている）: マテリアルで決める
 *     - 透けている（不透明度 0.7 以下 = 透明度 30 % 以上）→ ガラス
 *     - マテリアル名がガラス（glass・glazing・ガラス・ｶﾞﾗｽ・硝子・window・窓）→ ガラス
 *     - それ以外 → 壁（オブジェクト名が「窓付き外壁」「Wall_with_windows」でも、不透明な壁材なら壁）
 *  2. マテリアルの情報が無いとき（MTL の無い OBJ・STL など）: オブジェクト名で決める
 *     （1 つのオブジェクトが複数のマテリアルに分かれているときは、オブジェクト名は使わない: 「窓」の中の枠は壁）
 *  3. 手での指定（placement.glassOverrides）があれば、それが最優先
 *
 * 3DS の名前: 国産 CAD（ARCHITREND ZERO など）は Shift_JIS で書き出す。three の TDSLoader は 1 バイト = 1 文字で読むので
 * 「ガラス」が「\x83K\x83\x89\x83X」のように化け、名前で見分けられなかった。decodeModelName で読み直す。
 */
import type * as THREE from 'three';

/** ガラスと見なす名前（マテリアル名。マテリアルの情報が無いときはオブジェクト名） */
export const GLASS_NAME_RE = /glass|glazing|ガラス|ｶﾞﾗｽ|硝子|window|窓/i;

/**
 * これ以下の不透明度のマテリアルは「透けている = ガラス」と見なす（透明度 30 % 以上）。
 * 以前は 0.5 未満（透明度 50 % ちょうどのガラスが壁になっていた。CAD のガラスの透明度は 50〜90 % が多い）
 */
export const GLASS_OPACITY_MAX = 0.7;
const EPS = 1e-6;

/** 手での指定: glass = ガラスとして扱う（日が通る）／solid = 壁として扱う（日を止める） */
export type GlassOverride = 'glass' | 'solid';

/**
 * 1 バイト = 1 文字で読まれた名前（TDSLoader）を、UTF-8 → Shift_JIS の順に読み直す。
 * ASCII だけの名前・すでに正しい文字列（0xFF を超える文字がある）はそのまま。読み直せなければそのまま
 */
export function decodeModelName(s: string): string {
  if (!s) return s;
  let high = false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c > 0xff) return s;
    if (c >= 0x80) high = true;
  }
  if (!high) return s;
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  for (const enc of ['utf-8', 'shift_jis']) {
    try {
      return new TextDecoder(enc, { fatal: true }).decode(bytes);
    } catch {
      // 次の文字コードで試す
    }
  }
  return s;
}

/** 部品（オブジェクト × マテリアル）がガラスか。materialNames はマテリアル名、opacity は不透明度 0..1（複数あれば最小） */
export function isGlassPart(objectName: string, materialNames: string[], opacity: number): boolean {
  const names = materialNames.map((n) => n.trim()).filter(Boolean);
  const seeThrough = opacity <= GLASS_OPACITY_MAX + EPS;
  // 名前の無い「少しだけ透けた」マテリアル（不透明度 0.7 超）は情報なし扱い → オブジェクト名で決める
  if (names.length > 0 || seeThrough) return seeThrough || (names.length > 0 && names.every((n) => GLASS_NAME_RE.test(n)));
  return GLASS_NAME_RE.test(objectName);
}

/** 焼き込んだメッシュの userData のうち、ガラスの見分けに使うもの */
interface GlassData {
  glass?: boolean;
  noShadow?: boolean;
  origOpacity?: number;
  materialName?: string;
  splitPart?: boolean;
}

/** 部品の鍵（手での指定の保存に使う）: オブジェクト名 ＋ マテリアル名 */
export function glassPartKey(m: THREE.Object3D): string {
  const mat = ((m.userData as GlassData).materialName ?? '').trim();
  return mat ? `${m.name}｜${mat}` : m.name;
}

/** 部品の呼び名（画面に出す）: 「オブジェクト名（マテリアル名）」 */
export function glassPartLabel(key: string): string {
  const i = key.indexOf('｜');
  return i < 0 ? key : `${key.slice(0, i)}（${key.slice(i + 1)}）`;
}

/** 焼き込んだメッシュの自動の判定（マテリアル優先。手での指定は見ない） */
export function autoGlassOf(m: THREE.Object3D): boolean {
  const ud = m.userData as GlassData;
  const names = (ud.materialName ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const opacity = typeof ud.origOpacity === 'number' ? ud.origOpacity : 1;
  return isGlassPart(ud.splitPart ? '' : m.name, names, opacity);
}

/**
 * メッシュにガラスの扱いを入れる: userData.glass / noShadow（解析の光線が通る）と、影を落とすか（表示の影）。
 * ガラスは影を落とさず、受ける（ガラスの面に枠の影が落ちる）
 */
export function setGlass(m: THREE.Mesh, glass: boolean): void {
  m.userData.glass = glass;
  m.userData.noShadow = glass;
  m.castShadow = !glass;
  m.receiveShadow = true;
}

/** 手での指定を整える（保存データの読み込み用）: 文字列の鍵と 'glass' | 'solid' の値だけ残す */
export function sanitizeGlassOverrides(v: unknown): Record<string, GlassOverride> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, GlassOverride> = {};
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) if (k && (val === 'glass' || val === 'solid')) out[k] = val;
  return Object.keys(out).length ? out : undefined;
}

/** 手での指定を足す・外す（mode = null で自動に戻す）。新しい入れ物を返す（空なら undefined） */
export function withGlassOverride(cur: Record<string, GlassOverride> | undefined, key: string, mode: GlassOverride | null): Record<string, GlassOverride> | undefined {
  const out = { ...(cur ?? {}) };
  if (mode) out[key] = mode;
  else delete out[key];
  return Object.keys(out).length ? out : undefined;
}
