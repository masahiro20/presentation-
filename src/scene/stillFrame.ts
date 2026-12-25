import * as THREE from 'three';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';
import { GlFence, type FenceGL } from './glFence';

/**
 * 止まった絵（後処理込みの 1 枚）を、段ごとに分けて画面の外に描き、できあがってから画面に写す。
 *
 * GPU の無い機械では 1 枚に数秒かかり、画面に直接描くと、その間はボタンも押せなかった（チケット 53）。
 * 段の並び・計算は EffectComposer.render と同じで、最後の段の出力先だけを画面と同じ 8 ビットの控えに替える。写すのは 1 画素ずつの写しなので絵は同じ。
 * globalThis.__NO_STILL_STEPS = true で、いちどに描く（元の動き）。
 */
export const stillStepsOff = () => !!(globalThis as { __NO_STILL_STEPS?: boolean }).__NO_STILL_STEPS;

export class StillFrame {
  private hold: THREE.WebGLRenderTarget | null = null;
  private copy: ShaderPass | null = null;
  private next = -1;
  private readonly fence: GlFence;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly composer: EffectComposer,
  ) {
    this.fence = new GlFence(renderer.getContext() as unknown as FenceGL);
  }

  /** 描いている途中か */
  get active() {
    return this.next >= 0;
  }

  begin() {
    this.next = 0;
  }

  /** 途中でやめる（場面・カメラ・大きさが変わった） */
  cancel() {
    this.next = -1;
    this.fence.clear();
  }

  /** 次の段へ進める（毎コマ呼ぶ）。画面に写し終えたら true。beforePresent は写す直前に呼ぶ */
  step(beforePresent?: () => void): boolean {
    if (!this.active) return false;
    if (!stillStepsOff()) return this.fence.done() && this.one(beforePresent);
    while (!this.one(beforePresent));
    return true;
  }

  private one(beforePresent?: () => void): boolean {
    const { renderer, composer } = this;
    const passes = composer.passes;
    while (this.next < passes.length && !passes[this.next].enabled) this.next++;
    const prev = renderer.getRenderTarget();
    try {
      if (this.next >= passes.length) {
        beforePresent?.();
        this.present();
        this.cancel();
        return true;
      }
      const i = this.next++;
      const pass = passes[i];
      const last = !passes.slice(i + 1).some((p) => p.enabled);
      pass.renderToScreen = false;
      const { readBuffer: read, writeBuffer: write } = composer;
      // 出力先を選べない段（needsSwap でない段）は、読む側の控えに描き足す
      pass.render(renderer, last && pass.needsSwap ? this.holdFor(read) : write, read, 0, false);
      if (pass.needsSwap && !last) composer.swapBuffers();
      this.fence.set();
      return false;
    } finally {
      renderer.setRenderTarget(prev);
    }
  }

  private holdFor(like: THREE.WebGLRenderTarget) {
    if (!this.hold) this.hold = new THREE.WebGLRenderTarget(like.width, like.height, { type: THREE.UnsignedByteType, depthBuffer: false });
    this.hold.setSize(like.width, like.height);
    return this.hold;
  }

  private present() {
    if (!this.copy) {
      this.copy = new ShaderPass(CopyShader);
      this.copy.material.blending = THREE.NoBlending;
      this.copy.renderToScreen = true;
    }
    // 最後の段が needsSwap でないときは composer の控えに絵がある
    const lastPass = [...this.composer.passes].reverse().find((p) => p.enabled);
    const src = lastPass?.needsSwap ? this.hold! : this.composer.readBuffer;
    this.copy.render(this.renderer, src, src, 0, false);
  }

  dispose() {
    this.cancel();
    this.hold?.dispose();
    this.copy?.dispose();
  }
}
