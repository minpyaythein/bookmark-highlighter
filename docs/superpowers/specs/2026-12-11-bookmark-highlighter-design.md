# Bookmark Highlighter — design spec (v0.1)

**Date:** 2026-12-11 · **Status:** approved (requirements from the user's brief + the
"Bookmark Highlighter Final" UI design, `docs/design/bookmark-highlighter-final.html`)

## Goal

On any site's listing pages, mark tiles/links whose URL is already in the user's
**existing** Chrome bookmarks (there are many). Start with YouTube plus a generic matcher
for every site, built so more sites are small adapters.

## Hard constraints (from the brief)

- Chrome MV3, plain JS, **no framework, no build step**.
- Minimal permissions: `bookmarks`, `storage`. `"incognito": "spanning"`.
- Settings live in `chrome.storage.local` — **never sync**.
- A page only ever receives **its own site's** keys, never the whole bookmark tree.
- MutationObserver (childList + `attributeFilter: ['href']`, 250 ms debounce), and only
  on sites that actually have bookmarks.
- Every scan also **unmarks** stale tiles (YouTube recycles tile elements).

## Architecture

| File | Role |
|---|---|
| `extension/lib.js` | Pure matching library shared by worker, content script, popup, options and Node tests. URL → `{site, key}`. |
| `extension/background.js` | Service worker. Builds `Map<site, Set<key>>` from `chrome.bookmarks.getTree()`, invalidates on bookmark events / rule changes, notifies tabs (debounced), answers `getKeys(host)`, sets the per-tab badge. |
| `extension/content.js` | Fetches keys once, scans `a[href]`, marks with `data-bh-saved` + injected CSS, observes mutations, unmarks stale elements, reports the count. |
| `extension/popup/*` | Design **1f** (count-first): per-site toggle, count, Exact/Series segment, Options link. |
| `extension/options/*` | Design **1h**: marker colour/badge text/outline + preview, disabled sites, custom site rules with a live pattern tester. |

### Keys

- **Adapter sites** (YouTube): `youtube:<11-char id>` for `watch?v=`, `youtu.be/`,
  `/shorts/`, `/live/`, `/embed/`, `/v/`, youtube-nocookie, music. Non-video URLs
  (channels, search, playlists) return `null` — otherwise a channel bookmark would
  mark every tile that links to the channel.
- **Custom rules** (`{domain, pattern}`): regex on the full URL, first capture group →
  `id:<group>`; URLs the pattern misses fall back to the generic key. Precedence:
  custom rule > adapter > generic.
- **Generic**: drop protocol, one `www.`/`m.`, hash, trailing slash and tracking params
  (`utm_*`, `ref`, `from`, `si`, `t`, `fbclid`, `gclid`, …); keep the rest, sorted.
  Site = normalized host (port kept).

### Marker (design 1a "Ring + solid pill")

- Tile: `outline` in the marker colour + `::after` pill badge (top-left, 6 px inset).
  `isolation: isolate` keeps the badge's z-index inside the tile (never over a sticky
  header). Properties are `!important` so host pseudo-element styles can't win.
- Text-only link (no `img/picture/video/canvas`): tinted background + hanging `★`.
- `position: relative` only when the element was `static`; `display: inline-block` only
  for an inline `<a>` that wraps an image. Both are recorded (`data-bh-pos`,
  `data-bh-disp`) and undone on unmark.
- No nodes are inserted into the host page — attributes + one `<style>` only.

## Decisions beyond the brief

1. **Debounce has a 1 s max wait.** A pure 250 ms debounce never fires on pages that
   mutate continuously (YouTube); the max wait guarantees a scan at least once a second.
2. **Series mode** is visible in the popup but disabled ("soon"). `matchModes[site]` is
   already stored (`'exact'` only), so the later phase plugs in without a migration.
   *Superseded 2026-12-13: the Series control and `matchModes` were removed, and exact is
   the only behaviour (DEVELOPMENT_LOG 2.3).*
3. **Theme** follows `prefers-color-scheme` (the design's Dark/Light switch on the
   options canvas was a mock-up control, not a feature).
4. **Popup can't see the tab URL** without the `tabs` permission (content-script matches
   don't grant it), so "not a web page" and "tab opened before install" share one message
   rather than adding a permission.
5. Marker badge ink colour is a deep shade of each swatch's hue (`lib.SWATCHES`).

## Later phase — Series mode (not built)

*Shelved 2026-12-13 (DEVELOPMENT_LOG 2.3). Kept here as the design notes if it ever returns.*

Adapters gain an optional `series(url) -> slug|null` (e.g. `/anime/<slug>/…`). In series
mode the index stores `series:<adapter>:<slug>` with `site = adapter name`, ignoring the
domain, so a bookmark of ep 12 marks ep 13 and survives mirror-domain changes. The
background would index both exact and series keys; the content script picks per
`matchModes[site]`.

## Testing

- `tests/unit/lib.test.js` (node:test): same video in every URL form → one key;
  different IDs never collide; generic normalization; custom rules; helpers.
- `tests/e2e/extension.spec.js` (Playwright, persistent context, `channel: 'chromium'`):
  bookmarks created through the service worker, a local server with static + lazily added
  links, a routed fake `youtube.com` for tile recycling, options-page rule flow, popup
  smoke, and a "page goes quiet" check (no self-triggered rescans).
