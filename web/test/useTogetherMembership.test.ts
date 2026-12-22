import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, startTransition, useState } from 'react';
import { useTogetherMembership } from '../src/lib/useTogetherMembership.ts';

// The hook renders nothing, so React only needs a container it can listen on, not a real DOM.
class FakeNode {
  nodeType: number;
  nodeName: string;
  ownerDocument: FakeNode | null = null;
  constructor(nodeType: number, nodeName: string) {
    this.nodeType = nodeType;
    this.nodeName = nodeName;
  }
  addEventListener() {}
  removeEventListener() {}
}
const fakeDocument = new FakeNode(9, '#document');
Object.assign(globalThis, { window: globalThis, document: fakeDocument, HTMLIFrameElement: class {} });
Object.assign(fakeDocument, { defaultView: globalThis, activeElement: null });
const { createRoot } = await import('react-dom/client');

class FakeSession {
  left = 0;
  async leave() {
    this.left += 1;
  }
}

/** A stand-in for App: one view, changed in a transition like `navigateTo` and Back do. */
function mount(initialView: string) {
  let api!: ReturnType<typeof useTogetherMembership<FakeSession>>;
  let setView!: (v: string) => void;
  let viewKind = '';
  function Harness() {
    const [view, set] = useState(initialView);
    setView = set;
    viewKind = view;
    api = useTogetherMembership<FakeSession>(view);
    return null;
  }
  const container = Object.assign(new FakeNode(1, 'DIV'), { ownerDocument: fakeDocument, tagName: 'DIV' });
  const root = createRoot(container as unknown as Element);
  root.render(createElement(Harness));
  return {
    get api() {
      return api;
    },
    get viewKind() {
      return viewKind;
    },
    navigate: (v: string) => startTransition(() => setView(v)),
    unmount: () => root.unmount(),
  };
}

/**
 * Lets React finish its urgent and transition renders and their effects. Counted in turns of the
 * event loop, not time, so a busy computer doesn't cut it short.
 */
async function settle() {
  for (let turn = 0; turn < 30; turn++) await new Promise((resolve) => setTimeout(resolve, 1));
}

async function enterFrom(view: string) {
  const app = mount(view);
  await settle();
  const session = new FakeSession();
  void app.api.joinTogether(async () => session, () => app.navigate('watch'));
  await settle();
  return { app, session };
}

for (const [name, view] of [
  ['starting from a title page', 'item'],
  ['starting from a series page', 'series'],
  ['joining from an invitation pop-up on Home', 'home'],
  ['joining from an invitation on the Watch Together page', 'together'],
]) {
  test(`${name} stays in the room, and leaving the player leaves it once`, async () => {
    const { app, session } = await enterFrom(view);
    assert.equal(session.left, 0, 'left the room while opening the player');
    assert.equal(app.api.together, session);
    assert.equal(app.viewKind, 'watch');

    app.navigate(view);
    await settle();
    assert.equal(session.left, 1);
    assert.equal(app.api.together, null);
    assert.equal(app.viewKind, view);
    app.unmount();
  });
}

test('joining by code or link waits on the Watch Together page for the player', async () => {
  const app = mount('together');
  await settle();
  const session = new FakeSession();
  void app.api.joinTogether(async () => session);
  await settle();
  assert.equal(session.left, 0);
  app.navigate('watch');
  await settle();
  assert.equal(session.left, 0);
  assert.equal(app.api.together, session);
  app.unmount();
});

test('accepting an invitation to another room while watching switches rooms', async () => {
  const { app } = await enterFrom('item');
  const other = new FakeSession();
  void app.api.joinTogether(async () => other, () => app.navigate('watch'));
  await settle();
  assert.equal(app.api.together, other);
  assert.equal(other.left, 0);
  app.unmount();
});

test('going somewhere else before the player opens leaves the room', async () => {
  const app = mount('item');
  await settle();
  const session = new FakeSession();
  const joined = app.api.joinTogether(async () => session, () => {
    app.navigate('watch');
    app.navigate('home');
  });
  await joined;
  await settle();
  assert.equal(session.left, 1);
  assert.equal(app.api.together, null);
  app.unmount();
});

