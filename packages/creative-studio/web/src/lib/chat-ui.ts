// Chat: actions on a message, the visible state of a streaming answer, the composer hints.
//
// Presentation only. A streaming answer shows what is really known: the request was sent, the model has not answered yet,
// or text arrives. It never claims progress it cannot see. Tokens are not announced; only the start and the end are.
import { esc } from './core';
import { icon } from './icons';
import { announce, markdown, $ } from './studio-ui';
import { span } from './production-monitor';
import { hasMarkdown } from './copy';
import type { VersionInfo } from './revisions';

const JOB_KINDS = new Set(['image', 'image-edit', 'research', 'chat-task', 'story-job', 'production-job', 'comparison', 'document', 'draft-option', 'editorial-run', 'chapter-unwritten']);
export type ChatMessage = { id: string; role: 'user' | 'assistant'; content: string; meta?: Record<string, unknown> };

/** Messages that carry text of their own. Job cards, document links and similar markers have their own buttons. */
export const hasText = (m: ChatMessage) => Boolean(m.content?.trim()) && !JOB_KINDS.has(String(m.meta?.kind ?? ''));

export type ActionContext = {
  /** Set when the message has more than one version. */
  version?: VersionInfo;
  /** An earlier version of this message still has a job that is not finished. */
  earlierActive?: boolean;
  /** The message can be edited now (the current version, or the earlier version that is open; nothing else running). */
  canEdit: boolean;
  /** An editor is open: the version switch waits until it is closed. */
  locked?: boolean;
  /** The answer can be made again: `blocked` says why not, in words, when the button has to wait. */
  regenerate?: { blocked?: string };
};

const iconAction = (action: string, text: string, label: string, glyph: Parameters<typeof icon>[0], id: string, extra = '') =>
  `<button type="button" class="msg-action" data-action="${action}" data-value="${esc(id)}" aria-label="${esc(text)}: ${esc(label)}" title="${esc(text)}"${extra}>${icon(glyph)}</button>`;

/** "Fassung 2 von 3" for an edited prompt, "Version 2 von 3" for a regenerated answer, with a button for the earlier and the later one. */
export function versionSwitch(info: VersionInfo, label: string, earlierActive = false, locked = false, noun: 'Fassung' | 'Version' = 'Fassung') {
  const step = (delta: -1 | 1, text: string, glyph: 'left' | 'chevron', disabled: boolean) =>
    `<button type="button" class="msg-action version-step" data-action="version-step" data-value="${esc(info.group)}:${delta}" aria-label="${esc(text)}: ${esc(label)}" title="${esc(text)}"${disabled || locked ? ' disabled' : ''}>${icon(glyph)}</button>`;
  return `<span class="version-switch" role="group" aria-label="${noun === 'Version' ? 'Versionen der' : 'Fassungen von'} ${esc(label)}" data-group="${esc(info.group)}">${step(-1, `Frühere ${noun}`, 'left', info.position <= 1)}
    <span class="version-count">${noun} ${info.position} von ${info.total}</span>${step(1, `Spätere ${noun}`, 'chevron', info.position >= info.total)}</span>
    ${info.position === info.total ? `<span class="version-note" data-version-note="${esc(info.group)}"${earlierActive ? '' : ' hidden'}>Ein Auftrag der früheren ${noun === 'Version' ? 'Version' : 'Fassung'} ist noch offen.</span>` : ''}`;
}

