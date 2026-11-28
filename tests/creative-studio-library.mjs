// Firefox test of the library (documents grouped by chat, gallery, image dialog) and of the research sources.
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702        # a fresh instance
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-library.mjs
//
// Documents, chats and projects are real records of the isolated instance. The image archive and one research job are served by
// intercepted responses in the shape of the real ones, because the isolated instance has no image archive and no research service.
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
const audit = async (label, scope = 'body') => {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(selector => globalThis.axe.run(document.querySelector(selector), { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }), scope);
  assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], label);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, `${label}: horizontal overflow ${overflow}px`);
};
const post = async (path, data) => { const response = await page.request.post(base + '/api' + path, { data }); assert.ok(response.ok(), path + ' ' + await response.text()); return response.json(); };

// ---- records ---------------------------------------------------------------------------------------------------------------
const stamp = Date.now();
const alpha = await post('/projects', { name: 'Alpha ' + stamp, kind: 'story', lang: 'de' });
const beta = await post('/projects', { name: 'Beta ' + stamp, kind: 'article', lang: 'de' });
const alphaChat = await post('/sessions', { title: 'Chat Alpha ' + stamp, project_id: alpha.id });
const betaChat = await post('/sessions', { title: 'Chat Beta ' + stamp, project_id: beta.id });
await post('/documents', { project_id: alpha.id, title: 'Alpha Kapitel ' + stamp, kind: 'chapter', body: 'Text eins.' });
await post('/documents', { project_id: alpha.id, title: 'Alpha Notizen ' + stamp, kind: 'doc', body: 'Notizen.' });
await post('/documents', { project_id: beta.id, title: 'Beta Artikel ' + stamp, kind: 'article', body: 'Artikeltext.' });

await check('1 the documents are grouped by chat, the chat heading links to the chat, each row names its kind and date', async () => {
  await page.goto(base + '/#library', { waitUntil: 'networkidle' });
  const group = name => page.locator('.lib-group').filter({ has: page.getByRole('heading', { name: new RegExp('^' + name) }) });
  const alphaGroup = group('Chat Alpha ' + stamp);
  await expect(alphaGroup.locator('[data-lib-item]')).toHaveCount(2);
  assert.equal(await alphaGroup.getByRole('link', { name: 'Chat Alpha ' + stamp }).getAttribute('href'), '#chat/' + alphaChat.id);
  await expect(group('Chat Beta ' + stamp).locator('[data-lib-item]')).toHaveCount(1);
  const row = page.locator('.lib-row', { hasText: 'Beta Artikel ' + stamp });
  await expect(row.locator('.lib-meta')).toContainText('Artikel');
  assert.match(await row.locator('.lib-meta').innerText(), /\d{2}\.\d{2}\.\d{4}/, 'a date');
  assert.equal(await row.locator('[data-organizer-drag]').count(), 1, 'rows can still be dragged into folders');
  await expect(page.locator('[data-lib-count]').first()).toContainText(/\d+ Dokumente/);
  await shot('library-docs');
});

await check('2 search and kind filter narrow the list, count the result and announce it', async () => {
  // Other data may exist in the instance: every search below includes this run's stamp (it is part of the chat titles).
  await page.getByLabel('Dokumente durchsuchen').fill('beta ' + stamp);
  await expect(page.locator('.lib-row:visible', { hasText: 'Beta Artikel ' + stamp })).toHaveCount(1);
  assert.equal(await page.locator('.lib-row:visible', { hasText: 'Alpha ' }).count(), 0);
  await expect(page.locator('#lib-result')).toHaveText('1 Eintrag gefunden.');
  await expect(page.locator('.lib-group:visible')).toHaveCount(1);
  await page.getByLabel('Dokumente durchsuchen').fill('gibt es nicht');
  await expect(page.locator('.lib-none')).toBeVisible();
  await page.getByLabel('Dokumente durchsuchen').fill(String(stamp));
  await page.getByLabel('Nach Art filtern').selectOption('chapter');
  await expect(page.locator('.lib-row:visible')).toHaveCount(1);
  await expect(page.locator('.lib-row:visible')).toContainText('Alpha Kapitel ' + stamp);
  await page.getByLabel('Nach Art filtern').selectOption('');
  await page.getByLabel('Dokumente durchsuchen').fill('');
  await expect(page.locator('.lib-row:visible').first()).toBeVisible();
});

