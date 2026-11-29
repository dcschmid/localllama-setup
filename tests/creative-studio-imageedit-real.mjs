// Real end-to-end editing tests against the REAL image service and GPU, driven through the real UI of an isolated studio.
//
//   systemd-run --user --unit=studio-imageedit-real --setenv=XDG_DATA_HOME=<empty dir> --setenv=CREATIVE_STUDIO_PORT=8794 \
//     --setenv=CREATIVE_STUDIO_WEB=<repo>/packages/creative-studio/web/dist /usr/bin/python3 <repo>/libexec/llama-creative-studio serve
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:8794 node tests/creative-studio-imageedit-real.mjs A|B|C [OUT]
//
// A  no preset      one existing picture, only the lighting is changed by a plain instruction
// B  with preset    one existing picture is restyled with a visual profile
// C  local edit     an object in the background is removed through a mask drawn in the editor
//
// Every test writes the input, the result (as downloaded from the studio), the stored version record, screenshots and a summary to <OUT>/<id>/.
// Nothing is simulated: the jobs run on the real image service and are listed in its gallery like any other image.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { firefox, expect } = require('playwright/test');
const base = process.env.CREATIVE_STUDIO_TEST_URL?.replace(/\/+$/, '');
assert(base, 'Set CREATIVE_STUDIO_TEST_URL to the isolated studio');
const examples = process.env.EXAMPLES ?? '/home/danielschmid/dev/github/local-image-ai-service/studio/public/recipe-examples';
const id = process.argv[2];
const out = join(process.argv[3] ?? 'output/image-editing-acceptance', id ?? 'x');
const CASES = {
  A: { input: 'photo-landscape.webp', text: 'Ändere nur die Beleuchtung: Es soll Nacht sein, mit hellem Mondlicht. Die Landschaft bleibt gleich.', preset: '' },
  B: { input: 'photo-interior.webp', text: 'Gestalte das Bild um. Der Raum und die Möbel bleiben erhalten.', preset: 'Low-Poly Concept Art' },
  C: { input: 'photo-street.webp', text: 'Entferne das Fahrrad im Hintergrund rechts. Der Mann und das Fahrrad im Vordergrund sollen unverändert bleiben.', preset: '',
    mask: { box: [0.835, 0.385, 0.955, 0.72], brush: 40 } },
};
const test = CASES[id];
assert(test, 'Test id must be A, B or C');
await mkdir(out, { recursive: true });
await copyFile(join(examples, test.input), join(out, 'input-' + test.input));

const browser = await firefox.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 1000 } })).newPage();
const errors = [];
page.on('pageerror', error => errors.push(error.message));
const shot = name => page.screenshot({ path: join(out, name + '.png') });
const api = async path => (await page.request.get(base + '/api' + path)).json();
const started = Date.now();
const log = text => console.log(`[${id} +${Math.round((Date.now() - started) / 1000)}s] ${text}`);

await page.goto(base + '/', { waitUntil: 'networkidle' });
const bytes = await readFile(join(examples, test.input));
await page.setInputFiles('#image-file', { name: test.input, mimeType: 'image/webp', buffer: bytes });
await expect(page.locator('.attach-chip img')).toBeVisible();
log('picture attached: ' + await page.locator('.attach-chip figcaption').innerText());
if (test.preset) {
  await page.locator('#edit-preset').selectOption({ label: test.preset });
  log('preset chosen: ' + test.preset);
}
await page.locator('#prompt').fill(test.text);
await expect(page.locator('#prompt')).toHaveValue(test.text);
await shot('1-composer');

let maskInfo = null;
await page.locator('.composer .send').click();
if (test.mask) {
  const dialog = page.locator('#details');
  await expect(dialog).toContainText('brauche ich eine markierte Fläche', { timeout: 30_000 });
  await shot('2-needs-mask');
  await dialog.getByRole('button', { name: 'Fläche markieren' }).click();
  const stage = page.locator('#mask-stage');
  await expect(stage).toBeVisible();
  await page.locator('#mask-size').fill(String(test.mask.brush));
  const rect = await stage.boundingBox();
  const [x0, y0, x1, y1] = test.mask.box;
  const at = (x, y) => [rect.x + rect.width * x, rect.y + rect.height * y];
  const step = (y1 - y0) / 9;
  for (let row = 0; row <= 9; row += 1) {                          // a zig-zag that fills the box
    const y = y0 + step * row;
    const [from, to] = row % 2 ? [x1, x0] : [x0, x1];
    await page.mouse.move(...at(from, y)); await page.mouse.down();
    await page.mouse.move(...at(to, y), { steps: 8 }); await page.mouse.up();
  }
  maskInfo = await page.locator('#mask-share').innerText();
  log('mask drawn: ' + maskInfo);
  await shot('3-mask');
  await page.locator('[data-mask="apply"]').click();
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
  const task = (await card.locator('.task, [data-task-host]').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 160);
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
  await page.locator('.edit-card .edit-checks summary').click();
  await page.locator('.edit-card summary', { hasText: 'Einstellungen dieser Version' }).click();
  await page.locator('.edit-card').first().scrollIntoViewIfNeeded();
  await shot('6-card-details');
  await page.getByRole('button', { name: 'Vergleichen', exact: true }).click();
  await expect(page.locator('#details .cmp-side img')).toHaveCount(2);
  await page.waitForTimeout(800);
  await shot('7-compare');
}
const summary = {
  test: id, input: test.input, instruction: test.text, preset: test.preset || null, mask: maskInfo,
  state: version.state, error: version.error, model: version.model, mode: version.mode, size: version.size,
  strength: version.params.strength, feather: version.params.feather, seed: version.params.seed, steps: version.params.steps,
  cfg_scale: version.params.cfg_scale, sampler: version.params.sampler, prompt: version.params.prompt, negative_prompt: version.params.negative_prompt,
  seconds_in_service: version.params.seconds, wall_clock_seconds: Math.round((Date.now() - started) / 1000), atelier_image_id: version.atelier_image_id,
  job_id: version.job_id, notes: version.params.plan?.notes, model_reason: version.params.plan?.model_reason,
  checks: version.checks.map(check => `${check.state}: ${check.text}`), page_errors: errors,
};
await writeFile(join(out, 'summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
await browser.close();
assert.equal(version.state, 'completed', 'the real edit did not complete');