export function messageActions(m: ChatMessage, ctx: ActionContext = { canEdit: false }): string {
  const text = hasText(m);
  if (!text && !ctx.version && !ctx.regenerate) return '';
  const user = m.role === 'user';
  const label = user ? 'Deine Nachricht' : 'Antwort';
  const act = (action: string, name: string, glyph: Parameters<typeof icon>[0], extra = '') => iconAction(action, name, label, glyph, m.id, extra);
  const copy = text ? act('copy-message', 'Kopieren', 'copy') + (!user && hasMarkdown(m.content)
    ? act('copy-menu', 'Weitere Kopieroptionen', 'down', ' aria-haspopup="menu" aria-expanded="false"') : '') : '';
  // A button that has to wait stays reachable (aria-disabled, not disabled) so a click explains why.
  const again = ctx.regenerate ? (ctx.regenerate.blocked
    ? `<button type="button" class="msg-action" data-action="regenerate-message" data-value="${esc(m.id)}" data-reason="${esc(ctx.regenerate.blocked)}" aria-disabled="true" aria-label="Antwort erneut generieren, im Moment nicht möglich" title="Antwort erneut generieren: ${esc(ctx.regenerate.blocked)}">${icon('refresh')}</button>`
    : `<button type="button" class="msg-action" data-action="regenerate-message" data-value="${esc(m.id)}" aria-label="Antwort erneut generieren" title="Antwort erneut generieren">${icon('refresh')}</button>`) : '';
  const own = user ? `${text && ctx.canEdit ? act('edit-message', 'Bearbeiten', 'pencil') : ''}${copy}${text ? act('reuse-message', 'In die Eingabe übernehmen', 'turn') : ''}`
    : `${copy}${again}${text ? act('save-message', 'Als Dokument speichern', 'text') : ''}`;
  return `<div class="msg-actions" role="group" aria-label="Aktionen für ${esc(label)}">${own}${ctx.version ? versionSwitch(ctx.version, label, ctx.earlierActive, ctx.locked, user ? 'Fassung' : 'Version') : ''}</div>`;
}

/** The two copy formats of an answer, opened from its "more" button. */
export function copyMenu(id: string) {
  const item = (action: string, text: string) => `<button type="button" role="menuitem" class="msg-menu-item" data-action="${action}" data-value="${esc(id)}">${esc(text)}</button>`;
  return `<div class="msg-menu" role="menu" aria-label="Kopieroptionen für Antwort">${item('copy-text', 'Text kopieren')}${item('copy-markdown', 'Als Markdown kopieren')}</div>`;
}

export function closeCopyMenu(returnFocus = false) {
  for (const menu of document.querySelectorAll('.msg-menu')) {
    const trigger = menu.parentElement?.querySelector<HTMLElement>('[data-action="copy-menu"]');
    trigger?.setAttribute('aria-expanded', 'false');
    menu.remove();
    if (returnFocus) trigger?.focus();
  }
}

export function toggleCopyMenu(trigger: HTMLElement) {
  const open = trigger.getAttribute('aria-expanded') === 'true';
  closeCopyMenu();
  if (open) return;
  trigger.setAttribute('aria-expanded', 'true');
  trigger.insertAdjacentHTML('afterend', copyMenu(trigger.dataset.value ?? ''));
  trigger.parentElement?.querySelector<HTMLElement>('.msg-menu-item')?.focus();
}

/** Keyboard use of the copy menu: arrows, Home/End, Escape. Clicks elsewhere close it. */
export function bindCopyMenu() {
  document.addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    const items = () => Array.from(target.closest('.msg-menu')?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    if (target.closest('.msg-menu')) {
      const list = items(), at = list.indexOf(target);
      const move = (to: number) => { event.preventDefault(); list[(to + list.length) % list.length]?.focus(); };
      if (event.key === 'ArrowDown') move(at + 1);
      else if (event.key === 'ArrowUp') move(at - 1);
      else if (event.key === 'Home') move(0);
      else if (event.key === 'End') move(list.length - 1);
      else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); closeCopyMenu(true); }
      else if (event.key === 'Tab') closeCopyMenu();
    } else if (target.matches?.('[data-action="copy-menu"]') && event.key === 'ArrowDown') {
      event.preventDefault();
      if (target.getAttribute('aria-expanded') !== 'true') toggleCopyMenu(target);
    }
  }, true);
  document.addEventListener('click', event => {
    if (!(event.target as Element).closest('.msg-actions')) closeCopyMenu();
  });
}

/** The confirmation after copying: the copy icon turns into a check mark and back, and the live region says what happened. */
export function flashCopied(button: HTMLElement | null | undefined) {
  if (!button?.isConnected) return;
  const before = button.innerHTML;
  const wasLabelled = button.matches('.code-copy');
  const mark = button.querySelector('span');
  if (wasLabelled) {
    const label = mark ?? button;
    const text = label.textContent;
    label.textContent = 'Kopiert';
    window.setTimeout(() => { if (label.isConnected && label.textContent === 'Kopiert') label.textContent = text; }, 1800);
    return;
  }
  button.innerHTML = icon('check');
  button.dataset.state = 'copied';
  window.setTimeout(() => {
    if (button.isConnected && button.dataset.state === 'copied') { button.innerHTML = before; delete button.dataset.state; }
  }, 1800);
}

