import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import {
  askToLeave,
  changesSaved,
  closeOnBack,
  guardLeave,
  holdBack,
  holdLink,
  mayLeave,
} from '../src/lib/leaveGuard.ts';

let entries: { entryId: number }[];
let at: number;
/** Pages the router showed after the browser moved. */
let shown: number[];
let stops: (() => void)[] = [];

/** The browser moves, and then tells the router. */
function move(steps: number) {
  at += steps;
  if (!holdBack()) shown.push(entries[at].entryId);
}

function setUp(withNavigation: boolean) {
  stops.forEach((stop) => stop());
  stops = [];
  entries = [{ entryId: 1 }, { entryId: 2 }, { entryId: 3 }, { entryId: 4 }];
  at = 2;
  shown = [];
  (globalThis as { window?: unknown }).window = {
    history: {
      get state() {
        return entries[at];
      },
      go: move,
    },
    navigation: withNavigation
      ? {
          get currentEntry() {
            return { index: at };
          },
        }
      : undefined,
  };
}
beforeEach(() => setUp(true));

function guard() {
  const asked: { leave: () => void; stay: () => void }[] = [];
  const stop = guardLeave((leave, stay) => asked.push({ leave, stay }));
  stops.push(stop);
  return { asked, stop };
}

for (const withNavigation of [true, false]) {
  const name = withNavigation ? '' : ' (browser without history positions)';

  test(`Back waits on the same page until they choose to leave${name}`, () => {
    setUp(withNavigation);
    const { asked } = guard();
    move(-1);
    assert.equal(at, 2);
    assert.deepEqual(shown, []);
    asked[0].leave();
    assert.equal(at, 1);
    assert.deepEqual(shown, [2], 'the move they chose is not held again');
  });

  test(`Forward waits too, and goes forward${name}`, () => {
    setUp(withNavigation);
    const { asked } = guard();
    move(1);
    assert.equal(at, 2);
    asked[0].leave();
    assert.equal(at, 3);
    assert.deepEqual(shown, [4]);
  });

  test(`Back closes a sheet and stays, and the next Back leaves${name}`, () => {
    setUp(withNavigation);
    let open = true;
    const stop = closeOnBack(() => {
      open = false;
      stop();
    });
    move(-1);
    assert.equal(open, false);
    assert.equal(at, 2);
    assert.deepEqual(shown, []);
    assert.equal(entries.length, 4, 'nothing is added to the history');
    move(-1);
    assert.deepEqual(shown, [2]);
  });
}

test('going back several pages is held and carried out whole', () => {
  const { asked } = guard();
  move(-2);
  assert.equal(at, 2);
  asked[0].leave();
  assert.equal(at, 0);
});

test('Forward with a sheet open closes it and goes forward', () => {
  let open = true;
  stops.push(closeOnBack(() => (open = false)));
  move(1);
  assert.equal(open, false);
  assert.deepEqual(shown, [4]);
});

test('Forward with a sheet over unsaved changes closes the sheet and asks', () => {
  const { asked } = guard();
  let open = true;
  const stop = closeOnBack(() => {
    open = false;
    stop();
  });
  move(1);
  assert.equal(open, false);
  assert.equal(at, 2);
  assert.deepEqual(shown, []);
  asked[0].stay();
  assert.equal(at, 2);

  move(1);
  asked[1].leave();
  assert.deepEqual(shown, [4]);
});

test('Back with a sheet over unsaved changes only closes the sheet', () => {
  const { asked } = guard();
  const stop = closeOnBack(() => stop());
  move(-1);
  assert.equal(at, 2);
  assert.equal(asked.length, 0);
  move(-1);
  assert.equal(asked.length, 1);
});

test('a move inside Lune goes at once with nothing to lose, and otherwise asks', () => {
  const log: string[] = [];
  askToLeave(() => log.push('went'));
  assert.deepEqual(log, ['went']);

  const { asked } = guard();
  askToLeave(() => log.push('search'), () => log.push('stayed'));
  assert.deepEqual(log, ['went']);
  asked[0].stay();
  asked[0].leave();
  assert.deepEqual(log, ['went', 'stayed'], 'one answer each');

  askToLeave(() => {
    log.push('together');
    // What it leads to must not ask a second time.
    askToLeave(() => log.push('player'));
  });
  asked[1].leave();
  assert.deepEqual(log, ['went', 'stayed', 'together', 'player']);
});

test('a question replaced by another, or taken away with its page, counts as staying', () => {
  const log: string[] = [];
  const { asked, stop } = guard();
  askToLeave(() => log.push('go 1'), () => log.push('stay 1'));
  askToLeave(() => log.push('go 2'), () => log.push('stay 2'));
  assert.deepEqual(log, ['stay 1']);
  stop();
  assert.deepEqual(log, ['stay 1', 'stay 2']);
  asked[1].leave();
  assert.deepEqual(log, ['stay 1', 'stay 2']);
});

test('nothing is held once it stops or the changes are saved', () => {
  const first = guard();
  const second = guard();
  first.stop();
  askToLeave(() => assert.fail('the newer one still asks'));
  assert.equal(second.asked.length, 1);
  changesSaved();
  let went = false;
  askToLeave(() => (went = true));
  assert.equal(went, true);
  move(-1);
  assert.deepEqual(shown, [2]);
});

test('the router learns whether a link has to wait', () => {
  assert.equal(holdLink(() => {}), false);
  const { asked } = guard();
  let went = false;
  assert.equal(holdLink(() => (went = true)), true);
  assert.equal(went, false);
  asked[0].leave();
  assert.equal(went, true);
  assert.equal(holdLink(() => {}), false);
});

test('work that waits for the answer hears both, and isn’t left waiting', async () => {
  assert.equal(await mayLeave(), true);
  const { asked, stop } = guard();
  const first = mayLeave();
  asked[0].stay();
  assert.equal(await first, false);
  const second = mayLeave();
  stop();
  assert.equal(await second, false);
});
