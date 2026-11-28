// Firefox test of the chapter management dialogs of a story chat: Inhalte, chapter planning and the story bible.
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702        # a fresh instance
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-chapters-ui.mjs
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
const audit = async label => {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(() => globalThis.axe.run(document.querySelector('#details'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
  assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], label);
  const overflow = await dialog.evaluate(node => node.scrollWidth - node.clientWidth);
  assert.ok(overflow <= 1, `${label}: horizontal overflow ${overflow}px`);
};
const post = async (path, data) => { const response = await page.request.post(base + '/api' + path, { data }); assert.ok(response.ok(), path + ' ' + await response.text()); return response.json(); };

const project = await post('/projects', { name: 'Kapitel UI ' + Date.now(), kind: 'story', lang: 'de' });
const session = await post('/sessions', { title: 'Kapitel UI', project_id: project.id });
await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
const openContents = async () => { await page.getByRole('button', { name: 'Inhalte', exact: true }).click(); await expect(dialog.locator('.sc-actions')).toBeVisible(); };

await check('1 the contents dialog starts with what is there and offers the next steps as actions', async () => {
  await openContents();
  await expect(dialog.getByText('Noch keine Kapitel geplant.')).toBeVisible();
  for (const name of ['Story-Bibel', 'Kapitel planen', 'Kapitelübersicht erstellen']) await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Dokumente' })).toBeVisible();
  await shot('chapters-contents-empty');
  await audit('contents empty');
});

await check('2 planning a chapter fills the dialog with a large plan field, and the new chapter appears as a row with its status', async () => {
  await dialog.getByRole('button', { name: 'Kapitel planen', exact: true }).click();
  const form = await dialog.locator('#dialog-form').boundingBox();
  const plan = await dialog.getByLabel('Was soll in diesem Kapitel passieren?').boundingBox(), title = await dialog.getByLabel('Kapiteltitel').boundingBox();
  assert.ok(plan.width > form.width * 0.9 && title.width > form.width * 0.9, 'the fields use the form width');
  assert.ok(plan.height >= 100, `the plan field is large (${Math.round(plan.height)} px)`);
  await shot('chapters-plan');
  await audit('chapter plan');
  await dialog.getByLabel('Kapiteltitel').fill('Auftakt');
  await dialog.getByLabel('Was soll in diesem Kapitel passieren?').fill('Mara findet im Schreibtisch einen alten Schlüssel.');
  await dialog.getByRole('button', { name: 'Plan speichern' }).click();
  await expect(dialog).toBeHidden();
  await openContents();
  const row = dialog.locator('.sc-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('1. Auftakt');
  await expect(row.locator('.chip').first()).toHaveText('Geplant');
  await expect(row).toContainText('0 Wörter');
  assert.equal(await row.locator('.plan-no').getAttribute('aria-hidden'), 'true');
  await expect(dialog.getByRole('progressbar', { name: 'Freigegebene Kapitel: 0 von 1' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Nächstes Kapitel schreiben' })).toBeVisible();
  await shot('chapters-contents');
  await audit('contents with a chapter');
});

await check('3 the story bible is a wide form with sections, labelled rows and a bar that keeps saving in reach', async () => {
  await dialog.getByRole('button', { name: 'Story-Bibel', exact: true }).click();
  await expect(dialog.locator('.form-with-bar')).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Grundeinstellungen' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Figuren, Welt und Erzählung' })).toBeVisible();
  const box = await dialog.boundingBox(), field = await dialog.getByLabel('Figuren', { exact: true }).boundingBox(), bar = await dialog.locator('.form-bar').boundingBox();
  assert.ok(field.width > box.width * 0.5, `the long fields are wide (${Math.round(field.width)} of ${Math.round(box.width)})`);
  assert.ok(bar.y + bar.height <= box.y + box.height + 1, 'the bar sits inside the dialog');
  await shot('chapters-bible');
  await audit('story bible');
});

await check('4 saving the story bible stores exactly what was typed and shows it again', async () => {
  await dialog.getByLabel('Figuren', { exact: true }).fill('Mara, 34, Archivarin. Nera, ihre jüngere Schwester.');
  await dialog.getByLabel('Weltregeln').fill('Die Stadt liegt im ewigen Nebel.');
  await dialog.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(dialog).toBeHidden();
  const info = await (await page.request.get(base + `/api/stories/${project.id}`)).json();
  assert.equal(info.bible.characters, 'Mara, 34, Archivarin. Nera, ihre jüngere Schwester.');
  assert.equal(info.bible.world, 'Die Stadt liegt im ewigen Nebel.');
  await openContents();
  await dialog.getByRole('button', { name: 'Story-Bibel', exact: true }).click();
  await expect(dialog.getByLabel('Figuren', { exact: true })).toHaveValue('Mara, 34, Archivarin. Nera, ihre jüngere Schwester.');
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toBeHidden();
});

await check('5 axe finds no WCAG 2.2 AA violation in these dialogs (light and dark, desktop and phone)', async () => {
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
    await openContents();
    await audit(`contents ${colorScheme} ${viewport.width}`);
    for (const name of ['Story-Bibel', 'Kapitel planen']) {
      await dialog.getByRole('button', { name, exact: true }).click();
      await expect(dialog.locator('#dialog-form')).toBeVisible();
      await audit(`${name} ${colorScheme} ${viewport.width}`);
      await page.keyboard.press('Escape');
      await openContents();
    }
    await page.keyboard.press('Escape');
  }
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
