// Firefox test of the lists (chats, archive, trash, folder) and of the search.
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702        # a fresh instance
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-lists.mjs
//
// Everything is a real record of the isolated instance: chats, a folder, projects with documents, archived and trashed entries.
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
  const result = await page.evaluate(() => globalThis.axe.run(document.body, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
  assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], label);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, `${label}: horizontal overflow ${overflow}px`);
};
const call = async (path, data) => { const response = await (data === undefined ? page.request.get(base + '/api' + path) : page.request.post(base + '/api' + path, { data })); assert.ok(response.ok(), path + ' ' + await response.text()); return response.json(); };
const trash = async entries => { const preview = await call('/organizer/preview', { operation: 'trash', entries }); await call('/organizer/trash', { entries, token: preview.token }); };

// ---- records ---------------------------------------------------------------------------------------------------------------
const stamp = Date.now();
const folder = await call('/organizer/folder', { name: 'Testordner ' + stamp, folder_id: null });
const folderChat = await call('/sessions', { title: 'Liste Eins ' + stamp });
await call('/organizer/move', { entries: [{ kind: 'chat', id: folderChat.id }], folder_id: folder.id });
const twoChat = await call('/sessions', { title: 'Liste Zwei ' + stamp });
await call(`/sessions/${twoChat.id}/messages`, { role: 'user', content: 'Der Brückensprung ist riskant.' });
const htmlTitle = '<b>fett</b> Liste Drei ' + stamp;
await call('/sessions', { title: htmlTitle });
const archived = await call('/sessions', { title: 'Liste Archiv ' + stamp });
await call('/organizer/archive', { entries: [{ kind: 'chat', id: archived.id }] });
const emptyFolder = await call('/organizer/folder', { name: 'Leerer Ordner ' + stamp, folder_id: null });
const live = await call('/projects', { name: 'Lebend ' + stamp, kind: 'article', lang: 'de' });
await call('/documents', { project_id: live.id, title: 'Streckenplan ' + stamp, kind: 'doc', body: 'Der Brückensprung entscheidet das Rennen auf der Strecke.' });
const trashed = [];
for (let i = 1; i <= 9; i += 1) trashed.push(await call('/sessions', { title: `Altlast ${i} ${stamp}` }));
const dead = await call('/projects', { name: 'Tot ' + stamp, kind: 'story', lang: 'de' });
await call('/documents', { project_id: dead.id, title: 'Alter Entwurf ' + stamp, kind: 'doc', body: 'Gelöscht.' });
await trash([...trashed.map(chat => ({ kind: 'chat', id: chat.id })), { kind: 'project', id: dead.id }]);
const trashCount = async () => ((await call('/organizer/trash?summary=1')).entries).filter(entry => entry.kind !== 'project' || !entry.inherited).length;
const rows = () => page.locator('.org-row:not([hidden])');
const rowOf = name => page.locator('.org-row').filter({ hasText: name });

await check('1 the chat list has one toolbar row and each row names its kind, its folder and its date', async () => {
  await page.goto(base + '/#chats', { waitUntil: 'networkidle' });
  const tops = await Promise.all(['#chat-query', 'button:has-text("Suchen")', '#chat-order', 'button:has-text("Chat anlegen")'].map(sel => page.locator(sel).first().boundingBox().then(box => Math.round(box.y))));
  assert.ok(Math.max(...tops) - Math.min(...tops) <= 4, 'search, sort and create share one row: ' + tops);
  const eins = rowOf('Liste Eins');
  await expect(eins.locator('.org-kind')).toHaveText('Chat');
  await expect(eins.locator('.org-place')).toHaveText('Testordner ' + stamp);
  await expect(eins).toContainText('Geändert');
  await expect(rowOf('Liste Zwei').locator('.org-place')).toHaveCount(0);
  await expect(page.locator('.org-row', { hasText: 'Liste Archiv' })).toHaveCount(0);
  await shot('lists-chats');
});

