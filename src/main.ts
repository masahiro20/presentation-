import { boot } from './app/boot';
import { importStep } from './app/steps/importStep';
import { designStep } from './app/steps/designStep';
import { elevationStep } from './app/steps/elevationStep';
import { sunStep } from './app/steps/sunStep';
import { presentStep } from './app/steps/presentStep';
import { estimateSteps } from './app/estimateDoor';
import { FEATURES } from './app/features';

async function start() {
  // 使わないステップのコードは読み込まない（コーデは features.ts、見積は estimateDoor.ts のスイッチ）
  const [coord, estimate] = await Promise.all([FEATURES.coordStep ? import('./app/steps/coordStep').then((m) => [m.coordStep]) : [], estimateSteps()]);
  await boot([importStep, designStep, ...coord, elevationStep, sunStep, ...estimate, presentStep]);
}
start();
