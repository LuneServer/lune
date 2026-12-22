/**
 * What gets a say before the page changes. Something with unsaved changes can ask first
 * (`guardLeave`), and a sheet over the page can take the browser's Back button to mean
 * "close this" (`closeOnBack`).
 *
 * By the time the browser says it moved, it already has. So the router lets `holdBack` go first,
 * which steps back to where it was: stepping, rather than adding the page again, leaves the
 * history exactly as it was. Moves that start in Lune ask with `askToLeave` before they do anything.
 */
type Ask = (leave: () => void, stay: () => void) => void;

interface Hold {
  at: Place;
  ask?: Ask;
  close?: () => void;
}

interface Place {
  /** Position in the history, where the browser tells. */
  index?: number;
  /** The router's entry number, which grows with every new page. */
  entryId: number;
}

const holds: Hold[] = [];
/** Withdraws the question on screen, if there is one. */
let withdraw: (() => void) | null = null;
let steppingBack = false;

function here(): Place {
  const nav = (window as { navigation?: { currentEntry?: { index: number } | null } }).navigation;
  const index = nav?.currentEntry?.index;
  const entryId = (window.history.state as { entryId?: number } | null)?.entryId;
  return { index: index !== undefined && index >= 0 ? index : undefined, entryId: entryId ?? 0 };
}

/** Steps from `from` to `to`: negative is back. One step at a time where the browser can't say. */
function stepsBetween(from: Place, to: Place): number {
  if (from.index !== undefined && to.index !== undefined) return to.index - from.index;
  return to.entryId > from.entryId ? 1 : -1;
}

function add(hold: Hold): () => void {
  holds.push(hold);
  return () => {
    const i = holds.indexOf(hold);
    if (i !== -1) holds.splice(i, 1);
  };
}

function put(hold: Hold & { ask: Ask }, go: () => void, stay: () => void): void {
  withdraw?.();
  let answered = false;
  const answer = (then: () => void) => () => {
    if (answered) return;
    answered = true;
    if (withdraw === dismiss) withdraw = null;
    then();
  };
  const dismiss = answer(stay);
  withdraw = dismiss;
  hold.ask(
    answer(() => {
      const i = holds.indexOf(hold);
      if (i !== -1) holds.splice(i, 1);
      go();
    }),
    dismiss,
  );
}

function asking(): (Hold & { ask: Ask }) | undefined {
  return holds.filter((h): h is Hold & { ask: Ask } => h.ask !== undefined).pop();
}

/** Asks before anything leaves the page being shown. Returns the function that stops it. */
export function guardLeave(ask: Ask): () => void {
  const hold: Hold = { at: here(), ask };
  const remove = add(hold);
  return () => {
    const current = asking() === hold;
    remove();
    if (current) withdraw?.();
  };
}

/** The browser's Back button closes this instead of leaving the page. Returns the function that stops it. */
export function closeOnBack(close: () => void): () => void {
  return add({ at: here(), close });
}

/** The changes are safe, so whatever comes next needn't ask. */
export function changesSaved(): void {
  for (let i = holds.length - 1; i >= 0; i--) if (holds[i].ask) holds.splice(i, 1);
}

/** Leaves the page with `go`: at once, or if they say so when there is something to lose. */
export function askToLeave(go: () => void, stay: () => void = () => {}): void {
  if (!holdLink(go, stay)) go();
}

/** The same, for work that has to wait for the answer: false when they stay. */
export function mayLeave(): Promise<boolean> {
  return new Promise((answer) => askToLeave(() => answer(true), () => answer(false)));
}

/** For the router, before it follows a link: true when `go` waits for an answer. */
export function holdLink(go: () => void, stay: () => void = () => {}): boolean {
  const hold = asking();
  if (hold) put(hold, go, stay);
  return hold !== undefined;
}

/** For the router, first thing when the browser has moved: true when the move is not to be shown. */
export function holdBack(): boolean {
  if (steppingBack) {
    steppingBack = false;
    return true;
  }
  const hold = holds[holds.length - 1];
  if (!hold) return false;
  const steps = stepsBetween(hold.at, here());
  hold.close?.();
  // Back only closes a sheet. Forward was asked for by name, so it still goes there, unless the page
  // under the sheet has something to lose.
  const question = hold.close && steps <= 0 ? undefined : asking();
  if (hold.close && steps > 0 && !question) return false;
  if (steps === 0) return true;
  steppingBack = true;
  window.history.go(-steps);
  if (question) put(question, () => window.history.go(steps), () => {});
  return true;
}
