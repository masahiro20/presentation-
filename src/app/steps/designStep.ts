import * as THREE from 'three';
import { floorName } from '../../core/basement';
import { focusChips, focusNotes, onDesignFromFocus, onFocusChange, openFocusDialog } from '../focusNotes';
import { FINISH_CATEGORIES } from '../../coordinate/catalog';
import { heroPanel } from '../heroPanel';
import { lightPanel } from '../lightPanel';
import { materialPicker } from '../materialPicker';

/** テイストを変えたとき、その部位のコーディネートの選択を既定に戻す */
function clearFinishes(part: '外部' | '内部'): Record<string, string> | undefined {
  const f = { ...(state.design.finishes ?? {}) };
  for (const c of FINISH_CATEGORIES) if (c.part === part) delete f[c.id];
  return Object.keys(f).length ? f : undefined;
}
import { h, clear, toast, progressModal, section, segmented, modal, download } from '../dom';
import { FEATURES } from '../features';
import { state, uid, emit, type GalleryItem } from '../state';
import type { Step, StepCtx } from '../app';
import { afterPaint, type AfterPaint } from '../afterPaint';
import { EXTERIOR_STYLES, INTERIOR_STYLES, MAIN_EXTERIOR_IDS, MAIN_INTERIOR_IDS, exteriorById, type DesignOptions, type RoofType, type TimeOfDay } from '../../styles/presets';
import { BUILDER_SPECS, resolveSpec, VOID_GUARD_SPECS, type VoidGuardSpec } from '../../styles/spec';
import type { Shot } from '../../scene/shots';
import { exportCuts } from '../cuts';
import { listRefs, addRef, deleteRef, REF_KIND_LABEL, type RefKind } from '../styleRefs';
import { importFinishedImages, importFinishedVideos } from '../finishImport';
import { aiFinishSection } from '../aiFinishPanel';
import { showsDeck, showsVideo } from '../estimateDoor';
import { startCinema } from '../cinema';
import { progress, reconcileDecided } from '../../coordinate/decisions';
import { harmonyCheck } from '../../coordinate/harmony';
import { renderPromptLibrary } from '../promptLibrary';
import { exportRoomPanoramas, exportPanoramaHere } from '../panoramaExport';

function styleCard(s: { id: string; name: string; catch: string; swatch: string[] }, on: boolean, onClick: () => void) {
  return h(
    'button',
    {
      class: `style-card ${on ? 'on' : ''}`,
      onclick: (e: Event) => {
        // 押した印を先に付ける（3D の作り直しは、その後）
        const me = e.currentTarget as HTMLElement;
        for (const c of me.closest('.panel-section')?.querySelectorAll('.style-card') ?? []) c.classList.toggle('on', c === me);
        onClick();
      },
      title: s.catch,
    },
    h('div', { class: 'sw' }, s.swatch.map((c) => h('span', { style: `background:${c}` }))),
    h('div', { class: 'nm' }, s.name),
    h('div', { class: 'ct' }, s.catch),
  );
}

export function currentShots(ctx: StepCtx): Shot[] {
  const el = ctx.app.viewerHost;
  return ctx.app.viewer.shots(el.clientWidth / Math.max(1, el.clientHeight));
}

/** サイドパネルで開いているタブ（作り直しても保つ） */
let designTab = 'taste';
/** まだ 3D に渡していないデザインの変更（この画面を離れるときに渡し切る） */
let applyDesign: AfterPaint | null = null;
/** 下書きのサムネイルの作成を止める（この画面を離れたとき） */
let stopThumbs: (() => void) | null = null;

