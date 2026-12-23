/**
 * 平面図を読み込んだときの自動修正（docs/specs/auto-repair/spec.md「1. 平面図を読み込んだとき」）。
 * 今ある点検（core/buildCheck・parser/woodCheck・parser/livingCheck）で見つかった「建物として成り立たない所」のうち、
 * 根拠が十分で直し方が 1 つに決まるものだけを直す。回し方（直す → 同じ点検で確かめる → 悪くならないときだけ採る → 記録）は
 * core/repairLoop.ts。直さなかった所は理由つきで report.repairLeft に残す。
 *
 * 直すもの（kind）:
 *   stair                 階段の重大な警告で、修正案が 1 つに決まるもの（A 判定。core/stairDiagnosis）
 *   opening-outside-wall  壁の端からはみ出した窓・戸 → 幅を変えずに壁の中へ寄せる（建具の半分以上が壁に載っているとき）
 *   opening-rehome        自分の壁に載っていない窓・戸 → 同じ線の上の、その位置にある壁へ載せ替える（1 枚に決まるとき）
 *   opening-into-wall     端が、突き当たる壁の中に入り込んだ外壁の窓 → その壁の面まで詰める（詰める量が小さいとき。戸・引戸は直さない）
 *   opening-below-floor   床より下に下端がある窓・戸 → 下端を床に合わせる
 *   opening-above-story   上の階の床を越える窓・戸（高さが推定値のもの）→ 上端を天井に合わせる
 *   opening-duplicate     同じ壁の上で重なった窓・戸 → 常識で補った方・同じ建具を 2 回読んだ方を消す
 *   wall-duplicate        もう 1 枚にすっぽり入った、建具の無い二重の壁 → 消す（core/buildCheck の applyBuildFixes）
 *   floor-stack           階高と上の階の床の高さの食い違い → 立面図の階高と合うときだけ、上の階の床を合わせる
 *   door-missing ほか      戸の無い部屋・玄関ドア・車庫のシャッター → 常識の位置に「推定」として置く（parser/ensureOpenings）
 *
 * 直さないもの（理由つきで残す）: 修正案が複数ある階段・玄関から行けない部屋・窓の読めない居室・図面に窓の無い居室・
 * まん中を壁が横切る建具・立面図から読んだ高さの窓・壁の無い建具・建具の付いた二重の壁 など。
 */
import type { BuildingModel, Floor, Opening, Wall } from '../core/types';
import type { RepairLeft } from '../core/repair';
import { runRepairLoop, type RepairLoopResult, type RepairProposal } from '../core/repairLoop';
import { applyBuildFixes, buildCheck, type BuildIssue } from '../core/buildCheck';
import { diagnoseStair, applyStairCandidate } from '../core/stairDiagnosis';
import { floorAreaOf } from '../core/floorArea';
import { floorName } from '../core/basement';
import { takeoff } from '../estimate/areas';
import { computeEstimate, newChoice } from '../estimate/calc';
import { DEFAULT_DESIGN, exteriorById } from '../styles/presets';
import { compareStats, readingStats, type ReadingStats } from './readingGate';
import { woodCheckRaw, type WoodIssue } from './woodCheck';
import { ensureOpenings } from './ensureOpenings';
import { openingSides } from './livingCheck';

const STAIR_KIND: Record<string, string> = { straight: '直階段', u: '折り返し階段', uOpen: 'コの字階段', l: 'かね折れ階段' };
const OPENING_KIND: Record<Opening['kind'], string> = { window: '窓', door: '開き戸', sliding: '引戸', entrance: '玄関ドア', open: '開口', shutter: 'シャッター' };
const mm = (v: number) => `${Math.round(v).toLocaleString('en-US')} mm`;
const len = (w: { a: { x: number; y: number }; b: { x: number; y: number } }) => Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y);
const guessed = (o: Opening) => (o.confidence ?? 1) <= 0.5;

function frame(w: Wall) {
  const L = len(w) || 1;
  const u = { x: (w.b.x - w.a.x) / L, y: (w.b.y - w.a.y) / L };
  return { L, u, n: { x: -u.y, y: u.x } };
}

const floorOf = (m: BuildingModel, level: number) => m.floors.find((f) => f.level === level);
const openingOf = (m: BuildingModel, level: number, id: string) => floorOf(m, level)?.openings.find((o) => o.id === id);

/** 「2階 洋室・ホールの開き戸」のような呼び名 */
function openingName(f: Floor, o: Opening): string {
  const w = f.walls.find((x) => x.id === o.wallId);
  if (!w) return `${floorName(f.level)} ${OPENING_KIND[o.kind]}`;
  const s = openingSides(f, w, o);
  const names = [...new Set([s.a?.name, s.b?.name].filter((x): x is string => !!x))];
  return `${floorName(f.level)} ${names.join('・') || '（室名なし）'}の${OPENING_KIND[o.kind]}`;
}

// ---------------------------------------------------------------- 点検（この仕組みだけが見るもの）

