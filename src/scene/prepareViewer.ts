/**
 * 最初の 3D を作る前の下ごしらえ（実写の素材と空の読み込み・材料の絵）を、画面へ返しながら進める。
 *
 * 以前は、パースを開いた瞬間に仮の模様ですべての材料を作り、実写の素材が届くともう一度作り直していた。どちらも画面を止めたまま走り、
 * GPU の無い点検機では開いた直後に 5 秒以上固まっていた（チケット 53）。先に実写を待てば、作るのは 1 回で済む。できあがる絵は同じ。
 * globalThis.__NO_VIEWER_PREP = true で切る（元の動き）。
 */
import { materialList, makeMaterial } from '../styles/textures';
import { photoTexturesSettled, preloadPhotoTextures } from '../styles/photoTextures';
import type { DesignOptions } from '../styles/presets';
import { loadHdri } from './hdri';
import { firstRegistry } from './viewer';

export const viewerPrepOff = () => !!(globalThis as { __NO_VIEWER_PREP?: boolean }).__NO_VIEWER_PREP;

/** 素材・空の読み込みを待つ上限 (ms)。通信が遅いときは、今までどおり仮の模様で先に見せる */
const LOAD_LIMIT = 4000;
/** 続けて使ってよい時間 (ms) */
const BUDGET = 30;

/** 画面へ 1 回返す（ボタン・描画が間に入れる） */
export const breathe = () => new Promise<void>((r) => setTimeout(r, 0));

/** 仕事を 1 つずつ行い、budget を超えるたびに画面へ返す。途中でやめたら false */
export async function inSlices(jobs: (() => void)[], alive: () => boolean, pause: () => Promise<void> = breathe, budget = BUDGET, now = () => performance.now()): Promise<boolean> {
  let t0 = now();
  for (const job of jobs) {
    if (now() - t0 > budget) {
      await pause();
      if (!alive()) return false;
      t0 = now();
    }
    job();
  }
  return alive();
}

export async function prepareViewer(design: DesignOptions, alive: () => boolean): Promise<boolean> {
  await Promise.race([Promise.all([preloadPhotoTextures(), loadHdri(design.timeOfDay).catch(() => null)]), new Promise((r) => setTimeout(r, LOAD_LIMIT))]);
  if (!alive()) return false;
  // 実写がまだなら、材料はどうせ作り直しになる
  if (!photoTexturesSettled()) return true;
  const list = materialList(() => void firstRegistry(design));
  if (!(await inSlices(list.map(([spec, opts]) => () => void makeMaterial(spec, opts)), alive))) return false;
  await breathe();
  return alive();
}
