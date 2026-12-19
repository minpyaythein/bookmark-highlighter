'use strict';
// Unit tests for extension/lib.js — URL -> {site, key} normalization.
// Run with `npm test` (node:test, no dependencies).
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../../extension/lib.js');

const ID = 'dQw4w9WgXcQ';
const OTHER = 'aBcDeFgHiJk';

test('YouTube: the same video in every URL form maps to one key', () => {
  const m = L.createMatcher();
  const forms = [
    `https://www.youtube.com/watch?v=${ID}`,
    `http://youtube.com/watch?v=${ID}`,
    `https://m.youtube.com/watch?feature=share&v=${ID}`,
    `https://www.youtube.com/watch?v=${ID}&t=42s&list=PLx&index=3`,
    `https://www.youtube.com/watch?v=${ID}#comments`,
    `https://youtu.be/${ID}`,
    `https://youtu.be/${ID}?si=AbCdEf&t=10`,
    `https://www.youtube.com/shorts/${ID}`,
    `https://www.youtube.com/shorts/${ID}/`,
    `https://www.youtube.com/live/${ID}?feature=share`,
    `https://www.youtube.com/embed/${ID}?autoplay=1`,
    `https://www.youtube-nocookie.com/embed/${ID}`,
    `https://music.youtube.com/watch?v=${ID}`,
  ];
  for (const url of forms) {
    assert.deepEqual(m.parse(url), { site: 'youtube', key: `youtube:${ID}` }, url);
  }
});

test('YouTube: different video IDs never collide', () => {
  const m = L.createMatcher();
  assert.notEqual(
    m.parse(`https://www.youtube.com/watch?v=${ID}`).key,
    m.parse(`https://www.youtube.com/watch?v=${OTHER}`).key,
  );
  assert.notEqual(m.parse(`https://youtu.be/${ID}`).key, m.parse(`https://youtu.be/${OTHER}`).key);
  // IDs are case-sensitive on YouTube.
  assert.notEqual(
    m.parse('https://youtu.be/abcdefghijk').key,
    m.parse('https://youtu.be/ABCDEFGHIJK').key,
  );
});

test('YouTube: non-video URLs are not matchable (so channel links never mark a tile)', () => {
  const m = L.createMatcher();
  for (const url of [
    'https://www.youtube.com/',
    'https://www.youtube.com/@SomeChannel',
    'https://www.youtube.com/results?search_query=cats',
    'https://www.youtube.com/playlist?list=PL123',
    'https://www.youtube.com/watch?v=short',
    'https://www.youtube.com/watch',
    'https://youtu.be/',
  ]) {
    assert.equal(m.parse(url), null, url);
  }
});

test('generic: protocol, www./m., hash and trailing slash are ignored', () => {
  const m = L.createMatcher();
  const want = { site: 'example.com', key: 'example.com/articles/42' };
  for (const url of [
    'https://example.com/articles/42',
    'http://example.com/articles/42',
    'https://www.example.com/articles/42/',
    'https://m.example.com/articles/42#top',
    'https://WWW.Example.COM/articles/42',
  ]) {
    assert.deepEqual(m.parse(url), want, url);
  }
});

test('generic: tracking params are dropped, meaningful params kept and sorted', () => {
  const m = L.createMatcher();
  const key = m.parse('https://shop.example/item?id=7&color=red').key;
  assert.equal(key, 'shop.example/item?color=red&id=7');
  for (const url of [
    'https://shop.example/item?color=red&id=7',
    'https://shop.example/item?utm_source=x&id=7&utm_campaign=y&color=red',
    'https://shop.example/item?id=7&fbclid=abc&color=red&ref=home',
    'https://shop.example/item?si=1&t=30&from=feed&gclid=g&id=7&color=red',
  ]) {
    assert.equal(m.parse(url).key, key, url);
  }
});

test('generic: different pages and different meaningful params stay distinct', () => {
  const m = L.createMatcher();
  const k = (u) => m.parse(u).key;
  assert.notEqual(k('https://example.com/a'), k('https://example.com/b'));
  assert.notEqual(k('https://example.com/item?id=1'), k('https://example.com/item?id=2'));
  assert.notEqual(k('https://example.com/Path'), k('https://example.com/path'), 'path is case-sensitive');
  assert.notEqual(k('https://example.com/a'), k('https://other.example/a'));
});

