// Chat: actions on a message, the visible state of a streaming answer, the composer hints.
//
// Presentation only. A streaming answer shows what is really known: the request was sent, the model has not answered yet,
// or text arrives. It never claims progress it cannot see. Tokens are not announced; only the start and the end are.
import { esc } from './core';
import { icon } from './icons';
import { announce, markdown, $ } from './studio-ui';
import { span } from './production-monitor';

const JOB_KINDS = new Set(['image', 'research', 'chat-task', 'story-job', 'production-job', 'document', 'draft-option', 'editorial-run', 'chapter-unwritten']);
export type ChatMessage = { id: string; role: 'user' | 'assistant'; content: string; meta?: Record<string, unknown> };

/** Messages that carry text of their own. Job cards, document links and similar markers have their own buttons. */
export const hasText = (m: ChatMessage) => Boolean(m.content?.trim()) && !JOB_KINDS.has(String(m.meta?.kind ?? ''));

export function messageActions(m: ChatMessage): string {
  if (!hasText(m)) return '';
  const label = m.role === 'user' ? 'Deine Nachricht' : 'Antwort';
  const act = (action: string, text: string, glyph?: Parameters<typeof icon>[0]) =>
    `<button type="button" class="msg-action" data-action="${action}" data-value="${esc(m.id)}" aria-label="${esc(text)}: ${esc(label)}">${glyph ? icon(glyph) : ''}<span>${esc(text)}</span></button>`;
  return `<div class="msg-actions" role="group" aria-label="Aktionen für ${esc(label)}">${act('copy-message', 'Kopieren', 'copy')}
    ${m.role === 'user' ? act('reuse-message', 'In die Eingabe übernehmen', 'turn') : act('save-message', 'Als Dokument speichern', 'text')}</div>`;
}

// ---- streaming ----------------------------------------------------------------------------------------------------
type Phase = 'sending' | 'waiting' | 'receiving';
const stream = { active: false, started: 0, phase: 'sending' as Phase, text: '', timer: 0, render: 0, lastRender: 0 };

const statusText = (phase: Phase, seconds: number, words: number) => phase === 'sending' ? 'Anfrage wird verarbeitet.' :
  phase === 'waiting' ? (seconds > 45 ? 'Das lokale Modell verarbeitet die Anfrage noch. Bei langem Kontext oder nach einem Modellwechsel dauert das länger.'
    : 'Das Modell verarbeitet deine Anfrage.') : `Antwort wird geschrieben · ${words} ${words === 1 ? 'Wort' : 'Wörter'}`;

export function streamingMarkup(mark: () => string) {
  return `<article class="message assistant streaming" aria-busy="true" aria-label="Antwort wird erzeugt">${mark()}<div class="message-content"><h2>Studio</h2>
    <p class="stream-status" data-phase="${stream.phase}"><span class="stream-dot" aria-hidden="true"></span><span class="stream-text">${esc(statusText(stream.phase, 0, 0))}</span>
      <time class="stream-clock" data-stream-clock>0 s</time></p>
    <div class="prose" id="streaming"></div></div></article>`;
}

const words = (text: string) => (text.trim().match(/\S+/g) ?? []).length;

const nearBottom = () => document.documentElement.scrollHeight - (window.scrollY + window.innerHeight) < 160;
const toBottom = () => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'auto' });

function paint() {
  stream.render = 0;
  const follow = nearBottom();       // a reader who scrolled up is not pulled back down
  const body = $('#streaming');
  if (body) body.innerHTML = markdown(stream.text, false);
  const status = $('.stream-status');
  if (status) {
    status.dataset.phase = stream.phase;
    const text = status.querySelector('.stream-text');
    const next = statusText(stream.phase, (Date.now() - stream.started) / 1000, words(stream.text));
    if (text && text.textContent !== next) text.textContent = next;
  }
  if (follow) toBottom();
}

export function streamStart() {
  streamEnd();
  Object.assign(stream, { active: true, started: Date.now(), phase: 'sending', text: '', lastRender: 0 });
  announce('Antwort wird erzeugt.');
  window.setTimeout(() => { if (stream.active) toBottom(); }, 0);      // the new message is drawn right after this call
  stream.timer = window.setInterval(() => {
    const clock = $('[data-stream-clock]');
    if (clock) clock.textContent = span((Date.now() - stream.started) / 1000);
    if (stream.phase !== 'receiving') paint();       // the waiting text can change with time
  }, 1000);
}

/** The request left the browser: from now on the model is working until the first text arrives. */
export function streamSent() { if (stream.active && stream.phase === 'sending') { stream.phase = 'waiting'; paint(); } }

export function streamToken(text: string) {
  if (!stream.active) return;
  stream.text = text;
  stream.phase = 'receiving';
  // Markdown is drawn at most four times a second, so a fast model neither costs time nor makes the text flicker.
  if (!stream.render) stream.render = window.setTimeout(paint, Math.max(0, 250 - (Date.now() - stream.lastRender)));
  stream.lastRender = Date.now();
}

export function streamEnd() {
  stream.active = false;
  window.clearInterval(stream.timer); window.clearTimeout(stream.render);
  stream.timer = stream.render = 0;
}

// ---- composer ------------------------------------------------------------------------------------------------------
export const LIMIT = 12000;
export function composerHint(busy: boolean) {
  return `<p class="composer-hint" id="composer-hint">${busy ? 'Die Antwort läuft. Mit „Stopp“ brichst du sie ab.'
    : 'Enter sendet · Umschalt+Enter beginnt eine neue Zeile'}<span class="composer-count" id="composer-count" hidden></span></p>`;
}

export function bindComposerCount() {
  document.addEventListener('input', event => {
    const field = event.target as HTMLTextAreaElement;
    if (field.id !== 'prompt') return;
    const count = $('#composer-count');
    if (!count) return;
    const near = field.value.length >= LIMIT * 0.8;
    count.hidden = !near;
    count.textContent = near ? ` · ${field.value.length.toLocaleString('de')} von ${LIMIT.toLocaleString('de')} Zeichen` : '';
  });
}
