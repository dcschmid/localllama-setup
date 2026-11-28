// Firefox test of the chat: markdown (tables, code, quotes, links, images), message actions, the state of a streaming answer,
// stop and error, the composer hints.
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702        # a fresh instance
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-chat-ui.mjs
//
// Messages are real records of the isolated instance. The model is not available there, so the answer stream of one request is served
// by an intercepted response (a delay first, then the frames of a real stream), and the stored answer is added to the message list.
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
await context.addInitScript(() => { window.__copied = []; Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.__copied.push(text); } }, configurable: true }); });
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); };
const audit = async label => {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(() => globalThis.axe.run({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
  assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], label);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, `${label}: horizontal overflow ${overflow}px`);
};
const post = async (path, data) => { const response = await page.request.post(base + '/api' + path, { data }); assert.ok(response.ok(), path + ' ' + await response.text()); return response.json(); };

const session = await post('/sessions', { title: 'Chat UI ' + Date.now() });
const IMAGE = 'c'.repeat(32);
const markdownAnswer = `## Vorschlag

Thunderforge hat **drei Abschnitte**, siehe [Regeln](https://example.org/regeln) und [lokal](javascript:alert(1)).

> Faustregel: zwei Abkürzungen pro Strecke.

| Abschnitt | Länge | Besonderheit |
| --- | ---: | --- |
| Halle | 420 m | Funkenregen |
| Brücke | 310 m | Blitzschlag-Sprung, rutschiger Asphalt und eine sehr lange Beschreibung, die nicht in eine schmale Spalte passt |

\`\`\`json
{ "track": "thunderforge", "laps": 3 }
\`\`\`

Die Variable \`drift_boost\` lädt sich beim Driften auf.`;
await post(`/sessions/${session.id}/messages`, { role: 'user', content: 'Mach einen Vorschlag mit Tabelle.' });
await post(`/sessions/${session.id}/messages`, { role: 'assistant', content: markdownAnswer, meta: { model: 'research' } });
await post(`/sessions/${session.id}/messages`, { role: 'assistant', content: `Ein Bild: ![Kart](/api/images/files/${IMAGE})`, meta: {} });
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
await page.route('**/api/images/**', route => route.fulfill({ body: pixel, contentType: 'image/png', status: 200 }));
await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
const answer = page.locator('.message.assistant').first();

await check('1 a table is a real table in a scrolling region that can be reached by keyboard, and long cells do not squeeze the layout', async () => {
  const region = answer.locator('.table-scroll');
  await expect(region).toHaveAttribute('role', 'region');
  await expect(region).toHaveAttribute('tabindex', '0');
  assert.match(await region.getAttribute('aria-label'), /Tabelle mit 3 Spalten/);
  await expect(region.locator('thead th')).toHaveCount(3);
  await expect(region.locator('tbody tr')).toHaveCount(2);
  assert.equal(await region.locator('th[align="right"], td[align="right"]').count() > 0, true, 'the right aligned column keeps its alignment');
  const box = await region.boundingBox(), column = await answer.locator('.message-content').boundingBox();
  assert.ok(box.width <= column.width + 1, 'the table never grows wider than the column');
  await shot('chat-table');
});

await check('2 code sits in a block with its language and a copy button that copies exactly the code', async () => {
  const block = answer.locator('.code-block');
  await expect(block.locator('.code-lang')).toHaveText('json');
  await block.getByRole('button', { name: 'Code kopieren' }).click();
  assert.equal(await page.evaluate(() => window.__copied.at(-1)), '{ "track": "thunderforge", "laps": 3 }\n');
  await expect(block.getByRole('button', { name: 'Kopiert' })).toBeVisible();
  await expect(page.locator('#announcement')).toContainText('Code in die Zwischenablage kopiert');
  assert.equal(await block.locator('pre').getAttribute('tabindex'), '0', 'long lines can be scrolled with the keyboard');
  await expect(answer.locator('p code', { hasText: 'drift_boost' })).toBeVisible();
});

