// Firefox test of "Antwort erneut generieren": versions of an answer, branches, jobs, errors, touch, keyboard.
//
//   python3 tests/creative-studio-production.py --serve-fixture 18713        # a fresh instance
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18713 node tests/creative-studio-regenerate.mjs
//
// Everything runs against the real studio server. The instance has a stand-in for the model router (an answer names the prompt and
// how often it was asked; {{fail:2}}, {{slow:2}} and {{empty:2}} in a prompt steer the second request for that prompt) and a stand-in
// image service that finishes a picture in about three seconds. Only where a check names it, the state of a job (a running story
// production) or the answer of the capability request is simulated, because the instance cannot produce that state.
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

const clipboardMock = () => {
  const clip = { writes: [] };
  window.__clip = clip;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { clip.writes.push(text); } } });
};
const browser = await firefox.launch();
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.addInitScript(clipboardMock);
const page = await context.newPage();
page.on('pageerror', error => errors.push(error.message));
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, 'regenerate-' + name + '.png') }); };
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

const unique = label => `${label} ${Math.random().toString(36).slice(2, 7)}`;
const stored = id => api('GET', `/sessions/${id}/messages`);
const sessionOf = () => page.url().split('/').pop();
const answers = () => page.locator('.message.assistant');
const regenButton = scope => scope.getByRole('button', { name: 'Antwort erneut generieren' });

