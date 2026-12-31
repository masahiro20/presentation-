import './app/styles.css';
import { App } from './app/app';
import { importStep } from './app/steps/importStep';
import { designStep } from './app/steps/designStep';
import { elevationStep } from './app/steps/elevationStep';
import { sunStep } from './app/steps/sunStep';
import { presentStep } from './app/steps/presentStep';
import { estimateSteps } from './app/estimateDoor';
import { FEATURES } from './app/features';
import { state, emit } from './app/state';
import { restoreOffice } from './app/office';
import { parsePdfInBrowser } from './parser/browser';

async function boot() {
  // 使わないステップのコードは読み込まない（コーデは features.ts、見積は estimateDoor.ts のスイッチ）
  const [coord, estimate] = await Promise.all([FEATURES.coordStep ? import('./app/steps/coordStep').then((m) => [m.coordStep]) : [], estimateSteps()]);
  const app = new App(document.getElementById('app')!, [importStep, designStep, ...coord, elevationStep, sunStep, ...estimate, presentStep]);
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
  await app.go(state.model && target ? target : 'import');
  (window as unknown as { __ready: boolean }).__ready = true;
}
boot();
