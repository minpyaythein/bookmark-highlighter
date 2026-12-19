# Bookmark Highlighter Development Log

A specific, dated record of what was built and decided. Read this when picking up after a break.

---

## Project at a glance

- **What it is**: Chrome MV3 extension that marks tiles/links already in your existing bookmarks
- **Stack**: plain JS (no framework, no build step), Chrome 111+; tests: `node:test` (Node 22+) + `@playwright/test` 1.65
- **Hosting**: local only (load unpacked from `extension/`); `npm run zip` for a Web Store package
- **Repo**: https://github.com/minpyaythein/bookmark-highlighter (public since 2026-12-18)
- **Permissions**: `bookmarks`, `storage` only; `"incognito": "spanning"`

---

## Phase 1: v0.1 — matcher, worker, content script, UI, tests (2026-12-11)

### 1.1 Spec and design intake (2026-12-11)
- Requirements came from the user's brief; UI from the "Bookmark Highlighter Final" design
  export (a self-unpacking bundle). Unpacked its gzip/base64 manifest to read the real
  markup, tokens and interaction logic: marker **1a** (ring + solid pill, hanging ★ on
  links), icon **1d** (star tile), popup **1f** (count-first, Exact/Series segment),
  options **1h** (marker style + preview, disabled sites, custom rules with a URL tester).
- Copied the design to `docs/design/bookmark-highlighter-final.html` and wrote the spec
  at `docs/superpowers/specs/2026-12-11-bookmark-highlighter-design.md`.
- Layout decision: the extension lives in `extension/` so loading it unpacked never pulls
  in `node_modules`.

### 1.2 `lib.js` matcher, test-first (2026-12-11)
- Wrote `tests/unit/lib.test.js` first (red: module missing), then `extension/lib.js`.
  21 tests: every YouTube URL form → `youtube:<id>`, different IDs differ, non-video
  YouTube URLs → `null`, generic normalization (www./m., hash, trailing slash, tracking
  params, sorted params, ports), custom rules (+ precedence and invalid patterns),
  `testRule`/`validatePattern` for the options page, badge/CSS helpers.
- `lib.js` is a classic script with a UMD-style footer: `importScripts` in the worker,
  a manifest content-script entry, `<script>` in popup/options, `require` in Node.
- **Gotcha**: `node --test tests/unit/` (a directory argument) was treated as a single file
  on Node 25 and "failed" with no tests. Switched to a quoted glob,
  `node --test "tests/unit/*.test.js"` (globs need Node 21+).

### 1.3 Service worker + content script (2026-12-11)
- `background.js`: lazy `getIndex()` builds `Map<site, Set<key>>` from `getTree()`.
  Bookmark events and `customRules` changes null the index immediately and debounce
  (400 ms) the `indexChanged` broadcast. Import begin/end is coalesced into one rebuild.
  It answers `getKeys(host)` with one site's keys and sets per-tab badge text (`99+` cap).
- `content.js`: scan → diff → unmark stale → mark → report count. Tiles get
  `data-bh-saved="tile"` (outline + `::after` badge); text links get `"link"` (tint +
  hanging ★). It only observes on sites with ≥1 bookmark. The debounce is 250 ms with a
  1 s max wait so pages that never stop mutating are still rescanned.
- Toolbar icons rendered from an SVG by `scripts/make-icons.js` (Playwright screenshot,
  transparent background) at 16/32/48/128. The PNGs are committed, so the extension still
  has no build step.

### 1.4 Popup + options (2026-12-11)
- Popup: per-site switch (writes `disabledSites`), live count via `getStatus`, Exact/Series
  segment with Series disabled ("soon"; `matchModes[site]` already stored), Options link.
- Options: swatches (badge ink is a deep shade per hue), badge text + presets, outline
  switch, live preview, disabled-sites list, custom rules table + form with a live
  "Content ID → …" tester. A rule can only be saved with a valid regex that has a
  capture group (`validatePattern`). All user text is rendered via `textContent`.
- Theme follows `prefers-color-scheme`; the design's Dark/Light switch was a canvas
  mock-up control, not a feature.
- **Gotcha**: `tab.url` is **not** visible to the popup. Content-script `matches` don't
  count as host permission for the tabs API, and there's no `tabs` permission. So the
  popup can't tell a `chrome://` page from a web tab that was open before install, and
  shows one "Not available here — reload if this is a web page" message.

### 1.5 E2E tests + a real bug they caught (2026-12-11)
- `tests/e2e/` — Playwright persistent context + `channel: 'chromium'` (headless
  extensions), worker-scoped local HTTP server, bookmarks via `sw.evaluate`, fake YouTube
  via `context.route`. 11 tests: static + lazy links, live bookmark add/remove, an idle
  site waking up, pause/resume, marker settings, YouTube tile recycling (stale unmark),
  custom rule end-to-end through the options page, rule validation, popup smoke,
  options lists.
- Sanity check: sabotaged the unmark loop (`if (false && …)`). The YouTube recycling
  test failed as expected, then the code was restored.