await check('2 searching the chats narrows the list, an empty result explains itself and can be reset', async () => {
  await page.locator('#chat-query').fill('Brückensprung');
  await page.keyboard.press('Enter');
  await expect(rows()).toHaveCount(1);
  await expect(rows().first()).toContainText('Liste Zwei');
  await page.locator('#chat-query').fill('gibtesnicht');
  await page.keyboard.press('Enter');
  await expect(page.locator('.org-empty-title')).toHaveText('Keine Chats gefunden');
  await expect(page.locator('.org-empty')).toContainText('„gibtesnicht“');
  await page.getByRole('button', { name: 'Suche zurücksetzen' }).click();
  await expect(page.locator('#chat-query')).toHaveValue('');
  await expect(page.locator('#chat-query')).toBeFocused();
  await expect(rowOf('Liste Eins')).toBeVisible();
});

await check('3 the archive explains itself, brings an entry back with one visible action and shows an empty state', async () => {
  await page.goto(base + '/#archive', { waitUntil: 'networkidle' });
  await expect(page.locator('.org-intro')).toContainText('bleiben aber vollständig erhalten');
  await expect(rowOf('Liste Archiv').locator('.org-meta')).toContainText('Archiviert');
  await page.getByRole('button', { name: 'Zurückholen: Liste Archiv ' + stamp }).click();
  await expect(page.locator('.org-empty-title')).toHaveText('Das Archiv ist leer');
  await page.goto(base + '/#chats', { waitUntil: 'networkidle' });
  await expect(rowOf('Liste Archiv')).toBeVisible();
  await call('/organizer/archive', { entries: [{ kind: 'chat', id: archived.id }] });
});

