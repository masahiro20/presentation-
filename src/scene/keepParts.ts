/**
 * 家を作り直すとき、元になる値が前と同じ部品（家具・外構・街並み）を使い回すための鍵（スイッチ reuseParts。docs/specs/focus-3d）。
 *
 * 鍵は「その部品を作る関数に渡す値の全部」を文字にしたもの。どの値が効くかを選ばない: 選び漏れがあると、
 * 直したのに 3D が古いまま、という見つけにくい不具合になる。鍵を作る時間は 1 件 1〜6 ミリ秒（部品を作る時間は 70〜300 ミリ秒）。
 */
import * as THREE from 'three';
import { MeshBuilder } from './meshBuilder';

/** 点検の道具が入れる切り替え（__NO_… など）も、形に効くので鍵に入れる */
function switches(): string {
  const g = globalThis as unknown as Record<string, unknown>;
  return Object.keys(g)
    .filter((k) => /^__[A-Z]/.test(k) && (typeof g[k] !== 'object' || k === '__READ'))
    .map((k) => `${k}=${JSON.stringify(g[k])}`)
    .join();
}

export function partsKey(parts: unknown[]): string {
  return (
    switches() +
    JSON.stringify(parts, (_, v) => {
      if (v instanceof MeshBuilder) return undefined; // 出来た形（戸の板など）は、鍵の元になった値から決まる
      if (v instanceof Map) return ['Map', ...v];
      if (v instanceof Set) return ['Set', ...v];
      if (typeof v === 'number' && !Number.isFinite(v)) return `数${v}`; // そのままだと null と見分けがつかない
      return v;
    })
  );
}

/** 入れ物から出すだけ（形は捨てない）。使い回さないと決まったら disposeParts で捨てる */
export function takeParts(g: THREE.Group): THREE.Object3D[] {
  const out = [...g.children];
  g.remove(...out);
  return out;
}
