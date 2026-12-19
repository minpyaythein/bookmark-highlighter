# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A Chrome MV3 extension that marks tiles and links on any site whose URL is already in
the user's existing bookmarks. YouTube has a dedicated adapter; every other site uses a
generic URL normalizer; users can add regex "custom site rules". Plain JS, **no
framework, no build step** — `extension/` is loaded unpacked as-is.

`ARCHITECTURE.md` explains the design and the why; `DEVELOPMENT_LOG.md` is the dated
build record; `docs/superpowers/specs/` holds the approved spec; `docs/design/` holds the
UI design file the popup/options/marker were built from (open it in a browser).

## Commands

```bash
npm install && npx playwright install chromium   # once (Playwright is the only devDependency)

npm test              # unit tests: node --test on tests/unit (lib.js URL normalization)
npm run test:e2e      # Playwright: loads extension/ unpacked in Chromium (headless)
npm run test:all
npm run icons         # re-render extension/icons/*.png from scripts/make-icons.js
npm run zip           # bookmark-highlighter.zip of extension/ for the Web Store

node --test --test-name-pattern "YouTube" "tests/unit/*.test.js"   # subset of unit tests
npx playwright test -g "recycled"                                   # one e2e test
```

Manual run: `chrome://extensions` → Developer mode → **Load unpacked** → pick the
`extension/` folder (not the repo root — that would pull in `node_modules`). After code
changes press the reload icon on the extension card, then reload the target tab.

## Non-obvious architecture

**Everything is keyed as `{site, key}` by one pure function** — `createMatcher(rules).parse(url)`
in `extension/lib.js`. Two URLs are "the same" iff their `{site, key}` match. The
background indexes bookmarks as `Map<site, Set<key>>`; content scripts parse page links
with the same matcher. If you change normalization, both sides change together — and
add unit tests for both the "must match" and "must not match" cases.

**`lib.js` must stay a classic script with zero imports.** It is loaded by
`importScripts` (worker), as a manifest content-script entry, by `<script>` in
popup/options, and by `require` in Node tests. The UMD-ish footer handles all four.

**Adapters return `null` for URLs they can't identify** (e.g. YouTube channel links).
Don't "helpfully" fall back to generic keys for adapter hosts: a channel bookmark would
then mark every video tile containing that channel link. Precedence is
custom rule > adapter > generic.

**Pages only get their own site's keys** (`getKeys(host)`), and only sites with ≥1
bookmark get a MutationObserver. Cross-site links (an article on HN pointing at
example.com) are intentionally not matched in v0.1.

**Every scan unmarks stale elements first.** YouTube recycles tile elements and swaps
hrefs. Marking is attributes (`data-bh-saved="tile|link"`, plus `data-bh-pos` /
`data-bh-disp` when we had to touch inline `position`/`display`) + one injected `<style>`.
Never insert nodes into host pages — the jump bar's `<bh-jump-bar>` is the single
exception — and never write to the DOM in a scan unless something changed: our own
childList mutation would retrigger the observer (this bug happened once; the "goes quiet"
e2e tests guard it).

**The jump bar owns the count.** `content.js` hands marked elements to `jump-bar.js`
(`setItems`), which drops the ones not being shown, groups neighbours that are the same item
(`lib.groupStops`), and reports the number of stops. Toolbar badge, popup and bar all use
that number, also when the bar is switched off. Things that look removable but aren't:
- Refreshes between scans are skipped while a marked element is detached. The scan that
  follows may find its replacement; refreshing earlier loses the user's place.
- `stopId` uses the page URL for custom-rule keys, because one key can cover a whole series.
- The bar's events stop at its shadow root, so they don't trigger the site's own handlers.
- The landing glow animates registered custom properties (`--bh-ring`, `--bh-ring-color`)
  with `element.animate()`. Animating `box-shadow` itself loses to our `!important`, and a CSS
  `animation` on the tile would replace the site's own.

**Never change the containing block of host content.** `position: relative` on a link
whose image is `position: absolute` against an ancestor outside the link collapses the
thumbnail to the link's (often 0×0) box. `targetFor` → `outsidePositionedBox` marks that
positioned ancestor instead (guarded by the "absolutely positioned thumbnails" e2e test,
fixture `tests/e2e/pages/abs-thumbs.html`). When marking logic changes, verify on real
pages by measuring element rects before/after, not just by checking attributes.

**The index is in memory and disposable.** The MV3 worker dies when idle; `getIndex()`
rebuilds lazily. Bookmark events set `indexPromise = null` immediately (no stale reads)
and debounce only the tab notification (`indexChanged`). Imports are coalesced via
`onImportBegan/Ended`.

**Settings are `chrome.storage.local` only, never sync.** Shape: `lib.defaultSettings()`.
Popup/options write storage; content scripts react through `storage.onChanged`
(`marker`, `disabledSites`, `jumpBar`); `customRules` changes go through the background (rebuild →
`indexChanged`).

**No `tabs` permission.** The popup cannot read `tab.url`; it asks the content script
(`getStatus`) instead. Don't add permissions casually — minimal permissions is a
requirement.

**Exact matching is the only behaviour; there is no Series mode.** The popup has no
match-mode control and settings have no `matchModes` (both removed 2026-12-13, the user's
call). It shows one line under the count instead. Series-style matching is a custom rule
whose capture group is the show slug. Don't bring back a disabled "soon" control.

## Layout

- `extension/manifest.json` — MV3 manifest (permissions: bookmarks, storage).
- `extension/lib.js` — matcher, adapters, settings defaults, small helpers.
- `extension/background.js` — index, bookmark/storage listeners, `getKeys`, badge.
- `extension/content.js` — scan / mark / unmark / observe; `getStatus` for the popup.
- `extension/jump-bar.js` — the floating Next / Previous bar, current item, and the count
  (content script, loaded between `lib.js` and `content.js`).
- `extension/popup/`, `extension/options/` — UI per the design; `extension/ui/tokens.css` shared tokens.
- `tests/unit/` — node:test; `tests/e2e/` — Playwright fixtures, spec, fixture pages.
- `scripts/make-icons.js` — dev-only icon renderer (PNG output is committed).

## Adding a site adapter

Append an object to `ADAPTERS` in `lib.js`: `{ name, hosts[], id(url) -> id|null,
tileSelector? }`. Add unit tests (all URL forms → same key, different IDs differ,
non-content URLs → null). If the site recycles DOM, add an e2e case like the YouTube one
(routed fake page).

## Docs policy

Keep `README.md`/`README.ja.md` (lockstep), `ARCHITECTURE.md` and `DEVELOPMENT_LOG.md`
updated as development proceeds — dated entries, real code snippets.
