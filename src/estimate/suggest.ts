/**
 * この間取りで検討するオプションの提案: 読み取った間取り（ガレージ・吹抜・和室・2 階の水まわり・バルコニー…）から、
 * 価格表の任意の行（optional）や「任意のもの」のスイッチのうち関係しそうなものを理由つきで挙げる。
 * 入れる／入れないは設計士が決める（ここでは金額に入れない）。単価が目安の行はその旨を desc に書いてある。
 */
import { DOOR_FINISH_LABEL, doorFinishCounts } from '../core/doorFinish';
import { midTakeoff } from '../core/midGeometry';
import { skipTakeoff } from '../core/skipFloor';
import type { BuildingModel } from '../core/types';
import { excludedFromFloorArea, isSeparateGarage } from '../core/types';
import { highCeilingBasis } from '../core/ceilingHeight';
import { RC_GROUP, type Areas } from './areas';
import { rcVolume } from './basementRc';
import { newChoice, type EstimateChoice } from './calc';

export interface OptionSuggestion {
  /** 価格表の行 id（数量を入れる）か、Areas のスイッチ（flag） */
  lineId?: string;
  flag?: keyof Areas;
  qty?: number;
  label: string;
  reason: string;
  /** すでに入っている（数量 > 0 かスイッチ ON） */
  applied: boolean;
  /** 価格表に行が無く、自動でも計上していない（「追加・増減」で別途入れる） */
  separate?: boolean;
  /** separate のとき、お客様の書類に「別途お見積り」として書く言葉（社内だけに出すものは無し） */
  customer?: string;
}

/** 御見積書・資料に添える但し書き（予算組・別途のもの）。当てはまるものが無い家は空 */
export function estimateNotes(model: BuildingModel, a: Areas): string[] {
  const out: string[] = [];
  if (a.rcArea != null) out.push('地下（RC造）の躯体・深基礎・防水・掘削・山留めは予算組です。地盤調査・構造計算・専門業者の見積で確定します。');
  const sep = suggestOptions(model, a, newChoice(a.grade, a)).flatMap((s) => (s.separate && s.customer ? [s.customer] : []));
  if (sep.length) out.push(`${sep.join('、')}は含まれていません。別途お見積りします。`);
  return out;
}

/** パース（3D）で、外の天井（玄関の庇の裏・ポーチの天井）を木の板で描く家か: 玄関の戸・ポーチの区画・手で足した庇のどれかがある */
export function woodSoffitDrawn(model: BuildingModel): boolean {
  return !!model.canopies?.length || model.floors.some((f) => f.openings.some((o) => o.kind === 'entrance') || f.rooms.some((r) => r.type === 'porch'));
}

