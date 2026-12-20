// Cleans a WebVTT cue payload for on-screen rendering in one left-to-right pass.
//
// Keeps only <i>, <b> and <u> (with any class/annotation dropped), removes every other
// tag (<c>, <v Speaker>, <ruby>, timestamps, stray HTML) and decodes character
// references exactly once, so "&amp;lt;" renders as the literal text "&lt;".
// The output is never handed to innerHTML: renderFormattedSubtitle builds React
// nodes from it, so the allowed tags are formatting hints, not markup.

// A Map, not an object literal: lookups like "&constructor;" or "&__proto__;" must not
// resolve to Object.prototype members.
const NAMED_ENTITIES: ReadonlyMap<string, string> = new Map([
  ['amp', '&'],
  ['lt', '<'],
  ['gt', '>'],
  ['quot', '"'],
  ['apos', "'"],
  ['nbsp', ' '], // a plain space, as the player has always rendered it
  ['lrm', '\u200e'],
  ['rlm', '\u200f'],
]);

// A tag (anything from "<" to the next ">") or a character reference.
const TOKEN_RE = /<[^>]+>|&(?:#\d{1,7}|#x[0-9a-f]{1,6}|[a-z]+);/gi;
const FORMAT_TAG_RE = /^<(\/?)(i|b|u)(?:[.\s][^>]*)?>$/i;

function decodeReference(ref: string): string {
  const body = ref.slice(1, -1);
  if (body[0] === '#') {
    const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return ref;
    return String.fromCodePoint(code);
  }
  return NAMED_ENTITIES.get(body.toLowerCase()) ?? ref;
}

export function cleanCueText(raw: string): string {
  let out = '';
  let last = 0;
  for (const m of raw.matchAll(TOKEN_RE)) {
    const tok = m[0];
    const at = m.index ?? 0;
    out += raw.slice(last, at);
    last = at + tok.length;
    if (tok[0] === '&') {
      out += decodeReference(tok);
      continue;
    }
    const fmt = FORMAT_TAG_RE.exec(tok);
    if (fmt) out += `<${fmt[1]}${fmt[2].toLowerCase()}>`;
  }
  return out + raw.slice(last);
}
