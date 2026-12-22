/**
 * 想定の家（未建築の隣家）の値の直し方・名前・表示の文。画面を持たない純粋な関数だけ。
 * 日照だけの画面（地図・3D）と本体の日照の、同じ欄（src/app/place/card.ts）と同じ操作で使う
 */
import { dominantAngleDeg } from './align';
import {
  PLANNED_DEFAULT_LABEL,
  PLANNED_LABEL_MAX,
  PLANNED_MAX_SIZE,
  PLANNED_MIN_HEIGHT,
  PLANNED_MIN_SIZE,
  isPlannedPresetId,
  isRoofType,
  pitchRun,
  pitchSun,
  plannedAxes,
  plannedPreset,
  ridgeFromPitch,
  type EN,
  type PlannedHouse,
  type PlannedPreset,
  type PlannedPresetId,
  type RoofType,
} from './plannedHouse';

/** 複製の間隔: 隣どうしの壁の間 (m)（隣地境界からの離れ 1 m × 2 の目安） */
export const PLANNED_DUP_GAP = 2;

/** 屋根の勾配（立ち上がり ÷ 水平距離）: 陸屋根から勾配屋根に変えたときの最高高さに使う（切妻 6 寸・寄棟 5.5 寸・片流れ 2.6 寸） */
const ROOF_PITCH: Record<Exclude<RoofType, 'flat'>, number> = { gable: 0.6, hip: 0.55, shed: 0.26 };

// ---------------------------------------------------------------------------
// 純粋な計算（テストする）
// ---------------------------------------------------------------------------

const DEG = Math.PI / 180;
const norm360 = (d: number) => ((d % 360) + 360) % 360;
const r2 = (v: number) => Math.round(v * 100) / 100;

/** 数の表示（小数 2 桁まで、末尾の 0 は付けない: 9.1・12・8.25） */
export function fmtM(v: number): string {
  return String(r2(v));
}

/** 方位 a とそれに直交する a + 90° のうち、東西に近い方（[0, 180)。0.01° に丸める。ちょうど 45° なら a） */
export function eastWestAxis(baseDeg: number): number {
  const a = norm360(baseDeg) % 180;
  const b = (a + 90) % 180;
  const out = Math.abs(Math.sin(b * DEG)) > Math.abs(Math.sin(a * DEG)) + 1e-9 ? b : a;
  const r = r2(out);
  return r >= 180 ? 0 : r;
}

/**
 * 置く家の棟（長手 = width の軸）の方位（rotDeg）: 敷地の輪郭があればその主な辺の向き（dominantAngleDeg）、
 * 無ければ計画の建物の向き（headingDeg）、どちらも無ければ真東西。2 つの軸のうち東西に近い方を棟にする（南面に長い一般的な建て方）
 */
export function plannedPlacementRotation(site: readonly EN[] | null | undefined, headingDeg: number | null | undefined): number {
  if (site && site.length >= 3) return eastWestAxis(dominantAngleDeg([...site]));
  if (headingDeg != null && Number.isFinite(headingDeg)) return eastWestAxis(headingDeg);
  return 90;
}

/** 次の名前「想定の家 N」（使われていない一番小さい N） */
export function nextPlannedLabel(labels: readonly (string | null | undefined)[]): string {
  const used = new Set<number>();
  const re = new RegExp(`^${PLANNED_DEFAULT_LABEL}\\s*(\\d+)$`);
  for (const l of labels) {
    const m = re.exec((l ?? '').trim());
    if (m) used.add(Number(m[1]));
  }
  let k = 1;
  while (used.has(k)) k++;
  return `${PLANNED_DEFAULT_LABEL} ${k}`;
}

/** 向きを deg 度回す（正 = 上から見て時計回り。[0, 360)・0.01° に丸める） */
export function rotatedPatch(h: Pick<PlannedHouse, 'rotDeg'>, deg: number): Pick<PlannedHouse, 'rotDeg'> {
  const r = r2(norm360(h.rotDeg + deg));
  return { rotDeg: r >= 360 ? 0 : r };
}

/** 複製: 棟の向き（width の軸）に 幅 + gap だけずらした写し（id なし。名前は label）。分譲地で同じ家が並ぶ想定 */
export function duplicatePlanned(h: PlannedHouse, label: string, gap = PLANNED_DUP_GAP): Partial<PlannedHouse> {
  const { u } = plannedAxes(h.rotDeg);
  const s = h.width + gap;
  const out: Partial<PlannedHouse> = { ...h, ce: r2(h.ce + u.e * s), cn: r2(h.cn + u.n * s), label };
  delete out.id;
  return out;
}

/** プリセットの形にする（位置・向き・名前はそのまま） */
export function presetPatch(id: PlannedPresetId): Partial<PlannedHouse> {
  const p = plannedPreset(id);
  return { preset: p.id, width: p.width, depth: p.depth, eaveHeight: p.eaveHeight, ridgeHeight: p.ridgeHeight, roof: p.roof };
}

/**
 * 屋根の形を変える: 陸屋根へは最高高さ = 軒高。陸屋根（または棟と軒が同じ高さ）から勾配屋根へは、標準の勾配で最高高さを上げる
 * （切妻・寄棟は奥行の半分、片流れは奥行 + 軒の出が水平距離）。勾配屋根どうしは高さをそのまま
 */
