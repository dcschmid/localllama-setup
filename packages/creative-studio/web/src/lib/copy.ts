// Copying an answer: readable text, formatted text for rich editors, the Markdown source, and the clipboard itself.
//
// The stored message is the Markdown source. "Text" is what that Markdown reads like once it is drawn: paragraphs and line breaks stay,
// lists keep their markers, a table becomes tab-separated rows (a spreadsheet or a word processor makes cells of them), links keep their
// address. Nothing of the page (buttons, status lines, ids) is ever part of what is copied, because everything is derived from the
// stored text and not from the screen.
import { markdown } from './studio-ui';

/** Does the text use Markdown (headings, lists, emphasis, tables, links, quotes, code)? Only then a second copy format makes sense. */
export const hasMarkdown = (text: string) =>
  /^(?:#{1,6}\s+\S|\s*(?:[-*+]|\d+[.)])\s+\S|>\s?\S|\|.+\|\s*$|```|~~~)|\*\*[^*\n]+\*\*|(?:^|[^*\w])\*[^*\s][^*\n]*\*(?![*\w])|__[^_\n]+__|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)/mu.test(text);

const BLOCK = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'PRE', 'BLOCKQUOTE', 'TABLE', 'HR', 'DIV', 'SECTION']);

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
  if (!(node instanceof Element)) return '';
  if (node.tagName === 'BR') return '\n';
  if (node.tagName === 'IMG') return (node as HTMLImageElement).alt;
  if (node.tagName === 'BUTTON' && !node.classList.contains('md-image')) return '';
  const text = Array.from(node.childNodes, inline).join('');
  if (node.tagName === 'A') {
    const href = node.getAttribute('href') ?? '';
    return /^https?:\/\//iu.test(href) && text.trim() !== href ? `${text} (${href})` : text;
  }
  return text;
}

const clean = (text: string) => text.replace(/[ \t]+/gu, ' ').replace(/ ?\n ?/gu, '\n').trim();

function listText(list: Element, depth: number): string {
  const first = Number((list as HTMLOListElement).start) || 1;
  return Array.from(list.children).filter(item => item.tagName === 'LI').map((item, index) => {
    const own = Array.from(item.childNodes).filter(child => !(child instanceof Element && (child.tagName === 'UL' || child.tagName === 'OL')));
    const nested = Array.from(item.children).filter(child => child.tagName === 'UL' || child.tagName === 'OL');
    const marker = list.tagName === 'OL' ? `${first + index}.` : '-';
    return [`${'  '.repeat(depth)}${marker} ${clean(own.map(inline).join(''))}`, ...nested.map(child => listText(child, depth + 1))].join('\n');
  }).join('\n');
}

function tableText(table: Element) {
  return Array.from(table.querySelectorAll('tr'), row =>
    Array.from(row.children, cell => clean(inline(cell)).replace(/\s*\n\s*/gu, ' ')).join('\t')).join('\n');
}

function blocks(parent: Node): string[] {
  const found: string[] = [];
  let run = '';
  const flush = () => { if (clean(run)) found.push(clean(run)); run = ''; };
  for (const node of Array.from(parent.childNodes)) {
    if (!(node instanceof Element) || !BLOCK.has(node.tagName)) { run += inline(node); continue; }
    flush();
    if (node.tagName === 'UL' || node.tagName === 'OL') found.push(listText(node, 0));
    else if (node.tagName === 'PRE') found.push((node.textContent ?? '').replace(/\n$/u, ''));
    else if (node.tagName === 'TABLE') found.push(tableText(node));
    else if (node.tagName === 'HR') found.push('---');
    else if (node.tagName === 'BLOCKQUOTE') found.push(blocks(node).join('\n\n').split('\n').map(line => line ? '> ' + line : '>').join('\n'));
    else if (node.tagName === 'DIV' || node.tagName === 'SECTION') found.push(...blocks(node).filter(Boolean));
    else found.push(clean(inline(node)));
  }
  flush();
  return found;
}

function render(markdownText: string) {
  const template = document.createElement('template');
  template.innerHTML = markdown(markdownText, true);
  template.content.querySelectorAll('.code-head').forEach(node => node.remove());      // language label and the code copy button
  return template.content;
}

/** The readable text of an answer. */
export const plainText = (markdownText: string) => blocks(render(markdownText)).join('\n\n');

/** The answer as clean HTML for rich-text editors: no classes, buttons, roles or scroll regions of this page. */
export function richHtml(markdownText: string) {
  const content = render(markdownText);
  content.querySelectorAll('button:not(.md-image)').forEach(node => node.remove());
  content.querySelectorAll('button.md-image').forEach(node => node.replaceWith(document.createTextNode(node.querySelector('img')?.alt ?? '')));
  for (const wrapper of Array.from(content.querySelectorAll('.table-scroll, .code-block'))) wrapper.replaceWith(...Array.from(wrapper.childNodes));
  for (const heading of Array.from(content.querySelectorAll('h3,h4,h5,h6'))) {       // the page draws headings two levels lower
    const level = Math.max(1, Number(heading.tagName[1]) - 2);
    const original = document.createElement('h' + level);
    original.append(...Array.from(heading.childNodes));
    heading.replaceWith(original);
  }
  for (const element of Array.from(content.querySelectorAll('*'))) {
    for (const name of element.getAttributeNames()) if (!(name === 'href' || (name === 'align' && element.matches('th,td')))) element.removeAttribute(name);
  }
  const holder = document.createElement('div');
  holder.append(content);
  return holder.innerHTML;
}

/** Writes to the clipboard: text and formatted text together when the browser allows it, plain text otherwise, a selection-based copy last. */
export async function writeClipboard(text: string, html?: string): Promise<void> {
  const clipboard = navigator.clipboard;
  if (html && clipboard && typeof clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
    try {
      await clipboard.write([new ClipboardItem({ 'text/plain': new Blob([text], { type: 'text/plain' }), 'text/html': new Blob([html], { type: 'text/html' }) })]);
      return;
    } catch { /* the plain text path below */ }
  }
  try {
    if (clipboard && typeof clipboard.writeText === 'function') { await clipboard.writeText(text); return; }
  } catch { /* the selection-based path below */ }
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('aria-hidden', 'true');
  field.style.cssText = 'position:fixed;inset-block-start:0;inset-inline-start:0;opacity:0;pointer-events:none';
  document.body.append(field);
  field.select();
  let done = false;
  try { done = document.execCommand('copy'); } catch { done = false; }
  field.remove();
  before?.focus({ preventScroll: true });
  if (!done) throw new Error('clipboard_unavailable');
}
