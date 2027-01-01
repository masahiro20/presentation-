/** 素材の候補 20 点（よく使う順の見立て）。この中から 12 点を選ぶ。hero のあるものが、実寸で作り直したもの（heroList.ts） */
import type { HeroId } from './heroList';
export interface Candidate {
  product: string;
  hero?: HeroId;
  /** 確認用の部屋で貼る所 */
  on: 'floor' | 'wall' | 'outer' | 'door' | 'top';
  /** 候補に入れた理由 */
  why: string;
}
export const CANDIDATES: Candidate[] = [
  { product: 'floor.iemon.clear', hero: 'oak158', on: 'floor', why: '木の床の標準。多くのテイストの既定に近い色' },
  { product: 'floor.prairie.whiteoak', hero: 'oak150', on: 'floor', why: '艶のないオイル仕上げの代表' },
  { product: 'floor.iemon.mocha', hero: 'mocha158', on: 'floor', why: '濃い色の木の床の代表' },
  { product: 'floor.denver', hero: 'denver600', on: 'floor', why: '玄関・土間・水まわりでも使う石目のタイル' },
  { product: 'floor.hirata.qtz', hero: 'qtz598', on: 'floor', why: '明るい石目の床。濃い目地との組み合わせ' },
  { product: 'floor.sangetsu.widemortar', hero: 'wideMortar', on: 'floor', why: '大判のモルタル調。洗面・LDK' },
  { product: 'wall.cloth.white', hero: 'clothWhite', on: 'wall', why: '面積がいちばん大きい。白の見え方が全体を決める' },
  { product: 'aw.mortex.grey', hero: 'mortex', on: 'wall', why: '壁・床・キッチンの塗り仕上げ' },
  { product: 'aw.solido', hero: 'solido600', on: 'wall', why: 'リビングの壁と外壁の一部' },
  { product: 'door.custom.oak', hero: 'oakVeneer', on: 'door', why: '造作・戸・家具の木。木口も作る' },
  { product: 'kitchen.hl.line.white', hero: 'inoxVib', on: 'top', why: 'キッチンの天板' },
  { product: 'ext.jp.mid', hero: 'jolypate', on: 'outer', why: '外壁の標準' },
  { product: 'floor.iemon.latte', on: 'floor', why: '①と同じ板で、色だけ違う' },
  { product: 'floor.prairie.nara', on: 'floor', why: '節のある木の床' },
  { product: 'floor.sangetsu.mortestone', on: 'floor', why: '洗面・トイレの床' },
  { product: 'aw.sugi', on: 'wall', why: '天井・壁の羽目板' },
  { product: 'aw.porters', on: 'wall', why: '刷毛むらのある塗装' },
  { product: 'kitchen.hl.line.mortalight', on: 'top', why: 'キッチンの天板・扉の同色' },
  { product: 'ext.sto.white', on: 'outer', why: '白い外壁' },
  { product: 'acc.solido.black', on: 'outer', why: '外壁の一部の濃い面' },
];