export function roofPatch(h: PlannedHouse, roof: RoofType): Partial<PlannedHouse> {
  if (roof === h.roof) return {};
  if (roof === 'flat') return { roof, ridgeHeight: h.eaveHeight };
  if (h.roof === 'flat' || h.ridgeHeight - h.eaveHeight < 0.05) {
    const run = pitchRun({ roof, depth: h.depth }) ?? h.depth / 2;
    return { roof, ridgeHeight: r2(h.eaveHeight + run * ROOF_PITCH[roof]) };
  }
  return { roof };
}

/**
 * 高さを変える: 陸屋根は軒高 = 最高高さ。軒高を最高高さより上にしたら最高高さも、最高高さを軒高より下にしたら軒高も同じ値にする
 * （入力した値がいつもそのまま残るように）。0 以下・数でなければ null
 */
export function heightPatch(h: PlannedHouse, key: 'eaveHeight' | 'ridgeHeight', v: number): Partial<PlannedHouse> | null {
  if (!Number.isFinite(v) || v <= 0) return null;
  const x = Math.max(PLANNED_MIN_HEIGHT, Math.min(PLANNED_MAX_SIZE, v));
  if (h.roof === 'flat') return { eaveHeight: x, ridgeHeight: x };
  if (key === 'eaveHeight') return x > h.ridgeHeight ? { eaveHeight: x, ridgeHeight: x } : { eaveHeight: x };
  return x < h.eaveHeight ? { eaveHeight: x, ridgeHeight: x } : { ridgeHeight: x };
}

/**
 * 勾配（寸 = 水平 10 に対する立ち上がり）を変える: 最高高さ = 軒高 + 水平距離 × 寸 ÷ 10（切妻・寄棟は奥行の半分、片流れは奥行 + 軒の出）。
 * 陸屋根・負の値・数でなければ null。0 寸は最高高さ = 軒高
 */
export function pitchPatch(h: PlannedHouse, sun: number): Partial<PlannedHouse> | null {
  const r = ridgeFromPitch(h, sun);
  return r == null ? null : { ridgeHeight: r };
}

/** 編集欄の項目 */
export type PlannedField = 'label' | 'preset' | 'width' | 'depth' | 'rotDeg' | 'eaveHeight' | 'ridgeHeight' | 'pitch' | 'roof';

/** 入力欄の値（文字列）→ 変更（受け付けない値は null。入力欄は今の値に戻す） */
export function plannedFieldPatch(h: PlannedHouse, key: PlannedField, raw: string): Partial<PlannedHouse> | null {
  if (key === 'label') return { label: raw.trim().slice(0, PLANNED_LABEL_MAX) };
  if (key === 'preset') return isPlannedPresetId(raw) ? presetPatch(raw) : null;
  if (key === 'roof') return isRoofType(raw) ? roofPatch(h, raw) : null;
  const s = raw.trim();
  const v = s === '' ? NaN : Number(s);
  if (!Number.isFinite(v)) return null;
  if (key === 'width' || key === 'depth') return v > 0 ? { [key]: Math.max(PLANNED_MIN_SIZE, Math.min(PLANNED_MAX_SIZE, v)) } : null;
  if (key === 'rotDeg') return rotatedPatch({ rotDeg: v }, 0);
  if (key === 'pitch') return pitchPatch(h, v);
  return heightPatch(h, key, v);
}

/** 計画の建物と同じ形の箱（幅×奥行×高さ。幅 = 図面の横 = 真北から headingDeg + 90°。奥行 = 図面の上 = headingDeg） */
export function sameShapeHouse(dims: { w: number; d: number; h: number }, headingDeg: number, ce: number, cn: number, label: string): Partial<PlannedHouse> {
  const ht = r2(Math.max(PLANNED_MIN_HEIGHT, dims.h));
  return { ce: r2(ce), cn: r2(cn), width: r2(Math.max(PLANNED_MIN_SIZE, dims.w)), depth: r2(Math.max(PLANNED_MIN_SIZE, dims.d)), rotDeg: rotatedPatch({ rotDeg: headingDeg + 90 }, 0).rotDeg, eaveHeight: ht, ridgeHeight: ht, roof: 'flat', label };
}

/** 寸法の文（「9.1×7.3 m」） */
export function plannedSizeText(h: Pick<PlannedHouse, 'width' | 'depth'>): string {
  return `${fmtM(h.width)}×${fmtM(h.depth)} m`;
}

/** 高さの文（「軒高 6 m／最高 8.5 m・6.8 寸」、陸屋根は「高さ 9.5 m」） */
export function plannedHeightText(h: Pick<PlannedHouse, 'roof' | 'depth' | 'eaveHeight' | 'ridgeHeight'>): string {
  return h.roof === 'flat' ? `高さ ${fmtM(h.ridgeHeight)} m` : `軒高 ${fmtM(h.eaveHeight)} m／最高 ${fmtM(h.ridgeHeight)} m・${fmtM(pitchSun(h))} 寸`;
}

/** プリセットの選択肢の文（「2 階建て（切妻） 9.1×7.3 m・最高 8.5 m」） */
export function presetOptionText(p: PlannedPreset): string {
  return `${p.label}　${plannedSizeText(p)}・${p.roof === 'flat' ? '高さ' : '最高'} ${fmtM(p.ridgeHeight)} m`;
}

/** プリセットのままの形ならその id（寸法・高さ・屋根が同じ）。大きさを変えていれば '' */
export function presetOf(p: PlannedHouse): string {
  if (!p.preset) return '';
  const pr = plannedPreset(p.preset);
  const eq = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  return eq(pr.width, p.width) && eq(pr.depth, p.depth) && eq(pr.eaveHeight, p.eaveHeight) && eq(pr.ridgeHeight, p.ridgeHeight) && pr.roof === p.roof ? p.preset : '';
}
