/**
 * テスト用の最小の 3DS ライターと、合成の建物（壁に窓のあいた箱・庭に立つ独立壁に窓）。
 *
 * 3DS の名前はバイト列で書く（国産 CAD の書き出しは Shift_JIS の日本語名。Node には Shift_JIS のエンコーダが無いので、
 * よく使う語のバイト列を SJIS に持っておく）。
 * 1 つのオブジェクトに複数のマテリアルを割り当てられる（面ごとのマテリアル = MSH_MAT_GROUP。面の番号は連続していなくてよい）。
 *
 * 寸法は mm・Z-up（3DS の既定）。平面の x = 東、y = 北。
 */

const u16 = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(v);
  return b;
};
const i16 = (v: number) => {
  const b = Buffer.alloc(2);
  b.writeInt16LE(v);
  return b;
};
const u32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return b;
};
const f32 = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeFloatLE(v);
  return b;
};
const chunk = (id: number, ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([u16(id), u32(6 + body.length), body]);
};

/** 名前: 文字列（ASCII）またはバイト列（Shift_JIS など） */
export type TdsName = string | number[];
const nameBytes = (n: TdsName) => Buffer.concat([typeof n === 'string' ? Buffer.from(n, 'latin1') : Buffer.from(n), Buffer.alloc(1)]);

/** Shift_JIS のバイト列（CP932） */
export const SJIS = {
  ガラス: [0x83, 0x4b, 0x83, 0x89, 0x83, 0x58],
  透明ガラス: [0x93, 0xa7, 0x96, 0xbe, 0x83, 0x4b, 0x83, 0x89, 0x83, 0x58],
  /** 半角カナ（3DS の名前は短いので、半角で書き出す CAD がある） */
  半角ガラス: [0xb6, 0xde, 0xd7, 0xbd],
  窓: [0x91, 0x8b],
  外壁: [0x8a, 0x4f, 0x95, 0xc7],
  壁: [0x95, 0xc7],
  塀: [0x95, 0xbb],
  屋根: [0x89, 0xae, 0x8d, 0xaa],
  床: [0x8f, 0xb0],
  サッシ: [0x83, 0x54, 0x83, 0x62, 0x83, 0x56],
} as const;

export interface TdsMaterial {
  name: TdsName;
  /** 色 [r, g, b]（0..255） */
  color?: [number, number, number];
  /** 透明度 %（0 = 不透明。MAT_TRANSPARENCY の INT_PERCENTAGE） */
  transparency?: number;
}

type V3 = [number, number, number];
type Tri = [number, number, number];

export interface TdsPart {
  verts: V3[];
  faces: Tri[];
  /** この面に割り当てるマテリアル（materials の番号） */
  material: number;
}

export interface TdsObject {
  name: TdsName;
  parts: TdsPart[];
  /** 面を部品ごとにまとめず、部品をまたいで 1 面ずつ交互に並べる（マテリアルの面の番号が飛び飛びになる） */
  interleave?: boolean;
}

/** 軸に平行な箱（外向き・反時計回り） */
export function box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): { verts: V3[]; faces: Tri[] } {
  const verts: V3[] = [
    [x0, y0, z0],
    [x1, y0, z0],
    [x1, y1, z0],
    [x0, y1, z0],
    [x0, y0, z1],
    [x1, y0, z1],
    [x1, y1, z1],
    [x0, y1, z1],
  ];
  const q = (a: number, b: number, c: number, d: number): Tri[] => [
    [a, b, c],
    [a, c, d],
  ];
  const faces: Tri[] = [...q(0, 3, 2, 1), ...q(4, 5, 6, 7), ...q(0, 1, 5, 4), ...q(2, 3, 7, 6), ...q(3, 0, 4, 7), ...q(1, 2, 6, 5)];
  return { verts, faces };
}

