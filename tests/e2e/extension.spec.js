'use strict';
// End-to-end: real Chromium, the unpacked extension, bookmarks created through
// the service worker, pages served locally (or routed for youtube.com).
const fs = require('node:fs');
const path = require('node:path');
const { test, expect, addBookmarks, removeBookmark, setStorage, getStorage, badgeTexts, PAGES } = require('./fixtures');

const saved = (page, sel) => page.locator(sel);

test.describe('generic sites', () => {
  test('marks bookmarked tiles and links, including lazily added ones', async ({ page, sw, server }) => {
    // Bookmarks are stored in "messy" forms; the page uses different messy forms.
    await addBookmarks(sw, [
      `${server}/item/1`,
      `${server}/item/2/`, // page link has utm_* params
      `${server}/item/4?ref=home`, // page link has a trailing slash / hash
      `${server}/item/6`, // link appears 800 ms after load
    ]);
    await page.goto(`${server}/listing.html`);

    await expect(saved(page, '#card-1')).toHaveAttribute('data-bh-saved', 'tile');
    await expect(saved(page, '#card-2')).toHaveAttribute('data-bh-saved', 'tile');
    await expect(saved(page, '#text-4')).toHaveAttribute('data-bh-saved', 'link');
    await expect(saved(page, '#text-4-again')).toHaveAttribute('data-bh-saved', 'link');
    await expect(saved(page, '#lazy-6')).toHaveAttribute('data-bh-saved', 'link');
    await expect(saved(page, '#card-3')).not.toHaveAttribute('data-bh-saved');
    await expect(saved(page, '#text-5')).not.toHaveAttribute('data-bh-saved');

    // The marker is real CSS: outline in the accent colour and the badge pill.
    const look = await page.locator('#card-1').evaluate((el) => ({
      outline: getComputedStyle(el).outlineColor,
      width: getComputedStyle(el).outlineWidth,
      badge: getComputedStyle(el, '::after').content,
    }));
    expect(look).toEqual({ outline: 'rgb(34, 197, 94)', width: '6px', badge: '"★"' });

    // Toolbar badge: card-1, card-2, text-4 + text-4-again (one item, twice in a row), lazy-6.
    await expect.poll(() => badgeTexts(sw)).toContain('4');
  });

  test('follows bookmark changes live without a reload', async ({ page, sw, server }) => {
    const [id1] = await addBookmarks(sw, [`${server}/item/1`]);
    await page.goto(`${server}/listing.html`);
    await expect(saved(page, '#card-1')).toHaveAttribute('data-bh-saved', 'tile');

    await addBookmarks(sw, [`${server}/item/3`]);
    await expect(saved(page, '#card-3')).toHaveAttribute('data-bh-saved', 'tile');

    await removeBookmark(sw, id1);
    await expect(saved(page, '#card-1')).not.toHaveAttribute('data-bh-saved');
    await expect.poll(() => badgeTexts(sw)).toContain('1');
  });

  test('a site with no bookmarks stays idle until one is added', async ({ page, sw, server }) => {
    await page.goto(`${server}/listing.html`);
    await page.waitForSelector('#lazy-6');
    await expect(page.locator('[data-bh-saved]')).toHaveCount(0);

    await addBookmarks(sw, [`${server}/item/5`]);
    await expect(saved(page, '#text-5')).toHaveAttribute('data-bh-saved', 'link');
  });

  test('pausing a site removes markers, resuming brings them back', async ({ page, sw, server }) => {
    await addBookmarks(sw, [`${server}/item/1`]);
    await page.goto(`${server}/listing.html`);
    await expect(saved(page, '#card-1')).toHaveAttribute('data-bh-saved', 'tile');

    await setStorage(sw, { disabledSites: ['127.0.0.1'] });
    await expect(page.locator('[data-bh-saved]')).toHaveCount(0);
    // Nothing we added is left behind on the element.
    await expect(saved(page, '#card-1')).not.toHaveAttribute('style');

    await setStorage(sw, { disabledSites: [] });
    await expect(saved(page, '#card-1')).toHaveAttribute('data-bh-saved', 'tile');
  });

  test('goes quiet after marking (its own writes never retrigger a scan)', async ({ page, sw, server }) => {
    await addBookmarks(sw, [`${server}/item/1`, `${server}/item/6`]);
    await page.goto(`${server}/listing.html`);
    await expect(saved(page, '#lazy-6')).toHaveAttribute('data-bh-saved', 'link');
    // Count every DOM write the extension makes for 1.5 s once the page is settled.
    const writes = await page.evaluate(
      () =>
        new Promise((resolve) => {
          let n = 0;
          const mo = new MutationObserver((records) => (n += records.length));
          mo.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
          setTimeout(() => {
            mo.disconnect();
            resolve(n);
          }, 1500);
        }),
    );
    expect(writes).toBe(0);
  });

  test('absolutely positioned thumbnails keep their size (marker goes on the positioned box)', async ({ page, sw, server }) => {
    await addBookmarks(sw, [`${server}/video/1`]);
    await page.goto(`${server}/abs-thumbs.html`);

    // The figure is the real thumbnail box: it gets the tile marker, the link is left alone.
    await expect(saved(page, '#fig-1')).toHaveAttribute('data-bh-saved', 'tile');
    await expect(saved(page, '#link-1')).not.toHaveAttribute('data-bh-saved');
    await expect(saved(page, '#link-1')).not.toHaveAttribute('style');
    await expect(saved(page, '#fig-2')).not.toHaveAttribute('data-bh-saved');

    // The image must render exactly as without the extension.
    const size = (sel) =>
      page.locator(sel).evaluate((el) => {
        const r = el.getBoundingClientRect();
        return [Math.round(r.width), Math.round(r.height)];
      });
    expect(await size('#fig-1 img')).toEqual([264, 184]);
    expect(await size('#fig-2 img')).toEqual([264, 184]);
  });

  test('marker settings apply to open pages', async ({ page, sw, server }) => {
    await addBookmarks(sw, [`${server}/item/1`]);
    await page.goto(`${server}/listing.html`);
    await expect(saved(page, '#card-1')).toHaveAttribute('data-bh-saved', 'tile');

    await setStorage(sw, { marker: { color: '#38bdf8', text: 'Seen', outline: false } });
    await expect
      .poll(() =>
        page.locator('#card-1').evaluate((el) => ({
          badge: getComputedStyle(el, '::after').content,
          outlineWidth: getComputedStyle(el).outlineWidth,
          badgeBg: getComputedStyle(el, '::after').backgroundColor,
        })),
      )
      .toEqual({ badge: '"Seen"', outlineWidth: '0px', badgeBg: 'rgb(56, 189, 248)' });
  });
});

