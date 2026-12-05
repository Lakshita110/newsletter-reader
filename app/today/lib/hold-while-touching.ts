/**
 * Waits until her finger is off the screen and the page has stopped
 * scrolling, so Today can swap in the freshly loaded list without pulling the
 * row she's touching out from under her.
 *
 * Why: right after opening, Today paints the cached list, then replaces it
 * when the fresh one arrives a few seconds later. If that replacement removes
 * the row under her finger mid-scroll, iOS Safari loses the gesture and the
 * page stops scrolling until she lifts and tries again. Holding the update
 * for the moment she's touching avoids that entirely.
 */
const SETTLE_MS = 150;

let touches = 0;
let lastScrollAt = 0;
let listening = false;
const waiters = new Set<() => void>();

function check() {
  if (touches > 0) return;
  const idleFor = performance.now() - lastScrollAt;
  if (idleFor < SETTLE_MS) {
    window.setTimeout(check, SETTLE_MS - idleFor);
    return;
  }
  const ready = [...waiters];
  waiters.clear();
  for (const resolve of ready) resolve();
}

function listen() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  const opts = { passive: true, capture: true } as const;
  window.addEventListener("touchstart", (e) => (touches = e.touches.length), opts);
  const lifted = (e: TouchEvent) => {
    touches = e.touches.length;
    check();
  };
  window.addEventListener("touchend", lifted, opts);
  window.addEventListener("touchcancel", lifted, opts);
  window.addEventListener("scroll", () => (lastScrollAt = performance.now()), opts);
}

/** Start tracking touches (call once, early, so a touch already in progress is seen). */
export function trackTouches(): void {
  listen();
}

/** Resolves right away when she isn't touching or scrolling, else once she lets go and the scroll settles. */
export function whenNotTouching(): Promise<void> {
  listen();
  return new Promise((resolve) => {
    waiters.add(resolve);
    check();
  });
}

/** Test-only: forget state between tests. */
export function resetTouchTrackingForTests(): void {
  touches = 0;
  lastScrollAt = 0;
  waiters.clear();
}
