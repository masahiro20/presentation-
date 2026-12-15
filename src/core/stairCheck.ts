/**
 * 階段が「上下階をつなぐ 1 本の階段」として成立しているかの確認（読み取りのあと・方眼で直したあとに毎回）。
 *
 * 上下階の階段は同じ 1 本なので、下の階の「昇る階段」と上の階の「降りる階段」は、範囲・形・昇り口がそろっているはず。
 * そろっていない・階段室に階段が無い・昇った先に降り口が無いときは、3D でも階段が立たない（床に穴だけあく・壁に向かって昇る）。
 * そういう階段を「読めた（✓）」と数えないために、食い違いを一覧にして返す。読み取りの点数（上下階）と、
 * 読み込みパネルの「階段」の行がこの結果を使う。
 *
 * 重大（critical）: このままでは階段として成立しない。形を確かめるまでお客様に見せられない
 * 要確認（confirm）: 立つが、上下階で範囲が少し違う。図面と見比べてほしい
 *
 * ここは確かめるだけで、モデルは変えない（合わせられるものは、読み取りの reconcileStairs が先に合わせている）。
 */
import type { BuildingModel, Floor, Room, Stair } from './types';
import { stairFootprint } from './stairs';

export type StairFindingKind = 'no-up' | 'room-empty' | 'no-mate' | 'no-below' | 'shape-mismatch' | 'entry-mismatch' | 'range-mismatch';

export interface StairFinding {
  id: string;
  kind: StairFindingKind;
  severity: 'critical' | 'confirm';
  /** 階（1 = 1 階） */
  level: number;
  /** 対象の階段（階段室だけがあって階段が無いときは無し） */
  stairId?: string;
  /** 何が起きているか（社内向けの 1 行） */
  title: string;
  /** どう確かめる・どう直すか */
  detail: string;
  /** 方眼で示す範囲 */
  rect: Rect;
}

type Rect = { minX: number; minY: number; maxX: number; maxY: number };

const areaOf = (r: Rect) => Math.max(0, r.maxX - r.minX) * Math.max(0, r.maxY - r.minY);
const interOf = (a: Rect, b: Rect) => Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX)) * Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
/** 小さいほうに対する重なり（片方がもう片方に納まっていれば 1） */
const overlapMin = (a: Rect, b: Rect) => interOf(a, b) / Math.max(1, Math.min(areaOf(a), areaOf(b)));
const iouOf = (a: Rect, b: Rect) => {
  const i = interOf(a, b);
  return i / Math.max(1, areaOf(a) + areaOf(b) - i);
};
const bboxOfPoly = (r: Room): Rect => {
  const xs = r.polygon.map((p) => p.x);
  const ys = r.polygon.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
};
const rectOf = (s: Stair): Rect => ({ minX: s.minX, minY: s.minY, maxX: s.maxX, maxY: s.maxY });

/**
 * 階段が実際に占める範囲（折り返した先の列が昇り口の側へ伸びる overrun を含む）。
 * 上の階の図は伸びた先まで描くので、上下階の範囲はこの範囲どうしで比べる
 */
export function stairReach(s: Stair): Rect {
  const fp = stairFootprint(s);
  if (!fp.length) return rectOf(s);
  return {
    minX: Math.min(s.minX, ...fp.map((r) => r.minX)),
    minY: Math.min(s.minY, ...fp.map((r) => r.minY)),
    maxX: Math.max(s.maxX, ...fp.map((r) => r.maxX)),
    maxY: Math.max(s.maxY, ...fp.map((r) => r.maxY)),
  };
}

/** 形の大きな分類（折り返しとコの字は、どちらも同じ側へ戻る階段） */
const family = (k: Stair['kind']): 'straight' | 'l' | 'u' => (k === 'u' || k === 'uOpen' ? 'u' : k);
const FAMILY_LABEL = { straight: '直階段', l: 'かね折れ階段', u: '折り返し階段' } as const;
const SIDE: Record<Stair['entry'], string> = { n: '北（上）', s: '南（下）', e: '東（右）', w: '西（左）' };

const FIX = '方眼の「階段」で、図面と見比べて形・範囲・昇り口を直してください';

