/*
 * Bookmark Highlighter — content script (runs after lib.js and jump-bar.js on
 * every http(s) page).
 *
 * 1. Ask the background for this site's bookmark keys (once, and again when the
 *    index changes).
 * 2. Scan a[href]; for each link whose {site, key} is bookmarked, mark its tile
 *    (adapter tileSelector) or the link itself with data-bh-saved.
 * 3. Every scan also UNMARKS elements that no longer match — YouTube reuses tile
 *    elements and just swaps their hrefs.
 * 4. Only sites with at least one bookmark get a MutationObserver.
 * 5. Hand the marked elements to the jump bar, which also does the counting.
 *
 * Marking is attribute + injected CSS only. The jump bar's host element is the one
 * node we add to a page; nothing else may, and a scan that finds no change must not
 * write, or our own work would retrigger the childList observer.
 */
(() => {
  'use strict';
  if (globalThis.__bhContentLoaded) return; // guard against double injection
  globalThis.__bhContentLoaded = true;

  const L = globalThis.BHLib;
  const ATTR = 'data-bh-saved'; // "tile" | "link"
  const POS_ATTR = 'data-bh-pos'; // we added position:relative
  const DISP_ATTR = 'data-bh-disp'; // we added display:inline-block
  const STYLE_ID = 'bh-marker-style';
  const SCAN_DEBOUNCE_MS = 250;
  const SCAN_MAX_WAIT_MS = 1000; // pages that mutate nonstop still get scanned
  const MEDIA = 'img, picture, video, canvas';
  const PARSE_CACHE_MAX = 5000;

  let settings = L.defaultSettings();
  let matcher = L.createMatcher([]);
  let site = null;
  let tileSelector = null;
  let keys = new Set();
  let enabled = false;
  let observer = null;
  let scanTimer = null;
  let firstMutationAt = 0;
  let lastCount = -1;
  let queue = Promise.resolve();
  let styleEl = null;
  const parseCache = new Map();
  const jumpBar = globalThis.BHJumpBar.create({ onCount: report, isAlive: () => !shutdownIfOrphaned() });

  // --- extension plumbing ----------------------------------------------------

  function alive() {
    try {
      return !!chrome.runtime.id;
    } catch (_) {
      return false;
    }
  }

  // After the extension is reloaded/updated, this orphaned script must go quiet.
  function shutdownIfOrphaned() {
    if (alive()) return false;
    stopObserving();
    jumpBar.destroy();
    return true;
  }

  async function send(msg) {
    if (shutdownIfOrphaned()) return null;
    try {
      return await chrome.runtime.sendMessage(msg);
    } catch (_) {
      return null;
    }
  }

  function report(count) {
    if (count === lastCount) return;
    lastCount = count;
    send({ type: 'count', count });
  }

  // --- styles ----------------------------------------------------------------

  const STATIC_CSS = `
[data-bh-saved="tile"] {
  outline: var(--bh-marker-width) solid var(--bh-marker) !important;
  outline-offset: 0 !important;
  isolation: isolate !important;
}
[data-bh-saved="tile"]::after {
  all: initial !important;
  content: var(--bh-badge-text) !important;
  position: absolute !important;
  top: 6px !important;
  left: 6px !important;
  z-index: 2147483000 !important;
  display: block !important;
  box-sizing: border-box !important;
  height: 20px !important;
  max-width: calc(100% - 12px) !important;
  padding: 0 7px !important;
  border-radius: 999px !important;
  background: var(--bh-marker) !important;
  color: var(--bh-marker-ink) !important;
  font: 600 11px/20px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif !important;
  white-space: nowrap !important;
  overflow: hidden !important;
  text-overflow: ellipsis !important;
  box-shadow: 0 0 0 1px rgb(0 0 0 / 0.22), 0 1px 3px rgb(0 0 0 / 0.3) !important;
  pointer-events: none !important;
}
[data-bh-saved="link"] {
  background-color: color-mix(in srgb, var(--bh-marker) 18%, transparent) !important;
  border-radius: 4px !important;
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
[data-bh-saved="link"]::before {
  all: initial !important;
  content: "\\2605" !important;
  position: absolute !important;
  left: -1.15em !important;
  top: 0 !important;
  color: var(--bh-marker) !important;
  font: inherit !important;
  line-height: inherit !important;
  text-shadow: 0 0 1px rgb(0 0 0 / 0.45) !important;
  pointer-events: none !important;
}
/* The jump bar's current item: a gap, then a ring, black on light pages and white on
   dark ones. jump-bar.js animates the two registered properties for the landing glow;
   animating box-shadow itself would lose to our own !important. */
@property --bh-ring { syntax: "<length>"; inherits: false; initial-value: 0px; }
@property --bh-ring-color { syntax: "<color>"; inherits: false; initial-value: #000; }
[data-bh-current] { --bh-gap: 2px; --bh-gap-color: #fff; --bh-ring: 4px; --bh-ring-color: #000; }
[data-bh-current="dark"] { --bh-gap-color: #000; --bh-ring-color: #fff; }
[data-bh-saved="tile"][data-bh-current] {
  box-shadow: 0 0 0 calc(var(--bh-marker-width) + var(--bh-gap)) var(--bh-gap-color),
    0 0 0 calc(var(--bh-marker-width) + var(--bh-gap) + var(--bh-ring)) var(--bh-ring-color) !important;
}
[data-bh-saved="link"][data-bh-current] {
  --bh-gap: 3px;
  --bh-ring: 2px;
  background-color: color-mix(in srgb, var(--bh-marker) 45%, transparent) !important;
  box-shadow: 0 0 0 var(--bh-gap) var(--bh-gap-color),
    0 0 0 calc(var(--bh-gap) + var(--bh-ring)) var(--bh-ring-color) !important;
}`;

  function varsCss() {
    const m = settings.marker;
    const text = (m.text || '').trim().slice(0, L.BADGE_TEXT_MAX) || '★';
    return `[data-bh-saved] {
  --bh-marker: ${m.color};
  --bh-marker-ink: ${L.inkFor(m.color)};
  --bh-marker-width: ${L.outlineWidth(m)};
  --bh-badge-text: ${L.cssString(text)};
}`;
  }

  // Called on every scan, so it must not write to the DOM unless something
  // changed: rewriting the sheet is a childList mutation, which would fire our
  // own observer and rescan forever.
  function ensureStyle() {
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = STYLE_ID;
    }
    const css = varsCss() + STATIC_CSS;
    if (styleEl.textContent !== css) styleEl.textContent = css;
    // Some SPAs rebuild <head>; re-attach if our sheet was dropped.
    if (!styleEl.isConnected) (document.head || document.documentElement).appendChild(styleEl);
  }

  // --- marking ---------------------------------------------------------------

  function parseHref(href) {
    let hit = parseCache.get(href);
    if (hit === undefined) {
      if (parseCache.size >= PARSE_CACHE_MAX) parseCache.clear();
      hit = matcher.parse(href);
      parseCache.set(href, hit);
    }
    return hit;
  }

  // Which element shows the marker, and in which style.
  function targetFor(link) {
    if (tileSelector) {
      const tile = link.closest(tileSelector);
      if (tile) return [tile, 'tile'];
    }
    const media = link.querySelector(MEDIA);
    if (!media) return [link, 'link'];
    return [outsidePositionedBox(link, media) || link, 'tile'];
  }

  // Common thumbnail markup: <figure style="position:relative"><a><img
  // style="position:absolute"></a></figure>. The image is laid out against the
  // figure, and the <a> has no box of its own (0x0). Marking the link would make
  // it position:relative, steal the image's containing block and collapse the
  // thumbnail to 0x0. So when the media (or a wrapper between it and the link)
  // is absolutely positioned against an ancestor OUTSIDE the link, that ancestor
  // is the real thumbnail box — mark it instead. It is already positioned, so
  // mark() changes nothing about its layout.
  function outsidePositionedBox(link, media) {
    for (let n = media; n && n !== link; n = n.parentElement) {
      const pos = getComputedStyle(n).position;
      if (pos !== 'absolute' && pos !== 'fixed') continue;
      const box = n.offsetParent;
      const outside = box && box !== link && box.contains(link);
      return outside && box !== document.body && box !== document.documentElement ? box : null;
    }
    return null;
  }

  function mark(el, kind) {
    if (el.getAttribute(ATTR) === kind) return;
    const cs = getComputedStyle(el);
    // The badge / hanging star are absolutely positioned against the element.
    // Only touch position when the page left it static.
    if (cs.position === 'static') {
      el.style.setProperty('position', 'relative');
      el.setAttribute(POS_ATTR, '');
    }
    // An inline <a> around an image has no useful box for an outline + badge.
    if (kind === 'tile' && cs.display === 'inline' && !el.hasAttribute(DISP_ATTR)) {
      el.style.setProperty('display', 'inline-block');
      el.setAttribute(DISP_ATTR, '');
    }
    el.setAttribute(ATTR, kind);
  }

  function unmark(el) {
    el.removeAttribute(ATTR);
    if (el.hasAttribute(POS_ATTR)) {
      el.style.removeProperty('position');
      el.removeAttribute(POS_ATTR);
    }
    if (el.hasAttribute(DISP_ATTR)) {
      el.style.removeProperty('display');
      el.removeAttribute(DISP_ATTR);
    }
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  }

  function scan() {
    clearTimeout(scanTimer);
    scanTimer = null;
    firstMutationAt = 0;
    if (shutdownIfOrphaned()) return;

    const wanted = new Map(); // element -> { el, kind, id }, in page order
    if (enabled && keys.size) {
      ensureStyle();
      for (const a of document.querySelectorAll('a[href]')) {
        if (typeof a.href !== 'string') continue; // SVG <a>
        const hit = parseHref(a.href);
        if (!hit || hit.site !== site || !keys.has(hit.key)) continue;
        const [el, kind] = targetFor(a);
        const seen = wanted.get(el);
        if (!seen) wanted.set(el, { el, kind, id: L.stopId(hit, a.href) });
        else if (kind === 'tile') seen.kind = kind;
      }
    }
    // Stale markers first: a recycled tile whose href changed must lose its badge.
    for (const el of document.querySelectorAll('[' + ATTR + ']')) {
      if (!wanted.has(el)) unmark(el);
    }
    for (const { el, kind } of wanted.values()) mark(el, kind);
    jumpBar.setItems(Array.from(wanted.values())); // reports the count
  }

  // Debounced (250 ms) with a max wait, so a page that never stops mutating
  // (YouTube, live feeds) is still rescanned at least once a second.
  function scheduleScan() {
    const now = Date.now();
    if (!firstMutationAt) firstMutationAt = now;
    clearTimeout(scanTimer);
    const delay = Math.min(SCAN_DEBOUNCE_MS, Math.max(0, firstMutationAt + SCAN_MAX_WAIT_MS - now));
    scanTimer = setTimeout(scan, delay);
  }

  function observe() {
    if (observer) return;
    observer = new MutationObserver(scheduleScan);
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href'],
    });
  }

  function stopObserving() {
    if (observer) observer.disconnect();
    observer = null;
    clearTimeout(scanTimer);
    scanTimer = null;
  }

  // --- state -----------------------------------------------------------------

  async function refresh() {
    matcher = L.createMatcher(settings.customRules);
    parseCache.clear();
    const adapter = matcher.adapterForHost(location.host);
    tileSelector = (adapter && adapter.tileSelector) || null;
    site = matcher.siteForHost(location.host);
    enabled = !L.isSiteDisabled(location.hostname, settings.disabledSites);
    keys = new Set();

    if (enabled) {
      const res = await send({ type: 'getKeys', host: location.host });
      if (res && !res.error) {
        site = res.site;
        keys = new Set(res.keys);
      }
    }

    if (enabled && keys.size) observe();
    else stopObserving(); // no bookmarks here (or paused): stay idle
    scan(); // marks, or clears everything and reports 0
  }

  // Serialize refreshes so a burst of changes can't interleave.
  function queueRefresh() {
    queue = queue.then(refresh, refresh).catch(() => {});
    return queue;
  }

  function status() {
    return {
      hostname: L.hostnameOf(location.hostname),
      site,
      enabled,
      hasBookmarks: keys.size > 0,
      count: Math.max(lastCount, 0),
    };
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'indexChanged') {
      queueRefresh();
      return;
    }
    if (msg.type === 'getStatus') {
      queue.then(() => {
        jumpBar.refresh();
        sendResponse(status());
      });
      return true;
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || shutdownIfOrphaned()) return;
    const next = {};
    for (const k of Object.keys(changes)) next[k] = changes[k].newValue;
    settings = L.withDefaults(Object.assign({}, settings, next));
    if (changes.marker && styleEl) ensureStyle();
    if (changes.jumpBar) jumpBar.configure(settings.jumpBar);
    if (changes.disabledSites) queueRefresh();
    // customRules: the background rebuilds the index and sends 'indexChanged'.
  });

  chrome.storage.local.get(null).then((raw) => {
    settings = L.withDefaults(raw);
    jumpBar.configure(settings.jumpBar);
    queueRefresh();
  });
})();
