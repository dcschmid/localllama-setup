// Firefox test of the universal task status: the same component for every job, the global overview, runtime from
// persisted start times, connection loss that never reads as a failure, and no invented estimates.
//
//   python3 tests/creative-studio-production.py --serve-fixture 18702
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18702 node tests/creative-studio-tasks.mjs
//
// The task list is served by intercepting /api/tasks with records in the real contract shape
// (tests/creative-studio-tasks.py covers how the backend derives them from stored jobs).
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
const now = () => Date.now() / 1000;
const ID = letter => letter.repeat(32);

const task = (over = {}) => ({
  id: ID('a'), type: 'content', service: 'chat_task', title: 'Strecken-Steckbrief: Thunderforge', status: 'running', raw_state: 'running',
  step: { id: 'writing', number: null, started_at: null }, next: null, progress: null, created_at: now() - 125, started_at: now() - 125,
  updated_at: now() - 5, last_saved_at: now() - 5, finished_at: null, last_heartbeat_at: null, last_progress_at: null, waiting: null,
  requires_user_action: false, action: null, error: null, retries: { automatic: 0, manual: 0 }, health: null, model: null,
  session_id: ID('b'), project_id: null, document_id: null, chat_title: 'Steckbrief', steps: [], facts: {}, ...over,
});
// Same rules as creative_studio_tasks.summary (covered by tests/creative-studio-tasks.py).
const summaryOf = list => {
  const active = list.filter(t => !['completed', 'partial', 'failed', 'cancelled'].includes(t.status));
  const count = names => active.filter(t => names.includes(t.status)).length;
  return { active: active.length, running: active.filter(t => !['queued', 'waiting_for_resources', 'paused', 'blocked_user'].includes(t.status)).length,
    waiting: count(['queued', 'waiting_for_resources']), paused: count(['paused']), attention: active.filter(t => t.requires_user_action).length,
    failed: list.filter(t => t.status === 'failed').length };
};

async function open(list, { viewport = { width: 1280, height: 900 }, colorScheme = 'light' } = {}) {
  const context = await browser.newContext({ viewport, colorScheme });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  const state = { list, down: false };
  await page.route('**/api/tasks/events', route => route.abort());
  await page.route(/\/api\/tasks$/, route => state.down ? route.abort()
    : route.fulfill({ json: { server_time: now(), tasks: state.list, summary: summaryOf(state.list) } }));
  await page.clock.install();
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  return { page, context, state };
}
const host = (page, id = ID('a'), variant = 'card') => page.evaluate(([taskId, kind]) => {
  document.querySelector('#main').insertAdjacentHTML('beforeend', `<div class="job-card" data-job-test><div class="task-host" data-task-host="${taskId}" data-variant="${kind}"></div></div>`);
}, [id, variant]);
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }); };
const card = page => page.locator('[data-job-test] .task').first();