/** A copy that did not work says so next to the message actions, and the text is selected so Ctrl+C still works. */
export function copyFailed(button: HTMLElement | null | undefined, content?: Element | null) {
  const actions = button?.closest('.msg-actions');
  if (actions) {
    actions.querySelector('.msg-feedback')?.remove();
    const note = document.createElement('span');
    note.className = 'msg-feedback';
    note.dataset.tone = 'bad';
    note.textContent = 'Kopieren nicht möglich. Der Text ist markiert: Strg+C kopiert ihn.';
    actions.append(note);
    window.setTimeout(() => note.remove(), 9000);
  }
  if (content) { const range = document.createRange(); range.selectNodeContents(content); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); }
}

// ---- regenerating an answer ---------------------------------------------------------------------------------------------
export type RegenScope = { id: string; label: string; keeps: string[] };
export type RegenInfo = { kind: string; scopes: RegenScope[]; artifacts?: { document?: boolean; image?: boolean; export?: boolean } };

const keepsText = (keeps: string[]) => keeps.length ? keeps.join(' und ') + (keeps.length === 1 ? ' bleibt' : ' bleiben') + ' unverändert.' : '';

/** When a new version would also touch a picture, a file or a long run, the reader chooses what is made again, in the message itself. */
export function regenerationChoiceMarkup(id: string, info: RegenInfo) {
  const research = info.kind === 'research';
  const title = research ? 'Die Recherche neu starten?' : 'Was soll neu erstellt werden?';
  const note = research ? 'Eine neue Recherche braucht wieder Zeit und Rechenleistung. Das bisherige Dossier bleibt erhalten.'
    : 'Alle bisherigen Antworten, Bilder, Dateien und Dokumente bleiben in jedem Fall erhalten. Die neue Version ist ein eigener Auftrag.';
  return `<div class="regen-choice" role="group" aria-labelledby="regen-title-${esc(id)}" data-regen-choice><p class="regen-title" id="regen-title-${esc(id)}">${title}</p>
    <p class="regen-keep">${note}</p>
    <ul class="regen-options">${info.scopes.map((scope, index) => `<li><button type="button" class="button${index === info.scopes.length - 1 && info.scopes.length > 1 ? '' : ' primary'}" data-action="regen-scope" data-value="${esc(id)}:${esc(scope.id)}"${index === 0 ? ' data-autofocus' : ''}>${esc(scope.label)}</button>
      ${keepsText(scope.keeps) ? `<p class="regen-keep">${esc(keepsText(scope.keeps))}</p>` : ''}</li>`).join('')}</ul>
    <div class="regen-actions"><button type="button" class="button quiet" data-action="regen-cancel" data-value="${esc(id)}">Abbrechen</button></div></div>`;
}

/** An attempt that did not produce a new version: the earlier answer is untouched and a new try is one click away. */
export function regenerationFailureMarkup(id: string, detail: string) {
  return `<div class="regen-status is-error" role="alert" data-regen-failed><p class="regen-title">Die neue Antwort konnte nicht erstellt werden.</p>
    ${detail ? `<p>${esc(detail)}</p>` : ''}<p class="regen-keep">Deine bisherige Antwort bleibt erhalten.</p>
    <div class="regen-actions"><button type="button" class="button" data-action="regenerate-message" data-value="${esc(id)}">${icon('refresh')}<span>Erneut versuchen</span></button>
    <button type="button" class="button quiet" data-action="regen-dismiss" data-value="${esc(id)}">Schließen</button></div></div>`;
}

