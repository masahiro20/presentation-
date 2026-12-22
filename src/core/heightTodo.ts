/**
 * 図面の高さの書き込みのうち、図面だけでは決まらなかったもの（heightNotes の state: 'ask'）を、確かめる一覧に出す文と、押したら当てる直しにする。
 * もう直した所（部屋に高さが入った・階高や 1 階の床を変えた・立面図を足した）は出さない
 */
import type { BuildingModel, Floor, HeightNote, Room } from './types';
import { pointInPolygon } from './geometry';
import { effectiveStepCount } from './stairs';
import { floorName, settleBasement } from './basement';

export interface HeightTodo {
  level: number;
  note: HeightNote;
  /** 確認した記録（model.confirmed）のキー */
  key: string;
  title: string;
  detail: string;
  /** 図面の上の場所（家ぜんたいの書き込みは無し） */
  rects?: { minX: number; minY: number; maxX: number; maxY: number }[];
  /** 押したら当てる直し（値と範囲が書き込みから出せるときだけ） */
  fix?: { label: string; apply: (m: BuildingModel) => void };
}

const n = (v: number) => Math.round(v).toLocaleString('ja-JP');
const signed = (v: number) => `${v > 0 ? '+' : ''}${n(v)}`;
const roomsOf = (f: Floor, h: HeightNote): Room[] => (h.rooms ?? []).map((p) => f.rooms.find((r) => r.type !== 'void' && pointInPolygon(p, r.polygon))).filter((r): r is Room => !!r);
const restack = (m: BuildingModel) => {
  const ups = m.floors.filter((f) => f.level >= 1).sort((a, b) => a.level - b.level);
  for (let i = 1; i < ups.length; i++) ups[i].elevation = ups[i - 1].elevation + ups[i - 1].height;
  settleBasement(m);
};
const short = (names: string[]) => `${[...new Set(names)].slice(0, 4).join('・')}${new Set(names).size > 4 ? ` ほか ${new Set(names).size - 4} 室` : ''}`;

/** 階ごとの蹴上（昇る階段の階高 ÷ 段数）。揃っていれば null */
export function riserGap(m: BuildingModel): { level: number; riser: number; steps: number; read: boolean }[] | null {
  const rows = m.floors
    .filter((f) => f.level >= 1)
    .sort((a, b) => a.level - b.level)
    .flatMap((f) => {
      const s = f.stairs.find((x) => x.goesUp);
      if (!s) return [];
      const steps = effectiveStepCount(f.height, s);
      return [{ level: f.level, riser: f.height / steps, steps, read: !!(s.look?.steps ?? s.steps) }];
    });
  if (rows.length < 2) return null;
  const rs = rows.map((r) => r.riser);
  return Math.max(...rs) - Math.min(...rs) > 3 ? rows : null;
}

