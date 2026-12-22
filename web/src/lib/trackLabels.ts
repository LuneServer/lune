import type { AudioTrack, SubtitleStream } from './api';
import { channelsLabel } from './playbackFormat.ts';

/** One row in the Audio and subtitles panel. */
export interface TrackLabel {
  label: string;
  detail: string;
}

let languageNames: Intl.DisplayNames | undefined;

/** "English" for "en", "eng" or "English"; '' when the file doesn't say. */
export function languageName(code: string | undefined): string {
  const raw = (code ?? '').trim();
  if (!raw || /^(und|unknown|mis|mul|zxx)$/i.test(raw)) return '';
  try {
    languageNames ??= new Intl.DisplayNames('en-GB', { type: 'language', fallback: 'none' });
    const name = languageNames.of(raw);
    if (name) return name;
  } catch {
    // Not a language code: some files carry the name itself.
  }
  return raw.length > 3 ? raw[0].toUpperCase() + raw.slice(1) : '';
}

/** Words in track titles that describe the file format, which the row says in its own way or not at all. */
const FORMAT_WORDS =
  /\b(?:e-?ac-?3|ac-?3|aac(?:[- ]?lc)?|he-?aac|dts(?:[- ]?(?:hd|x|es))?(?:[- ]?ma)?|true-?hd|flac|opus|vorbis|mp3|l?pcm|ddp?|dolby|digital|plus|atmos|audio|surround|stereo|mono|multichannel|srt|subrip|ass|ssa|pgs|vobsub|mov_text|webvtt|vtt|subtitles?|subs?|full|\d+(?:\.\d+)?\s*(?:k(?:bps|b\/s|hz)|bit|ch)|[257]\.[01](?:\.\d)?)\b/gi;
const HEARING_WORDS = /\b(?:sdh|cc|hearing[- ]impaired|hard[- ]of[- ]hearing)\b/gi;

/** What a track's own title adds ("Director's commentary"), without its language and format. */
function extraTitle(title: string | undefined, language: string, ...drop: RegExp[]): string {
  if (!title) return '';
  let left = title;
  for (const re of [FORMAT_WORDS, ...drop]) left = left.replace(re, ' ');
  if (language) left = left.replace(new RegExp(`(^|[^\\p{L}])${language.replace(/[^\p{L}\p{N}\s]/gu, '\\$&')}(?=$|[^\\p{L}])`, 'giu'), '$1');
  left = left
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s·,;:/|@&+–—-]+|[\s·,;:/|@&+–—-]+$/g, '');
  return /\p{L}{2,}/u.test(left) ? left : '';
}

const FORMAT_NAMES: Record<string, string> = {
  aac: 'AAC',
  ac3: 'Dolby Digital',
  eac3: 'Dolby Digital Plus',
  truehd: 'Dolby TrueHD',
  dts: 'DTS',
  flac: 'FLAC',
  opus: 'Opus',
  mp3: 'MP3',
  vorbis: 'Vorbis',
  subrip: 'SRT',
  srt: 'SRT',
  mov_text: 'MP4 text',
  ass: 'ASS',
  ssa: 'SSA',
  vtt: 'WebVTT',
  webvtt: 'WebVTT',
  hdmv_pgs_subtitle: 'PGS',
  pgssub: 'PGS',
  dvd_subtitle: 'VobSub',
  vobsub: 'VobSub',
  dvb_subtitle: 'DVB',
  dvbsub: 'DVB',
};

/** File format of a track, for the playback details: "Dolby Digital", "SRT". */
export function formatName(codec: string | undefined): string {
  const c = (codec ?? '').trim().toLowerCase();
  return c ? (FORMAT_NAMES[c] ?? c.toUpperCase()) : '';
}

/** Tells apart rows that read the same, by format when that differs and otherwise by number. */
function tellApart(rows: TrackLabel[], formats: string[]): TrackLabel[] {
  const key = (r: TrackLabel) => `${r.label}\n${r.detail}`;
  return rows.map((row, i) => {
    const same = rows.flatMap((r, j) => (key(r) === key(row) ? [j] : []));
    if (same.length < 2) return row;
    const byFormat = new Set(same.map((j) => formats[j])).size === same.length;
    const extra = byFormat ? formats[i] : `Version ${same.indexOf(i) + 1}`;
    return { ...row, detail: [row.detail, extra].filter(Boolean).join(' · ') };
  });
}

export function audioTrackLabels(tracks: readonly AudioTrack[]): TrackLabel[] {
  const rows = tracks.map((t, i) => {
    const language = languageName(t.language);
    const extra = extraTitle(t.title, language);
    return {
      label: language || extra || (tracks.length === 1 ? 'Main audio' : `Track ${i + 1}`),
      detail: [language ? extra : '', channelsLabel(t.channels), t.is_atmos ? 'Atmos' : ''].filter(Boolean).join(' · '),
    };
  });
  return tellApart(
    rows,
    tracks.map((t) => formatName(t.codec)),
  );
}

/** The track's own title, which the server puts after the language in the label. */
function subtitleTitle(sub: SubtitleStream): string {
  const dot = sub.label.indexOf(' · ');
  return (dot >= 0 ? sub.label.slice(dot + 3) : sub.label).replace(/\((?:Forced|SDH)\)/gi, ' ');
}

/** `canBurnIn` is false when this server doesn't convert video, so picture subtitles can't be shown. */
export function subtitleTrackLabels(subs: readonly SubtitleStream[], canBurnIn: boolean): TrackLabel[] {
  const rows = subs.map((s, i) => {
    const language = languageName(s.language);
    const hearing = s.hearing_impaired || /\b(?:sdh|cc)\b/i.test(s.label);
    let extra = extraTitle(subtitleTitle(s), language, HEARING_WORDS, /\bforced\b/gi);
    if (/^(?:und|unknown)$/i.test(extra)) extra = '';
    const signs = s.forced && /sign|song/i.test(s.label);
    const notes = [
      signs ? 'Signs and songs' : extra,
      s.forced && !signs ? 'Foreign parts only' : '',
      hearing ? 'For hard of hearing' : '',
      s.requires_burn_in && !canBurnIn ? 'Can’t be shown: this server doesn’t convert video' : '',
    ];
    return {
      label: language || (extra && !signs ? extra : subs.length === 1 ? 'Subtitles' : `Track ${i + 1}`),
      detail: (language ? notes : [signs ? notes[0] : '', ...notes.slice(1)]).filter(Boolean).join(' · '),
    };
  });
  return tellApart(
    rows,
    subs.map((s) => formatName(s.format)),
  );
}