/** 3DS のバイト列を作る */
export function writeTds(materials: TdsMaterial[], objects: TdsObject[]): ArrayBuffer {
  const mats = materials.map((m) =>
    chunk(
      0xafff,
      chunk(0xa000, nameBytes(m.name)),
      chunk(0xa020, chunk(0x0011, Buffer.from(m.color ?? [200, 200, 200]))),
      ...(m.transparency != null ? [chunk(0xa050, chunk(0x0030, i16(m.transparency)))] : []),
    ),
  );
  const objs = objects.map((o) => {
    // 頂点は部品ごとに足し、面は（interleave なら部品をまたいで交互に）並べる
    const verts: V3[] = [];
    const perPart: { tri: Tri; material: number }[][] = [];
    for (const p of o.parts) {
      const base = verts.length;
      verts.push(...p.verts);
      perPart.push(p.faces.map((f) => ({ tri: [f[0] + base, f[1] + base, f[2] + base] as Tri, material: p.material })));
    }
    const faces: { tri: Tri; material: number }[] = [];
    if (o.interleave) {
      const n = Math.max(...perPart.map((l) => l.length));
      for (let i = 0; i < n; i++) for (const l of perPart) if (l[i]) faces.push(l[i]);
    } else for (const l of perPart) faces.push(...l);
    if (verts.length > 65535 || faces.length > 65535) throw new Error('3DS の 1 オブジェクトは 65535 頂点・面まで');
    const groups = new Map<number, number[]>();
    faces.forEach((f, i) => {
      const g = groups.get(f.material);
      if (g) g.push(i);
      else groups.set(f.material, [i]);
    });
    const faceArray = chunk(
      0x4120,
      u16(faces.length),
      ...faces.map((f) => Buffer.concat([u16(f.tri[0]), u16(f.tri[1]), u16(f.tri[2]), u16(7)])),
      ...[...groups.entries()].map(([mi, idx]) => chunk(0x4130, nameBytes(materials[mi].name), u16(idx.length), ...idx.map(u16))),
    );
    const tri = chunk(0x4100, chunk(0x4110, u16(verts.length), ...verts.map((v) => Buffer.concat(v.map(f32)))), chunk(0x4160, ...[1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0].map(f32)), faceArray);
    return chunk(0x4000, nameBytes(o.name), tri);
  });
  const buf = chunk(0x4d4d, chunk(0x0002, u32(3)), chunk(0x3d3d, chunk(0x3d3e, u32(3)), chunk(0x0100, f32(1)), ...mats, ...objs));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

// ---------------------------------------------------------------------------
// 合成の建物
// ---------------------------------------------------------------------------

/** 合成の家の寸法 (mm)。平屋 8 m（東西）× 6 m（南北）、壁の高さ 2.7 m、壁厚 150。中心が原点、床の上面 z = 0 */
export const GLASS_HOUSE = {
  w: 8000,
  d: 6000,
  h: 2700,
  t: 150,
  /** 南の壁の窓（掃き出し）: x の範囲と高さ */
  south: { x0: -3000, x1: -600, z0: 200, z1: 2200 },
  /** 南の壁の窓（腰窓） */
  south2: { x0: 1500, x1: 2700, z0: 900, z1: 1900 },
  /** 北の壁の窓（腰窓。南の掃き出しと向かい合わない位置） */
  north: { x0: 1500, x1: 2700, z0: 900, z1: 1900 },
  /** 庭の独立壁（家の南 3.5 m。東西 4 m・高さ 2.4 m・厚 150）と、その窓 */
  fence: { y: -6500, x0: -2000, x1: 2000, h: 2400, win: { x0: -800, x1: 800, z0: 900, z1: 1900 } },
} as const;

export type GlassVariant =
  /** ガラスは別のオブジェクト。マテリアル名が Shift_JIS の「ガラス」・不透明（名前でしか分からない） */
  | 'sjis-name'
  /** ガラスは別のオブジェクト。名前は手がかりなし（mat07）・透明度 50 % */
  | 'transparency'
  /** ガラスは壁と同じオブジェクトの中（面ごとにマテリアルが違い、面の番号は飛び飛び）。マテリアル名は半角カナの「ｶﾞﾗｽ」 */
  | 'multi-material'
  /** ガラスの面が無い（壁に穴があいているだけ） */
  | 'holes'
  /** ガラスは別のオブジェクトだが、名前にも透明度にも手がかりが無い（手で指定するしかない） */
  | 'opaque-unknown'
  /**
   * 国産 CAD の書き出しによくある形: 名前はすべて ASCII の連番（マテリアル PM1…、オブジェクト 00001…）で、語の手がかりが無い。
   * ガラスは透明度 80 % のマテリアルで、サッシのオブジェクトの中の一部の面（枠の面と交互に並ぶ）
   */
  | 'cad-serial';

/**
 * 壁に窓のあいた箱（床・屋根・4 面の壁・サッシの枠・ガラス）と、庭に立つ独立壁（窓あき・ガラス入り）。
 * ガラスは厚み 10 mm の箱（表と裏の 2 枚の面がある）。枠は見付け 50 mm
 */
export function glassHouseTds(variant: GlassVariant): ArrayBuffer {
  const H = GLASS_HOUSE;
  const glassMat: TdsMaterial =
    variant === 'sjis-name'
      ? { name: SJIS.ガラス as unknown as number[], color: [180, 200, 210] }
      : variant === 'transparency'
        ? { name: 'mat07', color: [180, 200, 210], transparency: 50 }
        : variant === 'multi-material'
          ? { name: SJIS.半角ガラス as unknown as number[], color: [180, 200, 210], transparency: 60 }
          : variant === 'cad-serial'
            ? { name: 'PM36', color: [255, 255, 255], transparency: 80 }
            : { name: 'mat07', color: [180, 200, 210] };
  const serial = variant === 'cad-serial';
  const materials: TdsMaterial[] = [
    { name: serial ? 'PM2' : (SJIS.外壁 as unknown as number[]), color: [240, 236, 228] },
    { name: serial ? 'PM7' : (SJIS.屋根 as unknown as number[]), color: [90, 94, 102] },
    { name: serial ? 'PM34' : (SJIS.サッシ as unknown as number[]), color: [40, 40, 40] },
    glassMat,
  ];
  const WALL = 0;
  const ROOF = 1;
  const FRAME = 2;
  const GLASS = 3;
  const hx = H.w / 2;
  const hy = H.d / 2;
  const part = (b: { verts: V3[]; faces: Tri[] }, material: number): TdsPart => ({ ...b, material });
  /** x 方向に延びる壁（y0..y1 の厚み）に窓の穴をあけた箱の集まり */
  const wallX = (y0: number, y1: number, x0: number, x1: number, top: number, holes: { x0: number; x1: number; z0: number; z1: number }[]): TdsPart[] => {
    const out: TdsPart[] = [];
    const hs = [...holes].sort((a, b) => a.x0 - b.x0);
    let cur = x0;
    for (const hole of hs) {
      if (hole.x0 > cur) out.push(part(box(cur, hole.x0, y0, y1, 0, top), WALL));
      if (hole.z0 > 0) out.push(part(box(hole.x0, hole.x1, y0, y1, 0, hole.z0), WALL));
      if (hole.z1 < top) out.push(part(box(hole.x0, hole.x1, y0, y1, hole.z1, top), WALL));
      cur = hole.x1;
    }
    if (cur < x1) out.push(part(box(cur, x1, y0, y1, 0, top), WALL));
    return out;
  };
  /** 窓の枠（四方・見付け 50）とガラス（厚 10）。壁の厚みの中ほどに置く */
  const windowParts = (yc: number, hole: { x0: number; x1: number; z0: number; z1: number }): { frame: TdsPart[]; glass: TdsPart | null } => {
    const fw = 50;
    const fy0 = yc - 35;
    const fy1 = yc + 35;
    const frame = [
      part(box(hole.x0, hole.x1, fy0, fy1, hole.z0, hole.z0 + fw), FRAME),
      part(box(hole.x0, hole.x1, fy0, fy1, hole.z1 - fw, hole.z1), FRAME),
      part(box(hole.x0, hole.x0 + fw, fy0, fy1, hole.z0 + fw, hole.z1 - fw), FRAME),
      part(box(hole.x1 - fw, hole.x1, fy0, fy1, hole.z0 + fw, hole.z1 - fw), FRAME),
    ];
    const glass = variant === 'holes' ? null : part(box(hole.x0 + fw, hole.x1 - fw, yc - 5, yc + 5, hole.z0 + fw, hole.z1 - fw), GLASS);
    return { frame, glass };
  };
  const objects: TdsObject[] = [];
  objects.push({ name: SJIS.床 as unknown as number[], parts: [part(box(-hx, hx, -hy, hy, -150, 0), WALL)] });
  objects.push({ name: SJIS.屋根 as unknown as number[], parts: [part(box(-hx - 300, hx + 300, -hy - 300, hy + 300, H.h, H.h + 200), ROOF)] });
  // 東西の壁（窓なし）
  objects.push({ name: 'wall_w', parts: [part(box(-hx, -hx + H.t, -hy, hy, 0, H.h), WALL)] });
  objects.push({ name: 'wall_e', parts: [part(box(hx - H.t, hx, -hy, hy, 0, H.h), WALL)] });
  const sides: { name: string; y0: number; y1: number; holes: { x0: number; x1: number; z0: number; z1: number }[] }[] = [
    { name: 'wall_s', y0: -hy, y1: -hy + H.t, holes: [H.south, H.south2] },
    { name: 'wall_n', y0: hy - H.t, y1: hy, holes: [H.north] },
  ];
  let gi = 0;
  for (const s of sides) {
    const wallParts = wallX(s.y0, s.y1, -hx + H.t, hx - H.t, H.h, [...s.holes]);
    const wins = s.holes.map((hole) => windowParts((s.y0 + s.y1) / 2, hole));
    if (variant === 'multi-material') {
      // 壁・枠・ガラスを 1 つのオブジェクトに（面の番号は交互）
      objects.push({ name: s.name, parts: [...wallParts, ...wins.flatMap((w) => [...w.frame, ...(w.glass ? [w.glass] : [])])], interleave: true });
    } else if (serial) {
      // 壁は壁、窓は「枠 ＋ ガラス」で 1 つのオブジェクト（面は交互）
      objects.push({ name: s.name, parts: wallParts });
      for (const w of wins) objects.push({ name: `sash_${gi++}`, parts: [...w.frame, ...(w.glass ? [w.glass] : [])], interleave: true });
    } else {
      objects.push({ name: s.name, parts: wallParts });
      for (const w of wins) {
        objects.push({ name: `sash_${gi}`, parts: w.frame });
        // 名前にも手がかりを与えない（pane ではなく part）。sjis-name はマテリアル名、transparency は透明度だけが手がかり
        if (w.glass) objects.push({ name: `part_${gi}`, parts: [w.glass] });
        gi++;
      }
    }
  }
  // 庭の独立壁（両側とも屋外）と窓
  const F = H.fence;
  const fy0 = F.y - H.t / 2;
  const fy1 = F.y + H.t / 2;
  const fenceWall = wallX(fy0, fy1, F.x0, F.x1, F.h, [F.win]);
  const fw = windowParts(F.y, F.win);
  if (variant === 'multi-material') objects.push({ name: SJIS.塀 as unknown as number[], parts: [...fenceWall, ...fw.frame, ...(fw.glass ? [fw.glass] : [])], interleave: true });
  else if (serial) {
    objects.push({ name: 'fence', parts: fenceWall });
    objects.push({ name: 'sash_f', parts: [...fw.frame, ...(fw.glass ? [fw.glass] : [])], interleave: true });
  } else {
    objects.push({ name: SJIS.塀 as unknown as number[], parts: fenceWall });
    objects.push({ name: 'sash_f', parts: fw.frame });
    if (fw.glass) objects.push({ name: 'part_f', parts: [fw.glass] });
  }
  // 連番の名前に付け替える（00001, 00002, …。語の手がかりを残さない）
  if (serial) objects.forEach((o, i) => (o.name = (i + 1).toString(36).padStart(5, '0')));
  return writeTds(materials, objects);
}
