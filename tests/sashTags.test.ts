// 平面図の窓の札（天井付・床付・FL+ と 5 桁の呼称）→ 窓の高さ（parser/sashTags）、段窓の 3D、札の高さを仕様・立面図で上書きしない
import { afterEach, describe, expect, it } from 'vitest';
import { applySashTags, headsAboveStorey, readSashTags, tagSpan, type TagText } from '../src/parser/sashTags';
import { applyElevationWindows, type ElevationView } from '../src/parser/elevationWindows';
import { effectiveOpening, resolveSpec } from '../src/styles/spec';
import { buildBuilding, wallTopOf } from '../src/scene/building';
import { checkBuiltGeometry } from '../src/scene/geometryCheck';
import { EXTERIOR_STYLES } from '../src/styles/presets';
import type { BuildingModel, Floor, Opening, Room, Vec2, Wall } from '../src/core/types';

const g = globalThis as { __NO_SASH_TAGS?: boolean };
afterEach(() => { delete g.__NO_SASH_TAGS; });

const P = (x: number, y: number): Vec2 => ({ x, y });
/** 札: 行を縦に重ねて書く（行間は文字の 1.2 倍） */
const tag = (x: number, y: number, ...lines: string[]): TagText[] => lines.map((str, i) => ({ str, x, y: y + i * 120, size: 100, angle: 0 }));
/** 9.1 × 7.28m の LDK だけの平屋。南（y=7280）の壁に窓。at = 西の端からの窓の始まり */
function house(wins: { at: number; w: number; id: string; kind?: Opening['kind'] }[], room: Partial<Room> = {}): Floor {
  const walls: Wall[] = [
    { id: 'n', a: P(0, 0), b: P(9100, 0), thickness: 150, exterior: true, outsideSign: -1 },
    { id: 'e', a: P(9100, 0), b: P(9100, 7280), thickness: 150, exterior: true, outsideSign: -1 },
    { id: 's', a: P(0, 7280), b: P(9100, 7280), thickness: 150, exterior: true, outsideSign: 1 },
    { id: 'w', a: P(0, 0), b: P(0, 7280), thickness: 150, exterior: true, outsideSign: 1 },
  ];
  const openings = wins.map((q) => ({ id: q.id, wallId: 's', kind: q.kind ?? 'window', t0: q.at, t1: q.at + q.w, sill: 900, height: 1100, windowStyle: 'koshi' }) as Opening);
  const poly = [P(0, 0), P(9100, 0), P(9100, 7280), P(0, 7280)];
  return { level: 1, elevation: 600, height: 2900, ceilingHeight: 2400, walls, openings, rooms: [{ id: 'r', name: 'LDK', type: 'ldk', polygon: poly, area: 66, labelPos: P(4500, 3500), ...room } as Room], stairs: [], outline: [poly] };
}
const span = (o: Opening) => [o.sill, o.sill + o.height];

describe('窓の札を読む', () => {
  it('呼称の上下の行から、付け方と開き方を拾う（回して書いた札も）', () => {
    const [a] = readSashTags(tag(0, 0, '天井付', '高所用横滑', '16505'));
    expect(a).toMatchObject({ width: 1650, height: 570, place: 'ceiling', kind: 'awning' });
    const [b] = readSashTags([{ str: '16503', x: 0, y: 0, size: 100, angle: -Math.PI / 2 }, { str: 'FL+3,030', x: 110, y: 0, size: 100, angle: -Math.PI / 2 }]);
    expect(b.place).toEqual({ fl: 3030 });
  });
  it('隣の札の行・「物干し金物軒天付」「シャッター付」は混ぜない', () => {
    const two = readSashTags([...tag(0, 0, '床付', 'FIX', '07424'), ...tag(1000, 0, '天井付', 'FIX', '07405')]);
    expect(two.map((t) => t.place)).toEqual(['floor', 'ceiling']);
    const [n] = readSashTags([...tag(0, 0, '物干し金物軒天付', '16511', 'シャッター付')]);
    expect(n.place).toBeNull();
  });
  it('FL+ はサッシの上端。呼称の高さより小さい値は下端', () => {
    const [t] = readSashTags(tag(0, 0, 'FL+2000', '引違', '16509'));
    expect(tagSpan(t, 2400, true)).toEqual({ sill: 1030, head: 2000 });
    const [s] = readSashTags(tag(0, 0, 'FL+900', '引違', '16511'));
    expect(tagSpan(s, 2400, false)).toEqual({ sill: 900, head: 2070 });
  });
});

