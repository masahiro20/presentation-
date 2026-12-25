/**
 * 方眼の「途中の床」の道具（スキップフロア）。
 *  - 部屋をクリック → 右の高さの候補を 1 つ押すと、その部屋の床が途中の高さになる
 *  - 範囲をドラッグ → その場で、大きな部屋からその範囲だけを切り出して途中の高さの床にする
 *  - 図面から読んだ途中の床も、クリックで選んで高さ・形を直せる
 * 高さはいつも、下の階の床から mm で入れる。形・段・手すりの決まりは core/skipFloor.ts
 */
import type { BuildingModel, Floor, MidLevel, MidStep, Room, Vec2 } from '../core/types';
import type { RoomLabel } from '../parser/assemble';
import { floorName } from '../core/basement';
import { pointInPolygon } from '../core/geometry';
import { midBox, midLevelsOf, midOffset } from '../core/midLevels';
import { OUTDOOR_TYPES } from '../core/types';
import { cutPolygon, deckOfRoom, joinCut, middleOf, removeSkipFloor, setSkipFloor, skipDecks, skipLabel, skipMarks, skipSteps, stepLines, stepSpots, syncSkipFloors, type Rect, type SkipDeck } from '../core/skipFloor';
import { h, toast } from './dom';

export interface SkipToolHost {
  floor(): Floor;
  floors(): Floor[];
  labels(): RoomLabel[];
  works(): { floor: Floor; labels: RoomLabel[] }[];
  pushUndo(): void;
  /** 直前の pushUndo まで戻す（うまくいかなかったとき） */
  undoLast(): void;
  /** 部屋を作り直す */
  rebuild(): void;
  markChanged(): void;
  draw(): void;
  grid(v: Vec2, alt: boolean): Vec2;
  px(): number;
  el(tag: string, attrs: Record<string, string | number>, parent: Element): Element;
  status(text: string): void;
}

const BLUE = '#2d6cdf';
const INK = '#3a3d42';
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const rectOf = (a: Vec2, b: Vec2): Rect => ({ minX: Math.min(a.x, b.x), maxX: Math.max(a.x, b.x), minY: Math.min(a.y, b.y), maxY: Math.max(a.y, b.y) });
const mm = (v: number) => Math.round(v).toLocaleString('ja-JP');

/** 札（作り直しの元）の床の高さを、スキップフロアにそろえる。部屋の側の値が正 */
export function syncSkipLabels(works: { floor: Floor; labels: RoomLabel[] }[]): void {
  const m = { floors: works.map((w) => w.floor) };
  if (!m.floors.some((f) => f.midLevels?.some((x) => x.hand)) && !works.some((w) => w.labels.some((l) => l.cut))) return;
  syncSkipFloors(m);
  const decks = skipDecks(m);
  for (const w of works)
    for (const l of w.labels) {
      const r = w.floor.rooms.find((q) => pointInPolygon(l, q.polygon));
      if (deckOfRoom(decks, r, w.floor)) l.floorOffset = r!.floorOffset;
    }
}

