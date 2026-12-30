/**
 * 設計ソフトの 3D データ（3DS）だけから、床・天井・窓・屋根の高さを測って並べる。
 * 平面図に高さが書かれていないときの標準の寸法を決めるための統計（お客様のデータはリポジトリに入れない）。
 *   npx tsx scripts/audit/houseHeights.ts <3ds…>
 */
import { truthSoup, type Soup } from './shape3d';
import { glassPanels } from '../../src/parser/heightsFrom3d';

const flat = (ss: Soup[]) => {
  const m = new Map<number, number>();
  const slope = new Map<string, number>();
  for (const s of ss) for (let i = 0; i + 8 < s.pos.length; i += 9) {
    const p = s.pos;
    const ux = p[i + 3] - p[i], uy = p[i + 4] - p[i + 1], uz = p[i + 5] - p[i + 2], vx = p[i + 6] - p[i], vy = p[i + 7] - p[i + 1], vz = p[i + 8] - p[i + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, l = Math.hypot(nx, ny, nz);
    if (l < 1e-9) continue;
    if (Math.abs(ny) / l > 0.9999) { const k = Math.round(p[i + 1] * 100) * 10; m.set(k, (m.get(k) ?? 0) + l / 2); }
    else if (Math.abs(ny) / l > 0.6 && Math.max(p[i + 1], p[i + 4], p[i + 7]) > 2.5) { const k = `${((Math.hypot(nx, nz) / Math.abs(ny)) * 10).toFixed(1)}寸/${Math.round((Math.atan2(nz * Math.sign(ny), nx * Math.sign(ny)) * 180) / Math.PI)}°`; slope.set(k, (slope.get(k) ?? 0) + l / 2); }
  }
  return { m, slope };
};
for (const f of process.argv.slice(2)) {
  const ss = await truthSoup(f);
  const { m, slope } = flat(ss);
  let top = -9;
  for (const s of ss) for (let i = 1; i < s.pos.length; i += 3) top = Math.max(top, s.pos[i]);
  const big = [...m].filter(([k, a]) => k > 100 && a > 12).sort((a, b) => a[0] - b[0]);
  console.log('==', f.split('/').pop(), '最高', Math.round(top * 1000));
  console.log('  水平面', big.map(([k, a]) => `${k}:${Math.round(a)}`).join(' '));
  console.log('  傾き', [...slope].filter(([, a]) => a > 6).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([k, a]) => `${k}:${Math.round(a)}㎡`).join(' '));
  const gl = ss.filter((s) => s.glass);
  const all = new Float32Array(gl.reduce((n, s) => n + s.pos.length, 0));
  let o = 0;
  for (const s of gl) { all.set(s.pos, o); o += s.pos.length; }
  const g = new Map<string, number>();
  for (const w of glassPanels(all)) { const k = `${Math.round(w.yMin * 100) * 10}-${Math.round(w.yMax * 100) * 10}(幅${Math.round(w.width * 20) * 50})`; g.set(k, (g.get(k) ?? 0) + 1); }
  console.log('  ガラス', [...g].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}x${n}`).join(' '));
}
