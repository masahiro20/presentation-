import { afterEach, describe, expect, it } from 'vitest';
import { CAPTURE_MAX_PIXELS, captureScale } from '../src/scene/captureScale';

const g = globalThis as { __NO_CAPTURE_SCALE?: boolean };
afterEach(() => delete g.__NO_CAPTURE_SCALE);

describe('書き出しの絵は大きく描いて縮める（影・陰影の点々を均す）', () => {
  it('提案資料の大きさなら 2 倍で描く。切り替えを入れると等倍', () => {
    expect(captureScale(1600, 900, 16384)).toBe(2);
    g.__NO_CAPTURE_SCALE = true;
    expect(captureScale(1600, 900, 16384)).toBe(1);
  });
  it('大きな絵は、描く画素の上限と端末の上限を超えない', () => {
    const s = captureScale(3840, 2160, 16384);
    expect(s).toBeGreaterThan(1.2);
    expect(s * s * 3840 * 2160).toBeLessThanOrEqual(CAPTURE_MAX_PIXELS + 1);
    expect(captureScale(3000, 1000, 4096) * 3000).toBeLessThanOrEqual(4096.001);
    expect(captureScale(4096, 4096, 4096)).toBe(1);
  });
});