test('generic: root page and ports are handled', () => {
  const m = L.createMatcher();
  assert.deepEqual(m.parse('https://example.com/'), { site: 'example.com', key: 'example.com' });
  assert.deepEqual(m.parse('https://example.com'), { site: 'example.com', key: 'example.com' });
  assert.deepEqual(m.parse('http://127.0.0.1:8080/x/'), { site: '127.0.0.1:8080', key: '127.0.0.1:8080/x' });
  assert.notEqual(m.parse('http://127.0.0.1:8080/x').site, m.parse('http://127.0.0.1:9090/x').site);
});

test('non-web and malformed URLs are ignored', () => {
  const m = L.createMatcher();
  for (const url of ['javascript:void(0)', 'mailto:a@b.c', 'chrome://settings', 'about:blank', 'not a url', '', null, undefined]) {
    assert.equal(m.parse(url), null, String(url));
  }
});

test('siteForHost agrees with parse() for page hosts', () => {
  const m = L.createMatcher();
  assert.equal(m.siteForHost('www.youtube.com'), 'youtube');
  assert.equal(m.siteForHost('m.youtube.com'), 'youtube');
  assert.equal(m.siteForHost('youtu.be'), 'youtube');
  assert.equal(m.siteForHost('www.example.com'), 'example.com');
  assert.equal(m.siteForHost('m.example.com'), 'example.com');
  assert.equal(m.siteForHost('blog.example.com'), 'blog.example.com');
  assert.equal(m.siteForHost('127.0.0.1:3000'), '127.0.0.1:3000');
});

test('adapterForHost exposes the YouTube tile selector', () => {
  const m = L.createMatcher();
  const yt = m.adapterForHost('www.youtube.com');
  assert.equal(yt.name, 'youtube');
  for (const tag of ['ytd-rich-item-renderer', 'ytd-video-renderer', 'ytd-compact-video-renderer', 'yt-lockup-view-model']) {
    assert.ok(yt.tileSelector.includes(tag), tag);
  }
  assert.equal(m.adapterForHost('example.com'), null);
});

test('custom rules: the first capture group is the content ID', () => {
  const m = L.createMatcher([
    { id: 1, domain: 'anistream.example', pattern: '/watch/([a-z0-9-]+)-episode-\\d+' },
  ]);
  const a = m.parse('https://anistream.example/watch/night-shift-episode-12');
  const b = m.parse('https://www.anistream.example/watch/night-shift-episode-13?ref=x');
  assert.deepEqual(a, { site: 'anistream.example', key: 'id:night-shift' });
  assert.deepEqual(b, a, 'rule IDs ignore everything outside the capture group');
  assert.equal(m.siteForHost('www.anistream.example'), 'anistream.example');
});

test('custom rules: URLs the pattern misses fall back to generic matching', () => {
  const m = L.createMatcher([{ id: 1, domain: 'tube.example', pattern: '/video/([A-Za-z0-9]+)' }]);
  assert.deepEqual(m.parse('https://tube.example/about/'), { site: 'tube.example', key: 'tube.example/about' });
});

test('custom rules: subdomains match, invalid patterns are skipped', () => {
  const m = L.createMatcher([
    { id: 1, domain: 'bad.example', pattern: '([unclosed' },
    { id: 2, domain: 'tube.example', pattern: '/video/([A-Za-z0-9]+)' },
  ]);
  assert.deepEqual(m.parse('https://cdn.tube.example/video/Ab12'), { site: 'tube.example', key: 'id:Ab12' });
  assert.deepEqual(m.parse('https://bad.example/x'), { site: 'bad.example', key: 'bad.example/x' });
});

test('custom rules take precedence over built-in adapters', () => {
  const m = L.createMatcher([{ id: 1, domain: 'youtube.com', pattern: '[?&]list=([A-Za-z0-9_-]+)' }]);
  assert.deepEqual(m.parse('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL42'), { site: 'youtube.com', key: 'id:PL42' });
});

