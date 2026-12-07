import assert from 'node:assert/strict';
import test from 'node:test';
import { centered, cropFor, dimensions, frameFor, ratios } from '../src/image.js';
import { product } from '../src/config.js';

test('cover crops preserve the requested ratio and clamp extreme pan and zoom', () => {
  for (const source of [{ width: 3200, height: 1200 }, { width: 1200, height: 3200 }, { width: 1600, height: 1600 }]) {
    for (const [orientation, ratio] of Object.entries(ratios)) {
      for (const transform of [centered, { x: -4, y: 10, zoom: 99 }, { x: 4, y: -10, zoom: 0 }]) {
        const crop = cropFor(source, orientation, transform);
        assert.ok(Math.abs(crop.width * source.width / (crop.height * source.height) - ratio) < 1e-10);
        assert.ok(crop.x >= crop.width / 2 && crop.y >= crop.height / 2);
        assert.ok(crop.x <= 1 - crop.width / 2 && crop.y <= 1 - crop.height / 2);
        assert.ok(crop.zoom >= 1 && crop.zoom <= product.maxZoom);
      }
    }
  }
});

test('both frames fit the same envelope and retain a thicker bottom margin', () => {
  for (const [orientation, ratio] of Object.entries(ratios)) {
    const frame = frameFor(orientation);
    assert.ok(frame.width <= product.print.width + 1e-10);
    assert.ok(frame.height <= product.print.height + 1e-10);
    assert.ok(frame.height - frame.photoHeight - frame.top > frame.top);
    assert.ok(Math.abs(frame.photoWidth / frame.photoHeight - ratio) < 1e-10);
  }
});

test('image headers accept PNG and JPEG and safely reject unsupported or truncated content', () => {
  const png = new DataView(new ArrayBuffer(33));
  [0x89504e47, 0x0d0a1a0a, 13, 0x49484452, 640, 480].forEach((value, index) => png.setUint32(index * 4, value));
  const jpg = Uint8Array.of(255, 216, 255, 192, 0, 8, 8, 1, 224, 2, 128, 3);
  assert.deepEqual(dimensions(png.buffer), { mime: 'image/png', width: 640, height: 480 });
  assert.deepEqual(dimensions(jpg.buffer), { mime: 'image/jpeg', width: 640, height: 480 });
  assert.equal(dimensions(jpg.buffer.slice(0, 7)), null);
  assert.equal(dimensions(new ArrayBuffer(35)), null);
});
