'use strict';
// Renders the toolbar icon (design 1d "Star tile": green rounded tile, dark star)
// to extension/icons/icon-{16,32,48,128}.png plus an icon.svg master.
// One-off dev tool — the extension itself has no build step; the PNGs are committed.
// Usage: npm run icons
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('@playwright/test');

const OUT = path.join(__dirname, '..', 'extension', 'icons');
const ACCENT = '#22c55e';
const INK = '#052e16';
// Corner radius per size from the design, in px at that size.
const RADIUS = { 16: 4, 32: 7, 48: 11, 128: 28 };

function starPoints(cx, cy, outer, inner) {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    pts.push(`${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`);
  }
  return pts.join(' ');
}

// Drawn on a 128 grid and scaled, so every size shares one geometry.
function svg(size) {
  const rx = (RADIUS[size] * 128) / size;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 128 128">
  <rect width="128" height="128" rx="${rx}" fill="${ACCENT}"/>
  <polygon points="${starPoints(64, 68, 48, 19.5)}" fill="${INK}" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>
</svg>`;
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'icon.svg'), svg(128) + '\n');
  const browser = await chromium.launch();
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const size of [16, 32, 48, 128]) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg(size)}</body></html>`);
    await page.screenshot({
      path: path.join(OUT, `icon-${size}.png`),
      omitBackground: true,
      clip: { x: 0, y: 0, width: size, height: size },
    });
    console.log(`icon-${size}.png`);
  }
  await browser.close();
})();