test('testRule reports what the options page shows', () => {
  assert.deepEqual(L.testRule('/v/([a-z0-9]+)', 'https://videoshelf.example/v/k3j9x2?t=40'), { ok: true, id: 'k3j9x2' });
  assert.equal(L.testRule('/v/[a-z0-9]+', 'https://videoshelf.example/v/k3j9x2').error, 'no-group');
  assert.equal(L.testRule('/v/([a-z0-9]+)', 'https://videoshelf.example/watch').error, 'no-match');
  assert.equal(L.testRule('([', 'https://x.example').error, 'invalid');
  assert.equal(L.testRule('', 'https://x.example').error, 'empty');
});

test('validatePattern gates saving a rule (needs a valid regex with a capture group)', () => {
  assert.equal(L.validatePattern('/v/([a-z0-9]+)'), null);
  assert.equal(L.validatePattern('(?:x)?/v/([a-z0-9]+)'), null);
  assert.equal(L.validatePattern('  '), 'empty');
  assert.equal(L.validatePattern('(['), 'invalid');
  assert.equal(L.validatePattern('/v/[a-z]+'), 'no-group');
  assert.equal(L.validatePattern('/v/(?:[a-z]+)'), 'no-group', 'non-capturing groups do not count');
});

test('normalizeHost strips one www./m. prefix and lowercases', () => {
  assert.equal(L.normalizeHost('WWW.Example.com'), 'example.com');
  assert.equal(L.normalizeHost('m.example.com'), 'example.com');
  assert.equal(L.normalizeHost('mobile.example.com'), 'mobile.example.com');
  assert.equal(L.normalizeHost('www.co'), 'www.co', 'never strip down to a bare TLD');
  assert.equal(L.normalizeHost('https://www.example.com/path'), 'example.com', 'accepts pasted URLs');
});

test('isSiteDisabled matches the host and its subdomains', () => {
  const list = ['mail.google.com', 'github.com'];
  assert.equal(L.isSiteDisabled('mail.google.com', list), true);
  assert.equal(L.isSiteDisabled('www.github.com', list), true);
  assert.equal(L.isSiteDisabled('gist.github.com', list), true);
  assert.equal(L.isSiteDisabled('docs.google.com', list), false);
  assert.equal(L.isSiteDisabled('notgithub.com', list), false);
  assert.equal(L.isSiteDisabled('example.com', []), false);
});

test('formatCount follows the toolbar badge rules', () => {
  assert.equal(L.formatCount(0), '');
  assert.equal(L.formatCount(7), '7');
  assert.equal(L.formatCount(99), '99');
  assert.equal(L.formatCount(100), '99+');
});

test('withDefaults fills missing settings without sharing default objects', () => {
  const s = L.withDefaults({ marker: { text: 'Saved' } });
  assert.deepEqual(s.marker, { color: '#22c55e', text: 'Saved', outline: true, thickness: 'thick' });
  assert.equal(L.withDefaults({}).marker.text, '★', 'default badge is just the star');
  assert.equal(L.BADGE_PRESETS[0], '★', 'the default is the first preset');
  // Exact matching is the only behaviour, so there is no per-site match mode to store.
  assert.deepEqual(Object.keys(L.withDefaults({ matchModes: { x: 'series' } })).sort(), ['customRules', 'disabledSites', 'jumpBar', 'marker']);
  assert.deepEqual(s.disabledSites, []);
  assert.deepEqual(s.customRules, []);
  s.disabledSites.push('x.com');
  assert.deepEqual(L.withDefaults({}).disabledSites, [], 'defaults are not mutated');
});

test('cssString escapes badge text for CSS content', () => {
  assert.equal(L.cssString('★ Saved'), '"★ Saved"');
  assert.equal(L.cssString('a"b\\c'), '"a\\"b\\\\c"');
  assert.equal(L.cssString('line\nbreak'), '"line break"');
});

// WCAG contrast ratio, computed here so the test doesn't trust lib.js's own maths.
function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

test('marker swatches: ten different colours, each with readable badge text', () => {
  assert.equal(L.SWATCHES.length, 10);
  assert.equal(new Set(L.SWATCHES.map((s) => s.hex)).size, 10);
  assert.equal(new Set(L.SWATCHES.map((s) => s.name)).size, 10);
  // The v0.1 colours stay, so nobody's saved choice drops out of the swatch row.
  for (const hex of ['#22c55e', '#facc15', '#38bdf8', '#f472b6', '#a78bfa']) {
    assert.ok(L.SWATCHES.some((s) => s.hex === hex), hex);
  }
  for (const s of L.SWATCHES) {
    assert.equal(L.inkFor(s.hex.toUpperCase()), s.ink, 'hex case does not matter');
    assert.ok(contrast(s.hex, s.ink) >= 4.5, `${s.name}: ${contrast(s.hex, s.ink).toFixed(2)}`);
  }
});

