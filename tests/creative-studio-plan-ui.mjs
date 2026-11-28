// Firefox test of the story plan dialog and the plan editor (structure, sticky actions, saving a new version, axe).
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702        # a fresh instance
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-plan-ui.mjs
//
// The plan is created through the real planning flow of the isolated instance (its fixture model answers).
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

const project = await (await page.request.post(base + '/api/projects', { data: { name: 'Plan UI ' + Date.now(), kind: 'story', lang: 'en' } })).json();
const session = await (await page.request.post(base + '/api/sessions', { data: { title: 'Plan UI', project_id: project.id } })).json();
await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
await page.getByRole('button', { name: 'Story-Planung', exact: true }).click();
await page.getByLabel('Was soll die Geschichte erzählen?').fill('Mara and Nera find a lost key and recover a record.');
await page.getByLabel('Sprache', { exact: true }).selectOption('en');
await page.getByLabel('Kapitel', { exact: true }).fill('1');   // the fixture model plans exactly one chapter
await page.getByText('Wortzahl pro Kapitel').click();
await page.getByLabel('Mindestens', { exact: true }).fill('38');
await page.getByLabel('Höchstens', { exact: true }).fill('60');
await page.getByRole('button', { name: 'Planung erstellen' }).click();
await page.getByRole('button', { name: 'Planung öffnen' }).click({ timeout: 20_000 });
await expect(dialog.locator('.plan')).toBeVisible();

const planInfo = async () => (await page.request.get(base + `/api/production/${project.id}`)).json();

await check('1 the plan opens as key facts, labelled rows and a chapter list, with the status as text and glyph', async () => {
  await expect(dialog.locator('.plan-chips .status-pill')).toContainText(/Entwurf|Freigegeben|In Prüfung/);
  await expect(dialog.locator('.plan-chips')).toContainText('1 Kapitel');
  await expect(dialog.getByRole('heading', { name: 'Eckdaten' })).toBeVisible();
  assert.ok(await dialog.locator('.plan-tiles > div').count() >= 3, 'key facts as tiles');
  assert.ok(await dialog.locator('.plan-rows > div').count() >= 3, 'labelled rows');
  await expect(dialog.locator('.plan-chapters > li')).toHaveCount(1);
  const first = dialog.locator('.plan-chapters > li').first();
  await expect(first).toContainText('Wörter');
  assert.equal(await first.locator('.plan-no').getAttribute('aria-hidden'), 'true');
  await expect(first.locator('summary')).toContainText('Kapitel 1');   // the number is also in the accessible name
  await shot('plan-view');
});

await check('2 a chapter opens on demand and its teaser makes room for the details', async () => {
  const first = dialog.locator('.plan-chapters > li').first();
  await first.locator('summary').click();
  assert.ok(await first.locator('.plan-rows > div').count() >= 3);
  await first.locator('summary').click();
});

await check('3 the title and the start or approve actions stay visible while the plan scrolls', async () => {
  const box = await dialog.boundingBox();
  await dialog.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const title = await dialog.locator('.dialog-top').boundingBox(), bar = await dialog.locator('.plan-actions').boundingBox();
  assert.ok(title.y >= box.y - 1 && title.y < box.y + 5, 'the title sits at the top');
  assert.ok(bar.y + bar.height <= box.y + box.height + 1, 'the actions sit inside the dialog');
  await expect(dialog.locator('.plan-actions').getByRole('button', { name: 'Planung freigeben' })).toBeVisible();
  await dialog.evaluate(node => { node.scrollTop = 0; });
});

await check('4 edit, check and style are at the top, not at the end of a long dialog', async () => {
  const tools = await dialog.locator('.plan-tools').boundingBox(), chapters = await dialog.locator('.plan-chapters').boundingBox();
  assert.ok(tools.y < chapters.y, 'the tools come before the chapter list');
  for (const name of ['Bildstil', 'Plan bearbeiten', 'Planung prüfen']) await expect(dialog.locator('.plan-tools').getByRole('button', { name })).toBeVisible();
});

