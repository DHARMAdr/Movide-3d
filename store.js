// =============================================================================
// js/store.js
// -----------------------------------------------------------------------------
// A minimal stand-in for Zustand (the state library the real site uses).
// The real project's split between an imperative WebGL engine and a
// declarative React UI is bridged by a Zustand store; this project has the
// same split (js/voronoiRenderer.js is imperative, js/ui.js is DOM-driven)
// and bridges it the same way — just with ~25 lines instead of a dependency.
//
// API is intentionally Zustand-shaped (getState / setState / subscribe) so
// the "How to improve" section in the README can show a near-mechanical
// path to swapping this for real Zustand (or React state) later without
// having to redesign how the rest of the app talks to it.
// =============================================================================

export function createStore(initialState) {
  let state = initialState;
  const listeners = new Set();

  function getState() {
    return state;
  }

  /** @param {object|((prev:object)=>object)} partial */
  function setState(partial) {
    const next = typeof partial === "function" ? partial(state) : partial;
    state = { ...state, ...next };
    for (const listener of listeners) listener(state);
  }

  function subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { getState, setState, subscribe };
}