- **Bug**: `scan()` called `ensureStyle()`, which reassigned the `<style>` text on every
  scan. That's a childList mutation, so it fired our own observer and caused a rescan
  roughly every 250 ms forever. Added a "goes quiet after marking" e2e test (it failed
  with 6 DOM writes in 1.5 s), then fixed it by writing the sheet only when the CSS
  changes. Now 0 writes.
- Badge colours are now set at every worker start instead of only on
  `onInstalled`/`onStartup`.
- State at end of Phase 1: 21/21 unit, 11/11 e2e passing.

---

## Phase 2: Real-site fixes (2026-12-13 → )

### 2.1 Absolutely positioned thumbnails collapsed to 0×0 (2026-12-13)
- **Report**: on a video site, bookmarked videos' thumbnails stopped showing once marked.
- **Root cause** (reproduced headless on the real page, measuring rects before/after):
  the markup is `<figure style="position:relative"><a><img style="position:absolute"></a></figure>`.
  The `<a>` is inline with no in-flow content (0×0), and the image is laid out against the
  figure. `mark()` added `position: relative; display: inline-block` to the link, which
  made the 0×0 link the image's containing block, so the image went from 264×184 to 0×0.
  The "only touch position when static" rule assumed the link's descendants were laid out
  in flow.
- **Fix** (`content.js` `outsidePositionedBox`): walk from the media element up to the
  link. If something on that path is absolutely positioned against an ancestor **outside**
  the link, mark that ancestor (the real thumbnail box, already positioned) instead of the
  link. The host's layout is untouched.
- Regression test first: `tests/e2e/pages/abs-thumbs.html` copies the pattern. The new
  e2e test failed (figure unmarked) before the fix and passes after. Re-ran the probe on
  the real site: the image stays 264×184 and the figure carries the outline and badge.
- State: 21/21 unit, 12/12 e2e passing.

### 2.2 Default badge is just "★" (2026-12-13)
- User preference: the tile badge reads `★` instead of `★ Saved`. `defaultSettings().marker.text`
  is now `'★'`, and `★` moved to the front of `BADGE_PRESETS` so the default is the first
  preset in Options. The other presets (`★ Saved`, `Saved`, `★ Bookmarked`) stay.
- Only affects installs with no saved `marker` setting. Any Options change writes the whole
  `marker` object to storage, so an existing `★ Saved` stays until it's changed in Options.
- Tests updated first (unit: default + first preset; e2e: badge content and stored marker).
  Checked the rendered pill on the fixture pages: a compact green circle with the dark star.
- State: 21/21 unit, 12/12 e2e passing.

