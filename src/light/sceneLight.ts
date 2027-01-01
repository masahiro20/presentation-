/**
 * 焼いた光を、いまの 3D に貼る・外す（スイッチ bakedLight）。
 *
 * 貼るのは、いまの形と光の条件から作った照合値が、焼いたときと同じときだけ。壁・窓・造作・家具・日時を変えたら、その場で今までの軽い光に戻し、
 * 「光が古い」と知らせる（焼き直しは画面の外＝Blender）。素材の色だけを変えたときは、そのまま使う（床の色が壁に映る分の誤差は残る）。
 */
import * as THREE from 'three';
import { pointInPolygon } from '../core/geometry';
import { focusOn } from '../core/focusSwitches';
import type { Viewer } from '../scene/viewer';
import type { LightPack } from './bakedLight';
import { bakedUniforms, installAgxLook, useLight } from './bakedShader';
import { planLight } from './lightJob';

export type LightState = 'none' | 'on' | 'stale';

/** 部屋の光の平均を、この値にそろえる（露出 1.9・AgX で、白い壁が明るく、グレーの壁が中間の明るさに写る） */
const EXPOSURE_KEY = 0.68;
/** 色の寄りを戻す割合（0 = 戻さない、1 = 灰色にそろえる） */
const WHITE_BALANCE = 0.75;
/** 夕方・夜は、昼より落とし、灯りの暖かい色も残す（[明るさの倍率, 色を戻す割合]）。昼と同じにそろえると、夜の部屋が昼のように白く写る */
const MOOD: Partial<Record<string, [number, number]>> = { evening: [0.68, 0.5], night: [0.48, 0.45] };
/** 室内を外から見るときの倍率（昼は 1.5） */
const OUTSIDE: Partial<Record<string, number>> = { evening: 0.8, night: 0.6 };
const ZERO = new THREE.Vector3();
const lum = (c: THREE.Vector3) => 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z;

export class SceneLight {
  pack: LightPack | null = null;
  state: LightState = 'none';
  onChange: (() => void) | null = null;

  /** 敷地の緯度・経度（太陽の向きに使う）。画面の側が、案件の敷地を返すものに替える。無ければ名古屋 */
  place: () => { lat: number; lon: number } = () => ({ lat: 35.17, lon: 136.91 });
  /** 形と条件の照合値が合っているか（太陽の向きは別に見る） */
  private matched = false;
  private sunDir = new THREE.Vector3();

  constructor(private readonly v: Viewer) {
    if (focusOn('bakedLight')) installAgxLook();
  }

  /** 焼いた光が効いているか（カメラが室内のときに、画面の光の配分を替える） */
  get on(): boolean {
    return this.state === 'on';
  }

  /** 形は合っていて、画面の太陽だけが違う（日照の画面など）。計算し直しは要らない */
  get sunOnly(): boolean {
    return this.matched && this.state !== 'on';
  }

  /** いまいる部屋（画面の側が入れる） */
  room: string | null = null;

  set(pack: LightPack | null) {
    this.pack?.map.dispose();
    this.pack?.volume.dispose();
    this.pack = pack;
    this.roomAvg.clear();
    this.refresh();
    if (this.matched) this.v.setSunDirection(this.sunDir);
  }

  /** 構図が望む太陽を、焼いた光があれば焼いた日時の太陽に替える */
  sunFor(dir: THREE.Vector3): THREE.Vector3 {
    return this.matched ? this.sunDir.clone() : dir;
  }

  /** 形・時間帯が変わったあとに呼ぶ。照合値が合えば貼り、合わなければ外す */
  refresh() {
    if (!focusOn('bakedLight')) return;
    this.matched = false;
    if (this.pack && this.v.state) {
      const plan = planLight(this.v);
      this.matched = plan.job.fingerprint === this.pack.fingerprint;
      if (this.matched) {
        this.sunDir.fromArray(plan.job.conditions.sun.dir).normalize();
        plan.meshes.forEach((m, i) => m?.geometry.setAttribute('bakeUv', new THREE.BufferAttribute(plan.layout.uv[i], 3)));
      }
    }
    this.sync();
  }

  /** 太陽が焼いた日時の向きにある間だけ効かせる（日照の画面などで日時を変えたら、その場で軽い光に戻す） */
  sync() {
    const was = this.state;
    const night = this.pack?.conditions.tod === 'night';
    this.state = !this.pack || !this.v.state ? 'none' : this.matched && (night || this.sunDir.angleTo(this.v.sunDir) < 0.005) ? 'on' : 'stale';
    useLight(this.state === 'on' ? this.pack : null);
    this.hidePlanes();
    if (was === this.state) return;
    this.v.relight();
    this.onChange?.();
  }

