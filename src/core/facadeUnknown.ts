/** 立面図から読んだ外壁の張り分け・縦格子（parser/elevationFinish.ts）のうち、図面だけでは決まらない所を「要確認」に出す */
import type { BuildingModel } from './types';
import type { UnknownItem } from './readiness';

const KIND = { unknown: '', metal: '金属の板', plaster: '塗り壁', wood: '木の板', tile: 'タイル・石', solido: 'セメント板', siding: 'サイディング' } as const;

export function facadeUnknowns(model: BuildingModel): UnknownItem[] {
  if ((globalThis as { __NO_FACADE_ZONES?: boolean }).__NO_FACADE_ZONES) return [];
  const zones = model.facade?.zones ?? [];
  const lattices = (model.facade?.lattices ?? []).filter((l) => l.face != null);
  if (!zones.length && !lattices.length) return [];
  const value: string[] = [];
  const why: string[] = [];
  let confidence = 0.6;
  if (zones.length) {
    const by = new Map<string, { area: number; name: string }>();
    for (const z of zones) {
      const k = `${z.mark ?? ''}${z.kind}${z.text ?? ''}`;
      const e = by.get(k) ?? { area: 0, name: z.kind === 'unknown' ? '素材は図面に無い' : `${z.mark ? `外壁${z.mark} ` : ''}${KIND[z.kind]}${z.color ? `・${z.color}` : ''}` };
      e.area += z.area;
      by.set(k, e);
    }
    value.push(`仕上げの違う範囲 約 ${zones.reduce((s, z) => s + z.area, 0).toFixed(1)}㎡（${[...by.values()].map((e) => e.name).join('／')}）`);
    why.push('範囲は立面図の斜線・横張りの線のとおり（面積は窓を含む目安）');
    if (zones.some((z) => z.kind === 'unknown')) {
      why.push('素材の名前が図面に無い範囲は、外壁の色から少しだけ離した色で見分けられるようにしている');
      confidence = 0.4;
    }
    why.push('見積の外壁は 1 種類のまま（張り分けの数量は入っていない）');
  }
  for (const l of lattices) {
    value.push(`縦格子 桟 ${l.count} 本（高さ ${((l.z1 - l.z0) / 1000).toFixed(1)}m）`);
    why.push('縦格子の位置・高さ・本数は立面図のとおり、奥行と素材は推定');
    confidence = Math.min(confidence, 0.5);
  }
  return [
    {
      key: 'facadeZones',
      label: lattices.length ? (zones.length ? '外壁の張り分け・縦格子' : '外の縦格子') : '外壁の張り分け',
      value: value.join('・'),
      basis: [...new Set(why)].join('。'),
      confidence,
      impact: 'mid',
      affects: '外観の見え方・外壁の見積',
      howToFix: '仕様書・外部仕上表で素材と範囲を確かめる。素材はコーディネートの「アクセント外壁」で選ぶと、その範囲に出る。壁ごとに変えるときは 3D で壁を選んで「アクセント」「通常」を押す',
    },
  ];
}