await check('4 the trash says what it keeps, offers a filter by text and by kind and shows how many entries match', async () => {
  await page.goto(base + '/#trash', { waitUntil: 'networkidle' });
  await expect(page.locator('.org-intro')).toContainText('bleiben hier, bis du sie endgültig löscht');
  const total = await trashCount();
  assert.ok(total >= 10, 'seeded: ' + total);
  await expect(page.locator('[data-org-count]')).toHaveText(`${total} Einträge`);
  await expect(page.getByRole('button', { name: /^Alle \d+$/ })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#org-filter-query').fill('Altlast 3');
  await expect(rows()).toHaveCount(1);
  await expect(page.locator('[data-org-count]')).toHaveText(`1 von ${total}`);
  await expect(page.locator('[data-org-live]')).toHaveText('1 Eintrag gefunden.');
  await page.locator('#org-filter-query').fill('zzz');
  await expect(page.locator('.org-none')).toBeVisible();
  await page.locator('#org-filter-query').fill('');
  await page.getByRole('button', { name: /^Chat \d+$/ }).click();
  await expect(page.getByRole('button', { name: /^Chat \d+$/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.org-row:not([hidden])[data-org-kind="document"]')).toHaveCount(0);
  await expect(rows()).toHaveCount(9);
  await page.getByRole('button', { name: /^Alle \d+$/ }).click();
  await shot('lists-trash');
});

await check('5 restoring is one visible action per row, named for its entry', async () => {
  const before = await trashCount();
  await page.getByRole('button', { name: 'Wiederherstellen: Altlast 1 ' + stamp, exact: true }).click();
  await expect(rowOf('Altlast 1 ' + stamp)).toHaveCount(0);
  assert.equal(await trashCount(), before - 1);
  await page.goto(base + '/#chats', { waitUntil: 'networkidle' });
  await expect(rowOf('Altlast 1 ' + stamp)).toBeVisible();
  await trash([{ kind: 'chat', id: trashed[0].id }]);
});

await check('6 a selection turns the top bar into its actions, never includes hidden entries and can be cleared', async () => {
  await page.goto(base + '/#trash', { waitUntil: 'networkidle' });
  const bulk = page.locator('#organizer-bulk');
  await expect(bulk).toBeHidden();
  await page.getByRole('checkbox', { name: 'Altlast 2 ' + stamp + ' auswählen' }).check();
  await page.getByRole('checkbox', { name: 'Altlast 3 ' + stamp + ' auswählen' }).check();
  await expect(bulk).toContainText('2 Einträge ausgewählt');
  await expect(bulk.getByRole('button', { name: 'Wiederherstellen' })).toBeVisible();
  await expect(bulk.getByRole('button', { name: 'Endgültig löschen' })).toBeVisible();
  await page.locator('#org-filter-query').fill('Altlast 3');
  await expect(bulk).toContainText('1 Eintrag ausgewählt');
  await expect(page.locator(`[data-organizer-select="chat/${trashed[1].id}"]`)).not.toBeChecked();   // hidden, so no longer selected
  await page.locator('#org-filter-query').fill('Altlast');
  await page.getByRole('checkbox', { name: 'Alle auswählen' }).check();
  await expect(bulk).toContainText('9 Einträge ausgewählt');
  await page.locator('#org-filter-query').fill('Altlast 4');
  await expect(bulk).toContainText('1 Eintrag ausgewählt');
  await shot('lists-trash-selected');
  await bulk.getByRole('button', { name: 'Auswahl aufheben' }).click();
  await expect(bulk).toBeHidden();
  await expect(page.getByRole('checkbox', { name: 'Alle auswählen' })).toBeFocused();
  await page.locator('#org-filter-query').fill('');
});

await check('7 the bar with the actions stays at the top of the window and never covers the control that has the focus', async () => {
  await page.setViewportSize({ width: 1280, height: 520 });
  await page.goto(base + '/#trash', { waitUntil: 'networkidle' });
  await page.getByRole('checkbox', { name: 'Altlast 5 ' + stamp + ' auswählen' }).check();
  const bar = page.locator('.org-bar');
  await expect(page.locator('#organizer-bulk')).toBeVisible();
  const boxes = page.locator('.org-row:not([hidden]) input[type="checkbox"]');
  await boxes.last().scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const sticky = await bar.boundingBox();
  assert.ok(sticky.y <= 1 && sticky.y >= -1, 'the bar sticks to the top of the window while the list is scrolled: ' + sticky.y);
  await boxes.nth(2).focus();
  const focus = await boxes.nth(2).boundingBox();
  const covering = await bar.boundingBox();
  assert.ok(focus.y >= covering.y + covering.height - 1, `the focused checkbox (${focus.y}) is not behind the bar (ends ${covering.y + covering.height})`);
  await page.locator('#organizer-bulk').getByRole('button', { name: 'Auswahl aufheben' }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
});

await check('8 deleting for good asks first and names what is lost; emptying the trash asks, too', async () => {
  const before = await trashCount();
  await page.goto(base + '/#trash', { waitUntil: 'networkidle' });
  await page.getByRole('checkbox', { name: 'Altlast 6 ' + stamp + ' auswählen' }).check();
  await page.locator('#organizer-bulk').getByRole('button', { name: 'Endgültig löschen' }).click();
  await expect(dialog).toContainText('Endgültig löschen?');
  await expect(dialog).toContainText('Altlast 6 ' + stamp);
  await expect(dialog).toContainText('1 betroffene Einträge');
  await expect(dialog).toContainText('nicht wiederhergestellt');
  await dialog.getByRole('button', { name: 'Endgültig löschen' }).click();
  await expect(rowOf('Altlast 6 ' + stamp)).toHaveCount(0);
  assert.equal(await trashCount(), before - 1);
  await page.getByRole('button', { name: 'Papierkorb leeren' }).click();
  await expect(dialog).toContainText('Papierkorb leeren?');
  await page.keyboard.press('Escape');
  assert.equal(await trashCount(), before - 1, 'cancelling leaves the trash alone');
});

await check('9 a folder lists its content in the same style and an empty folder says so', async () => {
  await page.goto(base + '/#folder/' + folder.id, { waitUntil: 'networkidle' });
  const eins = rowOf('Liste Eins');
  await expect(eins.locator('.org-kind')).toHaveText('Chat');
  await expect(eins.locator('.org-place')).toHaveCount(0);
  await page.goto(base + '/#folder/' + emptyFolder.id, { waitUntil: 'networkidle' });
  await expect(page.locator('.org-empty-title')).toHaveText('Dieser Ordner ist leer');
  await expect(page.getByRole('button', { name: 'Ordnerwissen' })).toBeVisible();
});

await check('10 the search starts with an explanation of what it covers', async () => {
  await page.goto(base + '/#search', { waitUntil: 'networkidle' });
  await expect(page.locator('.org-empty-title')).toHaveText('Wonach suchst du?');
  await expect(page.locator('#search-results')).toContainText('Archivierte und gelöschte Inhalte werden nicht durchsucht');
  const [input, button] = await Promise.all([page.locator('#search-query').boundingBox(), page.getByRole('button', { name: 'Suchen' }).boundingBox()]);
  assert.ok(Math.abs(input.y - button.y) <= 4, 'field and button share a row');
});

await check('11 results are counted, grouped and marked, and say when the hit is inside the messages', async () => {
  await page.locator('#search-query').fill('Brückensprung');
  await page.keyboard.press('Enter');
  await expect(page.locator('.org-summary')).toContainText('2 Treffer für „Brückensprung“');
  await expect(page.locator('.org-summary')).toContainText('1 Chat · 1 Dokument');
  const chat = rowOf('Liste Zwei');
  await expect(chat.locator('.org-hit')).toHaveText('Treffer in den Nachrichten');
  const doc = rowOf('Streckenplan ' + stamp);
  await expect(doc.locator('.org-snippet mark')).toHaveText('Brückensprung');
  await expect(doc.locator('.org-kind')).not.toHaveText('');
  await doc.getByRole('button', { name: 'Streckenplan ' + stamp }).click();
  await expect(page.locator('#doc-title')).toHaveValue('Streckenplan ' + stamp);
  await page.goto(base + '/#search', { waitUntil: 'networkidle' });
  await page.locator('#search-query').fill('Liste');
  await page.keyboard.press('Enter');
  await expect(page.locator('.org-summary')).toContainText('Treffer für „Liste“');
  const marked = rowOf('Liste Eins').locator('mark');
  await expect(marked).toHaveText('Liste');
  await expect(rowOf('Liste Eins').locator('.org-hit')).toHaveCount(0);
  await shot('lists-search');
});

await check('12 markup in a title is shown as text, never run, and nothing archived or trashed is found', async () => {
  const results = page.locator('#search-results');
  await expect(results).toContainText('<b>fett</b> Liste Drei');
  assert.equal(await results.locator('b').count(), 0, 'the title is not interpreted as HTML');
  await expect(results).not.toContainText('Liste Archiv');
  await page.locator('#search-query').fill('Altlast');
  await page.keyboard.press('Enter');
  await expect(page.locator('.org-empty-title')).toHaveText('Keine Treffer');
  await expect(page.locator('.org-empty')).toContainText('„Altlast“');
});

await check('13 axe finds no WCAG 2.2 AA violation and nothing overflows (lists and search, light and dark, desktop and phone)', async () => {
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    for (const view of ['chats', 'archive', 'trash', 'folder/' + folder.id, 'folder/' + emptyFolder.id]) {
      await page.goto(base + '/#' + view, { waitUntil: 'networkidle' });
      if (view === 'trash') await page.getByRole('checkbox', { name: 'Altlast 7 ' + stamp + ' auswählen' }).check();
      await audit(`${view} ${colorScheme} ${viewport.width}`);
    }
    await page.goto(base + '/#search', { waitUntil: 'networkidle' });
    await page.locator('#search-query').fill('Liste');
    await page.keyboard.press('Enter');
    await expect(page.locator('.org-summary')).toBeVisible();
    await audit(`search ${colorScheme} ${viewport.width}`);
  }
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