await check('3 a row opens its menu and its document', async () => {
  await page.locator('.lib-row', { hasText: 'Beta Artikel ' + stamp }).getByRole('button', { name: /Aktionen/ }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Umbenennen' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.lib-row', { hasText: 'Beta Artikel ' + stamp }).getByRole('button', { name: 'Beta Artikel ' + stamp, exact: true }).click();
  await expect(page).toHaveURL(/#chat\/|#document\//);
  await page.goto(base + '/#library', { waitUntil: 'networkidle' });
});

// ---- gallery with intercepted archive ---------------------------------------------------------------------------------------
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const item = (n, over = {}) => ({ id: String(n).padStart(32, 'a'), created: Date.now() / 1000 - n * 3600, favorite: n === 1, seconds: 97.7, license: 'Apache-2.0',
  request: { prompt: `single image, single scene, late-1990s low-poly 3D video game artwork, bold colors. Main subject: Mika Blaze driving her Iron Beat kart ${n}. A dynamic wide view has one clear action.`,
    model: 'moss', size: '1024x576', seed: 1000 + n, steps: 50, cfg_scale: 3, sampler: 'euler', negative_prompt: 'blurry, low quality' },
  visual_profile: n === 2 ? { id: alpha.id, name: 'Low-Poly Concept Art', version: 1, ratio: '16:9', model: 'moss', recipe: 'lowpoly-retro', palette: 'warm', license: 'Apache-2.0', license_url: 'https://example.org/license' } : null, ...over });
const first = Array.from({ length: 7 }, (_, i) => item(i + 1)), second = [item(8, { request: { prompt: 'Ein Foto vom Schlagzeug im Scheinwerferlicht, sehr dunkel.', model: 'anima', size: '1024x1024' } })];
await page.route('**/api/images/files/*', route => route.fulfill({ body: pixel, contentType: 'image/png' }));
await page.route(/\/api\/images\/gallery\?/, route => { const offset = Number(new URL(route.request().url()).searchParams.get('offset') ?? 0); route.fulfill({ json: offset === 0 ? { images: first, next_offset: 7 } : { images: second, next_offset: null } }); });
await page.route(/\/api\/images\/gallery\/[a-f0-9]{32}/, route => { const id = route.request().url().match(/gallery\/([a-f0-9]{32})/)[1]; route.fulfill({ json: [...first, ...second].find(i => i.id === id) }); });

await check('4 the gallery shows a caption from the subject of the prompt, the model and format, a favourite mark and more on request', async () => {
  await page.goto(base + '/#library/images', { waitUntil: 'networkidle' });
  await expect(page.locator('.gal-tile')).toHaveCount(7);
  const tile = page.locator('.gal-tile').first();
  await expect(tile.locator('.gal-title')).toContainText('Mika Blaze driving her Iron Beat kart 1');
  assert.doesNotMatch(await tile.locator('.gal-title').innerText(), /single image|late-1990s/, 'no prompt boilerplate in the caption');
  await expect(tile.locator('.gal-meta')).toContainText('MOSS · 1024 × 576');
  await expect(tile.getByRole('img', { name: 'Favorit' })).toBeVisible();
  const box = await tile.locator('.gal-frame').boundingBox();
  assert.ok(Math.abs(box.width / box.height - 4 / 3) < 0.03, 'a steady 4:3 frame');
  await expect(page.locator('[data-lib-count]')).toContainText('7 Bilder geladen');
  await page.getByRole('button', { name: 'Weitere Bilder laden' }).click();
  await expect(page.locator('.gal-tile')).toHaveCount(8);
  await expect(page.getByRole('button', { name: 'Weitere Bilder laden' })).toHaveCount(0);
  await shot('library-gallery');
});

await check('5 the gallery search filters the loaded images and says so when nothing matches', async () => {
  await page.getByLabel('Bilder durchsuchen').fill('schlagzeug');
  await expect(page.locator('.gal-tile:visible')).toHaveCount(1);
  await page.getByLabel('Bilder durchsuchen').fill('nichts davon');
  await expect(page.locator('.lib-none')).toContainText('keines zur Suche');
  await page.getByLabel('Bilder durchsuchen').fill('');
  await expect(page.locator('.gal-tile:visible')).toHaveCount(8);
});

await check('6 the image dialog shows the picture, what it is made of and what can be done with it, grouped', async () => {
  await page.locator('.gal-tile').nth(1).getByRole('button', { name: /Bild vergrößern/ }).click();
  await expect(dialog.getByRole('heading', { name: 'Bildvorschau' })).toBeVisible();
  await expect(dialog.locator('.imgd-title')).toContainText('Mika Blaze driving her Iron Beat kart 2');
  const facts = dialog.locator('.imgd-facts');
  await expect(facts).toContainText('MOSS');
  await expect(facts).toContainText('1024 × 576');
  await expect(facts).toContainText('Low-Poly Concept Art · Version 1');
  await expect(facts).toContainText('Seed 1002 · 50 Schritte · CFG 3 · euler');
  await expect(facts.getByRole('link', { name: 'Apache-2.0' })).toHaveAttribute('href', 'https://example.org/license');
  const download = dialog.getByRole('link', { name: 'Bild herunterladen' });
  assert.match(await download.getAttribute('href'), /\/api\/images\/files\/[a-f0-9]{32}$/);
  const use = dialog.getByRole('group', { name: 'Weiterverwenden' }), again = dialog.getByRole('group', { name: 'Neu erzeugen' });
  await expect(use.getByRole('button', { name: 'Zum Chat hinzufügen' })).toBeVisible();
  await expect(use.getByRole('button', { name: 'In Dokument einfügen' })).toBeVisible();
  await expect(again.getByRole('button', { name: 'Erneut generieren' })).toBeVisible();
  await expect(again.getByRole('button', { name: 'Variante erstellen' })).toBeVisible();
  await dialog.getByText('Prompt', { exact: true }).click();
  await expect(dialog.locator('.imgd-prompt').first()).toContainText('Main subject');
  await expect(dialog.locator('.imgd-prompt').nth(1)).toContainText('blurry');
  const view = await dialog.locator('.imgd-view').boundingBox(), side = await dialog.locator('.imgd-side').boundingBox();
  assert.ok(side.x >= view.x + view.width - 1, 'the picture and its details sit side by side on a wide screen');
  await shot('library-image-dialog');
  await audit('image dialog', '#details');
});

await check('7 an image of a chat links to that chat and the dialog closes when it is followed', async () => {
  await expect(dialog.locator('.imgd-chat')).toContainText('Chat Alpha ' + stamp);
  await dialog.locator('.imgd-chat a').click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp('#chat/' + alphaChat.id));
});