export function stairCheck(model: Pick<BuildingModel, 'floors'>): StairFinding[] {
  const floors = [...model.floors].sort((a, b) => a.level - b.level);
  const out: StairFinding[] = [];
  // 元の動き（この確認なし）に戻す切り替え
  if (floors.length < 2 || (globalThis as { __NO_STAIR_PAIR_CHECK?: boolean }).__NO_STAIR_PAIR_CHECK) return out;

  for (let i = 0; i < floors.length; i++) {
    const f = floors[i];
    const upper: Floor | undefined = floors[i + 1]?.level === f.level + 1 ? floors[i + 1] : undefined;
    const lower: Floor | undefined = floors[i - 1]?.level === f.level - 1 ? floors[i - 1] : undefined;

    // (1) 上の階があるのに、昇る階段が 1 本も無い
    if (upper && !f.stairs.some((s) => s.goesUp)) {
      const r = f.stairs[0] ? rectOf(f.stairs[0]) : { minX: 0, minY: 0, maxX: 0, maxY: 0 };
      out.push({ id: `sc-${f.level}-noup`, kind: 'no-up', severity: 'critical', level: f.level, title: `${f.level}階に、${upper.level}階へ昇る階段が読めていません`, detail: `階段の記号（段の線・UP）が読めていないか、昇り・降りの向きの読み違いです。${FIX}`, rect: r });
    }

    // (2) 「階段」の部屋（階段室）に、階段が 1 本も重なっていない
    for (const rm of f.rooms) {
      if (rm.type !== 'stairs' || rm.area < 1.2) continue;
      const rb = bboxOfPoly(rm);
      if (f.stairs.some((s) => overlapMin(rb, rectOf(s)) >= 0.25)) continue;
      out.push({ id: `sc-${f.level}-${rm.id}-empty`, kind: 'room-empty', severity: 'critical', level: f.level, title: `${f.level}階の「${rm.name || '階段'}」の部屋に、階段が読めていません`, detail: `階段室はありますが、段の線が階段として読めていません（3D では階段が出ません）。${FIX}`, rect: rb });
    }

    for (const s of f.stairs) {
      const sr = stairReach(s);
      // (3) 降りる階段の真下に、下の階の階段が無い
      if (!s.goesUp && lower && !lower.stairs.some((b) => overlapMin(stairReach(b), sr) >= 0.3)) {
        out.push({ id: `sc-${s.id}-nobelow`, kind: 'no-below', severity: 'critical', level: f.level, stairId: s.id, title: `${f.level}階の降りる階段の下（${lower.level}階）に、階段が読めていません`, detail: `${lower.level}階の同じ位置に昇る階段がありません（3D では床に穴だけがあきます）。${FIX}`, rect: sr });
      }
      if (!s.goesUp || !upper) continue;
      // (4) 昇る階段の上の階の相手。降りる階段を優先し、無ければ同じ位置の昇る階段（3 階建ての中間の階は 1 本で両方を兼ねることがある）
      const cands = upper.stairs.map((u) => ({ u, ov: overlapMin(sr, stairReach(u)) })).filter((c) => c.ov >= 0.3);
      const mate = cands.filter((c) => !c.u.goesUp).sort((a, b) => b.ov - a.ov)[0] ?? cands.sort((a, b) => b.ov - a.ov)[0];
      if (!mate) {
        out.push({ id: `sc-${s.id}-nomate`, kind: 'no-mate', severity: 'critical', level: f.level, stairId: s.id, title: `${f.level}階の階段を昇った先（${upper.level}階）に、降り口が読めていません`, detail: `${upper.level}階の同じ位置に階段がありません。${upper.level}階の重ね位置のずれか、階段の読み落としです。${FIX}`, rect: sr });
        continue;
      }
      const u = mate.u;
      const rangeFinding = (): void => {
        const iou = iouOf(sr, stairReach(u));
        if (iou >= 0.75) return;
        out.push({ id: `sc-${s.id}-range`, kind: 'range-mismatch', severity: iou < 0.5 ? 'critical' : 'confirm', level: f.level, stairId: s.id, title: `${f.level}階と${upper.level}階で、同じ階段の範囲が合っていません（重なり ${Math.round(iou * 100)}%）`, detail: `${f.level}階は ${Math.round(sr.maxX - sr.minX).toLocaleString()} × ${Math.round(sr.maxY - sr.minY).toLocaleString()}、${upper.level}階は ${Math.round(u.maxX - u.minX).toLocaleString()} × ${Math.round(u.maxY - u.minY).toLocaleString()} と読めています。${FIX}`, rect: sr });
      };
      // 相手が昇る階段（中間の階で 1 本が両方を兼ねる）のときは、形・昇り口は比べられない（上へ行く階段の形かもしれない）。範囲だけ
      if (u.goesUp) {
        rangeFinding();
        continue;
      }
      // (5) 形: 同じ 1 本の階段なのに、形が違う
      if (family(s.kind) !== family(u.kind)) {
        out.push({ id: `sc-${s.id}-shape`, kind: 'shape-mismatch', severity: 'critical', level: f.level, stairId: s.id, title: `${f.level}階と${upper.level}階で、同じ階段の形が違って読めています（${f.level}階 ${FAMILY_LABEL[family(s.kind)]}・${upper.level}階 ${FAMILY_LABEL[family(u.kind)]}）`, detail: `上下階の図のどちらかで、段の列を読み落としています。形が決まるまで 3D の階段は図面どおりではありません。${FIX}`, rect: sr });
        continue;
      }
      // (6) 昇り口: 折り返し・コの字は、昇り口と上の階の降り口が同じ辺。
      // 直階段・かね折れは比べない（上の階の階段の entry を「降り口の辺」で持つものと「下の階と同じ辺」で持つものがある）
      const fam = family(s.kind);
      const want = fam === 'u' ? s.entry : null;
      const turnDiffers = fam === 'u' && s.turn != null && u.turn != null && s.turn !== u.turn;
      if ((want && u.entry !== want) || turnDiffers) {
        out.push({ id: `sc-${s.id}-entry`, kind: 'entry-mismatch', severity: 'critical', level: f.level, stairId: s.id, title: `${f.level}階と${upper.level}階で、同じ階段の昇り口の向きが合っていません（${f.level}階 ${SIDE[s.entry]}・${upper.level}階 ${SIDE[u.entry]}${turnDiffers ? '・回る向きが逆' : ''}）`, detail: `どちらかの階で、昇る向き（UP・DN・矢印）を読み違えています。${FIX}`, rect: sr });
        continue;
      }
      // (7) 範囲
      rangeFinding();
    }
  }
  return out;
}

/** 階段の行に出す状態: ok = 成立（✓）、confirm = 要確認、broken = 成立していない */
export function stairStatus(model: Pick<BuildingModel, 'floors'>): { state: 'ok' | 'confirm' | 'broken'; findings: StairFinding[] } {
  const findings = stairCheck(model);
  const state = findings.some((x) => x.severity === 'critical') ? 'broken' : findings.length ? 'confirm' : 'ok';
  return { state, findings };
}
