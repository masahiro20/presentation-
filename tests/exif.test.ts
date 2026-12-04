// 現況写真の EXIF: 撮った位置・向き・35mm 換算の焦点距離、画角
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readExif, verticalFovDeg } from '../src/core/exif';

describe('EXIF', () => {
  it('GPS の緯度・経度・向き・焦点距離を読む（架空の写真）', () => {
    const b = readFileSync(new URL('./fixtures/photo-exif.jpg', import.meta.url));
    const e = readExif(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    expect(e.lat).toBeCloseTo(35 + 9 / 60 + 31.32 / 3600, 5);
    expect(e.lon).toBeCloseTo(136 + 58 / 60 + 40.08 / 3600, 5);
    expect(e.direction).toBeCloseTo(123.5, 3);
    expect(e.directionRef).toBe('T');
    expect(e.focal35).toBe(26);
    expect(e.orientation).toBe(1);
    expect(e.dateTime).toBe('2026:11:20 10:15:00');
  });
  it('JPEG でなければ空', () => {
    expect(readExif(new Uint8Array([1, 2, 3, 4]).buffer)).toEqual({});
  });
  it('縦の画角: 26 mm の横写真（4:3）は約 55°、縦写真は約 69°', () => {
    expect(verticalFovDeg(26, 4 / 3)).toBeCloseTo(54.9, 0);
    expect(verticalFovDeg(26, 3 / 4)).toBeCloseTo(69.4, 0);
    expect(verticalFovDeg(undefined, 4 / 3)).toBeCloseTo(54.9, 0);
  });
});
