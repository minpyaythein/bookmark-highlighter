/*
 * Bookmark Highlighter — shared matching library.
 *
 * Loaded three ways, so it stays a plain classic script with no imports:
 *   - background.js (service worker) via importScripts('lib.js')
 *   - content scripts / popup / options as a <script> or manifest "js" entry
 *   - Node unit tests via require()
 *
 * Core idea: every URL becomes {site, key} (or null if it can't be matched).
 * Two URLs point at "the same thing" exactly when their {site, key} are equal.
 * The background indexes bookmarks as Map<site, Set<key>>; a page only ever
 * needs the keys for its own site.
 */
(function (root) {
  'use strict';

  // ---------------------------------------------------------------------------
  // Settings (chrome.storage.local only — never sync)
  // ---------------------------------------------------------------------------

  // Marker swatches (options page), in hue order and picked to be easy to tell
  // apart. `ink` is the text colour on the badge pill — a deep shade of the same
  // hue, or white where the swatch itself is too dark for that to be readable.
  const SWATCHES = [
    { hex: '#dc2626', name: 'Red', ink: '#ffffff' },
    { hex: '#f97316', name: 'Orange', ink: '#431407' },
    { hex: '#facc15', name: 'Yellow', ink: '#422006' },
    { hex: '#22c55e', name: 'Green', ink: '#052e16' },
    { hex: '#5eead4', name: 'Aqua', ink: '#042f2e' },
    { hex: '#38bdf8', name: 'Sky', ink: '#082f49' },
    { hex: '#2563eb', name: 'Blue', ink: '#ffffff' },
    { hex: '#a78bfa', name: 'Violet', ink: '#2e1065' },
    { hex: '#c026d3', name: 'Magenta', ink: '#ffffff' },
    { hex: '#f472b6', name: 'Pink', ink: '#500724' },
  ];

  // Ring around marked tiles, by `marker.thickness` level.
  const OUTLINE_WIDTHS = { thin: '2px', medium: '4px', thick: '6px' };

  const BADGE_PRESETS = ['★', '★ Saved', 'Saved', '★ Bookmarked'];
  const BADGE_TEXT_MAX = 16;

  // Where the jump bar sits: corner pill, find bar (top right) or side rail.
  const JUMP_BAR_STYLES = ['pill', 'find', 'rail'];

  function defaultSettings() {
    return {
      marker: { color: '#22c55e', text: '★', outline: true, thickness: 'thick' },
      disabledSites: [], // hostnames (no port); a hostname also covers its subdomains
      customRules: [], // [{ id, domain, pattern }]
      jumpBar: { enabled: true, style: 'pill' },
    };
  }

  function withDefaults(raw) {
    const d = defaultSettings();
    const r = raw || {};
    const jumpBar = Object.assign({}, d.jumpBar, r.jumpBar);
    if (!JUMP_BAR_STYLES.includes(jumpBar.style)) jumpBar.style = d.jumpBar.style;
    return {
      marker: Object.assign(d.marker, r.marker || {}),
      disabledSites: Array.isArray(r.disabledSites) ? r.disabledSites.slice() : d.disabledSites,
      customRules: Array.isArray(r.customRules) ? r.customRules.slice() : d.customRules,
      jumpBar,
    };
  }

  // Shared by the content script and the options preview.
  function outlineWidth(marker) {
    if (!marker.outline) return '0px';
    return OUTLINE_WIDTHS[marker.thickness] || OUTLINE_WIDTHS.thick;
  }

  // Badge text colour for a marker colour. Custom colours get black or white,
  // whichever contrasts more (WCAG): that is at least 4.5:1 on any colour.
  function inkFor(hex) {
    const h = String(hex).toLowerCase();
    const s = SWATCHES.find((x) => x.hex === h);
    if (s) return s.ink;
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.179 ? '#ffffff' : '#000000';
  }

  // ---------------------------------------------------------------------------
  // Hosts
  // ---------------------------------------------------------------------------

  // Lowercase, drop one leading "www." or "m." (never down to a bare TLD).
  // Accepts a host ("www.x.com:8080") or a pasted URL ("https://www.x.com/a").
  function normalizeHost(input) {
    let h = String(input || '').trim().toLowerCase();
    h = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/[/?#].*$/, '');
    const stripped = h.replace(/^(?:www|m)\./, '');
    return stripped !== h && stripped.includes('.') ? stripped : h;
  }

  function hostnameOf(host) {
    return normalizeHost(host).replace(/:\d+$/, '');
  }

  // Does `host` equal `domain` or sit under it? Both are normalized first.
  function hostMatches(host, domain) {
    const h = hostnameOf(host);
    const d = hostnameOf(domain);
    return !!d && (h === d || h.endsWith('.' + d));
  }

  function isSiteDisabled(hostname, disabledSites) {
    return (disabledSites || []).some((d) => hostMatches(hostname, d));
  }

  // ---------------------------------------------------------------------------
  // Generic URL normalization (fallback for every site without an adapter)
  // ---------------------------------------------------------------------------

  const TRACKING_PARAMS = new Set([
    'ref', 'ref_src', 'ref_url', 'referrer', 'from', 'si', 't',
    'fbclid', 'gclid', 'dclid', 'gbraid', 'wbraid', 'msclkid', 'yclid', 'twclid',
    'igshid', 'igsh', 'mc_cid', 'mc_eid', '_hsenc', '_hsmi', 'mkt_tok', 'spm',
  ]);

  function isTrackingParam(name) {
    const n = name.toLowerCase();
    return n.startsWith('utm_') || TRACKING_PARAMS.has(n);
  }

  function toUrl(input) {
    if (input instanceof URL) return input;
    if (typeof input !== 'string' || !input) return null;
    try {
      const u = new URL(input);
      return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
    } catch (_) {
      return null;
    }
  }

  // "https://www.Example.com/a/?utm_source=x&b=2&a=1#h" -> "example.com/a?a=1&b=2"
  function normalizeUrl(input) {
    const u = toUrl(input);
    if (!u) return null;
    const path = u.pathname.replace(/\/+$/, '');
    const params = [];
    u.searchParams.forEach((value, name) => {
      if (!isTrackingParam(name)) params.push([name, value]);
    });
    params.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
    const qs = new URLSearchParams(params).toString();
    return normalizeHost(u.host) + path + (qs ? '?' + qs : '');
  }

  // ---------------------------------------------------------------------------
  // Site adapters: { name, hosts[], id(url) -> contentId|null, tileSelector? }
  // An adapter's keys are "<name>:<id>", independent of which host form the
  // URL used (youtu.be vs youtube.com). URLs the adapter can't identify return
  // null — e.g. a channel link inside a video tile must never mark that tile.
  // Adding a site = appending one object here (+ a unit test).
  // ---------------------------------------------------------------------------

  const YT_ID = /^[A-Za-z0-9_-]{11}$/;

  const youtube = {
    name: 'youtube',
    hosts: ['youtube.com', 'youtu.be', 'youtube-nocookie.com'],
    id(u) {
      const host = hostnameOf(u.host);
      let id = null;
      if (host === 'youtu.be') {
        id = u.pathname.split('/')[1];
      } else if (u.pathname === '/watch') {
        id = u.searchParams.get('v');
      } else {
        const m = u.pathname.match(/^\/(?:shorts|live|embed|v|e)\/([^/]+)/);
        if (m) id = m[1];
      }
      return id && YT_ID.test(id) ? id : null;
    },
    // The element that represents one video on listing pages. The marker goes
    // on the tile, not on the <a>, so the whole card is outlined.
    tileSelector: [
      'ytd-rich-item-renderer',
      'ytd-video-renderer',
      'ytd-compact-video-renderer',
      'ytd-grid-video-renderer',
      'ytd-playlist-video-renderer',
      'ytd-playlist-panel-video-renderer',
      'ytd-reel-item-renderer',
      'ytd-movie-renderer',
      'yt-lockup-view-model',
      'ytm-shorts-lockup-view-model',
      'ytm-shorts-lockup-view-model-v2',
    ].join(','),
  };

  const ADAPTERS = [youtube];

  // ---------------------------------------------------------------------------
  // Custom site rules (options page): { domain, pattern } where the pattern is a
  // regex run against the full URL and its first capture group is the content ID.
  // ---------------------------------------------------------------------------

  function compileRules(rules) {
    const out = [];
    for (const r of rules || []) {
      if (!r || !r.domain || !r.pattern) continue;
      try {
        out.push({ domain: hostnameOf(r.domain), re: new RegExp(r.pattern) });
      } catch (_) {
        // Invalid pattern: skip it; the options page refuses to save these anyway.
      }
    }
    return out;
  }

  // Can this pattern be saved? null = yes, otherwise the reason.
  function validatePattern(pattern) {
    const p = String(pattern || '').trim();
    if (!p) return 'empty';
    let re;
    try {
      re = new RegExp(p + '|'); // "|" makes it match "", exposing the group count
    } catch (_) {
      return 'invalid';
    }
    return re.exec('').length > 1 ? null : 'no-group';
  }

  // The options page "Test with a URL" line.
  function testRule(pattern, sample) {
    if (!pattern) return { ok: false, error: 'empty' };
    let re;
    try {
      re = new RegExp(pattern);
    } catch (_) {
      return { ok: false, error: 'invalid' };
    }
    if (!sample) return { ok: false, error: 'no-sample' };
    const m = re.exec(sample);
    if (!m) return { ok: false, error: 'no-match' };
    if (m.length < 2 || m[1] === undefined) return { ok: false, error: 'no-group' };
    return { ok: true, id: m[1] };
  }

  // ---------------------------------------------------------------------------
  // Matcher: the one entry point callers use.
  // Precedence: custom rule (user knows best) > built-in adapter > generic.
  // ---------------------------------------------------------------------------

  function createMatcher(customRules) {
    const rules = compileRules(customRules);

    function ruleForHost(host) {
      return rules.find((r) => hostMatches(host, r.domain)) || null;
    }

    function adapterForHost(host) {
      if (ruleForHost(host)) return null;
      return ADAPTERS.find((a) => a.hosts.some((d) => hostMatches(host, d))) || null;
    }

    function siteForHost(host) {
      const rule = ruleForHost(host);
      if (rule) return rule.domain;
      const adapter = adapterForHost(host);
      return adapter ? adapter.name : normalizeHost(host);
    }

    function parse(input) {
      const u = toUrl(input);
      if (!u) return null;
      const rule = ruleForHost(u.host);
      if (rule) {
        const m = rule.re.exec(u.href);
        if (m && m[1]) return { site: rule.domain, key: 'id:' + m[1] };
        return { site: rule.domain, key: normalizeUrl(u) };
      }
      const adapter = adapterForHost(u.host);
      if (adapter) {
        const id = adapter.id(u);
        return id ? { site: adapter.name, key: adapter.name + ':' + id } : null;
      }
      return { site: normalizeHost(u.host), key: normalizeUrl(u) };
    }

    return { parse, siteForHost, adapterForHost };
  }

  // ---------------------------------------------------------------------------
  // Jump bar stops: what Next / Previous step through, and what gets counted
  // ---------------------------------------------------------------------------

  // Which marked links are "the same item". Normally that's the key, but a
  // custom rule can give a whole series one key; its episodes are still
  // different pages, so there the page itself decides.
  function stopId(hit, href) {
    return hit.key.startsWith('id:') ? normalizeUrl(href) : hit.key;
  }

  // Marked elements in page order ([{ el, kind, id }]) -> stops. Neighbours with
  // the same id (a thumbnail and its title) are one stop if near(elA, elB) agrees;
  // `main` is the element to scroll to and ring, the tile if there is one.
  function groupStops(items, near = () => true) {
    const stops = [];
    let hasTile = false;
    for (const { el, kind, id } of items) {
      let stop = stops[stops.length - 1];
      if (!stop || stop.id !== id || !near(stop.els[stop.els.length - 1], el)) {
        stop = { id, main: el, els: [] };
        stops.push(stop);
        hasTile = false;
      }
      stop.els.push(el);
      if (kind === 'tile' && !hasTile) {
        stop.main = el;
        hasTile = true;
      }
    }
    return stops;
  }

  // ---------------------------------------------------------------------------
  // Small shared helpers
  // ---------------------------------------------------------------------------

  // Toolbar badge text: empty at 0, "99+" above 99.
  function formatCount(n) {
    if (!n || n < 1) return '';
    return n > 99 ? '99+' : String(n);
  }

  // Quote a string for use as a CSS `content` value.
  function cssString(text) {
    const s = String(text).replace(/[\r\n\f]+/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    return '"' + s + '"';
  }

  const api = {
    SWATCHES,
    BADGE_PRESETS,
    BADGE_TEXT_MAX,
    JUMP_BAR_STYLES,
    ADAPTERS,
    defaultSettings,
    withDefaults,
    outlineWidth,
    inkFor,
    normalizeHost,
    hostnameOf,
    hostMatches,
    isSiteDisabled,
    normalizeUrl,
    validatePattern,
    testRule,
    createMatcher,
    stopId,
    groupStops,
    formatCount,
    cssString,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.BHLib = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
