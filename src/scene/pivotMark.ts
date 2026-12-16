/**
 * 回している間、軸の位置に出す小さな印（どこを中心に回っているかが分かる）。
 * 3D の中ではなく画面の上に重ねる印なので、保存する画像・動画（キャンバスから作る）には写らない。
 */
import * as THREE from 'three';

export class PivotMark {
  private el: HTMLDivElement | null = null;

  constructor(private container: HTMLElement) {}

  /** point = 軸（null で消す）。カメラの後ろ・画面の外にあるときは出さない */
  update(point: THREE.Vector3 | null, camera: THREE.Camera) {
    if (!point) {
      this.hide();
      return;
    }
    const q = point.clone().project(camera);
    if (q.z > 1 || Math.abs(q.x) > 1.02 || Math.abs(q.y) > 1.02) {
      this.hide();
      return;
    }
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.className = 'pivot-mark';
      // 白い輪＋細い暗い縁: 明るい壁の上でも、暗い屋根の上でも見える
      this.el.style.cssText =
        'position:absolute;left:0;top:0;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;border:1.5px solid #fff;background:rgba(32,32,32,.3);box-shadow:0 0 0 1px rgba(0,0,0,.45);pointer-events:none;z-index:3;display:none';
      this.container.appendChild(this.el);
    }
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.el.style.transform = `translate(${(((q.x + 1) / 2) * w).toFixed(1)}px,${(((1 - q.y) / 2) * h).toFixed(1)}px)`;
    if (this.el.style.display !== 'block') this.el.style.display = 'block';
  }

  private hide() {
    if (this.el && this.el.style.display !== 'none') this.el.style.display = 'none';
  }
}
