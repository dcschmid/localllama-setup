// Render an exported manuscript.mdx the way a viewer would and check that every illustration displays in its chapter.
//
//   NODE_PATH=<playwright node_modules> node tests/creative-studio-mdx-view.mjs <package directory> [chapters]
//
// The MDX is compiled with the studio's own @mdx-js/mdx, rendered to HTML next to its images/ folder and opened in Firefox
// from file://, so a relative path that does not resolve shows up as an image with no width.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const web = createRequire(join(here, '../packages/creative-studio/web/package.json'));
const { evaluate } = await import(pathToFileURL(web.resolve('@mdx-js/mdx')).href);
const { firefox } = createRequire(import.meta.url)('playwright/test');

const directory = resolve(process.argv[2] ?? '');
const chapters = Number(process.argv[3] ?? 3);
const source = await readFile(join(directory, 'manuscript.mdx'), 'utf8');
const body = source.replace(/^---\n[\s\S]*?\n---\n\n/u, '');

const escape = text => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const render = node => Array.isArray(node) ? node.map(render).join('') : node == null || node === false ? '' : String(node);
const element = (type, props) => {
  if (typeof type === 'function') return type(props);
  const { children, ...rest } = props ?? {};
  const attributes = Object.entries(rest).map(([key, value]) => ` ${key === 'className' ? 'class' : key}="${escape(value)}"`).join('');
  return ['img', 'hr', 'br'].includes(type) ? `<${type}${attributes}>` : `<${type}${attributes}>${render(children)}</${type}>`;
};
const { default: Content } = await evaluate(body, { Fragment: props => render(props.children), jsx: element, jsxs: element });
const page = join(directory, '.viewer-check.html');
await writeFile(page, `<!doctype html><meta charset="utf-8"><title>viewer</title><main>${Content({})}</main>`);

const browser = await firefox.launch();
try {
  const view = await browser.newPage();
  await view.goto(pathToFileURL(page).href);
  await view.waitForLoadState('load');
  const shown = await view.evaluate(() => {
    const sections = [];
    let current = 'cover';
    for (const node of document.querySelector('main').children) {
      if (node.tagName === 'H2' && /^(Kapitel|Chapter) \d+$/.test(node.textContent.trim())) current = Number(node.textContent.trim().split(' ')[1]);
      for (const image of node.tagName === 'IMG' ? [node] : node.querySelectorAll('img')) {
        sections.push({ slot: current, src: image.getAttribute('src'), width: image.naturalWidth, height: image.naturalHeight, complete: image.complete });
      }
    }
    return sections;
  });
  const expected = ['cover', ...Array.from({ length: chapters }, (_, index) => index + 1)];
  assert.deepEqual(shown.map(image => image.slot), expected, 'one illustration per slot, each in its own chapter: ' + JSON.stringify(shown));
  for (const image of shown) assert.ok(image.complete && image.width > 0 && image.height > 0, `the image ${image.src} did not display`);
  console.log(JSON.stringify({ viewer: 'firefox', images: shown }, null, 2));
  console.log(`MDX viewer check passed: ${shown.length} illustrations display in their chapters.`);
} finally {
  await browser.close();
  await rm(page, { force: true });
}