export function createSkipTool(host: SkipToolHost) {
  /** 選んだ所: 部屋（点で持つ。作り直しで id が変わる）か、図面から読んだ途中の床 */
  let at: Vec2 | null = null;
  let read: { level: number; id: string } | null = null;
  let draft: { a: Vec2; b: Vec2 } | null = null;
  let corner: { from: Rect; ix: 0 | 1; iy: 0 | 1; cur: Rect } | null = null;
  /** 次のクリックで段を置く（up = 高い側へ昇る） */
  let placing: { up: boolean } | null = null;
  let last = 900;
  /** 選んだときの階（階のタブを替えたら選び直し） */
  let level = host.floor().level;
  const check = () => {
    if (level === host.floor().level) return;
    level = host.floor().level;
    at = null;
    read = null;
    placing = null;
  };

  const model = (): Pick<BuildingModel, 'floors'> => ({ floors: host.floors() });
  const below = () => host.floors().find((f) => f.level === host.floor().level - 1);
  const above = () => host.floors().find((f) => f.level === host.floor().level + 1);
  const room = (): Room | undefined => (at ? host.floor().rooms.find((r) => pointInPolygon(at!, r.polygon)) : undefined);
  const labelIn = (poly: Vec2[], ls = host.labels()) => ls.find((l) => pointInPolygon(l, poly));
  const deck = (): SkipDeck | undefined => deckOfRoom(skipDecks(model()), room(), host.floor());
  const readMid = (): { lo: Floor; m: MidLevel; rise: number } | null => {
    const lo = read && host.floors().find((f) => f.level === read!.level);
    const m = lo && midLevelsOf(lo).find((x) => x.id === read!.id);
    const up = lo && host.floors().find((f) => f.level === lo.level + 1);
    return lo && m && up ? { lo, m, rise: up.elevation - lo.elevation } : null;
  };
  /** 高さを測る階（下の階があれば下の階の床から。いちばん下の階はその階の床から） */
  const base = () => below() ?? host.floor();
  const canRaise = (r: Room) => r.type !== 'void' && r.type !== 'stairs' && !OUTDOOR_TYPES.includes(r.type);

  /** base の床から v mm の高さにする */
  const applyHeight = (r: Room, v: number): boolean => {
    const g = host.floor();
    const lo = base();
    const own = g.elevation - lo.elevation;
    const side = lo === g || v > own ? 'lo' : 'up';
    const top = side === 'lo' ? (above()?.elevation ?? g.elevation + g.height) - lo.elevation : own;
    if (!(v >= 150) || Math.abs(v - own) < 50 || v > top - 150) {
      toast(`${floorName(lo.level)}の床から 150〜${mm(top - 150)} mm の間で、${lo === g ? '' : `${floorName(g.level)}の床（${mm(own)} mm）と違う`}高さを入れてください`);
      return false;
    }
    return !!setSkipFloor(model(), g, r, side, side === 'lo' ? v - (lo === g ? 0 : own) : v);
  };
  const done = (msg?: string) => {
    syncSkipLabels(host.works());
    host.markChanged();
    host.draw();
    if (msg) toast(msg, 'ok');
  };
  const edit = (fn: (d: SkipDeck) => void) => {
    host.pushUndo();
    const d = deck();
    if (d) fn(d);
    done();
  };

  const setHeight = (v: number) => {
    const r = room();
    if (!r) return;
    host.pushUndo();
    if (!applyHeight(r, v)) {
      host.undoLast();
      host.draw();
      return;
    }
    last = v;
    done(`${r.name}の床を ${skipLabel({ lo: base(), h: v })} にしました`);
  };

  /** 部屋から範囲を切り出す（直しも同じ。前の切り出しは作り直しで元の部屋に戻る） */
  const cut = (hostRoom: Room, want: Rect, was: RoomLabel | null): RoomLabel | null => {
    const c = cutPolygon(hostRoom.polygon, want);
    if (!c) return null;
    const ls = host.labels();
    // 元の部屋の札が範囲の中にあれば、残りの側へ移す（札で部屋を見分けるため）
    for (const l of ls) if (l !== was && pointInPolygon(l, c.piece)) Object.assign(l, middleOf(c.rest));
    const p = middleOf(c.piece);
    if (was) {
      Object.assign(was, p, { cut: c.rect });
      return was;
    }
    const l: RoomLabel = { name: 'スキップフロア', type: 'hall', ...p, cut: c.rect };
    ls.push(l);
    return l;
  };

  const create = (want: Rect) => {
    const c = { x: (want.minX + want.maxX) / 2, y: (want.minY + want.maxY) / 2 };
    const over = (r: Room) => {
      const b = midBox(r.polygon);
      return Math.max(0, Math.min(b.maxX, want.maxX) - Math.max(b.minX, want.minX)) * Math.max(0, Math.min(b.maxY, want.maxY) - Math.max(b.minY, want.minY));
    };
    const ok = (r: Room) => canRaise(r) || r.type === 'void';
    const r = host.floor().rooms.find((q) => ok(q) && pointInPolygon(c, q.polygon)) ?? host.floor().rooms.filter(ok).sort((p, q) => over(q) - over(p))[0];
    if (!r || !over(r)) return void toast('部屋の中を囲んでください');
    const b = midBox(r.polygon);
    // 部屋のほとんどを囲んだら、部屋ごと
    if (canRaise(r) && over(r) >= 0.85 * (b.maxX - b.minX) * (b.maxY - b.minY)) {
      at = { ...r.labelPos };
      if (!deck()) setHeight(last);
      else host.draw();
      return;
    }
    host.pushUndo();
    const l = r.type === 'stairs' ? null : cut(r, want, null);
    if (!l) {
      host.undoLast();
      host.draw();
      return void toast('この範囲は切り出せません（斜めの壁のある部屋、残りが 2 つに分かれる囲み方、0.5㎡ より小さい範囲）。囲み直すか、壁で部屋を分けてください', 'info', 6000);
    }
    host.rebuild();
    at = { x: l.x, y: l.y };
    const made = room();
    const lo = base();
    const own = host.floor().elevation - lo.elevation;
    if (!made || !made.cut || !applyHeight(made, lo === host.floor() ? Math.min(last, 2000) : last < own - 150 ? last : Math.round(own / 200) * 100)) {
      host.undoLast();
      at = null;
      host.draw();
      return;
    }
    done(`${skipLabel(deck()!)} の床を作りました。高さは右の欄で変えられます`);
  };

  const reshape = (want: Rect) => {
    const r = room();
    const l = r && labelIn(r.polygon);
    if (!r?.cut || !l) return;
    host.pushUndo();
    const tmp = clone({ rooms: host.floor().rooms, walls: host.floor().walls, openings: host.floor().openings });
    const joined = joinCut(tmp, tmp.rooms.find((q) => q.id === r.id)!);
    const m = deck()?.m;
    if (!joined || !m || !cut(joined, want, l)) {
      host.undoLast();
      host.draw();
      return void toast('この形にはできません（部屋の中に収まり、残りが 1 つの部屋になる四角にしてください）', 'info', 5000);
    }
    m.at = { x: l.x, y: l.y };
    at = { ...m.at };
    if (m.steps?.length) delete m.steps;
    // 部屋の高さは、作り直しの後に札から戻る
    host.rebuild();
    done();
  };

  const remove = () => {
    const mid = readMid();
    if (mid) return; // 図面から読んだ床は、階段の道具で階段ごと消す
    const d = deck();
    if (!d) return;
    host.pushUndo();
    const l = labelIn(d.room.polygon);
    const wasCut = !!d.room.cut;
    removeSkipFloor(model(), d.m);
    if (l) {
      l.floorOffset = 0;
      if (wasCut) host.labels().splice(host.labels().indexOf(l), 1);
    }
    at = null;
    // 部屋ごとのときは作り直さない（壁の無い境目が動かないように）
    if (wasCut) host.rebuild();
    done(wasCut ? '切り出した床を、元の部屋に戻しました' : `${d.room.name}の床を、階の高さに戻しました`);
  };

  const heightRow = (value: number, presets: number[], set: (v: number) => void, from: string) => [
    h('label', { class: 'field' }, h('span', { class: 'field-label' }, `床の高さ（${from}の床から mm）`), h('input', { type: 'number', step: 10, min: 150, value: Math.round(value) || '', placeholder: '例 900', onchange: (e: Event) => { const v = Math.round(Number((e.target as HTMLInputElement).value)); if (v) set(v); } })),
    h('div', { class: 'segmented' }, ...presets.map((v) => h('button', { class: Math.abs(v - value) < 5 ? 'on' : '', onclick: () => set(v) }, `+${mm(v)}`))),
  ];
  const sizeRow = (b: Rect, set: (r: Rect) => void) =>
    h(
      'div',
      { style: 'display:grid;grid-template-columns:1fr 1fr;gap:0 8px' },
      ...([['幅 (mm)', b.maxX - b.minX, (v: number) => ({ ...b, maxX: b.minX + v })], ['奥行 (mm)', b.maxY - b.minY, (v: number) => ({ ...b, maxY: b.minY + v })]] as [string, number, (v: number) => Rect][]).map(([label, v, f]) =>
        h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), h('input', { type: 'number', step: 10, min: 600, value: Math.round(v), onchange: (e: Event) => set(f(Math.max(600, Math.round(Number((e.target as HTMLInputElement).value)))) ) })),
      ),
    );

  const setReadShape = (r: Rect) => {
    host.pushUndo();
    const q = readMid();
    if (q) q.m.polygon = [{ x: r.minX, y: r.minY }, { x: r.maxX, y: r.minY }, { x: r.maxX, y: r.maxY }, { x: r.minX, y: r.maxY }];
    host.markChanged();
    host.draw();
  };

  const presetsFor = (): number[] => {
    const g = host.floor();
    const lo = base();
    const own = g.elevation - lo.elevation;
    const half = Math.round((lo === g ? (above()?.elevation ?? g.elevation + g.height) - g.elevation : own) / 20) * 10;
    return [...new Set(lo === g ? [450, 700, 900, 1400, half] : [900, 1400, half, own - 900, own - 450])].filter((v) => v >= 150).sort((a, b) => a - b);
  };

  /** 右の欄 */
  const panel = (into: HTMLElement) => {
    check();
    const g = host.floor();
    const mid = readMid();
    if (mid) {
      into.append(
        h('div', { class: 'field-label' }, `${mid.m.name ?? '途中の床'}（図面から読んだ途中の床）`),
        ...heightRow(midOffset(mid.m, mid.rise), [], (v) => {
          if (v < 150 || v > mid.rise - 150) return void toast(`150〜${mm(mid.rise - 150)} mm の間で入れてください`);
          host.pushUndo();
          const q = readMid();
          if (q) {
            q.m.offsetMm = v;
            delete q.m.risers;
          }
          host.markChanged();
          host.draw();
        }, floorName(mid.lo.level)),
        h('p', { class: 'hint' }, mid.m.risers ? `いまの高さは図の段数（${mid.m.risers.below}/${mid.m.risers.total}）からの推定です。数値を入れると、その高さに決まります` : 'つながる階段の蹴上は、この高さに合わせて変わります'),
        sizeRow(midBox(mid.m.polygon), setReadShape),
        h('p', { class: 'hint' }, '位置を動かす・消すときは「階段」の道具で、つながる階段を動かす・消すと、床も一緒に動きます'),
      );
      return;
    }
    const r = room();
    if (!r) {
      const n = skipDecks(model()).filter((d) => d.g.level === g.level);
      into.append(
        h('p', { class: 'hint keep' }, n.length ? `この階の途中の床: ${n.map((d) => `${d.room.name} ${skipLabel(d)}`).join('・')}。クリックで選んで直せます` : '部屋をクリックして選ぶか、床にしたい範囲をドラッグで囲んでください'),
      );
      return;
    }
    if (!canRaise(r)) {
      into.append(h('p', { class: 'hint keep' }, `「${r.name}」は床の高さを変えられません。${r.type === 'void' ? '吹抜の中に床を作るときは、範囲をドラッグで囲んでください' : ''}`));
      return;
    }
    const d = deck();
    const lo = base();
    const now = d ? d.lo.elevation + d.h - lo.elevation : 0;
    into.append(h('div', { class: 'field-label' }, d ? `${r.name}（${skipLabel(d)}）` : `${r.name}の床を途中の高さにする`), ...heightRow(now, presetsFor(), setHeight, floorName(lo.level)));
    if (!d) {
      into.append(h('p', { class: 'hint' }, '高さを押す（または数値を入れる）と、床・段・手すりができます。部屋の一部だけのときは、範囲をドラッグで囲んでください'));
      return;
    }
    if (lo !== g && d.m.in === 'up') into.append(h('p', { class: 'hint' }, `${floorName(g.level)}の床から −${mm(d.rise - d.h)} mm`));
    if (r.cut) into.append(sizeRow(midBox(r.polygon), reshape), h('p', { class: 'hint' }, '図面の角の四角をドラッグしても、形を変えられます'));
    // 段
    const decks = skipDecks(model());
    const steps = skipSteps(model(), decks, d);
    into.append(h('div', { class: 'field-label', style: 'margin-top:10px' }, '上り下りの段（段数は高低差からの推定）'));
    if (!steps.length) into.append(h('p', { class: 'hint keep' }, '段はありません'));
    const keep = (): MidStep[] => steps.map((s) => ({ ...s.step, width: Math.round(s.width) }));
    steps.forEach((s, i) => {
      const spots = stepSpots(model(), decks, d, s.step.up);
      into.append(
        h('p', { class: 'hint keep', style: 'margin:4px 0' }, `${s.step.up ? '高い側へ' : '低い側から'} ${s.risers} 段（高低差 ${mm(s.to - s.from)}・蹴上 約 ${mm(s.riser)} mm・幅 ${mm(s.width)}）`),
        h(
          'div',
          { class: 'btn-row' },
          h('button', {
            class: 'btn sm',
            disabled: spots.length < 2,
            onclick: () =>
              edit((q) => {
                const k = spots.findIndex((p) => Math.hypot(p.x - s.step.x, p.y - s.step.y) < 60);
                const list = keep();
                list[i] = spots[(k + 1) % spots.length];
                q.m.steps = list;
              }),
          }, '別の場所へ'),
          h('button', { class: 'btn sm ghost', onclick: () => edit((q) => (q.m.steps = keep().filter((_, k) => k !== i))) }, 'この段を消す'),
        ),
      );
    });
    into.append(
      h(
        'div',
        { class: 'btn-row', style: 'margin-top:6px' },
        ...([[false, '低い側から昇る段を足す'], [true, '高い側へ昇る段を足す']] as [boolean, string][]).map(([up, label]) =>
          h('button', { class: `btn sm ${placing?.up === up ? 'dark' : 'ghost'}`, onclick: () => { placing = placing?.up === up ? null : { up }; host.draw(); if (placing) toast('床の縁の、段を付けたい所をクリックしてください'); } }, label),
        ),
      ),
      h(
        'label',
        { class: 'field' },
        h('span', { class: 'field-label' }, '縁の落下防止'),
        h('select', { onchange: (e: Event) => edit((q) => { const v = (e.target as HTMLSelectElement).value; if (v === 'rail') delete q.m.guard; else q.m.guard = v as MidLevel['guard']; }) }, [
          h('option', { value: 'rail', selected: !d.m.guard }, '鉄骨手すり（自動）'),
          h('option', { value: 'half', selected: d.m.guard === 'half' }, '腰壁'),
          h('option', { value: 'none', selected: d.m.guard === 'none' }, 'なし'),
        ]),
      ),
      ...(d.m.in === 'lo'
        ? [
            h(
              'label',
              { class: 'field' },
              h('span', { class: 'field-label' }, '床の下'),
              h('select', { onchange: (e: Event) => edit((q) => { if ((e.target as HTMLSelectElement).value === 'open') q.m.under = 'open'; else delete q.m.under; }) }, [h('option', { value: 'closed', selected: d.m.under !== 'open' }, 'ふさぐ'), h('option', { value: 'open', selected: d.m.under === 'open' }, 'あける（下を使う）')]),
            ),
          ]
        : []),
      h('button', { class: 'btn sm block', onclick: remove }, r.cut ? 'この床をやめて、元の部屋に戻す（Delete）' : '階の床の高さに戻す（Delete）'),
    );
  };

  /** 選んだ床の四角（角のつまみを出す）。切り出した範囲と、図面から読んだ床だけ */
  const shapeRect = (): Rect | null => {
    const mid = readMid();
    if (mid) return midBox(mid.m.polygon);
    const r = room();
    return r?.cut && deck() ? midBox(r.polygon) : null;
  };

  const drawSel = (parent: Element) => {
    check();
    const px = host.px();
    const r = room();
    const mid = readMid();
    const poly = mid?.m.polygon ?? r?.polygon;
    if (poly) host.el('polygon', { points: poly.map((p) => `${p.x},${p.y}`).join(' '), fill: BLUE, 'fill-opacity': 0.08, stroke: BLUE, 'stroke-width': 2.5 * px, 'pointer-events': 'none' }, parent);
    const b = shapeRect();
    if (!b) return;
    for (const ix of [0, 1] as const)
      for (const iy of [0, 1] as const) {
        const c = host.el('rect', { x: (ix ? b.maxX : b.minX) - 6 * px, y: (iy ? b.maxY : b.minY) - 6 * px, width: 12 * px, height: 12 * px, fill: '#fff', stroke: BLUE, 'stroke-width': 2 * px, class: 'pe-skip-corner', cursor: 'move' }, parent) as SVGElement;
        c.dataset.i = `${ix}${iy}`;
      }
  };

  const preview = (parent: Element, r: Rect) => {
    const px = host.px();
    host.el('rect', { x: r.minX, y: r.minY, width: r.maxX - r.minX, height: r.maxY - r.minY, fill: BLUE, 'fill-opacity': 0.14, stroke: BLUE, 'stroke-width': 2.5 * px, 'stroke-dasharray': `${10 * px} ${6 * px}`, 'pointer-events': 'none' }, parent);
    const t = host.el('text', { x: (r.minX + r.maxX) / 2, y: r.minY - 8 * px, 'font-size': 12 * px, 'text-anchor': 'middle', fill: BLUE, stroke: '#fff', 'stroke-width': 3 * px, 'paint-order': 'stroke', 'pointer-events': 'none' }, parent);
    t.textContent = `${mm(r.maxX - r.minX)} × ${mm(r.maxY - r.minY)}`;
  };

  return {
    panel,
    drawSel,
    remove,
    hasSel: () => !!deck(),
    busy: () => !!draft || !!corner,
    cancel() {
      draft = null;
      corner = null;
      placing = null;
    },
    reset() {
      at = null;
      read = null;
      draft = null;
      corner = null;
      placing = null;
    },
    /** 選んだ所を開く（要確認の一覧・テスト用） */
    select(p: Vec2) {
      at = p;
      read = null;
    },
    down(p: Vec2, target: Element): boolean {
      check();
      const c = target.closest?.('.pe-skip-corner') as SVGElement | null;
      const b = c && shapeRect();
      if (c && b) {
        const [ix, iy] = [...c.dataset.i!].map(Number) as [0 | 1, 0 | 1];
        corner = { from: b, ix, iy, cur: b };
        return true;
      }
      draft = { a: p, b: p };
      return true;
    },
    move(p: Vec2, alt: boolean, parent: Element): boolean {
      if (corner) {
        const q = host.grid(p, alt);
        const { from: b, ix, iy } = corner;
        corner.cur = rectOf({ x: ix ? b.minX : b.maxX, y: iy ? b.minY : b.maxY }, q);
        preview(parent, corner.cur);
        return true;
      }
      if (!draft) return false;
      draft.b = p;
      if (Math.hypot(p.x - draft.a.x, p.y - draft.a.y) < 6 * host.px()) return true;
      preview(parent, rectOf(host.grid(draft.a, alt), host.grid(p, alt)));
      host.status('離すと、この範囲を途中の高さの床にします');
      return true;
    },
    up(alt: boolean): boolean {
      if (corner) {
        const { cur, from } = corner;
        corner = null;
        if (cur.maxX - cur.minX >= 600 && cur.maxY - cur.minY >= 600 && JSON.stringify(cur) !== JSON.stringify(from)) {
          if (readMid()) setReadShape(cur);
          else reshape(cur);
        } else host.draw();
        return true;
      }
      if (!draft) return false;
      const { a, b } = draft;
      draft = null;
      host.status('');
      if (Math.hypot(b.x - a.x, b.y - a.y) >= 6 * host.px()) {
        placing = null;
        const r = rectOf(host.grid(a, alt), host.grid(b, alt));
        read = null;
        if (r.maxX - r.minX < 600 || r.maxY - r.minY < 600) {
          toast('600mm 以上の大きさで囲んでください');
          host.draw();
        } else create(r);
        return true;
      }
      // 段を置く
      const d = placing && deck();
      if (d && placing) {
        const step = { x: Math.round(a.x), y: Math.round(a.y), up: placing.up };
        const decks = skipDecks(model());
        const had = skipSteps(model(), decks, d).map((s) => ({ ...s.step, width: Math.round(s.width) }));
        const placed = skipSteps(model(), decks, { ...d, m: { ...d.m, steps: [step] } })[0];
        if (!placed) {
          toast(placing.up ? 'その縁の向こうに、この床より高い床がありません。高い側に接する縁をクリックしてください' : 'その縁の向こうに、この床より低い床がありません。低い側に接する縁をクリックしてください');
          return true;
        }
        placing = null;
        edit((q) => (q.m.steps = [...had, placed.step]));
        return true;
      }
      placing = null;
      // 図面から読んだ途中の床（上の階の図でも、床のある階の図でも選べる）。上に来るものを先に
      const g = host.floor();
      const hit = [below(), g].flatMap((lo) => (lo ? midLevelsOf(lo).filter((m) => pointInPolygon(a, m.polygon)).map((m) => ({ level: lo.level, id: m.id })) : []))[0];
      const r = g.rooms.find((q) => pointInPolygon(a, q.polygon));
      read = hit ?? null;
      at = !hit && r ? { ...(pointInPolygon(r.labelPos, r.polygon) ? r.labelPos : a) } : null;
      host.draw();
      return true;
    },
  };
}

