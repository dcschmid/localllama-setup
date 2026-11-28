// Firefox test of editing sent messages (versions, running jobs) and of copying answers (text, Markdown, code, errors).
//
//   python3 tests/creative-studio-production.py --serve-fixture 18712        # a fresh instance
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18712 node tests/creative-studio-message-actions.mjs
//
// Messages, versions and jobs are real records of the isolated instance. The language model is not available there, so the answer of
// a plain chat request is played by an intercepted response that stores the messages exactly like the backend does (it passes on the
// X-Studio-Revises header of the request). Image jobs are real: the instance has a stand-in image service.
// The state of a running job is simulated by intercepting `GET /api/tasks/<id>`; nothing else about that job is touched.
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
const errors = [];
let passed = 0;
const check = async (name, run) => { await run(); passed += 1; console.log('✓ ' + name); };

// ---- clipboard: records what is written, and can refuse -----------------------------------------------------------------------
const clipboardMock = () => {
  window.__clip = { mode: 'ok', writes: [], fallback: [] };
  const read = async items => { const out = {}; for (const type of items[0].types) out[type] = await (await items[0].getType(type)).text(); return out; };
  const refuse = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
    writeText: async text => { if (window.__clip.mode !== 'ok') return refuse(); window.__clip.writes.push({ 'text/plain': text }); },
    write: async items => { if (window.__clip.mode !== 'ok') return refuse(); window.__clip.writes.push(await read(items)); },
  } });
  const exec = document.execCommand.bind(document);
  document.execCommand = command => {
    if (command !== 'copy') return exec(command);
    if (window.__clip.mode === 'denied') return false;
    window.__clip.fallback.push(document.activeElement?.value ?? '');
    return true;
  };
};