export const designStep: Step = {
  id: 'design',
  usesShots: true,
  label: '外観・内観パース',
  short: 'パース',
  needsModel: true,
  uses3d: true,
  mount(ctx) {
    const v = ctx.app.viewer;
    v.setCutaway(null);
    // 想定の街並み（両隣・裏・向かいの家並み）は最初から出す: 外観を立ち上げたときに、周りの様子が想像できるように。「街並み」で消せる
    v.setTownVisible(!(v.userData as { townOff?: boolean }).townOff);
    ctx.app.viewer.groups.context.visible = false;
    let shots = currentShots(ctx);
    let active: Shot | null = null;
    if (!v.userData.shownDesign) {
      v.userData.shownDesign = true;
      const first = shots.find((s) => s.id === 'ext-front');
      if (first) {
        v.applyShot(first);
        active = first;
        // 図面から建物が立ち上がる演出
        window.setTimeout(() => v.playReveal(2600), 120);
      }
    }

    // ---- ステージ上のツール ----
    const tools = h('div', { class: 'view-tools', style: 'pointer-events:auto' });
    const toolBtn = (label: string, fn: () => void) => h('button', { class: 'btn', onclick: fn }, label);
    const setCut = (lv: number | null) => {
      const s = shots.find((x) => (lv == null ? x.id === 'ext-front' : x.id === `cut-${lv}`));
      if (s) {
        v.applyShot(s, true);
        active = s;
        return;
      }
      v.setCutaway(lv);
      if (lv != null) {
        const b = v.state!.meta.bbox;
        const c = b.getCenter(new THREE.Vector3());
        const r = Math.max(b.max.x - b.min.x, b.max.z - b.min.z);
        v.flyTo({ pos: c.clone().add(new THREE.Vector3(r * 0.55, r * 1.25, r * 0.95)), target: c.clone().setY(lv * 1.5), fov: 40 });
      }
    };
    tools.append(
      toolBtn('外観', () => {
        v.setCutaway(null);
        const s = shots.find((x) => x.id === 'ext-front');
        if (s) {
          v.applyShot(s, true);
          active = s;
        }
      }),
      toolBtn('鳥瞰', () => {
        v.setCutaway(null);
        const s = shots.find((x) => x.id === 'aerial');
        if (s) {
          v.applyShot(s, true);
          active = s;
        }
      }),
      ...v.state!.model.floors.map((f) => toolBtn(`${floorName(f.level)} 模型`, () => setCut(f.level))),
      toolBtn('断面', () => {
        const s = shots.find((x) => x.id === 'section-1');
        if (s) {
          v.applyShot(s, true);
          active = s;
        }
      }),
      toolBtn('▶ シネマ', () => startCinema(v, ctx.stage, shots, { start: Math.max(0, shots.findIndex((x) => x === active)) })),
    );
    {
      // 想定の街並みの表示
      const tw = toolBtn('街並み', () => {
        const ud = v.userData as { townOff?: boolean };
        ud.townOff = v.townShown();
        v.setTownVisible(!ud.townOff);
        tw.classList.toggle('on', v.townShown());
      });
      tw.title = '周りの家並み（想定）を表示する／消す。実際の周辺は「日照」で立ち上げます';
      tw.classList.toggle('on', v.townShown());
      tools.appendChild(tw);
    }
    {
      // 模型の部屋名タグ
      const lbl = toolBtn('部屋名', () => {
        v.setRoomLabels(!v.roomLabelsShown());
        lbl.classList.toggle('on', v.roomLabelsShown());
      });
      lbl.title = '輪切り模型に部屋名と帖数の札を表示する';
      lbl.classList.toggle('on', v.roomLabelsShown());
      tools.appendChild(lbl);
    }
    ctx.stage.appendChild(tools);

    // ---- 見どころカメラのフィルムストリップ（ステージ下）: 小さな下書き画像つき ----
    // 既定は畳んでおく（パースの邪魔にならないように）。「構図」を押すと出て、ホイールで横に送れる。‹ › でもページ送り
    const strip = h('div', { class: 'shot-strip' });
    const dock = h('div', { class: 'shot-dock' });
    const ud = v.userData as { shotDockOpen?: boolean };
    const toggle = h('button', { class: 'shot-toggle', title: '構図の一覧を出す／しまう' });
    const setDock = (open: boolean) => {
      ud.shotDockOpen = open;
      dock.classList.toggle('open', open);
      toggle.classList.toggle('on', open);
      renderToggle();
      if (open) scheduleThumbs();
      if (open) window.setTimeout(() => strip.querySelector('.shot-card.on')?.scrollIntoView({ inline: 'center', block: 'nearest' }), 30);
    };
    const renderToggle = () => {
      clear(toggle);
      const cur = active ? (active.title.replace(/^内観パース|^外観パース/, '').replace(/[（）]/g, '') || active.title).normalize('NFKC') : '';
      toggle.append(h('span', { class: 'ic' }, ud.shotDockOpen ? '▾' : '▸'), h('span', { class: 'lb' }, '構図'));
      if (cur) toggle.append(h('span', { class: 'cur' }, cur));
      toggle.append(h('span', { class: 'n' }, `${shots.length}`));
    };
    toggle.onclick = () => setDock(!ud.shotDockOpen);
    const page = (dir: 1 | -1) => strip.scrollBy({ left: dir * Math.max(240, strip.clientWidth * 0.8), behavior: 'smooth' });
    const prev = h('button', { class: 'shot-arrow', title: '前の構図へ', onclick: () => page(-1) }, '‹');
    const next = h('button', { class: 'shot-arrow', title: '次の構図へ', onclick: () => page(1) }, '›');
    // ホイールの縦回しで横に送る（横スクロールはドラッグしないと動かず使いづらかった）
    strip.addEventListener(
      'wheel',
      (e) => {
        if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
        e.preventDefault();
        strip.scrollLeft += e.deltaY;
      },
      { passive: false },
    );
    dock.append(toggle, h('div', { class: 'shot-row' }, prev, strip, next));
    ctx.stage.appendChild(dock);
    dock.classList.toggle('open', !!ud.shotDockOpen);
    toggle.classList.toggle('on', !!ud.shotDockOpen);
    // 絵と、その絵を描いたときの家・テイスト（変わったら描き直す。別の家・前のテイストの絵を残さない）
    const thumbs = (v.userData.shotThumbs ??= new Map<string, { url: string; key: string }>()) as Map<string, { url: string; key: string }>;
    const builds = (v.userData.thumbBuilds ??= new WeakMap<object, number>()) as WeakMap<object, number>;
    const thumbKey = () => {
      const st = v.state!;
      if (!builds.has(st)) builds.set(st, performance.now());
      // 時間帯は入れない（時間帯の違う構図も、今の光のまま構図だけを描く。下の scheduleThumbs）
      return `${builds.get(st)}|${JSON.stringify({ ...state.design, timeOfDay: undefined })}`;
    };
    let thumbGen = 0;
    stopThumbs = () => void thumbGen++;
    const kindLabel = (s: Shot) => (s.kind === 'interior' ? '内観' : s.kind === 'aerial' ? '鳥瞰' : s.kind === 'cutaway' ? (s.plan ? '間取図' : '模型') : s.kind === 'section' ? '断面' : '外観');
    const renderStrip = () => {
      clear(strip);
      for (const s of shots) {
        const th = h('div', { class: 'th' }, thumbs.has(s.id) ? h('img', { src: thumbs.get(s.id)!.url }) : kindLabel(s));
        const card = h(
          'button',
          {
            class: `shot-card ${active?.id === s.id ? 'on' : ''}`,
            title: s.caption,
            onclick: () => {
              v.applyShot(s, true);
              active = s;
              for (const c of strip.children) c.classList.toggle('on', c === card);
              renderToggle();
            },
          },
          th,
          h('div', { class: 't' }, h('span', { class: `k ${s.kind === 'interior' ? 'int' : s.kind === 'cutaway' || s.kind === 'section' ? 'cut' : ''}` }, kindLabel(s)), (s.title.replace(/^内観パース|^外観パース/, '').replace(/[（）]/g, '') || s.title).normalize('NFKC'), state.coord.likes?.some((l) => l.id === s.id) ? h('span', { class: 'like', title: 'お客様が体験リンクで「いいね」した構図' }, '♥') : null),
        );
        strip.appendChild(card);
      }
      renderToggle();
      scheduleThumbs();
    };
    /**
     * 下書きのサムネイルは、構図の一覧を開いているときだけ、画面が空いたときに少しずつ（カメラだけ動かして小さく描く。輪切り・断面は札だけ）。
     * 一覧は畳んでおくのが既定なので、開くまでは描かない（以前は、見えない一覧のために、パースを開くたびに十数枚を描いていた）
     */
    const scheduleThumbs = () => {
      const gen = ++thumbGen;
      if (!ud.shotDockOpen || !v.state) return;
      const key = thumbKey();
      // 時間帯の違う構図も、今の光のまま構図だけ描く（夕景・夜景の雰囲気は選んでから）
      const todo = shots.filter((s) => thumbs.get(s.id)?.key !== key && !s.cutaway && !s.section);
      if (!todo.length) return;
      const idle = (fn: () => void) => ((window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback ? (window as unknown as { requestIdleCallback: (f: () => void, o?: { timeout: number }) => void }).requestIdleCallback(fn, { timeout: 1500 }) : window.setTimeout(fn, 300));
      const step = (i: number) => {
        if (gen !== thumbGen || i >= todo.length || !v.state) return;
        // 人が 3D を動かしている間・輪切りや断面を見ている間は描かない（手が止まって、家全体の表示に戻ってから続きを描く）
        if (v.interacting() || v.currentCut()) {
          window.setTimeout(() => step(i), 700);
          return;
        }
        const s = todo[i];
        try {
          thumbs.set(s.id, { url: v.captureQuick(s.view, 192, 108), key });
          const card = [...strip.children].find((c) => (c as HTMLElement).title === s.caption && c.textContent?.includes((s.title.replace(/^内観パース|^外観パース/, '').replace(/[（）]/g, '') || s.title).normalize('NFKC')));
          const th = card?.querySelector('.th');
          if (th) {
            clear(th);
            th.appendChild(h('img', { src: thumbs.get(s.id)!.url }));
          }
        } catch {
          // 描けない環境では札のまま
        }
        idle(() => step(i + 1));
      };
      idle(() => step(0));
    };

    // ---- サイドパネル ----
    const side = ctx.side;
    const apply = (applyDesign = afterPaint(() => {
      v.setDesign(state.design);
      shots = currentShots(ctx);
      renderSide();
    }));
    // 反映の予約が残っているうちに、3D・構図を使う操作（ステージのボタン・構図の札・書き出し）を押したら、先に反映してから進む
    for (const el of [tools, dock]) el.addEventListener('click', () => apply.flush(), { capture: true });
    const update = (patch: Partial<DesignOptions>) => {
      const before = state.design;
      const next = { ...state.design, ...patch };
      // もう選んである物を押しただけなら、3D は描き直さない（3D の側だけ時間帯が違うことがあるので、両方と比べる）
      const same = (a: DesignOptions) => JSON.stringify(a) === JSON.stringify(next);
      if (!apply.pending && same(before) && same(v.design)) return;
      state.design = next;
      emit('design');
      // テイストの切り替えで、コーディネートで決定済みの部位の中身が変わったら決定を外す
      const rec = reconcileDecided(state.coord, before, state.design);
      if (rec.undone.length) {
        state.coord = rec.coord;
        toast(`テイストを変えたので、コーディネートの ${rec.undone.join('・')} の決定を外しました`, 'info', 6000);
      }
      apply.request();
    };
    const renderSide = () => {
      // 開いてある折りたたみは、描き直しても開いたままにする（「納まりを細かく調整」の中を選ぶたびに閉じていた）
      const foldName = (d: Element) => d.querySelector(':scope > summary')?.textContent ?? '';
      const folds = new Map([...side.querySelectorAll('details')].map((d) => [foldName(d), d.open]));
      clear(side);
      side.append(
        h('h2', null, '外観・内観パース'),
      );
      const extCard = (s: (typeof EXTERIOR_STYLES)[number]) => styleCard(s, s.id === state.design.exteriorId, () => update({ exteriorId: s.id, roofOverride: undefined, roofPitch: undefined, wallColorOverride: undefined, eaves: undefined, finishes: clearFinishes('外部') }));
      const intCard = (s: (typeof INTERIOR_STYLES)[number]) => styleCard(s, s.id === state.design.interiorId, () => update({ interiorId: s.id, finishes: clearFinishes('内部') }));
      const others = (cards: HTMLElement[], open: boolean) =>
        h('details', { open, style: 'margin-top:8px' }, h('summary', { style: 'font-size:12.5px;color:#8b9098;cursor:pointer' }, 'その他のテイスト（比較用）'), h('div', { class: 'style-grid', style: 'margin-top:8px' }, cards));
      const spec = resolveSpec(state.design.specId, state.design.specPatch);
      const materials = materialPicker(() => state.design, update);
      const light = lightPanel(v, () => state.design, update);
      const hero = heroPanel(v, () => v.shots());
      side.append(
        section(
          '標準仕様（納まり）',
          segmented(
            BUILDER_SPECS.map((b) => ({ value: b.id, label: b.name })),
            spec.id,
            (val) => update({ specId: val }),
          ),
          h('p', { class: 'hint' }, spec.description),
          h(
            'details',
            { style: 'margin-top:6px' },
            h('summary', { style: 'font-size:12.5px;color:#5b6068;cursor:pointer' }, '納まりを細かく調整'),
            ...(
              [
                ['fullHeightDoors', 'フルハイトドア（天井までの扉・上枠なし）', spec.doors.fullHeight],
                ['windowHeadAtCeiling', 'サッシ上端を天井高にそろえる', spec.windows.headAtCeiling],
                ['indirectLighting', '天井際の間接照明', spec.indirectLighting],
              ] as const
            ).map(([k, label, val]) =>
              h(
                'label',
                { class: 'check' },
                h('input', { type: 'checkbox', checked: val, onchange: (e: Event) => update({ specPatch: { ...state.design.specPatch, [k]: (e.target as HTMLInputElement).checked } }) }),
                label,
              ),
            ),
            h('div', { class: 'field-label', style: 'margin-top:6px' }, 'カーテン'),
            segmented(
              [
                { value: 'pocket', label: 'カーテンボックス' },
                { value: 'rail', label: 'レール' },
                { value: 'none', label: 'なし' },
              ],
              spec.curtains,
              (val) => update({ specPatch: { ...state.design.specPatch, curtains: val as 'pocket' | 'rail' | 'none' } }),
            ),
            ...(spec.curtains !== 'none'
              ? [
                  h(
                    'label',
                    { class: 'check', title: '御社の提案パースは、カーテンの布を描かずに、ガラス越しの中庭と空を見せています' },
                    h('input', { type: 'checkbox', checked: spec.drapes, onchange: (e: Event) => update({ specPatch: { ...state.design.specPatch, drapes: (e.target as HTMLInputElement).checked } }) }),
                    'カーテンの布も描く（提案パースでは描かないのが標準）',
                  ),
                ]
              : []),
            ...(v.state!.model.floors.some((f) => f.rooms.some((r) => r.type === 'void'))
              ? [
                  h('div', { class: 'field-label', style: 'margin-top:8px' }, '吹抜の 2 階側（落下防止）'),
                  segmented(
                    VOID_GUARD_SPECS.map((g) => ({ value: g.value, label: g.label })),
                    spec.voidGuard,
                    (val) => update({ specPatch: { ...state.design.specPatch, voidGuard: val as VoidGuardSpec } }),
                  ),
                  h('p', { class: 'hint', style: 'margin:4px 0 0' }, '鉄骨手すり = 黒の細いフレームに横桟 1 本（御社の標準）／腰壁 H1100／ガラス手すり／腰壁 H900 にガラス H300／天井までの壁。図面に線が無い縁にも付けます。吹抜ごとに変えるときは、3D で吹抜の縁をクリック。'),
                ]
              : []),
            h('div', { class: 'field-label', style: 'margin-top:8px' }, '室内ドアの色'),
            h(
              'div',
              { class: 'btn-row' },
              ...[
                ['', '壁になじませる'],
                ['preset', 'テイスト標準'],
                ['#f2f0ec', 'ホワイト'],
                ['#d8d1c6', 'グレージュ'],
                ['#bfbfbc', 'グレー'],
                ['wood', '木目'],
                ['#2e2d2c', 'ブラック'],
              ].map(([c, label]) =>
                h(
                  'button',
                  {
                    class: `btn sm ${(state.design.specPatch?.doorColor ?? '') === c ? 'dark' : ''}`,
                    onclick: () => update({ specPatch: { ...state.design.specPatch, doorColor: c || undefined } }),
                  },
                  label,
                ),
              ),
            ),
            h(
              'label',
              { class: 'field' },
              h('span', { class: 'field-label' }, '天井高 (mm)'),
              h('input', {
                type: 'number',
                step: 50,
                value: state.design.specPatch?.ceilingHeight ?? v.state!.model.floors[0].ceilingHeight,
                onchange: (e: Event) => update({ specPatch: { ...state.design.specPatch, ceilingHeight: +(e.target as HTMLInputElement).value } }),
              }),
            ),
          ),
        ),
        // 「コーデ」のステップを外している間は、その入口も出さない（features.ts）
        ...(FEATURES.coordStep
          ? [
              section(
          'コーディネート',
          (() => {
            const pr = progress(state.coord);
            const warns = harmonyCheck(state.design).filter((x) => x.level === 'warn');
            return h(
              'div',
              null,
              h('p', { class: 'hint', style: 'margin:0 0 8px' }, '部位ごとの商品選び・候補の絞り込み・お客様の選択の受け取り・仕様決定書は「コーディネート」のステップにまとめました（3D と見積が同時に変わります）。'),
              h('p', { style: 'margin:0 0 8px;font-size:13px' }, `決定 ${pr.decided} / ${pr.total} 部位${warns.length ? `　・　組み合わせの要確認 ${warns.length}` : ''}`),
              h('button', { class: 'btn primary block', onclick: () => void ctx.app.go('coord') }, 'コーディネートを開く →'),
            );
          })(),
        ),
            ]
          : []),
        section(
          '外観のテイスト',
          h('div', { class: 'style-grid' }, MAIN_EXTERIOR_IDS.map((id) => EXTERIOR_STYLES.find((s) => s.id === id)!).filter(Boolean).map(extCard)),
          others(EXTERIOR_STYLES.filter((s) => !MAIN_EXTERIOR_IDS.includes(s.id)).map(extCard), !state.design.exteriorId.startsWith('hl-')),
        ),
        section(
          '内観のテイスト',
          h('div', { class: 'style-grid' }, MAIN_INTERIOR_IDS.map((id) => INTERIOR_STYLES.find((s) => s.id === id)!).filter(Boolean).map(intCard)),
          others(INTERIOR_STYLES.filter((s) => !MAIN_INTERIOR_IDS.includes(s.id)).map(intCard), !state.design.interiorId.startsWith('hl-')),
        ),
        ...(light ? [section('光', light)] : []),
        ...(hero ? [section('決めの1枚', hero)] : []),
        ...(materials ? [section('素材', materials)] : []),
        section(
          '細かく調整',
          h('div', { class: 'field-label' }, '屋根の形'),
          segmented<RoofType | 'auto'>(
            [
              { value: 'auto', label: 'おまかせ' },
              { value: 'gable', label: '切妻' },
              { value: 'hip', label: '寄棟' },
              { value: 'shed', label: '片流れ' },
              { value: 'flat', label: '陸屋根' },
            ],
            state.design.roofOverride ?? 'auto',
            (val) => update({ roofOverride: val === 'auto' ? undefined : val }),
          ),
          (() => {
            // 立面図の屋根の線から読んだ掛け方は、ここの「屋根の形」より優先（図面どおりのまま）。何が効いているかを見せ、やめる手段も置く
            const fromElev = state.model?.roofPatches?.filter((p) => p.source === 'elevation') ?? [];
            if (!fromElev.length) return null;
            return h(
              'p',
              { class: 'hint keep', style: 'margin:6px 0 0' },
              `立面図から読んだ屋根が ${fromElev.length} か所あります。その屋根は図面どおりの形のままです（ここの「屋根の形」は残りの屋根に効きます）。1 か所ずつ変えるときは 3D の「屋根」の道具で。 `,
              h(
                'button',
                {
                  class: 'btn sm ghost',
                  onclick: () => {
                    const m = state.model;
                    if (!m) return;
                    m.roofPatches = (m.roofPatches ?? []).filter((p) => p.source !== 'elevation');
                    if (!m.roofPatches.length) delete m.roofPatches;
                    emit('model');
                    ctx.app.ensureScene();
                    toast('立面図から読んだ屋根の形をやめて、ここの設定にしました', 'ok');
                    renderSide();
                  },
                },
                '立面図の屋根をやめる',
              ),
            );
          })(),
          (() => {
            const ext = exteriorById(state.design.exteriorId);
            const type = state.design.roofOverride ?? ext.roof.type;
            if (type === 'flat') return null;
            const cur = state.design.roofPitch ?? ext.roof.pitch;
            const label = h('span', { class: 'field-label' }, `屋根の勾配 ${cur} 寸`);
            const slider = h('input', {
              type: 'range',
              min: 0.5,
              max: 6,
              step: 0.5,
              value: cur,
              oninput: (e: Event) => (label.textContent = `屋根の勾配 ${(e.target as HTMLInputElement).value} 寸`),
              onchange: (e: Event) => update({ roofPitch: +(e.target as HTMLInputElement).value }),
            });
            return h('label', { class: 'field', style: 'margin-top:10px' }, label, slider, h('span', { class: 'hint' }, '10 に対する立ち上がり。標準は片流れ 0.5 寸。切妻・寄棟にする場合は 3〜5 寸'));
          })(),
          (() => {
            const ext = exteriorById(state.design.exteriorId);
            const cur = state.design.eaves ?? ext.roof.eaves;
            const label = h('span', { class: 'field-label' }, `軒の出 ${cur} mm`);
            const slider = h('input', {
              type: 'range',
              min: 0,
              max: 1500,
              step: 50,
              value: cur,
              oninput: (e: Event) => (label.textContent = `軒の出 ${(e.target as HTMLInputElement).value} mm`),
              onchange: (e: Event) => update({ eaves: +(e.target as HTMLInputElement).value }),
            });
            return h('label', { class: 'field', style: 'margin-top:10px' }, label, slider, h('span', { class: 'hint' }, '0〜150mm で軒の無い箱、450〜900mm で深い軒（夏の日射を遮ります）'));
          })(),
          h('div', { class: 'field-label', style: 'margin-top:10px' }, '時間帯'),
          segmented<TimeOfDay>(
            [
              { value: 'morning', label: '朝' },
              { value: 'day', label: '昼' },
              { value: 'evening', label: '夕景' },
              { value: 'night', label: '夜景' },
            ],
            state.design.timeOfDay,
            (val) => update({ timeOfDay: val }),
          ),
          h(
            'div',
            { class: 'btn-row', style: 'align-items:center' },
            h('span', { class: 'field-label', style: 'margin:0' }, '外壁の色'),
            h('input', {
              type: 'color',
              value: state.design.wallColorOverride ?? EXTERIOR_STYLES.find((s) => s.id === state.design.exteriorId)!.wall.color,
              onchange: (e: Event) => update({ wallColorOverride: (e.target as HTMLInputElement).value }),
            }),
            h('button', { class: 'btn sm ghost', onclick: () => update({ wallColorOverride: undefined }) }, '標準に戻す'),
            h('label', { class: 'check', style: 'margin-left:auto' }, h('input', { type: 'checkbox', checked: state.design.furniture, onchange: (e: Event) => update({ furniture: (e.target as HTMLInputElement).checked }) }), '家具'),
          ),
          h(
            'label',
            { class: 'check', title: '仕上げを白いクレイにして、形・光・空間だけを見るスタディ模型の表現。パース・輪切り・断面・カット集・立面図すべてに効きます' },
            h('input', { type: 'checkbox', checked: !!state.design.clay, onchange: (e: Event) => update({ clay: (e.target as HTMLInputElement).checked }) }),
            '白模型（スタディ模型）で見る',
          ),
        ),
      );
      // 見どころカメラはステージ下のフィルムストリップに
      renderStrip();
      // ---- 仕上げ（外部）: 写真の仕上げと動画はツールでは作らず、外部（Nano Banana Pro・動画 AI）で仕上げて取り込む ----
      const sizeSel = h(
        'select',
        {
          onchange: (e: Event) => {
            const [w, hh] = (e.target as HTMLSelectElement).value.split('x').map(Number);
            state.render.width = w;
            state.render.height = hh;
          },
        },
        h('option', { value: '1920x1080', selected: state.render.width === 1920 }, 'フルHD（1920×1080）'),
        h('option', { value: '2560x1440', selected: state.render.width === 2560 }, 'WQHD（2560×1440）'),
        h('option', { value: '3840x2160', selected: state.render.width === 3840 }, '4K（3840×2160・印刷向け）'),
      ) as HTMLSelectElement;
      const currentAsShot = (): Shot => {
        const cur = v.currentView();
        const cutLv = v.cutawayLevel();
        const cc = v.currentCut();
        const sec = cc && 'section' in cc ? cc.section : undefined;
        return {
          id: active?.id ?? uid('custom'),
          kind: cutLv != null ? 'cutaway' : sec ? 'section' : (active?.kind ?? 'exterior'),
          title: active?.title ?? (cutLv != null ? `${floorName(cutLv)} 輪切り模型` : sec ? '断面パース' : 'パース'),
          caption: active?.caption ?? '',
          view: cur,
          sunDir: null,
          timeOfDay: state.design.timeOfDay,
          cutaway: cutLv ?? undefined,
          section: sec,
          level: cutLv ?? active?.level,
          // 部屋の名前・写る部位（こだわりの参考資料）を説明文に入れるため、選んだ構図の部屋も渡す
          roomId: cutLv == null && !sec ? active?.roomId : undefined,
        };
      };
      const size = () => ({ width: state.render.width, height: state.render.height });
      let stopTour: (() => void) | null = null;
      const tourBtn = h('button', { class: 'btn sm' }, '▶ 経路を 3D で確かめる') as HTMLButtonElement;
      tourBtn.onclick = async () => {
        if (stopTour) {
          stopTour();
          stopTour = null;
          tourBtn.textContent = '▶ 経路を 3D で確かめる';
          return;
        }
        tourBtn.textContent = '■ 止める';
        const begin = await import('../roomTour');
        stopTour = begin.previewRoomTour(ctx, shots, () => {
          stopTour = null;
          tourBtn.textContent = '▶ 経路を 3D で確かめる';
        });
      };
      // お手本の写真（事務所の写真庫）
      const refsBox = h('div', { class: 'gallery refs' });
      const renderRefs = async () => {
        clear(refsBox);
        const refs = await listRefs();
        if (!refs.length) refsBox.appendChild(h('p', { class: 'hint', style: 'grid-column:1/-1;margin:0' }, 'まだ登録されていません。'));
        for (const r of refs)
          refsBox.appendChild(
            h(
              'figure',
              null,
              h('img', { src: r.url, alt: r.name ?? '' }),
              h('figcaption', null, `${REF_KIND_LABEL[r.kind]}${r.name ? `　${r.name}` : ''}${r.office ? '　（事務所の既定）' : ''}`),
              r.office ? null : h('button', { class: 'btn xs ghost del', title: 'この お手本を写真庫から外す', onclick: async () => { await deleteRef(r.id); await renderRefs(); } }, '外す'),
            ),
          );
      };
      const pickRef = (kind: RefKind) => {
        const input = h('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none' }) as HTMLInputElement;
        input.onchange = async () => {
          const files = [...(input.files ?? [])].slice(0, 3);
          for (const f of files) await addRef(f, kind);
          toast(`お手本（${REF_KIND_LABEL[kind]}）を ${files.length} 枚登録しました`, 'ok');
          await renderRefs();
        };
        document.body.appendChild(input);
        input.click();
        input.remove();
      };
      void renderRefs();
      side.append(
        // 写真の仕上げをツールの中で（Google AI Studio のキー。外部で仕上げる流れ①〜③はそのまま残す）
        ...(FEATURES.aiFinish ? [aiFinishSection(ctx, { shots: () => shots, currentAsShot, onDone: () => renderGallery() })] : []),
        // こだわりの参考資料（この物件の、部位ごとの形・素材）。写るカットの説明文に足し、参考画像も一緒に渡す
        (() => {
          const box = h('div');
          const renderFocusBox = () => {
            clear(box);
            box.append(
              focusChips((editId) => openFocusDialog({ editId, onClose: renderFocusBox })),
              h('div', { class: 'btn-row', style: 'margin-top:0' }, h('button', { class: 'btn sm', onclick: () => openFocusDialog({ onClose: renderFocusBox }) }, focusNotes().length ? '参考資料を足す・直す' : '参考資料を添える（階段・キッチンなど）')),
            );
          };
          renderFocusBox();
          // 3D の階段のパネルで手すり・つくりを変えたら、この一覧も描き直す
          onFocusChange(box, renderFocusBox);
          return section(
            'こだわりの参考資料（部位ごと）',
            h('p', { class: 'hint', style: 'margin-top:0' }, '「階段はこの写真のように」など、この物件でこだわりたい所の参考画像とひとことです。その部位が写るカットの説明文に入り、参考画像も一緒に渡します（AI 仕上げ・カット集の両方）。階段のつくり・手すりは 3D にも反映します。下の「お手本」は写り全体の雰囲気（事務所共通）、こちらは部位ごとの形と素材です。'),
            box,
          );
        })(),
        section(
          '仕上げ（外部）① パースのカット集',
          h('p', { class: 'hint', style: 'margin-top:0' }, '見どころの構図を高解像度の下絵にして、Nano Banana Pro に貼る説明文（部屋・素材・品番の色・光）と、仕上げた写真を動画にするときの指示文（Kling・Runway・Veo 向け）、手順の手引きと一緒に ZIP で保存します。おすすめの流れ: 外観 1 枚を Nano Banana Pro で仕上げる → それを参考に他のカットも → 決めのカットを Kling か Runway で 5 秒の動画に → ③ で取り込む。'),
          h('button', { class: 'btn primary block', onclick: () => void exportCuts(ctx, shots, size()) }, `カット集を保存（${shots.length}枚・ZIP）`),
          h(
            'div',
            { class: 'btn-row' },
            h('button', { class: 'btn sm', onclick: () => void exportCuts(ctx, shots.filter((s) => s.kind !== 'interior'), size()) }, '外観だけ'),
            h('button', { class: 'btn sm', onclick: () => void exportCuts(ctx, shots.filter((s) => s.kind === 'interior'), size()) }, '内観だけ'),
            h('button', { class: 'btn sm', onclick: () => void exportCuts(ctx, [currentAsShot()], size()) }, 'この構図だけ'),
          ),
          h(
            'div',
            { class: 'btn-row' },
            h('button', { class: 'btn sm', onclick: () => modal('プロンプト集（コピーして Gemini・動画 AI に貼る）', renderPromptLibrary(), [{ label: '閉じる' }], true) }, 'プロンプト集（いつでもコピー）'),
            h('a', { class: 'btn sm ghost', href: './prompts.html', target: '_blank', rel: 'noopener', title: 'スマホでも開けるページ。ブックマークしておくと Gemini を開きながら使えます' }, '別ページで開く'),
          ),
          h('label', { class: 'field', style: 'margin-top:8px' }, h('span', { class: 'field-label' }, '下絵のサイズ'), sizeSel),
          h('p', { class: 'hint' }, 'こつ: 最初に仕上げた 1 枚（LDK など）を、次のカットから「参考画像」として一緒に渡すと、床・壁・光の色が全カットでそろいます。'),
        ),
        section(
          '360° ビュー（部屋を見回す画像）',
          h('p', { class: 'hint', style: 'margin-top:0' }, '部屋の真ん中・目線の高さから、ぐるっと見回せる 360° の画像を作ります（海外の住宅プレゼンの定番）。その場で見回して確かめ、ZIP で保存できます。保存した画像は Google フォト・Windows のフォトなどで見回せます。'),
          h('button', { class: 'btn primary block', onclick: () => void exportRoomPanoramas(ctx, shots) }, '部屋ごとの 360° ビューを作る'),
          h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', title: '目線モードで立っている位置から 1 枚', onclick: () => void exportPanoramaHere(ctx) }, 'いまの位置で 360°')),
        ),
        section(
          'お手本の写真（御社の仕上げパース）',
          h('p', { class: 'hint', style: 'margin-top:0' }, '御社の仕上げパースが「事務所の既定」として最初から入っています（カット集に「この写りで」と同梱され、色味・光・植栽の雰囲気が御社らしくそろいます）。このパソコンで別の写真を登録すると、そちらが優先して使われます（外観・内観それぞれ 3 枚まで）。'),
          refsBox,
          h('div', { class: 'btn-row' }, h('button', { class: 'btn sm', onclick: () => void pickRef('exterior') }, '＋外観のお手本'), h('button', { class: 'btn sm', onclick: () => void pickRef('interior') }, '＋内観のお手本')),
        ),
        ...(showsVideo() ? [section(
          '仕上げ（外部）② ルームツアー動画の素材',
          h('p', { class: 'hint', style: 'margin-top:0' }, 'YouTube のルームツアーのように、玄関から入って目線の高さ・超広角（16mm 相当）で各部屋を見せる経路を図面から作り、部屋ごとの見せ場で見回す始めと終わりのキーフレーム（下絵。壁しか写らない構図は除く）と、2 枚ずつをつなぐ動画 AI 向けの指示文を ZIP にします。キーフレームを Nano Banana Pro で仕上げ → 動画 AI（Veo など、最初と最後のフレーム指定）でクリップに → つないで ③ で取り込みます。'),
          h('button', { class: 'btn primary block', onclick: () => void import('../roomTour').then((m) => m.exportTourVideo(ctx, shots, size())) }, '🎬 歩く下絵の動画を書き出す（video-to-video 用）'),
          h('p', { class: 'hint' }, '3D を目線の高さで歩いた MP4 と、動画 AI（Seedance・Kling・Runway など）向けの説明文。間取りとカメラの動きは下絵が決め、AI は見た目だけを乗せるので、廊下や部屋が増えません。'),
          h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => void import('../roomTour').then((m) => m.exportRoomTour(ctx, shots, size())) }, 'キーフレームの素材を保存（ZIP・静止画の AI 向け）'),
          h('div', { class: 'btn-row' }, tourBtn),
        )] : []),
        section(
          `仕上げ（外部）${showsVideo() ? '③' : '②'} 仕上がりを取り込む`,
          h('p', { class: 'hint', style: 'margin-top:0' }, `仕上げた写真${showsVideo() ? '・動画' : ''}を取り込むと、${FEATURES.shareLink ? 'プレゼン資料と「お客様に渡す」リンク' : showsDeck() ? 'プレゼン資料' : '下のギャラリー'}に入ります。写真はファイル名の末尾の「__c-…」を残すと、どのカットか自動で分かります（名前が変わっても一覧で選び直せます）。`),
          h('button', { class: 'btn dark block', onclick: () => void importFinishedImages(ctx, shots) }, '仕上げた写真を取り込む（複数可）'),
          showsVideo() && h('button', { class: 'btn dark block', style: 'margin-top:8px', onclick: () => void importFinishedVideos(() => renderGallery()) }, '仕上げた動画を取り込む（MP4・MOV・WebM）'),
        ),
      );
      const gal = h('div', { class: 'gallery' });
      side.append(section(showsDeck() ? '仕上げ（外部）ギャラリー（プレゼン資料に使われます）' : '仕上げ（外部）ギャラリー', gal));
      const renderGallery = () => {
        clear(gal);
        if (!state.gallery.length && !state.videos.length) gal.appendChild(h('p', { class: 'hint' }, `まだ取り込んだ写真${showsVideo() ? '・動画' : ''}がありません${showsDeck() ? '（資料には 3D の下絵が入ります）' : ''}`));
        for (const vd of state.videos) {
          gal.appendChild(
            h(
              'figure',
              null,
              h('video', { src: vd.url, muted: true, controls: true, preload: 'metadata' }),
              h('span', { class: 'badge', style: 'background:#b8683a' }, '動画'),
              h('button', { class: 'del', title: '削除', onclick: () => { state.videos = state.videos.filter((x) => x !== vd); renderGallery(); } }, '×'),
              h('figcaption', null, vd.title),
            ),
          );
        }
        for (const g of state.gallery) {
          gal.appendChild(
            h(
              'figure',
              null,
              h('img', { src: g.url, onclick: () => showImage(g), style: 'cursor:zoom-in' }),
              h('span', { class: 'badge', style: g.quality === 'photoreal' ? 'background:#b8683a' : '' }, g.quality === 'photoreal' ? (g.aiScore != null ? `AI 仕上げ・一致 ${Math.round(g.aiScore * 100)}%` : '仕上げ済み') : '下絵'),
              h(
                'button',
                {
                  class: 'del',
                  title: '削除',
                  onclick: () => {
                    state.gallery = state.gallery.filter((x) => x !== g);
                    renderGallery();
                  },
                },
                '×',
              ),
              h('figcaption', null, g.title),
            ),
          );
        }
      };
      renderGallery();
      // ---- 区画をタブにまとめる（縦に長い一覧をやめ、今の作業に必要なものだけを見せる） ----
      const TABS: { id: string; label: string; match: RegExp }[] = [
        { id: 'taste', label: 'テイスト', match: /テイスト|細かく調整|^素材$|^光$|^決めの1枚$/ },
        { id: 'coord', label: 'コーディネート', match: /コーディネート/ },
        { id: 'spec', label: '納まり', match: /標準仕様/ },
        { id: 'export', label: '仕上げ', match: /仕上げ（外部）|写真に仕上げる|お手本の写真|こだわりの参考資料|360° ビュー/ },
      ];
      for (const d of side.querySelectorAll('details')) {
        const open = folds.get(foldName(d));
        if (open !== undefined) d.open = open;
      }
      const secs = [...side.querySelectorAll(':scope > .panel-section')] as HTMLElement[];
      const panes = new Map(TABS.map((t) => [t.id, h('div', { class: 'tab-pane', 'data-tab': t.id })]));
      for (const sec of secs) {
        const title = sec.querySelector('h4, summary')?.textContent ?? '';
        const t = TABS.find((x) => x.match.test(title)) ?? TABS[0];
        panes.get(t.id)!.appendChild(sec);
      }
      const bar = h('div', { class: 'side-tabs' });
      // 中身の無いタブは出さない（「コーデ」のステップを外している間、「コーディネート」を押すと空の画面になっていた）
      const tabs = TABS.filter((t) => panes.get(t.id)!.childElementCount > 0);
      const show = (want: string) => {
        const id = tabs.some((t) => t.id === want) ? want : tabs[0].id;
        designTab = id;
        for (const [k, el] of panes) el.hidden = k !== id;
        for (const b of bar.children) (b as HTMLElement).classList.toggle('on', (b as HTMLElement).dataset.tab === id);
      };
      for (const t of tabs) bar.appendChild(h('button', { class: 'side-tab', 'data-tab': t.id, onclick: () => show(t.id) }, t.label));
      side.append(bar, ...tabs.map((t) => panes.get(t.id)!));
      panes.get('export')!.addEventListener('click', () => apply.flush(), { capture: true });
      show(designTab);
      // こだわりの参考資料の画面・3D のパネルからデザイン（吹抜の手すり・照明・階段のつくり）を変えたら、このパネルの選択も描き直す
      onDesignFromFocus(bar, () => {
        shots = currentShots(ctx);
        renderSide();
      });
    };
    renderSide();
  },
  unmount() {
    applyDesign?.flush();
    applyDesign = null;
    stopThumbs?.();
    stopThumbs = null;
  },
};

export function showImage(g: GalleryItem) {
  modal(g.title, h('div', null, h('img', { src: g.url }), g.caption ? h('p', { style: 'font-size:13px;color:#5b6068' }, g.caption) : null), [
    { label: 'ダウンロード', primary: true, onClick: () => download(g.url, `${state.name}_${g.title}.jpg`) },
    { label: '閉じる' },
  ], true);
}


