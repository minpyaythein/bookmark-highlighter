/*
 * Bookmark Highlighter — service worker.
 *
 * Owns the bookmark index: Map<site, Set<key>> built from chrome.bookmarks.
 * Content scripts ask for one site's keys; they never see the whole tree.
 * The index lives in memory only. When Chrome kills the idle worker it is
 * simply rebuilt on the next request (getTree + parse is fast even for
 * tens of thousands of bookmarks).
 */
importScripts('lib.js');

const REBUILD_DEBOUNCE_MS = 400;
const BADGE_BG = '#22c55e';
const BADGE_FG = '#052e16';

let indexPromise = null; // Promise<{ matcher, index }>, null = stale
let importing = false;
let notifyTimer = null;

async function buildIndex() {
  const { customRules } = await chrome.storage.local.get('customRules');
  const matcher = BHLib.createMatcher(customRules || []);
  const index = new Map();
  const stack = await chrome.bookmarks.getTree();
  while (stack.length) {
    const node = stack.pop();
    if (node.url) {
      const hit = matcher.parse(node.url);
      if (hit) {
        let keys = index.get(hit.site);
        if (!keys) index.set(hit.site, (keys = new Set()));
        keys.add(hit.key);
      }
    }
    if (node.children) stack.push(...node.children);
  }
  return { matcher, index };
}

function getIndex() {
  if (!indexPromise) {
    indexPromise = buildIndex().catch((err) => {
      indexPromise = null;
      throw err;
    });
  }
  return indexPromise;
}

// Mark the index stale right away (so the next getKeys never sees old data),
// but debounce telling the tabs — a folder move or bulk delete fires many events.
function invalidate() {
  indexPromise = null;
  if (importing) return; // onImportEnded notifies once at the end
  clearTimeout(notifyTimer);
  notifyTimer = setTimeout(notifyTabs, REBUILD_DEBOUNCE_MS);
}

async function notifyTabs() {
  await getIndex(); // rebuild once here, not once per tab
  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    chrome.tabs.sendMessage(tab.id, { type: 'indexChanged' }).catch(() => {
      // No content script in this tab (chrome:// page, not yet loaded, ...).
    });
  }
}

chrome.bookmarks.onCreated.addListener(invalidate);
chrome.bookmarks.onRemoved.addListener(invalidate);
chrome.bookmarks.onChanged.addListener(invalidate);
chrome.bookmarks.onImportBegan.addListener(() => {
  importing = true;
});
chrome.bookmarks.onImportEnded.addListener(() => {
  importing = false;
  invalidate();
});

// Custom rules change how URLs are keyed, so the index must be rebuilt.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.customRules) invalidate();
});

function setBadge(tabId, count) {
  chrome.action.setBadgeText({ tabId, text: BHLib.formatCount(count) }).catch(() => {
    // Tab closed before we got here.
  });
}

// Global badge colours. Cheap and idempotent, so just set them on every
// worker start instead of trusting onInstalled/onStartup to have run.
chrome.action.setBadgeBackgroundColor({ color: BADGE_BG });
chrome.action.setBadgeTextColor({ color: BADGE_FG });

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'getKeys') {
    getIndex()
      .then(({ matcher, index }) => {
        const site = matcher.siteForHost(msg.host);
        sendResponse({ site, keys: Array.from(index.get(site) || []) });
      })
      .catch((err) => sendResponse({ error: String(err) }));
    return true; // async response
  }

  if (msg.type === 'count' && sender.tab && sender.frameId === 0) {
    setBadge(sender.tab.id, msg.count);
  }
});
