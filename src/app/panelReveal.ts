/**
 * 方眼で物を選ぶと右に浮くパネルが縦に伸びて、図の右寄りにある物（屋根の角のつまみ）を隠す。
 * 隠れる分だけ図を左へ送る量（画面の px）。左が切れるほどは送らない。
 * globalThis.__NO_PANEL_REVEAL = true で送らない
 */
export function panelRevealShift(target: { left: number; right: number }, view: { left: number; right: number }, panel: { left: number; right: number } | null, margin = 16): number {
  if ((globalThis as { __NO_PANEL_REVEAL?: boolean }).__NO_PANEL_REVEAL || !panel) return 0;
  // 画面の外にある物・パネルが図に重なっていない（横に並んでいる）ときは動かさない
  if (target.left > view.right || target.right < view.left || panel.left >= view.right || panel.right <= view.left) return 0;
  const over = target.right + margin - panel.left;
  const room = target.left - margin - view.left;
  return Math.max(0, Math.min(over, room));
}

/**
 * カーソルに付いてくる下絵（これから置く柱・壁・家具の形）の層は、クリックを受けない。
 * 受けると、すでにある柱の上にカーソルを置いた時点で下絵が上にかぶさり、柱を選べない（Delete でも消せない）。
 * globalThis.__NO_PREVIEW_PASS = true で元のまま
 */
export function passThrough(layer: Pick<Element, 'setAttribute'>): void {
  if ((globalThis as { __NO_PREVIEW_PASS?: boolean }).__NO_PREVIEW_PASS) return;
  layer.setAttribute('pointer-events', 'none');
}