await check('3 quotes, external links and unsafe links read as they should', async () => {
  await expect(answer.locator('blockquote')).toContainText('Faustregel');
  const link = answer.getByRole('link', { name: /Regeln/ });
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.match(await link.getAttribute('rel'), /noopener/);
  assert.match(await link.getAttribute('class'), /external/);
  assert.equal(await answer.getByText('lokal', { exact: true }).evaluate(node => node.closest('a')?.getAttribute('href') ?? null), null, 'a javascript: address is no link');
});

await check('4 a stored picture in a message opens the preview', async () => {
  const picture = page.locator('.message.assistant').nth(1).getByRole('button', { name: /Bild vergrößern/ });
  await expect(picture).toBeVisible();
  assert.equal(await picture.getAttribute('data-action'), 'preview-image');
});

await check('5 every message with text can be copied, and the actions are reachable by keyboard', async () => {
  const user = page.locator('.message.user').first();
  await user.hover();
  await user.getByRole('button', { name: 'Kopieren: Deine Nachricht' }).click();
  assert.equal(await page.evaluate(() => window.__copied.at(-1)), 'Mach einen Vorschlag mit Tabelle.');
  await answer.getByRole('button', { name: 'Kopieren: Antwort' }).focus();
  await expect(answer.getByRole('button', { name: 'Kopieren: Antwort' })).toHaveCSS('opacity', '1');
  await answer.getByRole('button', { name: 'Kopieren: Antwort' }).press('Enter');
  assert.ok((await page.evaluate(() => window.__copied.at(-1))).startsWith('Vorschlag\n\nThunderforge hat drei Abschnitte'), 'the answer is copied as readable text, not as markup');
  await answer.getByRole('button', { name: 'Weitere Kopieroptionen: Antwort' }).click();
  await page.getByRole('menuitem', { name: 'Als Markdown kopieren' }).click();
  assert.ok((await page.evaluate(() => window.__copied.at(-1))).startsWith('## Vorschlag'), 'the Markdown source through the menu');
  assert.equal(await page.locator('.message.assistant').nth(1).getByRole('button', { name: /Kopieren/ }).count(), 1);
});

await check('6 a user message can be taken back into the input, an answer can be saved as a document', async () => {
  await page.locator('.message.user').first().getByRole('button', { name: /In die Eingabe übernehmen/ }).click();
  await expect(page.locator('#prompt')).toHaveValue('Mach einen Vorschlag mit Tabelle.');
  await expect(page.locator('#prompt')).toBeFocused();
  await answer.getByRole('button', { name: 'Als Dokument speichern: Antwort' }).click();
  await expect(page.locator('#doc-title')).toHaveValue('Vorschlag', { timeout: 15000 });
  const docs = await (await page.request.get(base + '/api/projects')).json();
  const withDoc = [];
  for (const project of docs) { const full = await (await page.request.get(base + `/api/projects/${project.id}`)).json(); withDoc.push(...full.documents); }
  const saved = withDoc.find(doc => doc.title === 'Vorschlag');
  assert.ok(saved, 'a document titled like the first heading exists');
  const full = await (await page.request.get(base + `/api/documents/${saved.id}`)).json();
  assert.ok(full.body.includes('| Abschnitt | Länge |'), 'the document holds the full Markdown');
  await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
});

// ---- streaming ---------------------------------------------------------------------------------------------------------------
const frame = text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';
const streamBody = frame('Die Strecke hat ') + frame('**drei** Abschnitte:\n\n- Halle\n- Brücke\n- Kathedrale\n') + 'data: ' + JSON.stringify({ choices: [{ finish_reason: 'stop', delta: {} }] }) + '\n\ndata: [DONE]\n\n';
let release, released = false;
const gate = new Promise(resolve => { release = resolve; });

