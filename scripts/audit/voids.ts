/**
 * 吹抜・階段まわりの崩れ（突き抜け・浮き・懐の開き・手すりの途切れ）を、保存したモデルから数える。ブラウザは要らない（1 邸 数秒）。
 *   npx tsx scripts/audit/voids.ts <shoot.mjs の出力フォルダ（〜.model.json）…>
 *   ONLY=a,b で絞る。V=1 で 1 か所ずつ出す。突き抜けか浮きが 1 つでもあれば終了コード 1
 * 数え方は src/scene/voidCheck.ts。位置は図面座標 mm（x, y, 高さ）
 */
import * as THREE from 'three';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { buildBuilding } from '../../src/scene/building';
import { buildFurniture } from '../../src/scene/furniture';
import { checkVoids, type VoidIssue } from '../../src/scene/voidCheck';
import { DEFAULT_DESIGN, exteriorById } from '../../src/styles/presets';
import { resolveSpec } from '../../src/styles/spec';

const only = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const mat = () => new THREE.MeshBasicMaterial();
const total: Record<string, number> = {};
for (const dir of process.argv.slice(2))
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.model.json')).sort()) {
    const id = f.replace('.model.json', '');
    if (only && !only.has(id)) continue;
    const model = JSON.parse(readFileSync(path.join(dir, f), 'utf8'));
    const fur = buildFurniture(model).mb.build(mat, { name: 'furniture' });
    const { mb } = buildBuilding(model, { exterior: exteriorById(DEFAULT_DESIGN.exteriorId), spec: resolveSpec(DEFAULT_DESIGN.specId, undefined) });
    const bld = mb.build(mat, { name: 'building' });
    let tris = 0;
    for (const g of [bld, fur]) g.traverse((o) => (o as THREE.Mesh).isMesh && (tris += (o as THREE.Mesh).geometry.getAttribute('position').count / 3));
    const issues = checkVoids(model, bld, fur);
    const n = (k: VoidIssue['kind']) => issues.filter((x) => x.kind === k);
    const m = (k: VoidIssue['kind']) => (n(k).reduce((s, x) => s + x.n, 0) / 1000).toFixed(1);
    console.log(`${id}: 突き抜け ${n('pierce').length}・浮き ${n('float').length}・懐の開き ${n('plenum').length}（${m('plenum')} m）・手すりの途切れ ${n('rail').length}（${m('rail')} m）／三角形 ${tris}`);
    for (const x of issues) total[x.kind] = (total[x.kind] ?? 0) + 1;
    if (process.env.V) for (const x of issues) console.log('  ', x.kind, `${x.level}F`, x.at.join(','), x.what, x.n);
  }
console.log('合計', JSON.stringify(total));
if (total.pierce || total.float) process.exitCode = 1;
