/**
 * 寸法で作る造作（core/joinery.ts）を 3D にする。板の一覧は joineryParts が正で、ここでは材料と面取りだけを決める（寸法は変えない）。
 * 壁に沿う向き along・部屋側 inward・原点（壁の面・床）は、家具の Frame と同じ
 */
import type * as THREE from 'three';
import { joineryParts, normalizeJoinery, type JoineryPart } from '../core/joinery';
import type { JoineryFinish, JoinerySpec } from '../core/types';
import type { MeshBuilder } from './meshBuilder';

const FINISH_KEY: Record<JoineryFinish, string> = { wood: 'f.wood', paint: 'int.door', cabinet: 'f.cabinet', stone: 'f.counter', metal: 'f.paintBlack' };
const MM = 0.001;
/** 見える角の面取り（mm）。扉・天板・棚板。箱の中身・見えない板は付けない */
const CHAMFER: Partial<Record<JoineryPart['role'], number>> = { top: 3, door: 2.1, drawer: 2.1, shelf: 2.1, side: 2.1 };

export interface JoineryPlace { origin: THREE.Vector3; along: THREE.Vector3; inward: THREE.Vector3 }

export function drawJoinery(mb: MeshBuilder, at: JoineryPlace, raw: JoinerySpec) {
  const s = normalizeJoinery(raw);
  const put = (key: string, p: Omit<JoineryPart, 'role' | 'finish'>, r = 0) => {
    const c = at.origin.clone().addScaledVector(at.along, ((p.u0 + p.u1) / 2) * MM).addScaledVector(at.inward, ((p.v0 + p.v1) / 2) * MM);
    c.y = at.origin.y + p.y0 * MM;
    const [w, h, d] = [(p.u1 - p.u0) * MM, (p.y1 - p.y0) * MM, (p.v1 - p.v0) * MM];
    // 面取りは、板の厚みの 1/4 まで。薄い板は角のまま
    if (r && Math.min(w, h, d) > r * MM * 4) mb.roundedBox(key, c, at.along, w, h, d, r * MM, 1);
    else mb.box(key, c, at.along, w, h, d);
  };
  const parts = joineryParts(s);
  const closed = s.rows.length > 0 && s.rows.every((r) => r.front !== 'open');
  for (const p of parts) {
    // 扉で全部閉じる収納の中の棚・仕切りは見えないので描かない（外形を決める側板・天地・背板は描く）
    if (closed && (p.role === 'divider' || (p.role === 'shelf' && p.y1 < s.base + s.h - s.topFill - s.topT - 1))) continue;
    const key = p.finish === 'shadow' ? 'int.shadowGap' : s.kind === 'kitchenWall' && p.role === 'wall' ? 'int.wall' : FINISH_KEY[p.finish];
    put(key, p, CHAMFER[p.role] ?? 0);
  }
  // 扉の隙間の奥は暗く見せる（隙間から箱の中の明るい面が見えないように）
  const faces = parts.filter((p) => p.role === 'door' || p.role === 'drawer');
  const rows = new Map<string, JoineryPart[]>();
  for (const f of faces) rows.set(`${f.y0}`, [...(rows.get(`${f.y0}`) ?? []), f]);
  const spans = [...rows.values()].map((fs) => ({ y0: Math.min(...fs.map((f) => f.y0)), y1: Math.max(...fs.map((f) => f.y1)) })).sort((a, b) => a.y0 - b.y0);
  for (const [i, r] of spans.entries()) {
    const up = spans[i + 1];
    const y1 = up && up.y0 - r.y1 < s.gap + 1 ? up.y0 : r.y1;
    put('int.shadowGap', { u0: Math.min(...faces.map((f) => f.u0)) + 2.5, u1: Math.max(...faces.map((f) => f.u1)) - 2.5, v0: faces[0].v0 - 1, v1: faces[0].v0 + 1, y0: r.y0 + (i ? 0 : 2.5), y1: y1 - (up ? 0 : 2.5) });
  }
  if (s.kind === 'tvboard' && s.tv) {
    // 壁掛けのテレビ（16:9。画面の対角 = 型 × 25.4mm）。中心の高さは座った目の高さ 1,050 か、台の上 120 の高い方
    const w = s.tv * 25.4 * 0.8716;
    const h = s.tv * 25.4 * 0.4903;
    const mid = Math.max(1050, s.base + s.h + 120 + h / 2);
    put('f.screen', { u0: -w / 2, u1: w / 2, v0: 30, v1: 65, y0: mid - h / 2, y1: mid + h / 2 });
  }
}

/** コンセント・スイッチのプレート（幅 70 × 高さ 120mm） */
export function drawOutlet(mb: MeshBuilder, at: JoineryPlace, h: number, kind: 'outlet' | 'switch' = 'outlet') {
  const box = (key: string, w: number, hh: number, d: number, y: number, v: number) => {
    const c = at.origin.clone().addScaledVector(at.inward, (v + d / 2) * MM);
    c.y = at.origin.y + (y - hh / 2) * MM;
    mb.box(key, c, at.along, w * MM, hh * MM, d * MM);
  };
  box('f.white', 70, 120, 7, h, 0);
  if (kind === 'switch') box('f.steelWhite', 44, 92, 4, h, 7);
  else for (const dy of [-22, 22]) box('f.steelWhite', 34, 30, 2, h + dy, 7);
}
