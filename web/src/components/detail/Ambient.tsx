import { useEffect, useState } from 'react';
import { ambientFetchTarget } from '../../lib/ambientUrl';
import { artworkThumbUrl } from '../../lib/artworkUrl';
import { pictureShade, type PictureShade } from '../../lib/pictureShade';

/** One artwork in the stack: `art` is its pre-blurred image once ready; `raw` means the CSS blur fallback. */
type Layer = { id: number; src: string; art?: string; raw?: boolean; shown?: boolean };

/** Older layers kept while newer ones are still fading in; past this, the bottom ones go. */
const MAX_LAYERS = 4;

const FADE_MS = 700;
const FADE_EASING = 'cubic-bezier(0.4, 0, 0.2, 1)';

let nextId = 0;

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/*
 * The wash is blurred once, into a tiny image, rather than by a live `filter: blur(80px)` over the
 * whole window. That filter had to be re-rasterised across ~3300×2300 device pixels for every new
 * artwork, so a change landed tile by tile (the middle first, the edges a beat later) and stacked
 * layers made it worse. A 64px-wide image, blurred and saturated here, then stretched to the window
 * looks the same (it is a soft field of colour either way) and costs nothing to draw or fade.
 */
const ART_WIDTH = 64;
/** Three box-blur passes of this radius approximate a Gaussian of σ ≈ 3.5px at ART_WIDTH: the old 80px at window scale. */
const BLUR_RADIUS = 3;
const SATURATE = 1.6;

type Art = { url: string; raw: boolean; shade?: PictureShade; failed?: boolean };
const artCache = new Map<string, Promise<Art>>();

function blurredArt(src: string): Promise<Art> {
  let art = artCache.get(src);
  if (!art) {
    art = renderArt(src);
    artCache.set(src, art);
    // Data URLs are a few KB each; keep the recently used ones.
    if (artCache.size > 150) artCache.delete(artCache.keys().next().value!);
  }
  return art;
}

/**
 * The colour to shade this artwork with, read from the same small copy as the page tint, which then
 * has it ready. Undefined until known, or when the picture can't be read.
 */
export function useArtShade(src: string | undefined): PictureShade | undefined {
  const thumb = artworkThumbUrl(src, 360);
  const [found, setFound] = useState<{ thumb: string; shade?: PictureShade }>();
  useEffect(() => {
    if (!thumb) return;
    let live = true;
    void blurredArt(thumb).then(({ shade }) => live && setFound({ thumb, shade }));
    return () => {
      live = false;
    };
  }, [thumb]);
  return found?.thumb === thumb ? found?.shade : undefined;
}

async function renderArt(src: string): Promise<Art> {
  try {
    // Fetch the bytes and decode them as a bitmap rather than through `new Image()` + `decode()`:
    // that shares the <img> resource with the poster card on screen, and re-decoding it could blank
    // the card for a moment on its first hover. This path never touches the card's image (and the
    // bytes come from the HTTP cache). Our own artwork is same-origin and sends the session cookie;
    // remote artwork must allow CORS, or it falls back to the CSS-blurred original.
    const { url, cache } = ambientFetchTarget(src, window.location.origin);
    const res = await fetch(url, { credentials: 'same-origin', cache });
    if (!res.ok) return { url: src, raw: true, failed: true };
    const img = await createImageBitmap(await res.blob());
    const w = ART_WIDTH;
    const h = Math.max(1, Math.round((w * img.height) / Math.max(1, img.width)));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('no 2d context');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
    img.close();
    const frame = ctx.getImageData(0, 0, w, h);
    for (let pass = 0; pass < 3; pass++) boxBlur(frame.data, w, h, BLUR_RADIUS);
    saturate(frame.data, SATURATE);
    ctx.putImageData(frame, 0, 0);
    return { url: canvas.toDataURL('image/png'), raw: false, shade: pictureShade(frame.data, w, h) };
  } catch {
    return { url: src, raw: true };
  }
}

/** One separable box-blur pass (horizontal then vertical), clamping at the edges so they stay opaque. */
function boxBlur(px: Uint8ClampedArray, w: number, h: number, r: number) {
  const tmp = new Float32Array(px.length);
  const span = 2 * r + 1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += px[(y * w + Math.min(w - 1, Math.max(0, x + k))) * 4 + c];
        tmp[(y * w + x) * 4 + c] = sum / span;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let k = -r; k <= r; k++) sum += tmp[(Math.min(h - 1, Math.max(0, y + k)) * w + x) * 4 + c];
        px[(y * w + x) * 4 + c] = sum / span;
      }
    }
  }
}

