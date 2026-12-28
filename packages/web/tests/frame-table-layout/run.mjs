#!/usr/bin/env node
/**
 * Optional, real-browser layout regression for the production FramesTable.
 * Build @tx5dr/contracts and @tx5dr/core first, then run:
 * node packages/web/tests/frame-table-layout/run.mjs --executable-path /path/to/chrome
 * Optional: --browser chromium|firefox|webkit --screenshots-dir /path/to/output
 * Without executable-path, uses the selected Playwright browser installation.
 * No radio hardware, live service, or production state is used.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright-core';

const { values } = parseArgs({
  options: {
    browser: { type: 'string', default: 'chromium' },
    'executable-path': { type: 'string' },
    'screenshots-dir': { type: 'string' },
  },
});
const browserType = { chromium, firefox, webkit }[values.browser];
assert(browserType, 'Unknown browser type');
const webRoot = path.resolve(import.meta.dirname, '../..');
const server = await createServer({
  root: webRoot,
  server: { host: '127.0.0.1', port: 0 },
});
await server.listen();
const address = server.httpServer.address();
assert(address && typeof address !== 'string');
const url = `http://127.0.0.1:${address.port}/tests/frame-table-layout/fixture.html`;
let browser;
try {
  browser = await browserType.launch({ executablePath: values['executable-path'], headless: true });
  if (values['screenshots-dir']) await fs.mkdir(values['screenshots-dir'], { recursive: true });
  for (const lang of ['en', 'zh', 'ja']) {
    for (const width of [720, 390, 320]) {
      const page = await browser.newPage({ viewport: { width, height: 720 } });
      await page.goto(`${url}?lang=${lang}`);
      await page.locator('.ft8-row').nth(2).waitFor();
      const expectedColumns = width < 550 ? 5 : 6;
      await page.waitForFunction(count => {
        const row = document.querySelector('.ft8-row');
        return row && getComputedStyle(row).gridTemplateColumns.split(' ').length === count;
      }, expectedColumns);
      await page.evaluate(() => document.fonts.ready);
      const result = await page.locator('.ft8-row').evaluateAll(rows => rows.map(row => {
        const r = row.getBoundingClientRect();
        const children = Array.from(row.children).filter(el => getComputedStyle(el).position !== 'absolute');
        const chipMetrics = Array.from(row.querySelectorAll('[data-slot="chip"]')).map(chip => {
          const box = chip.getBoundingClientRect(), label = chip.querySelector('[data-slot="chip-label"]');
          const content = label.getBoundingClientRect();
          const labelStyle = getComputedStyle(label), chipStyle = getComputedStyle(chip);
          const cell = chip.closest('.min-w-0.text-xs.font-mono')?.getBoundingClientRect() ?? r;
          return {
            containsLabel: content.top >= box.top - 1 && content.bottom <= box.bottom + 1,
            centered: Math.abs((content.top + content.bottom - box.top - box.bottom) / 2) <= 1
              && chipStyle.alignItems === 'center' && chipStyle.justifyContent === 'center',
            symmetricPadding: labelStyle.paddingTop === labelStyle.paddingBottom,
            horizontalFit: box.left >= cell.left - 1 && box.right <= cell.right + 1,
            wrapped: content.height > parseFloat(getComputedStyle(label).lineHeight) + 1,
            text: label.textContent,
          };
        });
        const centers = children.map(el => {
          const rect = el.getBoundingClientRect();
          return Math.abs((rect.top + rect.bottom - r.top - r.bottom) / 2);
        });
        // Grid cells used to stretch to the row height even when their *text* was
        // top-aligned. Check the actual range of the UTC, dB and frequency cells too.
        const textCenters = children.slice(0, children.length === 5 ? 3 : 4).flatMap(el => {
          if (!el.textContent?.trim()) return [];
          const range = document.createRange();
          range.selectNodeContents(el);
          const rect = range.getBoundingClientRect();
          return [Math.abs((rect.top + rect.bottom - r.top - r.bottom) / 2)];
        });
        return {
          height: r.height, centers, textCenters, chipMetrics,
          overflow: row.scrollWidth > row.clientWidth + 1,
        };
      }));
      assert.equal(result.length, 3, 'Expected all three fixture rows');
      for (const [index, row] of result.entries()) {
        assert(row.centers.every(delta => delta <= 1), `${lang} ${width}px row ${index}: cell center mismatch ${row.centers}`);
        assert(row.textCenters.every(delta => delta <= 1.5), `${lang} ${width}px row ${index}: text center mismatch ${row.textCenters}`);
        assert(!row.overflow, `${lang} ${width}px row ${index}: horizontal overflow`);
        for (const chip of row.chipMetrics) {
          assert(chip.containsLabel && chip.horizontalFit && chip.centered && chip.symmetricPadding, `${lang} ${width}px: clipped or overflowing badge "${chip.text}"`);
        }
      }
      if (width < 550) {
        assert(result[1].height > result[0].height, `${lang} ${width}px: long row did not grow`);
        assert(result[1].chipMetrics.some(chip => chip.wrapped), `${lang} ${width}px: long translated badge did not wrap`);
      }
      if (values['screenshots-dir']) {
        await page.screenshot({ path: path.join(values['screenshots-dir'], `${lang}-${width}.png`) });
      }
      console.log(`${values.browser} ${lang} ${width}px: PASS (row heights ${result.map(row => row.height).join(', ')})`);
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
