/* Bookmark Highlighter — toolbar popup.
 * Talks to the active tab's content script for live status (site, count,
 * enabled) and writes settings to chrome.storage.local. The content script
 * reacts to storage changes itself, so the popup never pushes state to it. */
(() => {
  'use strict';
  const L = globalThis.BHLib;
  const $ = (id) => document.getElementById(id);

  const MODE_DESC = {
    exact: 'Marks a tile only when that exact episode or chapter is bookmarked.',
    series: 'Marks every episode or chapter of a show or manga you have bookmarked.',
  };

  let settings = L.defaultSettings();
  let tab = null;
  let status = null; // from content script, or null when unreachable

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function getStatus() {
    if (!tab || tab.id === undefined) return null;
    try {
      return (await chrome.tabs.sendMessage(tab.id, { type: 'getStatus' })) || null;
    } catch (_) {
      return null; // no content script in this tab
    }
  }

  function showMessage(title, body) {
    $('state-on').hidden = true;
    $('state-msg').hidden = false;
    $('msg-title').textContent = title;
    $('msg-body').textContent = body;
  }

  function render() {
    const toggle = $('site-toggle');
    $('domain').textContent = (status && status.hostname) || 'This page';

    // No content script answered. Without the "tabs" permission the popup can't
    // see the tab's URL, so it can't tell a chrome:// page from a web page that
    // was already open when the extension was installed — one message covers both.
    if (!status) {
      toggle.disabled = true;
      toggle.setAttribute('aria-checked', 'false');
      showMessage('Not available here', 'Markers only appear on web pages. If this is one, reload the tab.');
      setMode('exact', true);
      return;
    }

    toggle.disabled = false;
    toggle.setAttribute('aria-checked', String(status.enabled));

    if (!status.enabled) {
      showMessage(`Paused on ${status.hostname}`, 'Markers are hidden until you turn this back on.');
    } else {
      $('state-msg').hidden = true;
      $('state-on').hidden = false;
      $('count').textContent = String(status.count);
      $('count-label').textContent =
        status.count === 1 ? 'saved item on this page' : 'saved items on this page';
    }
    setMode(settings.matchModes[status.site] || 'exact', false);
  }

  function setMode(mode, disabled) {
    // Series is reserved for a later phase (see ARCHITECTURE.md); exact is the only live mode.
    const live = mode === 'series' ? 'exact' : mode;
    $('mode-exact').setAttribute('aria-checked', String(live === 'exact'));
    $('mode-series').setAttribute('aria-checked', String(live === 'series'));
    $('mode-exact').disabled = disabled;
    $('mode-desc').textContent = MODE_DESC[live];
  }

  async function toggleSite() {
    if (!status) return;
    const host = status.hostname;
    const turningOn = !status.enabled;
    const list = turningOn
      ? settings.disabledSites.filter((d) => !L.hostMatches(host, d))
      : settings.disabledSites.concat(settings.disabledSites.includes(host) ? [] : [host]);
    settings.disabledSites = list;
    await chrome.storage.local.set({ disabledSites: list });

    status = Object.assign({}, status, { enabled: turningOn });
    render();

    // The content script applies the change asynchronously; poll for the new count.
    for (let i = 0; i < 10; i++) {
      await sleep(150);
      const fresh = await getStatus();
      if (fresh && fresh.enabled === turningOn) {
        status = fresh;
        render();
        if (!turningOn || fresh.count > 0 || i >= 3) break;
      }
    }
  }

  async function setExact() {
    if (!status) return;
    settings.matchModes = Object.assign({}, settings.matchModes, { [status.site]: 'exact' });
    await chrome.storage.local.set({ matchModes: settings.matchModes });
    render();
  }

  async function main() {
    settings = L.withDefaults(await chrome.storage.local.get(null));
    [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    status = await getStatus();
    render();
  }

  $('site-toggle').addEventListener('click', toggleSite);
  $('mode-exact').addEventListener('click', setExact);
  $('open-options').addEventListener('click', (e) => {
    e.preventDefault();
    chrome.runtime.openOptionsPage();
    window.close();
  });

  main();
})();
