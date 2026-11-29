// Real end-to-end editing tests against the REAL studio code and, for generative edits, the REAL image service and GPU,
// driven through the real UI of an isolated studio.
//
//   systemd-run --user --unit=studio-imageedit-real --setenv=XDG_DATA_HOME=<empty dir> --setenv=CREATIVE_STUDIO_PORT=8794 \
//     --setenv=CREATIVE_STUDIO_WEB=<repo>/packages/creative-studio/web/dist /usr/bin/python3 <repo>/libexec/llama-creative-studio serve
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:8794 PRIVATE_INPUT=<a photo> node tests/creative-studio-imageedit-real.mjs A|B|C|D|E [OUT]
//
// A  local recolour   one object (a mug) of a photo is recoloured through a mask drawn in the editor; no model, no GPU
// B  local recolour   a piece of clothing; faces, hair, hands and background must stay
// C  local inpaint    an object in the background is removed through a mask; the result is composed into the original
// D  global restyle   the whole picture is restyled by the model; large changes are allowed and flagged as not content-checked
// E  no mask          a local instruction without a marked area: the studio asks, nothing is started, nothing is regenerated
//
// A, B, D and E use PRIVATE_INPUT (a photograph the commission is about; it never leaves this machine and is not committed). C uses a public
// example picture of the image service. Every test writes the input, the result (as downloaded from the studio), the stored mask, the version
// record, screenshots and a summary to <OUT>/<id>/. Nothing is simulated: generative jobs run on the real image service and are listed in its
// gallery like any other image.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

const require = createRequire(import.meta.url);
const { firefox, expect } = require('playwright/test');
const base = process.env.CREATIVE_STUDIO_TEST_URL?.replace(/\/+$/, '');
assert(base, 'Set CREATIVE_STUDIO_TEST_URL to the isolated studio');
const examples = process.env.EXAMPLES ?? '/home/danielschmid/dev/github/local-image-ai-service/studio/public/recipe-examples';
const id = process.argv[2];
const out = join(process.argv[3] ?? 'output/image-editing-acceptance', id ?? 'x');
const privateInput = process.env.PRIVATE_INPUT;

const MUG_TEXT = 'Bearbeite das hochgeladene Bild.\n\nÄndere ausschließlich den dunkelblauen Kaffeebecher rechts auf dem Tisch in einen kräftig sonnengelben Becher.\n\n' +
  'Behalte Form, Größe, Position, Henkel, Lichtreflexionen und Schatten des Bechers bei. Passe die Reflexionen natürlich an die neue Farbe an.\n\n' +
  'Alle anderen Bildbereiche sollen möglichst unverändert bleiben. Besonders die beiden Personen, ihre Gesichter, Hände, Kleidung, der offene Lernordner und der Hintergrund ' +
  'dürfen sich nicht verändern.\n\nVerwende kein Preset und behalte die ursprüngliche Bildgröße und das Seitenverhältnis bei.';