describe('札を窓に当てる', () => {
  it('壁から 1.5m 離れた札でも、幅の合う近い窓に 1 枚ずつ当てる', () => {
    const f = house([{ at: 600, w: 1690, id: 'a' }, { at: 3000, w: 780, id: 'b' }, { at: 4200, w: 780, id: 'c' }]);
    applySashTags(f, [...tag(1445, 8780, 'FL+2200', '横滑り', '16505'), ...tag(3390, 8780, '床付', 'FIX', '07422'), ...tag(4590, 8780, '天付', 'FIX', '07413')]);
    const [a, b, c] = f.openings;
    expect([span(a), span(b), span(c)]).toEqual([[1630, 2200], [0, 2230], [1030, 2400]]);
    expect([a.heightFrom, a.sash, b.sash]).toEqual(['note', 'awning', 'fix']);
  });
  it('幅の合わない札・高さの付け方の書き込みの無い札では、高さを決めない', () => {
    const f = house([{ at: 600, w: 1690, id: 'a' }]);
    applySashTags(f, [...tag(1445, 8000, '天井付', 'FIX', '07405'), ...tag(1445, 8800, '16511')]);
    expect(f.openings[0].heightFrom).toBeUndefined();
    expect(span(f.openings[0])).toEqual([900, 2000]);
  });
  it('「天井付」の上端は、その部屋の CH。床の下がった部屋（FL-150）は、その分だけ低い', () => {
    const f = house([{ at: 600, w: 1690, id: 'a' }]);
    applySashTags(f, [...tag(1445, 8000, '天井付', 'FIX', '16505'), ...tag(4500, 3000, '（CH 2,550）', '（FL -150）')]);
    expect(span(f.openings[0])).toEqual([1830, 2400]);
  });
  it('床付と天付の 2 枚は、上下 2 段の窓にする', () => {
    const f = house([{ at: 600, w: 780, id: 'a' }]);
    const r = applySashTags(f, [...tag(700, 8000, '床付', 'FIX', '07413'), ...tag(1300, 8000, '天付', '横滑り', '07409')]);
    expect(r.stacked).toBe(1);
    expect(f.openings.map(span)).toEqual([[0, 1370], [1430, 2400]]);
  });
  it('上の窓が天井では下の窓に重なるときは、下の窓の上に載せて、推定と知らせる', () => {
    const f = house([{ at: 600, w: 780, id: 'a' }]);
    const r = applySashTags(f, [...tag(700, 8000, 'FL+2600', 'FIX', '07415'), ...tag(1300, 8000, '天井付', 'FIX', '07405')]);
    expect(f.openings.map(span)).toEqual([[1030, 2600], [2660, 3230]]);
    expect(r.notes.join()).toContain('推定');
  });
  it('隣り合う 2 つの窓を 1 つに読んだ所は、2 枚の札の幅で分ける', () => {
    const f = house([{ at: 600, w: 2160, id: 'a' }]);
    applySashTags(f, [...tag(990, 8000, '天井付', 'FIX', '07403'), ...tag(2150, 8000, '天井付', '横滑', '11903')]);
    expect(f.openings.map((o) => [o.t0, o.t1])).toEqual([[600, 1400], [1510, 2760]]);
    expect(f.openings.every((o) => o.heightFrom === 'note')).toBe(true);
  });
  it('切り替えで元の動き', () => {
    g.__NO_SASH_TAGS = true;
    const f = house([{ at: 600, w: 780, id: 'a' }]);
    applySashTags(f, tag(700, 8000, '床付', 'FIX', '07413'));
    expect(f.openings[0].heightFrom).toBeUndefined();
  });
});