/** A request whose answer the test decides. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('the old room closing does not undo entering the next one', async () => {
  const { app, session: a } = await enterFrom('item');
  const b = new FakeSession();
  // The server closes A's stream as soon as it has moved this sign-in to B, which can land between
  // B's answer and the page change it started.
  await app.api.joinTogether(async () => b, () => app.navigate('watch'));
  app.api.clearTogether(a);
  await settle();
  assert.equal(app.api.together, b);
  assert.equal(b.left, 0);

  app.api.clearTogether(b);
  await settle();
  assert.equal(app.api.together, null, 'the room that closed is still forgotten');
  app.unmount();
});

test('reloading the player picks the room up again', async () => {
  const app = mount('watch');
  await settle();
  const session = new FakeSession();
  await app.api.resumeTogether(async () => session);
  await settle();
  assert.equal(app.api.together, session);
  assert.equal(session.left, 0);
  app.unmount();
});

for (const view of ['together', 'home']) {
  test(`leaving a reloaded player for ${view} before the room is found leaves the room`, async () => {
    const app = mount('watch');
    await settle();
    const answer = deferred<FakeSession>();
    const resumed = app.api.resumeTogether(() => answer.promise);
    app.navigate(view);
    await settle();
    const session = new FakeSession();
    answer.resolve(session);
    await resumed;
    await settle();
    assert.equal(app.api.together, null);
    assert.equal(session.left, 1);
    assert.equal(app.viewKind, view);
    app.unmount();
  });
}

test('a late look-up after a reload leaves a newly joined room alone', async () => {
  const app = mount('watch');
  await settle();
  const answer = deferred<FakeSession>();
  const resumed = app.api.resumeTogether(() => answer.promise);
  const joined = new FakeSession();
  await app.api.joinTogether(async () => joined);
  await settle();
  // The answer describes whatever room the server has this sign-in in, which may be the new one.
  const found = new FakeSession();
  answer.resolve(found);
  await resumed;
  await settle();
  assert.equal(app.api.together, joined);
  assert.equal(found.left, 0);
  app.unmount();
});

test('a slow join does not replace the room chosen after it', async () => {
  const app = mount('together');
  await settle();
  const slow = deferred<FakeSession>();
  const sent: string[] = [];
  const joinA = app.api.joinTogether(() => {
    sent.push('A');
    return slow.promise;
  });
  await settle();
  const b = new FakeSession();
  const joinB = app.api.joinTogether(
    async () => {
      sent.push('B');
      return b;
    },
    () => app.navigate('watch'),
  );
  await settle();
  assert.deepEqual(sent, ['A'], 'B is sent once A has settled, so the server ends up in B');
  const a = new FakeSession();
  slow.resolve(a);
  assert.equal(await joinA, false);
  assert.equal(await joinB, true);
  await settle();
  assert.deepEqual(sent, ['A', 'B']);
  assert.equal(app.api.together, b);
  assert.equal(a.left, 1);
  assert.equal(b.left, 0);
  app.unmount();
});

test('a join that fails does not hold up or hide the next one', async () => {
  const app = mount('together');
  await settle();
  const slow = deferred<FakeSession>();
  const joinA = app.api.joinTogether(() => slow.promise);
  await settle();
  const b = new FakeSession();
  const joinB = app.api.joinTogether(async () => b);
  slow.reject(new Error('no such room'));
  await assert.rejects(joinA, /no such room/);
  assert.equal(await joinB, true);
  await settle();
  assert.equal(app.api.together, b);
  app.unmount();
});

test('a late join does not take over something started alone', async () => {
  const app = mount('together');
  await settle();
  const slow = deferred<FakeSession>();
  const join = app.api.joinTogether(() => slow.promise, () => app.navigate('watch'));
  await settle();
  app.api.dropPendingJoins();
  app.navigate('watch');
  await settle();
  const session = new FakeSession();
  slow.resolve(session);
  assert.equal(await join, false);
  await settle();
  assert.equal(app.api.together, null);
  assert.equal(session.left, 1);
  app.unmount();
});

test('opening the player for the room itself does not count as starting something alone', async () => {
  const app = mount('home');
  await settle();
  const session = new FakeSession();
  const joined = await app.api.joinTogether(
    async () => session,
    () => {
      app.api.dropPendingJoins();
      app.navigate('watch');
    },
  );
  await settle();
  assert.equal(joined, true);
  assert.equal(app.api.together, session);
  assert.equal(session.left, 0);
  app.unmount();
});