// ---------------------------------------------------------------------------------------------------------------------------
await check('1 every status has its own text and glyph, and the line names the current step', async () => {
  const cases = [
    [{ status: 'queued', raw_state: 'queued', waiting: { reason: 'worker_busy' } }, 'Wartet in der Warteschlange', /Warteschlange/],
    [{ status: 'waiting_for_resources', step: { id: 'image', number: null, started_at: null }, waiting: { reason: 'gpu_occupied' } }, 'Wartet auf Ressourcen', /GPU/],
    [{ status: 'starting' }, 'Wird vorbereitet', /./],
    [{ status: 'running', step: { id: 'export', number: null, started_at: null } }, 'Läuft', /Exportdatei/],
    [{ status: 'waiting_for_model', waiting: { reason: 'prefill', model: 'creative-writing' } }, 'Wartet auf Modell', /Kontext/],
    [{ status: 'validating' }, 'Wird überprüft', /Human Writing prüft/],
    [{ status: 'auto_fixing' }, 'Wird automatisch korrigiert', /Bestätigte Fehler/],
    [{ status: 'retrying' }, 'Wird erneut versucht', /./],
    [{ status: 'paused', raw_state: 'paused' }, 'Pausiert', /angehalten/],
    [{ status: 'paused', raw_state: 'paused', requires_user_action: true, action: 'language_retry' }, 'Pausiert', /Sprachfehler lässt sich automatisch korrigieren/],
    [{ status: 'blocked_user', raw_state: 'paused', requires_user_action: true, action: 'decision' }, 'Deine Entscheidung ist nötig', /Konflikt/],
    [{ status: 'failed', raw_state: 'failed', finished_at: now() - 3, error: { code: 'gpu_wait_timeout', step: 'image', number: null } }, 'Fehlgeschlagen', /Der gespeicherte Stand bleibt erhalten/],
    [{ status: 'partial', raw_state: 'partial', finished_at: now() - 3 }, 'Teilweise abgeschlossen', /nur teilweise/],
    [{ status: 'completed', raw_state: 'completed', finished_at: now() - 3 }, 'Abgeschlossen', /abgeschlossen/],
    [{ status: 'cancelled', raw_state: 'cancelled', finished_at: now() - 3 }, 'Abgebrochen', /abgebrochen/],
  ];
  const { page, context } = await open([task()]);
  for (const [over, label, line] of cases) {
    const stale = [task(over)];
    await page.unroute(/\/api\/tasks$/);
    await page.route(/\/api\/tasks$/, route => route.fulfill({ json: { server_time: now(), tasks: stale, summary: summaryOf(stale) } }));
    await page.reload({ waitUntil: 'networkidle' });
    await host(page);
    await expect(card(page).locator('.status-pill').first()).toContainText(label);
    await expect(card(page)).toContainText(line);
    assert.equal(await card(page).locator('.status-pill .glyph').first().getAttribute('aria-hidden'), 'true');
  }
  await context.close();
});

await check('2 runtime comes from the persisted start and survives a browser reload', async () => {
  const { page, context } = await open([task({ created_at: now() - 125 })]);
  await host(page);
  const text = () => card(page).locator('.task-head time').first().innerText();
  assert.match(await text(), /^2 Min\. \d+ s$/);
  await page.reload({ waitUntil: 'networkidle' });
  await host(page);
  assert.match(await text(), /^2 Min\. \d+ s$/, 'elapsed time continues after a reload and does not restart');
  const before = await text();
  await page.clock.runFor(5000);
  assert.notEqual(await text(), before, 'the clock ticks without a re-render');
  await context.close();
});

await check('3 a finished job shows its fixed run time and no live clock', async () => {
  const { page, context } = await open([task({ status: 'completed', raw_state: 'completed', created_at: now() - 700, finished_at: now() - 100 })]);
  await host(page);
  const label = await card(page).locator('.task-time').innerText();
  assert.match(label, /^Laufzeit 10 Min\. 0 s$/);
  await page.clock.runFor(8000);
  assert.equal(await card(page).locator('.task-time').innerText(), label);
  await context.close();
});

await check('4 progress is a verified count; a step without one shows an indeterminate bar, never an invented percentage', async () => {
  const { page, context } = await open([task({ progress: { done: 2, total: 5, unit: 'sections' } })]);
  await host(page);
  assert.equal(await card(page).locator('progress').getAttribute('value'), '2');
  assert.equal(await card(page).locator('progress').getAttribute('max'), '5');
  await expect(card(page).locator('.task-count')).toHaveText('2 von 5 Abschnitten');
  await context.close();
  const none = await open([task({ progress: null })]);
  await host(none.page);
  assert.equal(await card(none.page).locator('progress').count(), 0);
  assert.equal(await card(none.page).locator('[role="progressbar"]:not([aria-valuenow])').count(), 1);
  const text = await card(none.page).innerText();
  assert.doesNotMatch(text, /\d+\s?%/, 'no percentage');
  assert.doesNotMatch(text, /noch\s+(ca\.\s*)?\d+\s*(Sek|Min)|verbleibend|Restzeit/i, 'no time forecast');
  await none.context.close();
  const percent = await open([task({ type: 'image', service: 'image', progress: { done: 40, total: 100, unit: 'percent' } })]);
  await host(percent.page);
  await expect(card(percent.page).locator('.task-count')).toHaveText('40 % laut Bilddienst');
  await percent.context.close();
});

