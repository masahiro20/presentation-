import * as THREE from 'three';
import { FENCE_LIMIT, GlFence, type FenceGL } from './glFence';
import { keepShadowDue } from './keepShadowDue';

/**
 * 描く前に、描くための準備（材料ごとの描画プログラムの組み立てと、素材の絵の転送）を画面を止めずに済ませる。
 *
 * three.js は、初めて描く材料のプログラムを描く途中で 1 本ずつ組み立て、終わるまで待つ。灯りの数が変わる時間帯の切り替え（昼 → 夕景）では
 * 20 本あまりが作り直しになり、その間ずっと画面が固まっていた（チケット 53。GPU の無い点検機で 9〜12 秒）。
 * ここでは少しずつ頼んでは返し、描画の側が終えるまでは前の絵のまま待つ。描く絵は、待たずに描いたときと同じ。
 * globalThis.__NO_SHADER_GATE = true で、待たずに描く（元の動き）。
 */
export const shaderGateOff = () => !!(globalThis as { __NO_SHADER_GATE?: boolean }).__NO_SHADER_GATE;

interface ProgramLike {
  id: number;
  program: WebGLProgram;
  isReady(): boolean;
  getUniforms(): unknown;
  getAttributes(): unknown;
}

/** 1 回に使ってよい時間 (ms)。超えたら次のコマへ回す */
const BUDGET = 12;
/** 小さい絵に 1 回で描く物の数（描画の側の準備は初めて描くときに走るので、溜めすぎない） */
const DRAW_CHUNK = 3;
/** 準備の描画で使うレイヤー（ほかでは使っていない番号） */
const LAYER = 30;

/** プログラムの違いは、材料と、形の種類（まとめ描き・色・接線・変形の有無）で決まる。同じ組は 1 つだけ調べる */
export function programKey(o: THREE.Object3D, m: THREE.Material): string {
  return `${m.uuid}|${shapeKey(o)}`;
}

function shapeKey(o: THREE.Object3D): string {
  const mesh = o as THREE.InstancedMesh;
  const g = mesh.geometry as THREE.BufferGeometry | undefined;
  const a = g?.attributes ?? {};
  const mo = g?.morphAttributes ?? {};
  return [
    mesh.isInstancedMesh ? 1 : 0,
    mesh.isInstancedMesh && mesh.instanceColor ? 1 : 0,
    (o as THREE.SkinnedMesh).isSkinnedMesh ? 1 : 0,
    a.normal ? 1 : 0,
    a.tangent ? 1 : 0,
    a.uv ? 1 : 0,
    (a.color as THREE.BufferAttribute | undefined)?.itemSize ?? 0,
    mo.position?.length ?? 0,
    mo.normal?.length ?? 0,
    mo.color?.length ?? 0,
    o.type,
  ].join();
}

const materialsOf = (o: THREE.Object3D): THREE.Material[] => {
  const m = (o as THREE.Mesh).material;
  return Array.isArray(m) ? m : [m];
};

/** 見えている物のうち、プログラムの違う組の代表だけ */
export function representatives(scene: THREE.Object3D, camera: THREE.Camera): THREE.Object3D[] {
  const seen = new Set<string>();
  const out: THREE.Object3D[] = [];
  scene.traverseVisible((o) => {
    const m = o as THREE.Mesh;
    if (!(m.isMesh || (o as THREE.Points).isPoints || (o as THREE.Line).isLine || (o as THREE.Sprite).isSprite) || !m.material || !o.layers.test(camera.layers)) return;
    let fresh = false;
    for (const mat of materialsOf(o)) {
      const k = programKey(o, mat);
      if (seen.has(k)) continue;
      seen.add(k);
      fresh = true;
    }
    if (fresh) out.push(o);
  });
  return out;
}

/** 小さい絵に描き終えた組（描画の側の準備が済んだ物）。同じ形式の描く先なら使い回せる */
export type Drawn = Set<string>;

export class ShaderGate {
  private readonly fence: GlFence;
  private scene: THREE.Scene | null = null;
  private camera: THREE.Camera | null = null;
  private target: THREE.WebGLRenderTarget | null = null;
  private around: (fn: () => void) => void = (fn) => fn();
  /** 残り: 組み立てを頼む物・返事を待つプログラム・送る絵・小さい絵に描く物 */
  private toCompile: THREE.Object3D[] = [];
  private programs: ProgramLike[] = [];
  private textures: THREE.Texture[] = [];
  private toDraw: THREE.Object3D[] = [];
  private since = 0;

