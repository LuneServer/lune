import assert from 'node:assert/strict';
import { test } from 'node:test';

import { pictureShade } from '../src/lib/pictureShade.ts';

/** A picture whose lower-left quarter is one colour and the rest another. */
function picture(corner: number[], rest: number[], w = 8, h = 6) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = x < w / 2 && y >= h / 2 ? corner : rest;
      px.set([r, g, b, 255], (y * w + x) * 4);
    }
  }
  return { px, w, h };
}

test('takes the hue from the lower-left corner, where the words sit', () => {
  const { px, w, h } = picture([40, 90, 200], [220, 40, 20]);
  assert.equal(pictureShade(px, w, h).hue, 221);
});

test('covers each third of the colour wheel, including reds just below 360 degrees', () => {
  const hue = (c: number[]) => {
    const { px, w, h } = picture(c, [0, 0, 0]);
    return pictureShade(px, w, h).hue;
  };
  assert.equal(hue([200, 100, 100]), 0);
  assert.equal(hue([100, 200, 100]), 120);
  assert.equal(hue([100, 100, 200]), 240);
  assert.equal(hue([200, 100, 110]), 354);
});

test('keeps muted pictures muted and caps vivid ones', () => {
  const muted = picture([110, 100, 100], [0, 0, 0]);
  assert.ok(Math.abs(pictureShade(muted.px, muted.w, muted.h).saturation - 10 / 210) < 1e-9);
  const vivid = picture([255, 0, 0], [0, 0, 0]);
  assert.equal(pictureShade(vivid.px, vivid.w, vivid.h).saturation, 0.35);
});

test('grey, black and white pictures give a neutral shade', () => {
  for (const v of [0, 128, 255]) {
    const { px, w, h } = picture([v, v, v], [10, 200, 30]);
    assert.deepEqual(pictureShade(px, w, h), { hue: 0, saturation: 0 });
  }
});
