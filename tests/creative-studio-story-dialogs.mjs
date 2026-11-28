// Firefox test of the story dialogs: planning request, art review, images, manuscript with exports, and the export files of the card.
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702        # a fresh instance
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-story-dialogs.mjs
//
// A real production runs on the isolated instance (its fixture model and image service answer).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { firefox, expect } = require('playwright/test');
const base = process.env.CREATIVE_STUDIO_TEST_URL?.replace(/\/+$/, '');
const shots = process.env.CREATIVE_STUDIO_TEST_OUTPUT;
assert(base, 'Set CREATIVE_STUDIO_TEST_URL to an isolated Creative Studio instance');
if (shots) await mkdir(shots, { recursive: true });
const axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const browser = await firefox.launch();
const errors = [];
let passed = 0;
const check = async (name, run) => { await run(); passed += 1; console.log('✓ ' + name); };
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
page.on('pageerror', error => errors.push(error.message));
const dialog = page.locator('#details');
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); };
const audit = async (label, scope = '#details') => {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(selector => globalThis.axe.run(document.querySelector(selector), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }), scope);
  assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], label);
  const overflow = await dialog.evaluate(node => node.scrollWidth - node.clientWidth);
  assert.ok(overflow <= 1, `${label}: horizontal overflow ${overflow}px`);
};

const project = await (await page.request.post(base + '/api/projects', { data: { name: 'Story dialogs ' + Date.now(), kind: 'story', lang: 'en' } })).json();
const session = await (await page.request.post(base + '/api/sessions', { data: { title: 'Story dialogs', project_id: project.id } })).json();
await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
await page.getByRole('button', { name: 'Story-Planung', exact: true }).click();

await check('1 the planning request fills the dialog: wide text field, language and chapters side by side, a hint, the word range folded', async () => {
  const form = await dialog.locator('#dialog-form').boundingBox();
  const brief = await dialog.getByLabel('Was soll die Geschichte erzählen?').boundingBox();
  assert.ok(brief.width > form.width * 0.9, `the brief uses the form width (${Math.round(brief.width)} of ${Math.round(form.width)})`);
  const language = await dialog.getByLabel('Sprache', { exact: true }).boundingBox(), chapters = await dialog.getByLabel('Kapitel', { exact: true }).boundingBox();
  assert.ok(Math.abs(language.y - chapters.y) < 4 && chapters.x > language.x + language.width - 1, 'language and chapters share a row');
  await expect(dialog.locator('.propose-hint')).toContainText('Figuren, Ort und Konflikt');
  await expect(dialog.getByLabel('Mindestens', { exact: true })).toBeHidden();
  await shot('story-propose');
  await audit('propose');
});

await dialog.getByLabel('Was soll die Geschichte erzählen?').fill('Mara and Nera find a lost key and recover a record.');
await dialog.getByLabel('Sprache', { exact: true }).selectOption('en');
await dialog.getByLabel('Kapitel', { exact: true }).fill('1');
await dialog.getByText('Wortzahl pro Kapitel').click();
await dialog.getByLabel('Mindestens', { exact: true }).fill('38');
await dialog.getByLabel('Höchstens', { exact: true }).fill('60');
await dialog.getByRole('button', { name: 'Planung erstellen' }).click();
await page.getByRole('button', { name: 'Planung öffnen' }).click({ timeout: 20_000 });
await expect(dialog.locator('.plan')).toBeVisible();
await dialog.getByRole('button', { name: 'Planung freigeben' }).click();
await dialog.getByRole('button', { name: 'Geschichte vollständig erstellen' }).click();
await expect(page.getByText('Produktion abgeschlossen', { exact: true })).toBeVisible({ timeout: 40_000 });
const card = page.locator('[data-kind="production-job"]', { has: page.locator('.production-view') }).last();   // the planning card sits above it

await page.getByRole('button', { name: 'Illustrationen prüfen' }).click();

await check('2 the art review shows the pictures as a grid and keeps the approval in reach', async () => {
  await expect(dialog.locator('.art-tile')).toHaveCount(2);
  const box = await dialog.boundingBox(), tile = await dialog.locator('.art-tile').first().boundingBox();
  assert.ok(tile.width < box.width * 0.45, 'two pictures side by side, not one huge picture');
  await expect(dialog.locator('.bar-note')).toHaveText('2 Bilder zu prüfen');
  const bar = await dialog.locator('.sticky-actions').boundingBox();
  assert.ok(bar.y + bar.height <= box.y + box.height + 1, 'the approval sits inside the dialog');
  await expect(dialog.getByRole('button', { name: 'Neue Fassung für das Manuskript' })).toHaveCount(2);
  await expect(dialog.getByText('Titelbild', { exact: true })).toBeVisible();
  await shot('story-art-review');
  await audit('art review');
});

