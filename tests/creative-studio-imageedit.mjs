// Firefox test of editing pictures in the chat: upload (file, drag and drop, paste), the optional style, the mask editor, results,
// versions, comparison, failures and accessibility. It runs against a real studio with a stand-in for the image service.
//
//   python3 tests/creative-studio-imageedit.py --serve-fixture 18740       # studio on 18740, stand-in control on 18741
//   NODE_PATH=<playwright node_modules> CREATIVE_STUDIO_TEST_URL=http://127.0.0.1:18740 node tests/creative-studio-imageedit.mjs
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
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, 'imageedit-' + name + '.png') }); };
const fake = async command => (await page.request.post(control + command)).json();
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

// A picture made in the page itself: a red box on the left and a blue disc on the right, in any format the browser can encode.
const picture = (width, height, type = 'image/png') => page.evaluate(([w, h, t]) => {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const context = canvas.getContext('2d');
  context.fillStyle = '#c8d2dc'; context.fillRect(0, 0, w, h);
  context.fillStyle = '#b43c3c'; context.fillRect(w * .15, h * .25, w * .35, h * .45);
  context.fillStyle = '#3c78c8'; context.beginPath(); context.ellipse(w * .75, h * .5, w * .15, h * .2, 0, 0, 7); context.fill();
  return new Promise(resolve => canvas.toBlob(blob => blob.arrayBuffer().then(buffer => resolve(Array.from(new Uint8Array(buffer)))), t, 0.92));
}, [width, height, type]);
const file = async (name, type, width = 1200, height = 900) => ({ name, mimeType: type, buffer: Buffer.from(await picture(width, height, type)) });

const fresh = async (path = '/') => {
  await page.goto('about:blank');
  await page.goto(base + path, { waitUntil: 'networkidle' });
  await expect(page.locator('#composer')).toBeVisible();
};
const attach = async (spec, expected = true) => {
  await page.setInputFiles('#image-file', spec);
  if (expected) await expect(page.locator('.attach-chip img')).toBeVisible();
};
const typeText = async text => {
  await page.locator('#prompt').fill(text);
  await expect(page.locator('#prompt')).toHaveValue(text);
};
const send = () => page.locator('.composer .send').click();
const imageLoaded = locator => locator.evaluate(img => img.complete && img.naturalWidth > 0);
// A picture counts as there when the browser decoded it, not when its box exists.
const loaded = async (locator, message = 'picture decoded') => { await expect.poll(() => imageLoaded(locator), { message, timeout: 15_000 }).toBe(true); };
const waitForResult = async (timeout = 40_000) => {
  await expect(page.locator('.edit-card[data-state="completed"]').last()).toBeVisible({ timeout });
};
const sessionFromUrl = () => page.evaluate(() => location.hash.split('/')[1]);

await check('1 a PNG is attached from the file chooser: preview, size, ratio, no preset by default, remove', async () => {
  await fresh();
  await expect(page.locator('[data-action="attach-image"]')).toBeVisible();
  await attach(await file('urlaub.png', 'image/png', 1200, 900));
  await loaded(page.locator('.attach-chip img'));
  await expect(page.locator('.attach-chip figcaption')).toContainText('urlaub.png');
  await expect(page.locator('.attach-chip figcaption')).toContainText('1200 × 900');
  await expect(page.locator('.attach-chip figcaption')).toContainText('4:3');
  assert.equal(await page.locator('#edit-preset').inputValue(), '', 'no preset is selected');
  assert.equal(await page.locator('#edit-preset option:checked').textContent(), 'Kein Preset');
  await expect(page.locator('#prompt')).toHaveAttribute('placeholder', 'Was soll am Bild geändert werden?');
  await shot('01-attached');
  await page.locator('[data-action="remove-attachment"]').click();
  await expect(page.locator('.attach')).toHaveCount(0);
  await expect(page.locator('#prompt')).toBeFocused();
});

await check('2 JPEG and WebP are accepted too', async () => {
  for (const [name, type] of [['foto.jpg', 'image/jpeg'], ['bild.webp', 'image/webp']]) {
    await attach(await file(name, type, 900, 600));
    await expect(page.locator('.attach-chip figcaption')).toContainText(name);
    await expect(page.locator('.attach-chip figcaption')).toContainText('3:2');
    await page.locator('[data-action="remove-attachment"]').click();
  }
});

await check('3 a picture dropped on the page is attached and the drop zone shows itself', async () => {
  const bytes = await picture(800, 800);
  await page.evaluate(async bytes => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], 'abgelegt.png', { type: 'image/png' }));
    const target = document.querySelector('#composer');                      // the browser always aims a drag at an element
    target.dispatchEvent(new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true }));
    globalThis.__zone = document.querySelector('main').classList.contains('drop-active');
    target.dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, bytes);
  assert.equal(await page.evaluate(() => globalThis.__zone), true);
  await expect(page.locator('.attach-chip figcaption')).toContainText('abgelegt.png');
  await expect(page.locator('main.drop-active')).toHaveCount(0);
  await page.locator('[data-action="remove-attachment"]').click();
});

await check('4 a picture pasted from the clipboard is attached; pasted text stays text', async () => {
  const bytes = await picture(640, 480);
  await page.locator('#prompt').focus();
  await page.evaluate(bytes => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(bytes)], 'image.png', { type: 'image/png' }));
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    document.querySelector('#prompt').dispatchEvent(event);
  }, bytes);
  await expect(page.locator('.attach-chip img')).toBeVisible();
  await page.locator('[data-action="remove-attachment"]').click();
  const kept = await page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'nur Text');
    const event = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    document.querySelector('#prompt').dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.equal(kept, false);
  await expect(page.locator('.attach')).toHaveCount(0);
});

