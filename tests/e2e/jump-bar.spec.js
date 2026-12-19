'use strict';
// The jump bar: Next / Previous through the saved items on a page.
const { test, expect, addBookmarks, setStorage, getStorage, badgeTexts } = require('./fixtures');

const host = (page) => page.locator('bh-jump-bar');
const label = (page) => page.locator('bh-jump-bar .num');
const button = (page, name) => page.locator('bh-jump-bar').getByRole('button', { name });
const next = (page) => button(page, 'Next saved item').click();
const prev = (page) => button(page, 'Previous saved item').click();
const ringed = (page) =>
  page.evaluate(() => Array.from(document.querySelectorAll('[data-bh-current]'), (el) => el.id));

// Resolves once nothing has scrolled for a while (and our own jump is over).
const settled = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        let timer = setTimeout(resolve, 400);
        addEventListener('scroll', () => {
          clearTimeout(timer);
          timer = setTimeout(resolve, 400);
        }, true);
      }),
  );

// Presses Next from inside the page and records the item's ring on every frame:
// how far it reaches (px) and where the page was scrolled to.
const recordJump = (page, id) =>
  page.evaluate(
    (elId) =>
      new Promise((resolve) => {
        const el = document.getElementById(elId);
        const frames = [];
        const start = performance.now();
        document.querySelector('bh-jump-bar').shadowRoot.querySelector('.next').click();
        (function tick() {
          const shadow = getComputedStyle(el).boxShadow;
          const reach = Math.max(0, ...Array.from(shadow.matchAll(/0px 0px 0px ([\d.]+)px/g), (m) => Number(m[1])));
          frames.push({ reach, shadow, y: Math.round(scrollY) });
          if (performance.now() - start < 2200) requestAnimationFrame(tick);
          else resolve(frames);
        })();
      }),
    id,
  );

// jump.html with items 1, 2 and 3 saved: stops are 1 (title + thumb), 3, 1 again.
async function open(page, sw, server, items = [1, 2, 3]) {
  await addBookmarks(sw, items.map((n) => `${server}/item/${n}`));
  await page.goto(`${server}/jump.html`);
}

