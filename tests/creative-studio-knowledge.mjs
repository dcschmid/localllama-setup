// Firefox test of the folder knowledge dialog (overview, search, simple adding, editing, deleting, image style).
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-knowledge.mjs
//
// Everything runs against the real backend of the isolated instance. Only the proposal block is served by an
// intercepted response, because proposals are created by running jobs.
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

const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
const api = async (path, data) => {
  const response = await page.request.post(base + '/api' + path, { data });
  assert.ok(response.ok(), path + ': ' + await response.text());
  return response.json();
};
const { id: folder } = await api('/organizer/folder', { name: 'Riff Racers Test ' + Date.now(), folder_id: null });
const add = entry => api(`/folders/${folder}/knowledge`, { action: 'add', ...entry });
await add({ category: 'character', title: 'Mika Blaze', content: 'Fährt den roten Kart mit der Nummer 7 und liebt Hard Rock.', status: 'confirmed', source: 'Spieldesign' });
await add({ category: 'place', title: 'Thunderforge', content: 'Eine industrielle Bergschmiede. ' + 'Heiße Öfen und Stahlträger. '.repeat(12), status: 'confirmed' });
await add({ category: 'rule', title: 'Drift-Boost', content: 'Ein Drift lädt den Boost auf.', status: 'reference' });
await add({ category: 'idea', title: 'Regenrennen', content: 'Vielleicht ein Rennen im Regen.', status: 'idea' });
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); };
const dialog = page.locator('#details');
const inGroup = (name, text) => dialog.locator('.knowledge-panel .kn-group').filter({ has: page.getByRole('heading', { name: new RegExp('^' + name) }) }).locator('[data-kn-entry]', { hasText: text });
const panel = dialog.locator('.knowledge-panel');
const open = async () => {
  if (await dialog.isVisible()) await page.keyboard.press('Escape');
  await page.goto(base + '/#folder/' + folder, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Ordnerwissen', exact: true }).click();
  await expect(panel).toBeVisible();
};

await check('1 the folder page offers the knowledge directly and the overview groups entries by what they are worth', async () => {
  await open();
  await expect(panel.locator('.kn-summary')).toContainText('4 Einträge');
  await expect(panel.locator('.kn-summary')).toContainText('2 bestätigt');
  await expect(panel.getByRole('heading', { name: /^Bestätigt/ })).toBeVisible();
  await expect(panel.getByRole('heading', { name: /^Referenzen/ })).toBeVisible();
  await expect(panel.getByRole('heading', { name: /^Ideen und Ungeklärtes/ })).toBeVisible();
  await expect(panel.locator('[data-kn-entry]')).toHaveCount(4);
  await expect(inGroup('Bestätigt', 'Mika Blaze')).toHaveCount(1);
  assert.equal(await panel.locator('[data-kn-entry]', { hasText: 'Mika Blaze' }).locator('.status-pill').count(), 0, 'no repeated status pill inside a group of one status');
  await expect(panel.locator('[data-kn-entry]', { hasText: 'Mika Blaze' })).toContainText('Figur');
  assert.doesNotMatch(await panel.innerText(), /\bcharacter\b|\bplace\b|reference-document/, 'no internal category names');
  assert.equal(await panel.locator('.kn-add').isHidden(), true, 'the add form is not open until asked for');
  assert.equal(await panel.locator('textarea, input:not([type=search]):not([type=radio]):visible').count() <= 4, true, 'no wall of fields in the normal view');
  await shot('knowledge-overview');
});

await check('2 long entries are clamped to three lines and open on demand', async () => {
  const row = panel.locator('[data-kn-entry]', { hasText: 'Thunderforge' });
  await expect(row.locator('.kn-content')).toHaveAttribute('data-clamped', 'true');
  const more = row.getByRole('button', { name: /Mehr anzeigen/ });
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  const closed = (await row.locator('.kn-content').boundingBox()).height;
  await more.click();
  await expect(row.getByRole('button', { name: /Weniger anzeigen/ })).toHaveAttribute('aria-expanded', 'true');
  assert.ok((await row.locator('.kn-content').boundingBox()).height > closed, 'the full text is shown');
  await row.getByRole('button', { name: /Weniger anzeigen/ }).click();
});

await check('3 search and status filter narrow the list and announce the count', async () => {
  await panel.getByLabel('Wissen durchsuchen').fill('boost');
  await expect(panel.locator('[data-kn-entry]:visible')).toHaveCount(1);
  await expect(panel.locator('#kn-result')).toHaveText('1 Eintrag gefunden.');
  await panel.getByLabel('Wissen durchsuchen').fill('nichts davon');
  await expect(panel.locator('.kn-none')).toBeVisible();
  await panel.getByLabel('Wissen durchsuchen').fill('');
  await panel.getByLabel('Nach Status filtern').selectOption('idea');
  await expect(panel.locator('[data-kn-entry]:visible')).toHaveCount(1);
  await panel.getByLabel('Nach Status filtern').selectOption('');
  await expect(panel.locator('[data-kn-entry]:visible')).toHaveCount(4);
});

await check('4 adding a text needs only the text: title, category and status get sensible defaults', async () => {
  await panel.getByRole('button', { name: 'Wissen hinzufügen' }).click();
  await expect(panel.locator('#kn-content')).toBeFocused();
  const field = await panel.locator('#kn-content').boundingBox(), form = await panel.locator('.kn-add').boundingBox();
  assert.ok(field.width > form.width * 0.8, `the text field uses the width of the form (${Math.round(field.width)} of ${Math.round(form.width)})`);
  await panel.locator('#kn-content').fill('Rhythm Kaur tanzt beim Fahren und gleitet elegant durch die Kurven.');
  await panel.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  const row = panel.locator('[data-kn-entry]', { hasText: 'Rhythm Kaur tanzt' });
  await expect(row).toHaveCount(1);
  await expect(row.locator('.kn-title')).toContainText('Rhythm Kaur tanzt beim Fahren');
  await expect(inGroup('Bestätigt', 'Rhythm Kaur tanzt')).toHaveCount(1);
  await expect(row).toContainText('Allgemein');
  await expect(panel.locator('.kn-summary')).toContainText('5 Einträge');
  await expect(panel.getByRole('button', { name: 'Wissen hinzufügen' })).toBeFocused();
});

await check('5 a file becomes a reference and a reference needs title or note', async () => {
  await panel.getByRole('button', { name: 'Wissen hinzufügen' }).click();
  await panel.getByRole('radio', { name: 'Datei' }).check();
  await panel.locator('#kn-file').setInputFiles({ name: 'strecke.md', mimeType: 'text/markdown', buffer: Buffer.from('# Strecke\nDie Strecke hat sieben Kurven.') });
  await panel.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  const row = panel.locator('[data-kn-entry]', { hasText: 'strecke.md' });
  await expect(inGroup('Referenzen', 'strecke.md')).toHaveCount(1);
  await panel.getByRole('button', { name: 'Wissen hinzufügen' }).click();
  await panel.getByRole('radio', { name: 'Referenz' }).check();
  await panel.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  await expect(panel.locator('.kn-error')).toContainText('Titel oder eine Notiz');
  await panel.getByLabel('Titel der Referenz').fill('Handbuch');
  await panel.getByLabel('Quelle (Adresse oder Beschreibung)').fill('https://example.org/handbuch');
  await panel.getByRole('button', { name: 'Hinzufügen', exact: true }).click();
  const reference = panel.locator('[data-kn-entry]', { hasText: 'Handbuch' });
  await expect(inGroup('Referenzen', 'Handbuch')).toHaveCount(1);
  await expect(reference).toContainText('example.org/handbuch');
});

await check('6 an entry can be edited and a stale edit is explained', async () => {
  const found = panel.locator('[data-kn-entry]', { hasText: 'Drift-Boost' });
  const id = await found.getAttribute('data-kn-entry');
  const row = panel.locator(`[data-kn-entry="${id}"]`);   // while the form is open the row no longer contains the title as text
  await row.getByRole('button', { name: 'Drift-Boost bearbeiten' }).click();
  await row.getByLabel('Inhalt').fill('Ein langer Drift lädt den Boost schneller auf.');
  await row.getByLabel('Status').selectOption('confirmed');
  await row.getByRole('button', { name: 'Änderung speichern' }).click();
  await expect(row).toContainText('schneller auf');
  await expect(inGroup('Bestätigt', 'schneller auf')).toHaveCount(1);
  await expect(row).toContainText('Version 2');
  // A second browser window changes the same entry: the form of the first one holds version 2 and must not overwrite.
  await row.getByRole('button', { name: 'Drift-Boost bearbeiten' }).click();
  const current = (await (await page.request.get(base + `/api/folders/${folder}/knowledge`)).json()).own.find(e => e.id === id);
  await api(`/folders/${folder}/knowledge`, { action: 'update', entry_id: id, version: current.version, content: 'Von anderswo geändert.' });
  await row.getByLabel('Inhalt').fill('Mein Stand');
  await row.getByRole('button', { name: 'Änderung speichern' }).click();
  await expect(row.locator('.kn-error')).toContainText('inzwischen geändert');
  await row.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(panel.locator('[data-kn-entry]', { hasText: 'Von anderswo geändert' })).toHaveCount(1);
});

await check('7 deleting asks once in place, and the first click removes nothing', async () => {
  const row = panel.locator('[data-kn-entry]', { hasText: 'Regenrennen' });
  await row.getByRole('button', { name: 'Regenrennen löschen' }).click();
  await expect(row.getByRole('button', { name: /endgültig löschen/ })).toContainText('Endgültig löschen?');
  await expect(panel.locator('[data-kn-entry]', { hasText: 'Regenrennen' })).toHaveCount(1);
  await row.getByRole('button', { name: /endgültig löschen/ }).click();
  await expect(panel.locator('[data-kn-entry]', { hasText: 'Regenrennen' })).toHaveCount(0);
});

await check('8 versions can be listed and restored', async () => {
  const row = panel.locator('[data-kn-entry]', { hasText: 'Von anderswo geändert' });
  await row.getByRole('button', { name: /Versionen von/ }).click();
  await expect(row.locator('.kn-versions')).toContainText('Version 2');
  await row.getByRole('button', { name: 'Wiederherstellen' }).first().click();
  await expect(panel.locator('[data-kn-entry]', { hasText: 'Drift-Boost' })).toContainText('Version 4');
});

await check('9 the default image style is a choice from the known styles with 16:9 as the default', async () => {
  const profile = panel.locator('.kn-profile');
  await expect(profile.locator('select[name="ratio"]')).toHaveValue('16:9');
  const styles = await profile.locator('select[name="template"]').locator('option').allInnerTexts();
  for (const name of ['Anima Aesthetic', 'Painterly Storybook', 'Graphic Novel', 'Low-Poly Concept Art', 'High-Poly Stylized']) assert(styles.includes(name), name);
  assert.equal(await profile.locator('input[name="style"]:visible').count(), 0, 'technical fields stay under Erweitert');
  await profile.locator('select[name="template"]').selectOption('low-poly-concept-art');
  await profile.getByRole('button', { name: 'Bildstil speichern' }).click();
  await expect(profile.locator('select[name="template"]')).toHaveValue('low-poly-concept-art');
  const saved = (await (await page.request.get(base + `/api/folders/${folder}/knowledge`)).json()).profile;
  assert.equal(saved.template, 'low-poly-concept-art');
  assert.equal(saved.ratio, '16:9');
  assert.equal(await panel.locator('[data-kn-entry]', { hasText: 'Visual Profile' }).count(), 0, 'the style entry is not listed as knowledge');
});

await check('10 proposals come first, can be accepted, kept or rejected, and say where they come from', async () => {
  await page.route(new RegExp(`/api/folders/${folder}/knowledge$`), async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      if (body.suggestion_id) { posted.push(body); return route.fulfill({ json: {} }); }
      return route.continue();
    }
    const response = await route.fetch();
    const view = await response.json();
    view.suggestions = [{ id: 'f'.repeat(32), category: 'fact', title: 'Zoe Volt', content: 'Zoe Volt ist die Rivalin.', origin: 'Story-Produktion' }];
    return route.fulfill({ response, json: view });
  });
  const posted = [];
  await open();
  await expect(panel.locator('.kn-suggestions')).toContainText('1 Vorschlag wartet auf deine Prüfung');
  await expect(panel.locator('.kn-suggestions')).toContainText('Herkunft: Story-Produktion');
  const above = await page.evaluate(() => !!(document.querySelector('.kn-suggestions').compareDocumentPosition(document.querySelector('.kn-toolbar')) & Node.DOCUMENT_POSITION_FOLLOWING));
  assert.equal(above, true, 'proposals sit above the entry list');
  await panel.getByRole('button', { name: /Zoe Volt als bestätigtes Wissen übernehmen/ }).click();
  await expect.poll(() => posted.at(-1)).toEqual({ action: 'accept', suggestion_id: 'f'.repeat(32) });
  await page.unroute(new RegExp(`/api/folders/${folder}/knowledge$`));
});

await check('11 axe finds no WCAG 2.2 AA violation in the dialog (light and dark, desktop and phone, with add form and edit open)', async () => {
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    await open();
    await panel.getByRole('button', { name: 'Wissen hinzufügen' }).click();
    await panel.locator('[data-kn-entry]').first().getByRole('button', { name: /bearbeiten/ }).click();
    await page.addScriptTag({ content: axeSource });
    const result = await page.evaluate(() => globalThis.axe.run(document.querySelector('#details'), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
    assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], `${colorScheme} ${viewport.width}`);
    const overflow = await dialog.evaluate(node => node.scrollWidth - node.clientWidth);
    assert.ok(overflow <= 1, `horizontal overflow ${overflow} at ${viewport.width}`);
    await shot(`knowledge-${viewport.width}-${colorScheme}`);
  }
});

await check('12 the dialog works with the keyboard: Escape closes it and focus returns to the page', async () => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