await check('5 an invalid file, a text file and a file that is too large are refused with a reason', async () => {
  await attach({ name: 'kein-bild.png', mimeType: 'image/png', buffer: Buffer.from('<html>kein Bild</html>') }, false);
  await expect(page.locator('.attach-error')).toContainText('kein lesbares Bild');
  await expect(page.locator('.attach-chip')).toHaveCount(0);
  await attach({ name: 'notiz.txt', mimeType: 'text/plain', buffer: Buffer.from('hallo') }, false);
  await expect(page.locator('.attach-error')).toContainText('nicht unterstützt');
  await attach({ name: 'riesig.png', mimeType: 'image/png', buffer: Buffer.alloc(13 * 1024 * 1024, 1) }, false);
  await expect(page.locator('.attach-error')).toContainText('zu groß');
  await expect(page.locator('.attach-chip')).toHaveCount(0);
  assert.equal(await page.locator('.attach-error').getAttribute('role'), 'alert');
});

let session = '';
await check('6 a plain instruction without a preset edits the picture in the chat', async () => {
  await fresh();
  await attach(await file('strand.png', 'image/png', 1600, 1200));
  await typeText('Ändere nur die Beleuchtung zu Sonnenuntergang.');
  await send();
  await expect(page.locator('.message.user .msg-image img').first()).toBeVisible();
  await expect(page.locator('.message.user .msg-image figcaption').first()).toContainText('Original');
  await expect(page.locator('.edit-card').first()).toBeVisible();
  await waitForResult();
  const card = page.locator('.edit-card[data-state="completed"]').last();
  await loaded(card.locator('.edit-result img'));
  await expect(card.locator('.edit-result figcaption')).toContainText('Variante 1');
  await expect(card.locator('.edit-result figcaption')).toContainText('1024 × 768');
  for (const name of ['Original ansehen', 'Vorher/Nachher', 'Erneut bearbeiten', 'In Bibliothek öffnen']) await expect(card.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Herunterladen' })).toHaveAttribute('download', 'variante-1.png');
  await expect(page.locator('.attach')).toHaveCount(0);
  session = await sessionFromUrl();
  await shot('06-result');
});

await check('7 the picture, the result and the version survive a reload of the browser', async () => {
  await page.goto('about:blank');
  await page.goto(base + '/#chat/' + session, { waitUntil: 'networkidle' });
  await waitForResult();
  await loaded(page.locator('.message.user .msg-image img').first());
  await loaded(page.locator('.edit-card .edit-result img').last());
  const versions = await api('GET', `/sessions/${session}/image-versions`);
  assert.deepEqual(versions.map(v => v.label), ['Original', 'Variante 1']);
});

await check('8 the checks and the settings of a version are shown, without invented quality claims', async () => {
  const card = page.locator('.edit-card[data-state="completed"]').last();
  await card.locator('.edit-checks summary').click();
  await expect(card.locator('.edit-checks')).toContainText('Die hochgeladene Vorlage wurde verwendet');
  await expect(card.locator('.edit-checks')).toContainText('Bearbeitungsmodus img2img ausgeführt');
  await expect(card.locator('.edit-checks')).toContainText('Ob die Anweisung inhaltlich erfüllt ist, prüft das Studio nicht');
  await expect(card.locator('.edit-validation')).toContainText('Technisch geprüft: bestanden');
  await expect(card.locator('.edit-validation')).toContainText('Inhalt nicht automatisch geprüft');
  await card.locator('summary', { hasText: 'Technische Details dieser Version' }).click();
  await expect(card.locator('.imgd-facts')).toContainText('Ändere nur die Beleuchtung');
  await expect(card.locator('.imgd-facts')).toContainText('MOSS SFT');
  await expect(card.locator('.imgd-facts')).toContainText('Seed');
  await expect(card.locator('.imgd-facts')).not.toContainText('Preset');
});

await check('9 the comparison shows original and result, switches versions and modes, and downloads', async () => {
  await page.locator('.edit-card[data-state="completed"]').last().getByRole('button', { name: 'Vorher/Nachher', exact: true }).click();
  const dialog = page.locator('#details');
  await expect(dialog.locator('.cmp-side img')).toHaveCount(2);
  await expect(dialog.locator('#cmp-left')).toHaveValue(/./);
  assert.equal(await dialog.locator('#cmp-left option:checked').textContent().then(t => t.split(' – ')[0]), 'Original');
  assert.equal(await dialog.locator('#cmp-right option:checked').textContent().then(t => t.split(' – ')[0]), 'Variante 1');
  await loaded(dialog.locator('.cmp-side img').first()) && await imageLoaded(dialog.locator('.cmp-side img').last());
  await dialog.locator('#cmp-right').selectOption({ label: 'Original' });
  await expect(dialog.locator('.cmp-figure figcaption').nth(1)).toContainText('Original');
  await dialog.locator('#cmp-right').selectOption({ index: 1 });
  await dialog.getByRole('button', { name: 'Schieberegler' }).click();
  await expect(dialog.locator('.cmp-slider')).toBeVisible();
  await dialog.locator('#cmp-range').fill('20');
  assert.match(await dialog.locator('#cmp-over').getAttribute('style'), /inset\(0(px)? 80%/);
  await dialog.getByRole('button', { name: 'Nebeneinander' }).click();
  await dialog.locator('.cmp-zoom').first().click();
  await expect(dialog.locator('.cmp-side')).toHaveAttribute('data-zoomed', 'left');
  await dialog.locator('.cmp-zoom').first().click();
  const link = dialog.locator('.cmp-tree a[download]').last();
  const response = await page.request.get(base + await link.getAttribute('href'));
  assert.equal(response.headers()['content-type'], 'image/png');
  assert.ok((await response.body()).length > 500);
  await shot('09-compare');
  await audit('comparison dialog');
  await dialog.locator('[data-action="cmp-original"]').click();
  assert.equal(await dialog.locator('#cmp-left option:checked').textContent().then(t => t.split(' – ')[0]), 'Original');
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
});

await check('10 the original is looked at on its own and is never replaced', async () => {
  const before = (await api('GET', `/sessions/${session}/image-versions`)).find(v => v.kind === 'original');
  await page.locator('.edit-card[data-state="completed"]').last().getByRole('button', { name: 'Original ansehen' }).click();
  await expect(page.locator('#details .cmp-side img').first()).toBeVisible();
  await page.keyboard.press('Escape');
  const bytes = await (await page.request.get(base + before.url)).body();
  assert.ok(bytes.length > 500);
  const again = await (await page.request.get(base + before.url)).body();
  assert.deepEqual(bytes, again);
});

await check('11 a result is edited again with an optional preset: a new variant below the first one', async () => {
  await page.locator('.edit-card[data-state="completed"]').last().getByRole('button', { name: 'Erneut bearbeiten' }).click();
  await expect(page.locator('.attach-chip img')).toBeVisible();
  await expect(page.locator('#prompt')).toBeFocused();
  const options = await page.locator('#edit-preset option').allTextContents();
  assert.ok(options.includes('Kein Preset') && options.some(t => t.startsWith('Anime')) && options.some(t => t.startsWith('Graphic Novel')), options.join('|'));
  await page.locator('#edit-preset').selectOption({ label: 'Anime · cel shading' });
  await typeText('Mach das schöner.');
  await send();
  await expect(page.locator('.edit-card[data-state="completed"]')).toHaveCount(2, { timeout: 40_000 });
  const card = page.locator('.edit-card[data-state="completed"]').last();
  await expect(card.locator('.edit-result figcaption')).toContainText('Variante 1.1');
  await card.locator('summary', { hasText: 'Technische Details dieser Version' }).click();
  await expect(card.locator('.imgd-facts')).toContainText('Anime · cel shading');
  await expect(card.locator('.imgd-facts')).toContainText('anime illustration');
  const versions = await api('GET', `/sessions/${session}/image-versions`);
  const last = versions.at(-1);
  assert.equal(versions.find(v => v.id === last.parent_id).label, 'Variante 1');
  await shot('11-nested');
});

await check('12 a second variant of the original sits beside the first and the tree stays readable', async () => {
  const versions = await api('GET', `/sessions/${session}/image-versions`);
  const original = versions.find(v => v.kind === 'original');
  await page.locator('.message.user .msg-image button').first().click();
  await expect(page.locator('#details .cmp-tree li')).toHaveCount(3);
  const names = await page.locator('#details .cmp-tree .cmp-name strong').allTextContents();
  assert.deepEqual(names, ['Original', 'Variante 1', 'Variante 1.1']);
  await page.locator('#details [data-action="edit-from"][data-value="' + original.id + '"]').click();
  await expect(page.locator('.attach-chip img')).toBeVisible();
  await typeText('Verwandle das Bild in einen Comic.');
  await send();
  await expect(page.locator('.edit-card[data-state="completed"]')).toHaveCount(3, { timeout: 40_000 });
  assert.deepEqual((await api('GET', `/sessions/${session}/image-versions`)).map(v => v.label), ['Original', 'Variante 1', 'Variante 1.1', 'Variante 2']);
});

await check('13 a generated picture of an earlier answer is edited with "Bild bearbeiten"', async () => {
  const chat = await api('POST', '/sessions', { title: 'Erzeugtes Bild' });
  await api('POST', '/images/generate', { session_id: chat.id, prompt: 'eine Katze auf einem Sofa', size: '1024x768' });
  await page.goto('about:blank');
  await page.goto(base + '/#chat/' + chat.id, { waitUntil: 'networkidle' });
  const button = page.getByRole('button', { name: 'Bild bearbeiten' }).first();
  await expect(button).toBeVisible({ timeout: 40_000 });
  await button.click();
  await expect(page.locator('.attach-chip img')).toBeVisible();
  await expect(page.locator('.attach-chip figcaption')).toContainText('1024 × 768');
  await typeText('Ändere die Farben zu warmen Tönen.');
  await send();
  await waitForResult();
  const versions = await api('GET', `/sessions/${chat.id}/image-versions`);
  assert.deepEqual(versions.map(v => [v.label, v.kind]), [['Original (erzeugtes Bild)', 'generated'], ['Variante 1', 'edit']]);
});

await check('14 a local instruction without a marked area asks for one and does not guess', async () => {
  await fresh();
  await attach(await file('strasse.png', 'image/png', 1600, 1200));
  const before = (await fake('reset')).posts;
  await typeText('Entferne den Transporter im Hintergrund. Die Personen sollen unverändert bleiben.');
  await send();
  const dialog = page.locator('#details');
  await expect(dialog).toContainText('benötigt eine Bereichsauswahl');
  await expect(dialog.getByRole('button', { name: 'Bereich markieren' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Globale Neugenerierung/ })).toBeVisible();
  assert.equal((await fake('reset')).posts, before, 'no job was started');
  await audit('needs-mask question');
  await shot('14-needs-mask');
});

await check('15 the mask editor: brush, size, undo, redo, clear, reset, zoom, pan, preview and the share of the marked area', async () => {
  await page.locator('#details').getByRole('button', { name: 'Bereich markieren' }).click();
  const stage = page.locator('#mask-stage');
  await expect(stage).toBeVisible();
  await expect(page.locator('#mask-share')).toHaveText('Noch nichts markiert.');
  await expect(page.locator('[data-mask="apply"]')).toBeDisabled();
  const rect = await stage.boundingBox();
  const at = (x, y) => [rect.x + rect.width * x, rect.y + rect.height * y];
  const stroke = async (from, to) => {
    await page.mouse.move(...at(...from)); await page.mouse.down();
    await page.mouse.move(...at((from[0] + to[0]) / 2, (from[1] + to[1]) / 2), { steps: 4 }); await page.mouse.move(...at(...to), { steps: 4 }); await page.mouse.up();
  };
  await page.locator('#mask-size').fill('60');
  await stroke([.65, .4], [.85, .6]);
  await expect(page.locator('#mask-share')).toContainText('% der Fläche markiert');
  await expect(page.locator('[data-mask="apply"]')).toBeEnabled();
  const first = await page.locator('#mask-share').textContent();
  await stroke([.2, .2], [.3, .3]);
  const second = await page.locator('#mask-share').textContent();
  assert.notEqual(first, second);
  await page.locator('[data-mask="undo"]').click();
  assert.equal(await page.locator('#mask-share').textContent(), first);
  await page.locator('[data-mask="redo"]').click();
  assert.equal(await page.locator('#mask-share').textContent(), second);
  await page.locator('[data-mask-tool="erase"]').click();
  await expect(page.locator('[data-mask-tool="erase"]')).toHaveAttribute('aria-pressed', 'true');
  await stroke([.2, .2], [.3, .3]);
  await page.locator('[data-mask-tool="paint"]').click();
  assert.equal(await page.locator('#mask-share').textContent(), first, 'the eraser removed the second stroke');
  await page.locator('[data-mask="zoom-in"]').click();
  await page.locator('[data-mask="zoom-in"]').click();
  assert.match(await page.locator('#mask-world').getAttribute('style'), /scale\(1\.5/);
  await page.locator('[data-mask-tool="pan"]').click();
  await page.mouse.move(...at(.5, .5)); await page.mouse.down(); await page.mouse.move(...at(.4, .45), { steps: 4 }); await page.mouse.up();
  assert.doesNotMatch(await page.locator('#mask-world').getAttribute('style'), /translate\(0px, 0px\)/);
  await page.locator('[data-mask-tool="paint"]').click();
  await page.locator('[data-mask="fit"]').click();
  await page.locator('[data-mask="preview"]').click();
  await expect(page.locator('[data-mask="preview"]')).toHaveAttribute('aria-pressed', 'true');
  await shot('15-mask-preview');
  await page.locator('[data-mask="preview"]').click();
  await page.locator('[data-mask="clear"]').click();
  await expect(page.locator('#mask-share')).toHaveText('Noch nichts markiert.');
  await page.locator('[data-mask="undo"]').click();
  assert.equal(await page.locator('#mask-share').textContent(), first);
  await page.locator('[data-mask="reset"]').click();
  await expect(page.locator('#mask-share')).toHaveText('Noch nichts markiert.');
  await shot('15-mask-editor');
  await audit('mask editor');
  await page.locator('[data-mask="cancel"]').click();
  await expect(page.locator('#details')).not.toBeVisible();
  await expect(page.locator('.attach-chip img')).toBeVisible();
  assert.equal(await page.locator('.attach-mask').count(), 0, 'cancelling applies no mask');
});

await check('15b the way from the question to the job: mark the area in the editor, apply, and the edit starts as inpainting', async () => {
  await send();
  await page.locator('#details').getByRole('button', { name: 'Bereich markieren' }).click();
  await expect(page.locator('#mask-stage')).toBeVisible();
  await page.waitForTimeout(600);                                                      // a late "close" of the question must not end the editor
  await expect(page.locator('#mask-stage')).toBeVisible();
  await expect(page.locator('[data-mask="apply"]')).toHaveText('Markierung übernehmen und Bearbeitung starten');
  await page.keyboard.press('Space');
  await page.locator('[data-mask="apply"]').click();
  await expect(page.locator('#details')).not.toBeVisible();
  await expect(page.locator('.edit-card').first()).toBeVisible({ timeout: 20_000 });
  await waitForResult();
  await expect(page.locator('.edit-card[data-state="completed"]').last().locator('.edit-result figcaption')).toContainText('inpaint');
  await expect(page.locator('.attach')).toHaveCount(0);
  await fresh();
  await attach(await file('strasse2.png', 'image/png', 1600, 1200));
  await typeText('Entferne den Transporter im Hintergrund. Die Personen sollen unverändert bleiben.');
  await send();
  await expect(page.locator('#details')).toContainText('benötigt eine Bereichsauswahl');
  await page.locator('#details').getByRole('button', { name: 'Abbrechen' }).click();
  await expect(page.locator('#prompt')).toHaveValue(/Transporter/);
  await expect(page.locator('.attach-chip img')).toBeVisible();
});

await check('16 the mask is exported on the pixels that were drawn, also after zoom and pan', async () => {
  await page.locator('[data-action="edit-mask"]').click();
  const stage = page.locator('#mask-stage');
  await expect(stage).toBeVisible();
  await page.locator('#mask-size').fill('50');
  const rect = await stage.boundingBox();
  await page.mouse.click(rect.x + rect.width * 0.25, rect.y + rect.height * 0.75);          // a single stamp
  await page.locator('[data-mask="zoom-in"]').click();
  await page.locator('[data-mask="zoom-in"]').click();
  await page.locator('[data-mask-tool="pan"]').click();
  await page.mouse.move(rect.x + rect.width * .6, rect.y + rect.height * .5); await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .45, rect.y + rect.height * .4, { steps: 5 }); await page.mouse.up();
  await page.locator('[data-mask-tool="paint"]').click();
  const target = await page.locator('#mask-view').evaluate(canvas => {
    const box = canvas.getBoundingClientRect();
    return { x: box.left + box.width * 0.6, y: box.top + box.height * 0.3, fx: 0.6, fy: 0.3, visible: box.left + box.width * 0.6 > 0 };
  });
  const inside = await stage.boundingBox();
  assert.ok(target.x > inside.x && target.x < inside.x + inside.width && target.y > inside.y && target.y < inside.y + inside.height, 'the target is on screen');
  await page.mouse.click(target.x, target.y);                                                // a second stamp on a known picture position
  await page.locator('[data-mask="apply"]').click();
  await expect(page.locator('.attach-mask')).toContainText('Fläche markiert');
  const sent = new Promise(resolve => page.once('request', function listen(request) {
    if (request.url().endsWith('/api/images/edit') && request.method() === 'POST') resolve(request.postDataJSON());
    else page.once('request', listen);
  }));
  await typeText('Entferne den Transporter im Hintergrund.');
  await send();
  const body = await sent;
  assert.ok(body.mask?.data, 'the mask was sent');
  const boxes = await page.evaluate(async data => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + data;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    const found = [];
    const seen = new Uint8Array(canvas.width * canvas.height);
    for (let y = 0; y < canvas.height; y += 1) for (let x = 0; x < canvas.width; x += 1) {
      const index = y * canvas.width + x;
      if (seen[index] || pixels[index * 4] < 128) continue;
      let minX = x, maxX = x, minY = y, maxY = y;
      const stack = [index]; seen[index] = 1;
      while (stack.length) {
        const current = stack.pop(), cx = current % canvas.width, cy = (current - cx) / canvas.width;
        minX = Math.min(minX, cx); maxX = Math.max(maxX, cx); minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
        for (const next of [current - 1, current + 1, current - canvas.width, current + canvas.width]) {
          if (next < 0 || next >= seen.length || seen[next] || pixels[next * 4] < 128) continue;
          if (Math.abs((next % canvas.width) - cx) > 1) continue;
          seen[next] = 1; stack.push(next);
        }
      }
      found.push({ cx: (minX + maxX) / 2 / canvas.width, cy: (minY + maxY) / 2 / canvas.height });
    }
    return { size: [canvas.width, canvas.height], found };
  }, body.mask.data);
  assert.deepEqual(boxes.size.map(n => n > 0), [true, true]);
  assert.equal(boxes.found.length, 2, JSON.stringify(boxes));
  const sorted = boxes.found.toSorted((a, b) => a.cx - b.cx);
  assert.ok(Math.abs(sorted[0].cx - 0.25) < 0.02 && Math.abs(sorted[0].cy - 0.75) < 0.02, 'first stamp: ' + JSON.stringify(sorted[0]));
  assert.ok(Math.abs(sorted[1].cx - 0.6) < 0.02 && Math.abs(sorted[1].cy - 0.3) < 0.02, 'second stamp: ' + JSON.stringify(sorted[1]));
  await waitForResult();
  const card = page.locator('.edit-card[data-state="completed"]').last();
  await card.locator('.edit-checks summary').click();
  await expect(card.locator('.edit-checks')).toContainText('außerhalb der Markierung Pixel für Pixel unverändert');
  await expect(card.locator('.edit-checks')).toContainText('Auflösung und Seitenverhältnis wie das Original (1600×1200)');   // composed into the original, not left at the 1024-pixel working copy
  await expect(card.locator('.edit-result figcaption')).toContainText('inpaint');
  await shot('16-inpaint-result');
});

await check('17 the keyboard can place the brush and mark an area', async () => {
  await fresh();
  await attach(await file('tastatur.png', 'image/png', 1200, 900));
  await page.locator('[data-action="edit-mask"]').click();
  const stage = page.locator('#mask-stage');
  await expect(stage).toBeFocused();
  for (let i = 0; i < 6; i += 1) await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Space');
  await expect(page.locator('#mask-share')).toContainText('% der Fläche markiert');
  const before = await page.locator('#mask-share').textContent();
  for (let i = 0; i < 4; i += 1) await page.keyboard.press('Shift+ArrowDown');
  assert.notEqual(await page.locator('#mask-share').textContent(), before);
  await page.keyboard.press('Control+z');
  await page.locator('[data-mask="apply"]').click();
  await expect(page.locator('.attach-mask')).toBeVisible();
  await page.locator('[data-action="edit-mask-clear"]').click();
  await expect(page.locator('.attach-mask')).toHaveCount(0);
});

await check('18 "Ganzes Bild bearbeiten" runs img2img and flags what an unmarked local edit cannot promise', async () => {
  await typeText('Entferne die Person rechts.');
  await send();
  await page.locator('#details').getByRole('button', { name: /Globale Neugenerierung/ }).click();
  await waitForResult();
  const card = page.locator('.edit-card[data-state="completed"]').last();
  await expect(card.locator('.edit-notes')).toContainText('Die Änderung gilt dem ganzen Bild');
  await expect(card.locator('.edit-result figcaption')).toContainText('img2img');
});

await check('18b after an unmarked local edit the card offers the exact way: the same text and source, with a marked area', async () => {
  const card = page.locator('.edit-card[data-state="completed"]').last();
  await card.getByRole('button', { name: 'Gezielt wiederholen: Fläche markieren' }).click();
  await expect(page.locator('#mask-stage')).toBeVisible();
  await expect(page.locator('.attach-chip img')).toBeVisible();
  await page.keyboard.press('Space');
  await page.locator('[data-mask="apply"]').click();
  await expect(page.locator('.attach-mask')).toBeVisible();
  await expect(page.locator('#prompt')).toHaveValue('Entferne die Person rechts.');
  await send();
  await expect(page.locator('.edit-card[data-state="completed"]')).toHaveCount(2, { timeout: 40_000 });
  await expect(page.locator('.edit-card[data-state="completed"]').last().locator('.edit-result figcaption')).toContainText('inpaint');
});

await check('19 transparency needs the subject marked and offers no global regeneration; questions about the picture are refused, nothing starts', async () => {
  await fresh();
  const posts = (await fake('reset')).posts;
  await attach(await file('freisteller.png', 'image/png', 1000, 800));
  await typeText('Mach den Hintergrund transparent.');
  await send();
  const dialog = page.locator('#details');
  await expect(dialog).toContainText('markiere das Motiv, das erhalten bleiben soll');
  await expect(dialog.getByRole('button', { name: 'Bereich markieren' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Globale Neugenerierung/ })).toHaveCount(0);       // a model cannot make a real alpha channel
  assert.equal((await fake('reset')).posts, posts);
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await page.locator('[data-action="remove-attachment"]').click();
  await attach(await file('frage.png', 'image/png', 1000, 800));
  await typeText('Was ist auf dem Bild zu sehen?');
  await send();
  await expect(page.locator('.message.assistant .prose').last()).toContainText('beschreibt oder analysiert sie aber nicht', { timeout: 20_000 });
  assert.equal((await fake('reset')).posts, posts);
});

await check('20 an unreachable image service keeps the text and the picture, and one retry starts exactly one job', async () => {
  await fresh();
  await attach(await file('offline.png', 'image/png', 1000, 750));
  await typeText('Mach es heller.');
  const posts = (await fake('reset')).posts;
  await fake('down');
  await send();
  await expect(page.locator('.attach-error')).toContainText('nicht erreichbar', { timeout: 20_000 });
  await expect(page.locator('.attach-chip img')).toBeVisible();
  await expect(page.locator('#prompt')).toHaveValue('Mach es heller.');
  assert.equal(await page.locator('.edit-card').count(), 0);
  await fake('up');
  await send();
  await waitForResult();
  assert.equal((await fake('reset')).posts, posts + 1);
  await page.waitForTimeout(2500);
  assert.equal((await fake('reset')).posts, posts + 1, 'no second job appeared');
});

await check('21 a busy GPU shows the real waiting state; the job starts when the GPU is free', async () => {
  await fresh();
  await attach(await file('gpu.png', 'image/png', 1000, 750));
  await typeText('Mach es dunkler.');
  await fake('busy');
  await send();
  await expect(page.locator('.edit-card[data-state="waiting"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.edit-card .task-host, .edit-card [data-task-host], .edit-card .task')).not.toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('.edit-card')).toContainText(/Wartet|belegt|GPU/i, { timeout: 20_000 });
  await shot('21-waiting');
  await fake('free');
  await waitForResult(60_000);
});