export function heightTodos(model: BuildingModel): HeightTodo[] {
  const out: HeightTodo[] = [];
  const fromElevation = !!model.heights;
  for (const f of model.floors)
    for (const h of f.heightNotes ?? []) {
      if (h.state !== 'ask') continue;
      const key = `height:${f.level}:${h.kind}:${h.text}`;
      if (model.confirmed?.[key]) continue;
      const quote = `図面の「${h.text}」`;
      const rooms = roomsOf(f, h);
      const spot = [{ minX: h.x - 500, maxX: h.x + 500, minY: h.y - 350, maxY: h.y + 350 }];
      const base = { level: f.level, note: h, key, rects: h.house ? undefined : spot };
      if (h.kind === 'lowCeiling') {
        if (rooms.length && rooms.every((r) => r.ceilingHeight != null)) continue;
        const left = rooms.filter((r) => r.ceilingHeight == null);
        out.push({
          ...base,
          title: `${floorName(f.level)}: 天井の低い所があります（${h.text}）`,
          detail: h.value != null && left.length ? `図面の線と矢印からは ${short(left.map((r) => r.name))} の範囲に見えます。3D は ${n(f.ceilingHeight)} mm のままです。範囲が違うときは、方眼で部屋を選んで天井の高さを入れてください` : h.value != null ? `どの部屋までの高さか、図面から決まりません。方眼で部屋を選んで天井の高さ ${n(h.value)} mm を入れてください` : '高さと範囲が書かれていません。方眼で部屋を選んで天井の高さを入れてください',
          ...(h.value != null && left.length
            ? {
                rects: left.map((r) => ({ minX: Math.min(...r.polygon.map((p) => p.x)), maxX: Math.max(...r.polygon.map((p) => p.x)), minY: Math.min(...r.polygon.map((p) => p.y)), maxY: Math.max(...r.polygon.map((p) => p.y)) })),
                fix: {
                  label: `この ${left.length} 室を ${n(h.value)} mm にする`,
                  apply: (m) => {
                    const g = m.floors.find((x) => x.level === f.level);
                    if (g) for (const r of roomsOf(g, h)) r.ceilingHeight ??= h.value;
                  },
                },
              }
            : {}),
        });
      } else if (h.kind === 'level') {
        if (rooms.some((r) => r.floorOffset)) continue;
        out.push({
          ...base,
          title: `${floorName(f.level)} ${h.rooms?.[0]?.name ?? ''}: ${quote}は床の高さですか`,
          detail: '床の高さか、ほかの寸法かが図面だけでは決まりません。3D の床は平らなままです',
          ...(h.value != null && rooms.length
            ? { fix: { label: `床を ${signed(h.value)} mm にする`, apply: (m) => { const g = m.floors.find((x) => x.level === f.level); if (g) for (const r of roomsOf(g, h)) r.floorOffset = h.value; } } }
            : {}),
        });
      } else if (h.kind === 'step') {
        if (rooms.some((r) => r.floorOffset)) continue;
        out.push({ ...base, title: `${floorName(f.level)} ${h.rooms?.[0]?.name ?? ''}: 床に段差があるようです（「${h.text}」の印）`, detail: '高さと範囲が書かれていないので、3D の床は平らなままです。方眼で段差のある所を部屋に分け、床の高さを入れてください' });
      } else if (h.kind === 'skip') {
        if (f.rooms.some((r) => r.floorOffset)) continue;
        out.push({ ...base, title: `${floorName(f.level)}: ${quote}の高さが分かりません`, detail: '高さが図面に無いので、3D の床は平らなままです。方眼でその部屋の床の高さを入れてください' });
      } else if (h.kind === 'story') {
        if (h.was != null && f.height !== h.was) continue;
        const ups = model.floors.filter((x) => x.level >= 1);
        out.push({
          ...base,
          title: `${quote}と、使っている階高 ${n(h.was ?? f.height)} mm が違います`,
          detail: fromElevation ? '立面図の寸法を使っています。どちらが正しいか確かめてください' : 'どの階の階高か書かれていません',
          ...(h.value != null
            ? {
                fix: {
                  label: fromElevation ? `${floorName(f.level)}を ${n(h.value)} mm にする` : `${ups.length} 階とも ${n(h.value)} mm にする`,
                  apply: (m) => {
                    for (const g of m.floors) if (g.level >= 1 && (!fromElevation || g.level === f.level)) g.height = h.value!;
                    restack(m);
                  },
                },
              }
            : {}),
        });
      } else if (h.kind === 'floor1' || h.kind === 'footing') {
        if (h.was != null && f.elevation !== h.was) continue;
        if (h.kind === 'footing' && fromElevation) continue;
        const to = h.value == null ? null : h.kind === 'floor1' ? h.value : (h.was ?? f.elevation) + h.value;
        out.push({
          ...base,
          title: h.kind === 'floor1' ? `${quote}と、立面図の 1 階の床 GL+${n(f.elevation)} が違います` : `1 階の床を高くする書き込みがあります（${h.text}）`,
          detail: h.kind === 'floor1' ? '立面図の寸法を使っています。どちらが正しいか確かめてください' : `3D の 1 階の床は GL+${n(f.elevation)} のままです。${to == null ? '高さが書かれていないので、「方位・高さ」で入れてください' : '言い切っていない書き方なので、決まっていれば下のボタンで上げてください'}`,
          ...(to != null ? { fix: { label: `1 階の床を GL+${n(to)} にする`, apply: (m) => { const g = m.floors.find((x) => x.level === f.level); if (g) g.elevation = to; restack(m); } } } : {}),
        });
      } else if (h.kind === 'riser') {
        const gap = riserGap(model);
        if (!gap || fromElevation) continue;
        const a = gap[0];
        const read = gap.every((r) => r.read);
        out.push({
          ...base,
          title: `階段の蹴上が階ごとに違います（${gap.map((r) => `${floorName(r.level)} ${n(r.riser)}`).join('・')} mm）`,
          detail: `${quote}と書かれています。${read ? `段数（${gap.map((r) => r.steps).join('・')} 段）が図面どおりなら、${gap.slice(1).map((r) => `${floorName(r.level)}の階高は約 ${n(a.riser * r.steps)} mm`).join('、')}で揃います（1 階の階高 ${n(a.riser * a.steps)} mm のとき）` : '階高か段数が決まったら、「方位・高さ」か 3D の階段で合わせてください'}`,
        });
      }
    }
  return out;
}
