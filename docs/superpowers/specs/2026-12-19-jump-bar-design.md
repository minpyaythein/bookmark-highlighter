# Jump bar — design

**Date:** 2026-12-19 · **Status:** approved

## Intent

Spot the saved items on a page without hunting for them by scrolling. A small floating bar
steps Next / Previous through them, the way Ctrl+F steps through its matches.

## What was decided

- A floating bar on the page that can be switched on and off.
- Three styles, all available, chosen in a new **Jump bar** section on the options page:
  corner pill (bottom right), find bar (top right), side rail (right edge, middle).
- Duplicates, counts, scrolling and the popup switch as described below.

## The bar

- Shows `★`, the position, Previous, Next and ✕. The position reads `7 saved` before the
  first jump, then `3 / 7`. Wraps around at both ends.
- Only appears when the page has at least one saved item and the site isn't paused.
- ✕ hides it on that page until a reload. Switching the feature off and on also brings it back.
- Light/dark follows the browser theme, like the popup.
- A jump scrolls the item to the middle of the screen (no animation under
  `prefers-reduced-motion`) and gives it a ring outside the normal marker, black on light pages
  and white on dark ones, so it stands out with any marker colour and even with the outline
  switched off. A text link also gets a stronger tint.
- Landing: a wide glow in the marker colour closes in and becomes the ring (0.5 s, as in the
  mockup). It stays wide until the scrolling ends. Not shown under `prefers-reduced-motion`.
- It only moves the view. It never opens the item.

## Which items it stops on

- Page order. Links to the same item are **one stop** when they follow each other in that order
  and sit close together, at most 300 px apart vertically (a thumbnail and its title). Both stay
  highlighted; the ring goes on the tile if there is one. The same item further down the page is
  its own stop.
  A custom rule can give a whole series one key; there, "the same" means the same page, so an
  episode list is many stops. *(Added while planning.)*
- Items that aren't rendered are skipped. YouTube keeps hidden pages in the DOM.
- Lazily loaded items join as they appear. The current item is kept through a rescan while it
  is still on the page and still saved; otherwise the bar goes back to `N saved`.
- If you scrolled the current item off screen yourself, Next / Previous continue from what is
  on screen.
- The toolbar badge and popup count use the number of stops too, so all three always agree.
  Sites that mark an item twice will show a lower number than before.

## Settings

`jumpBar: { enabled: true, style: 'pill' }` in `chrome.storage.local`; `style` is `pill`,
`find` or `rail`, and an unknown value falls back to `pill`. It applies to every site, and
open pages update live.

- **Options:** a "Jump bar" section after "Marker style", with the switch and a small picture
  of each style to choose from. The style choice is disabled, but kept, while the bar is off.
- **Popup:** a "Jump bar" switch under the site switch. Same setting as the one in Options.

## Approaches

1. **One isolated element on the page (chosen).** A single fixed-position host with a shadow
   root. The site's CSS can't restyle it and it can't move the page's layout. The cost is one
   exception to "never insert nodes into host pages".
2. **Buttons in the popup.** Nothing on the page, but the popup closes on the first click
   outside it and covers part of the page.
3. **Chrome's side panel.** Stays open, but needs a new permission and takes a column of the
   window.

## Constraints

- No new permissions, no framework, no build step.
- The bar's element is the only node we ever add, and it goes in once. A scan still writes
  nothing when nothing changed (the "goes quiet" e2e test must keep passing).
- Ringing the current item must not change any element's size or containing block.
- When the extension is reloaded or updated, the old script's bar goes away as soon as the page
  is scrolled or changes, or the bar is clicked.

## Not included

Keyboard shortcuts, dragging the bar around, opening items from the bar, per-site on/off for
the bar alone.

## Tests and docs

- Unit: defaults, fallback for a bad `style`, grouping of duplicates.
- E2E: stepping and wrapping, duplicates as one stop, hidden items skipped, lazy items joining,
  ✕, the switch in Options and in the popup, each style's position, live updates, and no layout
  change. Two existing counts change because of duplicates: 5 → 4 and 3 → 2.
- Update both READMEs, `ARCHITECTURE.md`, `DEVELOPMENT_LOG.md`, and the "never insert nodes"
  rule in `CLAUDE.md`.

## Left to the builder

Exact spacing and sizes (start from the mockup), file layout, and how the scroll position is
tracked.
