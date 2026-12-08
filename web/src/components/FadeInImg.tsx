import { useState, type ImgHTMLAttributes } from 'react';

/**
 * Card artwork that fades in once decoded instead of popping in over the placeholder.
 * Already-cached images (complete on mount) show at once, and a failed load is revealed
 * too, so the image can never stay invisible. The inline transition keeps the card's
 * hover zoom (the img's own `transition-transform` class would otherwise drop opacity).
 */
export function FadeInImg({ className = '', style, onLoad, onError, ...rest }: ImgHTMLAttributes<HTMLImageElement>) {
  const [shown, setShown] = useState(false);
  return (
    <img
      {...rest}
      ref={(el) => {
        if (el && !shown && el.complete && el.naturalWidth > 0) setShown(true);
      }}
      onLoad={(e) => {
        setShown(true);
        onLoad?.(e);
      }}
      onError={(e) => {
        setShown(true);
        onError?.(e);
      }}
      className={className}
      style={{ ...style, opacity: shown ? 1 : 0, transition: 'opacity 300ms ease, transform 300ms ease' }}
    />
  );
}