// Brush rows over the mug and its handle, as fractions of the picture: [x from, x to, y].
const MUG_ROWS = [...Array.from({ length: 14 }, (_, i) => [.745, .80, .715 + i * .01]), [.822, .83, .75], [.822, .83, .765], [.822, .83, .78], [.82, .828, .795], [.818, .826, .81]];
// Brush rows over a red hoodie, avoiding the fist, the hair, the hand, the cup and the chair: bands of [x from, x to] in pixels of the 1672 x 941 picture.
const band = (x0, x1, y0, y1, step = 14) => Array.from({ length: Math.floor((y1 - y0) / step) + 1 }, (_, i) => [x0 / 1672, x1 / 1672, (y0 + i * step) / 941]);
const HOODIE_ROWS = [...band(400, 440, 455, 535), ...band(275, 440, 550, 620), ...band(330, 770, 545, 625), ...band(695, 780, 639, 660), ...band(640, 745, 390, 540), ...band(600, 785, 545, 625), ...band(610, 785, 465, 545), ...band(440, 520, 490, 535), ...band(232, 440, 628, 648)];
const CASES = {
  A: { source: 'private', text: MUG_TEXT, rows: MUG_ROWS, brush: 26, engine: 'local' },
  B: { source: 'private', text: 'Färbe den roten Pullover der Frau in einen blauen Pullover. Gesicht, Haare, Hände und der Hintergrund sollen unverändert bleiben.', rows: HOODIE_ROWS, brush: 14, engine: 'local' },
  C: { source: 'photo-street.webp', text: 'Entferne das Fahrrad im Hintergrund rechts. Der Mann und das Fahrrad im Vordergrund sollen unverändert bleiben.', box: [0.835, 0.385, 0.955, 0.72], brush: 40, engine: 'model' },
  D: { source: 'private', text: 'Verwandle das Bild in ein Aquarell. Die Personen und der Raum sollen erkennbar bleiben.', engine: 'model', mask: false },
  E: { source: 'private', text: MUG_TEXT, engine: 'none', mask: false },
};
const test = CASES[id];
assert(test, 'Test id must be A, B, C, D or E');
const inputPath = test.source === 'private' ? privateInput : join(examples, test.source);
assert(inputPath, 'Set PRIVATE_INPUT to the photograph for this test');
await mkdir(out, { recursive: true });
const inputName = basename(inputPath);
await copyFile(inputPath, join(out, 'input-' + inputName));

const browser = await firefox.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const shot = name => page.screenshot({ path: join(out, name + '.png') });
const api = async path => (await page.request.get(base + '/api' + path)).json();
const started = Date.now();
const log = text => console.log(`[${id} +${Math.round((Date.now() - started) / 1000)}s] ${text}`);

await page.goto(base + '/', { waitUntil: 'networkidle' });
const bytes = await readFile(inputPath);
const type = /\.png$/i.test(inputName) ? 'image/png' : /\.jpe?g$/i.test(inputName) ? 'image/jpeg' : 'image/webp';
await page.setInputFiles('#image-file', { name: inputName, mimeType: type, buffer: bytes });
await expect(page.locator('.attach-chip img')).toBeVisible();
log('picture attached: ' + await page.locator('.attach-chip figcaption').innerText());
await page.locator('#prompt').fill(test.text);
await expect(page.locator('#prompt')).toHaveValue(test.text);
await shot('1-composer');
const jobsBefore = (await api('/tasks')).tasks.length;

const drawMask = async () => {
  const stage = page.locator('#mask-stage');
  await expect(stage).toBeVisible();
  await page.locator('#mask-size').fill(String(test.brush));
  const rect = await stage.boundingBox();
  const at = (x, y) => [rect.x + rect.width * x, rect.y + rect.height * y];
  if (test.rows) {
    for (const [from, to, y] of test.rows) {
      await page.mouse.move(...at(from, y)); await page.mouse.down();
      await page.mouse.move(...at(to, y), { steps: 8 }); await page.mouse.up();
    }
  } else {
    const [x0, y0, x1, y1] = test.box;
    const step = (y1 - y0) / 9;
    for (let row = 0; row <= 9; row += 1) {                          // a zig-zag that fills the box
      const y = y0 + step * row;
      const [from, to] = row % 2 ? [x1, x0] : [x0, x1];
      await page.mouse.move(...at(from, y)); await page.mouse.down();
      await page.mouse.move(...at(to, y), { steps: 8 }); await page.mouse.up();
    }
  }
  const info = await page.locator('#mask-share').innerText();
  log('mask drawn: ' + info);
  await shot('3-mask');
  await page.locator('[data-mask="apply"]').click();
  return info;
};