await dialog.getByRole('button', { name: 'Bildserie freigeben' }).click();
await expect(page.getByText('Produktion abgeschlossen', { exact: true })).toBeVisible({ timeout: 20_000 });

await check('3 once the art is approved the finished card lists the export files one by one, each checked, with its download', async () => {
  const strip = card.locator('.export-strip');
  await expect(strip.getByRole('heading', { name: 'Exportdateien' })).toBeVisible();
  await expect(strip.locator('li')).toHaveCount(3);
  for (const name of ['Markdown', 'MDX', 'ZIP']) {
    const row = strip.locator('li', { hasText: name });
    await expect(row.locator('.status-pill')).toContainText('Geprüft');
    const href = await row.getByRole('link', { name: name + ' herunterladen', exact: true }).getAttribute('href');
    assert.ok((await page.request.get(base + href)).ok(), name + ' download');
  }
  await shot('story-card-exports');
});

await check('4 the image overview is a tile grid with the cover first', async () => {
  await card.getByRole('button', { name: 'Bilder ansehen' }).click();
  await expect(dialog.locator('.art-tile')).toHaveCount(2);
  await expect(dialog.locator('.art-title').first()).toHaveText('Titelbild');
  await audit('images');
  await page.keyboard.press('Escape');
});

await check('5 the manuscript starts with its status and the exports, then reads in a narrow column with the chapters at the side', async () => {
  await card.getByRole('button', { name: 'Manuskript öffnen' }).click();
  await expect(dialog.locator('.ms-head .status-pill')).toContainText('Fertig');
  await expect(dialog.locator('.export-panel h3')).toContainText('3 von 3 verfügbar');
  for (const fmt of ['MD', 'MDX', 'ZIP']) {
    const href = await dialog.getByRole('link', { name: fmt + ' herunterladen', exact: true }).getAttribute('href');
    assert.ok((await page.request.get(base + href)).ok(), fmt);
  }
  const nav = dialog.getByRole('navigation', { name: 'Kapitelnavigation' });
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  const read = await dialog.locator('.ms-read').boundingBox(), box = await dialog.boundingBox(), navBox = await nav.boundingBox();
  assert.ok(read.width <= 46 * 16 + 2, `the reading column is narrow (${Math.round(read.width)} px)`);
  assert.ok(navBox.x + navBox.width <= read.x + 1, 'the chapter list sits beside the text');
  const picture = await dialog.locator('.ms-read img').first().boundingBox();
  assert.ok(picture.height <= 24 * 16 + 2, `the picture is no taller than 24rem (${Math.round(picture.height)} px)`);
  await shot('story-manuscript');
  await audit('manuscript');
});

await check('6 a partial manuscript offers no download for a file that does not exist', async () => {
  await page.keyboard.press('Escape');
  await page.route(new RegExp(`/api/production/${project.id}/manuscript$`), async route => {
    const response = await route.fetch();
    const doc = await response.json();
    doc.complete = false;
    delete doc.downloads;
    await route.fulfill({ response, json: doc });
  });
  await card.getByRole('button', { name: 'Manuskript öffnen' }).click();
  await expect(dialog.locator('.ms-head .status-pill')).toContainText('Teilabschluss');
  await expect(dialog.locator('.export-list .status-pill')).toHaveCount(3);
  await expect(dialog.locator('.export-list .status-pill').first()).toContainText('Noch nicht verfügbar');
  await expect(dialog.locator('.export-panel h3')).toContainText('0 von 3 verfügbar');
  assert.equal(await dialog.locator('.export-list a').count(), 0, 'no download link');
  await page.unroute(new RegExp(`/api/production/${project.id}/manuscript$`));
  await page.keyboard.press('Escape');
});

await check('7 axe finds no WCAG 2.2 AA violation in the story dialogs (light and dark, desktop and phone)', async () => {
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
    for (const [button, ready] of [['Manuskript öffnen', '.ms'], ['Bilder ansehen', '.art-grid'], ['Illustrationen prüfen', '.art-review']]) {
      const trigger = page.getByRole('button', { name: button });
      if (!await trigger.count()) continue;
      await trigger.first().click();
      await expect(dialog.locator(ready)).toBeVisible();
      await audit(`${button} ${colorScheme} ${viewport.width}`);
      await page.keyboard.press('Escape');
    }
  }
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
