import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cleanCueText } from '../src/lib/vttCueText.ts';

test('keeps i/b/u formatting and drops other tags', () => {
  assert.equal(cleanCueText('<i>Hello</i> <c.yellow>there</c>'), '<i>Hello</i> there');
  assert.equal(cleanCueText('<v Bob>Hi</v> <b.loud>now</b>'), 'Hi <b>now</b>');
  assert.equal(cleanCueText('<00:00:01.000>timed <U>under</U>'), 'timed <u>under</u>');
});

test('removes HTML that is not a formatting tag', () => {
  assert.equal(cleanCueText('<script>alert(1)</script>'), 'alert(1)');
  assert.equal(cleanCueText('<<script>script>x'), 'script>x');
  assert.equal(cleanCueText('<img src=x onerror=alert(1)>pic'), 'pic');
  assert.equal(cleanCueText('<iframe>no</iframe><bdi>x</bdi>'), 'nox');
});

test('decodes character references exactly once', () => {
  assert.equal(cleanCueText('Tom &amp; Jerry'), 'Tom & Jerry');
  assert.equal(cleanCueText('&amp;lt;b&amp;gt;'), '&lt;b&gt;');
  assert.equal(cleanCueText('a&nbsp;b &quot;c&quot; d&#39;s &#x2014; &#8212;'), 'a b "c" d\'s — —');
  assert.equal(cleanCueText('&bogus; &#0; &#x110000;'), '&bogus; &#0; &#x110000;');
});

test('leaves plain text, lone angle brackets and newlines alone', () => {
  assert.equal(cleanCueText('line one\nline two'), 'line one\nline two');
  assert.equal(cleanCueText('a < b'), 'a < b');
  assert.equal(cleanCueText('R&B'), 'R&B');
});

test('does not resolve entity names from Object.prototype', () => {
  for (const name of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf']) {
    assert.equal(cleanCueText(`a &${name}; b`), `a &${name}; b`);
  }
  assert.equal(cleanCueText('&__proto__;'), '&__proto__;');
});

test('decodes direction marks to the invisible control characters', () => {
  assert.equal(cleanCueText('&lrm;abc&rlm;'), '\u200eabc\u200f');
  assert.equal(cleanCueText('&LRM;'), '\u200e');
});
