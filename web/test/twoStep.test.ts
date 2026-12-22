import assert from 'node:assert/strict';
import { test } from 'node:test';

import { codeDigits, groupKey, recoveryCodesFile } from '../src/lib/twoStep.ts';

test('groupKey splits a key into fours without a trailing space', () => {
  assert.equal(groupKey('JBSWY3DPEHPK3PXP'), 'JBSW Y3DP EHPK 3PXP');
  assert.equal(groupKey('ABCDE'), 'ABCD E');
  assert.equal(groupKey(''), '');
});

test('codeDigits takes codes pasted with spaces and ignores anything past six digits', () => {
  assert.equal(codeDigits('493 021'), '493021');
  assert.equal(codeDigits(' 493-0219'), '493021');
  assert.equal(codeDigits('abc'), '');
});

test('the recovery file has every code on its own line and says whose they are', () => {
  const lines = recoveryCodesFile(['AAAA-BBBB', 'CCCC-DDDD'], 'robin', 'lune.example').split('\n');
  assert.ok(lines.includes('AAAA-BBBB') && lines.includes('CCCC-DDDD'));
  assert.ok(lines.includes('Username: robin') && lines.includes('Server: lune.example'));
});