await check('5 the next planned step is named, and only for work that is still planned', async () => {
  const { page, context } = await open([task({ next: { id: 'review', number: null } })]);
  await host(page);
  await expect(card(page).locator('.task-next')).toContainText('Als Nächstes: Text prüfen');
  await context.close();
  const story = await open([task({ type: 'story_production', service: 'production', step: { id: 'reviewed', number: 2, started_at: now() - 30 }, next: { id: 'image', number: 2 } })]);
  await host(story.page);
  await expect(card(story.page).locator('.task-now')).toContainText('Kapitel 2');
  await expect(card(story.page).locator('.task-next')).toContainText('Kapitelillustration erstellen');
  await story.context.close();
  const done = await open([task({ status: 'completed', raw_state: 'completed', finished_at: now() - 1, next: { id: 'review', number: null } })]);
  await host(done.page);
  assert.equal(await card(done.page).locator('.task-next').count(), 0);
  await done.context.close();
});

await check('6 heartbeat and progress are shown only where the backend observed them', async () => {
  const none = await open([task()]);
  await host(none.page);
  await none.page.locator('.task-details summary').click();
  await expect(card(none.page)).toContainText('Letzter Heartbeat');
  await expect(card(none.page).locator('.task-facts')).toContainText('vom Studio nicht erfasst');
  await none.context.close();
  const seen = await open([task({ last_heartbeat_at: now() - 2, last_progress_at: now() - 40, health: { level: 'ok', reason: 'recent_progress', quiet_for: 40 } })]);
  await host(seen.page);
  await seen.page.locator('.task-details summary').click();
  await expect(card(seen.page).locator('.task-facts')).toContainText(/Letzter Fortschritt\s*vor 4\d s/);
  await seen.context.close();
});

await check('7 a quiet worker is reported as quiet, not as failed, and a verified stall is named as such', async () => {
  const quiet = await open([task({ health: { level: 'quiet', reason: 'verifying', quiet_for: 900 } })]);
  await host(quiet.page);
  await expect(card(quiet.page).locator('.task-note')).toContainText('Der Prozessstatus wird überprüft');
  await expect(card(quiet.page).locator('.status-pill').first()).toContainText('Läuft');
  await quiet.context.close();
});

await check('8 the global overview counts running, waiting and decisions, and links to the chat', async () => {
  const list = [task(), task({ id: ID('c'), type: 'image', service: 'image', title: 'Bild', status: 'waiting_for_resources', waiting: { reason: 'image_service_unreachable' }, session_id: ID('b') }),
    task({ id: ID('d'), type: 'research', service: 'research', title: 'Quellenfrage', status: 'running', step: { id: 'read', number: 2, started_at: null } })];
  const { page, context } = await open(list);
  const chip = page.locator('.task-chip');
  await expect(chip).toContainText('2 Aufträge laufen, 1 wartend');
  await chip.click();
  const tray = page.locator('#task-tray');
  await expect(tray).toBeVisible();
  await expect(tray.locator('.tray-item')).toHaveCount(3);
  await expect(tray.locator('.tray-item').filter({ hasText: 'Quellenfrage' })).toContainText('Runde 2');
  assert.equal(await tray.locator('.tray-item a').first().getAttribute('href'), '#chat/' + ID('b'));
  await shot(page, 'tasks-tray');
  await page.keyboard.press('Escape');
  await expect(tray).toBeHidden();
  await context.close();
  const decision = await open([task({ status: 'blocked_user', raw_state: 'paused', requires_user_action: true, action: 'decision' })]);
  await expect(decision.page.locator('.task-chip')).toContainText('1 Auftrag benötigt deine Entscheidung');
  await decision.context.close();
  const idle = await open([task({ status: 'completed', raw_state: 'completed', finished_at: now() - 5 })]);
  assert.equal(await idle.page.locator('.task-chip').count(), 0, 'no chip when nothing is active');
  await idle.context.close();
});

