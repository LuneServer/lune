/**
 * Lets something with unsaved changes ask before the browser's Back or Forward button leaves its
 * page. By the time the browser says it moved, it already has, so the page goes back on top of the
 * history and the question is asked there; leaving is then one step back.
 */
interface Guard {
  state: unknown;
  url: string;
  ask: (leave: () => void) => void;
}

let active: Guard | null = null;

/** Starts guarding the page being shown. Returns the function that stops it. */
export function guardBack(ask: Guard['ask']): () => void {
  const mine: Guard = { state: window.history.state, url: window.location.href, ask };
  active = mine;
  return () => {
    if (active === mine) active = null;
  };
}

/** For the router, first thing when the browser has moved: true when the move is on hold. */
export function holdBack(): boolean {
  const guard = active;
  if (!guard) return false;
  window.history.pushState(guard.state, '', guard.url);
  guard.ask(() => {
    if (active === guard) active = null;
    window.history.back();
  });
  return true;
}
