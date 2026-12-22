import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { guardBack, guardLeave, holdBack, holdLink } from '../src/lib/leaveGuard.ts';

let stack: { state: unknown; url: string }[];

beforeEach(() => {
  stack = [{ state: 1, url: '/library' }, { state: 2, url: '/items/a' }];
  const top = () => stack[stack.length - 1];
  (globalThis as { window?: unknown }).window = {
    location: { get href() { return top().url; } },
    history: {
      get state() { return top().state; },
      pushState: (state: unknown, _: string, url: string) => stack.push({ state, url }),
      back: () => stack.pop(),
    },
  };
});

test('Back is held on the same page until they choose to leave', () => {
  let leave: (() => void) | undefined;
  guardBack((go) => (leave = go));
  stack.pop();
  assert.equal(holdBack(), true);
  assert.deepEqual(stack, [{ state: 1, url: '/library' }, { state: 2, url: '/items/a' }]);
  leave?.();
  assert.deepEqual(stack, [{ state: 1, url: '/library' }]);
  assert.equal(holdBack(), false, 'the move they chose is not held again');
});

test('nothing is held once the guard stops, and an old one can’t stop a newer one', () => {
  const stopFirst = guardBack(() => {});
  const stopSecond = guardBack(() => {});
  stopFirst();
  assert.equal(holdBack(), true);
  stopSecond();
  assert.equal(holdBack(), false);
});

test('a form in the page holds links as well as Back; a dialog holds only Back', () => {
  const went: string[] = [];
  let leave: (() => void) | undefined;
  const stop = guardBack(() => {});
  assert.equal(holdLink(() => went.push('dialog')), false);
  stop();

  guardLeave((go) => (leave = go));
  assert.equal(holdLink(() => went.push('users')), true);
  assert.deepEqual(went, [], 'nothing moves until they answer');
  assert.equal(holdLink(() => went.push('home')), true, 'staying keeps the guard');
  leave?.();
  assert.deepEqual(went, ['home']);
  assert.equal(holdLink(() => {}), false);
  assert.equal(holdBack(), false);
});
