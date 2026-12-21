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

/** Lets React finish its urgent and transition renders and their effects. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

async function enterFrom(view: string) {
  const app = mount(view);
  await settle();
  const session = new FakeSession();
  app.api.enterTogether(session, () => app.navigate('watch'));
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
  app.api.enterTogether(session);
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
  app.api.enterTogether(other, () => app.navigate('watch'));
  await settle();
  assert.equal(app.api.together, other);
  assert.equal(other.left, 0);
  app.unmount();
});

test('going somewhere else before the player opens leaves the room', async () => {
  const app = mount('item');
  await settle();
  const session = new FakeSession();
  app.api.enterTogether(session, () => app.navigate('watch'));
  app.navigate('home');
  await settle();
  assert.equal(session.left, 1);
  assert.equal(app.api.together, null);
  app.unmount();
});
