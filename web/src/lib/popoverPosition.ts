export interface AnchorRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export interface PopoverPlacement {
  top?: number;
  bottom?: number;
  left: number;
  maxHeight: number;
  maxWidth: number;
  up: boolean;
  flippedX: boolean;
}

/**
 * Computes fixed viewport coordinates for an anchored popover so it opens upwards when room below
 * is tight, flips horizontally when opening along `align` would run off the screen edge, and
 * always clamps inside the viewport margin.
 */
export function computePopoverPosition({
  anchor,
  panelWidth,
  panelHeight,
  viewportWidth,
  viewportHeight,
  align = 'start',
  gap = 10,
  margin = 12,
}: {
  anchor: AnchorRect;
  panelWidth: number;
  panelHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  align?: 'start' | 'end';
  gap?: number;
  margin?: number;
}): PopoverPlacement {
  const maxWidth = Math.max(160, viewportWidth - margin * 2);
  const effectiveWidth = Math.min(Math.max(0, panelWidth), maxWidth);

  const below = viewportHeight - anchor.bottom - margin - gap;
  const above = anchor.top - margin - gap;
  const up = panelHeight > below && above > below;
  const maxHeight = Math.max(160, Math.floor(up ? above : below));

  let left: number;
  let flippedX = false;
  if (align === 'end') {
    const endLeft = anchor.right - effectiveWidth;
    if (endLeft < margin && anchor.left + effectiveWidth <= viewportWidth - margin) {
      left = anchor.left;
      flippedX = true;
    } else {
      left = endLeft;
    }
  } else {
    const startLeft = anchor.left;
    if (startLeft + effectiveWidth > viewportWidth - margin) {
      const endLeft = anchor.right - effectiveWidth;
      if (endLeft >= margin) {
        left = endLeft;
        flippedX = true;
      } else {
        left = startLeft;
      }
    } else {
      left = startLeft;
    }
  }

  const maxLeft = Math.max(margin, viewportWidth - margin - effectiveWidth);
  left = Math.round(Math.max(margin, Math.min(left, maxLeft)));

  return {
    ...(up
      ? { bottom: Math.round(viewportHeight - anchor.top + gap) }
      : { top: Math.round(anchor.bottom + gap) }),
    left,
    maxHeight,
    maxWidth: Math.round(maxWidth),
    up,
    flippedX,
  };
}