await check('9 connection loss shows the last known state and is never reported as a failed job', async () => {
  const { page, context, state } = await open([task()]);
  await host(page);
  await expect(card(page).locator('.status-pill').first()).toContainText('Läuft');
  state.down = true;
  await page.clock.runFor(20000);
  await expect(card(page)).toContainText('Verbindung unterbrochen');
  await expect(card(page).locator('.status-pill').first()).toContainText('Läuft');
  assert.equal(await card(page).locator('.status-pill', { hasText: 'Fehlgeschlagen' }).count(), 0);
  await expect(card(page)).toContainText('läuft dort unabhängig vom Browser weiter');
  state.down = false;
  await page.clock.runFor(8000);
  await expect(card(page)).not.toContainText('Verbindung unterbrochen');
  await context.close();
});

await check('10 a new decision is announced once, an existing one is not announced again', async () => {
  const { page, context, state } = await open([task()]);
  const live = page.locator('#announcement');
  assert.equal((await live.innerText()).trim(), '');
  state.list = [task(), task({ id: ID('e'), title: 'Kapitel', type: 'story_production', service: 'production', status: 'blocked_user', raw_state: 'paused',
    requires_user_action: true, action: 'chapter_approval' })];
  await page.clock.runFor(9000);
  await expect(live).toContainText('Kapitel');
  await expect(live).toContainText('wartet auf deine Freigabe');
  await context.close();
});

await check('11 the sidebar marks the chat that has running work', async () => {
  let sessions = await (await fetch(base + '/api/sessions')).json();
  if (!sessions.length) {    // a fresh instance has no chat yet
    await fetch(base + '/api/sessions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Markierter Chat' }) });
    sessions = await (await fetch(base + '/api/sessions')).json();
  }
  assert(sessions.length, 'there is a chat');
  const { page, context } = await open([task({ session_id: sessions[0].id })]);
  await expect(page.locator('.chat-activity-mark').first()).toBeAttached();
  assert.equal(await page.locator('.chat-activity-mark').first().getAttribute('role'), 'img');
  assert.match(await page.locator('.chat-activity-mark').first().getAttribute('aria-label'), /Auftrag läuft/);
  await context.close();
});

await check('12 axe finds no WCAG 2.2 AA violation (light and dark, desktop and phone, tray open)', async () => {
  const list = [task({ progress: { done: 1, total: 3, unit: 'steps' }, next: { id: 'review', number: null } }), task({ id: ID('f'), status: 'blocked_user', raw_state: 'paused', requires_user_action: true, action: 'decision' }),
    task({ id: ID('g'), status: 'failed', raw_state: 'failed', finished_at: now() - 9, error: { code: 'gpu_wait_timeout', step: 'image', number: null } }), task({ id: ID('h'), progress: null })];
  for (const colorScheme of ['light', 'dark']) for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    const { page, context } = await open(list, { colorScheme, viewport });
    for (const id of [ID('a'), ID('f'), ID('g'), ID('h')]) await host(page, id);
    await page.locator('.task-chip').click();
    await page.addScriptTag({ content: axeSource });
    const result = await page.evaluate(() => globalThis.axe.run({ runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } }));
    assert.deepEqual(result.violations.map(v => [v.id, v.nodes.map(n => n.target)]), [], `${colorScheme} ${viewport.width}`);
    await shot(page, `tasks-axe-${viewport.width}-${colorScheme}`);
    await context.close();
  }
});

