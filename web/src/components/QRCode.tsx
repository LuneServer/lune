import { useMemo } from 'react';
import { encode as encodeQR } from 'uqr';

/**
 * Dark-on-white QR code as a single SVG path (one subpath per dark module), so large codes stay
 * cheap to render. Always white-backed with a quiet zone so phone cameras read it on any theme.
 */
export function QRCode({ value, label, className = 'w-40 h-40' }: { value: string; label: string; className?: string }) {
  const qr = useMemo(() => encodeQR(value, { ecc: 'M', border: 2 }), [value]);
  const d = useMemo(() => {
    let path = '';
    qr.data.forEach((row, y) => {
      row.forEach((dark, x) => {
        if (dark) path += `M${x} ${y}h1v1h-1z`;
      });
    });
    return path;
  }, [qr]);
  return (
    <svg
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      className={`${className} block`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={label}
    >
      <rect width={qr.size} height={qr.size} fill="#FFFFFF" />
      <path d={d} fill="#09090B" />
    </svg>
  );
}
