/*
 * Bookmark Highlighter — the jump bar (content script, loaded before content.js).
 *
 * A small floating bar that steps Next / Previous through the saved items on the
 * page. content.js hands over the marked elements after every scan; this file
 * turns them into stops, remembers which one is current, and draws the bar.
 *
 * <bh-jump-bar> is the ONLY node we ever add to a host page. Its contents live in
 * a shadow root and it is fixed-position with no size of its own, so the site's
 * CSS can't restyle it and it can't move anything on the page. It is there only
 * while the bar is showing.
 */
(() => {
  'use strict';
  if (globalThis.BHJumpBar) return; // guard against double injection

  const L = globalThis.BHLib;
  const CURRENT = 'data-bh-current'; // ring around the current item (CSS in content.js)
  const SCROLL_START_MS = 300; // our own jump has started scrolling by then
  const SCROLL_IDLE_MS = 150; // no scroll event for this long: scrolling is over
  const SAME_STOP_PX = 300; // links to one item further apart than this are separate stops
  const GLOW = { '--bh-ring': '22px', '--bh-ring-color': 'color-mix(in srgb, var(--bh-marker) 55%, transparent)' };
  const GLOW_MS = 500;
  const LANDED_FRAMES = 4; // the item hasn't moved for this many frames: we're there
  const LANDING_MAX_MS = 1500; // for items that never hold still
  const SVG = 'http://www.w3.org/2000/svg';

  // Colours are the tokens from ui/tokens.css, which a host page can't load.
  // !important on :host beats the page's own rules, even its !important ones.
  const CSS = `
:host {
  all: initial !important;
  position: fixed !important;
  top: 0 !important;
  left: 0 !important;
  width: 0 !important;
  height: 0 !important;
  z-index: 2147483647 !important;
}
.bar {
  --bg: #0e100f; --hover: #1e2220; --line: #3a413d; --text: #eceeed; --muted: #9ba39e;
  --star: #4ade80; --focus: #22c55e; --shadow: 0 8px 24px rgb(0 0 0 / 0.45);
  position: fixed;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  gap: 2px;
  border: 1px solid var(--line);
  background: var(--bg);
  color: var(--text);
  box-shadow: var(--shadow);
  font: 13px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  user-select: none;
}
@media (prefers-color-scheme: light) {
  .bar {
    --bg: #ffffff; --hover: #eceeec; --line: #c9cecb; --text: #121413; --muted: #5c6560;
    --star: #15803d; --shadow: 0 8px 24px rgb(0 0 0 / 0.18);
  }
}
@media print {
  .bar { display: none; }
}
.star { color: var(--star); }
.num {
  min-width: 64px;
  text-align: center;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
button {
  display: grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: none;
  color: inherit;
  cursor: pointer;
}
button:hover { background: var(--hover); }
button:focus-visible { outline: 2px solid var(--focus); outline-offset: -2px; }
.close { color: var(--muted); }
svg {
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pill { right: 20px; bottom: 20px; padding: 4px 6px 4px 14px; border-radius: 999px; }
.pill button { border-radius: 50%; }
.find { right: 20px; top: 16px; padding: 5px 6px 5px 12px; border-radius: 8px; }
.rail {
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  flex-direction: column;
  padding: 10px 5px 6px;
  border-right: 0;
  border-radius: 10px 0 0 10px;
}
.rail .num { order: 1; min-width: 48px; padding: 4px 0; font-size: 12px; }
.rail .next { order: 2; }
.rail .close { order: 3; }
`;

  // Vertical gap between two elements; 0 when they overlap or sit side by side.
  function near(a, b) {
    const p = a.getBoundingClientRect();
    const q = b.getBoundingClientRect();
    return Math.max(q.top - p.bottom, p.top - q.bottom) <= SAME_STOP_PX;
  }

  // Is the page behind this element dark? Decides between a black and a white ring.
  function onDark(el) {
    for (let n = el.parentElement; n; n = n.parentElement) {
      const [r, g, b, a = 1] = (getComputedStyle(n).backgroundColor.match(/^rgba?\((.*)\)$/)?.[1] || '0,0,0,0').split(/[,/\s]+/).map(Number);
      if (a >= 0.5) return 0.299 * r + 0.587 * g + 0.114 * b < 128;
    }
    const scheme = getComputedStyle(document.documentElement).colorScheme;
    return scheme.includes('dark') && (!scheme.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function button(className, name, path, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.title = name;
    b.setAttribute('aria-label', name);
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', path);
    svg.append(p);
    b.append(svg);
    b.addEventListener('click', onClick);
    return b;
  }

  // onCount(n): how many stops there are, after every refresh.
  // isAlive(): false once the extension was reloaded and this script is orphaned.
  function create({ onCount, isAlive }) {
    let items = []; // [{ el, kind, id }] in page order, from the last scan
    let stops = []; // the ones being shown, grouped (lib.js groupStops)
    let at = -1; // index of the current stop, -1 before the first jump
    let enabled = false;
    let style = 'pill';
    let closed = false; // ✕ was pressed on this page
    let ringed = null; // element carrying CURRENT
    let glow = null; // the running landing animation

    let ownScrollUntil = 0;
    let userScrolled = false; // since the last jump
    let scrollTimer = null;
    let watcher = null;

    let host = null;
    let bar = null;
    let num = null;

    // --- drawing -------------------------------------------------------------

    function build() {
      host = document.createElement('bh-jump-bar');
      const root = host.attachShadow({ mode: 'open' });
      const sheet = new CSSStyleSheet(); // unlike <style>, never blocked by the page's CSP
      sheet.replaceSync(CSS);
      root.adoptedStyleSheets = [sheet];

      const star = document.createElement('span');
      star.className = 'star';
      star.textContent = '★';
      star.setAttribute('aria-hidden', 'true');
      num = document.createElement('span');
      num.className = 'num';
      num.setAttribute('aria-live', 'polite');

      bar = document.createElement('div');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', 'Saved items on this page');
      bar.append(
        star,
        num,
        button('prev', 'Previous saved item', 'M6 15l6-6 6 6', () => go(-1)),
        button('next', 'Next saved item', 'M6 9l6 6 6-6', () => go(1)),
        button('close', 'Hide on this page', 'M7 7l10 10M17 7L7 17', () => {
          closed = true;
          render();
        }),
      );
      // Clicking the bar must not take the focus from the page…
      bar.addEventListener('mousedown', (e) => e.preventDefault());
      // …or reach the site's own handlers (click-outside, keyboard shortcuts).
      for (const type of ['click', 'dblclick', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup']) {
        root.addEventListener(type, (e) => e.stopPropagation());
      }
      root.append(bar);
    }

    const showing = () => enabled && !closed && stops.length > 0;

    // Writes only what changed, like everything else that runs after a scan.
    function render() {
      const ring = showing() && at >= 0 ? stops[at].main : null;
      if (ringed && ringed !== ring) ringed.removeAttribute(CURRENT);
      if (ring && !ring.hasAttribute(CURRENT)) ring.setAttribute(CURRENT, onDark(ring) ? 'dark' : 'light');
      ringed = ring;

      if (!showing()) {
        if (host) host.remove();
        return;
      }
      if (!host) build();
      const text = at < 0 ? `${stops.length} saved` : `${at + 1} / ${stops.length}`;
      if (num.textContent !== text) num.textContent = text;
      if (bar.className !== `bar ${style}`) bar.className = `bar ${style}`;
      if (!host.isConnected) document.documentElement.append(host);
    }

    // --- which stops, and which one is current ---------------------------------

    // The same element if it still shows the same item, else the nearest stop for
    // that item (the site may have re-rendered it), else none.
    function find(old, oldAt) {
      if (!old) return -1;
      let best = -1;
      for (let i = 0; i < stops.length; i++) {
        if (stops[i].id !== old.id) continue;
        if (stops[i].els.includes(old.main)) return i;
        if (best < 0 || Math.abs(i - oldAt) < Math.abs(best - oldAt)) best = i;
      }
      return best;
    }

    function update() {
      const old = stops[at];
      // Skip what the page isn't showing: YouTube keeps whole hidden pages around.
      stops = L.groupStops(items.filter(({ el }) => el.checkVisibility({ checkVisibilityCSS: true })), near);
      at = find(old, at);
      onCount(stops.length);
      render();
    }

    // Between scans. If the site has just removed a marked element, a scan is on
    // its way (childList mutation) and may find its replacement; wait for that
    // instead of losing the current place.
    function refresh() {
      if (!isAlive() || items.some(({ el }) => !el.isConnected)) return;
      update();
    }

    // A tab or menu opening changes only a class, which no scan sees. With a
    // margin this large, "intersecting" just means "has a box somewhere".
    function watch() {
      if (watcher) watcher.disconnect();
      removeEventListener('scroll', onScroll, true);
      if (!items.length) return;
      if (!watcher) watcher = new IntersectionObserver(refresh, { rootMargin: '1000000px' });
      for (const { el } of items) watcher.observe(el);
      addEventListener('scroll', onScroll, { capture: true, passive: true });
    }

    function setItems(next) {
      const changed = next.length !== items.length || next.some((n, i) => n.el !== items[i].el);
      items = next;
      if (changed) watch();
      update();
    }

    // --- jumping -----------------------------------------------------------------

    function onScroll() {
      const now = performance.now();
      if (now < ownScrollUntil) ownScrollUntil = Math.max(ownScrollUntil, now + SCROLL_IDLE_MS);
      else userScrolled = true;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(refresh, SCROLL_IDLE_MS);
    }

    // Vertical only: an item parked sideways in a carousel may never come fully
    // into view, and must not count as "scrolled away from".
    function onScreen(el) {
      const r = el.getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight;
    }

    // A wide glow in the marker colour that closes in on the item. It stays wide
    // while the page is still scrolling, so the part you notice happens on arrival.
    function glowOn(el) {
      if (glow) glow.cancel();
      const mine = el.animate([{ offset: 0, ...GLOW }], { duration: GLOW_MS, easing: 'ease-out' });
      glow = mine;
      mine.pause();
      const giveUp = performance.now() + LANDING_MAX_MS;
      let last = null;
      let still = 0;
      (function wait() {
        if (glow !== mine) return; // another jump took over
        const { top } = el.getBoundingClientRect();
        still = top === last && onScreen(el) ? still + 1 : 0;
        last = top;
        if (still >= LANDED_FRAMES || performance.now() > giveUp) mine.play();
        else requestAnimationFrame(wait);
      })();
    }

    function go(dir) {
      refresh();
      if (!showing()) return;
      const n = stops.length;
      if (at < 0 || (userScrolled && !onScreen(stops[at].main))) {
        // Start from what's on screen instead of some place the user has left.
        const first = stops.findIndex((s) => s.main.getBoundingClientRect().bottom > 0);
        const from = first < 0 ? n : first;
        at = (dir > 0 ? from : from - 1 + n) % n;
      } else {
        at = (at + dir + n) % n;
      }
      render();
      userScrolled = false;
      ownScrollUntil = performance.now() + SCROLL_START_MS;
      const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
      stops[at].main.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center', inline: 'nearest' });
      if (!calm) glowOn(stops[at].main);
    }

    // --- settings ------------------------------------------------------------------

    function configure(next) {
      enabled = next.enabled;
      style = next.style;
      if (!enabled) {
        closed = false;
        at = -1;
      }
      render();
    }

    function destroy() {
      clearTimeout(scrollTimer);
      items = [];
      stops = [];
      at = -1;
      watch();
      render();
    }

    return { setItems, refresh, configure, destroy };
  }

  globalThis.BHJumpBar = { create };
})();