await check('5 the editor uses the width of the dialog, groups fields like the view and keeps its actions in reach', async () => {
  await dialog.getByRole('button', { name: 'Plan bearbeiten' }).click();
  await expect(dialog.locator('.form-with-bar')).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Eckdaten' })).toBeVisible();
  const field = await dialog.locator('#plan-central_conflict, #plan-character_goals').first().boundingBox(), form = await dialog.locator('.form-with-bar').boundingBox();
  assert.ok(field.width > form.width * 0.55, `the long fields are wide (${Math.round(field.width)} of ${Math.round(form.width)})`);
  const bar = await dialog.locator('.form-bar').boundingBox(), box = await dialog.boundingBox();
  assert.ok(bar.x <= box.x + 1 && bar.x + bar.width >= box.x + box.width - 1, 'the action bar spans the dialog');
  await expect(dialog.getByRole('button', { name: 'Abbrechen' })).toBeVisible();
  await shot('plan-edit');
});

await check('6 cancelling changes nothing', async () => {
  const before = await planInfo();
  await dialog.locator('#plan-genre').fill('Geändert aber verworfen');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toBeHidden();
  assert.equal((await planInfo()).version, before.version);
});

await check('7 saving creates a new version with exactly the edited fields', async () => {
  const before = await planInfo();
  await page.getByRole('button', { name: 'Story-Planung', exact: true }).first().click();
  await expect(dialog.locator('.plan')).toBeVisible();
  await dialog.getByRole('button', { name: 'Plan bearbeiten' }).click();
  await dialog.locator('#plan-genre').fill('Cozy mystery');
  await dialog.locator('.plan-chapters > li').first().locator('summary').click();
  await dialog.locator('#minimum-1').fill('40');
  await dialog.locator('#maximum-1').fill('64');
  await dialog.locator('.plan-folds > details').first().locator('summary').click();     // Story-Bibel
  const bibleField = dialog.locator('[id^="bible-"]').first();
  await bibleField.fill('Eine Regel, die ich selbst eingetragen habe.');
  const bibleId = await bibleField.getAttribute('id');
  await dialog.getByRole('button', { name: 'Planversion speichern' }).click();
  await expect(dialog.locator('.plan')).toBeVisible();
  await expect(dialog.locator('.plan-chips')).toContainText(`Version ${before.version + 1}`);
  const after = await planInfo();
  assert.equal(after.version, before.version + 1);
  assert.equal(after.plan.genre, 'Cozy mystery');
  assert.equal(after.plan.chapters[0].minimum, 40);
  assert.equal(after.plan.chapters[0].maximum, 64);
  const key = bibleId.replace('bible-', '');
  if (!key.startsWith('record-')) assert.equal(after.plan.bible[key], 'Eine Regel, die ich selbst eingetragen habe.');
  assert.equal(after.plan.title, before.plan.title, 'untouched fields stay as they were');
  await expect(dialog.locator('.plan-tiles')).toContainText('Cozy mystery');
});

await check('8 the story bible and the other folds open as editable groups', async () => {
  await dialog.getByRole('button', { name: 'Plan bearbeiten' }).click();
  for (const name of ['Story-Bibel', 'Bildideen aus der Planung', 'Leitmotive']) {
    const fold = dialog.locator('.plan-fold', { has: page.locator('summary', { hasText: name }) });
    await fold.locator('summary').click();
    assert.ok(await fold.locator('textarea').count() >= 1, name);
  }
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
});

await check('9 axe finds no WCAG 2.2 AA violation in the plan and the editor (light and dark, desktop and phone)', async () => {
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: 'Story-Planung', exact: true }).first().click();
    await expect(dialog.locator('.plan')).toBeVisible();
    for (const step of ['view', 'edit']) {
      if (step === 'edit') { await dialog.getByRole('button', { name: 'Plan bearbeiten' }).click(); await expect(dialog.locator('.form-with-bar')).toBeVisible(); await dialog.locator('.plan-chapters summary').first().click(); }
      await page.addScriptTag({ content: axeSource });
      const result = await page.evaluate(() => globalThis.axe.run(document.querySelector('#details'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
      assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], `${step} ${colorScheme} ${viewport.width}`);
      const overflow = await dialog.evaluate(node => node.scrollWidth - node.clientWidth);
      assert.ok(overflow <= 1, `${step}: horizontal overflow ${overflow}px at ${viewport.width}`);
    }
    await page.keyboard.press('Escape');
  }
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
