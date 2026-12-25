/**
 * 図面の高さの書き込みのうち、図面だけでは決まらなかったもの（heightNotes の state: 'ask'）を、確かめる一覧に出す文と、押したら当てる直しにする。
 * もう直した所（部屋に高さが入った・階高や 1 階の床を変えた・立面図を足した）は出さない
 */
import type { BuildingModel, Floor, HeightNote, Room } from './types';
import { pointInPolygon } from './geometry';
import { effectiveStepCount } from './stairs';
import { floorName, settleBasement } from './basement';
import { MID_FLOOR_THICK, midBox, midFlights, midLevelsOf, midOffset, riseAbove, stairRiseMm } from './midLevels';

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
      const rise = stairRiseMm(s, f, f.height);
      const steps = effectiveStepCount(rise, s);
      return [{ level: f.level, riser: rise / steps, steps, read: !!(s.look?.steps ?? s.steps ?? s.flights) }];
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
      if (h.kind === 'mid') {
        if (midLevelsOf(model.floors[model.floors.indexOf(f) - 1]).length) continue;
        out.push({ ...base, title: `${floorName(f.level)}: 階段の途中に、高さの違う床（中間のホール・スキップフロア）があるようです`, detail: 'UP・DN の向き合う 2 つの段の列の間に床が描かれています。下の階からの段のつながりか段数が図から読めないので、3D には作っていません。図面と見比べてください' });
      } else if (h.kind === 'lowCeiling') {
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
      } else if (h.kind === 'storyFit') {
        // 階高を直した・立面図を足した・部屋の天井高を下げたら出さない
        if (h.value == null || f.height !== h.value || fromElevation) continue;
        out.push({
          ...base,
          title: `${floorName(f.level)}の階高 ${n(h.value)} mm は推定です`,
          detail: `階高は図面に書かれていません。標準の ${n(h.was ?? 2900)} mm では、図面の天井高（${h.text}）が納まらないので、天井高 ＋ 300 mm にしています。建物の高さが変わるので、立面図・矩計図の寸法で確かめてください（「方位・高さ」で直せます）`,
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
  out.push(...midTodos(model));
  return out;
}

/** 途中の高さの床（core/midLevels.ts）のうち、図面から決まらないこと: 高さ（段数からの推定）・床の下の使い方・床に向く戸の先の高さ */
function midTodos(model: BuildingModel): HeightTodo[] {
  const out: HeightTodo[] = [];
  model.floors.forEach((f, i) => {
    const up = model.floors[i + 1];
    if (!up) return;
    const rise = riseAbove(model, f);
    for (const m of midLevelsOf(f)) {
      const h = midOffset(m, rise);
      const b = midBox(m.polygon);
      const name = `${floorName(f.level)}と${floorName(up.level)}の間の${m.name ?? '床'}`;
      const add = (what: string, level: number, title: string, detail: string, rects = [b]) => {
        const key = `height:${level}:mid-${what}:${m.id}`;
        if (model.confirmed?.[key]) return;
        out.push({ level, key, title, detail, rects, note: { kind: 'mid', state: 'ask', text: m.name ?? m.id, x: Math.round((b.minX + b.maxX) / 2), y: Math.round((b.minY + b.maxY) / 2) } });
      };
      if (m.risers) add('height', f.level, `${name}の高さ +${n(h)} mm は、図の段数から推定しています`, `${floorName(f.level)}の床から ${m.risers.below} 段、そこから ${m.risers.total - m.risers.below} 段で${floorName(up.level)}（蹴上 約 ${n(rise / m.risers.total)} mm）。床の高さは図面に書かれていないので、断面図・矩計図で確かめてください`);
      const head = h - MID_FLOOR_THICK;
      const pass = midFlights(f, m).into.length ? '。階段の昇り口がこの床の下にかかるときは、頭が当たらないかも見てください' : '';
      add('under', f.level, `${name}の下（高さ 約 ${n(head)} mm）の使い方が、図面から決まりません`, `床の厚みを ${n(MID_FLOOR_THICK)} mm と見ています。通路・収納・ふさぐ、のどれか図面に書かれていないので、3D は${floorName(f.level)}の図のまま（ふさがず）にしています${head < 2000 ? pass : ''}`);
      for (const id of m.askDoors ?? []) {
        const o = up.openings.find((q) => q.id === id);
        const w = o && up.walls.find((q) => q.id === o.wallId);
        if (!o || !w) continue;
        const L = Math.hypot(w.b.x - w.a.x, w.b.y - w.a.y) || 1;
        const at = (t: number) => ({ x: w.a.x + ((w.b.x - w.a.x) * t) / L, y: w.a.y + ((w.b.y - w.a.y) * t) / L });
        const [p, q] = [at(o.t0), at(o.t1)];
        add(`door-${id}`, up.level, `${name}に向いた戸の、先の部屋の床の高さが分かりません`, `戸は${floorName(up.level)}の図にあり、途中の床からは約 ${n(rise - h)} mm 高い所になります。先の部屋が途中の高さなのか、${floorName(up.level)}の高さなのかを確かめてください。3D は${floorName(up.level)}の高さのままです`, [{ minX: Math.min(p.x, q.x) - 150, maxX: Math.max(p.x, q.x) + 150, minY: Math.min(p.y, q.y) - 150, maxY: Math.max(p.y, q.y) + 150 }]);
      }
    }
  });
  return out;
}