export function suggestOptions(model: BuildingModel, a: Areas, choice: EstimateChoice): OptionSuggestion[] {
  const out: OptionSuggestion[] = [];
  const qtyOf = (id: string) => choice.qty[id] ?? 0;
  const flagOn = (k: keyof Areas) => a[k] === true;
  const line = (lineId: string, qty: number, label: string, reason: string) => out.push({ lineId, qty, label, reason, applied: qtyOf(lineId) > 0 });
  const flag = (k: keyof Areas, label: string, reason: string) => out.push({ flag: k, label, reason, applied: flagOn(k) });

  const floors = model.floors;
  const garages = floors.flatMap((f) => f.rooms.filter((r) => r.type === 'garage' && !isSeparateGarage(r)));
  const shutters = floors.flatMap((f) => f.openings.filter((o) => o.kind === 'shutter'));
  if (garages.length) {
    const wide = shutters.filter((o) => o.t1 - o.t0 >= 4200).length;
    const single = shutters.length - wide;
    if (wide) line('sash.shutterElec2', wide, `電動シャッター（2 台一体） ${wide} 台`, 'ビルトインガレージの 2 台一体の口（幅 4.2m 以上）');
    if (single) line('sash.shutterElec1', single, `電動シャッター（1 台） ${single} 台`, 'ビルトインガレージの口');
    if (!shutters.length) line('sash.shutterElec1', 1, '電動シャッター 1 台', 'ビルトインガレージがあるのにシャッターが読めていません（方眼で置くと数が合います）');
    flag('evOutlet', 'EV コンセント', 'ガレージに充電用の 200V コンセント');
  }
  const voids = a.voidArea;
  if (voids > 0) out.push({ label: `吹抜 ${voids.toFixed(1)}㎡`, reason: '吹抜の足場（内部足場）は施工面積から自動で計上済み。手摺（St 手摺）を検討', applied: true });
  if (voids > 0) line('ib.handrail', Math.max(2, Math.round(Math.sqrt(voids) * 2)), `St 手摺 ${Math.max(2, Math.round(Math.sqrt(voids) * 2))} m`, '吹抜・階段まわりの鉄骨手摺');
  const mid = midTakeoff(model);
  if (mid) {
    const has = `縁の St 手摺 ${mid.guard.toFixed(1)} m と床仕上げは計上済み。床組は、${a.midVoid ? `吹抜の中の ${a.midVoid.toFixed(1)}㎡ に大工手間（施工面積の坪単価）を入れ、構造材はプレカット（施工面積）に入っています` : '延床・施工面積に数えている階段まわりの中なので、プレカットと大工手間に入っています'}`;
    out.push({ label: `途中の高さの床 ${mid.area.toFixed(1)}㎡`, reason: `階と階の間にある床（中間のホール・スキップフロア）。${has}`, applied: true });
    if (mid.side > 0) out.push({ label: `途中の床の側面の壁 ${mid.side.toFixed(1)}㎡`, reason: '床の側面をふさぐ室内の壁。価格表に、壁 1㎡ あたりの造作（下地・ボード）の単価がありません。「追加・増減」で別途計上してください', applied: false, separate: true, customer: '途中の高さの床の側面の壁' });
  }
  const skip = skipTakeoff(model);
  if (skip) {
    out.push({ label: `スキップフロア ${skip.count} か所 ${skip.area.toFixed(1)}㎡`, reason: `床の高さが途中にある部屋。部屋の面積・床仕上げはふだんの部屋と同じに数えています（二重には数えません）。${skip.guard > 0 ? `縁の St 手摺 ${skip.guard.toFixed(1)} m も計上済み` : '縁の St 手摺はありません'}`, applied: true });
    const parts = [skip.risers ? `上り下りの段 ${skip.steps} 組・${skip.risers} 段（段数は高低差からの推定）` : '', skip.half ? `縁の腰壁 ${skip.half.toFixed(1)} m` : '', '床組・側面の壁・まわりの壁の高さの変更'].filter(Boolean);
    out.push({ label: `スキップフロアの造作`, reason: `${parts.join('、')}。価格表に単価が無いので、金額に入っていません。「追加・増減」で別途計上してください`, applied: false, separate: true, customer: 'スキップフロアの段・床組などの造作' });
  }
  // 地下（RC 造）
  if (a.rcArea != null) {
    out.push({ label: `地下（RC造） 躯体 ${rcVolume(a).toFixed(1)}㎥`, reason: `基礎工事に予算組で計上済み。深基礎 ${(a.rcDeepLen ?? 0).toFixed(1)} m・山留め ${(a.rcShoreLen ?? 0).toFixed(1)} m・掘削の深さ ${(a.rcDigDepth ?? 0).toFixed(2)} m は推定です。数量の「${RC_GROUP}」の欄で直せます`, applied: true });
    const lived = floors.filter((f) => f.level < 1).flatMap((f) => f.rooms.filter((r) => !excludedFromFloorArea(r.type) && !['stairs', 'entrance', 'hall', 'storage', 'closet'].includes(r.type)));
    if (lived.length) out.push({ label: `地下の居室 ${[...new Set(lived.map((r) => r.name))].slice(0, 4).join('・')}`, reason: 'RC の壁の内側の断熱・下地の壁は入っていません（内装・大工手間は延床坪で入っています）。「追加・増減」で別途計上してください', applied: false, separate: true, customer: '地下の居室の断熱・下地の壁' });
    if (floors.some((f) => f.level < 0)) out.push({ label: '地下 2 階より下', reason: 'RC の数量は地下 1 階だけを拾っています。地下 2 階より下の躯体・掘削は入っていません。「追加・増減」で別途計上してください', applied: false, separate: true, customer: '地下 2 階より下の躯体・掘削' });
  }
  // 戸ごとに選んだ仕上げ: クロスになじむ戸だけ価格表に単価がある（建具クロス張り）。ほかは建具 1 枚の単価のままで、差額の単価が無い
  const fin = doorFinishCounts(floors);
  if (fin.blend) out.push({ label: `${DOOR_FINISH_LABEL.blend} ${fin.blend} 枚`, reason: `内装工事の「建具クロス張り」に ${a.doorCloth} ヵ所を計上済み`, applied: a.doorCloth > 0 });
  for (const k of ['wood', 'glass', 'frosted'] as const)
    if (fin[k]) out.push({ label: `${DOOR_FINISH_LABEL[k]} ${fin[k]} 枚`, reason: '建具の数には入っていますが、金額は標準の戸と同じです。この仕上げの単価が価格表に無いので、差額は別途（要見積）です。「追加・増減」で計上してください', applied: false, separate: true, customer: `${DOOR_FINISH_LABEL[k]} ${fin[k]} 枚の仕上げの差額` });
  // 高天井（H2500 からの差）は拾い（Areas.highCeil）で自動計上
  const high = floors.filter((f) => f.level >= 1 || a.rcArea == null).flatMap((f) => f.rooms.filter((r) => highCeilingBasis(f, r) > 2500 && r.type !== 'void'));
  if (a.highCeil > 0) out.push({ label: `高天井 ${a.highCeil.toFixed(1)}㎥`, reason: `天井高 2,500 を超える部屋（${[...new Set(high.map((r) => r.name))].slice(0, 4).join('・')}）の高天井変更費は自動で計上済み（H2500 からの差）`, applied: true });
  if (a.elevator) out.push({ label: '家庭用エレベーター', reason: '図面に EV の区画があるので設備工事に概算で計上済み（メーカー見積で確定）', applied: true });
  if (a.tatami1 > 0) out.push({ label: `畳 ${a.tatami1} 枚`, reason: '和室の畳は自動で計上済み', applied: true });
  if (a.wet2f !== 'none') flag('handwash', 'トイレ手洗いカウンター', `2 階に水まわり（${a.wet2f === 'ldk' ? '2 階リビング' : 'トイレ・洗面'}）。2 階トイレの手洗いを検討`);
  if (a.balconyArea > 0) flag('balconyTile', 'バルコニータイル', `バルコニー ${a.balconyArea.toFixed(1)}㎡（防水は自動計上。タイル仕上げは任意）`);
  if (a.toilets >= 2) out.push({ label: `トイレ ${a.toilets} か所`, reason: '便器・給排水は自動で計上済み', applied: true });
  if (floors.some((f) => f.rooms.some((r) => /ランドリー|洗濯|脱衣/.test(r.name)))) flag('slopSink', 'スロップシンク', 'ランドリー・脱衣室がある（つけ置き洗い）');
  if (floors.some((f) => f.rooms.some((r) => /ランドリー|洗濯|脱衣|ファミクロ|ファミリークローゼット/.test(r.name)))) flag('kanta', '幹太くん引き込み', 'ランドリーがある（ガス衣類乾燥機の引き込みだけ先行）');
  if (floors.some((f) => f.openings.filter((o) => o.kind === 'entrance').length)) flag('pocketKey', '玄関ポケットキー', '玄関ドアあり（電気錠は電源直結）');
  // パース（3D）は、玄関の庇の裏・ポーチの天井を木の板で描く（軒の出が 600 以上の家は軒天も）。見積の既定は軒天ボードなので、
  // 絵と金額が食い違う。入れる・入れないは設計士が決める（ここでは金額に入れない）
  if (woodSoffitDrawn(model)) flag('soffitWood', '木板軒天', 'パースでは、玄関の庇の裏・ポーチの天井（軒の出が 600 以上の家は軒天も）を木の板で描いています。見積は軒天ボードのままです。絵のとおり木の板にするなら入れてください（入れると、軒天の面積ぜんぶを木板で計上します）');
  if (a.totalArea >= 130) out.push({ label: '浄化槽 7 人槽', reason: `延床 ${a.totalArea.toFixed(0)}㎡（130㎡ 以上は 7 人槽）。下水道が無い敷地なら必要`, applied: flagOn('septic') });
  else flag('septic', '浄化槽 5 人槽', '下水道が無い敷地なら必要');
  // 室内窓（部屋と部屋の間の FIX のガラス）: 建具の数にもサッシの概算にも入らないので、別途の計上を促す
  const interiorWins = floors.flatMap((f) => f.openings.filter((o) => o.kind === 'window' && o.interior));
  if (interiorWins.length) {
    const widths = interiorWins.map((o) => `W${Math.round(o.t1 - o.t0).toLocaleString()}`);
    out.push({ label: `室内窓 ${interiorWins.length} か所`, reason: `部屋と部屋の間のガラス（FIX。${widths.slice(0, 4).join('・')}${widths.length > 4 ? ' ほか' : ''}）。室内建具の数・サッシの概算には入っていません。「追加・増減」で別途計上してください`, applied: false, separate: true });
  }
  const storeys = a.rcArea != null ? floors.filter((f) => f.level >= 1).length : floors.length;
  if (a.rcArea != null && storeys < 3) flag('structCalc', '構造計算（地下 RC ＋ 木造）', '地下が RC 造で上が木造の混構造です。構造計算の範囲と費用を構造の担当に確かめてください');
  if (storeys >= 3) out.push({ label: '3 階建て: 構造計算（許容応力度）', reason: '3 階建ては構造計算が必須', applied: flagOn('structCalc') });
  if (storeys >= 3 && !flagOn('structCalc')) flag('structCalc', '許容応力度計算', '3 階建て');
  return out;
}