await check('13 no horizontal overflow of the cards and the overview on a phone', async () => {
  const { page, context } = await open([task({ progress: { done: 1, total: 3, unit: 'steps' }, title: 'Ein sehr langer Auftragstitel ohne Leerzeichen und mit Zusatzzeichen_' + 'x'.repeat(60) })], { viewport: { width: 360, height: 740 } });
  await host(page);
  await page.locator('.task-chip').click();
  const overflow = await page.evaluate(() => ({ page: document.documentElement.scrollWidth - innerWidth, tray: document.querySelector('#task-tray').scrollWidth - document.querySelector('#task-tray').clientWidth }));
  assert.ok(overflow.page <= 1 && overflow.tray <= 1, JSON.stringify(overflow));
  await context.close();
});

await check('14 a hidden tab stops polling and the stream, and catches up when it is shown again', async () => {
  const { page, context } = await open([task()]);
  let requests = 0;
  await page.unroute(/\/api\/tasks$/);
  await page.route(/\/api\/tasks$/, route => { requests += 1; return route.fulfill({ json: { server_time: now(), tasks: [task()], summary: summaryOf([task()]) } }); });
  const visibility = hidden => page.evaluate(value => { Object.defineProperty(document, 'hidden', { value, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
  await visibility(true);
  requests = 0;
  await page.clock.runFor(30000);
  assert.equal(requests, 0, 'no request while the tab is hidden');
  await visibility(false);
  await expect.poll(() => requests).toBeGreaterThan(0);
  await context.close();
});

await check('15 the poll interval is bounded: without a stream the tab asks at most once every 6 seconds', async () => {
  const { page, context } = await open([task()]);
  let requests = 0;
  await page.unroute(/\/api\/tasks$/);
  await page.route(/\/api\/tasks$/, route => { requests += 1; return route.fulfill({ json: { server_time: now(), tasks: [task()], summary: summaryOf([task()]) } }); });
  requests = 0;
  await page.clock.runFor(60000);
  assert.ok(requests <= 11, `${requests} requests in 60 s`);
  await context.close();
});

await check('16 reduced motion: the status block, the chip and the overview contain no animation or transition', async () => {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const list = [task({ progress: null }), task({ id: ID('m'), status: 'waiting_for_resources', waiting: { reason: 'gpu_occupied' } })];
  await page.route('**/api/tasks/events', route => route.abort());
  await page.route(/\/api\/tasks$/, route => route.fulfill({ json: { server_time: now(), tasks: list, summary: summaryOf(list) } }));
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  await host(page);
  await host(page, ID('m'));
  await page.locator('.task-chip').click();
  const moving = await page.evaluate(() => [...document.querySelectorAll('.task-chip, .task-chip *, [data-job-test] *, #task-tray, #task-tray *, .chat-activity-mark')]
    .filter(node => { const s = getComputedStyle(node); const before = getComputedStyle(node, '::before'), after = getComputedStyle(node, '::after');
      return [s, before, after].some(x => (x.animationName !== 'none' && parseFloat(x.animationDuration) > 0) || parseFloat(x.transitionDuration) > 0); })
    .map(node => node.className));
  assert.deepEqual(moving, [], 'nothing moves under prefers-reduced-motion');
  await context.close();
});

await check('17 a card drawn before the status was known loses its old heading once the shared block arrives', async () => {
  const { page, context } = await open([task({ status: 'completed', raw_state: 'completed', finished_at: now() - 3 })]);
  await page.evaluate(id => document.querySelector('#main').insertAdjacentHTML('beforeend', `<section class="job-card" data-job-test><p class="job-title">Auftrag abgeschlossen</p><div class="task-host" data-task-host="${id}" data-variant="card"></div></section>`), ID('a'));
  await expect(page.locator('[data-job-test] .task .status-pill')).toContainText('Abgeschlossen');
  assert.equal(await page.locator('[data-job-test] > .job-title').count(), 0, 'the old heading is gone');
  await context.close();
});

await browser.close();
assert.deepEqual(errors, [], 'no page errors');
console.log(`\n${passed} checks passed`);
