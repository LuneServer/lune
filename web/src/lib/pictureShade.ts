/** The colour a picture's own shading takes: hue and saturation only, so each theme sets its own depth. */
export interface PictureShade {
  /** Hue in degrees, 0–360. */
  hue: number;
  /** HSL saturation, 0–1. */
  saturation: number;
}

/** Past this a dark shade stops reading as shadow and starts reading as paint. */
const MAX_SATURATION = 0.35;

/**
 * Shade colour from a small, already blurred RGBA picture. Reads the lower-left quarter, which is
 * where the card's words sit, so the shading continues the colour that is really there.
 */
export function pictureShade(px: ArrayLike<number>, width: number, height: number): PictureShade {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let y = Math.floor(height / 2); y < height; y++) {
    for (let x = 0; x < Math.ceil(width / 2); x++) {
      const i = (y * width + x) * 4;
      r += px[i];
      g += px[i + 1];
      b += px[i + 2];
    }
  }
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return { hue: 0, saturation: 0 };
  const count = Math.ceil(width / 2) * (height - Math.floor(height / 2));
  const lightness = (max + min) / (2 * 255 * count);
  const spread = d / (255 * count);
  const hue = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return {
    hue: Math.round(hue * 60),
    saturation: Math.min(MAX_SATURATION, spread / (1 - Math.abs(2 * lightness - 1))),
  };
}