describe('札の高さを守る', () => {
  it('仕様の「サッシ上端＝天井」でそろえ直さない', () => {
    const spec = resolveSpec(undefined, { windowHeadAtCeiling: true });
    expect(effectiveOpening({ kind: 'window', sill: 1030, height: 970, heightFrom: 'note' }, 2400, spec)).toEqual({ sill: 1030, height: 970 });
  });
  it('立面図の線の読み取りが違っても、設計士の書いた高さのまま', () => {
    const f = house([{ at: 600, w: 1690, id: 'a' }, { at: 4000, w: 1690, id: 'b' }]);
    Object.assign(f.openings[0], { sill: 0, height: 2430, heightFrom: 'note' });
    const v: ElevationView = { facing: 'S', pageIndex: 0, mmPerPt: 35, width: 9250, glY: 0, bx0: 0, bx1: 260, scaleFromLabels: true, roofLines: [], windows: [{ u0: 675, u1: 2365, z0: 2450, z1: 2970, panes: 1 }, { u0: 4075, u1: 5765, z0: 1600, z1: 2700, panes: 1 }] } as ElevationView;
    applyElevationWindows([f], [v], 0);
    expect(span(f.openings[0])).toEqual([0, 2430]);
    expect(span(f.openings[1])).toEqual([1000, 2100]);
  });
  it('段窓は 3D で壁に穴が 2 つ開き、間と上に壁が残る', () => {
    const f = house([{ at: 600, w: 780, id: 'a' }]);
    applySashTags(f, [...tag(700, 8000, '床付', 'FIX', '07413'), ...tag(1300, 8000, '天付', '横滑り', '07409')]);
    const m = { name: 't', floors: [f], northAngleDeg: 0, scale: { mmPerPt: 1, source: 'default' }, report: { warnings: [], timingsMs: {} } } as unknown as BuildingModel;
    const built = buildBuilding(m, { exterior: EXTERIOR_STYLES[0] });
    const glass = built.meta.sashes.map((s) => [Math.min(...s.corners.map((c) => c.y)), Math.max(...s.corners.map((c) => c.y))]).sort((p, q) => p[0] - q[0]);
    expect(new Set(built.meta.sashes.map((s) => s.openingId)).size).toBe(2);
    expect(glass[0][1]).toBeLessThan(glass[glass.length - 1][0]);
    expect(checkBuiltGeometry(m, built)).toEqual([]);
  });
  it('最上階の壁の上端は、札で読めた高窓の上まで上げる。推定の高さ・ふつうの高さの窓では上げない', () => {
    const top = (o: Partial<Opening>) => {
      const f = house([{ at: 600, w: 1690, id: 'a' }]);
      Object.assign(f.openings[0], o);
      return wallTopOf({ floors: [f] } as unknown as BuildingModel, f) - f.elevation;
    };
    expect(top({ sill: 2660, height: 370, heightFrom: 'note' })).toBe(3180);
    expect(top({ sill: 2660, height: 370 })).toBe(2750);
    expect(top({ sill: 0, height: 2430, heightFrom: 'note' })).toBe(2750);
  });
  it('上に階のある階で、階高を越える窓は要確認に出す（最上階・推定の高さは出さない）', () => {
    const f = house([{ at: 600, w: 1690, id: 'a' }]);
    Object.assign(f.openings[0], { sill: 2660, height: 570, heightFrom: 'note' });
    const up = { ...house([]), level: 2 };
    expect(headsAboveStorey([f, up])).toHaveLength(1);
    expect(headsAboveStorey([f])).toEqual([]);
    delete f.openings[0].heightFrom;
    expect(headsAboveStorey([f, up])).toEqual([]);
  });
  it('階高を越える窓の枠・ガラスは、壁の上端より上に出ない（屋根を突き抜けない）', () => {
    const f = house([{ at: 600, w: 1690, id: 'a' }]);
    Object.assign(f.openings[0], { sill: 2660, height: 570, heightFrom: 'note' });
    const up = { ...house([]), level: 2, elevation: 3500 };
    const m = { name: 't', floors: [f, up], northAngleDeg: 0, scale: { mmPerPt: 1, source: 'default' }, report: { warnings: [], timingsMs: {} } } as unknown as BuildingModel;
    const built = buildBuilding(m, { exterior: EXTERIOR_STYLES[0] });
    expect(built.meta.sashes).not.toHaveLength(0);
    for (const s of built.meta.sashes) expect(Math.max(...s.corners.map((c) => c.y))).toBeLessThan(3.5);
    expect(f.openings[0].height).toBe(570);
  });
});
