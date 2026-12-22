import assert from 'node:assert/strict';
import { test } from 'node:test';

import { deletedProfilesText } from '../src/components/console/accountText.ts';

test('deleting an account names its profiles, or counts them when there are many', () => {
  assert.equal(deletedProfilesText([]), '');
  assert.equal(deletedProfilesText(['Mia']), 'The profile Mia belongs to this account and will be deleted too, with its watch history.');
  assert.equal(deletedProfilesText(['Mia', 'Leo']), 'The profiles Mia and Leo belong to this account and will be deleted too, with their watch history.');
  assert.match(deletedProfilesText(['Mia', 'Leo', 'Ada', 'Sam']), /^The profiles Mia, Leo, Ada and Sam belong/);
  assert.match(deletedProfilesText(['a', 'b', 'c', 'd', 'e']), /^5 profiles belong/);
});
