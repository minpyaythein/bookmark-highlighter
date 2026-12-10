'use strict';
// Playwright fixtures: a persistent Chromium context with the unpacked extension
// loaded (the only way extensions run), its service worker, and a tiny local
// HTTP server for listing pages. `channel: 'chromium'` lets extensions run headless.
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { test: base, chromium, expect } = require('@playwright/test');

const EXTENSION = path.join(__dirname, '..', '..', 'extension');
const PAGES = path.join(__dirname, 'pages');

const test = base.extend({
  // Serves tests/e2e/pages/<name>.html; any other path gets a stub page.
  server: [
    async ({}, use) => {
      const srv = http.createServer((req, res) => {
        const name = new URL(req.url, 'http://local').pathname.replace(/^\/+/, '');
        const file = path.join(PAGES, path.basename(name));
        res.setHeader('content-type', 'text/html; charset=utf-8');
        if (name.endsWith('.html') && fs.existsSync(file)) fs.createReadStream(file).pipe(res);
        else res.end('<!doctype html><title>stub</title><p>stub</p>');
      });
      await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
      await use(`http://127.0.0.1:${srv.address().port}`);
      await new Promise((resolve) => srv.close(resolve));
    },
    { scope: 'worker' },
  ],

  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
    });
    await use(context);
    await context.close();
  },

  sw: async ({ context }, use) => {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent('serviceworker');
    await use(worker);
  },

  extensionId: async ({ sw }, use) => {
    await use(sw.url().split('/')[2]);
  },
});

// --- helpers that run inside the extension's service worker -----------------

async function addBookmarks(sw, urls) {
  return sw.evaluate(async (list) => {
    const ids = [];
    for (const url of list) ids.push((await chrome.bookmarks.create({ title: url, url })).id);
    return ids;
  }, urls);
}

async function removeBookmark(sw, id) {
  await sw.evaluate((bid) => chrome.bookmarks.remove(bid), id);
}

async function setStorage(sw, patch) {
  await sw.evaluate((p) => chrome.storage.local.set(p), patch);
}

async function getStorage(sw) {
  return sw.evaluate(() => chrome.storage.local.get(null));
}

// Badge text of every open tab (the extension has no "tabs" permission, so
// tab URLs may be hidden; the badge is what we care about anyway).
async function badgeTexts(sw) {
  return sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({});
    return Promise.all(tabs.map((t) => chrome.action.getBadgeText({ tabId: t.id })));
  });
}

module.exports = { test, expect, addBookmarks, removeBookmark, setStorage, getStorage, badgeTexts, PAGES };