await check('7 while the model has not answered yet the state says so, with the elapsed time, the stop button and no tokens announced', async () => {
  await page.route('**/api/chat', async route => { await gate; await route.fulfill({ status: 200, contentType: 'text/event-stream', body: streamBody }); });
  await page.route(new RegExp(`/api/sessions/${session.id}/messages$`), async route => {
    const response = await route.fetch();
    const list = await response.json();
    if (released) list.push({ id: 'z'.repeat(32), role: 'assistant', content: 'Die Strecke hat **drei** Abschnitte:\n\n- Halle\n- Brücke\n- Kathedrale\n', meta: { model: 'research' } });
    await route.fulfill({ response, json: list });
  });
  await page.locator('#prompt').fill('Fasse die Strecke zusammen.');
  await page.keyboard.press('Enter');
  const status = page.locator('.stream-status');
  await expect(status).toContainText('Das Modell verarbeitet deine Anfrage');
  await expect(status).toHaveAttribute('data-phase', 'waiting');
  await expect(page.locator('.message.streaming')).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('[data-stream-clock]')).toHaveText(/^\d+ s$/);
  await expect(page.getByRole('button', { name: 'Antwort stoppen' })).toBeVisible();
  await expect(page.locator('#composer-hint')).toContainText('Mit „Stopp“ brichst du sie ab');
  await expect(page.locator('#announcement')).toHaveText('Antwort wird erzeugt.');
  await shot('chat-waiting');
});

await check('8 when text arrives it is drawn as Markdown and the answer ends as a normal message with actions', async () => {
  released = true;
  release();
  await expect(page.locator('.message.streaming')).toHaveCount(0, { timeout: 15000 });
  const last = page.locator('.message.assistant').last();
  await expect(last.locator('ul li')).toHaveCount(3);
  await expect(last.locator('strong')).toHaveText('drei');
  await expect(last.getByRole('button', { name: 'Kopieren: Antwort' })).toBeAttached();
  await expect(page.getByRole('button', { name: 'Nachricht senden' })).toBeVisible();
  await expect(page.locator('#composer-hint')).toContainText('Enter sendet');
});

await check('9 stopping ends the answer without an error and the composer is usable again', async () => {
  await page.unroute('**/api/chat');
  await page.route('**/api/chat', async route => { await new Promise(resolve => setTimeout(resolve, 20_000)).catch(() => {}); await route.abort().catch(() => {}); });
  await page.locator('#prompt').fill('Noch eine Frage.');
  await page.keyboard.press('Enter');
  await expect(page.locator('.stream-status')).toBeVisible();
  await page.getByRole('button', { name: 'Antwort stoppen' }).click();
  await expect(page.locator('.message.streaming')).toHaveCount(0);
  await expect(page.locator('#view-status')).toContainText('Antwort gestoppt');
  await expect(page.getByRole('button', { name: 'Nachricht senden' })).toBeVisible();
  await page.unroute('**/api/chat');
});

await check('10 a failed request keeps the typed text and explains what happened', async () => {
  await page.route('**/api/chat', route => route.fulfill({ status: 502, json: { error: 'router_unreachable' } }));
  await page.locator('#prompt').fill('Wie lang ist die Strecke?');
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-status')).toContainText('nicht erreichbar');
  await expect(page.locator('#prompt')).toHaveValue('Wie lang ist die Strecke?');
  await expect(page.locator('.message.streaming')).toHaveCount(0);
  await page.unroute('**/api/chat');
  await page.locator('#prompt').fill('');
});

await check('11 the composer says how to send and warns before the limit', async () => {
  await expect(page.locator('#composer-hint')).toContainText('Umschalt+Enter beginnt eine neue Zeile');
  await expect(page.locator('#composer-count')).toBeHidden();
  await page.locator('#prompt').fill('x'.repeat(10000));
  await expect(page.locator('#composer-count')).toContainText('10.000 von 12.000 Zeichen');
  await page.locator('#prompt').fill('');
  await expect(page.locator('#composer-count')).toBeHidden();
});

await check('12 axe finds no WCAG 2.2 AA violation in the chat (light and dark, desktop and phone)', async () => {
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    await page.goto(base + '/#chat/' + session.id, { waitUntil: 'networkidle' });
    await expect(page.locator('.table-scroll').first()).toBeVisible();
    await audit(`chat ${colorScheme} ${viewport.width}`);
  }
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