await check('22 a failed job says so, keeps everything else, and can be repeated with a new seed', async () => {
  await fresh();
  await attach(await file('fehler.png', 'image/png', 1000, 750));
  await typeText('Mach es dunkler. {{fail}}');
  await send();
  await expect(page.locator('.edit-card[data-state="failed"]')).toBeVisible({ timeout: 40_000 });
  await expect(page.locator('.edit-card')).toContainText('Das Original und alle früheren Versionen sind unverändert');
  await loaded(page.locator('.message.user .msg-image img').first(), 'the original is still there');
  await expect(page.getByRole('button', { name: 'Mit neuem Seed erneut versuchen' })).toBeVisible();
});

await check('23 a restart of the image service during a job is reported and not repeated', async () => {
  await fresh();
  await attach(await file('neustart.png', 'image/png', 1000, 750));
  await typeText('Mach es heller. {{slow}}');
  const posts = (await fake('reset')).posts;
  await send();
  await expect(page.locator('.edit-card[data-state="running"], .edit-card[data-state="waiting"]')).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(2500);
  await fake('restart');
  await expect(page.locator('.edit-card[data-state="failed"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.edit-card')).toContainText('neu gestartet');
  assert.equal((await fake('reset')).posts, posts + 1);
});

await check('24 an editing mode that is not verified is refused with the reason and the mask stays', async () => {
  await fresh();
  await fake('unverify:moss:inpaint');
  for (const model of ['anima', 'z-image', 'z-image-turbo', 'flux-pixel']) await fake(`unverify:${model}:inpaint`);
  await page.reload({ waitUntil: 'networkidle' });
  await attach(await file('modus.png', 'image/png', 1000, 750));
  await page.locator('[data-action="edit-mask"]').click();
  await page.keyboard.press('Space');
  await page.locator('[data-mask="apply"]').click();
  await typeText('Entferne die Person rechts.');
  await send();
  await expect(page.locator('.attach-error')).toContainText('lokal verifiziert', { timeout: 20_000 });
  await expect(page.locator('.attach-mask')).toBeVisible();
  await expect(page.locator('.edit-card')).toHaveCount(0);
  await page.locator('[data-action="edit-advanced"]').click();
  await expect(page.locator('#details')).toContainText('Für Flächenbearbeitung (Inpainting) ist derzeit kein Modell lokal verifiziert');
  await page.keyboard.press('Escape');
  await fake('reset');
});

