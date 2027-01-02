/** パースと日照だけのツール（perse.html）。図面シート・見積・資料の画面は、出さず、コードも読み込まない（core/toolMode.ts） */
import { boot } from './app/boot';
import { importStep } from './app/steps/importStep';
import { designStep } from './app/steps/designStep';
import { sunStep } from './app/steps/sunStep';

void boot([importStep, designStep, sunStep]);