/** 建具の区間の中に突き当たる（横切る）壁。t = 建具の壁の上での位置 */
export function wallsIntoOpening(f: Floor, o: Opening): { wall: Wall; t: number }[] {
  const w = f.walls.find((x) => x.id === o.wallId);
  if (!w || w.arc) return [];
  const { u, n } = frame(w);
  const out: { wall: Wall; t: number }[] = [];
  for (const x of f.walls) {
    if (x === w || x.arc || len(x) < 300) continue;
    const fx = frame(x);
    // 直交に近い壁だけ（斜めに当たる壁は、どこまで詰めればよいか決まらない）
    if (Math.abs(u.x * fx.u.x + u.y * fx.u.y) > 0.2) continue;
    for (const p of [x.a, x.b]) {
      const t = (p.x - w.a.x) * u.x + (p.y - w.a.y) * u.y;
      const d = Math.abs((p.x - w.a.x) * n.x + (p.y - w.a.y) * n.y);
      if (d <= w.thickness / 2 + 20 && t > o.t0 + 60 && t < o.t1 - 60) {
        out.push({ wall: x, t });
        break;
      }
    }
  }
  return out;
}

/** 同じ壁の上で重なる建具の組（core/buildCheck の openings-overlap と同じ条件） */
function overlapPairs(f: Floor): { a: Opening; b: Opening; ov: number }[] {
  const out: { a: Opening; b: Opening; ov: number }[] = [];
  const byWall = new Map<string, Opening[]>();
  for (const o of f.openings) if (f.walls.some((w) => w.id === o.wallId)) (byWall.get(o.wallId) ?? byWall.set(o.wallId, []).get(o.wallId)!).push(o);
  for (const list of byWall.values()) {
    const sorted = [...list].sort((p, q) => p.t0 - q.t0);
    for (let i = 1; i < sorted.length; i++) {
      const a = sorted[i - 1];
      const b = sorted[i];
      const ov = Math.min(a.t1, b.t1) - Math.max(a.t0, b.t0);
      const vertical = a.sill + a.height <= b.sill + 5 || b.sill + b.height <= a.sill + 5;
      if (ov > 60 && !vertical) out.push({ a, b, ov });
    }
  }
  return out;
}

/** 自分の壁に載っていない建具を載せ替えられる壁（同じ線の上で、建具の区間をすっぽり含み、ほかの建具と重ならない壁） */
function rehomeTargets(f: Floor, w: Wall, o: Opening): { wall: Wall; t0: number; t1: number; reversed: boolean }[] {
  const { u, n } = frame(w);
  const p0 = { x: w.a.x + u.x * o.t0, y: w.a.y + u.y * o.t0 };
  const p1 = { x: w.a.x + u.x * o.t1, y: w.a.y + u.y * o.t1 };
  const out: { wall: Wall; t0: number; t1: number; reversed: boolean }[] = [];
  for (const x of f.walls) {
    if (x === w || x.arc) continue;
    const fx = frame(x);
    const dot = u.x * fx.u.x + u.y * fx.u.y;
    if (Math.abs(dot) < 0.9998) continue;
    const off = Math.abs((x.a.x - w.a.x) * n.x + (x.a.y - w.a.y) * n.y);
    if (off > Math.max(w.thickness, x.thickness) / 2) continue;
    const s0 = (p0.x - x.a.x) * fx.u.x + (p0.y - x.a.y) * fx.u.y;
    const s1 = (p1.x - x.a.x) * fx.u.x + (p1.y - x.a.y) * fx.u.y;
    const t0 = Math.min(s0, s1);
    const t1 = Math.max(s0, s1);
    if (t0 < -15 || t1 > fx.L + 15) continue;
    if (f.openings.some((q) => q.wallId === x.id && Math.min(q.t1, t1) - Math.max(q.t0, t0) > 0)) continue;
    out.push({ wall: x, t0: Math.max(0, t0), t1: Math.min(fx.L, t1), reversed: dot < 0 });
  }
  return out;
}

// ---------------------------------------------------------------- 直しの案

interface Draft {
  proposals: RepairProposal[];
  left: RepairLeft[];
}