test.describe('YouTube adapter', () => {
  test.beforeEach(async ({ context }) => {
    const html = fs.readFileSync(path.join(PAGES, 'youtube.html'), 'utf8');
    await context.route(/^https:\/\/(www\.)?youtube\.com\//, (route) =>
      route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }),
    );
  });

  test('marks whole tiles across URL forms and unmarks recycled tiles', async ({ page, sw }) => {
    await addBookmarks(sw, [
      'https://youtu.be/AAAAAAAAAAA?si=share123',
      'https://www.youtube.com/watch?v=CCCCCCCCCCC&t=42s', // page links to it as /shorts/
      'https://www.youtube.com/@SomeChannel', // channel links inside tiles must NOT mark them
    ]);
    await page.goto('https://www.youtube.com/');

    await expect(saved(page, '#tile-a')).toHaveAttribute('data-bh-saved', 'tile');
    await expect(saved(page, '#tile-c')).toHaveAttribute('data-bh-saved', 'tile');
    await expect(saved(page, '#tile-b')).not.toHaveAttribute('data-bh-saved');
    // The tile carries the marker, not its inner links.
    await expect(page.locator('#tile-a a[data-bh-saved]')).toHaveCount(0);

    // YouTube reuses tile elements and swaps hrefs: the stale marker must go…
    await page.evaluate(() => {
      for (const a of document.querySelectorAll('#tile-a a.thumb, #tile-a a.title')) a.href = '/watch?v=ZZZZZZZZZZZ';
    });
    await expect(saved(page, '#tile-a')).not.toHaveAttribute('data-bh-saved');
    await expect(saved(page, '#tile-a')).not.toHaveAttribute('style');

    // …and a recycled tile that now shows a bookmarked video gets marked.
    await page.evaluate(() => {
      for (const a of document.querySelectorAll('#tile-b a.thumb, #tile-b a.title')) a.href = '/watch?v=AAAAAAAAAAA';
    });
    await expect(saved(page, '#tile-b')).toHaveAttribute('data-bh-saved', 'tile');
  });
});

