// Firefox test of the model choice and the model comparison in the chat, against a real studio with a fake llama.cpp router.
//
//   python3 tests/creative-studio-models.py --serve-fixture 18760       # studio on 18760, router controls on 18761
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18760 node tests/creative-studio-models.mjs
//
// Optional: CREATIVE_STUDIO_TEST_OUTPUT=<dir> stores screenshots.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { firefox, expect } = require('playwright/test');
const base = process.env.CREATIVE_STUDIO_TEST_URL?.replace(/\/+$/, '');
const shots = process.env.CREATIVE_STUDIO_TEST_OUTPUT;
assert(base, 'Set CREATIVE_STUDIO_TEST_URL to an isolated Creative Studio instance (--serve-fixture)');
const control = `http://127.0.0.1:${Number(new URL(base).port) + 1}/__test/`;
if (shots) await mkdir(shots, { recursive: true });
const axeSource = await readFile(require.resolve('axe-core/axe.min.js'), 'utf8');
const errors = [];
let passed = 0;
const check = async (name, run) => { await run(); passed += 1; console.log('✓ ' + name); };

const browser = await firefox.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, 'models-' + name + '.png'), fullPage: false }); };
const api = async (method, path, data) => {
  const response = await page.request.fetch(base + '/api' + path, { method, data });
  assert.ok(response.ok(), `${method} ${path} ${response.status()} ${await response.text()}`);
  return response.json();
};
const audit = async label => {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(() => globalThis.axe.run({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
  assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], label);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, `${label}: horizontal overflow ${overflow}px`);
};
const fresh = async (path = '/') => {
  await page.goto('about:blank');
  await page.goto(base + path, { waitUntil: 'networkidle' });
  await expect(page.locator('#composer')).toBeVisible();
};
const send = async text => {
  await page.locator('#prompt').fill(text);
  await expect(page.locator('#prompt')).toHaveValue(text);
  await page.locator('#prompt').press('Enter');
};
const cardOf = () => page.locator('[data-kind="comparison"]').last();

await fresh();

await check('the composer offers the automatic choice and the five models, each by its display name', async () => {
  const select = page.locator('#chat-model');
  await expect(select).toBeVisible();
  const labels = await select.locator('option').allTextContents();
  assert.deepEqual(labels, ['Modell: automatisch', 'HauhauCS – Research & Planning', 'Gemory – Creative Writing', 'Vain – Character & Dialogue',
    'Vesper – Dark Fiction', 'Orion – Interactive Narrative']);
  assert.equal(await select.inputValue(), '');
  await shot('picker');
});

await check('a model chosen before the first message becomes the default of the new chat and answers it', async () => {
  await page.locator('#chat-model').selectOption('vain');
  await send('Write two sentences about rain.');
  await expect(page.locator('.message').last()).toContainText('vain wrote a short story', { timeout: 20000 });
  const sessions = await api('GET', '/sessions');
  const detail = await api('GET', '/sessions/' + sessions[0].id);
  assert.equal(detail.writer_model, 'vain');
  await expect(page.locator('#chat-model')).toHaveValue('vain');
});

await check('the choice survives a reload of the chat and can be set back to automatic without touching the history', async () => {
  const [session] = await api('GET', '/sessions');
  await fresh('/#chat/' + session.id);
  await expect(page.locator('#chat-model')).toHaveValue('vain');
  const before = (await api('GET', `/sessions/${session.id}/messages`)).length;
  await page.locator('#chat-model').selectOption('');
  await expect.poll(async () => (await api('GET', '/sessions/' + session.id)).writer_model).toBeNull();
  assert.equal((await api('GET', `/sessions/${session.id}/messages`)).length, before);
});

await check('the models dialog lists the register with checks and sets a favourite for new chats', async () => {
  await fresh();
  await page.getByRole('button', { name: 'Werkzeugoptionen' }).click();
  await page.getByRole('button', { name: 'Modelle', exact: true }).click();
  const dialog = page.locator('dialog[open] .mm');
  await expect(dialog.locator('.mm-model')).toHaveCount(5);
  await expect(dialog).toContainText('noch nicht geprüft');
  await expect(dialog).toContainText('262.144 Tokens Kontext eingestellt');
  await expect(dialog).toContainText('nicht als uncensored bestätigt');
  await expect(dialog).toContainText('gesperrt, bis die Lizenz geklärt ist');
  await audit('models dialog');
  await dialog.locator('.mm-model', { hasText: 'Orion' }).getByRole('button', { name: 'Als Standard für neue Chats' }).click();
  await expect(dialog.locator('.mm-model', { hasText: 'Orion' })).toContainText('Standard für neue Chats');
  assert.equal((await api('GET', '/models')).default, 'orion');
  await page.keyboard.press('Escape');
  await fresh();
  await expect(page.locator('#chat-model')).toHaveValue('orion');
  await page.locator('#chat-model').selectOption('');                           // "automatic" on purpose, before the chat exists
  await send('Say hello in one sentence.');
  await expect(page.locator('.message').last()).toContainText('wrote a short story', { timeout: 20000 });
  const [session] = await api('GET', '/sessions');
  assert.equal((await api('GET', '/sessions/' + session.id)).writer_model, null);
  await api('POST', '/models/default', { model_id: null });
});

await check('"Compare all five models using this story prompt" starts a comparison card and runs the models one after the other', async () => {
  await fresh();
  await send('Compare all five models using this story prompt: A lighthouse keeper finds a door in the sea.');
  const card = cardOf();
  await expect(card).toBeVisible({ timeout: 20000 });
  await expect(card).toContainText('Modellvergleich');
  await expect(card.locator('.mc-runs li')).toHaveCount(5);
  await expect(card).toContainText('Modellvergleich fertig', { timeout: 60000 });
  await expect(card.locator('.mc-state[data-state="completed"]')).toHaveCount(5);
  await shot('card');
});