/** Under the earlier version that stays on screen while the job of the new one runs: its real state (the shared task block) and the way to it. */
export function regenerationJobMarkup(group: string, host: string) {
  return `<div class="regen-status" data-regen-job="${esc(group)}"><p class="regen-title">Neue Antwort wird erstellt.</p>${host}
    <p class="regen-keep">Die bisherige Antwort bleibt sichtbar, bis die neue fertig ist. Der Auftrag wird nicht abgebrochen, wenn du hier bleibst.</p>
    <div class="regen-actions"><button type="button" class="button quiet" data-action="version-latest" data-value="${esc(group)}">Neue Version anzeigen</button></div></div>`;
}

/** Says next to the actions why a button cannot act now; used for a click on a button that has to wait. */
export function actionNote(button: HTMLElement | null | undefined, text: string, tone: 'warn' | 'bad' = 'warn') {
  const actions = button?.closest('.msg-actions');
  if (!actions) return;
  actions.querySelector('.msg-feedback')?.remove();
  const note = document.createElement('span');
  note.className = 'msg-feedback';
  note.dataset.tone = tone;
  note.textContent = text;
  actions.append(note);
  window.setTimeout(() => note.remove(), 12000);
}

// ---- editing a message ------------------------------------------------------------------------------------------------
export type EditState = {
  /** `id` is the message the editor was opened on, `head` the message of the current version it will replace, `current` its text. */
  id: string; head: string; original: string; current: string; earlier: boolean; text: string; sending: boolean; error: string; confirm: boolean; jobs: number;
  /** The draft came back from an earlier visit; `saved` says the browser holds the unsent text. */
  restored: boolean; saved: boolean;
  /** The field had the focus when the page was last drawn / the next redraw has to give it the focus. */
  focused: boolean; want: boolean; selection: [number, number];
};

export const editChanged = (edit: EditState) => edit.text.trim() !== edit.original.trim();
/** Sending needs text that differs from the current version: the same text again would only repeat the job. */
export const editSendable = (edit: EditState) => !edit.sending && edit.text.trim() !== '' && edit.text.trim() !== edit.current.trim() && edit.text.length <= LIMIT;

/** The message while it is edited: a field in place of the text, with its own buttons. */
export function editorMarkup(edit: EditState) {
  const id = 'edit-' + edit.id;
  const owner = edit.earlier ? 'Zur aktuellen Fassung' : 'Zu dieser Nachricht';
  const jobs = edit.jobs ? `${owner} ${edit.jobs === 1 ? 'gehört ein Auftrag' : 'gehören ' + edit.jobs + ' Aufträge'}. Bestehende Aufträge, Texte und Bilder bleiben erhalten; die neue Fassung startet einen eigenen Auftrag.` : '';
  const note = edit.earlier ? 'Du bearbeitest eine frühere Fassung. Die neue Fassung ersetzt die aktuelle; beide bleiben über „Fassung“ erhalten. ' + jobs
    : jobs || 'Die bisherige Fassung bleibt erhalten und lässt sich über „Fassung“ wieder öffnen.';
  return `<article class="message user editing" aria-label="Nachricht wird bearbeitet"><div class="message-content"><h2>Du</h2>
    <form class="message-editor" data-message-editor="${esc(edit.id)}" novalidate>
      <label for="${id}" class="sr-only">Nachricht bearbeiten</label>
      <textarea id="${id}" class="edit-field" name="edit" rows="3" maxlength="${LIMIT}" aria-describedby="${id}-hint ${id}-status"${edit.sending ? ' readonly' : ''}>${esc(edit.text)}</textarea>
      <p class="edit-hint" id="${id}-hint">${esc(note.trim())} Strg+Enter sendet · Escape bricht ab.</p>
      <p class="edit-status${edit.error ? ' is-error' : ''}" id="${id}-status" role="${edit.error ? 'alert' : 'status'}">${esc(edit.sending ? 'Die neue Fassung wird gesendet …' : edit.error || (edit.restored ? 'Ungesendeter Entwurf wiederhergestellt.' : ''))}</p>
      ${edit.confirm ? `<div class="edit-confirm" role="alertdialog" aria-labelledby="${id}-confirm"><p id="${id}-confirm">Deine Änderungen gehen verloren. Verwerfen?</p>
        <div class="edit-actions"><button type="button" class="button quiet" data-action="edit-resume" data-autofocus>Weiter bearbeiten</button>
        <button type="button" class="button" data-action="edit-discard">Änderungen verwerfen</button></div></div>`
      : `<div class="edit-actions"><button type="button" class="button quiet" data-action="edit-cancel"${edit.sending ? ' disabled' : ''}>Abbrechen</button>
        <button type="submit" class="button primary" data-edit-send${editSendable(edit) ? '' : ' disabled'}>Speichern und senden</button></div>`}
    </form></div></article>`;
}