test.describe('jump bar on a page', () => {
  test('steps forward and backward, wraps around, and brings each item on screen', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await expect(label(page)).toHaveText('3 saved');
    expect(await ringed(page)).toEqual([]);
    await expect.poll(() => badgeTexts(sw)).toContain('3'); // toolbar agrees with the bar

    // The title and the thumbnail are one stop; the ring goes on the tile.
    for (const [text, id] of [['1 / 3', 'thumb-1'], ['2 / 3', 'item-3'], ['3 / 3', 'item-1-again'], ['1 / 3', 'thumb-1']]) {
      await next(page);
      await expect(label(page)).toHaveText(text);
      expect(await ringed(page)).toEqual([id]);
      await expect(page.locator(`#${id}`)).toBeInViewport();
    }
    await expect(page.locator('#title-1')).toHaveAttribute('data-bh-saved', 'link'); // still highlighted

    await prev(page);
    await expect(label(page)).toHaveText('3 / 3');
    await prev(page);
    await expect(label(page)).toHaveText('2 / 3');
    await expect(page.locator('#item-3')).toBeInViewport();
  });

  test('the current item gets a ring on top of its marker, even with the outline off', async ({ page, sw, server }) => {
    await setStorage(sw, { marker: { outline: false } });
    await open(page, sw, server);
    const shadow = (id) => page.locator(id).evaluate((el) => getComputedStyle(el).boxShadow);
    const tint = () => page.locator('#item-3').evaluate((el) => getComputedStyle(el).backgroundColor);
    const plainTint = await tint();
    expect(await shadow('#thumb-1')).toBe('none');
    await next(page);
    await expect.poll(() => shadow('#thumb-1')).toBe('rgb(255, 255, 255) 0px 0px 0px 2px, rgb(0, 0, 0) 0px 0px 0px 6px');
    await next(page);
    expect(await shadow('#thumb-1')).toBe('none');
    await expect.poll(() => shadow('#item-3')).toBe('rgb(255, 255, 255) 0px 0px 0px 3px, rgb(0, 0, 0) 0px 0px 0px 5px');
    expect(await tint()).not.toBe(plainTint); // a text link also gets a stronger tint
  });

  test('on a dark page the ring is white', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await page.addStyleTag({ content: 'body { background: #0f0f0f; }' });
    await next(page);
    await expect
      .poll(() => page.locator('#thumb-1').evaluate((el) => getComputedStyle(el).boxShadow))
      .toBe('rgb(0, 0, 0) 0px 0px 0px 8px, rgb(255, 255, 255) 0px 0px 0px 12px');
  });

  test('a glow closes in on the item you land on', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await expect(label(page)).toHaveText('3 saved');

    // Already on screen: it starts wide at once, in the marker colour, and ends as the ring.
    const near = await recordJump(page, 'thumb-1');
    const widest = near.reduce((a, b) => (b.reach > a.reach ? b : a));
    expect(widest.reach).toBe(30);
    expect(widest.shadow).toMatch(/oklab\(0\.722\d* -0\.165\d* 0\.097\d* \/ 0\.55\)/); // #22c55e at 55%
    expect(near.at(-1).reach).toBe(12);

    // Far away: still wide when the scrolling ends, so it can't be over before you get there.
    const far = await recordJump(page, 'item-3');
    const landed = far.findIndex((f) => f.y === far.at(-1).y);
    expect(landed).toBeGreaterThan(2); // it really scrolled
    expect(far[landed].reach).toBeGreaterThan(20);
    expect(far.at(-1).reach).toBe(5);
  });

  test('skips items that are not shown, and picks them up once they are', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await next(page);
    await next(page);
    await expect(label(page)).toHaveText('2 / 3'); // item 2 is in a hidden tab

    // Only a class changes: no nodes added, no href touched.
    await page.evaluate(() => document.getElementById('tab').classList.remove('off'));
    await expect(label(page)).toHaveText('3 / 4');
    await expect.poll(() => badgeTexts(sw)).toContain('4');
    expect(await ringed(page)).toEqual(['item-3']);
    await prev(page);
    expect(await ringed(page)).toEqual(['hidden-2']);

    await page.evaluate(() => document.getElementById('tab').classList.add('off'));
    await expect(label(page)).toHaveText('3 saved'); // the current item is gone
  });

  test('a page that starts hidden still gets its bar and count', async ({ page, sw, server }) => {
    await addBookmarks(sw, [`${server}/item/3`]);
    await page.route('**/jump.html', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, body: (await res.text()).replace('<body>', '<body class="off">') });
    });
    await page.goto(`${server}/jump.html`);
    await expect(page.locator('#item-3')).toHaveAttribute('data-bh-saved', 'link');
    await expect(host(page)).toHaveCount(0);
    await page.evaluate(() => document.body.classList.remove('off'));
    await expect(label(page)).toHaveText('1 saved');
    await expect.poll(() => badgeTexts(sw)).toContain('1');
  });

  test('keeps its place when items load in or the site swaps elements', async ({ page, sw, server }) => {
    await open(page, sw, server, [1, 3, 4]);
    await next(page);
    await next(page);
    await expect(label(page)).toHaveText('2 / 3');

    await page.evaluate(() => {
      const a = Object.assign(document.createElement('a'), { id: 'lazy-4', href: '/item/4', textContent: 'Item four' });
      document.getElementById('lazy').append(a);
    });
    await expect(label(page)).toHaveText('2 / 4');

    // A re-render: same link, brand new element without our attributes.
    await page.evaluate(() => {
      const fresh = Object.assign(document.createElement('a'), { id: 'item-3', href: '/item/3', textContent: 'Item three' });
      document.getElementById('item-3').replaceWith(fresh);
    });
    await expect.poll(() => ringed(page)).toEqual(['item-3']);
    await expect(label(page)).toHaveText('2 / 4');

    // The current element now shows something that isn't saved.
    await page.evaluate(() => (document.getElementById('item-3').href = '/item/999'));
    await expect(label(page)).toHaveText('3 saved');
    expect(await ringed(page)).toEqual([]);
  });

  test('after scrolling away by hand, continues from what is on screen', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await next(page);
    await next(page);
    await expect(page.locator('#item-3')).toBeInViewport();
    await settled(page);

    await page.mouse.move(400, 300);
    await page.mouse.wheel(0, -5000);
    await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
    await next(page);
    await expect(label(page)).toHaveText('1 / 3'); // not 3 / 3
  });

  test('quick clicks count every step while the page is still scrolling', async ({ page, sw, server }) => {
    await open(page, sw, server);
    const btn = button(page, 'Next saved item');
    await btn.click({ clickCount: 3, delay: 0 });
    await expect(label(page)).toHaveText('3 / 3');
    await expect(page.locator('#item-1-again')).toBeInViewport();
  });

  test('jumps without animation when the user asked for reduced motion', async ({ page, sw, server }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, sw, server);
    await next(page);
    // Click from inside the page, so the position is read before any animation frame.
    const visibleAtOnce = await page.evaluate(() => {
      document.querySelector('bh-jump-bar').shadowRoot.querySelector('.next').click();
      const r = document.getElementById('item-3').getBoundingClientRect();
      return r.bottom > 0 && r.top < innerHeight;
    });
    expect(visibleAtOnce).toBe(true);
    const frames = await recordJump(page, 'item-1-again');
    expect(Math.max(...frames.map((f) => f.reach))).toBe(5); // no glow either
  });

  test('still advances on a page that cannot scroll', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await expect(label(page)).toHaveText('3 saved');
    await page.addStyleTag({ content: 'body { position: fixed; width: 100%; }' });
    for (const text of ['1 / 3', '2 / 3', '3 / 3', '1 / 3']) {
      await next(page);
      await expect(label(page)).toHaveText(text);
      await settled(page);
    }
  });

  test('episodes of a series matched by a custom rule are separate stops', async ({ page, sw, server }) => {
    await setStorage(sw, { customRules: [{ id: 'r', domain: '127.0.0.1', pattern: '/watch/([a-z0-9-]+)-episode-\\d+' }] });
    await addBookmarks(sw, [`${server}/watch/night-shift-episode-12`]);
    await page.goto(`${server}/series.html`);
    await page.evaluate(() => {
      const a = Object.assign(document.createElement('a'), { href: '/watch/night-shift-episode-14', textContent: 'Episode 14' });
      document.querySelector('ul').append(a);
    });
    await expect(label(page)).toHaveText('2 saved');
  });

  test('the close button hides it on this page; switching the bar off and on brings it back', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await next(page);
    await button(page, 'Hide on this page').click();
    await expect(host(page)).toHaveCount(0);
    expect(await ringed(page)).toEqual([]);
    await page.evaluate(() => document.body.append(document.createElement('p'))); // triggers a scan
    await page.waitForTimeout(600);
    await expect(host(page)).toHaveCount(0);
    await expect(page.locator('#item-3')).toHaveAttribute('data-bh-saved', 'link'); // markers stay

    await setStorage(sw, { jumpBar: { enabled: false, style: 'pill' } });
    await page.waitForTimeout(200);
    await setStorage(sw, { jumpBar: { enabled: true, style: 'pill' } });
    await expect(label(page)).toHaveText('3 saved');

    // Off takes everything of ours with it except the markers.
    await next(page);
    await setStorage(sw, { jumpBar: { enabled: false, style: 'pill' } });
    await expect(host(page)).toHaveCount(0);
    expect(await ringed(page)).toEqual([]);
    await expect(page.locator('#item-3')).toHaveAttribute('data-bh-saved', 'link');
    await expect.poll(() => badgeTexts(sw)).toContain('3');
  });

  test('no bar without saved items or on a paused site', async ({ page, sw, server }) => {
    await page.goto(`${server}/jump.html`);
    await page.waitForTimeout(600);
    await expect(host(page)).toHaveCount(0);

    await addBookmarks(sw, [`${server}/item/3`]);
    await expect(label(page)).toHaveText('1 saved');
    await setStorage(sw, { disabledSites: ['127.0.0.1'] });
    await expect(host(page)).toHaveCount(0);
  });

  test('each style sits in its own spot and switches live', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await expect(label(page)).toHaveText('3 saved');
    const spot = () =>
      page.locator('bh-jump-bar .bar').evaluate((el) => {
        const r = el.getBoundingClientRect();
        const w = document.documentElement.clientWidth;
        return { top: Math.round(r.top), right: Math.round(w - r.right), bottom: Math.round(innerHeight - r.bottom), tall: r.height > r.width };
      });
    expect(await spot()).toMatchObject({ right: 20, bottom: 20, tall: false });
    await setStorage(sw, { jumpBar: { enabled: true, style: 'find' } });
    await expect.poll(spot).toMatchObject({ right: 20, top: 16, tall: false });
    await setStorage(sw, { jumpBar: { enabled: true, style: 'rail' } });
    await expect.poll(spot).toMatchObject({ right: 0, tall: true });
    const rail = await spot();
    expect(Math.abs(rail.top - rail.bottom)).toBeLessThanOrEqual(1); // vertically centred
  });

  test('never changes the page: layout, focus, click handlers, hostile CSS', async ({ page, sw, server }) => {
    await setStorage(sw, { jumpBar: { enabled: false, style: 'rail' } });
    await open(page, sw, server);
    await expect(page.locator('#item-3')).toHaveAttribute('data-bh-saved', 'link');
    const layout = () =>
      page.evaluate(() => [
        document.documentElement.scrollWidth,
        document.documentElement.scrollHeight,
        ...Array.from(document.body.querySelectorAll('*'), (el) => {
          if (!el.getClientRects().length) return el.id || el.tagName; // not shown: no position
          const r = el.getBoundingClientRect();
          return [el.id || el.tagName, r.left + scrollX, r.top + scrollY, r.width, r.height].join(' ');
        }),
      ]);
    const before = await layout();
    await page.evaluate(() => {
      window.seen = [];
      for (const type of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'keydown', 'keyup'])
        document.addEventListener(type, () => window.seen.push(type));
      const css = document.createElement('style');
      css.textContent = 'bh-jump-bar, html > * { display: none; opacity: 0 !important; transform: scale(3) !important; } head { display: none !important; } body { display: block !important; opacity: 1 !important; transform: none !important; }';
      document.head.append(css);
      document.getElementById('field').focus();
    });
    await setStorage(sw, { jumpBar: { enabled: true, style: 'rail' } });
    await next(page);
    await expect(label(page)).toHaveText('1 / 3');
    expect(await page.evaluate(() => document.activeElement.id)).toBe('field');
    expect(await host(page).evaluate((el) => [getComputedStyle(el).opacity, getComputedStyle(el).transform])).toEqual(['1', 'none']);

    // The keyboard works on the bar too, and stays out of the site's shortcuts.
    await button(page, 'Next saved item').focus();
    await page.keyboard.press('Space');
    await expect(label(page)).toHaveText('2 / 3');
    expect(await page.evaluate(() => window.seen)).toEqual([]);
    await settled(page);
    expect(await layout()).toEqual(before);
  });

  test('goes quiet with the bar up', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await next(page);
    await settled(page);
    const writes = await page.evaluate(
      () =>
        new Promise((resolve) => {
          let n = 0;
          const mo = new MutationObserver((records) => (n += records.length));
          const all = { subtree: true, childList: true, attributes: true, characterData: true };
          mo.observe(document.documentElement, all);
          mo.observe(document.querySelector('bh-jump-bar').shadowRoot, all);
          setTimeout(() => {
            mo.disconnect();
            resolve(n);
          }, 1500);
        }),
    );
    expect(writes).toBe(0);
  });

  test('the old bar goes away after the extension is reloaded', async ({ page, sw, server }) => {
    await open(page, sw, server);
    await next(page);
    await settled(page);
    await expect(host(page)).toHaveCount(1);
    await sw.evaluate(() => chrome.runtime.reload()).catch(() => {}); // kills the worker mid-call
    await page.waitForTimeout(500);
    await next(page);
    await expect(host(page)).toHaveCount(0);
    expect(await ringed(page)).toEqual([]);
  });
});

