/** 画面の立ち上げ（index.html と perse.html で共通） */
import './styles.css';
import { App, type Step } from './app';
import { state, emit } from './state';
import { restoreOffice } from './office';
import { parsePdfInBrowser } from '../parser/browser';

export async function boot(steps: Step[]) {
  const app = new App(document.getElementById('app')!, steps);
  (window as unknown as { app: App }).app = app;
  restoreOffice();
  const params = new URLSearchParams(location.search);
  const sample = params.get('sample');
  if (sample) {
    const buf = new Uint8Array(await (await fetch(`./samples/${sample}`)).arrayBuffer());
    state.model = await parsePdfInBrowser(buf, { name: 'サンプル邸' });
    state.pdfName = 'サンプル邸';
    emit('model');
  }
  const target = location.hash.slice(1);
  await app.go(state.model && app.steps.some((s) => s.id === target) ? target : 'import');
  (window as unknown as { __ready: boolean }).__ready = true;
}