  /** 照明が壁・床に落とす光の「絵の板」。焼いた光には、その照明の光がもう入っているので、二重にならないように隠す */
  private planes: THREE.Material[] = [];
  private hidePlanes() {
    for (const m of this.planes) m.visible = true;
    this.planes = [];
    if (this.state !== 'on') return;
    for (const k of ['f.coveGlow', 'f.coveGlowScallop', 'f.coveGlowScallop:main']) {
      const m = this.v.registry.get(k);
      if (!m?.visible) continue;
      m.visible = false;
      this.planes.push(m);
    }
  }

  private roomAvg = new Map<string, THREE.Vector3>();
  /** 部屋の中の「光の点」の平均の色（明るさは対数の平均。日だまりに引っぱられない） */
  private average(roomId: string): THREE.Vector3 | null {
    const hit = this.roomAvg.get(roomId);
    if (hit) return hit;
    const ri = this.v.state?.meta.rooms.find((r) => r.room.id === roomId);
    if (!ri) return null;
    const { grid, volume } = this.pack!;
    const px = volume.image.data as unknown as Uint16Array;
    const [nx, ny, nz] = grid.n;
    const top = ri.floorY + (ri.floor.ceilingHeight ?? 2400) / 1000;
    const c = new THREE.Vector3();
    let log = 0;
    let n = 0;
    for (let z = 0; z < nz; z++)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++) {
          const p = [grid.min[0] + x * grid.step, grid.min[1] + y * grid.step, grid.min[2] + z * grid.step];
          if (p[1] < ri.floorY + 0.3 || p[1] > top || !pointInPolygon({ x: p[0], y: p[2] }, ri.poly)) continue;
          const q = new THREE.Vector3();
          let ok = true;
          for (let a = 0; a < 6; a++) {
            const i = (((a * nz + z) * ny + y) * nx + x) * 4;
            if (px[i + 3] === 0) ok = false;
            q.x += THREE.DataUtils.fromHalfFloat(px[i]) / 6;
            q.y += THREE.DataUtils.fromHalfFloat(px[i + 1]) / 6;
            q.z += THREE.DataUtils.fromHalfFloat(px[i + 2]) / 6;
          }
          if (!ok) continue;
          c.add(q);
          log += Math.log(Math.max(1e-5, lum(q)));
          n++;
        }
    if (!n) return null;
    c.multiplyScalar(Math.exp(log / n) / Math.max(1e-6, lum(c)));
    this.roomAvg.set(roomId, c);
    return c;
  }

  /**
   * 部屋の光の倍率（露出と色の補正）。部屋ごとに固定で、見回しても変わらない。
   *  - 明るさ: 焼いた光の平均から決めた値に、手直し（design.roomExposure）を掛ける。暗い部屋ほど上げるが、廊下や納戸を居間と同じ明るさにはしない
   *  - 色: 木の床や低い太陽の照り返しで黄色く寄った分を、写真のホワイトバランスと同じに途中まで戻す
   */
  gain(roomId: string | null | 'outside'): THREE.Vector3 {
    // 外から見るとき: 部屋ごとに持ち上げない。焼いた光は外の光と同じ物差しなので、昼は暗い窓、夜は灯りのともる窓に見える
    if (roomId === 'outside') return new THREE.Vector3().setScalar(OUTSIDE[this.pack!.conditions.tod] ?? 1.5);
    const rooms = this.v.state?.meta.rooms ?? [];
    const best = Math.max(...rooms.map((r) => lum(this.average(r.room.id) ?? ZERO)), 1e-4);
    const a = (roomId && this.average(roomId)) || null;
    const l = Math.max(a ? lum(a) : best, best * 0.01);
    const [dim, wb] = MOOD[this.pack!.conditions.tod] ?? [1, WHITE_BALANCE];
    const g = ((EXPOSURE_KEY * dim) / l) * (l / best) ** 0.05 * 2 ** (this.v.design.roomExposure?.[`${roomId}:${this.pack!.conditions.tod}`] ?? 0);
    const out = new THREE.Vector3(g, g, g);
    if (a) {
      const k = (c: number) => (lum(a) / Math.max(1e-6, c)) ** wb;
      out.set(g * k(a.x), g * k(a.y), g * k(a.z));
      out.multiplyScalar((g * lum(a)) / lum(out.clone().multiply(a)));
    }
    return out;
  }

  /** 焼いたあとに大きく色を替えた部位（壁に映る色が合わなくなる）。CIE の明るさで 12 以上、または面積の大きい床・壁だけ */
  recolored(): string[] {
    if (!this.on) return [];
    const was = this.pack!.colors;
    const now = planLight(this.v).job.materials;
    const L = (c: number[]) => 116 * Math.cbrt(Math.max(0.009, 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2])) - 16;
    return Object.keys(now).filter((k) => /^int\.(floor|wall|ceiling|accent|entranceFloor|wetFloor)/.test(k) && was[k] && Math.abs(L(now[k].color) - L(was[k])) > 12);
  }

  get uniforms() {
    return bakedUniforms;
  }
}