await check('25 a follow-up message edits the last result without attaching anything again', async () => {
  await fresh();
  await attach(await file('folge.png', 'image/png', 1000, 750));
  await typeText('Verwandle das Bild in eine Anime-Illustration.');
  await send();
  await waitForResult();
  await typeText('etwas wärmer');
  await send();
  await expect(page.locator('.edit-card[data-state="completed"]')).toHaveCount(2, { timeout: 40_000 });
  const versions = await api('GET', `/sessions/${await sessionFromUrl()}/image-versions`);
  assert.deepEqual(versions.map(v => v.label), ['Original', 'Variante 1', 'Variante 1.1']);
});

await check('26 advanced settings are optional and sent only when set', async () => {
  await fresh();
  await attach(await file('erweitert.png', 'image/png', 1000, 750));
  await page.locator('[data-action="edit-advanced"]').click();
  const dialog = page.locator('#details');
  await expect(dialog.locator('#adv-model option')).toHaveCount(6);
  await dialog.locator('#adv-model').selectOption('z-image');
  await dialog.locator('#adv-strength').fill('0.4');
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(page.getByRole('button', { name: 'Erweitert (2)' })).toBeVisible();
  await typeText('Mach es heller.');
  await send();
  await waitForResult();
  const card = page.locator('.edit-card[data-state="completed"]').last();
  await expect(card.locator('.edit-result figcaption')).toContainText('1024 × 768');
  await card.locator('summary', { hasText: 'Technische Details dieser Version' }).click();
  await expect(card.locator('.imgd-facts')).toContainText('Z-Image');
  await expect(card.locator('.imgd-facts')).toContainText('0.4');
});

