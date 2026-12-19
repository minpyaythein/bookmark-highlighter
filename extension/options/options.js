/* Bookmark Highlighter — options page.
 * Every control writes straight to chrome.storage.local (never sync). Open
 * tabs pick changes up through storage.onChanged; custom rules also make the
 * background rebuild its index. All user text goes through textContent —
 * never innerHTML. */
(() => {
  'use strict';
  const L = globalThis.BHLib;
  const $ = (id) => document.getElementById(id);

  let settings = L.defaultSettings();
  let editingId = null;
  const thicknessButtons = document.querySelectorAll('[data-thickness]');
  const jumpStyleButtons = document.querySelectorAll('[data-jump-style]');

  const save = (patch) => chrome.storage.local.set(patch);

  function el(tag, props, children) {
    const node = document.createElement(tag);
    Object.assign(node, props || {});
    for (const c of children || []) node.append(c);
    return node;
  }

  // --- Marker style ------------------------------------------------------------

  function applyPreview() {
    const m = settings.marker;
    const root = document.documentElement.style;
    root.setProperty('--bh-marker', m.color);
    root.setProperty('--bh-marker-ink', L.inkFor(m.color));
    root.setProperty('--bh-marker-width', L.outlineWidth(m));
    const text = (m.text || '').trim() || '★';
    for (const b of document.querySelectorAll('.pv-badge')) b.textContent = text;
  }

  function renderMarker() {
    const m = settings.marker;
    const swatches = $('swatches');
    swatches.replaceChildren(
      ...L.SWATCHES.map((s) => {
        const b = el('button', {
          type: 'button',
          className: 'swatch',
          title: s.name,
        });
        b.setAttribute('role', 'radio');
        b.setAttribute('aria-label', s.name);
        b.setAttribute('aria-checked', String(m.color.toLowerCase() === s.hex));
        b.style.background = s.hex;
        b.style.setProperty('--swatch', s.hex);
        b.addEventListener('click', () => setMarker({ color: s.hex }));
        return b;
      }),
    );

    const isSwatch = L.SWATCHES.some((s) => s.hex === m.color.toLowerCase());
    $('custom-colour').value = m.color;
    $('custom-colour-pill').classList.toggle('active', !isSwatch);

    const input = $('badge-text');
    if (document.activeElement !== input) input.value = m.text;

    $('presets').replaceChildren(
      ...L.BADGE_PRESETS.map((t) => {
        const b = el('button', { type: 'button', className: 'preset', textContent: t });
        b.setAttribute('aria-pressed', String(m.text === t));
        b.addEventListener('click', () => {
          input.value = t;
          setMarker({ text: t });
        });
        return b;
      }),
    );

    $('outline-toggle').setAttribute('aria-checked', String(!!m.outline));
    for (const b of thicknessButtons) {
      b.setAttribute('aria-pressed', String(m.thickness === b.dataset.thickness));
      b.disabled = !m.outline;
    }
    applyPreview();
  }

  function setMarker(patch) {
    settings.marker = Object.assign({}, settings.marker, patch);
    renderMarker();
    save({ marker: settings.marker });
  }

  // --- Jump bar ----------------------------------------------------------------

  function renderJumpBar() {
    const { enabled, style } = settings.jumpBar;
    $('jump-toggle').setAttribute('aria-checked', String(enabled));
    for (const b of jumpStyleButtons) {
      b.setAttribute('aria-pressed', String(style === b.dataset.jumpStyle));
      b.disabled = !enabled;
    }
  }

  function setJumpBar(patch) {
    settings.jumpBar = Object.assign({}, settings.jumpBar, patch);
    renderJumpBar();
    save({ jumpBar: settings.jumpBar });
  }

  // --- Disabled sites ----------------------------------------------------------

  function renderDisabled() {
    const list = settings.disabledSites;
    $('disabled-list').replaceChildren(
      ...list.map((domain) => {
        const remove = el('button', { type: 'button', className: 'btn-ghost', textContent: 'Remove' });
        remove.setAttribute('aria-label', `Remove ${domain}`);
        remove.addEventListener('click', () => {
          settings.disabledSites = settings.disabledSites.filter((d) => d !== domain);
          renderDisabled();
          save({ disabledSites: settings.disabledSites });
        });
        return el('div', { className: 'row' }, [el('span', { textContent: domain }), remove]);
      }),
    );
    $('disabled-empty').hidden = list.length > 0;
  }

  function addSite(e) {
    e.preventDefault();
    const input = $('new-site');
    const host = L.hostnameOf(input.value);
    input.value = '';
    if (!host || settings.disabledSites.includes(host)) return;
    settings.disabledSites = settings.disabledSites.concat(host);
    renderDisabled();
    save({ disabledSites: settings.disabledSites });
  }

  // --- Custom site rules -------------------------------------------------------

  const TEST_TEXT = {
    empty: ['Enter a pattern to see the extracted ID.', ''],
    'no-sample': ['Paste a URL to test the pattern.', ''],
    invalid: ['Invalid pattern', 'bad'],
    'no-match': ['No match for this URL.', 'bad'],
    'no-group': ['Matched, but there is no capture group.', 'bad'],
  };

  function form() {
    return {
      domain: $('f-domain').value.trim(),
      pattern: $('f-pattern').value.trim(),
      sample: $('f-sample').value.trim(),
    };
  }

  function updateTestLine() {
    const f = form();
    const line = $('test-line');
    const problem = L.validatePattern(f.pattern);
    let text;
    let cls;
    if (problem && problem !== 'no-group') {
      [text, cls] = TEST_TEXT[problem];
    } else if (problem === 'no-group' && !f.sample) {
      [text, cls] = ['The pattern needs a capture group, e.g. ([a-z0-9-]+).', 'bad'];
    } else {
      const r = L.testRule(f.pattern, f.sample);
      if (r.ok) [text, cls] = ['Content ID → ' + r.id, 'ok'];
      else [text, cls] = TEST_TEXT[r.error] || ['', ''];
    }
    line.textContent = text;
    line.className = 'test-line' + (cls ? ' ' + cls : '');
    $('save-rule').disabled = !(f.domain && !problem);
  }

  function resetForm() {
    editingId = null;
    $('f-domain').value = '';
    $('f-pattern').value = '';
    $('f-sample').value = '';
    renderRules();
  }

  function renderRules() {
    const rules = settings.customRules;
    $('rules-list').replaceChildren(
      ...rules.map((r) => {
        const edit = el('button', { type: 'button', className: 'btn-ghost strong', textContent: 'Edit' });
        edit.setAttribute('aria-label', `Edit rule for ${r.domain}`);
        edit.addEventListener('click', () => {
          editingId = r.id;
          $('f-domain').value = r.domain;
          $('f-pattern').value = r.pattern;
          $('f-sample').value = '';
          renderRules();
          $('f-pattern').focus();
        });
        const del = el('button', { type: 'button', className: 'btn-ghost danger', textContent: 'Delete' });
        del.setAttribute('aria-label', `Delete rule for ${r.domain}`);
        del.addEventListener('click', () => {
          settings.customRules = settings.customRules.filter((x) => x.id !== r.id);
          if (editingId === r.id) resetForm();
          else renderRules();
          save({ customRules: settings.customRules });
        });
        return el('div', { className: 'rule-grid rule-row' + (editingId === r.id ? ' editing' : '') }, [
          el('span', { className: 'rule-domain', textContent: r.domain, title: r.domain }),
          el('code', { className: 'rule-pattern', textContent: r.pattern, title: r.pattern }),
          el('div', { className: 'rule-actions' }, [edit, del]),
        ]);
      }),
    );
    $('rules-empty').hidden = rules.length > 0;
    const editing = editingId !== null;
    $('form-title').textContent = editing ? 'Edit rule' : 'Add a rule';
    $('save-rule').textContent = editing ? 'Save changes' : 'Add rule';
    $('cancel-edit').hidden = !editing;
    updateTestLine();
  }

  function saveRule(e) {
    e.preventDefault();
    const f = form();
    const domain = L.hostnameOf(f.domain);
    if (!domain || L.validatePattern(f.pattern)) return updateTestLine();
    const rule = { domain, pattern: f.pattern };
    if (editingId !== null) {
      settings.customRules = settings.customRules.map((r) => (r.id === editingId ? Object.assign({}, r, rule) : r));
    } else {
      settings.customRules = settings.customRules.concat(
        Object.assign({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6) }, rule),
      );
    }
    save({ customRules: settings.customRules });
    resetForm();
  }

  // --- wiring ------------------------------------------------------------------

  function renderAll() {
    renderMarker();
    renderJumpBar();
    renderDisabled();
    renderRules();
  }

  // The native picker fires "input" nonstop while dragging: only preview then.
  // Saving would restyle every open tab each time, so that waits for "change".
  $('custom-colour').addEventListener('input', (e) => {
    settings.marker = Object.assign({}, settings.marker, { color: e.target.value });
    renderMarker();
  });
  $('custom-colour').addEventListener('change', (e) => setMarker({ color: e.target.value }));
  $('badge-text').addEventListener('input', (e) => setMarker({ text: e.target.value }));
  $('outline-toggle').addEventListener('click', () => setMarker({ outline: !settings.marker.outline }));
  for (const b of thicknessButtons) b.addEventListener('click', () => setMarker({ thickness: b.dataset.thickness }));
  $('jump-toggle').addEventListener('click', () => setJumpBar({ enabled: !settings.jumpBar.enabled }));
  for (const b of jumpStyleButtons) b.addEventListener('click', () => setJumpBar({ style: b.dataset.jumpStyle }));
  $('add-site-form').addEventListener('submit', addSite);
  $('rule-form').addEventListener('submit', saveRule);
  $('cancel-edit').addEventListener('click', resetForm);
  for (const id of ['f-domain', 'f-pattern', 'f-sample']) $(id).addEventListener('input', updateTestLine);

  // Keep in sync with the popup (a site or the jump bar switched off there while this tab is open).
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const next = {};
    for (const k of Object.keys(changes)) next[k] = changes[k].newValue;
    settings = L.withDefaults(Object.assign({}, settings, next));
    if (changes.disabledSites) renderDisabled();
    if (changes.marker) renderMarker();
    if (changes.jumpBar) renderJumpBar();
    if (changes.customRules) renderRules();
  });

  chrome.storage.local.get(null).then((raw) => {
    settings = L.withDefaults(raw);
    renderAll();
  });
})();