/** The field grows with its text, up to most of the screen; longer prompts scroll inside it. */
export function growField(field: HTMLTextAreaElement) {
  field.style.blockSize = 'auto';
  field.style.blockSize = Math.min(field.scrollHeight + 2, Math.round(window.innerHeight * 0.6)) + 'px';
}

/** What the studio does with a running job when an edited message is sent. */
export type JobChoice = 'parallel' | 'pause' | 'keep';
export type LiveJob = { id: string; type: string; title: string; label: string; pausable: boolean; singleton: boolean };

export function jobDecisionMarkup(jobs: LiveJob[]) {
  const single = jobs.some(job => job.singleton);
  const pause = jobs.every(job => job.pausable);
  const list = `<ul class="plain-list note-list">${jobs.map(job => `<li><strong>${esc(job.title)}</strong> · ${esc(job.label)}</li>`).join('')}</ul>`;
  const choice = (value: JobChoice, label: string, hint: string, style = 'button') =>
    `<li><button type="button" class="${style}" data-action="edit-job-choice" data-value="${value}">${esc(label)}</button><p class="muted">${esc(hint)}</p></li>`;
  return `<p>${jobs.length === 1 ? 'Zu dieser Nachricht gehört ein Auftrag, der noch nicht abgeschlossen ist:' : 'Zu dieser Nachricht gehören Aufträge, die noch nicht abgeschlossen sind:'}</p>${list}
    <p>Nichts wird abgebrochen oder gelöscht. ${single ? 'Pro Geschichte läuft nur eine Produktion, deshalb lässt sich die Nachricht jetzt nicht als zweiter Auftrag senden. Pausiere oder beende die Produktion in ihrer Karte, wenn du neue Vorgaben brauchst.' : 'Was soll mit der neuen Fassung geschehen?'}</p>
    <ul class="decision-list">
      ${single ? '' : choice('parallel', 'Auftrag weiterlaufen lassen, neue Fassung als eigenen Auftrag starten', 'Beide Aufträge bleiben getrennt. Ein Bildauftrag wartet, bis der Bilddienst frei ist.', 'button primary')}
      ${single || !pause ? '' : choice('pause', 'Auftrag pausieren, neue Fassung starten', 'Der bisherige Auftrag wird angehalten und kann später auf seiner Karte fortgesetzt werden.')}
      ${choice('keep', single ? 'Verstanden, Bearbeitung offen lassen' : 'Nicht senden, Auftrag unverändert weiterführen', 'Dein bearbeiteter Text bleibt im Feld stehen.', 'button quiet')}
    </ul>`;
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

/** Under the answer that is being made again: the real state of the request, with its clock and a stop button. */
export function regenerationMarkup() {
  return `<div class="regen-status" data-regen-status><p class="regen-title">Neue Antwort wird erstellt.</p>
    <p class="stream-status" data-phase="${stream.phase}" role="status"><span class="stream-dot" aria-hidden="true"></span><span class="stream-text">${esc(statusText(stream.phase, 0, 0))}</span>
      <time class="stream-clock" data-stream-clock>0 s</time></p>
    <p class="regen-keep">Die bisherige Antwort bleibt sichtbar, bis die neue fertig ist.</p>
    <div class="regen-actions"><button type="button" class="button quiet" data-action="stop">${icon('stop')}<span>Stopp</span></button></div></div>`;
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

export function streamStart(scroll = true) {
  streamEnd();
  Object.assign(stream, { active: true, started: Date.now(), phase: 'sending', text: '', lastRender: 0 });
  announce(scroll ? 'Antwort wird erzeugt.' : 'Neue Antwort wird erstellt.');
  if (scroll) window.setTimeout(() => { if (stream.active) toBottom(); }, 0);      // the new message is drawn right after this call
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