/** CSS `saturate(s)`: the Filter Effects colour matrix, applied in sRGB as the CSS filter was. */
function saturate(px: Uint8ClampedArray, s: number) {
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i];
    const g = px[i + 1];
    const b = px[i + 2];
    px[i] = (0.213 + 0.787 * s) * r + (0.715 - 0.715 * s) * g + (0.072 - 0.072 * s) * b;
    px[i + 1] = (0.213 - 0.213 * s) * r + (0.715 + 0.285 * s) * g + (0.072 - 0.072 * s) * b;
    px[i + 2] = (0.213 - 0.213 * s) * r + (0.715 - 0.715 * s) * g + (0.072 + 0.928 * s) * b;
  }
}

/**
 * The page's tint: the focused card's artwork, blurred far past recognition and laid under the whole
 * view (sidebar included, which is translucent), so the canvas takes the colour of what's in front
 * of you instead of one flat black.
 *
 * Each new artwork fades in fully opaque on top of whatever is showing; the layers beneath are only
 * removed once it has finished, so moving quickly between titles blends colour into colour and
 * never shows the bare canvas. The fade is a Web Animation started on load, so it runs (and ends,
 * clearing the layers beneath) even when the artwork comes straight from cache. The wash's overall
 * strength is set on the container, not per layer.
 */
export function Ambient({ src }: { src?: string | (string | undefined)[] }) {
  const [layers, setLayers] = useState<Layer[]>([]);
  const [failed, setFailed] = useState<string[]>([]);

  const candidates: string[] = [];
  const rawList = Array.isArray(src) ? src : [src];
  for (const item of rawList) {
    if (!item) continue;
    const thumb = artworkThumbUrl(item, 360);
    if (thumb && !candidates.includes(thumb)) candidates.push(thumb);
  }
  const thumbSrc = candidates.find((u) => !failed.includes(u));

  useEffect(() => {
    if (!thumbSrc) return;
    const id = ++nextId;
    setLayers((prev) => {
      if (prev[prev.length - 1]?.src === thumbSrc) return prev;
      // Layers that never appeared were never seen: drop them rather than stack behind them.
      const shown = prev.filter((l) => l.shown);
      const next = [...shown, { id, src: thumbSrc }];
      return next.length > MAX_LAYERS ? next.slice(next.length - MAX_LAYERS) : next;
    });
    // A layer superseded before its art is ready is dropped on the next change; this is then a no-op.
    blurredArt(thumbSrc).then(({ url, raw, failed: isFailed }) => {
      if (isFailed) {
        setLayers((prev) => prev.filter((x) => x.id !== id));
        setFailed((prev) => (prev.includes(thumbSrc) ? prev : [...prev, thumbSrc]));
        return;
      }
      setLayers((prev) => prev.map((l) => (l.id === id ? { ...l, art: url, raw } : l)));
    });
  }, [thumbSrc]);

  const settle = (id: number) =>
    setLayers((prev) => {
      const i = prev.findIndex((l) => l.id === id);
      return i > 0 ? prev.slice(i) : prev;
    });

  return (
    <div aria-hidden="true" className="lune-ambient">
      <div className="lune-ambient-art">
        {layers.map((l) =>
          l.art ? (
            <img
              key={l.id}
              src={l.art}
              alt=""
              decoding="async"
              data-raw={l.raw || undefined}
              onLoad={(e) => {
                setLayers((prev) => prev.map((x) => (x.id === l.id ? { ...x, shown: true } : x)));
                const fade = e.currentTarget.animate([{ opacity: 0 }, { opacity: 1 }], {
                  duration: reducedMotion() ? 0 : FADE_MS,
                  easing: FADE_EASING,
                  fill: 'forwards',
                });
                fade.onfinish = () => settle(l.id);
              }}
              onError={() => {
                setLayers((prev) => prev.filter((x) => x.id !== l.id));
                setFailed((prev) => (prev.includes(l.src) ? prev : [...prev, l.src]));
              }}
            />
          ) : null,
        )}
      </div>
      <div className="lune-ambient-veil" />
    </div>
  );
}