test('outlineWidth follows the thickness level and the outline switch', () => {
  const width = (marker) => L.outlineWidth(L.withDefaults({ marker }).marker);
  assert.equal(width({ thickness: 'thin' }), '2px');
  assert.equal(width({ thickness: 'medium' }), '4px');
  assert.equal(width({ thickness: 'thick' }), '6px');
  assert.equal(width({ color: '#38bdf8', text: '★', outline: true }), '6px', 'saved before levels existed');
  assert.equal(width({ thickness: 'huge' }), '6px', 'unknown level falls back to the default');
  assert.equal(width({ thickness: 'thin', outline: false }), '0px');
});

test('inkFor keeps badge text readable on any custom colour', () => {
  const steps = ['00', '33', '66', '99', 'cc', 'ff'];
  for (const r of steps)
    for (const g of steps)
      for (const b of steps) {
        const hex = `#${r}${g}${b}`;
        const ratio = contrast(hex, L.inkFor(hex));
        assert.ok(ratio >= 4.5, `${hex} with ${L.inkFor(hex)}: ${ratio.toFixed(2)}`);
      }
});

test('jump bar settings: on with the corner pill by default, unknown styles fall back', () => {
  assert.deepEqual(L.JUMP_BAR_STYLES, ['pill', 'find', 'rail']);
  assert.deepEqual(L.withDefaults({}).jumpBar, { enabled: true, style: 'pill' });
  assert.deepEqual(L.withDefaults({ jumpBar: { enabled: false } }).jumpBar, { enabled: false, style: 'pill' });
  assert.deepEqual(L.withDefaults({ jumpBar: { enabled: true, style: 'rail' } }).jumpBar, { enabled: true, style: 'rail' });
  assert.equal(L.withDefaults({ jumpBar: { style: 'spiral' } }).jumpBar.style, 'pill');
});

test('groupStops: the same item marked twice in a row is one stop, led by its tile', () => {
  const item = (id, kind, el) => ({ id, kind, el });
  const stops = L.groupStops([
    item('a', 'link', 'a-title'),
    item('a', 'tile', 'a-thumb'),
    item('b', 'link', 'b-title'),
    item('a', 'link', 'a-again'), // same item further down the page: its own stop
  ]);
  assert.deepEqual(stops, [
    { id: 'a', main: 'a-thumb', els: ['a-title', 'a-thumb'] },
    { id: 'b', main: 'b-title', els: ['b-title'] },
    { id: 'a', main: 'a-again', els: ['a-again'] },
  ]);
  assert.deepEqual(L.groupStops([]), []);

  // Nothing saved in between, but far apart on the page: still two places to visit.
  const near = (a, b) => Math.abs(a - b) < 300;
  const els = (list) => L.groupStops(list, near).map((s) => s.els);
  assert.deepEqual(els([item('a', 'tile', 0), item('a', 'link', 150), item('a', 'link', 4000)]), [[0, 150], [4000]]);
});

test('stopId: URL forms of one item agree, episodes of one bookmarked series do not', () => {
  const m = L.createMatcher([{ id: 1, domain: 'anistream.example', pattern: '/watch/([a-z0-9-]+)-episode-\\d+' }]);
  const id = (url) => L.stopId(m.parse(url), url);
  assert.equal(id(`https://youtu.be/${ID}`), id(`https://www.youtube.com/watch?v=${ID}&pp=xyz`));
  assert.equal(id('https://example.com/a/?utm_source=x'), id('https://example.com/a#top'));

  // One key for the whole series, but each episode is its own page.
  const ep = 'https://anistream.example/watch/night-shift-episode-';
  assert.equal(m.parse(ep + 12).key, m.parse(ep + 13).key);
  assert.notEqual(id(ep + 12), id(ep + 13));
  assert.equal(id(ep + 12), id(ep + 12 + '?utm_source=x'));
});