await check('27 the library opens the picture of an edit', async () => {
  await page.locator('.edit-card[data-state="completed"]').last().getByRole('button', { name: 'In Bibliothek öffnen' }).click();
  await expect(page.locator('#details')).toContainText('Bildvorschau');
  await expect(page.locator('#details').getByRole('button', { name: 'Bild bearbeiten' })).toBeVisible();
  await page.keyboard.press('Escape');
});

await check('28 accessibility: the composer with a picture, the result card and the mobile layout have no violations', async () => {
  await fresh();
  await attach(await file('a11y.png', 'image/png', 1000, 750));
  await audit('composer with picture, desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await audit('composer with picture, mobile');
  await shot('28-mobile-composer');
  await page.locator('[data-action="remove-attachment"]').click();
  await page.goto('about:blank');
  await page.goto(base + '/#chat/' + session, { waitUntil: 'networkidle' });
  await waitForResult();
  await audit('result card, mobile');
  await shot('28-mobile-result');
  await page.locator('.edit-card[data-state="completed"]').first().getByRole('button', { name: 'Vorher/Nachher', exact: true }).click();
  await audit('comparison, mobile');
  await shot('28-mobile-compare');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await audit('result card, dark');
  await shot('28-dark-result');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
});

// A dark blue mug on a brown table, a face and a white shirt: pixels that can be checked after a local recolouring.
const mugPicture = (width, height) => page.evaluate(([w, h]) => {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const c = canvas.getContext('2d');
  c.fillStyle = '#d6c8b2'; c.fillRect(0, 0, w, h);
  c.fillStyle = '#80542e'; c.fillRect(0, h * .62, w, h * .38);
  const body = c.createLinearGradient(w * .42, 0, w * .62, 0);
  body.addColorStop(0, '#15244f'); body.addColorStop(.35, '#3a5a9a'); body.addColorStop(.5, '#aab2c4'); body.addColorStop(.6, '#2a4686'); body.addColorStop(1, '#101c40');
  c.fillStyle = body; c.fillRect(w * .42, h * .36, w * .2, h * .42);
  c.strokeStyle = '#1c2f66'; c.lineWidth = w * .02; c.beginPath(); c.ellipse(w * .63, h * .5, w * .035, h * .09, 0, -1.57, 1.57); c.stroke();
  c.fillStyle = '#e0ac8c'; c.beginPath(); c.ellipse(w * .15, h * .3, w * .07, h * .13, 0, 0, 7); c.fill();
  c.fillStyle = '#ececee'; c.fillRect(w * .05, h * .6, w * .22, h * .4);
  return new Promise(resolve => canvas.toBlob(blob => blob.arrayBuffer().then(buffer => resolve(Array.from(new Uint8Array(buffer)))), 'image/png'));
}, [width, height]);
const markMug = async () => {                                   // a brush stroke zig-zag over the mug and its handle, drawn in the real editor
  const stage = page.locator('#mask-stage');
  await expect(stage).toBeVisible();
  await page.locator('#mask-size').fill('40');
  const rect = await stage.boundingBox();
  const at = (x, y) => [rect.x + rect.width * x, rect.y + rect.height * y];
  for (let row = 0; row <= 8; row += 1) {
    const y = .38 + row * .05;
    const [from, to] = row % 2 ? [.675, .43] : [.43, .675];
    await page.mouse.move(...at(from, y)); await page.mouse.down();
    await page.mouse.move(...at(to, y), { steps: 8 }); await page.mouse.up();
  }
};
const pixel = (url, fx, fy) => page.evaluate(async ([address, x, y]) => {
  const image = new Image();
  image.src = address;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth; canvas.height = image.naturalHeight;
  const c = canvas.getContext('2d');
  c.drawImage(image, 0, 0);
  return Array.from(c.getImageData(Math.round(canvas.width * x), Math.round(canvas.height * y), 1, 1).data);
}, [url, fx, fy]);
const REAL = 'Bearbeite das hochgeladene Bild.\n\nÄndere ausschließlich den dunkelblauen Kaffeebecher rechts auf dem Tisch in einen kräftig sonnengelben Becher.\n\n' +
  'Behalte Form, Größe, Position, Henkel, Lichtreflexionen und Schatten des Bechers bei.\n\nAlle anderen Bildbereiche sollen möglichst unverändert bleiben. Besonders die beiden Personen, ihre Gesichter und der Hintergrund dürfen sich nicht verändern.';

await check('29 the mug is recoloured locally: the studio asks for the area, no model is asked to draw, only the mug changes', async () => {
  await fresh();
  const mug = Buffer.from(await mugPicture(1200, 800));
  await attach({ name: 'becher.png', mimeType: 'image/png', buffer: mug });
  const posts = (await fake('reset')).posts;
  await typeText(REAL);
  await send();
  const dialog = page.locator('#details');
  await expect(dialog).toContainText('benötigt eine Bereichsauswahl');
  await expect(dialog).toContainText('ohne Bildmodell');
  await expect(dialog.getByRole('button', { name: /Globale Neugenerierung/ })).toBeVisible();
  assert.equal((await fake('reset')).posts, posts, 'nothing was started');
  await audit('needs-mask question for a recolour');
  await dialog.getByRole('button', { name: 'Bereich markieren' }).click();
  await markMug();
  await shot('29-mug-mask');
  await page.locator('[data-mask="apply"]').click();
  const card = page.locator('.edit-card[data-engine="local"][data-state="completed"]').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  assert.equal((await fake('reset')).posts, posts, 'the image service was not asked to draw anything');
  await loaded(card.locator('.edit-result img'));
  await expect(card.locator('.edit-result figcaption')).toContainText('Lokale Bildverarbeitung');
  await expect(card.locator('.edit-strip')).toContainText('Originalbild');
  await expect(card.locator('.edit-strip')).toContainText('Bearbeiteter Bereich');
  await expect(card.locator('.edit-wish')).toContainText('Gewünschte Änderung');
  await expect(card.locator('.edit-validation')).toContainText('Technisch geprüft: bestanden');
  await expect(card.locator('.edit-validation')).toContainText('Inhalt gemessen');
  for (const name of ['Original ansehen', 'Vorher/Nachher', 'Erneut bearbeiten', 'Andere Farbe']) await expect(card.getByRole('button', { name, exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'Stärker ändern' })).toHaveCount(0);                  // a local change has no strength to raise
  await expect(card.getByRole('button', { name: /Anderes Ergebnis/ })).toHaveCount(0);                 // and no seed: the same input gives the same picture
  await card.locator('.edit-checks summary').click();
  await expect(card.locator('.edit-checks')).toContainText('Pixel für Pixel unverändert');
  // The pixels: the mug is yellow now; face, shirt, wall and table are exactly what they were.
  const session = await sessionFromUrl();
  const versions = await api('GET', `/sessions/${session}/image-versions`);
  const original = versions.find(v => v.kind === 'original'), result = versions.find(v => v.kind === 'edit');
  assert.equal(result.size, '1200x800');
  const [r, g, b] = await pixel(result.url, .45, .6);
  assert.ok(r > 150 && g > 110 && b < 90 && r > b + 90, `mug centre is yellow, got ${[r, g, b]}`);
  for (const [x, y] of [[.15, .3], [.15, .8], [.9, .1], [.9, .9], [.3, .7]]) {
    assert.deepEqual(await pixel(result.url, x, y), await pixel(original.url, x, y), `pixel ${x},${y} is the original's`);
  }
  await shot('29-mug-result');
  await audit('local recolour card');
});

await check('30 without a colour in the sentence the studio asks for one; a second colour is another version of the same area', async () => {
  await fresh();
  await attach({ name: 'becher2.png', mimeType: 'image/png', buffer: Buffer.from(await mugPicture(1200, 800)) });
  await page.locator('[data-action="edit-mask"]').click();
  await markMug();
  await page.locator('[data-mask="apply"]').click();
  await expect(page.locator('.attach-mask')).toBeVisible();
  const posts = (await fake('reset')).posts;
  await typeText('Färbe den Becher.');
  await send();
  const dialog = page.locator('#details');
  await expect(dialog).toContainText('Welche Farbe soll es sein');
  await audit('colour question');
  await dialog.locator('#needs-color-input').fill('#cc2222');
  await expect(dialog.locator('#needs-color-value')).toHaveText('#cc2222');
  await dialog.getByRole('button', { name: 'Farbe übernehmen' }).click();
  const card = page.locator('.edit-card[data-engine="local"][data-state="completed"]').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  assert.equal((await fake('reset')).posts, posts);
  await card.locator('summary', { hasText: 'Technische Details dieser Version' }).click();
  await expect(card.locator('.imgd-facts')).toContainText('#cc2222');
  await expect(card.locator('.swatch')).toBeVisible();
  await card.getByRole('button', { name: 'Andere Farbe', exact: true }).click();
  await page.locator('#details #needs-color-input').fill('#2255cc');
  await page.locator('#details').getByRole('button', { name: 'Farbe übernehmen' }).click();
  await expect(page.locator('.edit-card[data-engine="local"][data-state="completed"]')).toHaveCount(2, { timeout: 20_000 });
  const session = await sessionFromUrl();
  const versions = (await api('GET', `/sessions/${session}/image-versions`)).filter(v => v.kind === 'edit');
  assert.deepEqual(versions.map(v => v.label), ['Variante 1', 'Variante 2']);
  assert.equal(new Set(versions.map(v => v.parent_id)).size, 1, 'both are variants of the same original');
  assert.deepEqual(versions.map(v => v.params.plan.local.color), ['#cc2222', '#2255cc']);
});

await check('31 simple operations run at once without a mask, and the result is a new version', async () => {
  await fresh();
  const posts = (await fake('reset')).posts;
  await attach(await file('drehen.png', 'image/png', 1200, 800));
  await typeText('Drehe das Bild um 90 Grad nach rechts.');
  await send();
  const card = page.locator('.edit-card[data-engine="local"][data-state="completed"]').last();
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.locator('.edit-result figcaption')).toContainText('800 × 1200');
  await expect(card.locator('.edit-validation')).toContainText('Inhalt gemessen');
  assert.equal((await fake('reset')).posts, posts);
});

await check('32 no script errors on the way', async () => {
  assert.deepEqual(errors, []);
});

await browser.close();
console.log(`${passed} checks passed`);
