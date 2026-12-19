# Bookmark Highlighter — see what you've already saved, right on the page

<div align="center">

[![English](https://img.shields.io/badge/README-English-2563eb?style=for-the-badge)](README.md)
[![日本語](https://img.shields.io/badge/README-日本語-lightgrey?style=for-the-badge)](README.ja.md)

</div>

A Chrome extension that marks every tile and link on a page whose URL is already in your
**existing** bookmarks — on YouTube and on any other site. Built for people with a lot of
bookmarks who keep re-opening things they've already saved.

---

## Why I built this

I have a lot of bookmarks, and on listing pages (YouTube feeds, episode lists, chapter
lists) I couldn't tell what I'd already saved without opening each item. I wanted the
page itself to tell me. It was also my first Chrome MV3 extension.

- **MV3 service-worker lifecycle** — the worker can die at any moment, so the bookmark
  index is an in-memory cache that rebuilds lazily instead of state you rely on.
- **URL identity is a design problem** — `youtu.be/X`, `/shorts/X` and
  `watch?v=X&t=42s` are one video; `?utm_source=` is noise but `?id=7` isn't.
- **Living with someone else's DOM** — YouTube recycles tile elements, so marking has
  to be reversible, and your own DOM writes must never retrigger your observer.
- **Testing an extension for real** — Playwright loading the unpacked extension,
  creating bookmarks through the service worker, and routing a fake youtube.com.

---

## Features

- **Saved tiles stand out** — a coloured ring and a ★ badge on video/product tiles
  (badge text is editable in Options); a tint and a hanging ★ on plain text links.
  Nothing on the page moves.
- **Uses the bookmarks you already have** — no import, no account, no separate list.
- **YouTube-aware** — every URL form of a video (`watch?v=`, `youtu.be`, Shorts, Live,
  embeds) counts as the same video; channel bookmarks never mark video tiles.
- **Works on any site** — tracking junk (`utm_*`, `fbclid`, `ref`, …), `www.`, hashes and
  trailing slashes are ignored when comparing URLs.
- **Live** — bookmark something and the page updates without a reload; lazily loaded
  (infinite-scroll) items are marked as they appear.
- **Jump bar** — a small floating bar with Next and Previous that takes you through the
  saved items on a page, like Ctrl+F does with its matches. Three styles (corner pill, find
  bar, side rail) in Options; switch it off there or in the popup.
- **Toolbar count** — the icon badge shows how many saved items are on the current page. A
  thumbnail and its title link count as one.
- **Per-site switch** — pause markers on any site from the popup; manage the list in Options.
- **Your marker, your style** — ten colours or any custom one, badge text, and an outline
  you can set to thin, medium or thick (or off), with a live preview.
- **Custom site rules** — teach it any site with a regex (first capture group = content
  ID), with a built-in "test with a URL" checker.
- **Local only** — settings stay in `chrome.storage.local` (never synced), no network
  requests, works in incognito too.

---

## Tech stack

| Area | Choice |
|---|---|
| Platform | [Chrome Extensions, Manifest V3](https://developer.chrome.com/docs/extensions/develop/migrate/what-is-mv3) (service worker + content script) |
| Language | Plain JavaScript — no framework, no build step |
| Storage | `chrome.bookmarks` (read-only) + `chrome.storage.local` |
| Tests | `node:test` (unit) + [Playwright](https://playwright.dev/docs/chrome-extensions) (e2e) |
| Hosting | Local only (load unpacked; Web Store zip via `npm run zip`) |

---

## Getting started

**Prerequisites:** Chrome 111+ (or any Chromium browser). Node.js 22+ and npm only for running tests.

Install the extension:

0. Get the code: `git clone https://github.com/minpyaythein/bookmark-highlighter.git`
   (or **Code → Download ZIP** on GitHub and unzip it).
1. Open `chrome://extensions` and switch on **Developer mode**.
2. Click **Load unpacked** and choose the **`extension/`** folder (not the repo root).
3. Pin the ★ icon, open a page that links to things you've bookmarked (e.g. youtube.com).

To allow it in incognito: extension card → **Details** → **Allow in Incognito**.
After editing the code, press the reload icon on the extension card and reload the tab.

Run the tests:

```bash
npm install
npx playwright install chromium   # one-time browser download
npm test                          # unit tests (URL normalization)
npm run test:e2e                  # loads the extension in headless Chromium
```

Other scripts: `npm run icons` re-renders the toolbar icons, `npm run zip` packs
`extension/` into `bookmark-highlighter.zip`.

---

## How matching works

Every URL becomes a **site** and a **key**; two URLs are the same item when both match.

| URL | site | key |
|---|---|---|
| `https://youtu.be/dQw4w9WgXcQ?si=abc` | `youtube` | `youtube:dQw4w9WgXcQ` |
| `https://www.youtube.com/shorts/dQw4w9WgXcQ` | `youtube` | `youtube:dQw4w9WgXcQ` |
| `https://www.example.com/item/?utm_source=x&id=7#top` | `example.com` | `example.com/item?id=7` |
| `https://anistream.example/watch/night-shift-episode-12` + rule `/watch/([a-z0-9-]+)-episode-\d+` | `anistream.example` | `id:night-shift` |

The extension reads your bookmark tree once, keeps a per-site index in memory, and each
page asks only for its own site's keys. Bookmark changes rebuild the index and refresh
open tabs. Links are matched against bookmarks **on the same site** as the page.

**Exact matches only.** A tile is marked only when that exact episode or chapter is
bookmarked; the popup says so under the count. If you want every episode of a show you
bookmarked to be marked on a series site, add a custom rule whose capture group is the
show's slug, like the `night-shift` rule above.

---

## Further docs

- `ARCHITECTURE.md` — how it works and why (the design, explained).
- `DEVELOPMENT_LOG.md` — dated record of what was built and why.
- `CLAUDE.md` — repo conventions for AI assistants.
- `docs/superpowers/specs/2026-12-11-bookmark-highlighter-design.md` — the approved spec.
- `docs/superpowers/specs/2026-12-19-jump-bar-design.md` — the jump bar's design.
- `docs/design/bookmark-highlighter-final.html` — the UI design (open in a browser).