### 2.3 Series removed from the popup; exact is the only behaviour (2026-12-13)
- **Decision** (the user's pick): hide Series completely. A disabled "Series · soon" segment
  was a control that did nothing, so the whole "Match mode" section is gone. The popup
  now shows one line under the count: *"Marks a tile only when that exact episode or
  chapter is bookmarked."* It's inside `#state-on`, so it only shows with the stats, not
  on the paused or "Not available here" messages.
- Removed the dead state with it: `matchModes` left `defaultSettings()`/`withDefaults()`,
  and `setMode`/`setExact` left `popup.js`. An old `matchModes` key in an existing
  install's storage is ignored.
- Series-style matching is still possible per site with a custom rule that captures the
  show slug (README "How matching works").
- Tests first: a new e2e test opens the popup against a live page by overriding the
  popup's `chrome.tabs.query({active})` to return the listing tab. It checks the count
  (3), the note's exact text, and that no radiogroup, "Match mode" or "Series" is left.
  It failed on the missing note before the change. A unit assertion pins the settings
  keys to `customRules`, `disabledSites` and `marker`. Checked screenshots of the popup in
  dark and light.
- State: 21/21 unit, 13/13 e2e passing.

### 2.4 Options page centred (2026-12-13)
- **Report**: the options page sat against the left edge of a wide window.
- **Cause**: `.page` had `max-width: 760px` but no auto margins. The design's 1h canvas
  frame was about that wide, so it never showed there.
- **Fix** (`options.css`): `--bh-col` / `--bh-col-pad` custom properties; `.page` gets
  `margin: 0 auto`. The top bar stays full width so its border spans the window, and its
  padding is `max(pad, (100% - col) / 2 + pad)` so the logo lines up with the column's
  content edge at every width.
- Test first: a new e2e test checks the column is centred at 1440 px (left gap equals right
  gap) and that the logo's left edge equals the content's at 1440 px and 600 px. It failed
  with a left gap of 0 before the fix. Checked screenshots at 1440 px in dark and light.
- State: 21/21 unit, 14/14 e2e passing.

### 2.5 Repo made public (2026-12-18)
- Audited the **whole history**, not just HEAD, since going public exposes every commit.
  Commits use the GitHub no-reply address. There are no tokens, keys or private keys,
  and no personal names or emails. The compressed design export was decoded and checked
  as well.
- Removed the absolute local "Workspace" path from this log's header; it was meaningless
  on any other machine. README "Getting started" gained a step for getting the code.
- **No license on purpose**: the code stays all rights reserved. GitHub's terms still let
  people view and fork it on GitHub. A license can be added later if reuse is wanted.

### 2.6 More colours, a custom colour picker, thicker ring (2026-12-19)
- **Colours**: `SWATCHES` went from 5 to 10, in hue order. New: Red, Orange, Aqua, Blue and
  Magenta. The five old ones are unchanged, so a saved colour still shows as selected.
  Picked by measuring OKLab distance: the closest pair is 0.149 apart (it was 0.158 with five).
- **Custom colour**: a "Custom colour" pill under the swatches wraps a native
  `<input type="color">`. The storage shape is the same; `marker.color` is just a hex that
  isn't a swatch. The picker fires `input` nonstop while dragging, and each save restyles
  every open tab, so dragging only previews and closing saves:
  ```js
  $('custom-colour').addEventListener('change', (e) => setMarker({ color: e.target.value }));
  ```
- **Badge text**: `inkFor` used near-black for every non-swatch colour, which is unreadable
  on a dark custom one. It now returns black or white by WCAG luminance, at least 4.5:1.
- **Ring**: thicker, and now a choice. `marker.thickness` is `thin` (2 px), `medium` (4 px) or
  `thick` (6 px, the default). Settings saved before this have no `thickness`, so they get the
  default. The outline switch still turns the ring off and keeps the chosen level. The width
  was written in both `content.js` and `options.js`; both now call `lib.js`:
  ```js
  function outlineWidth(marker) {
    if (!marker.outline) return '0px';
    return OUTLINE_WIDTHS[marker.thickness] || OUTLINE_WIDTHS.thick;
  }
  ```
- Tests first: swatch and custom-colour contrast, level → width (unit); ring width, the
  thickness buttons and the picker flow (e2e). Checked screenshots in dark and light.
- State: 24/24 unit, 16/16 e2e passing.

### 2.7 Jump bar: Next / Previous through the saved items (2026-12-19)
- **Request**: step through the highlighted items forward and backward, like the browser's
  search. Spec: `docs/superpowers/specs/2026-12-19-jump-bar-design.md`.
- **What it is**: a floating bar (`★ 3 / 7`, Previous, Next, ✕) in a new content script,
  `extension/jump-bar.js`. A new "Jump bar" section in Options has the switch and three styles
  (corner pill, find bar, side rail); the popup has a quick switch. Setting:
  `jumpBar: { enabled: true, style: 'pill' }`.
- **Rule change**: "never insert nodes into host pages" now has one exception, the bar's
  `<bh-jump-bar>` host. The popup closes on the first click outside it, and the side panel
  needs a new permission, so the bar has to be on the page.
- **Counts changed**: the toolbar badge and popup now count stops, so a thumbnail and its title
  are one item, and items the page isn't showing don't count. Some sites show a lower number
  than before.
- **Found while planning**: a custom rule can give a whole series one key, which would have
  merged a full episode list into one stop. `stopId` uses the page URL for those.
- **Bugs the tests caught**:
  - When a site replaced the current element, the `IntersectionObserver` fired before the
    rescan and the place was lost. Refreshes now wait while a marked element is detached.
  - Two links to one item at the top and bottom of a page merged when nothing saved was in
    between. Merging now also needs them within 300 px (`near`).
- Checked on real YouTube search results: 4 saved videos, every jump landed on screen, and all
  58 tiles had the same position and size with the bar off and on.
- State: 27/27 unit, 34/34 e2e passing.

### 2.8 Jump bar: the landing glow from the mockup (2026-12-19)
- **Report**: after a jump it wasn't always clear which item was the current one; the mockup
  had an animation that the build didn't.
- **Cause**: the glow was left out of 2.7. The ring's `box-shadow` is `!important`, and
  `!important` beats animations, so the mockup's keyframes can't work on a host page.
- **Fix**: the ring is built from two registered custom properties, and `jump-bar.js` animates
  those with `element.animate()`. 30 px glow in the marker colour → ring, 0.5 s. It is held
  wide until the item stops moving, so on a long scroll it isn't over before you arrive.
- Also from the mockup: the current text link gets a stronger tint (45%), and the ring is black
  on light pages and white on dark ones (`onDark` reads the background behind the item).
- Tests first: per-frame recording of the ring for an item on screen and one far away, dark
  page, reduced motion. Checked on real YouTube; no tile moved.
- State: 27/27 unit, 36/36 e2e passing.

---

## Frozen facts (keep consistent everywhere)

- Permissions are exactly `bookmarks` + `storage`; settings are `chrome.storage.local`, never sync.
- YouTube keys are `youtube:<11-char id>`; custom-rule keys are `id:<capture group 1>`.
- Precedence: custom rule > adapter > generic.
- `<bh-jump-bar>` is the only node ever added to a host page. The toolbar badge, popup and jump
  bar show the same number: stops, not marked elements.
- Exact matching is the only behaviour: no Series mode, no match-mode control, no
  `matchModes` setting (since 2026-12-13).