test.describe('custom site rules', () => {
  test('options page saves a rule and pages match by the extracted ID', async ({ page, context, sw, server, extensionId }) => {
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options/options.html`);

    await options.fill('#f-domain', '127.0.0.1');
    await options.fill('#f-pattern', '/watch/([a-z0-9-]+)-episode-\\d+');
    await options.fill('#f-sample', `${server}/watch/night-shift-episode-12`);
    await expect(options.locator('#test-line')).toHaveText('Content ID → night-shift');
    await options.click('#save-rule');
    await expect(options.locator('.rule-row')).toHaveCount(1);

    const stored = await getStorage(sw);
    expect(stored.customRules).toEqual([
      expect.objectContaining({ domain: '127.0.0.1', pattern: '/watch/([a-z0-9-]+)-episode-\\d+' }),
    ]);

    // Bookmark episode 12; the page lists episode 13 of the same show.
    await addBookmarks(sw, [`${server}/watch/night-shift-episode-12`]);
    await page.goto(`${server}/series.html`);
    await expect(saved(page, '#ep-13')).toHaveAttribute('data-bh-saved', 'link');
    await expect(saved(page, '#other-1')).not.toHaveAttribute('data-bh-saved');
  });

  test('options page refuses a pattern without a capture group', async ({ context, extensionId }) => {
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options/options.html`);
    await options.fill('#f-domain', 'site.example');
    await options.fill('#f-pattern', '/v/[a-z0-9]+');
    await expect(options.locator('#save-rule')).toBeDisabled();
    await expect(options.locator('#test-line')).toHaveText(/capture group/);
  });
});

