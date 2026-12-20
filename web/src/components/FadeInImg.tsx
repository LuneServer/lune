import { useCallback, useLayoutEffect, useRef, useState, type CSSProperties, type ImgHTMLAttributes } from 'react';

const HIDDEN_STYLE: CSSProperties = { opacity: 0, transition: 'opacity 300ms ease, transform 300ms ease' };
const SHOWN_STYLE: CSSProperties = { opacity: 1, transition: 'opacity 300ms ease, transform 300ms ease' };

/**
 * Card artwork that fades in once decoded instead of popping in over the placeholder.
 * Already-cached images (complete on mount) show at once, and a failed load is revealed
 * too, so the image can never stay invisible. The inline transition keeps the card's
 * hover zoom (the img's own `transition-transform` class would otherwise drop opacity).
 */
export function FadeInImg({ className = '', style, onLoad, onError, ...rest }: ImgHTMLAttributes<HTMLImageElement>) {
  const [shown, setShown] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useLayoutEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) setShown(true);
  }, [rest.src, rest.srcSet]);

  const handleLoad = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      setShown(true);
      onLoad?.(e);
    },
    [onLoad],
  );

  const handleError = useCallback(
    (e: React.SyntheticEvent<HTMLImageElement>) => {
      setShown(true);
      onError?.(e);
    },
    [onError],
  );

  const mergedStyle = style ? { ...style, ...(shown ? SHOWN_STYLE : HIDDEN_STYLE) } : shown ? SHOWN_STYLE : HIDDEN_STYLE;

  return (
    <img
      {...rest}
      ref={imgRef}
      onLoad={handleLoad}
      onError={handleError}
      className={className}
      style={mergedStyle}
    />
  );
}