const browser = await firefox.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.addInitScript(clipboardMock);
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, 'actions-' + name + '.png') }); };
const api = async (method, path, data, headers) => {
  const response = await page.request.fetch(base + '/api' + path, { method, data, headers });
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

// A chat with stored messages: [role, text, meta?] ...
async function chatWith(list, title = 'Aktionen ' + Date.now() + Math.random().toString(36).slice(2, 6)) {
  const session = await api('POST', '/sessions', { title });
  const stored = [];
  for (const [role, content, meta] of list) stored.push(await api('POST', `/sessions/${session.id}/messages`, { role, content, meta: meta ?? {} }));
  return { id: session.id, messages: stored };
}
// A fresh load every time: a changed hash alone returns before the new chat is there, and a message typed meanwhile would start another chat.
const open = async id => {
  await page.goto('about:blank');
  await page.goto(base + '/#chat/' + id, { waitUntil: 'networkidle' });
  await expect(page.locator('.transcript')).toBeVisible();
  await expect(page.locator('.message').first()).toBeVisible();
};
const stored = id => api('GET', `/sessions/${id}/messages`);
const frame = text => 'data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n';

// The answer of a plain chat request: stored like the backend does, with the header of the request kept for the assertions.
const chatRequests = [];
async function fakeModel(answer = 'Das ist die **neue** Antwort.') {
  await page.route('**/api/chat', async route => {
    const request = route.request();
    const body = request.postDataJSON();
    const revises = request.headers()['x-studio-revises'];
    chatRequests.push({ revises, content: body.user_content });
    const headers = revises ? { 'X-Studio-Revises': revises } : undefined;
    await api('POST', `/sessions/${body.session_id}/messages`, { role: 'user', content: body.user_content, meta: { model: 'research' } }, headers);
    await api('POST', `/sessions/${body.session_id}/messages`, { role: 'assistant', content: answer, meta: { model: 'research' } });
    await route.fulfill({ status: 200, contentType: 'text/event-stream', body: frame(answer) + 'data: [DONE]\n\n' });
  });
}
// A complete task record, as /api/tasks/<id> delivers it, for the jobs whose state is simulated.
const taskRecord = fields => ({ service: 'x', title: 'Auftrag', raw_state: fields.status, step: { id: null, number: null, started_at: null }, next: null, progress: null,
  created_at: 1, started_at: 1, updated_at: 1, last_saved_at: 1, finished_at: null, last_heartbeat_at: null, last_progress_at: null, waiting: null,
  requires_user_action: false, action: null, error: null, retries: { automatic: 0, manual: 0 }, health: null, model: null, project_id: null, document_id: null,
  steps: [], facts: {}, ...fields });
const pencil = scope => scope.getByRole('button', { name: 'Bearbeiten: Deine Nachricht' });
const copied = () => page.evaluate(() => window.__clip.writes.at(-1));

const markdownAnswer = `# Vorschlag

Thunderforge hat **drei Abschnitte** und *eine* Regel, siehe [die Regeln](https://example.org/regeln).

- Halle
- Brücke
  - Seil
- Kathedrale

1. Start
2. Ziel

> Faustregel: zwei Abkürzungen pro Strecke.

| Abschnitt | Länge | Besonderheit |
| --- | ---: | --- |
| Halle | 420 m | Funkenregen |
| Brücke | 310 m | Blitzschlag |

\`\`\`json
{ "track": "thunderforge", "laps": 3 }
\`\`\`

Die Variable \`drift_boost\` lädt sich beim Driften auf.`;
const longPrompt = Array.from({ length: 26 }, (_, i) => i % 5 === 0 ? `## Abschnitt ${i / 5 + 1}\n` : i % 5 === 1 ? `- Punkt **${i}** mit \`code\` und einem sehr langen Satz, der den Umbruch des Feldes prüft` : `Zeile ${i}: Die Kartbahn führt über eine Brücke.`).join('\n');

// ================================================================================================================================
await check('1 a short message is edited in place: the field holds the text, the new version replaces it and is sent with the old one named', async () => {
  const chat = await chatWith([['user', 'Wie lang ist die Strecke?'], ['assistant', 'Etwa drei Kilometer.', { model: 'research' }]]);
  await fakeModel('Genau **3,2 km**.');
  await open(chat.id);
  const mine = page.locator('.message.user');
  await expect(mine.getByRole('button', { name: 'Bearbeiten: Deine Nachricht' })).toHaveAttribute('title', 'Bearbeiten');
  await pencil(mine).click();
  const field = page.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Wie lang ist die Strecke?');
  await expect(page.locator('.message.user.editing')).toHaveCount(1);
  await expect(page.locator('#announcement')).toContainText('Nachricht wird bearbeitet');
  await shot('edit-open');
  await field.fill('Wie lang ist die Strecke in Metern?');
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  await expect(page.locator('.message.user.editing')).toHaveCount(0);
  await expect(page.locator('.message.user')).toHaveCount(1);
  await expect(page.locator('.message.user .user-text')).toHaveText('Wie lang ist die Strecke in Metern?');
  await expect(page.locator('.message.assistant').last()).toContainText('Genau 3,2 km.');
  await expect(page.locator('.message.assistant')).toHaveCount(1, { timeout: 10000 });
  assert.deepEqual(chatRequests.at(-1), { revises: chat.messages[0].id, content: 'Wie lang ist die Strecke in Metern?' });
  await expect(page.locator('.version-count')).toHaveText('Fassung 2 von 2');
  await expect(page.locator('#prompt')).toHaveValue('');
});

await check('2 a long multi-line prompt keeps its Markdown and line breaks, the field grows with it, and the saved text is exact', async () => {
  const chat = await chatWith([['user', longPrompt], ['assistant', 'Ein Plan.', { model: 'research' }]]);
  await fakeModel('Plan aktualisiert.');
  await open(chat.id);
  await pencil(page.locator('.message.user')).click();
  const field = page.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  assert.equal(await field.inputValue(), longPrompt, 'text, Markdown and line breaks are taken over unchanged');
  const height = await field.evaluate(node => node.getBoundingClientRect().height);
  assert.ok(height > 200, 'a long prompt gets a tall field (' + height + 'px)');
  assert.ok(height <= 900 * 0.6 + 4, 'but never more than most of the screen (' + height + 'px)');
  assert.ok(await field.evaluate(node => node.scrollHeight > node.clientHeight), 'the rest scrolls inside the field');
  const short = await (async () => { await field.fill('kurz'); return field.evaluate(node => node.getBoundingClientRect().height); })();
  assert.ok(short < height, 'the field shrinks again with its text');
  const text = longPrompt + '\n\n### Neu\n\n1. Erstens\n2. Zweitens\n\n| a | b |\n| - | - |\n| 1 | 2 |';
  await field.fill(text);
  await field.press('Control+Enter');
  await expect(page.locator('.message.assistant').last()).toContainText('Plan aktualisiert.');
  const messages = await stored(chat.id);
  assert.equal(messages.find(m => m.meta.revision)?.content, text, 'the stored version is exactly what was typed');
  assert.equal(messages[0].content, longPrompt, 'the first version is unchanged');
});

await check('3 cancelling leaves everything as it was: nothing is stored, the focus returns, and changes are not lost by accident', async () => {
  const chat = await chatWith([['user', 'Erkläre die Regeln.'], ['assistant', 'Hier sind sie.', { model: 'research' }]]);
  await fakeModel();
  const before = chatRequests.length;
  await open(chat.id);
  const mine = page.locator('.message.user');
  await pencil(mine).click();
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(page.locator('.message-editor')).toHaveCount(0);
  await expect(pencil(mine)).toBeFocused();
  await expect(mine.locator('.user-text')).toHaveText('Erkläre die Regeln.');
  await pencil(mine).click();
  const field = page.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  await field.press('Escape');
  await expect(page.locator('.message-editor')).toHaveCount(0);
  await pencil(mine).click();
  await field.fill('Erkläre alle Regeln.');
  await field.press('Escape');
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toContainText('Deine Änderungen gehen verloren');
  await expect(page.getByRole('button', { name: 'Weiter bearbeiten' })).toBeFocused();
  await page.getByRole('button', { name: 'Weiter bearbeiten' }).click();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Erkläre alle Regeln.');
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await page.keyboard.press('Escape');
  await expect(field).toBeFocused();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await page.getByRole('button', { name: 'Änderungen verwerfen' }).click();
  await expect(page.locator('.message-editor')).toHaveCount(0);
  await expect(mine.locator('.user-text')).toHaveText('Erkläre die Regeln.');
  await expect(pencil(mine)).toBeFocused();
  assert.equal((await stored(chat.id)).length, 2, 'nothing was stored');
  assert.equal(chatRequests.length, before, 'nothing was sent');
});

await check('4 saving sends it once: a second click does nothing, the version is stored with its link to the first', async () => {
  const chat = await chatWith([['user', 'Nenne ein Beispiel.'], ['assistant', 'Ein Beispiel.', { model: 'research' }]]);
  await fakeModel('Noch ein Beispiel.');
  const before = chatRequests.length;
  await open(chat.id);
  await pencil(page.locator('.message.user')).click();
  const field = page.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  await field.fill('Nenne zwei Beispiele.');
  const send = page.getByRole('button', { name: 'Speichern und senden' });
  await send.dblclick();
  await expect(page.locator('.message.assistant').last()).toContainText('Noch ein Beispiel.');
  assert.equal(chatRequests.length - before, 1, 'one request');
  const messages = await stored(chat.id);
  assert.equal(messages.filter(m => m.role === 'user').length, 2);
  assert.deepEqual(messages.find(m => m.meta.revision).meta.revision, { group: chat.messages[0].id, n: 2, replaces: chat.messages[0].id });
  await field.waitFor({ state: 'detached' });
  await pencil(page.locator('.message.user')).click();
  await page.getByRole('textbox', { name: 'Nachricht bearbeiten' }).fill('Nenne drei Beispiele.');
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  await expect(page.locator('.version-count')).toHaveText('Fassung 3 von 3');
  await expect.poll(async () => (await stored(chat.id)).filter(m => m.meta.revision).map(m => m.meta.revision.n), { timeout: 10000 }).toEqual([2, 3]);
});

await check('5 the earlier version is still there: its text, its answer, and a way back to the current one', async () => {
  const chat = await chatWith([['user', 'Zeige die Strecke.'], ['assistant', 'Erste Antwort.', { model: 'research' }]]);
  await fakeModel('Zweite Antwort.');
  await open(chat.id);
  await pencil(page.locator('.message.user')).click();
  await page.getByRole('textbox', { name: 'Nachricht bearbeiten' }).fill('Zeige die ganze Strecke.');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.message.assistant').last()).toContainText('Zweite Antwort.');
  const mine = page.locator('.message.user');
  await page.mouse.move(0, 0);
  await expect(mine.locator('.version-switch')).toHaveCSS('opacity', '1');                     // the switch is there without hovering
  await expect(pencil(mine)).toHaveCSS('opacity', '0');                                         // the other actions wait for the pointer
  await mine.getByRole('button', { name: 'Frühere Fassung: Deine Nachricht' }).click();
  await expect(page.locator('.version-count')).toHaveText('Fassung 1 von 2');
  await expect(mine.locator('.user-text')).toHaveText('Zeige die Strecke.');
  await expect(mine.locator('h2')).toContainText('frühere Fassung');
  await expect(page.locator('.message.assistant').last()).toContainText('Erste Antwort.');
  await expect(page.locator('.message.assistant')).toHaveCount(1);
  await expect(pencil(mine)).toHaveCount(1);                                                    // an earlier version can start a new one (check 17)
  await expect(mine.getByRole('button', { name: 'Kopieren: Deine Nachricht' })).toBeVisible();
  await expect(mine.getByRole('button', { name: 'Frühere Fassung: Deine Nachricht' })).toBeDisabled();
  await shot('earlier-version');
  await page.getByRole('button', { name: 'Zur aktuellen Fassung' }).click();
  await expect(mine.locator('.user-text')).toHaveText('Zeige die ganze Strecke.');
  await expect(page.locator('.version-count')).toHaveText('Fassung 2 von 2');
  await expect(pencil(mine)).toBeVisible();
  const messages = await stored(chat.id);
  assert.deepEqual(messages.map(m => m.content), ['Zeige die Strecke.', 'Erste Antwort.', 'Zeige die ganze Strecke.', 'Zweite Antwort.']);
});

// ---- jobs ------------------------------------------------------------------------------------------------------------------
const tasksOf = id => api('GET', '/tasks/' + id);
const jobCards = () => page.locator('.job-card');
let imageChat;
await check('6 an edited prompt starts a new job of its own; the job of the first version stays, with its results', async () => {
  imageChat = await api('POST', '/sessions', { title: 'Bildauftrag ' + Date.now() });
  await page.goto('about:blank');
  await page.goto(base + '/#chat/' + imageChat.id, { waitUntil: 'networkidle' });
  await expect(page.locator('#chat-title')).toContainText('Bildauftrag');
  await page.locator('#prompt').fill('Erstelle ein Bild von einem roten Kart.');
  await page.keyboard.press('Enter');
  await expect(jobCards()).toHaveCount(1, { timeout: 15000 });
  const first = (await stored(imageChat.id)).find(m => m.meta.job_id).meta.job_id;
  await expect.poll(async () => (await tasksOf(first)).status, { timeout: 30000 }).toMatch(/completed|failed|cancelled/);
  const before = await tasksOf(first);
  await pencil(page.locator('.message.user')).click();
  await page.getByRole('textbox', { name: 'Nachricht bearbeiten' }).fill('Erstelle ein Bild von einem blauen Kart.');
  await expect(page.locator('.edit-hint')).toContainText('Bestehende Aufträge, Texte und Bilder bleiben erhalten');
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  await expect(page.locator('.message-editor')).toHaveCount(0, { timeout: 15000 });
  await expect(jobCards()).toHaveCount(1);
  const messages = await stored(imageChat.id);
  const jobs = messages.filter(m => m.meta.job_id).map(m => m.meta.job_id);
  assert.equal(jobs.length, 2);
  assert.notEqual(jobs[0], jobs[1], 'a new job, not the old one');
  assert.equal(jobs[0], first);
  assert.equal(await page.locator('.job-card').getAttribute('data-job'), jobs[1], 'the current version shows the new job');
  assert.deepEqual(await tasksOf(first), before, 'the first job was not touched');
  await page.getByRole('button', { name: 'Frühere Fassung: Deine Nachricht' }).click();
  await expect(page.locator('.job-card')).toHaveAttribute('data-job', first);
  await expect(page.locator('.message.user .user-text')).toHaveText('Erstelle ein Bild von einem roten Kart.');
  await shot('earlier-job');
});

await check('7 a running job is never changed: the reader decides, nothing is cancelled, and "keep" sends nothing', async () => {
  const chat = await chatWith([['user', 'Recherchiere die Geschichte der Kartbahn.'],
    ['assistant', 'Deep Research', { kind: 'research', job_id: 'a'.repeat(32) }], ['user', 'Und die Kosten?'], ['assistant', 'Etwa 5 Millionen.', { model: 'research' }]]);
  await fakeModel('Neu.');
  const task = (type, status, id = 'a'.repeat(32)) => taskRecord({ id, type, title: 'Recherche', status, session_id: chat.id });
  let state = task('research', 'running');
  await page.route('**/api/tasks/' + 'a'.repeat(32), route => route.fulfill({ json: state }));
  await page.route('**/api/tasks', route => route.fulfill({ json: { server_time: Date.now() / 1000, tasks: [state], summary: { active: 1, running: 1, waiting: 0, paused: 0, attention: 0, failed: 0 } } }));
  await page.route('**/api/tasks/events', route => route.abort());
  await page.route('**/api/research/' + 'a'.repeat(32), route => route.fulfill({ json: { id: 'a'.repeat(32), status: 'running', checkpoint: { stage: 'search', rounds: 3, done_rounds: 1, sources: [], open: [] }, result: null } }));
  const calls = [];
  await page.route(/\/api\/research\/a{32}\/(pause|cancel|resume)$/, route => { calls.push(route.request().url().split('/').pop()); return route.fulfill({ json: { ok: true } }); });
  await open(chat.id);
  const first = page.locator('.message.user').first();
  const before = chatRequests.length;
  // keep: the dialog explains, nothing is sent, the text stays
  await pencil(first).click();
  const field = page.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  await field.fill('Fasse die Geschichte der Kartbahn kurz zusammen.');
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  const dialog = page.getByRole('dialog', { name: 'Was passiert mit dem laufenden Auftrag?' });
  await expect(dialog).toContainText('Recherche');
  await expect(dialog).toContainText('Nichts wird abgebrochen oder gelöscht');
  await expect(dialog.getByRole('button')).toHaveCount(4, { timeout: 5000 });          // 3 choices and the close button
  await shot('job-decision');
  await dialog.getByRole('button', { name: /Nicht senden, Auftrag unverändert weiterführen/ }).click();
  await expect(dialog).toBeHidden();
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('Fasse die Geschichte der Kartbahn kurz zusammen.');
  assert.equal(chatRequests.length, before, 'nothing sent');
  assert.equal((await stored(chat.id)).length, 4, 'nothing stored');
  // leaving the dialog with Escape is the same as keep
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  assert.equal((await stored(chat.id)).length, 4);
  // pause and send: the job is paused through its own endpoint (never cancelled) and the new version is sent
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  await dialog.getByRole('button', { name: /Auftrag pausieren, neue Fassung starten/ }).click();
  await expect(page.locator('.message-editor')).toHaveCount(0, { timeout: 15000 });
  assert.deepEqual(calls, ['pause'], 'paused, not cancelled');
  assert.equal(chatRequests.length, before + 1);
  assert.equal((await stored(chat.id)).filter(m => m.meta.revision).length, 1);
  // the job of the earlier version is announced on the current one and can be reached
  await expect(page.locator('[data-version-note]')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-version-note]')).toHaveText('Ein Auftrag der früheren Fassung ist noch offen.');
  state = taskRecord({ ...state, status: 'completed', finished_at: 2 });          // when the job ends the note goes
  await expect(page.locator('[data-version-note]')).toBeHidden({ timeout: 15000 });
  await page.unroute('**/api/tasks/' + 'a'.repeat(32));
  await page.unroute('**/api/tasks');
  await page.unroute('**/api/tasks/events');
  await page.unroute(/\/api\/research\/a{32}\/(pause|cancel|resume)$/);
  await page.unroute('**/api/research/' + 'a'.repeat(32));
});

await check('7b a story production runs once per story: the message cannot become a second job, and the reader is told how to proceed', async () => {
  const id = 'b'.repeat(32);
  const chat = await chatWith([['user', 'Erstelle die Geschichte vollständig.'], ['assistant', 'Story-Produktion', { kind: 'production-job', job_id: id }]]);
  await page.route('**/api/tasks/' + id, route => route.fulfill({ json: taskRecord({ id, type: 'story_production', service: 'production', title: 'Story-Produktion', status: 'running', session_id: chat.id }) }));
  await page.route('**/api/production/jobs/' + id + '**', route => route.fulfill({ status: 404, json: { error: 'production_job_missing' } }));
  let dispatched = 0;
  await page.route('**/api/chat/dispatch', route => { dispatched += 1; return route.abort(); });
  await open(chat.id);
  await pencil(page.locator('.message.user').first()).click();
  await page.getByRole('textbox', { name: 'Nachricht bearbeiten' }).fill('Erstelle die Geschichte vollständig, mit mehr Humor.');
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  const dialog = page.getByRole('dialog', { name: 'Was passiert mit dem laufenden Auftrag?' });
  await expect(dialog).toContainText('Pro Geschichte läuft nur eine Produktion');
  await expect(dialog.getByRole('button', { name: /eigenen Auftrag|pausieren/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Verstanden, Bearbeitung offen lassen' }).click();
  await expect(page.getByRole('textbox', { name: 'Nachricht bearbeiten' })).toHaveValue('Erstelle die Geschichte vollständig, mit mehr Humor.');
  assert.equal(dispatched, 0);
  await page.unroute('**/api/tasks/' + id);
  await page.unroute('**/api/production/jobs/' + id + '**');
  await page.unroute('**/api/chat/dispatch');
});

await check('7c a send that fails keeps the edited text, shows the reason, and can be sent again', async () => {
  const chat = await chatWith([['user', 'Wie schnell ist das Kart?'], ['assistant', 'Schnell.', { model: 'research' }]]);
  await open(chat.id);
  let fail = true;
  await page.route('**/api/chat/dispatch', route => fail ? route.fulfill({ status: 503, json: { error: 'writing_service_unavailable' } }) : route.continue());
  await fakeModel('Etwa 80 km/h.');
  await pencil(page.locator('.message.user')).click();
  await page.getByRole('textbox', { name: 'Nachricht bearbeiten' }).fill('Wie schnell ist das Kart auf Geraden?');
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  const status = page.locator('.edit-status');
  await expect(status).toBeVisible();
  await expect(status).toHaveAttribute('role', 'alert');
  await expect(status).toContainText('Dein Text steht noch hier');
  await expect(page.getByRole('textbox', { name: 'Nachricht bearbeiten' })).toHaveValue('Wie schnell ist das Kart auf Geraden?');
  await expect(page.getByRole('button', { name: 'Speichern und senden' })).toBeEnabled();
  assert.equal((await stored(chat.id)).length, 2, 'nothing stored by the failed attempt');
  fail = false;
  await page.getByRole('button', { name: 'Speichern und senden' }).click();
  await expect(page.locator('.message-editor')).toHaveCount(0, { timeout: 15000 });
  await expect(page.locator('.message.assistant').last()).toContainText('Etwa 80 km/h.');
  assert.equal((await stored(chat.id)).filter(m => m.meta.revision).length, 1);
  await page.unroute('**/api/chat/dispatch');
});

// ---- copying ---------------------------------------------------------------------------------------------------------------
let copyChat;
await check('8 the whole answer is copied as readable text (and as formatted text), without any button, status or id', async () => {
  copyChat = await chatWith([['user', 'Mach einen Vorschlag.'], ['assistant', markdownAnswer, { model: 'research' }], ['assistant', 'Ein einfacher Satz ohne Auszeichnung.\nZweite Zeile.', {}]]);
  await open(copyChat.id);
  const answer = page.locator('.message.assistant').first();
  const copy = answer.getByRole('button', { name: 'Kopieren: Antwort' });
  await expect(copy).toHaveAttribute('title', 'Kopieren');
  assert.equal(await answer.getByRole('button', { name: /^Kopieren/ }).count(), 1, 'one copy button for the answer');
  await copy.click();
  const { 'text/plain': plain, 'text/html': html } = await copied();
  assert.equal(plain, `Vorschlag

Thunderforge hat drei Abschnitte und eine Regel, siehe die Regeln (https://example.org/regeln).

- Halle
- Brücke
  - Seil
- Kathedrale

1. Start
2. Ziel

> Faustregel: zwei Abkürzungen pro Strecke.

Abschnitt\tLänge\tBesonderheit
Halle\t420 m\tFunkenregen
Brücke\t310 m\tBlitzschlag

{ "track": "thunderforge", "laps": 3 }

Die Variable drift_boost lädt sich beim Driften auf.`);
  for (const chrome of ['Kopieren', 'Code kopieren', 'Als Dokument speichern', 'Tabelle mit', 'json', 'undefined', '[object']) assert.ok(!plain.includes(chrome), 'no page text: ' + chrome);
  assert.match(html, /<h1>Vorschlag<\/h1>/);
  assert.match(html, /<table>[\s\S]*<td align="right">420 m<\/td>/);
  assert.match(html, /<a href="https:\/\/example.org\/regeln">die Regeln<\/a>/);
  assert.ok(!/class=|<button|tabindex|data-|aria-/.test(html), 'clean formatted text: ' + html.slice(0, 400));
  assert.ok(!plain.includes(copyChat.messages[1].id) && !html.includes(copyChat.messages[1].id), 'no message id');
  // feedback: the icon turns into a check mark and back, the live region says it, nothing is shouted
  await expect(copy).toHaveAttribute('data-state', 'copied');
  await expect(copy.locator('svg path')).toHaveAttribute('d', /^m5 12.5/);
  await expect(page.locator('#announcement')).toHaveText('Antwort in die Zwischenablage kopiert.');
  await expect(copy).not.toHaveAttribute('data-state', 'copied', { timeout: 4000 });
  await expect(copy.locator('svg path').first()).not.toHaveAttribute('d', /^m5 12.5/);
  await expect(copy).toHaveAccessibleName('Kopieren: Antwort');
  // a plain answer is copied as it is, and has no format menu
  const plainAnswer = page.locator('.message.assistant').nth(1);
  await plainAnswer.getByRole('button', { name: 'Kopieren: Antwort' }).click();
  assert.deepEqual(await copied(), { 'text/plain': 'Ein einfacher Satz ohne Auszeichnung.\nZweite Zeile.' });
  await expect(plainAnswer.getByRole('button', { name: /Weitere Kopieroptionen/ })).toHaveCount(0);
  // the own message is copied exactly
  await page.locator('.message.user').getByRole('button', { name: 'Kopieren: Deine Nachricht' }).click();
  assert.deepEqual(await copied(), { 'text/plain': 'Mach einen Vorschlag.' });
});

await check('9 an answer with Markdown offers both formats in a menu: the text and the Markdown source, exactly as stored', async () => {
  await open(copyChat.id);
  const answer = page.locator('.message.assistant').first();
  const more = answer.getByRole('button', { name: 'Weitere Kopieroptionen: Antwort' });
  await expect(more).toHaveAttribute('aria-haspopup', 'menu');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  const menu = page.getByRole('menu', { name: 'Kopieroptionen für Antwort' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Text kopieren', 'Als Markdown kopieren']);
  await expect(menu.getByRole('menuitem').first()).toBeFocused();
  await shot('copy-menu');
  await menu.getByRole('menuitem', { name: 'Als Markdown kopieren' }).click();
  assert.deepEqual(await copied(), { 'text/plain': markdownAnswer }, 'the Markdown source with headings, lists, emphasis, table, link and code block');
  await expect(menu).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(page.locator('#announcement')).toHaveText('Antwort als Markdown in die Zwischenablage kopiert.');
  await more.click();
  await page.getByRole('menuitem', { name: 'Text kopieren' }).click();
  const text = (await copied())['text/plain'];
  assert.ok(text.startsWith('Vorschlag\n\nThunderforge hat drei Abschnitte'), 'readable text');
  assert.ok(!text.includes('**') && !text.includes('```') && !text.includes('| ---'), 'no Markdown syntax');
  assert.ok((await copied())['text/html'].includes('<table>'));
});

await check('10 a code block has its own button that copies only the code; the answer button still copies the whole answer', async () => {
  await open(copyChat.id);
  const answer = page.locator('.message.assistant').first();
  const block = answer.locator('.code-block');
  assert.equal(await answer.getByRole('button', { name: 'Code kopieren' }).count(), 1, 'one button per code block');
  await block.getByRole('button', { name: 'Code kopieren' }).click();
  assert.deepEqual(await copied(), { 'text/plain': '{ "track": "thunderforge", "laps": 3 }\n' });
  await expect(block.getByRole('button', { name: 'Kopiert' })).toBeVisible();
  await expect(page.locator('#announcement')).toHaveText('Code in die Zwischenablage kopiert.');
  await answer.getByRole('button', { name: 'Kopieren: Antwort' }).click();
  assert.ok((await copied())['text/plain'].startsWith('Vorschlag\n\nThunderforge'), 'the whole answer, not only the code');
  assert.equal(await answer.getByRole('button', { name: /^Kopieren/ }).count(), 1);
});

await check('11 a very long answer is copied completely and quickly, as text and as Markdown', async () => {
  const section = i => `## Abschnitt ${i}\n\nDie Kartbahn **${i}** führt über eine Brücke mit [Regeln](https://example.org/r/${i}) und einem langen Satz für den Umbruch.\n\n- Punkt A${i}\n- Punkt B${i}\n\n| Name | Wert |\n| --- | ---: |\n| a${i} | ${i} |\n`;
  let long = '';
  for (let i = 1; long.length + section(i).length < 58000; i += 1) long += section(i) + '\n';
  const chat = await chatWith([['user', 'Lang.'], ['assistant', long, { model: 'research' }]]);
  await open(chat.id);
  const answer = page.locator('.message.assistant').first();
  const started = Date.now();
  await answer.getByRole('button', { name: 'Kopieren: Antwort' }).click();
  await expect(answer.getByRole('button', { name: 'Kopieren: Antwort' })).toHaveAttribute('data-state', 'copied', { timeout: 10000 });
  const took = Date.now() - started;
  const text = (await copied())['text/plain'];
  assert.ok(text.includes('Abschnitt 1\n') && text.includes(`Abschnitt ${Math.floor(long.match(/## Abschnitt/g).length)}\n`), 'first and last section are there');
  assert.equal((text.match(/^Abschnitt \d+$/gmu) ?? []).length, long.match(/## Abschnitt/g).length, 'every section');
  assert.ok(took < 6000, `copied in ${took} ms`);
  await answer.getByRole('button', { name: 'Weitere Kopieroptionen: Antwort' }).click();
  await page.getByRole('menuitem', { name: 'Als Markdown kopieren' }).click();
  assert.equal((await copied())['text/plain'], long);
});

await check('12 when the clipboard is refused nothing says "copied": the reason is shown, the text is selected, and the old way still works', async () => {
  await open(copyChat.id);
  const answer = page.locator('.message.assistant').first();
  const copy = answer.getByRole('button', { name: 'Kopieren: Antwort' });
  await page.evaluate(() => { window.__clip.mode = 'denied'; window.__clip.writes.length = 0; });
  await copy.click();
  await expect(answer.locator('.msg-feedback')).toContainText('Kopieren nicht möglich');
  await expect(copy).not.toHaveAttribute('data-state', 'copied');
  await expect(page.locator('#announcement')).toContainText('Kopieren nicht möglich');
  assert.ok((await page.evaluate(() => getSelection().toString())).includes('Thunderforge'), 'the text is selected so Strg+C works');
  assert.equal(await page.evaluate(() => window.__clip.writes.length), 0);
  await page.locator('.message.user').getByRole('button', { name: 'Kopieren: Deine Nachricht' }).click();
  await expect(page.locator('.message.user .msg-feedback')).toContainText('Kopieren nicht möglich');
  await answer.locator('.code-block').getByRole('button', { name: 'Code kopieren' }).click();
  await expect(answer.locator('.code-block').getByRole('button', { name: 'Kopiert' })).toHaveCount(0);
  // the asynchronous API refuses but the old copy command works
  await page.evaluate(() => { window.__clip.mode = 'fallback'; });
  await copy.click();
  await expect(copy).toHaveAttribute('data-state', 'copied');
  assert.ok((await page.evaluate(() => window.__clip.fallback.at(-1))).startsWith('Vorschlag'), 'the fallback copied the readable text');
  await page.evaluate(() => { window.__clip.mode = 'ok'; });
});

// ---- touch, small screens, keyboard, screen reader --------------------------------------------------------------------------
await check('13 on a phone and with touch the actions are always there, large enough and inside the screen', async () => {
  const touch = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const phone = await touch.newPage();
  const edit = await chatWith([['user', 'Eine Frage auf dem Telefon.'], ['assistant', markdownAnswer, { model: 'research' }]]);
  await phone.goto(base + '/#chat/' + edit.id, { waitUntil: 'networkidle' });
  const query = await phone.evaluate(() => matchMedia('(hover: hover)').matches);
  // Firefox here reports a mouse; the touch rule is checked on the style sheet instead of the media query.
  assert.equal(typeof query, 'boolean');
  for (const button of await phone.locator('.msg-action').all()) {
    const box = await button.boundingBox();
    assert.ok(box.width >= 24 && box.height >= 24, 'target size at least 24 CSS px (WCAG 2.5.8)');
  }
  await phone.locator('.message.user').getByRole('button', { name: 'Bearbeiten: Deine Nachricht' }).click();
  const field = phone.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  await expect(field).toBeVisible();
  const box = await field.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, 'the field is inside the screen');
  const overflow = await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(overflow <= 1, 'no horizontal scrolling: ' + overflow);
  if (shots) await phone.screenshot({ path: join(shots, 'actions-phone-edit.png') });
  await phone.getByRole('button', { name: 'Abbrechen' }).click();
  await touch.close();

  const pointer = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const rules = await pointer.newPage();
  await rules.goto(base + '/', { waitUntil: 'networkidle' });
  const css = await rules.evaluate(async () => {
    const sheets = [...document.styleSheets];
    const found = [];
    for (const sheet of sheets) { try { for (const rule of sheet.cssRules) found.push(rule.cssText); } catch { /* cross-origin */ } }
    return found.join('\n');
  });
  assert.match(css, /@media \(hover: hover\)[^{]*\{[^}]*\.msg-actions/, 'hiding the actions is limited to devices that can hover');
  assert.match(css, /@media \(pointer: coarse\)[^{]*\{[^}]*\.msg-action/, 'touch gets larger targets');
  await pointer.close();
  // really without hover: the actions are shown
  const noHover = await firefox.launch({ firefoxUserPrefs: { 'ui.primaryPointerCapabilities': 1 } });
  const touchPage = await (await noHover.newContext({ viewport: { width: 390, height: 844 } })).newPage();
  await touchPage.goto(base + '/#chat/' + edit.id, { waitUntil: 'networkidle' });
  assert.equal(await touchPage.evaluate(() => matchMedia('(hover: none)').matches && matchMedia('(pointer: coarse)').matches), true);
  for (const action of await touchPage.locator('.msg-action').all()) await expect(action).toHaveCSS('opacity', '1');
  const sizes = await touchPage.locator('.msg-action').evaluateAll(nodes => nodes.map(node => Math.min(node.getBoundingClientRect().width, node.getBoundingClientRect().height)));
  assert.ok(Math.min(...sizes) >= 44, 'touch targets are at least 44 px: ' + Math.min(...sizes));
  await noHover.close();
});

await check('14 the keyboard reaches and operates everything, and a screen reader hears what each control does', async () => {
  const chat = await chatWith([['user', 'Zeige die Strecke.'], ['assistant', markdownAnswer, { model: 'research' }], ['user', 'Tastaturtest.'], ['assistant', 'Zweite Antwort.', { model: 'research' }]]);
  await fakeModel('Fertig.');
  await open(chat.id);
  const mine = page.locator('.message.user').last();
  await mine.getByRole('button', { name: 'Bearbeiten: Deine Nachricht' }).focus();
  await expect(mine.getByRole('button', { name: 'Bearbeiten: Deine Nachricht' })).toHaveCSS('opacity', '1');
  await expect(mine.getByRole('group', { name: 'Aktionen für Deine Nachricht' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Aktionen für Antwort' }).first()).toBeAttached();
  await page.keyboard.press('Enter');
  const field = page.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  await expect(field).toBeFocused();
  await expect(field).toHaveAccessibleDescription(/Strg\+Enter sendet · Escape bricht ab/);
  await audit('editing, light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await audit('editing, dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await page.keyboard.type(' mehr');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('alertdialog')).toBeVisible();
  await audit('confirm to discard');
  await page.keyboard.press('Escape');
  await expect(field).toBeFocused();
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.message.assistant').last()).toContainText('Fertig.');
  await expect(page.locator('#prompt')).toBeFocused();
  // the menu with the keyboard
  const answer = page.locator('.message.assistant').first();
  const more = answer.getByRole('button', { name: 'Weitere Kopieroptionen: Antwort' });
  await more.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Text kopieren' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Als Markdown kopieren' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: 'Text kopieren' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitem', { name: 'Als Markdown kopieren' })).toBeFocused();
  await audit('copy menu open');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  assert.ok((await copied())['text/plain'].startsWith('Vorschlag'));
  // the versions with the keyboard
  const step = page.getByRole('button', { name: 'Frühere Fassung: Deine Nachricht' });
  await step.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#announcement')).toHaveText('Fassung 1 von 2: frühere Fassung.');
  await expect(page.getByRole('button', { name: 'Spätere Fassung: Deine Nachricht' })).toBeFocused();
  await expect(page.getByRole('group', { name: 'Fassungen von Deine Nachricht' })).toBeVisible();
  await audit('earlier version');
  await page.getByRole('button', { name: 'Zur aktuellen Fassung' }).click();
  await expect(page.locator('#announcement')).toHaveText('Aktuelle Fassung angezeigt.');
  // the page loads in the dark and on a phone, too
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    await open(chat.id);
    await audit(`chat ${colorScheme} ${viewport.width}`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 900 });
});

await check('15 after a restart of the browser the current version is shown, the earlier ones are kept, and answers and jobs sit with their version', async () => {
  const fresh = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await fresh.addInitScript(clipboardMock);
  const again = await fresh.newPage();
  again.on('pageerror', error => errors.push(error.message));
  await again.goto(base + '/#chat/' + imageChat.id, { waitUntil: 'networkidle' });
  await expect(again.locator('.message.user .user-text')).toHaveText('Erstelle ein Bild von einem blauen Kart.');
  await expect(again.locator('.version-count')).toHaveText('Fassung 2 von 2');
  const messages = await stored(imageChat.id);
  const jobs = messages.filter(m => m.meta.job_id).map(m => m.meta.job_id);
  await expect(again.locator('.job-card')).toHaveAttribute('data-job', jobs[1]);
  await again.getByRole('button', { name: 'Frühere Fassung: Deine Nachricht' }).click();
  await expect(again.locator('.message.user .user-text')).toHaveText('Erstelle ein Bild von einem roten Kart.');
  await expect(again.locator('.job-card')).toHaveAttribute('data-job', jobs[0]);
  await expect(again.locator('.message.user')).toHaveCount(1);
  await fresh.close();
});

await check('16 an unsent edit is kept: after leaving the chat, a reload and a restart it is back in its field, and it is gone once sent or dropped', async () => {
  const chat = await chatWith([['user', 'Entwurf testen.'], ['assistant', 'Antwort.', { model: 'research' }]]);
  const other = await chatWith([['user', 'Ein ganz anderer Chat.'], ['assistant', 'Ja.', { model: 'research' }]]);
  await fakeModel('Gesendet.');
  const drafts = () => page.evaluate(id => Object.entries(localStorage).filter(([key]) => key === 'studio.edit-draft.' + id), chat.id);      // other checks leave drafts of their own chats
  await open(chat.id);
  await pencil(page.locator('.message.user')).click();
  const field = page.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  assert.deepEqual(await drafts(), [], 'nothing is kept while the text is unchanged');
  const text = 'Entwurf testen, aber besser.\n\nZweite Zeile mit **Markdown**.';
  await field.fill(text);
  assert.equal((await drafts()).length, 1, 'the changed text is kept as it is typed');
  // leave the chat inside the studio
  await page.evaluate(id => { location.hash = '#chat/' + id; }, other.id);
  await expect(page.locator('.message.user .user-text')).toHaveText('Ein ganz anderer Chat.');
  await expect(page.locator('.message-editor')).toHaveCount(0);
  // and come back
  await page.evaluate(id => { location.hash = '#chat/' + id; }, chat.id);
  await expect(field).toHaveValue(text);
  await expect(page.locator('.edit-status')).toHaveText('Ungesendeter Entwurf wiederhergestellt.');
  await expect(page.locator('#announcement')).toContainText('ungesendeter Entwurf');
  await expect(field).not.toBeFocused();
  await expect(page.getByRole('button', { name: 'Speichern und senden' })).toBeEnabled();
  await shot('draft-restored');
  await audit('restored draft');
  // a reload
  await page.reload({ waitUntil: 'networkidle' });
  await expect(page.getByRole('textbox', { name: 'Nachricht bearbeiten' })).toHaveValue(text);
  // a restart of the browser: the storage of the profile comes along
  const restarted = await browser.newContext({ viewport: { width: 1280, height: 900 }, storageState: await context.storageState() });
  const again = await restarted.newPage();
  await again.goto(base + '/#chat/' + chat.id, { waitUntil: 'networkidle' });
  await expect(again.getByRole('textbox', { name: 'Nachricht bearbeiten' })).toHaveValue(text);
  await restarted.close();
  // dropping it removes it
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await page.getByRole('button', { name: 'Änderungen verwerfen' }).click();
  assert.deepEqual(await drafts(), []);
  await expect(page.locator('.message.user .user-text')).toHaveText('Entwurf testen.');
  // sending removes it
  await pencil(page.locator('.message.user')).click();
  await page.getByRole('textbox', { name: 'Nachricht bearbeiten' }).fill('Entwurf testen, gesendet.');
  assert.equal((await drafts()).length, 1);
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.message.assistant').last()).toContainText('Gesendet.');
  assert.deepEqual(await drafts(), []);
  // a draft of a message that does not exist, or that equals the text, comes back as nothing
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), ['studio.edit-draft.' + chat.id, JSON.stringify({ id: 'f'.repeat(32), text: 'Geister', at: Date.now() })]);
  await open(chat.id);
  await expect(page.locator('.message-editor')).toHaveCount(0);
  assert.deepEqual(await drafts(), [], 'the stale draft was removed');
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), ['studio.edit-draft.' + chat.id, JSON.stringify({ id: 'f'.repeat(32), text: 'Zu alt', at: 1 })]);
  await open(chat.id);
  await expect(page.locator('.message-editor')).toHaveCount(0);
});

await check('17 an earlier version can be the starting point of a new one: it replaces the current version and every version stays', async () => {
  const chat = await chatWith([['user', 'Zeige die Strecke.'], ['assistant', 'Erste Antwort.', { model: 'research' }]]);
  await fakeModel('Zweite Antwort.');
  await open(chat.id);
  await pencil(page.locator('.message.user')).click();
  await page.getByRole('textbox', { name: 'Nachricht bearbeiten' }).fill('Zeige die ganze Strecke.');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.message.assistant').last()).toContainText('Zweite Antwort.');
  await expect.poll(async () => (await stored(chat.id)).length).toBe(4);
  const mine = page.locator('.message.user');
  await expect(pencil(mine)).toHaveCount(1);
  await mine.getByRole('button', { name: 'Frühere Fassung: Deine Nachricht' }).click();
  await expect(page.locator('.version-count')).toHaveText('Fassung 1 von 2');
  await pencil(mine).click();                                                       // possible on the open earlier version
  const field = page.getByRole('textbox', { name: 'Nachricht bearbeiten' });
  await expect(field).toHaveValue('Zeige die Strecke.');
  await expect(page.locator('.edit-hint')).toContainText('Du bearbeitest eine frühere Fassung. Die neue Fassung ersetzt die aktuelle');
  await expect(page.getByRole('button', { name: 'Spätere Fassung: Deine Nachricht' })).toHaveCount(0);       // the editor replaces the message, so the switch cannot lose it
  await expect(page.getByRole('button', { name: 'Zur aktuellen Fassung' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Speichern und senden' })).toBeEnabled();      // differs from the current version
  await field.fill('Zeige die ganze Strecke.');                                      // the current text again would repeat it
  await expect(page.getByRole('button', { name: 'Speichern und senden' })).toBeDisabled();
  await field.fill('Zeige die Strecke, aber kürzer.');
  await fakeModel('Dritte Antwort.');
  await shot('edit-from-earlier');
  await audit('editing an earlier version');
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.message.assistant').last()).toContainText('Dritte Antwort.');
  await expect(page.locator('.version-count')).toHaveText('Fassung 3 von 3');
  await expect(mine.locator('.user-text')).toHaveText('Zeige die Strecke, aber kürzer.');
  await expect(page.locator('.message.assistant')).toHaveCount(1);
  assert.equal(chatRequests.at(-1).revises, chat.messages[0].id, 'the request names the version the new one grew from');
  await expect.poll(async () => (await stored(chat.id)).length).toBe(6);
  const messages = await stored(chat.id);
  assert.deepEqual(messages.filter(m => m.meta.revision).map(m => m.meta.revision), [
    { group: chat.messages[0].id, n: 2, replaces: chat.messages[0].id },
    { group: chat.messages[0].id, n: 3, replaces: chat.messages[0].id }]);
  assert.deepEqual(messages.slice(0, 4).map(m => m.content), ['Zeige die Strecke.', 'Erste Antwort.', 'Zeige die ganze Strecke.', 'Zweite Antwort.'], 'nothing before was touched');
  const step = name => mine.getByRole('button', { name: name + ': Deine Nachricht' });
  await step('Frühere Fassung').click();
  await expect(page.locator('.version-count')).toHaveText('Fassung 2 von 3');
  await expect(mine.locator('.user-text')).toHaveText('Zeige die ganze Strecke.');
  await expect(page.locator('.message.assistant')).toContainText('Zweite Antwort.');
  await step('Frühere Fassung').click();
  await expect(mine.locator('.user-text')).toHaveText('Zeige die Strecke.');
  await expect(page.locator('.message.assistant')).toContainText('Erste Antwort.');
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
