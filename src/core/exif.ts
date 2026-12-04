/**
 * JPEG の EXIF から、写真を撮った位置・向き・画角に要るものだけを読む（ライブラリを使わない小さな読み手）。
 *  - GPS の緯度・経度（GPSLatitude / GPSLongitude と N・S・E・W）
 *  - 撮った向き（GPSImgDirection: 真北または磁北から時計回りの度）
 *  - 35mm 判に換算した焦点距離（FocalLengthIn35mmFilm）→ 画角
 *  - 向きの印（Orientation: 縦写真・横写真）
 * 読めないもの・無いものは undefined（iPhone は「位置情報」を切っていると GPS が入らない）
 */

export interface PhotoExif {
  lat?: number;
  lon?: number;
  /** 撮った向き（度。真北から時計回り） */
  direction?: number;
  directionRef?: 'T' | 'M';
  /** 35mm 判換算の焦点距離 (mm) */
  focal35?: number;
  /** 1 = そのまま、6 / 8 = 90° 回す（縦写真） */
  orientation?: number;
  /** 撮影日時（"2026:11:20 10:15:00"） */
  dateTime?: string;
}

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };

/** JPEG（ArrayBuffer）の EXIF を読む。JPEG でない・EXIF が無ければ {} */
export function readExif(buf: ArrayBuffer): PhotoExif {
  const v = new DataView(buf);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return {};
  let off = 2;
  while (off + 4 <= v.byteLength) {
    if (v.getUint8(off) !== 0xff) return {};
    const marker = v.getUint8(off + 1);
    const len = v.getUint16(off + 2);
    if (marker === 0xe1 && off + 10 <= v.byteLength && v.getUint32(off + 4) === 0x45786966 /* Exif */) return readTiff(v, off + 10);
    if (marker === 0xda) break; // 画像の本体に入った
    off += 2 + len;
  }
  return {};
}

function readTiff(v: DataView, start: number): PhotoExif {
  const little = v.getUint16(start) === 0x4949;
  const u16 = (o: number) => v.getUint16(o, little);
  const u32 = (o: number) => v.getUint32(o, little);
  const out: PhotoExif = {};
  type Entry = { tag: number; type: number; count: number; valueOff: number };
  const ifd = (o: number): Entry[] => {
    if (o < 0 || o + 2 > v.byteLength) return [];
    const n = u16(o);
    const es: Entry[] = [];
    for (let i = 0; i < n; i++) {
      const e = o + 2 + i * 12;
      if (e + 12 > v.byteLength) break;
      const type = u16(e + 2);
      const count = u32(e + 4);
      const size = (TYPE_SIZE[type] ?? 1) * count;
      es.push({ tag: u16(e), type, count, valueOff: size <= 4 ? e + 8 : start + u32(e + 8) });
    }
    return es;
  };
  const rational = (o: number) => {
    const d = u32(o + 4);
    return d ? u32(o) / d : NaN;
  };
  const short = (e: Entry) => (e.type === 3 ? u16(e.valueOff) : e.type === 4 ? u32(e.valueOff) : v.getUint8(e.valueOff));
  const ascii = (e: Entry) => {
    let s = '';
    for (let i = 0; i < e.count && e.valueOff + i < v.byteLength; i++) {
      const c = v.getUint8(e.valueOff + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  };
  const dms = (e: Entry) => (e.count >= 3 ? rational(e.valueOff) + rational(e.valueOff + 8) / 60 + rational(e.valueOff + 16) / 3600 : rational(e.valueOff));
  const ifd0 = ifd(start + u32(start + 4));
  for (const e of ifd0) {
    if (e.tag === 0x0112) out.orientation = short(e);
    if (e.tag === 0x8769) {
      for (const x of ifd(start + u32(e.valueOff))) {
        if (x.tag === 0xa405) out.focal35 = short(x) || undefined;
        if (x.tag === 0x9003) out.dateTime = ascii(x);
      }
    }
    if (e.tag === 0x8825) {
      let latRef = 'N';
      let lonRef = 'E';
      let lat: number | undefined;
      let lon: number | undefined;
      for (const g of ifd(start + u32(e.valueOff))) {
        if (g.tag === 1) latRef = ascii(g) || 'N';
        if (g.tag === 2) lat = dms(g);
        if (g.tag === 3) lonRef = ascii(g) || 'E';
        if (g.tag === 4) lon = dms(g);
        if (g.tag === 0x10) out.directionRef = (ascii(g) === 'M' ? 'M' : 'T');
        if (g.tag === 0x11) out.direction = rational(g.valueOff);
      }
      if (lat != null && Number.isFinite(lat)) out.lat = latRef === 'S' ? -lat : lat;
      if (lon != null && Number.isFinite(lon)) out.lon = lonRef === 'W' ? -lon : lon;
    }
  }
  if (out.direction != null && !Number.isFinite(out.direction)) delete out.direction;
  return out;
}

/**
 * 写真の縦の画角（度）。35mm 判換算の焦点距離 f と、写真の縦横比 aspect（横 / 縦。縦写真は 1 未満）から。
 * 35mm 判の長辺 36 mm を写真の長辺に当てる。f が無ければスマホの標準（26 mm）
 */
export function verticalFovDeg(focal35: number | undefined, aspect: number): number {
  const f = focal35 && focal35 > 5 ? focal35 : 26;
  const longHalf = Math.atan(36 / (2 * f));
  if (aspect >= 1) return ((2 * Math.atan(Math.tan(longHalf) / aspect)) * 180) / Math.PI;
  return (2 * longHalf * 180) / Math.PI;
}
