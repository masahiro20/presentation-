/**
 * 3D の「窓・戸」の道具: 庭・中庭に立つ独立壁（両側とも外の壁）の窓の「ガラス入り／素通し」の選択。
 * 決まりは core/gardenWall.ts。どちらも日が通る（ガラスは影を落とさず、枠は影を落とす）
 */
import { h } from './dom';
import type { Opening } from '../core/types';
import { gardenOpeningGlazed, setGardenOpeningGlazed } from '../core/gardenWall';

/** 独立壁の窓・開口の欄。change = 変更を反映する（3D の作り直しと保存） */
export function gardenGlazingFields(op: Opening, change: (fn: () => void) => void): HTMLElement[] {
  const glazed = gardenOpeningGlazed(op);
  return [
    h('div', { class: 'field-label' }, '外の壁の窓'),
    h(
      'div',
      { class: 'segmented' },
      h('button', { class: glazed ? 'on' : '', title: '壁にガラスの窓（FIX）をはめます。日はガラスを通って向こう側に落ちます', onclick: () => change(() => setGardenOpeningGlazed(op, true)) }, 'ガラス入り'),
      h('button', { class: !glazed ? 'on' : '', title: 'ガラスの無い穴にします（風も光も通る）', onclick: () => change(() => setGardenOpeningGlazed(op, false)) }, '素通し'),
    ),
    h('p', { class: 'hint', style: 'margin:2px 0 6px' }, '家の外に立つ壁です。どちらも日が通り、日照の画面で向こう側の地面・中庭に日が落ちます（枠と壁は影を落とします）。'),
  ];
}

/** 独立壁の窓の説明文: 部屋と部屋の間の窓ではないので「室内窓」とは呼ばない */
export function gardenSummary(text: string): string {
  return text.replace('室内窓', '外の壁の窓');
}
