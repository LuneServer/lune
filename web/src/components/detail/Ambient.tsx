import { useEffect, useState } from 'react';

type Layer = { id: number; src: string; ready: boolean };

/** Older layers kept while newer ones are still fading in; past this, the bottom ones go. */
const MAX_LAYERS = 4;

let nextId = 0;

const reducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * The page's tint: the focused card's artwork, blurred far past recognition and laid under the whole
 * view (sidebar included, which is translucent), so the canvas takes the colour of what's in front
 * of you instead of one flat black.
 *
 * Each new artwork fades in fully opaque on top of whatever is showing; the layers beneath are only
 * removed once it has finished, so moving quickly between titles blends colour into colour and
 * never shows the bare canvas. The wash's overall strength is set on the container, not per layer.
 */
export function Ambient({ src }: { src?: string }) {
  const [layers, setLayers] = useState<Layer[]>([]);

  useEffect(() => {
    if (!src) return;
    setLayers((prev) => {
      if (prev[prev.length - 1]?.src === src) return prev;
      // Layers that never loaded were never seen: drop them rather than stack behind them.
      const shown = prev.filter((l) => l.ready);
      const next = [...shown, { id: ++nextId, src, ready: false }];
      return next.length > MAX_LAYERS ? next.slice(next.length - MAX_LAYERS) : next;
    });
  }, [src]);

  const settle = (id: number) =>
    setLayers((prev) => {
      const i = prev.findIndex((l) => l.id === id);
      return i > 0 ? prev.slice(i) : prev;
    });

  return (
    <div aria-hidden="true" className="lune-ambient">
      <div className="lune-ambient-art">
        {layers.map((l) => (
          <img
            key={l.id}
            src={l.src}
            alt=""
            decoding="async"
            data-ready={l.ready || undefined}
            onLoad={() => {
              setLayers((prev) => prev.map((x) => (x.id === l.id ? { ...x, ready: true } : x)));
              // No transition runs under reduced motion, so settle straight away.
              if (reducedMotion()) settle(l.id);
            }}
            onTransitionEnd={(e) => {
              if (e.propertyName === 'opacity' && l.ready) settle(l.id);
            }}
            onError={() => setLayers((prev) => prev.filter((x) => x.id !== l.id))}
          />
        ))}
      </div>
      <div className="lune-ambient-veil" />
    </div>
  );
}