  /** drawn と small（小さい絵）を渡すと、描画の側の準備（初めて描くとき）まで済ませる */
  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly drawn: Drawn,
    private readonly small: () => THREE.WebGLRenderTarget,
  ) {
    this.fence = new GlFence(renderer.getContext() as unknown as FenceGL);
  }

  /**
   * いまの場面を target（null = 画面）へ描く準備を始める。すぐ返る。
   * around は、別の灯りの構成で準備するとき、その構成に一時的に替えて fn を行う関数
   */
  prepare(scene: THREE.Scene, camera: THREE.Camera, target: THREE.WebGLRenderTarget | null, around: (fn: () => void) => void = (fn) => fn()) {
    this.scene = scene;
    this.camera = camera;
    this.target = target;
    this.around = around;
    around(() => (this.toCompile = representatives(scene, camera)));
    this.programs = [];
    this.textures = [];
    this.toDraw = [];
    this.since = performance.now();
  }

  /** やめる */
  cancel() {
    this.toCompile = [];
    this.programs = [];
    this.textures = [];
    this.toDraw = [];
  }

  /** そろったか。まだなら、少しだけ進める（毎コマ呼ぶ） */
  ready(): boolean {
    if (shaderGateOff()) return true;
    const t0 = performance.now();
    // 組み立ての返事がいつまでも来ない環境でも、絵は出す
    if (t0 - this.since > FENCE_LIMIT) this.cancel();
    if (!this.fence.done(t0)) return false;
    if (this.toCompile.length) {
      this.around(() => {
        do this.compileOne(this.toCompile.pop()!);
        while (this.toCompile.length && performance.now() - t0 < BUDGET);
      });
      // 新しく組み立てる物が無かったときは、印を待たずに次へ
      if (this.programs.length) this.fence.set();
      if (this.programs.length || this.toCompile.length) return false;
    }
    // 使い始めの問い合わせは、何も描き始めないうちに全部済ませる（描いた後に尋ねると、前に描いた物の準備が終わるまで画面が止まる）
    while (this.programs.length) {
      const p = this.programs[this.programs.length - 1];
      if (!p.isReady()) return false;
      this.programs.pop();
      p.getUniforms();
      p.getAttributes();
      if (performance.now() - t0 >= BUDGET) return false;
    }
    if (this.textures.length) {
      do this.renderer.initTexture(this.textures.pop()!);
      while (this.textures.length && performance.now() - t0 < BUDGET);
      this.fence.set();
      return false;
    }
    if (this.toDraw.length) {
      this.around(() => this.drawSome(this.toDraw.splice(-DRAW_CHUNK)));
      this.fence.set();
      return false;
    }
    return true;
  }

  private known = new WeakSet<ProgramLike>();

  private compileOne(o: THREE.Object3D) {
    const { renderer } = this;
    const props = renderer.properties;
    // compile は隠れている物まで組み立てるので、1 つだけを渡す。灯りは場面（第 3 引数）から数える
    const bag = { traverse: (f: (o: THREE.Object3D) => void) => f(o), traverseVisible: () => {} } as unknown as THREE.Object3D;
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    try {
      renderer.compile(bag, this.camera!, this.scene!);
    } finally {
      renderer.setRenderTarget(prev);
    }
    let draw = false;
    for (const m of materialsOf(o)) {
      const p = (props.get(m) as { currentProgram?: ProgramLike }).currentProgram;
      if (p && !this.known.has(p)) {
        this.known.add(p);
        this.programs.push(p);
        // 使うと告げておくと、描画の側が組み立てを終えるところまで進める（告げないと、初めて尋ねたときに画面を止めて組み立てる）
        renderer.state.useProgram(p.program);
      }
      for (const v of Object.values(m)) {
        const t = v as THREE.Texture | null;
        if (t?.isTexture && t.image && !t.isRenderTargetTexture && t.version > 0 && (props.get(t) as { __version?: number }).__version !== t.version && !this.textures.includes(t)) this.textures.push(t);
      }
      if (p && this.target) {
        const k = [p.id, m.side, m.transparent, m.depthWrite, m.depthTest, m.blending, m.polygonOffset, shapeKey(o)].join('|');
        if (!this.drawn.has(k)) {
          this.drawn.add(k);
          draw = true;
        }
      }
    }
    if (draw) this.toDraw.push(o);
  }

  /** 画面に出ない小さい絵に描く（灯りはすべて・物は some だけ） */
  private drawSome(some: THREE.Object3D[]) {
    const { renderer } = this;
    const scene = this.scene!;
    const cam = this.camera!.clone() as THREE.Camera;
    cam.layers.set(LAYER);
    const lights: THREE.Object3D[] = [];
    scene.traverseVisible((o) => {
      if ((o as THREE.Light).isLight && o.layers.test(this.camera!.layers)) lights.push(o);
    });
    const culled = some.map((o) => o.frustumCulled);
    const restoreShadow = keepShadowDue(renderer.shadowMap);
    const prev = renderer.getRenderTarget();
    try {
      for (const o of [...lights, ...some]) o.layers.enable(LAYER);
      for (const o of some) o.frustumCulled = false;
      renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(this.small());
      renderer.render(scene, cam);
    } finally {
      renderer.setRenderTarget(prev);
      restoreShadow();
      for (const o of [...lights, ...some]) o.layers.disable(LAYER);
      some.forEach((o, i) => (o.frustumCulled = culled[i]));
    }
  }
}