// ---- research sources ------------------------------------------------------------------------------------------------------------
const jobId = 'e'.repeat(32);
await post(`/sessions/${betaChat.id}/messages`, { role: 'assistant', content: '', meta: { kind: 'research', job_id: jobId } });
await page.route(new RegExp(`/api/research/${jobId}$`), route => route.fulfill({ json: { id: jobId, status: 'running', result: {}, checkpoint: { stage: 'read', done_rounds: 1, rounds: 3, paused: false,
  sources: [{ url: 'https://www.example.org/geschichte/thunderforge', title: 'Die Geschichte der Strecke' }, { url: 'https://docs.example.net/a/b?c=1', title: '' }, { url: 'javascript:alert(1)', title: 'Unsicher' }],
  open: ['Wann wurde die Strecke eröffnet?', 'Wer hat sie entworfen?'] } } }));

await check('8 the sources of a research read as a numbered list with the site, the open questions are set apart, unsafe links stay text', async () => {
  await page.goto(base + '/#chat/' + betaChat.id, { waitUntil: 'networkidle' });
  const card = page.locator('.job-card[data-kind="research"]');
  const sources = card.locator('[data-job-detail="sources"]');
  await expect(sources.locator('summary')).toContainText('Quellen');
  await expect(sources.locator('summary .plan-count')).toHaveText('3');
  await sources.locator('summary').click();
  await expect(sources.locator('.src-item')).toHaveCount(3);
  await expect(sources.locator('.src-item').first()).toContainText('Die Geschichte der Strecke');
  await expect(sources.locator('.src-item').first().locator('.src-site')).toHaveText('example.org');
  assert.equal(await sources.locator('.src-item').first().getByRole('link').getAttribute('target'), '_blank');
  await expect(sources.locator('.src-item').nth(1)).toContainText('docs.example.net');
  assert.equal(await sources.locator('.src-item').nth(2).getByRole('link').count(), 0, 'a javascript: address is never a link');
  await expect(sources.locator('.src-open')).toContainText('Wann wurde die Strecke eröffnet?');
  await shot('research-sources');
  await audit('research card', '.job-card[data-kind="research"]');
});

await check('9 axe finds no WCAG 2.2 AA violation in the library views (light and dark, desktop and phone)', async () => {
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    for (const hash of ['#library', '#library/images', '#library/attachments']) {
      await page.goto(base + '/' + hash, { waitUntil: 'networkidle' });
      await page.waitForTimeout(300);
      await audit(`${hash} ${colorScheme} ${viewport.width}`, '#main');
    }
  }
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