test.describe('jump bar settings', () => {
  const stored = async (sw) => (await getStorage(sw)).jumpBar;

  test('options page: switch and style apply to open pages and are remembered', async ({ page, context, sw, server, extensionId }) => {
    await open(page, sw, server);
    await expect(page.locator('bh-jump-bar .bar')).toHaveClass('bar pill');

    const options = await context.newPage();
    await options.goto(`chrome-extension://${extensionId}/options/options.html`);
    const section = options.getByRole('region', { name: 'Jump bar' });
    const toggle = section.getByRole('switch', { name: 'Show the jump bar' });
    const styles = section.getByRole('group', { name: 'Style' }).getByRole('button');
    const picked = section.locator('[data-jump-style][aria-pressed="true"]');
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(styles).toHaveText(['Corner pill', 'Find bar', 'Side rail']);
    await expect(picked).toHaveText('Corner pill');

    for (const [name, style] of [['Find bar', 'find'], ['Side rail', 'rail']]) {
      await section.getByRole('button', { name }).click();
      await expect(picked).toHaveText(name);
      await expect.poll(() => stored(sw)).toEqual({ enabled: true, style });
      await expect(page.locator('bh-jump-bar .bar')).toHaveClass(`bar ${style}`);
    }

    // Off: the bar goes, the styles do nothing so they are disabled, the choice is kept.
    await toggle.click();
    await expect(host(page)).toHaveCount(0);
    await options.reload();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(picked).toHaveText('Side rail');
    for (const b of await styles.all()) await expect(b).toBeDisabled();

    // Switched back on somewhere else (the popup): this page follows.
    await setStorage(sw, { jumpBar: { enabled: true, style: 'rail' } });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await expect(styles.first()).toBeEnabled();
    await expect(page.locator('bh-jump-bar .bar')).toHaveClass('bar rail');
  });

  test('popup: quick switch works from any tab and keeps the style', async ({ page, context, sw, server, extensionId }) => {
    await setStorage(sw, { jumpBar: { enabled: true, style: 'find' } });
    await open(page, sw, server);
    await expect(label(page)).toHaveText('3 saved');

    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${extensionId}/popup/popup.html`);
    const toggle = popup.getByRole('switch', { name: 'Jump bar' });
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await expect(host(page)).toHaveCount(0);
    expect(await stored(sw)).toEqual({ enabled: false, style: 'find' });
    await toggle.click();
    await expect(page.locator('bh-jump-bar .bar')).toHaveClass('bar find');
  });
});