async function fresh(path = '/') {
  await page.goto('about:blank');
  await page.goto(base + path, { waitUntil: 'networkidle' });
}
// A message sent from the composer: the real flow, answered by the stand-in router.
async function send(text) {
  const before = await answers().count();
  await page.locator('#prompt').fill(text);
  await page.keyboard.press('Enter');
  await expect(answers()).toHaveCount(before + 1, { timeout: 20000 });
  await expect(page.locator('.message.streaming')).toHaveCount(0, { timeout: 20000 });
  await expect(page.getByRole('button', { name: 'Nachricht senden' })).toBeVisible();
}
async function chatWith(...prompts) {
  await fresh('/');
  for (const prompt of prompts) await send(prompt);
  await expect(page).toHaveURL(/#chat\//);
  return sessionOf();
}
const reopen = async id => { await fresh('/#chat/' + id); await expect(page.locator('.message').first()).toBeVisible(); };
const versions = (id) => stored(id).then(list => list.filter(m => m.meta.revision?.n && m.role === 'assistant'));

// ================================================================================================================================
await check('1 an answer is made again from its stored prompt: the old one stays on screen with the real state, then the new one is version 2', async () => {
  const prompt = unique('Nenne eine Idee {{slow:2}}');
  const id = await chatWith(prompt);
  const first = answers().first();
  await expect(first).toContainText('Antwort 1 auf');
  const button = regenButton(first);
  await expect(button).toHaveAttribute('title', 'Antwort erneut generieren');
  await button.click();
  const panel = page.locator('[data-regen-status]');
  await expect(panel).toContainText('Neue Antwort wird erstellt.');
  await expect(panel.locator('.stream-status')).toContainText(/Anfrage|Modell|Antwort wird geschrieben/);
  await expect(panel.locator('[data-stream-clock]')).toHaveText(/^\d+ s$/);
  await expect(first).toContainText('Antwort 1 auf');                                          // the first answer is still there
  await expect(answers()).toHaveCount(1);
  assert.ok(!/%/.test(await panel.innerText()), 'no invented percentage');
  await expect(page.locator('#announcement')).toHaveText('Neue Antwort wird erstellt.');
  await shot('status');
  await expect(page.locator('[data-regen-status]')).toHaveCount(0, { timeout: 40000 });
  await expect(answers()).toHaveCount(1);
  await expect(answers().first()).toContainText('Teil 0');                                       // the slow second answer is the new version
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2');
  const messages = await stored(id);
  assert.deepEqual(messages.map(m => m.role), ['user', 'assistant', 'assistant'], 'the prompt is stored once');
  assert.deepEqual(messages[2].meta.revision, { group: messages[1].id, n: 2, replaces: messages[1].id });
  assert.ok(messages[1].content.startsWith('Antwort 1 auf'), 'the first answer is unchanged');
  assert.equal(messages[0].content, prompt, 'the prompt is unchanged');
});

await check('2 the earlier version is kept and can be opened, marked as earlier, and the way back is there', async () => {
  const id = await chatWith(unique('Zweite Idee'));
  await regenButton(answers().first()).click();
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2', { timeout: 20000 });
  await expect(answers().first()).toContainText('Antwort 2 ');
  const mine = answers().first();
  await mine.getByRole('button', { name: 'Frühere Version: Antwort' }).click();
  await expect(page.locator('.version-count')).toHaveText('Version 1 von 2');
  await expect(mine).toContainText('Antwort 1 ');
  await expect(mine.locator('h2')).toHaveText('Studio · frühere Version');
  await expect(mine.locator('.version-banner')).toContainText('Frühere Version dieser Antwort');
  await expect(mine.getByRole('button', { name: 'Frühere Version: Antwort' })).toBeDisabled();
  await expect(regenButton(mine)).toHaveCount(0);                                                    // new versions start from the current one
  await shot('earlier-version');
  await mine.getByRole('button', { name: 'Zur aktuellen Version' }).click();
  await expect(mine).toContainText('Antwort 2 ');
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2');
  assert.equal((await versions(id)).length, 1);
});

await check('3 the chosen version is restored after a restart of the browser', async () => {
  const id = await chatWith(unique('Dritte Idee'));
  await regenButton(answers().first()).click();
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2', { timeout: 20000 });
  await answers().first().getByRole('button', { name: 'Frühere Version: Antwort' }).click();
  await expect(page.locator('.version-count')).toHaveText('Version 1 von 2');
  const restarted = await browser.newContext({ viewport: { width: 1280, height: 900 }, storageState: await context.storageState() });
  const again = await restarted.newPage();
  await again.goto(base + '/#chat/' + id, { waitUntil: 'networkidle' });
  await expect(again.locator('.version-count')).toHaveText('Version 1 von 2');
  await expect(again.locator('.message.assistant').first()).toContainText('Antwort 1 ');
  await restarted.close();
  // another profile has made no choice: it sees the current version
  const other = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
  await other.goto(base + '/#chat/' + id, { waitUntil: 'networkidle' });
  await expect(other.locator('.version-count')).toHaveText('Version 2 von 2');
  await other.context().close();
  // and going back to the current version is remembered, too
  await page.getByRole('button', { name: 'Zur aktuellen Version' }).click();
  await reopen(id);
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2');
});

await check('4 an older answer is made again: the messages that followed stay in their own branch and nothing is mixed', async () => {
  const [one, two, three] = [unique('Erste Frage'), unique('Zweite Frage'), unique('Dritte Frage')];
  const id = await chatWith(one, two);
  const before = await stored(id);
  await regenButton(answers().first()).click();
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2', { timeout: 20000 });
  await expect(page.locator('.message')).toHaveCount(2);                                             // the prompt and the new answer: the rest is the earlier version
  await expect(page.locator('.message.user')).toHaveText(new RegExp(one));
  const stored1 = await stored(id);
  assert.deepEqual(stored1.slice(0, 4).map(m => m.content), before.map(m => m.content), 'everything that existed is unchanged');
  // a message sent now belongs to the current version
  await send(three);
  assert.equal(await page.locator('.message').count(), 4);
  await expect(page.locator('.message.user').last()).toContainText(three.slice(0, 20));
  // the earlier version still has its own continuation, and not the new one
  await answers().first().getByRole('button', { name: 'Frühere Version: Antwort' }).click();
  await expect(page.locator('.message')).toHaveCount(4);
  await expect(page.locator('.message.user').nth(1)).toContainText(two.slice(0, 20));
  await expect(page.locator('.transcript')).not.toContainText(three.slice(0, 20));
  await expect(answers().first().locator('h2')).toHaveText('Studio · frühere Version');
  await expect(answers().first().locator('.version-banner')).toContainText('Die Nachrichten darunter gehören zu dieser Version');
  await shot('branch');
  const all = await stored(id);
  assert.equal(all.length, 7, 'nothing was lost: 4 + new answer + third question + its answer');
  assert.equal(all.filter(m => m.role === 'user').length, 3, 'no prompt was stored twice');
});

await check('5 an edited prompt and a regenerated answer work together: the answer belongs to the version of the prompt', async () => {
  const id = await chatWith(unique('Vor der Bearbeitung'));
  await page.locator('.message.user').first().hover();
  await page.getByRole('button', { name: 'Bearbeiten: Deine Nachricht' }).click();
  const edited = unique('Nach der Bearbeitung');
  await page.getByRole('textbox', { name: 'Nachricht bearbeiten' }).fill(edited);
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.message.user .user-text')).toHaveText(edited, { timeout: 20000 });
  await expect(answers()).toContainText('Antwort 1 auf: ' + edited.slice(0, 30), { timeout: 20000 });
  await regenButton(answers().first()).click();
  await expect(page.locator('.message.assistant .version-count')).toHaveText('Version 2 von 2', { timeout: 20000 });
  await expect(page.locator('.message.user .version-count')).toHaveText('Fassung 2 von 2');
  await expect(answers().first()).toContainText('Antwort 2 auf: ' + edited.slice(0, 30));
  const all = await stored(id);
  const editedMessage = all.find(m => m.role === 'user' && m.meta.revision);
  assert.equal(editedMessage.content, edited);
  const answerVersions = all.filter(m => m.role === 'assistant' && m.meta.revision);
  assert.equal(answerVersions.length, 1);
  // the old prompt, with its answer, is still reachable
  await page.locator('.message.user').getByRole('button', { name: 'Frühere Fassung: Deine Nachricht' }).click();
  await expect(page.locator('.message.user .user-text')).toContainText('Vor der Bearbeitung');
  await expect(answers().first()).toContainText('Vor der Bearbeitung');
});

await check('6 a double click makes one version, and what the composer holds is not touched', async () => {
  const id = await chatWith(unique('Doppelklick'));
  await page.locator('#prompt').fill('Ein halber Gedanke im Eingabefeld');
  let requests = 0;
  page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/chat')) requests += 1; });
  await regenButton(answers().first()).dblclick();
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2', { timeout: 20000 });
  assert.equal(requests, 1, 'one request');
  assert.equal((await versions(id)).length, 1);
  await expect(page.locator('#prompt')).toHaveValue('Ein halber Gedanke im Eingabefeld');
  await page.locator('#prompt').fill('');
});

// ---- jobs ------------------------------------------------------------------------------------------------------------------
await check('7 an answer with a picture is made again as a new picture: the earlier one stays on screen until the job is done, nothing is replaced', async () => {
  await fresh('/');
  await page.locator('#prompt').fill('Erstelle ein Bild von einem roten Kart.');
  await page.keyboard.press('Enter');
  await expect(page.locator('.job-card')).toHaveCount(1, { timeout: 20000 });
  const id = sessionOf();
  const first = (await stored(id)).find(m => m.meta.job_id).meta.job_id;
  await expect.poll(async () => (await api('GET', '/tasks/' + first)).status, { timeout: 40000 }).toBe('completed');
  const finished = await api('GET', '/tasks/' + first);
  await reopen(id);
  const answer = answers().first();
  await expect(regenButton(answer)).toBeVisible({ timeout: 15000 });
  await expect(regenButton(answer)).not.toHaveAttribute('aria-disabled', 'true');
  await regenButton(answer).click();
  // the new job runs; the first picture is still the one on screen, with the real task status under it
  await expect(page.locator('[data-regen-job]')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-regen-job]')).toContainText('Neue Antwort wird erstellt.');
  await expect(page.locator('.job-card')).toHaveAttribute('data-job', first);
  await expect(page.locator('[data-regen-job] .task-status, [data-regen-job] [data-task-host]').first()).toBeVisible();
  await shot('job-running');
  const messages = await stored(id);
  assert.equal(messages.filter(m => m.role === 'user').length, 1, 'the prompt is stored once');
  const second = messages.filter(m => m.meta.job_id).at(-1);
  assert.deepEqual(second.meta.revision, { group: messages.find(m => m.meta.job_id).id, n: 2, replaces: messages.find(m => m.meta.job_id).id });
  assert.notEqual(second.meta.job_id, first);
  // a second start for the same slot is refused while it runs, and nothing is stopped
  const refused = await page.request.fetch(base + '/api/chat/dispatch', { method: 'POST', headers: { 'X-Studio-Regenerates': second.id },
    data: { workflow: 'chat', mode: 'auto', default_lang: 'de', request_id: 'f'.repeat(32), session_id: id, text: 'Erstelle ein Bild von einem roten Kart.' } });
  assert.equal(refused.status(), 409);
  assert.equal((await refused.json()).reason, 'job_running');
  // when the job is done the new version takes over, and the first picture's job is exactly as it was
  await expect(page.locator('.job-card')).toHaveAttribute('data-job', second.meta.job_id, { timeout: 40000 });
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2');
  await expect(page.locator('[data-regen-job]')).toHaveCount(0);
  assert.deepEqual(await api('GET', '/tasks/' + first), finished);
  assert.equal((await stored(id)).filter(m => m.meta.job_id).length, 2);
  await answers().first().getByRole('button', { name: 'Frühere Version: Antwort' }).click();
  await expect(page.locator('.job-card')).toHaveAttribute('data-job', first);
});

await check('8 a job that has not finished cannot be made again: the button says why, a click explains it, nothing is sent', async () => {
  const id = 'c'.repeat(32);
  const session = await api('POST', '/sessions', { title: 'Laufender Auftrag ' + Date.now() });
  await api('POST', `/sessions/${session.id}/messages`, { role: 'user', content: 'Erstelle die Geschichte vollständig.' });
  await api('POST', `/sessions/${session.id}/messages`, { role: 'assistant', content: 'Story-Produktion', meta: { kind: 'production-job', job_id: id } });
  const record = status => ({ id, type: 'story_production', service: 'production', title: 'Story-Produktion', status, raw_state: status, session_id: session.id,
    step: { id: null, number: null, started_at: null }, next: null, progress: null, created_at: 1, started_at: 1, updated_at: 1, last_saved_at: 1, finished_at: null,
    last_heartbeat_at: null, last_progress_at: null, waiting: null, requires_user_action: false, action: null, error: null, retries: { automatic: 0, manual: 0 },
    health: null, model: null, project_id: null, document_id: null, steps: [], facts: {} });
  let state = record('running');
  await page.route('**/api/tasks/' + id, route => route.fulfill({ json: state }));
  await page.route('**/api/tasks', route => route.fulfill({ json: { server_time: Date.now() / 1000, tasks: [state], summary: { active: 1, running: 1, waiting: 0, paused: 0, attention: 0, failed: 0 } } }));
  await page.route('**/api/tasks/events', route => route.abort());
  await page.route('**/api/production/jobs/' + id + '**', route => route.fulfill({ status: 404, json: { error: 'production_job_missing' } }));
  let sent = 0;
  await page.route('**/api/chat/dispatch', route => { sent += 1; return route.abort(); });
  await reopen(session.id);
  const button = page.locator('.message.assistant').getByRole('button', { name: /Antwort erneut generieren/ });
  await expect(button).toHaveAttribute('aria-disabled', 'true');
  await expect(button).toHaveAttribute('title', /Der Auftrag läuft noch/);
  await button.click({ force: true });                                  // aria-disabled: Playwright calls it not enabled, a reader can click it
  await expect(page.locator('.msg-feedback')).toContainText('Der Auftrag läuft noch');
  await expect(page.locator('#announcement')).toContainText('Der Auftrag läuft noch');
  assert.equal(sent, 0);
  // finished: a production is still not restarted from a message, and says what the card offers instead
  state = record('completed');
  await expect(button).toHaveAttribute('title', /Eine Story-Produktion startest du nicht von einer Nachricht aus neu/, { timeout: 30000 });
  await button.click({ force: true });                                  // aria-disabled: Playwright calls it not enabled, a reader can click it
  await expect(page.locator('.msg-feedback')).toContainText('In ihrer Karte kannst du einzelne Schritte wiederholen');
  assert.equal(sent, 0);
  await audit('a regenerate button that has to wait');
  await page.unroute('**/api/tasks/' + id);
  await page.unroute('**/api/tasks');
  await page.unroute('**/api/tasks/events');
  await page.unroute('**/api/production/jobs/' + id + '**');
  await page.unroute('**/api/chat/dispatch');
});

await check('9 when a job also made a picture or a file the reader chooses in the message: what is made again, and what stays', async () => {
  // The capability answer is simulated: this instance cannot run a text job with a picture and a file.
  const session = await api('POST', '/sessions', { title: 'Wahl ' + Date.now() });
  await api('POST', `/sessions/${session.id}/messages`, { role: 'user', content: 'Erstelle einen Steckbrief mit Bild und Datei.' });
  const job = 'd'.repeat(32);
  await api('POST', `/sessions/${session.id}/messages`, { role: 'assistant', content: 'Kreativauftrag', meta: { kind: 'chat-task', job_id: job } });
  const task = { id: job, type: 'content', service: 'chat_task', title: 'Steckbrief', status: 'completed', raw_state: 'completed', session_id: session.id,
    step: { id: null, number: null, started_at: null }, next: null, progress: null, created_at: 1, started_at: 1, updated_at: 1, last_saved_at: 1, finished_at: 2,
    last_heartbeat_at: null, last_progress_at: null, waiting: null, requires_user_action: false, action: null, error: null, retries: { automatic: 0, manual: 0 },
    health: null, model: null, project_id: null, document_id: null, steps: [], facts: {} };
  await page.route('**/api/tasks/' + job, route => route.fulfill({ json: task }));
  await page.route(new RegExp(`/api/sessions/${session.id}/messages/[a-f0-9]{32}/regeneration$`), route => route.fulfill({ json: {
    allowed: true, kind: 'task', mode: 'job', needs_choice: true, group: 'x', artifacts: { document: true, image: true, export: true },
    scopes: [{ id: 'text', label: 'Nur den Text neu erstellen', keeps: ['das Bild', 'die Datei'] }, { id: 'all', label: 'Text, Bild und Datei neu erstellen', keeps: [] }] } }));
  const bodies = [];
  await page.route('**/api/chat/dispatch', route => { bodies.push(route.request().postDataJSON()); return route.abort(); });
  await reopen(session.id);
  const answer = answers().first();
  await regenButton(answer).click();
  const choice = page.locator('[data-regen-choice]');
  await expect(choice).toBeVisible();
  await expect(choice.getByRole('button', { name: 'Nur den Text neu erstellen' })).toBeFocused();
  await expect(choice).toContainText('Alle bisherigen Antworten, Bilder, Dateien und Dokumente bleiben in jedem Fall erhalten');
  await expect(choice).toContainText('das Bild und die Datei bleiben unverändert.');
  await expect(page.locator('#announcement')).toContainText('Wähle, was neu erstellt werden soll');
  await shot('choice');
  await audit('the choice before a job with a picture and a file');
  assert.equal(bodies.length, 0, 'nothing starts before the reader chooses');
  // cancel: nothing happens, the focus returns
  await choice.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(choice).toHaveCount(0);
  await expect(regenButton(answer)).toBeFocused();
  assert.equal(bodies.length, 0);
  // the text only: the choice travels with the request
  await regenButton(answer).click();
  await page.locator('[data-regen-choice]').getByRole('button', { name: 'Nur den Text neu erstellen' }).click();
  await expect.poll(() => bodies.length).toBe(1);
  assert.equal(bodies[0].regenerate_scope, 'text');
  assert.equal(bodies[0].text, 'Erstelle einen Steckbrief mit Bild und Datei.', 'the stored prompt, unchanged');
  await page.unroute('**/api/tasks/' + job);
  await page.unroute('**/api/chat/dispatch');
});

// ---- failures --------------------------------------------------------------------------------------------------------------
await check('10 when the model cannot be reached the earlier answer stays, the reason is shown, the attempt is recorded and another try works', async () => {
  const id = await chatWith(unique('Fehlerfall {{fail:2}}'));
  const first = await stored(id);
  await regenButton(answers().first()).click();
  const failure = page.locator('[data-regen-failed]');
  await expect(failure).toBeVisible({ timeout: 20000 });
  await expect(failure).toHaveAttribute('role', 'alert');
  await expect(failure).toContainText('Die neue Antwort konnte nicht erstellt werden.');
  await expect(failure).toContainText('Deine bisherige Antwort bleibt erhalten.');
  await expect(failure.getByRole('button', { name: 'Erneut versuchen' })).toBeFocused();
  await expect(answers().first()).toContainText('Antwort 1 auf');
  await expect(answers()).toHaveCount(1);
  await expect(page.locator('.version-count')).toHaveCount(0);
  await shot('failed');
  await audit('a failed regeneration');
  assert.deepEqual(await stored(id), first, 'nothing was stored');
  const info = await api('GET', `/sessions/${id}/messages/${first[1].id}/regeneration`);
  assert.equal(info.last_failure.state, 'failed');
  assert.equal(info.last_failure.error, 'router_unreachable');
  await failure.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2', { timeout: 20000 });
  await expect(answers().first()).toContainText('Antwort 3 ');
  await expect(page.locator('[data-regen-failed]')).toHaveCount(0);
  // dismissing a failure
  const second = await chatWith(unique('Zweiter Fehler {{fail:2}}'));
  await regenButton(answers().first()).click();
  await expect(page.locator('[data-regen-failed]')).toBeVisible({ timeout: 20000 });
  await page.locator('[data-regen-failed]').getByRole('button', { name: 'Schließen' }).click();
  await expect(page.locator('[data-regen-failed]')).toHaveCount(0);
  await expect(regenButton(answers().first())).toBeFocused();
  assert.equal((await versions(second)).length, 0);
});

await check('11 an empty answer is no version, and stopping a regeneration cancels it without a half answer', async () => {
  const empty = await chatWith(unique('Leer {{empty:2}}'));
  await regenButton(answers().first()).click();
  await expect(page.locator('[data-regen-failed]')).toBeVisible({ timeout: 20000 });
  assert.equal((await versions(empty)).length, 0);
  assert.equal((await api('GET', `/sessions/${empty}/messages/${(await stored(empty))[1].id}/regeneration`)).last_failure.state, 'failed');
  const id = await chatWith(unique('Langsam {{slow:2}}'));
  const before = await stored(id);
  await regenButton(answers().first()).click();
  await expect(page.locator('[data-regen-status] .stream-status')).toContainText('Antwort wird geschrieben', { timeout: 15000 });
  await page.locator('[data-regen-status]').getByRole('button', { name: 'Stopp' }).click();
  await expect(page.locator('[data-regen-status]')).toHaveCount(0);
  await expect(page.locator('[data-regen-failed]')).toHaveCount(0);
  await expect(page.locator('#announcement')).toContainText('Neue Antwort abgebrochen. Deine bisherige Antwort bleibt erhalten.');
  await expect(answers().first()).toContainText('Antwort 1 auf');
  await expect.poll(async () => (await api('GET', `/sessions/${id}/messages/${before[1].id}/regeneration`)).last_failure?.state).toBe('cancelled');
  assert.deepEqual(await stored(id), before, 'a half answer is not a version');
  await expect(regenButton(answers().first())).toBeVisible();
});

// ---- touch, keyboard, screen reader ---------------------------------------------------------------------------------------
await check('12 on a phone and with touch the button is always there, large enough, and the panels fit the screen', async () => {
  const id = await chatWith(unique('Telefon {{slow:2}}'));
  const small = await firefox.launch({ firefoxUserPrefs: { 'ui.primaryPointerCapabilities': 1 } });
  const touch = { small, phone: await (await small.newContext({ viewport: { width: 390, height: 844 } })).newPage() };
  await touch.phone.goto(base + '/#chat/' + id, { waitUntil: 'networkidle' });
  assert.equal(await touch.phone.evaluate(() => matchMedia('(hover: none)').matches && matchMedia('(pointer: coarse)').matches), true);
  const button = touch.phone.getByRole('button', { name: 'Antwort erneut generieren' });
  await expect(button).toHaveCSS('opacity', '1');
  const box = await button.boundingBox();
  assert.ok(box.width >= 44 && box.height >= 44, `the target is ${box.width} x ${box.height}`);
  await button.click();
  const panel = touch.phone.locator('[data-regen-status]');
  await expect(panel).toBeVisible();
  const area = await panel.boundingBox();
  assert.ok(area.x >= 0 && area.x + area.width <= 390, 'the status block is inside the screen');
  assert.ok((await touch.phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)) <= 1, 'no horizontal scrolling');
  if (shots) await touch.phone.screenshot({ path: join(shots, 'regenerate-phone.png') });
  await expect(touch.phone.locator('.version-count')).toHaveText('Version 2 von 2', { timeout: 40000 });
  await touch.small.close();
});

