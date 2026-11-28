// Sweep over every main view: axe (WCAG 2.2 A/AA), horizontal overflow, console errors, in light and dark and at
// desktop, tablet and phone width. Reports every finding before it fails.
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-sweep.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { firefox } = require('playwright/test');
const base = process.env.CREATIVE_STUDIO_TEST_URL?.replace(/\/+$/, '');
const shots = process.env.CREATIVE_STUDIO_TEST_OUTPUT;
assert(base, 'Set CREATIVE_STUDIO_TEST_URL to an isolated Creative Studio instance');
if (shots) await mkdir(shots, { recursive: true });
const axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const sessions = await (await fetch(base + '/api/sessions')).json();
const folders = (await (await fetch(base + '/api/organizer/folders')).json()).filter?.(entry => entry.kind === 'folder') ?? [];
const routes = [['home', ''], ['library', '#library'], ['library-images', '#library/images'], ['library-attachments', '#library/attachments'], ['search', '#search'],
  ['settings', '#settings'], ['archive', '#archive'], ['trash', '#trash'], ['chats', '#chats'],
  ...sessions.slice(0, 2).map((s, i) => [`chat-${i + 1}`, '#chat/' + s.id]), ...folders.slice(0, 1).map(f => ['folder', '#folder/' + f.id])];
const views = [['desktop', { width: 1440, height: 900 }], ['tablet', { width: 820, height: 1100 }], ['phone', { width: 390, height: 844 }], ['zoom200', { width: 640, height: 450 }], ['reflow320', { width: 320, height: 568 }]];
const browser = await firefox.launch();
const findings = [];
let visited = 0;
for (const colorScheme of ['light', 'dark']) for (const [vname, viewport] of views) {
  if (colorScheme === 'dark' && (vname === 'zoom200' || vname === 'reflow320')) continue;
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  for (const [name, hash] of routes) {
    await page.goto(base + '/' + hash, { waitUntil: 'networkidle' });
    await page.waitForTimeout(250);
    await page.addScriptTag({ content: axeSource });
    const result = await page.evaluate(() => globalThis.axe.run({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
    for (const issue of result.violations) findings.push(`${name} ${vname} ${colorScheme}: axe ${issue.id} ${issue.nodes.slice(0, 2).map(n => n.target.join(' ')).join(' | ')}`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (overflow > 1) findings.push(`${name} ${vname} ${colorScheme}: horizontal overflow ${overflow}px`);
    // A story chat also has the plan dialog: check it the same way (it is the longest dialog of the studio).
    const planButton = page.getByRole('button', { name: 'Story-Planung', exact: true });
    if (name.startsWith('chat-') && await planButton.count()) {
      await planButton.click();
      await page.waitForSelector('#details .plan', { timeout: 15000 }).catch(() => findings.push(`${name} ${vname} ${colorScheme}: the plan dialog did not open`));
      if (await page.locator('#details .plan').count()) {
        await page.evaluate(src => { if (!globalThis.axe) { const s = document.createElement('script'); s.textContent = src; document.head.append(s); } }, axeSource);
        const plan = await page.evaluate(() => globalThis.axe.run(document.querySelector('#details'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
        for (const issue of plan.violations) findings.push(`${name} ${vname} ${colorScheme}: plan dialog axe ${issue.id} ${issue.nodes.slice(0, 2).map(n => n.target.join(' ')).join(' | ')}`);
        const wide = await page.evaluate(() => { const d = document.querySelector('#details'); return d.scrollWidth - d.clientWidth; });
        if (wide > 1) findings.push(`${name} ${vname} ${colorScheme}: plan dialog overflows horizontally by ${wide}px`);
        const bar = await page.evaluate(() => { const a = document.querySelector('#details .plan-actions'), d = document.querySelector('#details'); if (!a || !a.children.length) return true; const r = a.getBoundingClientRect(), b = d.getBoundingClientRect(); return r.bottom <= b.bottom + 1 && r.top >= b.top; });
        if (!bar) findings.push(`${name} ${vname} ${colorScheme}: the plan actions are not inside the visible dialog`);
        if (shots && colorScheme === 'light') await page.screenshot({ path: join(shots, `sweep-plan-${vname}.png`) });
      }
      await page.keyboard.press('Escape');
    }
    const ring = await page.evaluate(() => { const main = document.querySelector('#main'); main.focus(); const s = getComputedStyle(main); return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0; });
    if (ring) findings.push(`${name} ${vname} ${colorScheme}: the main region shows a focus ring after navigation`);
    if (shots && colorScheme === 'light') await page.screenshot({ path: join(shots, `sweep-${name}-${vname}.png`), fullPage: false });
    visited += 1;
  }
  if (errors.length) findings.push(`${vname} ${colorScheme}: page errors ${[...new Set(errors)].join('; ')}`);
  await context.close();
}
await browser.close();
console.log(`${visited} views checked (${routes.length} routes)`);
if (findings.length) { console.log(findings.join('\n')); process.exitCode = 1; } else console.log('no findings');
