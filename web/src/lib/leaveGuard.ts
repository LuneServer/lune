/**
 * Lets something with unsaved changes ask before its page is left: by the browser's Back or Forward
 * button, and for a form that is part of the page (not a dialog over it) by any link in Lune. By the time the browser says it moved, it already has, so the page goes back on top of the
 * history and the question is asked there; leaving is then one step back.
 */
interface Guard {
  state: unknown;
  url: string;
  ask: (leave: () => void) => void;
  links: boolean;
}

let active: Guard | null = null;

/** Guards the page being shown against Back and Forward. Returns the function that stops it. */
export function guardBack(ask: Guard['ask']): () => void {
  return guard(ask, false);
}

/** The same, and against links in Lune too: the sidebar, search, notifications. */
export function guardLeave(ask: Guard['ask']): () => void {
  return guard(ask, true);
}

function guard(ask: Guard['ask'], links: boolean): () => void {
  const mine: Guard = { state: window.history.state, url: window.location.href, ask, links };
  active = mine;
  return () => {
    if (active === mine) active = null;
  };
}

/** For the router, first thing when the browser has moved: true when the move is on hold. */
export function holdBack(): boolean {
  const held = active;
  if (!held) return false;
  window.history.pushState(held.state, '', held.url);
  held.ask(() => {
    if (active === held) active = null;
    window.history.back();
  });
  return true;
}

/** For the router, before it follows a link: true when `go` waits for an answer. */
export function holdLink(go: () => void): boolean {
  const held = active;
  if (!held?.links) return false;
  held.ask(() => {
    if (active === held) active = null;
    go();
  });
  return true;
}
