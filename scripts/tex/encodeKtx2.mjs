/**
 * 実写の素材（public/tex/<id>/{diff,nor,rough}.jpg）から、縮めた形式と付属の値を作る。
 *
 *   npm i --no-save ktx2-encoder@0.6.0
 *   node scripts/tex/encodeKtx2.mjs [id …]            … KTX2 を作る（1 素材 1〜3 分。絵を替えたときだけ）
 *   node scripts/tex/encodeKtx2.mjs --values [id …]   … 平均の色（src/styles/photoMeans.json）と見本板用の小さな写真だけを作る
 *
 * 形式は ETC1S（品質 230）。2026-12-31 に比べた結果: UASTC は見た目がよいが 1 枚 1.3MB で JPEG より重い。ETC1S は 1 枚 0.08〜0.3MB で、
 * 元の絵との差は木・塗り壁で PSNR 33〜42dB（芝だけ 28dB。細かい葉の色のばらつきで、離れて見る地面なので採った）。
 * 絵の上下は、three.js の写真の置き方（下の行が先）にそろえて返しておく（縮めた絵は、読むときに返せない）。
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

const T = 'public/tex/';
const args = process.argv.slice(2);
const values = args[0] === '--values';
const picked = args.filter((a) => a !== '--values');
const ids = picked.length ? picked : readdirSync(T, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
const pixels = (file, size) => new Uint8Array(execFileSync('ffmpeg', ['-v', 'error', '-i', file, ...(size ? ['-vf', `scale=${size}:${size}:flags=lanczos`] : []), '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1e8 }));

if (values) {
  const lin = Float64Array.from({ length: 256 }, (_, v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  const file = 'src/styles/photoMeans.json';
  const out = JSON.parse(readFileSync(file, 'utf8'));
  for (const id of ids) {
    const d = pixels(`${T}${id}/diff.jpg`);
    const r = pixels(`${T}${id}/rough.jpg`);
    const mean = [0, 1, 2].map((ch) => {
      let s = 0;
      for (let i = ch; i < d.length; i += 4) s += lin[d[i]];
      return +(s / (d.length / 4)).toFixed(6);
    });
    let s = 0;
    for (let i = 1; i < r.length; i += 4) s += r[i] / 255;
    out[id] = { mean, rough: +(s / (r.length / 4)).toFixed(6) };
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', `${T}${id}/diff.jpg`, '-vf', 'scale=384:384:flags=lanczos', '-c:v', 'libwebp', '-quality', '75', `${T}${id}/chip.webp`]);
  }
  writeFileSync(file, JSON.stringify(out, null, 1) + '\n');
} else {
  const { encodeToKTX2 } = await import('ktx2-encoder');
  for (const id of ids)
    for (const k of ['diff', 'nor', 'rough']) {
      const data = pixels(`${T}${id}/${k}.jpg`, 1024);
      const o = await encodeToKTX2(new Uint8Array([1]), {
        isUASTC: false,
        qualityLevel: 230,
        compressionLevel: 2,
        generateMipmap: true,
        isPerceptual: k === 'diff',
        isSetKTX2SRGBTransferFunc: k === 'diff',
        isNormalMap: k === 'nor',
        isYFlip: true,
        imageDecoder: async () => ({ data, width: 1024, height: 1024 }),
      });
      writeFileSync(`${T}${id}/${k}.ktx2`, o);
      console.log(id, k, `${Math.round(o.length / 1024)}KB`);
    }
}
