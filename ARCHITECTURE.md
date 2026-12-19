# How Bookmark Highlighter Works — interview-prep cheat sheet

A plain-English tour of the design and the important code, written so I can answer
questions about it confidently. For installing and running it, see `README.md` — this
file is the "explain it to an interviewer" one.

---

## 1. The 30-second pitch

> "It's a Manifest V3 Chrome extension, plain JavaScript with no build step, that marks
> tiles and links you've already bookmarked, on YouTube or any site. The interesting part
> is URL identity: one pure function turns any URL into a site and a key, so `youtu.be/X`,
> `/shorts/X` and `watch?v=X&t=42` all count as the same video, and `utm_` junk is ignored.
> It only needs two permissions, keeps everything local, and it's tested for real:
> Playwright loads the unpacked extension, creates bookmarks through the service worker and
> fakes youtube.com to check that recycled tiles get unmarked."

---

## 2. Stack — and *why* each piece (the "why" is what gets asked)

| Layer | Choice | Why I picked it |
|---|---|---|
| Platform | Chrome MV3 (service worker + content script) | MV3 is the only option for new Chrome extensions; the worker owns the bookmark data, the content script owns the page. |
| Language | Plain JS, no framework, no bundler | The UI is two small pages and the logic is DOM work. No build step means `extension/` *is* the shipped artifact, so nothing can drift between source and build. |
| Shared logic | One classic-script `lib.js` | It must load in four places (worker `importScripts`, content script, popup/options `<script>`, Node `require`). Avoiding ES modules keeps it loadable everywhere without a bundler. |
| Data | `chrome.bookmarks` (read) + `chrome.storage.local` | The user's existing bookmarks are the source of truth; settings stay local (never `sync`) by requirement. |
| Unit tests | `node:test` | Zero dependencies; `lib.js` is pure, so tests just `require` it. |
| E2E | Playwright persistent context, `channel: 'chromium'` | Extensions only run in a persistent Chromium context; the `chromium` channel allows headless runs. |

**Common follow-ups:**
- *"Why not React for the options page?"* → Three short forms. A framework would add a build step to an extension whose main selling point is being simple and inspectable.
- *"Why not a declarative content script with `chrome.scripting`?"* → That needs the `scripting` permission plus host permissions on top. A manifest content script on `http(s)://*/*` does the job within the "bookmarks + storage" permission budget.
- *"Why not store the index in `chrome.storage`?"* → Rebuilding from `getTree()` takes milliseconds even for tens of thousands of bookmarks. A persisted copy would be a second source of truth that can go stale.

---

## 3. The big idea: everything is `{site, key}`

Every URL — a bookmark, a link on the page — goes through **one pure function**,
`createMatcher(rules).parse(url)`. Two URLs are "the same thing" exactly when their
`{site, key}` are equal. Everything else is plumbing around that equality.

```
               lib.js  createMatcher(customRules).parse(url)
                       ┌───────────────────────────────────────────┐
  any URL ───────────► │ custom rule?  → {domain,  "id:<group 1>"} │
                       │ adapter?      → {"youtube","youtube:<id>"}│──► {site, key} | null
                       │ otherwise     → {host,    normalized URL} │
                       └───────────────────────────────────────────┘
                              ▲                              ▲
           background.js      │                              │      content.js
   bookmarks.getTree() ───────┘                              └────── document a[href]
   Map<site, Set<key>>  ── getKeys(host) → one site's keys ──►  Set<key> → mark / unmark
```

