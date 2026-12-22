import test from 'node:test';
import assert from 'node:assert/strict';
import { AutoSaver } from '../src/lib/autoSaver.ts';

interface Prefs {
  autoplay: boolean;
  language?: string;
  badges: string[];
}
const START: Prefs = { autoplay: true, language: 'ja', badges: [] };

/** A server whose answers the test gives by hand. */
function fakeServer() {
  let stored = { ...START };
  const calls: { changes: Partial<Prefs>; ok: () => void; fail: (why?: string) => void }[] = [];
  const saver = new AutoSaver<Prefs>(
    START,
    (changes) =>
      new Promise((resolve, reject) => {
        calls.push({
          changes,
          ok: () => {
            stored = { ...stored, ...changes };
            resolve(stored);
          },
          fail: (why = 'offline') => reject(new Error(why)),
        });
      }),
    (err) => (err as Error).message,
  );
  const tick = () => new Promise((r) => setTimeout(r, 0));
  return { saver, calls, tick };
}

test('a change shows at once and is sent by itself', async () => {
  const { saver, calls, tick } = fakeServer();
  saver.set({ autoplay: false });
  assert.equal(saver.getState().values.autoplay, false);
  assert.equal(saver.getState().saving, true);
  assert.deepEqual(calls[0].changes, { autoplay: false });
  calls[0].ok();
  await tick();
  assert.equal(saver.getState().saving, false);
  assert.equal(saver.getState().saves, 1);
});

test('quick repeated changes are sent one save at a time, with the last value', async () => {
  const { saver, calls, tick } = fakeServer();
  saver.set({ autoplay: false });
  saver.set({ autoplay: true });
  saver.set({ language: 'en' });
  saver.set({ autoplay: false });
  assert.equal(calls.length, 1);
  calls[0].ok();
  await tick();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].changes, { autoplay: false, language: 'en' });
  calls[1].ok();
  assert.equal(await saver.settled(), true);
  assert.deepEqual(saver.getState().values, { autoplay: false, language: 'en', badges: [] });
});

test('a failed save puts the setting back and says why, next to that setting only', async () => {
  const { saver, calls } = fakeServer();
  saver.set({ language: 'en' });
  const settled = saver.settled();
  calls[0].fail('no connection');
  assert.equal(await settled, false);
  assert.equal(saver.getState().values.language, 'ja');
  assert.deepEqual(saver.getState().errors, { language: 'no connection' });
  assert.equal(await saver.settled(), true, 'an old failure does not hold up closing');
  saver.set({ language: 'fr' });
  assert.deepEqual(saver.getState().errors, {});
});

test('a failed save leaves a newer choice for the same setting alone', async () => {
  const { saver, calls, tick } = fakeServer();
  saver.set({ language: 'en' });
  saver.set({ language: 'fr' });
  calls[0].fail();
  await tick();
  assert.equal(saver.getState().values.language, 'fr');
  assert.deepEqual(saver.getState().errors, {});
  calls[1].ok();
  assert.equal(await saver.settled(), true);
  assert.equal(saver.getState().values.language, 'fr');
});

test('clearing a setting is a change too', async () => {
  const { saver, calls } = fakeServer();
  saver.set({ language: undefined });
  assert.equal(saver.getState().values.language, undefined);
  assert.ok('language' in calls[0].changes);
  calls[0].ok();
  await saver.settled();
  assert.equal(saver.getState().values.language, undefined);
});

test('a change from another tab comes in when nothing is being saved', () => {
  const { saver } = fakeServer();
  assert.equal(saver.refresh({ autoplay: true, language: 'de', badges: ['hdr'] }, saver.mark()), true);
  assert.deepEqual(saver.getState().values, { autoplay: true, language: 'de', badges: ['hdr'] });
});

test('an answer that a save overlapped is ignored, however slow it is', async () => {
  const old = { ...START };
  const { saver, calls, tick } = fakeServer();

  const before = saver.mark();
  saver.set({ autoplay: false });
  assert.equal(saver.refresh(old, before), false, 'while the save runs');
  const during = saver.mark();
  calls[0].ok();
  await tick();
  assert.equal(saver.refresh(old, before), false, 'asked before the save, answered after it');
  assert.equal(saver.refresh(old, during), false, 'asked during the save, answered after it');
  assert.equal(saver.getState().values.autoplay, false);
  assert.equal(saver.refresh({ ...old, autoplay: false, language: 'de' }, saver.mark()), true);
  assert.equal(saver.getState().values.language, 'de');
});
