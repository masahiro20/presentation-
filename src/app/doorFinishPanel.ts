/**
 * 戸の仕上げを選ぶ操作（クロスになじむ戸・木の戸・ガラスの戸・すりガラスの戸）。
 * 3D の「窓・戸」の道具（editTool3d）と、方眼の修正画面（planEditor）の、戸を選んだときのパネルに同じ物を出す。
 *
 * 1 枚ずつ選ぶのに加えて、「この部屋の戸をまとめて」「家じゅうの室内の戸をまとめて」も同じ仕上げにできる
 * （忙しい日に、1 枚ずつ押さなくて済むように）。決まりは core/doorFinish.ts。
 */
import { h, toast } from './dom';
import { state } from './state';
import { exteriorFor, interiorFor, woodTrimOf } from '../coordinate/catalog';
import { DOOR_FINISHES, DOOR_FINISH_HINT, DOOR_FINISH_LABEL, applyDoorFinish, countDoorsToApply, doorLookOf, doorSides, setDoorFinish, takesDoorFinish, type DoorScope } from '../core/doorFinish';
import type { DoorFinish, Floor, Opening } from '../core/types';
import { doorFrameSpec, doorWoodSpec } from '../scene/doorFinish';

/** ボタンに添える小さな色見本（いまのテイストの、その仕上げの色） */
function chip(finish: DoorFinish | null, look: ReturnType<typeof doorLookOf>): HTMLElement {
  const int = interiorFor(state.design);
  const doorColor = state.design.specPatch?.doorColor ?? (state.design.finishes?.door ? 'preset' : undefined);
  const frame = doorFrameSpec(exteriorFor(state.design), int).color;
  const kind = finish ?? look;
  const flat = !doorColor ? int.wall.color : doorColor === 'wood' ? '#b89572' : doorColor === 'preset' ? int.door.color : doorColor;
  const style =
    kind === 'glass'
      ? `background:#eef4f6;border:2px solid ${frame}`
      : kind === 'frosted'
        ? `background:#dfe5e6;border:2px solid ${frame}`
        : `background:${kind === 'wood' ? doorWoodSpec(int, doorColor).color : kind === 'blend' ? int.wall.color : flat};border:1px solid rgba(0,0,0,0.25)`;
  return h('span', { style: `display:inline-block;width:10px;height:14px;margin-right:5px;vertical-align:-2px;box-sizing:border-box;${style}` });
}

const finishName = (f: DoorFinish | null) => (f ? `「${DOOR_FINISH_LABEL[f]}」` : 'おまかせ（テイストの決まり）');

/**
 * 戸を選んだときのパネルに足す部品。室内の開き戸・引戸でなければ空。
 * floors = まとめて変えられる階の一覧（3D は家じゅう。方眼は、元に戻すが階ごとなので、いまの階だけ = allLabel「この階」）。
 * onBefore = 変える直前（元に戻すための記録）、onChange = 変えた後の反映（3D の作り直し・描き直し）
 */
export function doorFinishControls(a: { floors: Floor[]; f: Floor; op: Opening; onChange: () => void; onBefore?: () => void; allLabel?: string }): HTMLElement[] {
  const { floors, f, op } = a;
  if (!takesDoorFinish(f, op)) return [];
  const woodTrim = woodTrimOf(state.design);
  const cur = op.finish ?? null;
  // 「おまかせ」の見本と説明は、仕上げを選ばなかったときの姿（いま選んである仕上げではなく）
  const look = doorLookOf(f, { ...op, finish: undefined }, { woodTrim });
  const set = (v: DoorFinish | null) => {
    if ((op.finish ?? null) === v) return;
    a.onBefore?.();
    setDoorFinish(op, v);
    a.onChange();
  };
  const autoNow = look === 'glass' ? 'この戸は、LDK の入口なのでガラスの戸' : 'この戸は、壁になじむ板の戸';
  const sides = doorSides(f, op);
  const rooms = [sides.plus, sides.minus].filter((r, i, arr): r is NonNullable<typeof r> => !!r && arr.findIndex((x) => x?.id === r.id) === i);
  const bulk = (scope: DoorScope, name: string) => {
    const n = countDoorsToApply(floors, scope, cur);
    if (n < 2) return null;
    return h(
      'button',
      {
        class: 'btn sm',
        title: `${name}の戸を、この戸と同じ ${finishName(cur)} にそろえます`,
        onclick: () => {
          a.onBefore?.();
          const r = applyDoorFinish(floors, scope, cur);
          const whys = [
            r.why.private ? `トイレ・洗面・浴室・収納の戸 ${r.why.private} 枚（中が見えるため）` : '',
            r.why.unit ? `ユニットバスの戸 ${r.why.unit} 枚` : '',
            r.why.outside ? `車庫・外へ出る戸 ${r.why.outside} 枚` : '',
          ].filter(Boolean);
          const kept = whys.length ? `（${whys.join('・')}はそのまま）` : '';
          toast(r.changed ? `${name}の戸 ${r.changed} 枚を ${finishName(cur)} にそろえました${kept}` : `${name}の戸は、もう同じ仕上げです`, 'ok', 4500);
          if (r.changed) a.onChange();
        },
      },
      `${name}の戸 ${n} 枚`,
    );
  };
  const bulkButtons = [...rooms.map((r) => bulk({ kind: 'room', level: f.level, roomId: r.id }, r.name || 'この部屋')), bulk({ kind: 'house' }, a.allLabel ?? '家じゅう')].filter((x): x is HTMLButtonElement => !!x);
  return [
    h('div', { class: 'field-label', style: 'margin-top:8px' }, '戸の仕上げ'),
    h(
      'div',
      { class: 'segmented door-finish' },
      h('button', { class: cur === null ? 'on' : '', title: 'テイストの決まりのまま（壁になじむ板の戸。LDK の入口はガラスの戸）', onclick: () => set(null) }, chip(null, look), 'おまかせ'),
      ...DOOR_FINISHES.map((k) => h('button', { class: cur === k ? 'on' : '', title: DOOR_FINISH_HINT[k], onclick: () => set(k) }, chip(k, look), DOOR_FINISH_LABEL[k])),
    ),
    h('p', { class: 'hint', style: 'margin:4px 0 0' }, cur ? DOOR_FINISH_HINT[cur] : `おまかせ = テイストの決まり（${autoNow}）`),
    ...(bulkButtons.length ? [h('div', { class: 'field-label', style: 'margin-top:8px' }, 'ほかの戸も同じ仕上げに'), h('div', { class: 'btn-row' }, ...bulkButtons)] : []),
  ];
}