test.describe('extension pages', () => {
  test('popup renders without errors on a non-web tab', async ({ context, extensionId }) => {
    const popup = await context.newPage();
    const errors = [];
    popup.on('pageerror', (e) => errors.push(e.message));
    await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
    await expect(popup.locator('#msg-title')).toHaveText('Not available here');
    await expect(popup.locator('#open-options')).toHaveText('Options →');
    expect(errors).toEqual([]);
  });

  test('popup on a web page: count plus the exact-match note, no match-mode control', async ({ page, context, sw, server, extensionId }) => {
    await addBookmarks(sw, [`${server}/item/1`, `${server}/item/4`]);
    await page.goto(`${server}/listing.html`);
    await expect(saved(page, '#card-1')).toHaveAttribute('data-bh-saved', 'tile');

    // A real popup asks for its window's active tab; opened as a page it would get
    // itself. Find the listing tab (the one whose content script answers) and hand
    // it to the popup's chrome.tabs.query.
    const listingTab = await sw.evaluate(async () => {
      for (const t of await chrome.tabs.query({})) {
        try {
          if (await chrome.tabs.sendMessage(t.id, { type: 'getStatus' })) return t;
        } catch (_) {}
      }
      return null;
    });
    expect(listingTab).not.toBeNull();
    const popup = await context.newPage();
    await popup.addInitScript((tab) => {
      const query = chrome.tabs.query.bind(chrome.tabs);
      chrome.tabs.query = async (o) => (o && o.active ? [tab] : query(o));
    }, listingTab);
    await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);

    // card-1, text-4 + text-4-again (the same item twice in a row counts once)
    await expect(popup.locator('#count')).toHaveText('2');
    await expect(popup.locator('#match-note')).toHaveText(
      'Marks a tile only when that exact episode or chapter is bookmarked.',
    );
    // Exact is the only behaviour: no Match mode section, no Series option.
    await expect(popup.getByRole('radiogroup')).toHaveCount(0);
    await expect(popup.getByText('Match mode')).toHaveCount(0);
    await expect(popup.getByText('Series')).toHaveCount(0);
  });

  test('options page: content column is centred and the header lines up with it', async ({ context, extensionId }) => {
    const options = await context.newPage();
    const layout = () =>
      options.evaluate(() => {
        const page = document.querySelector('main.page').getBoundingClientRect();
        const logo = document.querySelector('.topbar .bh-logo').getBoundingClientRect();
        const content = document.querySelector('.notice').getBoundingClientRect();
        return {
          leftGap: Math.round(page.left),
          rightGap: Math.round(document.documentElement.clientWidth - page.right),
          logoLeft: Math.round(logo.left),
          contentLeft: Math.round(content.left),
        };
      });

    await options.setViewportSize({ width: 1440, height: 900 });
    await options.goto(`chrome-extension://${extensionId}/options/options.html`);
    const wide = await layout();
    expect(wide.leftGap).toBeGreaterThan(200);
    expect(Math.abs(wide.leftGap - wide.rightGap)).toBeLessThanOrEqual(1);
    expect(wide.logoLeft).toBe(wide.contentLeft);

    // Narrow window: the column fills the width, header still aligned.
    await options.setViewportSize({ width: 600, height: 900 });
    const narrow = await layout();
    expect(narrow.leftGap).toBe(0);
    expect(narrow.logoLeft).toBe(narrow.contentLeft);
  });

  test('options page: disabled sites list and marker swatches', async ({ context, sw, extensionId }) => {
    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options/options.html`);
    await expect(options.locator('#disabled-empty')).toBeVisible();

    await options.fill('#new-site', 'https://www.Example.com/some/page');
    await options.click('#add-site-form button[type=submit]');
    await expect(options.locator('#disabled-list .row')).toHaveText(['example.comRemove']);

    await options.click('.swatch[title="Pink"]');
    await expect.poll(async () => (await getStorage(sw)).marker).toEqual({ color: '#f472b6', text: '★', outline: true, thickness: 'thick' });
    expect((await getStorage(sw)).disabledSites).toEqual(['example.com']);
  });

  test('options page: outline thickness levels', async ({ context, page, sw, server, extensionId }) => {
    await addBookmarks(sw, [`${server}/item/1`]);
    await page.goto(`${server}/listing.html`);
    await expect(saved(page, '#card-1')).toHaveAttribute('data-bh-saved', 'tile');
    const ring = () => page.locator('#card-1').evaluate((el) => getComputedStyle(el).outlineWidth);

    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options/options.html`);
    const group = options.getByRole('group', { name: 'Thickness' });
    const level = (name) => group.getByRole('button', { name });
    const previewRing = () => options.locator('.pv-tile').first().evaluate((el) => getComputedStyle(el).boxShadow);
    await expect(group.getByRole('button')).toHaveText(['Thin', 'Medium', 'Thick']);
    await expect(level('Thick')).toHaveAttribute('aria-pressed', 'true');

    for (const [name, px] of [['Medium', '4px'], ['Thin', '2px']]) {
      await level(name).click();
      await expect(group.locator('[aria-pressed="true"]')).toHaveText([name]);
      expect(await previewRing()).toContain(`0px 0px 0px ${px}`);
      await expect.poll(ring).toBe(px);
    }

    // Outline off: the levels do nothing, so they are disabled; the choice is kept.
    await options.click('#outline-toggle');
    await expect(level('Thin')).toBeDisabled();
    await expect.poll(ring).toBe('0px');
    await options.reload();
    await options.click('#outline-toggle');
    await expect(level('Thin')).toBeEnabled();
    await expect(level('Thin')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(ring).toBe('2px');
  });

  test('options page: custom colour is previewed while picking, then saved and applied', async ({ context, page, sw, server, extensionId }) => {
    await addBookmarks(sw, [`${server}/item/1`]);
    await page.goto(`${server}/listing.html`);
    await expect(saved(page, '#card-1')).toHaveAttribute('data-bh-saved', 'tile');

    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options/options.html`);
    const picker = options.locator('#custom-colour');
    const checked = options.locator('.swatch[aria-checked="true"]');
    const previewRing = () => options.locator('.pv-tile').first().evaluate((el) => getComputedStyle(el).boxShadow);
    await expect(checked).toHaveAttribute('title', 'Green');
    await expect(options.locator('.custom-colour')).not.toHaveClass(/active/);
    expect(await previewRing()).toContain('rgb(34, 197, 94) 0px 0px 0px 6px');

    // Dragging in the native picker fires "input" nonstop: preview only, no writes.
    await picker.evaluate((el) => {
      el.value = '#654321';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(await previewRing()).toContain('rgb(101, 67, 33) 0px 0px 0px 6px');
    expect((await getStorage(sw)).marker).toBeUndefined();

    // Closing it fires "change": saved, and open pages follow.
    await picker.fill('#123456');
    await expect.poll(async () => (await getStorage(sw)).marker).toEqual({ color: '#123456', text: '★', outline: true, thickness: 'thick' });
    await expect(checked).toHaveCount(0);
    await expect(options.locator('.custom-colour')).toHaveClass(/active/);
    await expect
      .poll(() =>
        page.locator('#card-1').evaluate((el) => ({
          outline: getComputedStyle(el).outlineColor,
          badgeBg: getComputedStyle(el, '::after').backgroundColor,
          badgeInk: getComputedStyle(el, '::after').color,
        })),
      )
      .toEqual({ outline: 'rgb(18, 52, 86)', badgeBg: 'rgb(18, 52, 86)', badgeInk: 'rgb(255, 255, 255)' });

    // Still there after a reload; picking a swatch takes over again.
    await options.reload();
    await expect(picker).toHaveValue('#123456');
    await options.click('.swatch[title="Blue"]');
    await expect(checked).toHaveAttribute('title', 'Blue');
    await expect(options.locator('.custom-colour')).not.toHaveClass(/active/);
  });
});