/** 方眼に、スキップフロアの高さ・段・手すり・頭の上を渡る床を描く（どの道具でも見える） */
export function drawSkipMarks(host: Pick<SkipToolHost, 'el'>, floors: Floor[], f: Floor, parent: Element, fs: number): void {
  const mk = skipMarks({ floors }, f);
  if (!mk) return;
  const text = (x: number, y: number, str: string, size: number) => {
    const t = host.el('text', { x, y, 'font-size': size, 'text-anchor': 'middle', fill: INK, 'pointer-events': 'none', stroke: '#fff', 'stroke-width': size * 0.2, 'paint-order': 'stroke' }, parent);
    t.textContent = str;
  };
  for (const d of mk.here) {
    host.el('polygon', { points: d.room.polygon.map((p) => `${p.x},${p.y}`).join(' '), fill: '#dfe6ee', 'fill-opacity': 0.55, stroke: INK, 'stroke-width': 9, 'pointer-events': 'none' }, parent);
    text(d.room.labelPos.x, d.room.labelPos.y + fs * 2.05, skipLabel(d), fs * 0.75);
  }
  for (const d of mk.over) {
    host.el('polygon', { points: d.room.polygon.map((p) => `${p.x},${p.y}`).join(' '), fill: 'none', stroke: INK, 'stroke-width': 9, 'stroke-dasharray': '150 90', 'pointer-events': 'none' }, parent);
    const b = midBox(d.room.polygon);
    text((b.minX + b.maxX) / 2, b.minY + 220, `上部 ${d.room.name} ${skipLabel(d)}`, 150);
  }
  for (const [a, b] of mk.guards) host.el('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: INK, 'stroke-width': 22, 'pointer-events': 'none' }, parent);
  for (const s of mk.steps) {
    const l = stepLines(s);
    for (const [a, b] of [...l.lines, [l.from, l.to] as [Vec2, Vec2]]) host.el('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: INK, 'stroke-width': 8, 'pointer-events': 'none' }, parent);
    host.el('circle', { cx: l.to.x, cy: l.to.y, r: 40, fill: INK, 'pointer-events': 'none' }, parent);
    text(l.at.x, l.at.y + 45, l.text, 130);
  }
}
