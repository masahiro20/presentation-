import { defineConfig, type Plugin } from 'vite';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';

/**
 * バイナリを配信できない公開先（プレビュー等）向けに、日本語の CMap と標準フォントを
 * base64 テキスト（/pdfjs/b64/<dir>/<file>.txt）としても同梱する
 */
const B64_CMAP = /^(Uni(JIS|Japan)|90|83pv|Add|Adobe-Japan1|EUC|Ext|H\.|V\.|Hankaku|Hiragana|Katakana|NWP|RKSJ|Roman|WP-Symbol)/;
const needsB64 = (dir: string, f: string) => (dir === 'cmaps' ? B64_CMAP.test(f) : dir === 'wasm' ? /\.wasm$/.test(f) : /\.(pfb|ttf)$/.test(f));

/** pdf.js の CMap（日本語フォント用）と標準フォントを /pdfjs/ 以下で配信・同梱する */
function pdfjsAssets(): Plugin {
  const root = path.resolve('node_modules/pdfjs-dist');
  // wasm: スキャン図面の JBIG2・JPEG2000 画像のデコーダ
  const dirs = ['cmaps', 'standard_fonts', 'wasm'];
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const b = req.url && /^\/pdfjs\/b64\/(cmaps|standard_fonts|wasm)\/([^?]+)\.txt/.exec(req.url);
        if (b) {
          const file = path.join(root, b[1], decodeURIComponent(b[2]));
          if (!existsSync(file)) return next();
          res.setHeader('Content-Type', 'text/plain');
          res.end(readFileSync(file).toString('base64'));
          return;
        }
        const m = req.url && /^\/pdfjs\/(cmaps|standard_fonts|wasm)\/([^?]+)/.exec(req.url);
        if (!m) return next();
        const file = path.join(root, m[1], decodeURIComponent(m[2]));
        if (!existsSync(file)) return next();
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : file.endsWith('.js') ? 'text/javascript' : 'application/octet-stream');
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      for (const d of dirs) {
        const dir = path.join(root, d);
        for (const f of readdirSync(dir)) {
          const p = path.join(dir, f);
          if (!statSync(p).isFile()) continue;
          this.emitFile({ type: 'asset', fileName: `pdfjs/${d}/${f}`, source: readFileSync(p) });
          if (needsB64(d, f)) this.emitFile({ type: 'asset', fileName: `pdfjs/b64/${d}/${f}.txt`, source: readFileSync(p).toString('base64') });
        }
      }
      // HDRI・3D モデルも、配信できる形式（base64 テキスト・JSON）の写しを同梱する（.hdr・.bin・.gltf を配信しない環境向け）
      const pub = path.resolve(__dirname, 'public');
      const hdri = path.join(pub, 'hdri');
      if (existsSync(hdri))
        for (const f of readdirSync(hdri))
          if (f.endsWith('.hdr')) this.emitFile({ type: 'asset', fileName: `hdri/${f}.txt`, source: readFileSync(path.join(hdri, f)).toString('base64') });
      // サンプルの 3D データ（.3ds）も base64 テキストの写しを同梱する
      const samples = path.join(pub, 'samples');
      if (existsSync(samples))
        for (const f of readdirSync(samples))
          if (/\.(3ds|obj|stl|glb|fbx)$/i.test(f)) this.emitFile({ type: 'asset', fileName: `samples/${f}.txt`, source: readFileSync(path.join(samples, f)).toString('base64') });
      const models = path.join(pub, 'models');
      if (existsSync(models))
        for (const id of readdirSync(models)) {
          const dir = path.join(models, id);
          if (!statSync(dir).isDirectory()) continue;
          for (const f of readdirSync(dir)) {
            if (f.endsWith('.bin')) this.emitFile({ type: 'asset', fileName: `models/${id}/${f}.txt`, source: readFileSync(path.join(dir, f)).toString('base64') });
            if (f.endsWith('.gltf')) this.emitFile({ type: 'asset', fileName: `models/${id}/${f}.json`, source: readFileSync(path.join(dir, f)) });
          }
        }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [pdfjsAssets()],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
    // 入口は 2 つ: 間取りプレゼン（index.html）と、3D データ読み込みの日照シミュレーション（sun.html）
    rollupOptions: { input: { main: path.resolve(__dirname, 'index.html'), perse: path.resolve(__dirname, 'perse.html'), sun: path.resolve(__dirname, 'sun.html'), view: path.resolve(__dirname, 'view.html'), render: path.resolve(__dirname, 'render.html'), prompts: path.resolve(__dirname, 'prompts.html'), materials: path.resolve(__dirname, 'materials.html') } },
  },
  worker: { format: 'es' },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 60000,
  },
} as any);