function stairDrafts(model: BuildingModel, issues: BuildIssue[], d: Draft) {
  const seen = new Set<string>();
  const critical = (m: BuildingModel, level: number, id: string) => buildCheck(m).filter((i) => i.severity === 'critical' && i.kind.startsWith('stair-') && i.level === level && i.target?.type === 'stair' && i.target.id === id).length;
  for (const it of issues.filter((i) => i.severity === 'critical' && i.kind.startsWith('stair-') && i.target?.type === 'stair')) {
    const key = `${it.level}|${it.target.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const diag = diagnoseStair(model, it.level, it.target.id);
    if (!diag) continue;
    if (diag.fixClass !== 'A') {
      d.left.push({ stage: 'plan', kind: 'stair', level: it.level, targetId: it.target.id, label: it.title, issueId: it.id, reason: diag.fixClass === 'B' ? '直し方の候補が複数あり、どれが図面どおりか決められません（下の修正案から選べます）' : (diag.needs ?? '形・範囲・向きを変えても成り立つ案がありません') });
      continue;
    }
    const c = diag.candidates[0];
    const level = it.level;
    const stairId = it.target.id;
    const n0 = critical(model, level, stairId);
    d.proposals.push({
      id: `af-${key}`,
      kind: 'stair',
      level,
      targetId: stairId,
      issueId: it.id,
      label: `${level}階の階段: ${c.label}`,
      evidence: c.evidence,
      before: `${STAIR_KIND[c.before.kind]} ${c.before.w}×${c.before.d} mm・踏面 ${c.before.tread} mm`,
      after: `${STAIR_KIND[c.after.kind]} ${c.after.w}×${c.after.d} mm・踏面 ${c.after.tread} mm・蹴上 ${c.after.riser} mm`,
      apply: (m) => void applyStairCandidate(m, level, stairId, c),
      solved: (m) => critical(m, level, stairId) < n0,
    });
  }
}

function openingDrafts(model: BuildingModel, d: Draft) {
  for (const f of model.floors) {
    const level = f.level;
    for (const o of f.openings) {
      const w = f.walls.find((x) => x.id === o.wallId);
      const name = openingName(f, o);
      const base = { level, targetId: o.id };
      const get = (m: BuildingModel) => openingOf(m, level, o.id);
      if (!w) {
        d.left.push({ stage: 'plan', kind: 'opening-no-wall', ...base, label: `${name}: 取り付く壁がありません`, issueId: `bc-${o.id}-nowall`, reason: '壁が無いので建具の位置が分からず、載せ直す先を決められません（建具を消すか、壁を描き直してください）' });
        continue;
      }
      const { L } = frame(w);
      const width = o.t1 - o.t0;
      const over = Math.max(-o.t0, o.t1 - L);
      // --- 壁の端からはみ出した建具
      if (over > 15) {
        const issueId = `bc-${o.id}-outside`;
        const posOf = (q: Opening) => `壁の ${mm(q.t0)}〜${mm(q.t1)}`;
        const shiftT0 = o.t0 < 0 ? 0 : L - width;
        // 寄せた先に別の建具があるなら寄せない（重なりを作って、あとでどちらかが消えるのを防ぐ）
        const shiftClash = f.openings.some((q) => q !== o && q.wallId === o.wallId && Math.min(q.t1, shiftT0 + width) - Math.max(q.t0, shiftT0) > 60 && !(q.sill + q.height <= o.sill + 5 || o.sill + o.height <= q.sill + 5));
        if (width <= L && over <= width / 2 && shiftClash) {
          d.left.push({ stage: 'plan', kind: 'opening-outside-wall', ...base, label: `${name}: 壁の端から ${mm(over)} はみ出しています`, issueId, reason: '壁の中へ寄せると、同じ壁の別の建具と重なります。どちらの建具の位置が読み違いか決められません' });
        } else if (width <= L && over <= width / 2) {
          const t0 = shiftT0;
          d.proposals.push({
            id: `rp-outside-${level}-${o.id}`,
            kind: 'opening-outside-wall',
            ...base,
            issueId,
            label: `${name}: 壁の端から ${mm(over)} はみ出していたので、壁の中へ寄せました`,
            evidence: [`壁の長さ ${mm(L)} に対して建具が ${mm(o.t0)}〜${mm(o.t1)} にあった（建具は取り付く壁の中に納まる）`, '建具の半分以上が壁に載っているので、幅は変えずに位置だけ寄せた'],
            before: posOf(o),
            after: `壁の ${mm(t0)}〜${mm(t0 + width)}`,
            apply: (m) => {
              const q = get(m);
              if (q) Object.assign(q, { t0, t1: t0 + width });
            },
            solved: (m) => {
              const q = get(m);
              return !!q && q.t0 >= -15 && q.t1 <= L + 15;
            },
          });
        } else {
          const targets = rehomeTargets(f, w, o);
          if (targets.length === 1) {
            const t = targets[0];
            d.proposals.push({
              id: `rp-rehome-${level}-${o.id}`,
              kind: 'opening-rehome',
              ...base,
              issueId,
              label: `${name}: 取り付く壁から外れていたので、その位置にある壁へ載せ替えました`,
              evidence: [`建具の位置（壁 ${w.id} の ${mm(o.t0)}〜${mm(o.t1)}）は、その壁（長さ ${mm(L)}）の外`, `同じ線の上に、その位置をすっぽり含む壁が 1 枚だけある（${t.wall.id}）。建具の位置・幅は変えていない`],
              before: `壁 ${w.id} の ${mm(o.t0)}〜${mm(o.t1)}`,
              after: `壁 ${t.wall.id} の ${mm(t.t0)}〜${mm(t.t1)}`,
              apply: (m) => {
                const q = get(m);
                if (!q) return;
                q.wallId = t.wall.id;
                q.t0 = t.t0;
                q.t1 = t.t1;
                if (t.reversed) {
                  if (q.hingeAtStart != null) q.hingeAtStart = !q.hingeAtStart;
                  if (q.swingSide != null) q.swingSide = q.swingSide === 1 ? -1 : 1;
                }
              },
              solved: (m) => {
                const q = get(m);
                const x = q && floorOf(m, level)?.walls.find((y) => y.id === q.wallId);
                return !!q && !!x && q.t0 >= -15 && q.t1 <= len(x) + 15;
              },
            });
          } else {
            d.left.push({ stage: 'plan', kind: 'opening-outside-wall', ...base, label: `${name}: 壁の端から ${mm(over)} はみ出しています`, issueId, reason: targets.length > 1 ? '載せ替えられる壁が複数あり、どれが正しいか決められません' : width > L ? `建具の幅 ${mm(width)} が壁の長さ ${mm(L)} より大きく、建具の幅と壁の長さのどちらが読み違いか決められません` : '建具の半分以上が壁の外にあり、そばに載せ替えられる壁もありません（建具の位置と壁の長さのどちらが読み違いか決められません）' });
          }
        }
        continue; // 位置が決まってから、ほかの点検をやり直す
      }
      // --- 床より下
      if (o.sill < -5) {
        d.proposals.push({
          id: `rp-below-${level}-${o.id}`,
          kind: 'opening-below-floor',
          ...base,
          issueId: `bc-${o.id}-below`,
          label: `${name}: 下端が床より ${mm(-o.sill)} 下にあったので、床に合わせました`,
          evidence: ['建具の下端は、その階の床より下にはならない', '高さ（大きさ）は変えずに、下端を床の高さへ上げた'],
          before: `腰高 ${mm(o.sill)}`,
          after: `腰高 0 mm`,
          apply: (m) => {
            const q = get(m);
            if (q) q.sill = 0;
          },
          solved: (m) => (get(m)?.sill ?? -1) >= -5,
        });
        continue;
      }
      // --- 上の階の床を越える
      const top = o.sill + o.height;
      if (top > f.height + 5) {
        const issueId = `bc-${o.id}-above`;
        const limit = f.ceilingHeight > 0 && f.ceilingHeight <= f.height ? f.ceilingHeight : f.height - 120;
        if (o.heightFrom) {
          d.left.push({ stage: 'plan', kind: 'opening-above-story', ...base, label: `${name}: 上端が上の階の床を ${mm(top - f.height)} 越えています`, issueId, reason: '窓の高さは立面図・設計データから読んだ値です。階高の読み取りと食い違っていて、どちらが誤りか決められません' });
        } else if (limit < 600) {
          d.left.push({ stage: 'plan', kind: 'opening-above-story', ...base, label: `${name}: 上端が上の階の床を ${mm(top - f.height)} 越えています`, issueId, reason: '階高・天井高の値がおかしく、建具をどの高さに納めればよいか決められません' });
        } else {
          // 腰高はそのまま、上端を天井に合わせる。それで低くなりすぎる（300 未満）なら、大きさを保って下げる
          const cut = limit - o.sill;
          const next = cut >= 300 ? { sill: o.sill, height: cut } : { sill: Math.max(0, limit - o.height), height: Math.min(o.height, limit) };
          d.proposals.push({
            id: `rp-above-${level}-${o.id}`,
            kind: 'opening-above-story',
            ...base,
            issueId,
            label: `${name}: 上端が上の階の床を ${mm(top - f.height)} 越えていたので、天井の高さに納めました`,
            evidence: [`腰高 ${mm(o.sill)} ＋ 高さ ${mm(o.height)} ＝ ${mm(top)} が、この階の階高 ${mm(f.height)} を越える`, `建具の高さは平面図に無い推定値。上端を天井（${mm(limit)}）に合わせた`],
            before: `腰高 ${mm(o.sill)}・高さ ${mm(o.height)}`,
            after: `腰高 ${mm(next.sill)}・高さ ${mm(next.height)}`,
            apply: (m) => {
              const q = get(m);
              if (q) Object.assign(q, next);
            },
            solved: (m) => {
              const q = get(m);
              return !!q && q.sill + q.height <= f.height + 5;
            },
          });
        }
        continue;
      }
      // --- 端が、突き当たる壁の中に入り込んでいる
      const hits = wallsIntoOpening(f, o);
      if (hits.length) {
        const label = `${name}: 建具の区間の中に、突き当たる壁があります`;
        // 端のそばの 1 枚だけなら、その壁の面まで詰める
        const h = hits[0];
        const fromStart = h.t - o.t0;
        const fromEnd = o.t1 - h.t;
        const atStart = fromStart <= fromEnd;
        const trim = Math.min(fromStart, fromEnd) + h.wall.thickness / 2;
        const rest = width - trim;
        const minRest = o.kind === 'window' ? 450 : 600;
        // 詰めるのは外壁の窓だけ。戸・引戸は、線を戸と読んだ読み違いのことが多く（図面と見比べた 3 件中 2 件が図面に無い引戸だった）、
        // 詰めても正しい形になるとは限らないので直さない
        const trimmable = o.kind === 'window' && w.exterior && !o.interior;
        if (trimmable && hits.length === 1 && trim <= 400 && trim <= width * 0.25 && rest >= minRest && !o.heightFrom) {
          const next = atStart ? { t0: o.t0 + trim, t1: o.t1 } : { t0: o.t0, t1: o.t1 - trim };
          d.proposals.push({
            id: `rp-into-${level}-${o.id}`,
            kind: 'opening-into-wall',
            ...base,
            label: `${name}: 端が、突き当たる壁の中に ${mm(trim)} 入り込んでいたので、壁の面まで詰めました`,
            evidence: [`建具の${atStart ? '始まり' : '終わり'}の端から ${mm(Math.min(fromStart, fromEnd))} の所に、直交する壁（${h.wall.id}・厚み ${mm(h.wall.thickness)}）が突き当たっている`, '建具は壁の突き当たりをまたげない。入り込みが小さい（幅の 1/4 以下）ので、建具の端の読み取りのずれとして詰めた'],
            before: `壁の ${mm(o.t0)}〜${mm(o.t1)}（幅 ${mm(width)}）`,
            after: `壁の ${mm(next.t0)}〜${mm(next.t1)}（幅 ${mm(rest)}）`,
            apply: (m) => {
              const q = get(m);
              if (q) Object.assign(q, next);
            },
            solved: (m) => {
              const q = get(m);
              const fl = floorOf(m, level);
              return !!q && !!fl && !wallsIntoOpening(fl, q).length;
            },
          });
        } else {
          d.left.push({ stage: 'plan', kind: 'opening-into-wall', ...base, label, reason: !trimmable ? '戸・引戸・室内の窓は、建具そのものが読み違い（線を建具と読んだ）の可能性があり、端を詰めても正しい形になるとは限りません。図面と見比べてください' : o.heightFrom ? '立面図・設計データと合わせた窓なので、幅を変えていません（突き当たる壁の読み取りを確かめてください）' : hits.length > 1 ? '突き当たる壁が複数あり、建具と壁のどちらが読み違いか決められません' : '壁が建具のまん中あたりに突き当たっていて、建具と壁のどちらが読み違いか決められません' });
        }
      }
    }
    // --- 同じ壁の上で重なる建具
    for (const { a, b, ov } of overlapPairs(f)) {
      const issueId = `bc-${a.id}-${b.id}-overlap`;
      // 重なりの割合は、広い方の建具に対して（小さな窓が大きな窓の中にあるだけ、は「同じ建具を 2 回」ではない）
      const ratio = ov / Math.max(1, Math.max(a.t1 - a.t0, b.t1 - b.t0));
      const sameSort = a.kind === b.kind || (a.kind !== 'window' && a.kind !== 'shutter' && b.kind !== 'window' && b.kind !== 'shutter');
      let gone: Opening | null = null;
      let why: string[] = [];
      if (guessed(a) !== guessed(b)) {
        gone = guessed(a) ? a : b;
        const kept = gone === a ? b : a;
        why = [`図面から読めた${OPENING_KIND[kept.kind]}と、読めなかったので常識で補った${OPENING_KIND[gone.kind]}が、同じ壁の上で ${mm(ov)} 重なっている`, '図面から読めた方が確か。補った方を消した'];
      } else if (sameSort && ratio >= 0.8) {
        // 同じ建具を 2 回読んでいる: 確からしさの低い方（同じなら幅の狭い方）を消す
        const ca = a.confidence ?? 1;
        const cb = b.confidence ?? 1;
        gone = ca !== cb ? (ca < cb ? a : b) : a.t1 - a.t0 <= b.t1 - b.t0 ? a : b;
        why = [`同じ壁の上で、同じ種類の建具が ${mm(ov)}（広い方の ${Math.round(ratio * 100)}%）重なっている = ほぼ同じ位置・幅で、同じ建具を 2 回読んでいる`, '確からしさの低い方（同じなら幅の狭い方）を消した'];
      }
      const label = `${openingName(f, b)}: 同じ壁の上で、別の建具と ${mm(ov)} 重なっています`;
      if (!gone) {
        d.left.push({ stage: 'plan', kind: 'opening-duplicate', level, targetId: b.id, label, issueId, reason: '種類の違う建具・位置や幅の違う重なりで、同じ建具を 2 回読んだのか、位置がずれているのか決められません' });
        continue;
      }
      const goneId = gone.id;
      const kept = gone === a ? b : a;
      d.proposals.push({
        id: `rp-dup-${level}-${goneId}`,
        kind: 'opening-duplicate',
        level,
        targetId: goneId,
        issueId,
        label: `${openingName(f, gone)}: 同じ壁の上で別の建具と重なっていたので、消しました`,
        evidence: why,
        before: `${OPENING_KIND[gone.kind]}（壁の ${mm(gone.t0)}〜${mm(gone.t1)}）と ${OPENING_KIND[kept.kind]}（${mm(kept.t0)}〜${mm(kept.t1)}）`,
        after: `${OPENING_KIND[kept.kind]}（${mm(kept.t0)}〜${mm(kept.t1)}）だけ`,
        apply: (m) => {
          const fl = floorOf(m, level);
          if (fl) fl.openings = fl.openings.filter((q) => q.id !== goneId);
        },
        solved: (m) => {
          const fl = floorOf(m, level);
          return !!fl && !overlapPairs(fl).some((p) => (p.a.id === a.id && p.b.id === b.id) || (p.a.id === b.id && p.b.id === a.id));
        },
      });
    }
  }
}

function wallDrafts(model: BuildingModel, issues: BuildIssue[], d: Draft) {
  for (const it of issues.filter((i) => i.kind === 'walls-overlap')) {
    const f = floorOf(model, it.level);
    if (!it.fix) {
      d.left.push({ stage: 'plan', kind: 'wall-duplicate', level: it.level, targetId: it.target.id, label: it.title, issueId: it.id, reason: '重なった壁のどちらにも建具・高さの指定が付いているか、片方がもう片方にすっぽり入っていないので、どちらを消すか決められません' });
      continue;
    }
    const wallId = it.fix.wallId;
    const w = f?.walls.find((x) => x.id === wallId);
    if (!f || !w) continue;
    // 残る方の壁の、重なる区間に建具（シャッター・窓・戸）があるなら、消す壁は「袖壁」などの実体かもしれない（消すと開口が広がる）。
    // 壁と建具のどちらが読み違いか決められないので直さない
    const keeper = f.walls.find((x) => x.id !== wallId && it.id === `bc-${[x.id, wallId].join('-')}-wall`) ?? f.walls.find((x) => x.id !== wallId && it.id === `bc-${[wallId, x.id].join('-')}-wall`);
    if (!keeper) continue;
    const fk = frame(keeper);
    const s0 = (w.a.x - keeper.a.x) * fk.u.x + (w.a.y - keeper.a.y) * fk.u.y;
    const s1 = (w.b.x - keeper.a.x) * fk.u.x + (w.b.y - keeper.a.y) * fk.u.y;
    const lo = Math.min(s0, s1);
    const hi = Math.max(s0, s1);
    if (f.openings.some((o) => o.wallId === keeper.id && Math.min(o.t1, hi) - Math.max(o.t0, lo) > 30)) {
      d.left.push({ stage: 'plan', kind: 'wall-duplicate', level: it.level, targetId: wallId, label: it.title, issueId: it.id, reason: '重なる区間に建具（シャッター・窓・戸）があります。短い方の壁は袖壁かもしれず、壁と建具のどちらが読み違いか決められません' });
      continue;
    }
    d.proposals.push({
      id: `rp-wall-${it.level}-${wallId}`,
      kind: 'wall-duplicate',
      level: it.level,
      targetId: wallId,
      issueId: it.id,
      label: `${floorName(it.level)}: 同じ線の上で二重になっていた壁（長さ ${mm(len(w))}）を 1 枚にしました`,
      evidence: [it.reason, 'もう 1 枚の壁にすっぽり入っていて、建具も高さの指定も無い（消しても形は変わらない）'],
      before: '壁 2 枚が重なる',
      after: '壁 1 枚',
      apply: (m) => void applyBuildFixes(m, [it]),
      solved: (m) => !buildCheck(m).some((i) => i.id === it.id),
    });
  }
}

function floorDrafts(model: BuildingModel, issues: BuildIssue[], d: Draft) {
  const floors = [...model.floors].sort((a, b) => a.level - b.level);
  for (const it of issues.filter((i) => i.kind === 'floor-stack')) {
    const i = floors.findIndex((f) => f.level === it.level);
    const f = floors[i];
    const next = floors[i + 1];
    if (!f || !next) continue;
    const drawn = model.heights?.storyHeights?.[i];
    const delta = f.elevation + f.height - next.elevation;
    if (!drawn || Math.abs(drawn - f.height) > 20) {
      d.left.push({ stage: 'plan', kind: 'floor-stack', level: f.level, label: it.title, issueId: it.id, reason: '階高と上の階の床の高さのどちらが正しいか、立面図・断面図の寸法が無いので決められません' });
      continue;
    }
    const levels = floors.slice(i + 1).map((x) => x.level);
    d.proposals.push({
      id: `rp-stack-${f.level}`,
      kind: 'floor-stack',
      level: f.level,
      issueId: it.id,
      label: `${floorName(f.level)}: 階高と上の階の床の高さが ${mm(Math.abs(delta))} 食い違っていたので、上の階の床を合わせました`,
      evidence: [it.reason, `この階の階高 ${mm(f.height)} は、立面図の階高（${mm(drawn)}）と合っている`],
      before: `${floorName(next.level)}の床 ${mm(next.elevation)}`,
      after: `${floorName(next.level)}の床 ${mm(next.elevation + delta)}`,
      apply: (m) => {
        for (const x of m.floors) if (levels.includes(x.level)) x.elevation += delta;
      },
      solved: (m) => !buildCheck(m).some((x) => x.id === it.id),
    });
  }
}

/**
 * 戸の無い部屋・玄関とホールの境・玄関ドア・車庫のシャッター（parser/ensureOpenings の常識）。足りない分だけ「推定」として置く。
 * 読み取りの途中でも同じ常識で補っているので、ここで置くのは、そのあと形が変わって足りなくなった所だけ。
 * 点検（木造チェックの「出入口が読めていません」・住まいの「玄関がつながらない」）に出ている部屋に限る
 */
function ensureDrafts(model: BuildingModel, wood: WoodIssue[], d: Draft) {
  const added = (f: Floor): Opening[] => {
    const walls: Wall[] = JSON.parse(JSON.stringify(f.walls));
    const openings: Opening[] = JSON.parse(JSON.stringify(f.openings));
    const ids = new Set(openings.map((o) => o.id));
    try {
      ensureOpenings(walls, openings, f.rooms, f.level);
    } catch {
      return [];
    }
    return openings.filter((o) => !ids.has(o.id));
  };
  const woodHas = (m: BuildingModel, id: string) => {
    try {
      return woodCheckRaw(m).some((i) => i.id === id);
    } catch {
      return false;
    }
  };
  for (const f of model.floors) {
    const level = f.level;
    for (const op of added(f)) {
      const w = f.walls.find((x) => x.id === op.wallId);
      if (!w) continue;
      const sides = openingSides(f, w, op);
      const rooms = [sides.a, sides.b].filter((r): r is NonNullable<typeof r> => !!r);
      const name = openingName({ ...f, openings: [...f.openings, op] }, op);
      // もとになる点検の指摘（無ければ、点検に出ていない所なので置かない）
      let issueId: string | undefined;
      let why = '';
      if (op.kind === 'shutter') why = 'ビルトインガレージには車の出入口がある（シャッターが 1 つも無かった）';
      else if (op.kind === 'entrance') {
        if (f.openings.some((q) => q.kind === 'entrance')) continue;
        why = '1 階の玄関には外へ出る戸がある（玄関ドアが 1 つも無かった）';
      } else {
        const noDoor = rooms.map((r) => `nodoor-${level}-${r.id}`).find((id) => wood.some((i) => i.id === id));
        if (noDoor) {
          issueId = noDoor;
          why = '壁に囲まれていて、戸も、壁の無い辺も無い部屋だった（部屋には出入口がある）';
        } else if (op.kind === 'open' && rooms.some((r) => r.type === 'entrance') && wood.some((i) => i.id === 'live-reach-entrance')) {
          issueId = 'live-reach-entrance';
          why = '玄関とホールの間が壁で閉じていて、玄関からどこへも行けなかった（上がり框の線を壁と読んだ形）';
        } else continue;
      }
      const kind = op.kind === 'shutter' ? 'shutter-missing' : op.kind === 'entrance' ? 'entrance-missing' : 'door-missing';
      const clash = f.openings.some((q) => q.wallId === op.wallId && Math.min(q.t1, op.t1) - Math.max(q.t0, op.t0) > 60);
      if (clash) {
        d.left.push({ stage: 'plan', kind, level, targetId: op.id, label: `${name}: 出入口が読めていません`, ...(issueId ? { issueId } : {}), reason: '常識で置ける位置には、図面から読めた別の建具があります。どの辺が出入口か決められません' });
        continue;
      }
      const wasId = issueId;
      d.proposals.push({
        id: `rp-ensure-${level}-${op.id}`,
        kind,
        level,
        targetId: op.id,
        ...(issueId ? { issueId } : {}),
        label: `${name}: 出入口が読めなかったので、推定として置きました`,
        evidence: [why, '位置は常識（通路・ホールとの境の壁、外に面したいちばん長い辺）による推定。図面と違えば方眼で直す'],
        before: '出入口なし',
        after: `${OPENING_KIND[op.kind]} 幅 ${mm(op.t1 - op.t0)}（推定）`,
        apply: (m) => {
          const fl = floorOf(m, level);
          if (fl && !fl.openings.some((q) => q.id === op.id)) fl.openings.push(JSON.parse(JSON.stringify(op)));
        },
        solved: (m) => {
          if (wasId) return !woodHas(m, wasId);
          const fl = floorOf(m, level);
          return !!fl && !added(fl).some((q) => q.kind === op.kind);
        },
      });
    }
  }
}

/** 点検には出ているが、根拠が足りないので直さないもの（理由だけ残す） */
function leftOnly(wood: WoodIssue[], d: Draft) {
  for (const it of wood) {
    const base = { stage: 'plan' as const, ...(it.level != null ? { level: it.level } : {}), label: it.title, issueId: it.id };
    if (it.id.startsWith('live-reach') && it.title.includes('階段でつながっていません')) d.left.push({ ...base, kind: 'floor-unreachable', reason: '階段の真上の区画が上の階で読めていないのか、階段ホールが壁で閉じて読まれたのか、図面を見ないと決められません' });
    else if (it.id.startsWith('live-reach')) d.left.push({ ...base, kind: 'room-unreachable', reason: 'どの壁に戸・開口があるはずか、図面の戸の印を確かめないと決められません（戸を置く壁の候補が複数あります）' });
    else if (it.id.startsWith('nodoor-')) d.left.push({ ...base, kind: 'door-missing', reason: '常識で戸を置ける壁（通路・隣の部屋との境で、建具の無い所）が 1 つに決まりません' });
    else if (it.id.startsWith('nowindrawn-')) d.left.push({ ...base, kind: 'window-missing', reason: '図面に窓が描かれていません（白抜きの開口をすべて読めた階）。図面どおりの可能性があるので、窓は足していません' });
    else if (it.id.startsWith('nowin-')) d.left.push({ ...base, kind: 'window-missing', reason: '窓が外壁のどこにあるか、図面から根拠が取れません（推定の窓を入れると、位置・大きさ・金額が当て推量になります）' });
  }
}

function propose(model: BuildingModel): Draft {
  const d: Draft = { proposals: [], left: [] };
  const issues = buildCheck(model);
  let wood: WoodIssue[] = [];
  try {
    wood = woodCheckRaw(model);
  } catch {
    wood = [];
  }
  stairDrafts(model, issues, d);
  openingDrafts(model, d);
  wallDrafts(model, issues, d);
  floorDrafts(model, issues, d);
  ensureDrafts(model, wood, d);
  leftOnly(wood, d);
  return d;
}

// ---------------------------------------------------------------- 確かめる物差し・金額と面積

interface PlanStats extends ReadingStats {
  /** 突き当たる壁の入り込んだ建具・重なった建具（この仕組みの点検） */
  broken: number;
}

function measure(model: BuildingModel): PlanStats {
  let broken = 0;
  for (const f of model.floors) {
    broken += overlapPairs(f).length;
    for (const o of f.openings) broken += wallsIntoOpening(f, o).length;
  }
  return { ...readingStats(model), broken };
}

function worse(a: PlanStats, b: PlanStats): string | null {
  const c = compareStats(a, b);
  const reasons = c.reasons.filter((r) => r.endsWith('（悪化）'));
  if (b.broken > a.broken) reasons.push(`壁・建具の食い込み ${a.broken}→${b.broken}（悪化）`);
  return reasons.length ? reasons.join('・') : null;
}

/** 延床（㎡）と概算の金額（円・税込。既定仕様） */
export function planTotals(model: BuildingModel): { area: number; cost: number | null } {
  const area = model.floors.reduce((s, f) => s + floorAreaOf(f, model.floors), 0);
  let cost: number | null = null;
  try {
    const ext = exteriorById(DEFAULT_DESIGN.exteriorId);
    const areas = takeoff(model, { grade: 'P', eavesMm: ext.roof.eaves, pitch: ext.roof.pitch, roofType: ext.roof.type, solido: ext.accent ? ext.accentRule : 'none' });
    cost = Math.round(computeEstimate(areas, newChoice('P', areas)).total);
  } catch {
    cost = null;
  }
  return { area, cost };
}

function effect(before: BuildingModel, after: BuildingModel): string | undefined {
  const a = planTotals(before);
  const b = planTotals(after);
  const areaChanged = Math.abs(a.area - b.area) >= 0.005;
  const costChanged = a.cost != null && b.cost != null && a.cost !== b.cost;
  if (!areaChanged && !costChanged) return undefined;
  const man = (v: number) => (v / 10000).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const parts = [areaChanged ? `延床 ${a.area.toFixed(2)} → ${b.area.toFixed(2)} ㎡` : '延床は変わらず'];
  if (costChanged) parts.push(`概算（既定仕様・税込）${man(a.cost!)} → ${man(b.cost!)} 万円`);
  return parts.join('・');
}

/**
 * 平面図の読み込みのタイミングの自動修正。直した記録は report.autoFixes、直さなかった所は report.repairLeft に残る。
 * 何度呼んでもよい（直す所が無ければ何も変えない。設計士が取り消した直しは直し直さない）。
 */
export function repairPlan(model: BuildingModel): RepairLoopResult {
  if (!model.floors.length) return { done: [], left: [], rounds: 0 };
  return runRepairLoop<PlanStats>(model, 'plan', { propose, measure, worse, effect });
}

/** 読み込み結果の注意書きに足す文（直した所 1 件につき 1 行） */
export function repairWarnings(done: RepairLoopResult['done']): string[] {
  return done.map((f) => `自動で直しました: ${f.label}（${f.before} → ${f.after}）。読み込み結果の「自動で直した所」で取り消せます`);
}
