/**
 * Display label for a server `video_hdr` value (`internal/metadata/probe.go`
 * `detectHDR`). Returns '' for SDR or a missing value so callers can filter it out.
 */
export function formatHDRLabel(hdr?: string | null): string {
  const value = (hdr ?? '').trim().toLowerCase();
  switch (value) {
    case '':
    case 'sdr':
      return '';
    case 'dovi_hdr10':
      return 'DV · HDR10';
    case 'dovi':
      return 'DV';
    case 'hdr10plus':
      return 'HDR10+';
    default:
      return value.toUpperCase();
  }
}