await check('13 the keyboard operates all of it and a screen reader hears what happens', async () => {
  const id = await chatWith(unique('Tastatur {{slow:2}}'));
  const answer = answers().first();
  await regenButton(answer).focus();
  await expect(regenButton(answer)).toHaveCSS('opacity', '1');
  await expect(answer.getByRole('group', { name: 'Aktionen für Antwort' })).toBeVisible();
  await page.keyboard.press('Enter');
  const panel = page.locator('[data-regen-status]');
  await expect(panel.locator('.stream-status')).toHaveAttribute('role', 'status');
  await expect(page.locator('#announcement')).toHaveText('Neue Antwort wird erstellt.');
  await audit('status of a regeneration');
  await page.emulateMedia({ colorScheme: 'dark' });
  await audit('status of a regeneration, dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('.version-count')).toHaveText('Version 2 von 2', { timeout: 40000 });
  await expect(page.locator('#announcement')).toHaveText('Neue Antwort ist fertig. Version 2 von 2.');
  await expect(regenButton(answers().first())).toBeFocused();                                         // focus did not get lost
  // versions with the keyboard
  await answers().first().getByRole('button', { name: 'Frühere Version: Antwort' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#announcement')).toHaveText('Version 1 von 2: frühere Version.');
  await expect(answers().first().getByRole('group', { name: 'Versionen der Antwort' })).toBeVisible();
  await audit('an earlier version');
  await page.getByRole('button', { name: 'Zur aktuellen Version' }).click();
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize(viewport);
    await reopen(id);
    await audit(`regenerated answer ${colorScheme} ${viewport.width}`);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 900 });
});

await check('14 a long chat with several versions stays responsive and redraws only the conversation', async () => {
  const session = await api('POST', '/sessions', { title: 'Lang ' + Date.now() });
  const long = 'Absatz mit **Text**. '.repeat(120);
  for (let i = 0; i < 30; i += 1) {
    await api('POST', `/sessions/${session.id}/messages`, { role: 'user', content: `Frage ${i}` });
    await api('POST', `/sessions/${session.id}/messages`, { role: 'assistant', content: long, meta: { model: 'research' } });
  }
  await reopen(session.id);
  await expect(answers()).toHaveCount(30);
  await page.locator('#prompt').fill('Das Eingabefeld bleibt unberührt');
  await page.evaluate(() => { document.querySelector('.composer').dataset.mark = 'same'; });
  const started = Date.now();
  await regenButton(answers().last()).click();
  await expect(page.locator('.message.assistant .version-count')).toHaveText('Version 2 von 2', { timeout: 20000 });
  const took = Date.now() - started;
  assert.ok(took < 15000, `the regeneration took ${took} ms`);
  assert.equal(await page.locator('.composer').getAttribute('data-mark'), 'same', 'the composer was not redrawn');
  await expect(page.locator('#prompt')).toHaveValue('Das Eingabefeld bleibt unberührt');
  await expect(answers()).toHaveCount(30);
  assert.equal((await stored(session.id)).length, 61);
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