await check('the dialog shows the unchanged original text, the facts and a table of measurements', async () => {
  await cardOf().getByRole('button', { name: 'Ergebnisse ansehen' }).click();
  const dialog = page.locator('dialog[open] .mc');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[data-original]')).toBeVisible();
  await expect(dialog.locator('table.mc-table tbody tr')).toHaveCount(5);
  await expect(dialog.locator('.mc-table')).toContainText('40,0');
  await dialog.locator('details', { hasText: 'Technische Angaben' }).locator('summary').click();
  await expect(dialog).toContainText('262.144 Tokens (bestätigt)');
  await expect(dialog).toContainText('Uncensored-Status');
  await expect(dialog).toContainText('Kommerzielle Freigabe');
  await shot('dialog');
  await audit('comparison dialog');
});

await check('a human rating is stored apart from the automatic measurements and survives a reload', async () => {
  const dialog = page.locator('dialog[open] .mc');
  await dialog.locator('[data-rating="pacing"]').selectOption('4');
  await dialog.getByRole('button', { name: 'Bewertung speichern' }).click();
  const [comparison] = (await api('GET', '/comparisons')).comparisons;
  await expect.poll(async () => (await api('GET', '/comparisons/' + comparison.id)).runs.some(r => r.scores.human.pacing?.score === 4)).toBe(true);
  const stored = await api('GET', '/comparisons/' + comparison.id);
  assert.ok(stored.runs.every(r => r.scores.auto.words));
  assert.ok(stored.runs.every(r => !('pacing' in r.scores.auto)));
  await page.keyboard.press('Escape');
});

await check('a human-writing audit is stored next to the original, which stays as it was', async () => {
  await cardOf().getByRole('button', { name: 'Ergebnisse ansehen' }).click();
  const dialog = page.locator('dialog[open] .mc');
  const original = await dialog.locator('[data-original]').innerText();
  await dialog.getByRole('button', { name: 'Human-Writing-Audit' }).click();
  await expect(dialog.locator('.mc-variant')).toHaveCount(1, { timeout: 20000 });
  assert.equal(await dialog.locator('[data-original]').innerText(), original);
  await expect(dialog.locator('.mc-variant summary')).toContainText('getrennt vom Original');
  await page.keyboard.press('Escape');
});

await check('a blind comparison shows letters only, no names or measurements, until the names are revealed', async () => {
  await fresh();
  await send('Vergleiche alle fünf Modelle mit Test A, blind');
  const card = cardOf();
  await expect(card).toContainText('Modellvergleich fertig', { timeout: 60000 });
  const text = await card.innerText();
  for (const name of ['HauhauCS', 'Gemory', 'Vain', 'Vesper', 'Orion']) assert.ok(!text.includes(name), name + ' leaked into the card');
  await expect(card).toContainText('Text A');
  await card.getByRole('button', { name: 'Ergebnisse ansehen' }).click();
  const dialog = page.locator('dialog[open] .mc');
  await expect(dialog).toContainText('Blindvergleich');
  const blind = await dialog.innerText();
  for (const name of ['HauhauCS', 'Gemory', 'Vain', 'Vesper', 'Orion', 'Tokens/s']) assert.ok(!blind.includes(name), name + ' leaked into the dialog');
  await audit('blind dialog');
  await dialog.getByRole('button', { name: 'Namen aufdecken' }).click();
  await expect(dialog).toContainText('HauhauCS');
  await expect(dialog.locator('table.mc-table')).toBeVisible();
  await shot('revealed');
  await page.keyboard.press('Escape');
});

await check('a model that breaks off is marked, the others stay, and the failed run can be repeated', async () => {
  await page.request.post(control + 'fail?alias=orion');
  await fresh();
  await send('Compare Gemory, Vain and Orion: Write one paragraph about a bell that rings under water.');
  const card = cardOf();
  await expect(card).toContainText('Modellvergleich teilweise fertig', { timeout: 60000 });
  await expect(card.locator('.mc-state[data-state="failed"]')).toHaveCount(1);
  await expect(card).toContainText('Das Modell hat mitten im Text abgebrochen');
  await expect(card.locator('.mc-state[data-state="completed"]')).toHaveCount(2);
  await page.request.post(control + 'reset');
  await card.getByRole('button', { name: 'Fehlgeschlagene wiederholen' }).click();
  await expect(card).toContainText('Modellvergleich fertig', { timeout: 60000 });
});

await check('while a comparison runs the chat says so instead of swapping the model under it', async () => {
  await page.request.post(control + 'delay?value=0.25');
  await fresh();
  await send('Compare Gemory and Vain: Write a long scene about a market at dawn.');
  await expect(cardOf()).toContainText('läuft', { timeout: 20000 });
  const refused = await page.request.post(base + '/api/chat', { data: { model: 'research', messages: [{ role: 'user', content: 'hello there' }] } });
  assert.equal(refused.status(), 409);
  await page.locator('[data-kind="comparison"]').last().getByRole('button', { name: 'Vergleich abbrechen' }).click();
  await expect(cardOf()).toContainText('abgebrochen', { timeout: 60000 });
  await page.request.post(control + 'reset');
});

await check('the page needs no horizontal scroll at phone width and has no console errors', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  await fresh();
  await audit('phone width');
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.deepEqual(errors, []);
});

await browser.close();
console.log(`${passed} checks passed`);