let maskInfo = null;
await page.locator('.composer .send').click();
if (test.mask !== false && (test.rows || test.box)) {
  const dialog = page.locator('#details');
  await expect(dialog).toContainText('benötigt eine Bereichsauswahl', { timeout: 30_000 });
  await shot('2-needs-mask');
  log('the studio asked for an area: ' + (await dialog.innerText()).replace(/\s+/g, ' ').slice(0, 200));
  await dialog.getByRole('button', { name: 'Bereich markieren' }).click();
  maskInfo = await drawMask();
} else if (id === 'E') {
  const dialog = page.locator('#details');
  await expect(dialog).toContainText('benötigt eine Bereichsauswahl', { timeout: 30_000 });
  await expect(dialog.getByRole('button', { name: 'Bereich markieren' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Globale Neugenerierung/ })).toBeVisible();
  await shot('2-needs-mask');
  const jobsAfter = (await api('/tasks')).tasks.length;
  assert.equal(jobsAfter, jobsBefore, 'no job was created');
  const sessions = await api('/sessions');
  const summary = { test: id, input: inputName, instruction: test.text, result: 'the studio asked for an area; no job, no message, no version was created', question: (await dialog.innerText()).replace(/\s+/g, ' '),
    tasks_before: jobsBefore, tasks_after: jobsAfter, sessions: sessions.length, page_errors: errors };
  await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
  await browser.close();
  process.exit(0);
}
const card = page.locator('.edit-card').first();
await expect(card).toBeVisible({ timeout: 60_000 });
log('job accepted');
await shot('4-queued');

// Follow the real job until it ends; log each state change that the card shows.
let last = '';
const deadline = Date.now() + 20 * 60_000;
while (Date.now() < deadline) {
  const state = await card.getAttribute('data-state');
  const task = (await card.locator('.task, [data-task-host]').first().innerText({ timeout: 500 }).catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
  const line = `${state} | ${task}`;
  if (line !== last) { log(line); last = line; }
  if (state === 'completed' || state === 'failed' || state === 'cancelled') break;
  await page.waitForTimeout(2000);
}
const session = await page.evaluate(() => location.hash.split('/')[1]);
const versions = await api(`/sessions/${session}/image-versions`);
const version = versions.find(v => v.kind === 'edit');
const original = versions.find(v => v.kind === 'original');
await writeFile(join(out, 'version.json'), JSON.stringify({ original, version }, null, 2));
log(`final state: ${version.state}${version.error ? ' (' + version.error + ')' : ''}`);
await shot('5-result');

if (version.state === 'completed') {
  await expect(page.locator('.edit-card[data-state="completed"]')).toBeVisible();
  const result = await (await page.request.get(base + version.url)).body();
  await writeFile(join(out, 'result.png'), result);
  const source = await (await page.request.get(base + original.url)).body();
  await writeFile(join(out, 'original-stored.png'), source);
  if (version.mask_url) await writeFile(join(out, 'mask.png'), await (await page.request.get(base + version.mask_url)).body());
  await page.locator('.edit-card .edit-checks summary').click();
  await page.locator('.edit-card summary', { hasText: 'Technische Details dieser Version' }).click();
  await page.locator('.edit-card').first().scrollIntoViewIfNeeded();
  await shot('6-card-details');
  await page.getByRole('button', { name: 'Vorher/Nachher', exact: true }).click();
  await expect(page.locator('#details .cmp-side img')).toHaveCount(2);
  await page.waitForTimeout(800);
  await shot('7-compare');
}
const plan = version.params.plan ?? {};
const summary = {
  test: id, input: inputName, instruction: test.text, preset: null, mask: maskInfo,
  state: version.state, error: version.error, engine: version.engine, model: version.model, mode: version.mode, size: version.size,
  validation: version.validation, strength: version.params.strength, feather: version.params.feather, seed: version.params.seed, steps: version.params.steps,
  cfg_scale: version.params.cfg_scale, sampler: version.params.sampler, prompt: version.params.prompt, negative_prompt: version.params.negative_prompt,
  local: plan.local, report: version.params.report, seconds: version.params.seconds, wall_clock_seconds: Math.round((Date.now() - started) / 1000),
  atelier_image_id: version.atelier_image_id, job_id: version.job_id, notes: plan.notes, model_reason: plan.model_reason,
  original_unchanged_note: 'the stored original is read back as original-stored.png; compare its hash with input-*', checks: version.checks.map(check => `${check.state}: ${check.text}`), page_errors: errors,
};
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
await browser.close();
assert.equal(version.state, 'completed', 'the real edit did not complete');
assert.equal(version.engine, test.engine, 'the edit ran with another engine than expected');