The `site` is the routing key (a page only downloads its own site's keys). The `key`
is the identity check. "Every episode of a show" is just a coarser key: a custom rule
whose capture group is the show slug (§8).

---

## 4. Page lifecycle

```
[1] Tab loads https://www.youtube.com/  → manifest injects lib.js + content.js (document_idle)
[2] content: read settings (storage.local); paused on this host? → report 0, stay idle
[3] content → worker: {type:'getKeys', host:'www.youtube.com'}
[4] worker: getIndex() — reuse the in-memory Map or rebuild from bookmarks.getTree()
            siteForHost → 'youtube' → reply {site:'youtube', keys:[...only YouTube keys]}
[5] content: no keys? → report 0, no observer (pages without bookmarks cost nothing)
[6] content: scan(): parse each a[href] → tileSelector? mark the tile : mark the link
            unmark anything marked that no longer matches
            → jumpBar.setItems(): group into stops, draw the bar → report count → badge "12"
[7] MutationObserver (childList + href attrs) → debounced 250 ms, max wait 1 s → scan()
[8] User bookmarks a video → worker: indexPromise = null; 400 ms later rebuild once,
    send {type:'indexChanged'} to every tab → content re-runs [3]–[6]
[9] Popup opens → tabs.sendMessage(getStatus) → {hostname, site, enabled, count}
```

---

## 5. Key parts in code

### The matcher (`extension/lib.js`)
```js
    function parse(input) {
      const u = toUrl(input);
      if (!u) return null;
      const rule = ruleForHost(u.host);
      if (rule) {
        const m = rule.re.exec(u.href);
        if (m && m[1]) return { site: rule.domain, key: 'id:' + m[1] };
        return { site: rule.domain, key: normalizeUrl(u) };
      }
      const adapter = adapterForHost(u.host);
      if (adapter) {
        const id = adapter.id(u);
        return id ? { site: adapter.name, key: adapter.name + ':' + id } : null;
      }
      return { site: normalizeHost(u.host), key: normalizeUrl(u) };
    }
```
Precedence goes custom rule > adapter > generic, because the user knows their site better
than my defaults do. The important asymmetry: **an adapter returns `null` for URLs it
can't identify.** A YouTube video tile also links to its channel. If channel URLs fell
back to generic keys, bookmarking a channel would mark every video tile from that
channel. A custom rule that misses its pattern *does* fall back to generic, because rules
have no tile selector, so there's nothing to over-mark.

### Scan = mark + unmark (`extension/content.js`)
```js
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
```
Each scan recomputes the whole desired state and diffs it against the DOM. There's no
incremental bookkeeping that could drift. That's what makes YouTube's element recycling
safe: an `<ytd-rich-item-renderer>` that now shows a different video simply isn't in
`wanted`, so it gets unmarked. `parseHref` caches by href string, so a rescan of a
1,000-link page is a few Map lookups.

Marking is **attributes + one `<style>`**, never inserted nodes (the jump bar below is the
one exception). The tile gets an
`outline` plus an `::after` pill badge. `isolation: isolate` keeps the badge's z-index
inside the tile, so it can't float above YouTube's sticky header. Inline `position` is
touched only when the element was `static`, and that's recorded in `data-bh-pos` so
`unmark` can restore it exactly.

One real-world gotcha shaped `targetFor`. Many sites build thumbnails as
`<figure style="position:relative"><a><img style="position:absolute"></a></figure>`.
There the `<a>` is a 0×0 inline box and the image is sized by the figure. Making that
link `position: relative` would hijack the image's containing block and collapse the
thumbnail to 0×0. So when the media is absolutely positioned against an ancestor
*outside* the link, that ancestor is marked instead (`outsidePositionedBox`). It's
already positioned, so the host layout doesn't change at all.

### The jump bar (`extension/jump-bar.js`)
A floating bar that steps through the saved items like Ctrl+F. It's the only node the
extension adds to a page: one `<bh-jump-bar>` with a shadow root, fixed-position and 0×0, so
the site's CSS can't touch it and it can't move the layout. It exists only while it shows.

What it steps through are **stops**, not marked elements. A thumbnail and its title are two
marked links but one item, so neighbours with the same id that are also near each other merge:
```js
      if (!stop || stop.id !== id || !near(stop.els[stop.els.length - 1], el)) {
        stop = { id, main: el, els: [] };
        stops.push(stop);
        hasTile = false;
      }
```
Three things made it harder than it looks:
- **Not everything marked is visible.** YouTube keeps old pages hidden in the DOM. Stops are
  filtered with `checkVisibility()`, and an `IntersectionObserver` with a huge margin notices
  when a tab or menu opens, because a class change is invisible to the MutationObserver.
- **Sites replace elements.** The current item is remembered by identity, not by node. And if a
  marked element has just been detached, the bar waits for the next scan before deciding the
  item is gone:
```js
    function refresh() {
      if (!isAlive() || items.some(({ el }) => !el.isConnected)) return;
      update();
    }
```
- **Whose scroll was it?** If you scroll away by hand, Next continues from what's on screen.
  So scroll events caused by our own smooth jump must not count as yours.

The landing glow animates two registered custom properties (`@property --bh-ring`,
`--bh-ring-color`) through `element.animate()`. Animating `box-shadow` directly does nothing,
because `!important` beats animations, and a CSS `animation` on the tile would replace the
site's own. It starts paused and plays once the item has stopped moving:
```js
        still = top === last && onScreen(el) ? still + 1 : 0;
        last = top;
        if (still >= LANDED_FRAMES || performance.now() > giveUp) mine.play();
        else requestAnimationFrame(wait);
```

### Debounce with a max wait (`extension/content.js`)
```js
  // Debounced (250 ms) with a max wait, so a page that never stops mutating
  // (YouTube, live feeds) is still rescanned at least once a second.
  function scheduleScan() {
    const now = Date.now();
    if (!firstMutationAt) firstMutationAt = now;
    clearTimeout(scanTimer);
    const delay = Math.min(SCAN_DEBOUNCE_MS, Math.max(0, firstMutationAt + SCAN_MAX_WAIT_MS - now));
    scanTimer = setTimeout(scan, delay);
  }
```
A plain debounce resets on every mutation. On a page that mutates every 100 ms it would
**never** fire. The max wait bounds staleness to 1 s.

### Stale-immediately, notify-later (`extension/background.js`)
```js
// Mark the index stale right away (so the next getKeys never sees old data),
// but debounce telling the tabs — a folder move or bulk delete fires many events.
function invalidate() {
  indexPromise = null;
  if (importing) return; // onImportEnded notifies once at the end
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(notifyTabs, REBUILD_DEBOUNCE_MS);
}
```
Two separate concerns. **Correctness**: never serve a stale index, so it's invalidated
synchronously. **Cost**: don't wake 30 tabs 200 times during a bulk delete, so only the
notification is debounced. `notifyTabs` awaits one rebuild before messaging, so the
tabs' `getKeys` calls all hit a warm index.

---

## 6. Configuration

| Where | What |
|---|---|
| `lib.js` `defaultSettings()` | Storage shape: `marker {color,text,outline,thickness}`, `disabledSites[]`, `customRules[{id,domain,pattern}]`, `jumpBar {enabled,style}`. |
| `lib.js` `JUMP_BAR_STYLES` | `pill` (bottom right, default), `find` (top right), `rail` (right edge). Their CSS is in `jump-bar.js`. |
| `jump-bar.js` `SAME_STOP_PX` | 300 px: links to one item further apart than this are separate stops. |
| `lib.js` `TRACKING_PARAMS` + `utm_*` | Query params ignored by generic matching. |
| `lib.js` `ADAPTERS` | Site adapters (`youtube` today): hosts, ID extractor, tile selector. |
| `lib.js` `SWATCHES`, `BADGE_PRESETS` | Ten marker colours (+ badge ink per colour) and badge-text presets. A custom colour is any other `marker.color`; `inkFor` gives it black or white badge text. |
| `lib.js` `OUTLINE_WIDTHS` | Ring thickness per `marker.thickness` level: thin 2 px, medium 4 px, thick 6 px (default). `outlineWidth(marker)` resolves it for the content script and the options preview. |
| `content.js` `SCAN_DEBOUNCE_MS` / `SCAN_MAX_WAIT_MS` | 250 ms / 1000 ms rescan timing. |
| `background.js` `REBUILD_DEBOUNCE_MS`, `BADGE_BG/FG` | 400 ms tab-notify debounce; toolbar badge colours `#22c55e` / `#052e16`. |
| `ui/tokens.css` | Design tokens (dark default, light via `prefers-color-scheme`). |

---

## 7. Likely interview Q&A — quick-fire

| Question | One-line answer |
|---|---|
| "What happens when the service worker dies?" | Nothing breaks. The index is a lazily rebuilt cache, tab badges persist in Chrome, and listeners are registered at top level so events wake the worker. |
| "How do you avoid sending 50k bookmarks to every page?" | The index is bucketed by site; `getKeys(host)` returns one bucket. |
| "Why can't your observer loop on itself?" | The attribute filter is `href` only, and every write happens only when something changed: the stylesheet, and the jump bar's one node going in or out. The bar's text lives in a shadow root the observer can't see. An e2e test asserts the page goes completely quiet. |
| "How do you test a Chrome extension?" | Playwright persistent context with `--load-extension`. Bookmarks are created via `serviceWorker.evaluate(chrome.bookmarks.create)`, pages are served locally, youtube.com is faked with `context.route`. |
| "How did you know the tests can actually fail?" | I sabotaged the unmark loop and watched the YouTube recycling test fail before restoring it. |
| "Why is the popup's count from the content script, not the worker?" | The content script knows the live DOM. Without the `tabs` permission the popup can't even read the tab URL, so it asks the page directly. |
| "How would you add Netflix?" | One adapter object (hosts, `id(url)`, `tileSelector`) plus its unit tests. |

---

## 8. The honest trade-offs (say these *before* you're asked)

1. **Same-site matching only.** A link on Hacker News to an article you bookmarked on
   example.com isn't marked, because pages only fetch their own site's keys. That keeps
   messages small and observers off most sites. The upgrade is a second, opt-in
   "all sites" mode that ships a compact hash set of all keys.
2. **Exact matching only; no Series mode.** The popup used to show an Exact/Series
   segment with Series disabled ("soon"). It was removed on 2026-12-13 because a control
   that does nothing is noise. Exact is the only behaviour, and the popup states it in one
   line under the count. Series-style matching (bookmark ep 12 → ep 13 is marked too)
   works per site today through a custom rule that captures the show slug. If it ever
   becomes built-in, the shape would be: adapters gain `series(url) → slug`, and the
   index stores `series:<adapter>:<slug>` with `site = adapter name`, which is
   domain-free, so it survives mirror domains. Nothing in the code reserves it now.
3. **Host CSS can still win occasionally.** Badges are `::after` with `!important`, but a
   host `!important` rule or `overflow: hidden` on an ancestor can clip the outline, and the
   jump bar's ring with it. An overlay element per marker would be more robust, but it would
   mean inserting many nodes into the host DOM and keeping them aligned, which this design
   deliberately avoids.
4. **One small layout exception.** An inline `<a>` wrapping an in-flow image is switched
   to `inline-block` while marked, so it has a box for the outline and badge. That can
   shift a pixel or two on odd layouts. Absolutely positioned thumbnails are handled by
   marking their positioned box instead (§5). That case once collapsed images to 0×0 on
   a real site; it now has an e2e test.
5. **Pages open before install show "Not available here".** The extension doesn't
   re-inject into existing tabs (that would need the `scripting` permission). Reloading
   the tab fixes it.
6. **YouTube selectors will drift.** `tileSelector` is a list of current element names.
   When YouTube renames one, links still match but get the plain link style instead of the
   tile style. The fix is a one-line adapter update.
7. **The jump bar can cover something.** A fixed bar will sit on some site's chat button or
   header. That's why there are three positions, a ✕ for the current page, and an off switch.
