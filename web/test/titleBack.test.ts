import assert from 'node:assert/strict';
import { test } from 'node:test';

import { backName, isLibraryGone, libraryOrHome } from '../src/lib/titleBack.ts';

test('Back is named for where it goes, and not “Back to Back” when that has no name', () => {
  assert.equal(backName('Home'), 'Back to Home');
  assert.equal(backName('Andor'), 'Back to Andor');
  assert.equal(backName('Back'), 'Back');
});

test('a series reached by a direct link goes back to its library only when this person has it', () => {
  const libraries = [{ id: 'films' }, { id: 'shows' }];
  assert.deepEqual(libraryOrHome('shows', libraries, true), { kind: 'library', libraryId: 'shows' });
  assert.deepEqual(libraryOrHome('gone', libraries, true), { kind: 'home' });
  assert.deepEqual(libraryOrHome('gone', [], true), { kind: 'home' });
  // Still loading: don't decide yet.
  assert.deepEqual(libraryOrHome('shows', [], false), { kind: 'library', libraryId: 'shows' });
});

test('a library is gone only when a list that loaded lacks it', () => {
  assert.equal(isLibraryGone('gone', [{ id: 'films' }]), true);
  // No libraries at all: the link still leads nowhere, and Home says why.
  assert.equal(isLibraryGone('gone', []), true);
  assert.equal(isLibraryGone('films', [{ id: 'films' }]), false);
  // The list failed to load.
  assert.equal(isLibraryGone('films', null), false);
});
