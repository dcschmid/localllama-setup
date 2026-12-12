import { receiptMarkup, visualProfileDialog, type VisualReceipt } from './visual';
import { ApiError, api, type Alias, chat, esc, json, post, prefs, scope, stream, type Document, type Msg, type Project, type Session } from './core';
import { Organizer, chatEntry, type Entry, type ManagedView } from './organizer';
import { chapterMenu, chapterPlanDialog, chapterTools, requestDialog, settingsDialog,
  storyInfo, storyJob, storyJobMarkup, storyMarkup, storyPost, type StoryInfo, type StoryJob, type StoryRequest } from './story';
import { Editor } from './editor';
import { artReviewDialog, editPlanDialog, exportManuscript, imagesDialog, manuscript, manuscriptDialog, planDialog, productionAct, productionCard,
  productionInfo, productionJob, proposeDialog, type ProductionJob } from './production';
import { liveMarkup, refreshTimes, stateInfo, type Link, type Monitor } from './production-monitor';
import { icon, type IconName } from './icons';
import { loadSystemStatus } from './settings-ui';
import { SEARCH_HINT, noHits, searchResults, searchSummary, type ChatHit, type DocHit } from './organizer-ui';
import { actionNote, bindComposerCount, bindCopyMenu, closeCopyMenu, composerHint, copyFailed, editChanged, editSendable, editorMarkup, flashCopied, growField, hasText, jobDecisionMarkup, messageActions,
  regenerationChoiceMarkup, regenerationFailureMarkup, regenerationJobMarkup, regenerationMarkup, streamEnd, streamingMarkup, streamSent, streamStart, streamToken, toggleCopyMenu,
  type EditState, type JobChoice, type LiveJob, type RegenInfo } from './chat-ui';
import { hasMarkdown, plainText, richHtml, writeClipboard } from './copy';
import { currentVersion, earlierJobs, groupOf, jobOf, jobsFrom, nextRevision, promptOf, revisionOf, transcriptOf, versionsOf, type JobRef } from './revisions';
import { applyLibraryFilter, attachmentsView, bindLibrary, docsView, galleryView, imageDialogMarkup, imageCaption, resetLibraryFilter, sourcesMarkup, thumbGrid, type LibChat } from './library-ui';
import { TERMINAL, errorResolvers, mountTray, statusInfo, store as taskStore, taskHost, trayButton, typeLabel, type TaskRecord } from './tasks';
import { projectTitle, routeIntent, suggestions, tools, type Intent, type Mode, type Tool } from './intent';
import * as ie from './image-edit';
import * as md from './models';
import { comparisonCard, comparisonDialog, modelsDialog, pickerMarkup } from './models-ui';
import { advancedFields, compareMarkup, composerTray, editCard, needsColorMarkup, needsMaskMarkup, userImages } from './image-edit-ui';
import { openMaskEditor } from './mask-editor';
import { $, announce, button, describe, details, dialogForm, download, formatDate, iconButton, imageUrl, main, mark, markdown, plainTitle, safeImageId, showDialog, sourceLink, visualErrors } from './studio-ui';

type DocSummary = Pick<Document, 'id' | 'title' | 'kind' | 'status' | 'updated' | 'version' | 'folder_id' | 'story_number'> & { project_id?: string };
type Attachment = { id: string; name: string; folder_id?: string; size: number };
type ProjectDetail = Project & { documents: DocSummary[]; attachments?: Attachment[]; chats?: Session[] };
type Memory = { kind: string; key: string; body: string };
type ImageItem = { id: string; name?: string; folder_id?: string | null; trashed?: boolean;
  alt?: string; visual_profile?: VisualReceipt; request?: { prompt?: string }; created?: number };
type ImageJob = { id?: string; status: string; image_id?: string; progress?: number; error?: string;
  alt?: string; visual_profile?: VisualReceipt; request?: { prompt?: string }; dimensions?: [number, number]; waiting_reason?: string };
type QualityReceipt = { language: string; profile: string; skill_version?: string | null; skills: Array<{ name: string; version: string }>;
  audit: { completed: boolean; models: string[]; calls: number; limits: string[]; findings: { confirmed: number } };
  passes: Array<{ pass: number; accepted: boolean; reason?: string | null; applied: unknown[]; rejected: Array<{ error: string }> }>;
  recheck: { required: boolean; completed: boolean; remaining: Array<{ quote: string; issue: string }> };
  final: { changed: boolean; confirmed_before: number; corrected: number; sha256_after: string; sha256_before?: string };
  status?: 'completed' | 'generation_failed';
  generation?: { verdict: string; reasons: string[]; clean_prefix_words?: number | null } | null;
  fidelity?: { verdict: string; improved: boolean; hard_failures: Array<{ check: string; detail: string }>; warnings: Array<{ check: string; detail: string }>;
    length: { before: number; after: number; deviation: number } } | null;
  report?: { overall: { score: number | null; pattern_weight_before?: number; pattern_weight_after?: number };
    dimensions: Record<string, { score: number | null; basis: string; reason?: string }>;
    findings: Array<{ quote: string; problem: string; reason: string; severity: string; suggestion: string; status: string; fixed: boolean }>; notes: string[] } };
type Task = { status: string; project_id?: string; document_id?: string; error?: string; image?: ImageJob;
  knowledge?: { folders: string[]; entries: Array<{ title: string; status: string }> };
  quality?: QualityReceipt;
  requirements: { language?: 'de' | 'en'; word_range?: [number, number]; image_size?: string };
  steps: Record<string, { status: string; name?: string; error?: string;
    diagnostics?: Array<{ validation: { words: number; language: string; issues: string[] } }>;
    skills?: Record<string, string>; corrections?: number; publishing?: string; remaining?: number; note?: string;
    summary?: { audit_completed: boolean; skill_loaded: boolean; skill_version?: string | null; rechecked: boolean | null };
    files?: Array<{ name: string; format: string; bytes: number }>; unsupported?: string[];
    findings?: Array<{ quote: string; verdict: string; reason: string; source_url?: string }> }> };
type ResearchJob = { status: string; result?: { document_id?: string }; checkpoint?: {
  stage?: string; paused?: boolean; done_rounds?: number; rounds?: number;
  sources?: Array<{ url: string; title: string }>; open?: string[];
} };
type Decision = { key: string; title: string; status: string; rationale?: string };
type View = 'home' | 'chat' | 'project' | 'library' | 'search' | 'settings' | ManagedView;
type Route = { view: View; id?: string; document?: string; tab?: string };

const navToggle = $<HTMLButtonElement>('#nav-toggle')!;
const navDialog = $<HTMLDialogElement>('#nav-dialog')!;
const mobile = matchMedia('(max-width: 60rem)');
const labels: Record<View, string> = {
  home: 'Neuer Chat', chat: 'Unterhaltung', project: 'Inhalte', library: 'Bibliothek', search: 'Suche', settings: 'Einstellungen',
  folder: 'Ordner', chats: 'Chats', archive: 'Archiv', trash: 'Papierkorb',
};
const kinds: Record<string, string> = {
  story: 'Geschichte', novel: 'Roman', chapter: 'Kapitel', article: 'Artikel', devlog: 'Devlog', research: 'Recherche',
  dossier: 'Dossier', game: 'Spielidee', image: 'Bilder', doc: 'Dokument', custom: 'Unterhaltung',
};
const roles = { partner: 'Creative Partner', critical: 'Critical Designer', planner: 'Production Planner' };
const stageLabels: Record<string, string> = {
  plan: 'Teilfragen planen', search: 'Quellen suchen', read: 'Quellen auswerten', verify: 'Fakten und offene Fragen prüfen', synthesize: 'Dossier schreiben',
};
const imageStates: Record<string, string> = {
  waiting_gpu: 'Wartet auf den Bilddienst', queued: 'In der Warteschlange', pending: 'In der Warteschlange',
  submitting: 'Wird an den Bilddienst übergeben',
  loading: 'Bilddienst wird vorbereitet', generating: 'Bild wird erstellt', running: 'Bild wird erstellt',
  completed: 'Bild fertig', cancelled: 'Bildauftrag abgebrochen', failed: 'Bild konnte nicht erstellt werden',
};
const ended = (status: string) => ['completed', 'partial', 'failed', 'cancelled', 'incomplete'].includes(status);
const path = (value: string) => encodeURIComponent(value);
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{32}$/u.test(value);
const option = (value: string, label: string, selected = false) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;

let route: Route = { view: 'home' };
let revision = 0;
let sessions: Session[] = [];
let project: ProjectDetail | undefined;
let story: StoryInfo | undefined;
let storyFor: string | undefined;
let session: Session | undefined;
let messages: Msg[] = [];
let images: ImageItem[] = [];
let imageOffset = 0;
let moreImages = true;
let loadingImages = false;
let collapsed = false;
let draft = '';
let mode: Mode = 'auto';
const chatModes = new Map<string, Mode>();
let gameRole: keyof typeof roles = 'partner';
let status = '';
let busy = false;
let controller: AbortController | undefined;
let chatDraftContext: Tool | undefined;
let clarify = '';
let options = { image: {} as Record<string, string | number>, research: { mode: 'deep', strategy: 'balanced' } as Record<string, string | number> };
const imageJobs = new Map<string, ImageJob>();
const researchJobs = new Map<string, ResearchJob>();
const dossiers = new Map<string, Document>();
const chatTasks = new Map<string, Task>();
const storyJobs = new Map<string, StoryJob>();
const productionJobs = new Map<string, ProductionJob>();
const productionDocuments = new Map<string, Document>();
// Connection of the browser to one production job. A lost connection never means a failed job.
const productionLinks = new Map<string, Link>();
const productionStreams = new Map<string, { source: EventSource; last: number }>();
const controlBusy = new Set<string>();
const linkFor = (id: string): Link => {
  let link = productionLinks.get(id);
  if (!link) productionLinks.set(id, link = { state: 'polling', failures: 0, offset: 0 });
  return link;
};
const taskDocuments = new Map<string, Document>();
let pendingDispatch: { session: string; text: string; id: string } | undefined;
let pendingChoice: { text: string; kind: 'context' | 'document'; mode: Mode; regenerating?: Regenerating } | undefined;
// Editing a sent message: the open editor, the earlier version the reader looks at (group -> version number), and the edit being sent.
let editing: EditState | undefined;
const viewing = new Map<string, number>();
let revising: { replaces: string; text: string } | undefined;
let jobAnswer: ((choice: JobChoice) => void) | undefined;
// Regenerating an answer: the answer being made again, the choice the reader is asked for, and what is left to say about an attempt.
type Regenerating = { message: Msg; scope?: string; plain: boolean };
let regen: { id: string; group: string; plain: boolean; scope?: string; failed?: string } | undefined;
let regenChoice: { id: string; info: RegenInfo } | undefined;
const regenNotes = new Map<string, string>();       // group -> why the last job version did not finish
const regenWatch = new Set<string>();               // groups whose new job version replaces the open earlier one when it finishes
let regenSignature = '';
const unknownTasks = new Set<string>();       // jobs the backend does not know (any more): asked about once

// Which version of a message the reader looks at (group -> version number) is kept per chat, so a restart brings it back.
const VIEW_KEY = 'studio.versions.';
function saveViews() {
  try {
    if (!session) return;
    if (viewing.size) localStorage.setItem(VIEW_KEY + session.id, JSON.stringify([...viewing]));
    else localStorage.removeItem(VIEW_KEY + session.id);
  } catch { /* the choice then lasts until the page is left */ }
}
function setView(group: string, version?: number) {
  if (version === undefined) viewing.delete(group); else viewing.set(group, version);
  saveViews();
}
function clearViews() { viewing.clear(); saveViews(); }
function restoreViews() {
  try {
    const stored = JSON.parse(localStorage.getItem(VIEW_KEY + (session?.id ?? '')) ?? 'null');
    if (Array.isArray(stored)) for (const entry of stored) {
      const [group, version] = Array.isArray(entry) ? entry : [];
      if (typeof group === 'string' && Number.isInteger(version) && version >= 1 && version < versionsOf(messages, group).length) viewing.set(group, version);
    }
  } catch { /* an unreadable choice is no choice */ }
  saveViews();
}
let worldHint: { name: string; count: number; folder_id: string } | null = null;
const activities: Record<Mode, string> = {
  auto: 'Automatisch erkennen', story: 'Geschichte / Roman', research: 'Deep Research',
  image: 'Bilder erstellen', article: 'Artikel / Devlog', game: 'Spielideen', chat: 'Chat',
};
const polling = new Set<string>();
const pendingButtons = new WeakSet<HTMLButtonElement>();
let navigationLoad: Promise<void> | undefined;

const isManaged = (view: View): view is ManagedView => ['folder', 'chats', 'archive', 'trash'].includes(view);
const organizer = new Organizer({
  navigate: go,
  refresh: refreshOrganizer,
  previewImage: entry => previewImage(entry.id),
  status: setStatus,
});
const editor = new Editor(() => renderEditor(), () => projectOverview(), doc => {
  if (doc.story_number != null) void refreshStory(doc.project_id).catch(() => {});
});
const storyProject = (p?: Project) => p?.kind === 'story' || p?.kind === 'novel';
const kindLabel = (kind: string) => kinds[kind] ?? 'Inhalt';
const typeOf = (kind?: string): Tool | undefined =>
  kind === 'game' ? 'game' : kind === 'article' || kind === 'devlog' ? 'article' : kind === 'story' || kind === 'novel' ? 'story' : undefined;

function setStatus(text: string) {
  status = text;
  const target = $('#view-status');
  if (target) target.textContent = text;
}

function navItem(action: string, label: string, glyph: IconName, current: boolean) {
  return `<button class="nav-item${action === 'new' ? ' new-chat' : ''}" type="button" data-action="${action}"${current ? ' aria-current="page"' : ''}>${icon(glyph)}<span>${label}</span></button>`;
}

function navigation() {
  document.querySelectorAll('[data-navigation]').forEach(region => {
    const inDrawer = region.closest('dialog');
    const focused = region.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
    const href = focused?.getAttribute('href');
    const action = focused?.dataset.action;
    const value = focused?.dataset.value;
    const folder = focused?.closest<HTMLDetailsElement>('details[data-studio-folder]')?.dataset.studioFolder;
    const scroll = $('.side-recents', region)?.scrollTop ?? 0;
    region.innerHTML = `<div class="side-content"><div class="side-brand">${mark()}<span>Creative Studio</span>
      ${inDrawer ? iconButton('close-nav', 'Seitenleiste schließen', 'x') : ''}</div>
      <nav aria-label="Chat starten"><div class="nav-stack">
        ${navItem('new', 'Neuer Chat', 'plus', route.view === 'home')}
      </div></nav>
      <div class="side-recents">${organizer.tree(route.id ?? session?.id)}</div>
      <nav class="side-secondary" aria-label="Studio"><div class="nav-stack">
        ${navItem('library', 'Bibliothek', 'library', route.view === 'library')}
        ${navItem('search', 'Suche', 'search', route.view === 'search')}
        ${navItem('archive', 'Archiv', 'archive', route.view === 'archive')}
        ${navItem('trash', 'Papierkorb', 'trash', route.view === 'trash')}
      </div></nav>
      <div class="side-footer">${navItem('settings', 'Einstellungen', 'settings', route.view === 'settings')}</div>
    </div>`;
    $('.side-recents', region)!.scrollTop = scroll;
    if (focused) {
      const next = Array.from(region.querySelectorAll<HTMLElement>('a, button, summary')).find(node =>
        href ? href === node.getAttribute('href') : action ? action === node.dataset.action && value === node.dataset.value :
          folder && node.tagName === 'SUMMARY' && node.parentElement?.dataset.studioFolder === folder);
      (next ?? $('[data-action="new"]', region))?.focus({ preventScroll: true });
    }
  });
}

function loadNavigation() {
  const request: Promise<void> = Promise.all([api.sessions(), organizer.fetchFolders()])
    .then(([nextSessions, folders]) => {
      if (request !== navigationLoad) return navigationLoad;
      sessions = nextSessions;
      organizer.remember(sessions, folders);
      navigation();
    });
  navigationLoad = request;
  return request;
}

async function refreshOrganizer(action: string, entries: Entry[]) {
  await loadNavigation();
  const current = route;
  if (action === 'duplicate' || action === 'create-chat') return;
  if (isManaged(current.view)) {
    if (current.view === 'folder' && action === 'trash' && !organizer.hasFolder(current.id)) go('#trash');
    else await organizer.list(current.view, current.id);
  } else if (current.view === 'chat') {
    const affectsSession = entries.some(entry => (entry.kind === 'chat' && entry.id === session?.id) ||
      (entry.kind === 'project' && entry.id === session?.project_id));
    if (action === 'archive' && affectsSession) { go('#archive'); return; }
    if (action === 'trash' && current.id && !await api.session(current.id).catch(() => null)) {
      go('#trash');
      return;
    }
    if (action === 'trash' && editor.doc && !await api.document(editor.doc.id).catch(() => null)) {
      closeEditor();
      return;
    }
    if (affectsSession && current.id) {
      session = await api.session(current.id);
      const pid = editor.doc?.project_id ?? session.project_id;
      project = pid ? await api.project(pid) : undefined;
      render();
    }
  } else if (current.view === 'search') {
    const query = $<HTMLInputElement>('#search-query')?.value;
    if (query) await search(query);
  } else if (current.view === 'library') {
    await loadRoute(true);
  }
}

function header() {
  $('#location-label')!.textContent = labels[route.view];
  const open = mobile.matches ? navDialog.open : !collapsed;
  navToggle.setAttribute('aria-controls', mobile.matches ? 'nav-dialog' : 'sidebar');
  navToggle.setAttribute('aria-expanded', String(open));
  navToggle.setAttribute('aria-label', open ? 'Seitenleiste schließen' : 'Seitenleiste öffnen');
  const dark = prefs.theme === 'dark';
  $('#header-actions')!.innerHTML = trayButton() + iconButton('theme', dark ? 'Helles Erscheinungsbild verwenden' : 'Dunkles Erscheinungsbild verwenden', dark ? 'sun' : 'moon');
}

const trayMarkup = () => composerTray(ie.state.attached, ie.state.options,
  { preset: ie.state.preset, mask: ie.state.mask, status: ie.state.status, error: ie.state.error, scope: ie.state.scope, advanced: ie.state.advanced });

function composer() {
  const attached = ie.state.attached;
  const placeholder = attached ? 'Was soll am Bild geändert werden?' : route.view === 'home' ? 'Womit möchtest du anfangen?' : 'Nachricht schreiben …';
  return `<form class="composer" id="composer"><label for="prompt" class="sr-only">Nachricht</label>
    <div id="attach-host">${trayMarkup()}</div>
    <textarea id="prompt" name="prompt" required rows="2" maxlength="12000" placeholder="${placeholder}">${esc(draft)}</textarea>
    <div class="composer-actions"><div class="composer-tools"><label for="chat-activity" class="sr-only">Tätigkeit</label>
    <select id="chat-activity" class="field chat-activity">${Object.entries(activities).filter(([key]) => key !== 'chat')
      .map(([key, label]) => option(key, label, key === mode || (key === 'auto' && mode === 'chat'))).join('')}</select>
    ${md.registry.value ? pickerMarkup(md.registry.value.models, chosenModel(), md.registry.value.retired) : ''}
    ${ie.state.options?.available === false ? '' : iconButton('attach-image', 'Bild anhängen', 'paperclip')}
    <input type="file" id="image-file" accept="${ie.ACCEPT}" hidden tabindex="-1">
    ${iconButton('tools', 'Werkzeugoptionen', 'settings')}
    ${mode === 'story' && !storyProject(project) ? button('production-propose', 'Geschichte planen', 'book') : ''}
    ${project?.kind === 'game' ? button('game-role', roles[gameRole], 'game', 'button quiet tool-label') : ''}</div>
    ${sendControl()}
    </div></form>${composerHint(busy)}`;
}

/** Draws only the picture area of the composer again: the text and the caret stay where they are. */
function renderTray() {
  const host = $('#attach-host', main);
  if (!host) { render('prompt'); return; }
  host.innerHTML = trayMarkup();
  const prompt = $<HTMLTextAreaElement>('#prompt', main);
  if (prompt) prompt.placeholder = ie.state.attached ? 'Was soll am Bild geändert werden?' : route.view === 'home' ? 'Womit möchtest du anfangen?' : 'Nachricht schreiben …';
}

const sendControl = () => busy ? `<button class="button stop" type="button" data-action="stop" aria-label="Stopp: Antwort stoppen">${icon('stop')}<span>Stopp</span></button>`
  : `<button class="button primary send" type="submit" aria-label="Nachricht senden">${icon('up')}</button>`;

/** Shows a running or finished request on the composer (the stop button, the hint) without drawing it again: its text and focus stay. */
function refreshComposerState() {
  const control = $('.composer-actions > .stop, .composer-actions > .send', main);
  if (control) {
    const next = document.createElement('div');
    next.innerHTML = sendControl();
    control.replaceWith(next.firstElementChild!);
  }
  const hint = $('#composer-hint', main);
  if (hint) hint.outerHTML = composerHint(busy);
}

function home() {
  return `<div class="home"><section class="welcome" aria-labelledby="welcome-title"><div class="welcome-inner">
    <h1 id="welcome-title" class="welcome-title">Was möchtest du <em>heute machen?</em></h1>
    <div class="suggestions" role="group" aria-label="Vorschläge">${suggestions.map(item =>
      `<button type="button" class="suggestion" data-action="suggestion" data-value="${item.id}">${icon(item.icon)}<span>${item.label}</span>${icon('turn')}</button>`).join('')}</div>
    ${composer()}<p id="view-status" class="feedback" role="status">${esc(status)}</p>
    </div></section></div>`;
}

function projectOverview(includeTools = true): string {
  if (!project) return '';
  const info = storyFor === project.id ? story : undefined;
  const chapter = info?.chapters.find(item => item.id === editor.doc?.id);
  const activeChapter = chapter && editor.doc ? { ...chapter, status: editor.doc.status } : chapter;
  return `${includeTools && activeChapter ? chapterTools(activeChapter) : ''}
    <details class="project-outline"${$('.project-outline')?.hasAttribute('open') ? ' open' : ''}><summary>${info ? 'Kapitelnavigation' : 'Dokumente'}</summary>
    ${info ? storyMarkup(info, true, editor.doc?.id) : ''}
    <ul class="plain-list">${project.documents.filter(d => d.story_number == null).map(d => `<li>${button('open-doc', d.title || 'Ohne Titel', 'text', 'button quiet', d.id)}</li>`).join('')}</ul>
    ${button('project-notes', 'Notizen', 'book')}
    </details>`;
}

function imageMedia(id: string, alt: string, actions = true) {
  return `<figure class="image-result"><button type="button" class="image-button" aria-label="Bild vergrößern" data-action="preview-image" data-value="${id}">
    <img src="${imageUrl(id)}" alt="${esc(alt.slice(0, 180))}" loading="${actions ? 'eager' : 'lazy'}"></button>
    ${actions ? `<figcaption class="editor-actions">${button('regen', 'Erneut generieren', undefined, 'button quiet', id)}
      ${button('variant', 'Variante erstellen', undefined, 'button quiet', id)}
      ${button('edit-image', 'Bild bearbeiten', 'pencil', 'button quiet', id)}
      ${button('save-image', 'Zum Chat hinzufügen', undefined, 'button quiet', id)}
      ${button('insert-image', editor.doc ? 'In Dokument übernehmen' : 'In Dokument einfügen', undefined, 'button quiet', id)}</figcaption>` : ''}
    </figure>`;
}

const passReason: Record<string, string> = { no_valid_edit: 'keine sichere Änderung gefunden', no_improvement: 'keine Verbesserung',
  introduced_defect: 'hätte einen neuen Fehler erzeugt', seam_damaged: 'hätte einen Satz beschädigt', constraint_violated: 'hätte die Vorgabe verletzt',
  markup_changed: 'hätte Struktur verändert', quote_changed: 'hätte ein Zitat verändert', number_changed: 'hätte eine Zahl verändert', term_changed: 'hätte einen Namen verändert' };
const profileLabel: Record<string, string> = { general: 'Allgemein', story: 'Erzähltext', dialogue: 'Dialog', article: 'Sachtext', essay: 'Essay',
  blog: 'Blog', technical: 'Technik', marketing: 'Werbetext' };
const dimensionLabel: Record<string, string> = { natural_language: 'Natürliche Sprache', ai_pattern_detection: 'KI-typische Muster', repetition: 'Wiederholungen',
  grammar: 'Grammatik', clarity: 'Klarheit', voice_consistency: 'Stimmkonsistenz', instruction_following: 'Auftragstreue', factual_fidelity: 'Inhaltstreue',
  narrative_continuity: 'Erzählkontinuität' };
const severityLabel: Record<string, string> = { high: 'hoch', med: 'mittel', low: 'niedrig' };
const fidelityLabel: Record<string, string> = { length: 'Länge', 'numbers-missing': 'fehlende Zahl', 'numbers-added': 'neue Zahl', 'names-missing': 'fehlender Name', 'names-added': 'neuer Name',
  'quotes-changed': 'geänderte wörtliche Rede', vocabulary: 'Wortschatz', 'new-content': 'neuer Inhalt', order: 'Reihenfolge', repetition: 'mehr Wiederholung' };
function qualityReport(q: QualityReceipt, documentId?: string) {
  const r = q.report;
  if (!r) return '';
  const dimension = Object.entries(r.dimensions).map(([key, d]) =>
    `<li>${esc(dimensionLabel[key] ?? key)}: ${d.score === null ? '<span class="muted">nicht gemessen</span>' : `<strong>${d.score}</strong>`}${d.score === null && d.reason ? ` <span class="muted">(${esc(d.reason)})</span>` : ''}</li>`).join('');
  const items = r.findings.slice(0, 14).map(f => `<li><strong>${esc(severityLabel[f.severity] ?? f.severity)}</strong> · „${esc(f.quote)}“ – ${esc(f.problem)}${f.suggestion ? ` <span class="muted">Vorschlag: ${esc(f.suggestion)}</span>` : ''}${f.fixed ? ' <em>(korrigiert)</em>' : ''}</li>`).join('');
  const checks = q.fidelity ? `<p>Gegenprüfung mit dem Original: ${q.fidelity.verdict === 'accept' ? 'bestanden' : 'abgelehnt'}${q.fidelity.hard_failures.length ? ' (' + q.fidelity.hard_failures.map(h => esc(fidelityLabel[h.check] ?? h.check)).join(', ') + ')' : ''}${q.fidelity.warnings.length ? ' · Hinweise: ' + q.fidelity.warnings.map(w => esc(fidelityLabel[w.check] ?? w.check)).join(', ') : ''}</p>` : '';
  return `<details data-job-detail="quality-report"><summary>Prüfbericht</summary>
    <p class="muted">Die Zahlen zählen Befunde. Sie sind kein Beleg für die Urheberschaft und keine Erkennungswahrscheinlichkeit.</p>
    <ul>${dimension}</ul>${checks}
    ${items ? `<p>Befunde (${r.findings.length}):</p><ol>${items}</ol>` : '<p>Keine Befunde.</p>'}
    ${documentId && q.final.changed ? `<p class="editor-actions">${button('quality-original', 'Original ansehen', undefined, 'button quiet', documentId)}${button('quality-diff', 'Unterschiede', undefined, 'button quiet', documentId)}</p>` : ''}</details>`;
}
function qualityDetails(q: QualityReceipt, documentId?: string) {
  const failed = q.status === 'generation_failed' ? `<p class="mc-error">Der Text ist ein Wiederholungsfehler des Modells (${esc((q.generation?.reasons ?? []).join('; '))}). Er wurde nicht bearbeitet und bleibt als Original erhalten${q.generation?.clean_prefix_words ? `; die ersten ${q.generation.clean_prefix_words} Wörter sind noch brauchbar` : ''}.</p>` : '';
  const skill = q.skills.map(s => s.name + ' ' + s.version).join(' · ') || 'kein Skill nachgewiesen';
  return failed + qualityReport(q, documentId) + `<details data-job-detail="quality-receipt"><summary>Nachweis der Qualitätsprüfung</summary>
    <ul><li>${esc(q.language)} · ${esc(profileLabel[q.profile] ?? q.profile)} · ${esc(skill)}</li>
    <li>${q.audit.completed ? 'Sprachprüfung abgeschlossen' : 'Sprachprüfung unvollständig'} · ${q.audit.calls} Modellaufruf${q.audit.calls === 1 ? '' : 'e'}${q.audit.models.length ? ' (' + esc(q.audit.models.join(', ')) + ')' : ''}</li>
    <li>${q.final.confirmed_before} bestätigt · ${q.final.corrected} korrigiert · ${q.recheck.remaining.length} offen</li>
    ${q.passes.map(p => `<li>Durchlauf ${p.pass}: ${p.accepted ? p.applied.length + ' Änderung' + (p.applied.length === 1 ? '' : 'en') + ' übernommen' : 'verworfen (' + esc(passReason[p.reason ?? ''] ?? p.reason ?? '') + ')'}${p.rejected.length ? ', ' + p.rejected.length + ' Änderung' + (p.rejected.length === 1 ? '' : 'en') + ' abgelehnt' : ''}</li>`).join('')}
    <li>${q.recheck.required ? (q.recheck.completed ? 'Nach der Korrektur erneut geprüft' : 'Nachprüfung unvollständig') : 'Keine Korrektur nötig'} · Endfassung ${esc(q.final.sha256_after.slice(0, 12))}</li>
    ${q.audit.limits.length ? '<li>Einschränkung: ' + q.audit.limits.map(esc).join(', ') + '</li>' : ''}</ul></details>`;
}
const knowledgeStatus: Record<string, string> = { confirmed: 'Bestätigt', reference: 'Referenz', unresolved: 'Ungeklärt' };
const taskErrors: Record<string, string> = {
  content_knowledge_missing: 'Im Ordner liegt kein passendes Wissen für diesen Auftrag vor. Lege Ordnerwissen an oder bestätige es zuerst.',
  content_export_failed: 'Die Datei konnte nicht geschrieben werden.',
  content_export_invalid: 'Die erstellte Datei stimmt nicht mit dem gespeicherten Text überein und wird nicht angeboten.',
  content_export_missing: 'Die Datei fehlt oder wurde verändert und wird nicht angeboten.',
  writing_template_mismatch: 'Das Schreibprofil hat die erwarteten Human-Writing-Regeln nicht übernommen.',
  writing_service_unavailable: 'Das Schreibmodell oder der Human Writing Skill ist gerade nicht erreichbar.',
  writing_empty: 'Das Schreibmodell hat keinen Text geliefert.',
  lint_failed: 'Die Prüfung mit dem Human Writing Skill konnte nicht abgeschlossen werden.',
  writing_validation_failed: 'Der Entwurf erfüllte nach der Überarbeitung die Vorgaben für Sprache oder Wortzahl nicht.',
  project_name_ambiguous: 'Mehrere Geschichten haben diesen Namen. Wähle sie unter Inhalte.',
  image_archive_missing: 'Das Bild fehlt im Bildarchiv.',
  image_invalid_png: 'Die Antwort des Bilddienstes ist kein gültiges PNG.',
  image_dimensions_mismatch: 'Das gespeicherte Bild hat ein anderes Format als angefordert.',
  image_job_not_found: 'Der Bilddienst findet diesen Auftrag nicht mehr.',
  image_submission_uncertain: 'Der Bilddienst hat die Annahme nicht bestätigt. Prüfe die Galerie vor einem erneuten Versuch.',
  image_service_unreachable: 'Der Bilddienst ist gerade nicht erreichbar.',
  image_auth_required: 'Der Bilddienst hat den Zugriff verweigert. Prüfe die lokale Dienstkonfiguration.',
  variant_source_missing: 'In dieser Unterhaltung ist noch kein fertiges Bild für eine Variante verfügbar.',
  gpu_wait_timeout: 'Der Bilddienst blieb während der Wartezeit belegt.',
};
const taskFailure = (code?: string) => code?.startsWith('visual_') ? visualErrors[code.split(':')[0]] : code?.startsWith('writing_skill_missing:') ?
  'Der lokale Schreibskill fehlt: ' + code.split(':')[1] : taskErrors[code ?? ''];

function taskContent(id: string) {
  const task = chatTasks.get(id);
  if (!task) return '<p>Auftrag wird geladen …</p>';
  const writing = task.steps.writing;
  const review = task.steps.review;
  const fileStep = task.steps.export;
  const doc = task.document_id ? taskDocuments.get(task.document_id) : undefined;
  const image = task.image;
  const savedImage = image?.status === 'completed' && safeImageId(image.image_id);
  const requirements = task.requirements;
  const requested = [
    requirements.language === 'en' ? 'Englisch' : requirements.language === 'de' ? 'Deutsch' : '',
    requirements.word_range ? (requirements.word_range[0] === requirements.word_range[1]
      ? requirements.word_range[0] : requirements.word_range.join('–')) + ' Wörter' : '',
    requirements.image_size?.replace('x', ' × '),
  ].filter(Boolean).join(' · ');
  const writingStatus = writing?.status === 'generating' ? 'Text wird geschrieben' :
    writing?.status === 'validating' ? 'Human Writing prüft den Text' :
    writing?.status === 'researching' ? 'Quellen werden recherchiert' :
    writing?.status === 'planning' ? 'Artikel wird geplant' :
    writing?.status === 'fact-checking' ? 'Article Writing prüft die Belege' :
    writing?.status === 'revising' ? 'Text wird überarbeitet' : writing?.status === 'pending' ? 'Schreiben vorgesehen' :
    review?.status === 'validating' ? 'Human Writing prüft den Text' : review?.status === 'revising' ? 'Text wird überarbeitet' : '';
  const factStatus: Record<string, string> = { supported: 'Belegt', unsupported: 'Beleg fehlt',
    disputed: 'Widersprüchlich', unverified: 'Offen', editorial: 'Redaktionell' };
  const skillList = Object.entries(writing?.skills ?? {}).map(([name, version]) => name + ' ' + version).join(' · ');
  const error = taskFailure(task.error) || (task.error ? 'Der Auftrag konnte nicht vollständig ausgeführt werden.' : '');
  const imageError = task.steps.image?.error || image?.error;
  const imageStatus = image?.status ?? task.steps.image?.status;
  const progress = typeof image?.progress === 'number' && image.progress > 0 && image.progress <= 1
    ? Math.round(image.progress * 100) : undefined;
  const shared = taskStore.get(id);
  return `${taskHost(id)}${shared ? '' : `<p class="job-title">${task.status === 'completed' ? 'Auftrag abgeschlossen' :
      task.status === 'partial' ? 'Auftrag teilweise abgeschlossen' : task.status === 'failed' ?
        'Auftrag fehlgeschlagen' : task.status === 'cancelled' ? 'Auftrag abgebrochen' : 'Auftrag läuft'}</p>`}
    ${requested ? `<p class="muted">${esc(requested)}</p>` : ''}
    ${error && !shared ? '<p>' + esc(error) + '</p>' : ''}
    ${writingStatus && !shared ? '<p>' + writingStatus + ' …</p>' : ''}
    ${writing?.corrections ? `<p>${writing.corrections} Textfehler automatisch korrigiert.</p>` : ''}
    ${writing?.publishing === 'needs_review' ? '<p>Der Artikel bleibt zur redaktionellen Prüfung als Entwurf gespeichert.</p>' : ''}
    ${skillList || writing?.findings?.length ? `<details data-job-detail="article-quality"><summary>Prüfdetails</summary>
      ${skillList ? '<p>' + esc(skillList) + '</p>' : ''}
      ${writing?.findings?.length ? '<ul>' + writing.findings.map(f => '<li><strong>' +
        esc(factStatus[f.verdict] ?? 'Offen') + '</strong> ' + (f.quote ? '„' + esc(f.quote) + '“ ' : '') +
        esc(f.reason) + (f.source_url ? ' ' + sourceLink(f.source_url, 'Quelle') : '') + '</li>').join('') + '</ul>' : ''}
      </details>` : ''}
    ${writing?.status === 'failed' ? '<p>' + esc(taskFailure(writing.error) || 'Die Texterstellung ist fehlgeschlagen.') + '</p>' : ''}
    ${doc ? `<section class="task-result" aria-label="Gespeichertes Dokument"><h3>${esc(doc.title)}</h3>
      <p>Text gespeichert${writing?.diagnostics?.at(-1) ? ' · ' + writing.diagnostics.at(-1)!.validation.words + ' Wörter' : ''}</p>
      <div class="prose" lang="${doc.lang === 'en' ? 'en' : 'de'}">${markdown(doc.body)}</div>
      ${button('open-doc', 'Entwurf öffnen', 'text', 'button', doc.id)}</section>` : ''}
    ${task.quality ? qualityDetails(task.quality, task.document_id) : ''}
    ${review?.status === 'completed' ? `<p>${review.corrections ? `${review.corrections} Textbefund${review.corrections === 1 ? '' : 'e'} automatisch korrigiert.` :
      'Die Prüfung hat keinen Befund korrigiert.'}${review.remaining ? ` ${review.remaining} Hinweis${review.remaining === 1 ? '' : 'e'} bleib${review.remaining === 1 ? 't' : 'en'} offen.` : ''}</p>` : ''}
    ${review?.status === 'failed' ? '<p>' + esc(taskFailure(review.error) || 'Die Prüfung konnte nicht abgeschlossen werden.') + '</p>' : ''}
    ${review?.findings?.length ? `<details data-job-detail="content-review"><summary>Befunde der Prüfung</summary><ul>${review.findings.map(f =>
      '<li>' + (['open', 'corrected'].includes(f.verdict) ? '<strong>' + (f.verdict === 'open' ? 'Offen' : 'Korrigiert') + '</strong> ' : '') +
      (f.quote ? '„' + esc(f.quote) + '“ ' : '') + esc(f.reason) + '</li>').join('')}</ul></details>` : ''}
    ${task.knowledge?.entries?.length ? `<details data-job-detail="content-knowledge"><summary>Verwendetes Ordnerwissen</summary><ul>${task.knowledge.entries.map(e =>
      '<li>' + esc(e.title) + ' · ' + esc(knowledgeStatus[e.status] ?? e.status) + '</li>').join('')}</ul></details>` : ''}
    ${savedImage && image?.image_id ? `<section class="task-result" aria-label="Gespeichertes Bild">
      <p>Bild erstellt${image.dimensions ? ' · ' + image.dimensions.join(' × ') : ''}</p>
      ${imageMedia(image.image_id, image.alt ?? image.request?.prompt ?? 'Generiertes Bild')}${receiptMarkup(image.visual_profile)}</section>` : ''}
    ${!savedImage && imageStatus && imageStatus !== 'skipped' ? `<p class="job-title">${esc(imageStates[imageStatus] ??
      (imageStatus === 'pending' ? 'Bildauftrag vorgesehen' : 'Bildauftrag läuft'))}</p>
      ${imageStatus === 'failed' ? '<p>' + esc(taskFailure(imageError) || 'Der Bilddienst hat den Auftrag nicht abgeschlossen.') + '</p>' : ''}
      ${image?.waiting_reason === 'image_service_unreachable' ? '<p>Der Bilddienst ist gerade nicht erreichbar. Das Studio versucht es erneut.</p>' : ''}
      ${progress !== undefined ? `<label>Bildfortschritt · ${progress} %<progress value="${progress}" max="100"></progress></label>` : ''}
      ${image?.id && !ended(imageStatus) ? button('cancel-image', 'Bildauftrag abbrechen', undefined, 'button', image.id) : ''}` : ''}
    ${task.steps.image?.status === 'skipped' && review?.status !== 'skipped' ? '<p>Der Bildauftrag konnte nicht gestartet werden.</p>' : ''}
    ${fileStep?.status === 'completed' && fileStep.files?.length ? '<p class="editor-actions">' + fileStep.files.map(f =>
      `<a class="button" href="/api/chat/tasks/${id}/files/${encodeURIComponent(f.name)}" download>${esc(f.name)} herunterladen</a>`).join(' ') + '</p>' : ''}
    ${fileStep?.status === 'completed' && fileStep.unsupported?.length ? '<p class="muted">Erstellt wurde Markdown. Nicht unterstützt: ' + fileStep.unsupported.map(esc).join(', ') + '.</p>' : ''}
    ${fileStep?.status === 'failed' ? '<p>' + esc(taskFailure(fileStep.error) || 'Die Datei konnte nicht erstellt werden.') + '</p>' : ''}`;
}

function jobContent(kind: string, id: string) {
  if (kind === 'comparison') return comparisonCard(md.comparisons.get(id));
  if (kind === 'image-edit') return editCard(ie.versionOfJob(session?.id, id), ie.versions.get(session?.id ?? '') ?? [], taskHost(id));
  if (kind === 'story-job') return storyJobMarkup(storyJobs.get(id));
  if (kind === 'production-job') return productionCard(productionJobs.get(id), productionDocuments, imageMedia, linkFor(id));
  if (kind === 'chat-task') return taskContent(id);
  if (kind === 'image') {
    const job = imageJobs.get(id);
    if (!job) return '<p>Bildauftrag wird geladen …</p>';
    if (job.status === 'completed' && safeImageId(job.image_id)) return imageMedia(job.image_id, job.alt ?? job.request?.prompt ?? 'Generiertes Bild') +
      receiptMarkup(job.visual_profile);
    return `${taskHost(id)}${taskStore.get(id) ? '' : `<p class="job-title">${esc(imageStates[job.status] ?? 'Bildauftrag läuft')}</p>`}
      ${job.status === 'failed' ? `<p>${job.error === 'gpu_wait_timeout' ? 'Der Bilddienst blieb belegt. Sende den Wunsch bei Bedarf erneut.' : 'Prüfe die Bildeinstellungen oder versuche es erneut.'}</p>` : ''}
      ${job.status === 'completed' ? '<p>Das Bild ist derzeit nicht verfügbar.</p>' : ''}
      ${!ended(job.status) ? button('cancel-image', 'Bildauftrag abbrechen', undefined, 'button', id) : ''}`;
  }
  const job = researchJobs.get(id);
  if (!job) return '<p>Recherche wird geladen …</p>';
  const cp = job.checkpoint ?? {};
  const title = job.status === 'completed' ? 'Dossier fertig' : job.status === 'failed' ? 'Recherche unterbrochen' : job.status === 'cancelled' ? 'Recherche abgebrochen' :
    cp.paused ? 'Recherche pausiert' : stageLabels[cp.stage ?? 'plan'] ?? 'Recherche läuft';
  const docId = job.result?.document_id;
  const dossier = docId ? dossiers.get(docId) : undefined;
  const sources = cp.sources ?? [];
  const open = cp.open ?? [];
  return `${taskHost(id)}${taskStore.get(id) ? '' : `<p class="job-title">${title}</p>`}
    ${!ended(job.status) ? `<label>Rechercherunden · ${cp.done_rounds ?? 0} von ${cp.rounds ?? 3}
      <progress value="${cp.done_rounds ?? 0}" max="${cp.rounds ?? 3}"></progress></label>
      ${button(cp.paused ? 'resume-research' : 'pause-research', cp.paused ? 'Fortsetzen' : 'Pausieren', undefined, 'button', id)}
      ${button('cancel-research', 'Recherche abbrechen', undefined, 'button quiet', id)}` : ''}
    ${job.status === 'failed' ? '<p>Die Recherche konnte nicht abgeschlossen werden. Du kannst deine Frage erneut senden.</p>' : ''}
    ${sources.length || open.length ? `<details class="plan-fold" data-job-detail="sources"><summary>Quellen <span class="plan-count">${sources.length}</span></summary>${sourcesMarkup(sources, open)}</details>` : ''}
    ${validId(docId) ? `<details open><summary>Dossier lesen</summary><div class="prose">${dossier ? markdown(dossier.body) : '<p>Dossier wird geladen …</p>'}</div></details>
      ${button('open-doc', 'Dossier öffnen', 'text', 'button', docId)}` : ''}`;
}

const earlierActive = (group: string) => earlierJobs(messages, group).some(job => {
  const task = taskStore.get(job.id);
  return Boolean(task && !TERMINAL.has(task.status));
});

/** Whether an answer can be made again from here. `blocked` is the reason, in words, when the button has to wait; undefined hides the button. */
function regenState(m: Msg, list: Msg[], reading: boolean): { blocked?: string } | undefined {
  if (m.role !== 'assistant' || busy || editing || reading || regen || regenChoice) return undefined;
  if (!promptOf(list, m.id)) return undefined;
  const job = jobOf(m);
  if (!job) return String(m.meta?.kind ?? '') === '' && hasText(m) ? {} : undefined;
  if (job.kind === 'story-job' || job.kind === 'image-edit') return undefined;
  if (earlierActive(groupOf(m))) return { blocked: 'Für diese Antwort läuft noch ein Auftrag einer früheren Version. Er wird nicht abgebrochen.' };
  const task = taskStore.get(job.id);
  if (!task) return {};
  if (!TERMINAL.has(task.status)) return { blocked: `Der Auftrag läuft noch (${statusInfo[task.status]?.label ?? task.status}). Er wird nicht abgebrochen; warte, bis er fertig ist.` };
  if (task.type === 'story_production') return { blocked: 'Eine Story-Produktion startest du nicht von einer Nachricht aus neu. In ihrer Karte kannst du einzelne Schritte wiederholen; alle Kapitel und Bilder bleiben erhalten.' };
  if (task.type === 'article') return { blocked: 'Eine Artikelproduktion mit Recherche startest du nicht von einer Nachricht aus neu. Ihre Karte bietet die einzelnen Schritte an.' };
  return {};
}

/** Under the earlier version that stays open while the job of a newer version runs. */
function regenJobPanel(m: Msg, version: { group: string; position: number; total: number } | undefined) {
  if (m.role !== 'assistant' || !version || version.position >= version.total) return '';
  const latest = versionsOf(messages, version.group).at(-1);
  const job = latest && jobOf(latest);
  const task = job && taskStore.get(job.id);
  return job && task && !TERMINAL.has(task.status) ? regenerationJobMarkup(version.group, taskHost(job.id)) : '';
}

function transcript() {
  const { list, versions } = transcriptOf(messages, viewing);
  const reading = [...versions.values()].some(info => info.position < info.total);
  const signature: unknown[] = [];
  const html = list.map(m => {
    if (editing?.id === m.id) return editorMarkup(editing);
    const version = versions.get(m.id);
    const earlier = Boolean(version && version.position < version.total);
    const again = regenState(m, list, reading);
    const jobPanel = regenJobPanel(m, version);
    signature.push([m.id, again ? again.blocked ?? 'ok' : '', jobPanel ? 'job' : '']);
    const isUser = m.role === 'user';
    const meta = m.meta ?? {};
    const kind = meta.kind;
    const attachment = kind === 'comparison' && validId(meta.comparison_id)
      ? `<section class="research-card job-card" aria-label="Modellvergleich" data-job="${meta.comparison_id}" data-kind="comparison">${jobContent('comparison', meta.comparison_id)}</section>`
      : (kind === 'image' || kind === 'image-edit' || kind === 'research' || kind === 'chat-task' || kind === 'story-job' || kind === 'production-job') && validId(meta.job_id)
      ? `<section class="research-card job-card" aria-label="${kind === 'image' ? 'Bildauftrag' : kind === 'image-edit' ? 'Bildbearbeitung' : kind === 'chat-task' ? 'Kreativauftrag' : kind === 'production-job' ? 'Story-Produktion' : 'Rechercheauftrag'}" data-job="${meta.job_id}" data-kind="${kind}">${jobContent(kind, meta.job_id)}</section>`
      : (kind === 'document' && validId(meta.document_id) ? button('open-doc', 'Entwurf öffnen', 'text', 'button', meta.document_id) :
        (kind === 'draft-option' && validId(meta.document_id) ? button('replace-draft', 'Vorschlag übernehmen', 'text', 'button', m.id) :
          kind === 'editorial-run' && validId(meta.document_id) && validId(meta.run_id)
            ? button('open-editorial-run', meta.mode === 'rewrite' ? 'Vergleich öffnen' : 'Prüfbericht öffnen', 'text', 'button', m.id) :
              kind === 'chapter-unwritten' && Number.isInteger(meta.number) && Number(meta.number) > 0
                ? button('write-unwritten', 'Kapitel schreiben', 'text', 'button', String(meta.number)) : ''));
    return `<article class="message ${isUser ? 'user' : 'assistant'}"${m.id ? ` data-message="${esc(m.id)}"` : ''}>${isUser ? '' : mark()}<div class="message-content">
      <h2>${isUser ? 'Du' : 'Studio'}${earlier ? (isUser ? ' · frühere Fassung' : ' · frühere Version') : ''}</h2>
      ${earlier ? `<div class="version-banner"><span>${isUser ? 'Antworten und Aufträge unter dieser Nachricht gehören zu dieser Fassung. Neue Nachrichten gehören zur aktuellen Fassung.'
        : 'Frühere Version dieser Antwort. Die Nachrichten darunter gehören zu dieser Version, nicht zu der neuen. Neue Nachrichten gehören zur aktuellen Version.'}</span>
        ${editing ? '' : button('version-latest', isUser ? 'Zur aktuellen Fassung' : 'Zur aktuellen Version', undefined, 'button quiet', version!.group)}</div>` : ''}
      ${m.content && !['image', 'image-edit', 'research', 'chat-task', 'comparison'].includes(String(kind)) ? `<div class="prose"${kind === 'production-job' && validId(meta.job_id) ? ` data-job-label="${meta.job_id}"` : ''}>${isUser ? '<p class="user-text">' + esc(m.content) + '</p>' : markdown(m.content, !meta.model, true)}</div>` : ''}
      ${isUser ? userImages(meta, ie.versions.get(session?.id ?? '')) : ''}
      ${meta.generation_collapse ? '<p class="mc-error">Das Modell ist beim Schreiben in eine Wiederholungsschleife geraten und wurde gestoppt. Der Text bis dahin bleibt erhalten; sende den Auftrag erneut, wenn du eine vollständige Antwort möchtest.</p>' : ''}
      ${meta.unverified_production ? `<p>In diesem Chat stehen Platzhalter aus Modellantworten. Für diese Antworten gibt es keinen belegten Produktionsabschluss.
        ${meta.saved_chapters === 0 ? 'Die Texte stehen im Chatverlauf. Es sind keine Kapitel als Dokumente gespeichert.' : ''}</p>` : ''}
      ${attachment}${regen?.id === m.id ? (regen.failed ? regenerationFailureMarkup(m.id, regen.failed) : regenerationMarkup()) : ''}${regenChoice?.id === m.id ? regenerationChoiceMarkup(m.id, regenChoice.info) : ''}
      ${jobPanel}${earlier && regenNotes.has(version!.group) ? regenerationFailureMarkup(m.id, regenNotes.get(version!.group)!) : ''}
      ${messageActions(m, { version, canEdit: !busy && !editing && (!reading || earlier), locked: Boolean(editing), earlierActive: version ? earlierActive(version.group) : false, regenerate: again })}</div></article>`;
  }).join('');
  regenSignature = JSON.stringify([signature, regenNotes.size, Boolean(regen), Boolean(regenChoice)]);
  return html;
}

function transcriptHtml() {
  return `${transcript()}
        ${busy && !regen ? streamingMarkup(mark) : ''}
        ${clarify ? `<article class="message assistant">${mark()}<div class="message-content"><h2>Studio</h2><p>Womit sollen wir anfangen?</p>
          <div class="editor-actions">${tools.map(t => button('clarify-tool', t.label, t.icon, 'button', t.id)).join('')}${button('clarify-tool', 'Darüber sprechen', 'chat', 'button', 'chat')}</div></div></article>` : ''}`;
}

function chatView() {
  const title = plainTitle(session?.title ?? '') || project?.name || 'Unterhaltung';
  return `<div class="conversation${editor.doc ? ' with-editor' : ''}">
    <section class="chat-column" aria-labelledby="chat-title">
      <header class="chat-heading"><div class="organizer-title-row"><h1 id="chat-title">${esc(title)}</h1>
        ${session ? organizer.menuButton(chatEntry(session)) : ''}</div><div class="project-context">
        ${project && project.kind !== 'custom' ? `<span class="chat-context">${storyProject(project) ? 'Geschichte' : esc(kindLabel(project.kind))}</span>` : ''}
        ${worldHint ? button('organizer-knowledge', `Weltwissen: ${worldHint.name} aktiv`, 'book', 'button quiet', 'folder/' + worldHint.folder_id) : ''}
        ${session ? button('contents', 'Inhalte', 'book') : ''}
        ${storyProject(project) ? button('production-plan', 'Story-Planung', 'book', 'button quiet', project?.id)
          + button('visual-profile', 'Bildstil', undefined, 'button quiet', project?.id) : ''}
      </div></header>
      <div class="transcript" role="group" aria-label="Chatverlauf">${transcriptHtml()}</div>
      <p id="view-status" class="feedback" role="status">${esc(status)}</p>${composer()}
    </section><div class="editor-host">${editor.html()}</div></div>`;
}

// Chat and name of the project of a document or attachment, filled when the library loads.
const projectChats = new Map<string, LibChat>();
const projectNames = new Map<string, string>();
const chatOfProject = (projectId?: string) => projectId ? projectChats.get(projectId) : undefined;

function docsList(docs: DocSummary[], compact = false) {
  return docsView(docs, kindLabel, chatOfProject, d => organizer.menuButton({ ...d, kind: 'document', name: d.title || 'Ohne Titel' }),
    projectId => projectId ? projectNames.get(projectId) : undefined, compact);
}

function attachmentList(attachments: Array<Attachment & { project_id?: string }>, compact = false) {
  return attachmentsView(attachments, chatOfProject, a => organizer.menuButton({ ...a, kind: 'attachment' }), compact);
}

function libraryTabs() {
  return `<nav class="library-tabs" aria-label="Bibliotheksansichten">
    ${[['docs', 'Dokumente'], ['images', 'Bilder'], ['attachments', 'Anhänge']].map(([key, label]) =>
      `<a href="#library/${key}"${route.tab === key ? ' aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
}

function gallery() {
  return galleryView(images, moreImages, (item, caption) => organizer.menuButton({ kind: 'image', id: item.id, name: caption, folder_id: item.folder_id }));
}

async function openContents() {
  const sid = session?.id;
  if (!sid) return;
  const epoch = revision;
  const current = await api.session(sid);
  if (epoch !== revision) return;
  const pid = current.project_id;
  const [p, memories]: [ProjectDetail | undefined, Memory[]] = pid
    ? await Promise.all([api.project(pid), getMemories(pid)]) : [undefined, []];
  const info = p && storyProject(p) ? await storyInfo(p.id) : undefined;
  if (epoch !== revision) return;
  session = current;
  if (p && p.id === project?.id) {
    project = p;
    if (info) { story = info; storyFor = p.id; }
  }
  const linkedImages = memories.filter(item => item.kind === 'image' && safeImageId(item.key));
  const contexts = current.contexts ?? [];
  const contextChoices = contexts.length > 1 ? `<div class="seg" role="group" aria-label="Inhalte im Chat">
    ${contexts.map(item => `<button class="seg-btn" type="button" data-action="switch-context" data-value="${esc(item.id)}" aria-pressed="${item.id === p?.id}">${esc(item.name)}</button>`).join('')}</div>` : '';
  showDialog('Inhalte', contextChoices + (info ? storyMarkup(info, true, editor.doc?.id) : '') +
    `<section><h3>Dokumente</h3>${docsList(p?.documents.filter(d => d.story_number == null) ?? [], true)}
      ${button('create-document', 'Neues Dokument', 'plus', 'button')}
      ${button('upload-attachment', 'Anhang hinzufügen', 'paperclip', 'button')}
      ${p?.kind === 'game' ? button('decisions', 'Decision Log', 'game', 'button') : ''}
      ${p ? button('project-notes', 'Notizen', undefined, 'button quiet') : ''}</section>` +
    (p?.attachments?.length ? '<section><h3>Anhänge</h3>' + attachmentList(p.attachments, true) + '</section>' : '') +
    (linkedImages.length ? '<section><h3>Bilder</h3>' +
      thumbGrid(linkedImages.map(item => ({ id: item.key, caption: imageCaption({ id: item.key, request: { prompt: item.body } }) }))) + '</section>' : ''), true);
}

function collection(content?: string) {
  const title = labels[route.view];
  const defaults: Partial<Record<View, string>> = {
    folder: '<h1 id="organizer-title">Ordner</h1>' + organizer.html('folder'),
    chats: '<h1>Chats</h1>' + organizer.html('chats'),
    archive: '<h1>Archiv</h1>' + organizer.html('archive'),
    trash: '<h1>Papierkorb</h1>' + organizer.html('trash'),
    project: '<h1>Inhalte</h1><p>Der Chat wird geöffnet …</p>',
    library: '<h1>Bibliothek</h1>' + libraryTabs() + (route.tab === 'images'
      ? '<div id="library-content">' + gallery() + '</div>' + button('job-history', 'Bildaufträge ansehen', undefined, 'button quiet')
      : '<div id="library-content"><p>Lädt …</p></div>'),
    search: `<h1>Suche</h1><form id="search-form" class="org-toolbar" role="search"><label class="sr-only" for="search-query">Chats und Dokumente durchsuchen</label>
      <input id="search-query" class="field" name="q" type="search" maxlength="500" required placeholder="Chats und Dokumente durchsuchen" autocomplete="off">
      <button class="button primary" type="submit">${icon('search')}<span>Suchen</span></button></form><div id="search-results">${SEARCH_HINT}</div>`,
    settings: `<h1>Einstellungen</h1><section class="collection-section"><h2>Erscheinungsbild</h2>
      ${button('theme', prefs.theme === 'dark' ? 'Helles Erscheinungsbild verwenden' : 'Dunkles Erscheinungsbild verwenden', prefs.theme === 'dark' ? 'sun' : 'moon', 'button')}</section>
      <section class="collection-section"><h2>Sprache für neue Texte</h2><label class="sr-only" for="response-lang">Sprache für neue Texte</label>
        <select id="response-lang" class="field">${option('de', 'Deutsch', prefs.lang === 'de')}${option('en', 'English', prefs.lang === 'en')}</select>
      </section><section class="collection-section" aria-labelledby="system-title"><h2 id="system-title">Systemstatus</h2>
        <div id="system-status" aria-live="polite"><p class="muted">Dienste werden geprüft …</p></div>
        ${button('reload-view', 'Erneut prüfen', undefined, 'button quiet')}</section>`,
  };
  return `<section class="collection">${content ?? defaults[route.view] ?? '<h1>' + title + '</h1>'}
    <p id="view-status" class="feedback" role="status">${esc(status)}</p></section>`;
}

function render(focus?: 'main' | 'prompt' | 'editor') {
  captureEdit();
  main.innerHTML = route.view === 'home' ? home() : route.view === 'chat' ? chatView() : collection();
  header();
  if (focus === 'main') main.focus();
  if (focus === 'prompt' && !editing?.focused) $('#prompt')?.focus();
  if (focus === 'editor') focusEditor();
  restoreEdit();
}

// ---- editing a sent message ---------------------------------------------------------------------------------------------
const editField = () => $<HTMLTextAreaElement>('.edit-field', main);

/** Takes what the reader typed out of the field before the page is drawn again, so a redraw never costs text, caret or focus. */
function captureEdit() {
  const field = editField();
  if (!editing || !field) return;
  editing.text = field.value;
  editing.selection = [field.selectionStart, field.selectionEnd];
  editing.focused = document.activeElement === field;
}

function restoreEdit() {
  if (!editing) return;
  const field = editField();
  if (!field) return;
  growField(field);
  const confirm = $<HTMLElement>('[data-autofocus]', main);
  if (confirm) { confirm.focus(); return; }
  if ((editing.focused || editing.want) && !editing.sending) {
    field.focus({ preventScroll: true });
    field.setSelectionRange(...editing.selection);
  }
  editing.want = false;
}

/** Only the conversation is drawn again: the composer keeps its text and focus. */
function renderTranscript() {
  const host = $('.transcript', main);
  if (!host) { render(); return; }
  captureEdit();
  closeCopyMenu();
  host.innerHTML = transcriptHtml();
  restoreEdit();
}

function syncEditButton() {
  const send = $<HTMLButtonElement>('[data-edit-send]', main);
  if (send && editing) send.disabled = !editSendable(editing);
}

/** The message an editor can be opened on, and the message of the current version it would replace. A message of an earlier version qualifies while that version is open. */
function editTarget(id: string, restoring = false) {
  const message = messages.find(item => item.id === id && item.role === 'user');
  if (!message) return undefined;
  const group = groupOf(message);
  const current = currentVersion(messages);
  const head = current.find(item => groupOf(item) === group && item.role === 'user');
  if (!head) return undefined;
  const earlier = head.id !== message.id;
  if (!restoring && (earlier ? viewing.get(group) !== versionsOf(messages, group).indexOf(message) + 1 : viewing.size > 0)) return undefined;
  return { message, head, earlier, current };
}

// An unsent edit is kept in this browser while it is typed, so a change of chat, a reload or a closed tab loses nothing.
const DRAFT_KEY = 'studio.edit-draft.';
const DRAFT_DAYS = 14;
function saveDraft(edit: EditState) {
  try {
    if (!session) return false;
    if (editChanged(edit)) localStorage.setItem(DRAFT_KEY + session.id, JSON.stringify({ id: edit.id, text: edit.text, at: Date.now() }));
    else localStorage.removeItem(DRAFT_KEY + session.id);
    return true;
  } catch { return false; }
}
function clearDraft(sid = session?.id) {
  try { if (sid) localStorage.removeItem(DRAFT_KEY + sid); } catch { /* storage is not available */ }
}
function readDraft(sid: string): { id: string; text: string } | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFT_KEY + sid) ?? 'null');
    if (value && typeof value.id === 'string' && typeof value.text === 'string' && Date.now() - Number(value.at) < DRAFT_DAYS * 86400000) return value;
  } catch { /* an unreadable draft is no draft */ }
  return undefined;
}

function startEdit(id: string, text: string, restoring: boolean) {
  const target = editTarget(id, restoring);
  if (!target || busy || editing) return false;
  const { message, head, earlier, current } = target;
  editing = { id, head: head.id, original: message.content, current: head.content, earlier, text, sending: false, error: '', confirm: false,
    jobs: jobsFrom(current, head.id).length, focused: false, want: !restoring, restored: restoring, saved: true, selection: [text.length, text.length] };
  return true;
}

function openEdit(id: string) {
  if (!startEdit(id, messages.find(item => item.id === id)?.content ?? '', false)) return;
  renderTranscript();
  $('.edit-field', main)?.scrollIntoView({ block: 'nearest' });
  announce('Nachricht wird bearbeitet. Strg+Enter sendet die neue Fassung, Escape bricht ab.');
}

/** After a chat is opened: an unsent edit of an earlier visit is back in its field. */
function restoreDraft() {
  const sid = session?.id;
  if (!sid || editing || busy) return;
  const saved = readDraft(sid);
  if (!saved) return;
  const target = editTarget(saved.id, true);
  if (!target || saved.text.trim() === target.message.content.trim()) { clearDraft(sid); return; }
  if (target.earlier) setView(groupOf(target.message), versionsOf(messages, groupOf(target.message)).indexOf(target.message) + 1);
  if (!startEdit(saved.id, saved.text, true)) return;
  renderTranscript();
  announce('Ein ungesendeter Entwurf dieser Nachricht wurde wiederhergestellt.');
}

function closeEdit(returnFocus: boolean, message = 'Bearbeitung beendet. Die Nachricht ist unverändert.') {
  const id = editing?.id;
  editing = undefined;
  clearDraft();
  renderTranscript();
  if (message) announce(message);
  if (returnFocus && id) main.querySelector<HTMLElement>(`[data-action="edit-message"][data-value="${id}"]`)?.focus();
}

function askToLeaveEdit() {
  if (!editing || editing.sending) return;
  if (!editChanged(editing)) { closeEdit(true); return; }
  captureEdit();
  editing.confirm = true;
  renderTranscript();
}

function showEditError(text: string) {
  if (!editing) return;
  editing.sending = false;
  editing.error = text;
  editing.want = true;
  renderTranscript();
  announce(text);
}

/** The jobs of the replaced messages that are not finished, as the backend sees them right now. */
async function liveJobs(jobs: JobRef[]): Promise<LiveJob[]> {
  const found = await Promise.all(jobs.map(async job => {
    try {
      const task = await json<TaskRecord>('/api/tasks/' + job.id);
      if (TERMINAL.has(task.status)) return undefined;
      return { id: task.id, type: task.type, title: task.title || typeLabel[task.type] || 'Auftrag', label: statusInfo[task.status]?.label ?? task.status,
        pausable: task.type === 'research' || task.type === 'article', singleton: task.type === 'story_production' || task.type === 'story_plan' } satisfies LiveJob;
    } catch { return undefined; }       // an unknown job or an unreachable backend: sending reports what is wrong
  }));
  return found.filter((job): job is LiveJob => Boolean(job));
}

function askJobChoice(jobs: LiveJob[]) {
  return new Promise<JobChoice>(resolve => {
    const done = (choice: JobChoice) => {
      if (!jobAnswer) return;
      jobAnswer = undefined;
      details.removeEventListener('close', leave);
      resolve(choice);
    };
    const leave = () => done('keep');
    jobAnswer = done;
    details.addEventListener('close', leave);
    showDialog('Was passiert mit dem laufenden Auftrag?', jobDecisionMarkup(jobs));
  });
}

async function pauseJob(job: LiveJob) {
  if (job.label === statusInfo.paused.label) return;
  await post(job.type === 'research' ? `/api/research/${job.id}/pause` : `/api/articles/jobs/${job.id}/pause`);
}

/** Saves the edited text as a new version of the message and sends it through the normal routing. */
async function sendEdit() {
  const edit = editing;
  if (!edit || !editSendable(edit)) return;
  captureEdit();
  if (!editSendable(edit)) return;
  const text = edit.text.trim();
  edit.sending = true; edit.error = ''; edit.confirm = false;
  renderTranscript();
  let paused = false;
  try {
    const live = await liveJobs(jobsFrom(currentVersion(messages), edit.head));
    if (live.length) {
      const choice = await askJobChoice(live);
      if (choice === 'keep') {
        edit.sending = false; edit.want = true;
        renderTranscript();
        return;
      }
      if (choice === 'pause') {
        for (const job of live) await pauseJob(job);
        paused = true;
      }
    }
    revising = { replaces: edit.id, text };
    const outcome = await submit(text);
    if (editing !== edit) return;
    const stored = messages.some(item => revisionOf(item)?.replaces === edit.id);
    if (stored || outcome === 'pending') {
      editing = undefined;
      clearDraft();
      renderTranscript();
      if (outcome === 'pending') $('[data-action="clarify-tool"]', main)?.focus(); else $('#prompt')?.focus();
      return;
    }
    revising = undefined;
    showEditError(outcome === 'failed' ? (status || 'Die neue Fassung konnte nicht gesendet werden.') + ' Dein Text steht noch hier. Du kannst erneut senden.'
      : outcome === 'stopped' ? 'Das Senden wurde gestoppt. Dein Text steht noch hier.'
        : outcome === 'busy' ? 'Es läuft gerade eine andere Anfrage. Warte, bis sie fertig ist, und sende dann erneut. Dein Text steht noch hier.'
          : 'Die neue Fassung wurde nicht gestartet, weil derselbe Auftrag bereits läuft. Dein Text steht noch hier.');
    if (status) setStatus('');
  } catch (error) {
    revising = undefined;
    showEditError(describe(error, 'Die neue Fassung konnte nicht gespeichert werden.') + (paused ? ' Der Auftrag wurde pausiert und lässt sich in seiner Karte fortsetzen.' : '') + ' Dein Text steht noch hier.');
  }
}

function focusEditor() { ($('#draft') ?? $('#doc-title'))?.focus(); }
function renderEditor() {
  const host = $('.editor-host');
  if (!host) return;
  host.innerHTML = editor.html();
  $('.conversation')?.classList.toggle('with-editor', Boolean(editor.doc));
  for (const card of main.querySelectorAll<HTMLElement>('[data-kind="image"][data-job]')) {
    const id = card.dataset.job!;
    if (imageJobs.get(id)?.status === 'completed') updateJobCard(id, 'image');
  }
}

function currentRoute(): Route {
  const [name, id, document] = location.hash.slice(1).split('/');
  if (name === 'chat' && validId(id)) return { view: 'chat', id, document: validId(document) ? document : undefined };
  if (name === 'project' && validId(id)) return { view: 'project', id };
  if (name === 'document' && validId(id)) return { view: 'chat', document: id };
  if (name === 'library' || name === 'publish' || name === 'images') return { view: 'library', tab: name === 'images' || id === 'images' ? 'images' : id === 'attachments' ? 'attachments' : 'docs' };
  if (name === 'stories' || name === 'articles') return { view: 'chats' };
  if (name === 'folder' && validId(id)) return { view: 'folder', id };
  if (name === 'projects') return { view: 'chats' };
  if (name === 'search' || name === 'settings' || name === 'chats' || name === 'archive' || name === 'trash') return { view: name };
  return { view: 'home' };
}

function go(hash: string) {
  closeNav();
  if (location.hash === hash) void loadRoute(true);
  else location.hash = hash;
}

function keepLocation(documentId?: string) {
  const id = session?.id;
  if (id) history.replaceState(null, '', '#chat/' + path(id) + (documentId ? '/' + path(documentId) : ''));
  else if (documentId) history.replaceState(null, '', '#document/' + path(documentId));
  else if (project) history.replaceState(null, '', '#chat');
  route = { view: 'chat', id, document: documentId };
}

async function loadRoute(focus = false) {
  controller?.abort();
  const epoch = ++revision;
  closeNav();
  route = currentRoute();
  if (route.view !== 'home') ie.reset();
  organizer.reset(isManaged(route.view) ? route.view : undefined);
  status = ''; clarify = ''; draft = ''; busy = false; controller = undefined;
  editing = undefined; viewing.clear(); revising = undefined;
  regen = undefined; regenChoice = undefined; regenWatch.clear(); regenNotes.clear();
  mode = 'auto'; gameRole = 'partner'; chatDraftContext = undefined;
  project = undefined; session = undefined; messages = []; story = undefined; storyFor = undefined; worldHint = null; editor.close();
  render(focus ? (route.view === 'home' ? 'prompt' : 'main') : undefined);
  navigation();
  try {
    if (route.view === 'chat') {
      const nextDocument = route.document ? await api.document(route.document) : undefined;
      if (epoch !== revision) return;
      const nextSession = route.id ? await api.session(route.id) : undefined;
      if (epoch !== revision) return;
      const pid = nextDocument?.project_id ?? nextSession?.project_id;
      const [nextProject, nextMessages] = await Promise.all([
        pid ? api.project(pid).catch(async error => {
          if (!nextDocument || nextSession?.project_id === pid) throw error;
          return nextSession?.project_id ? api.project(nextSession.project_id) : undefined;
        }) : undefined,
        nextSession ? api.messages(nextSession.id) : [],
      ]);
      if (epoch !== revision) return;
      session = nextSession;
      if (session) mode = chatModes.get(session.id) ?? 'auto';
      worldHint = null;
      if (session) void json<{ name: string; count: number; folder_id: string } | null>('/api/folders/hint?session=' + session.id)
        .then(hint => { if (hint && route.view === 'chat' && session?.id === nextSession?.id && revision === epoch) { worldHint = hint; render(); } })
        .catch(() => {});
      organizer.reveal(nextSession?.folder_id ?? nextDocument?.folder_id ?? undefined);
      project = nextProject;
      messages = nextMessages;
      if (nextDocument) editor.open(nextDocument);
      await loadStory(nextProject).catch(() => {});
      if (epoch !== revision) return;
      restoreViews();
      if (session) await ie.loadVersions(session.id).catch(() => []);
      if (epoch !== revision) return;
      render(focus ? nextDocument ? 'editor' : 'main' : undefined);
      restoreDraft();
      navigation();
      refreshJobs();
    }
    if (isManaged(route.view)) {
      if (route.view === 'folder') {
        await loadNavigation();
        if (epoch !== revision) return;
        organizer.reveal(route.id);
      }
      await organizer.list(route.view, route.id);
    }
    if (route.view === 'project' && route.id) {
      const linked = await json<{ id: string | null }>('/api/projects/' + route.id + '/chat');
      if (epoch !== revision) return;
      if (!linked.id) { go('#archive'); return; }
      history.replaceState(null, '', '#chat/' + linked.id);
      return loadRoute(focus);
    }
    if (route.view === 'library') {
      resetLibraryFilter();
      if (route.tab === 'images') {
        images = []; imageOffset = 0; moreImages = true; loadingImages = false;
        if ($('#library-content')) $('#library-content')!.innerHTML = gallery();
        await loadImages(epoch);
      } else if (route.tab === 'attachments') {
        const list = await chatMap();
        const full = await Promise.all(list.map(p => api.project(p.id) as Promise<ProjectDetail>));
        if (epoch === revision) { $('#library-content')!.innerHTML = attachmentList(full.flatMap(p => (p.attachments ?? []).map(a => ({ ...a, project_id: p.id })))); applyLibraryFilter($('#library-content')!); }
      } else {
        const docs = await allDocuments();
        if (epoch === revision) { $('#library-content')!.innerHTML = docsList(docs); applyLibraryFilter($('#library-content')!); }
      }
    }
    if (route.view === 'settings') void loadSystemStatus($('#system-status'));
    if (route.view === 'home' && ['#research', '#game'].includes(location.hash)) {
      selectTool(location.hash === '#game' ? 'game' : 'research', true);
    }
  } catch (error) {
    if (epoch === revision) {
      if (route.view !== 'home' && route.view !== 'chat') main.innerHTML = collection(`<h1>${labels[route.view]}</h1>${button('reload-view', 'Erneut versuchen', undefined, 'button')}`);
      setStatus(describe(error, 'Dieser Bereich konnte nicht geladen werden.'));
    }
  }
}

async function chatMap() {
  const [list, chats] = await Promise.all([api.projects(), api.sessions().catch(() => [] as Session[])]);
  projectNames.clear(); projectChats.clear();
  for (const p of list) projectNames.set(p.id, p.name);
  for (const chat of [...chats].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0))) {
    for (const id of [chat.project_id, ...(chat.contexts ?? []).map(context => context.id)]) {
      if (id && !projectChats.has(id)) projectChats.set(id, { id: chat.id, title: plainTitle(chat.title) || 'Unterhaltung' });
    }
  }
  return list;
}

async function allDocuments() {
  const list = await chatMap();
  const full = await Promise.all(list.map(p => api.project(p.id)));
  return full.flatMap(p => p.documents.map(d => ({ ...d, project_id: p.id }))).sort((a, b) => b.updated - a.updated);
}

async function loadImages(epoch = revision) {
  if (loadingImages) return;
  loadingImages = true;
  try {
    const page = await json<{ images: ImageItem[]; next_offset: number | null }>(`/api/images/gallery?managed=1&offset=${imageOffset}`);
    if (epoch !== revision) return;
    const seen = new Set(images.map(i => i.id));
    images = [...images, ...page.images.filter(i => safeImageId(i.id) && !seen.has(i.id))];
    moreImages = page.next_offset !== null;
    imageOffset = page.next_offset ?? imageOffset;
    const region = $('#library-content');
    if (region) { region.innerHTML = gallery(); applyLibraryFilter(region); }
  } catch (error) {
    if (epoch === revision) {
      $('#library-content')!.innerHTML = '<p>Bilder konnten nicht geladen werden.</p>' + button('more-images', 'Erneut versuchen', undefined, 'button');
      setStatus(describe(error, 'Die Galerie ist gerade nicht erreichbar.'));
    }
  } finally { if (epoch === revision) loadingImages = false; }
}

function galleryPage(offset = 0) {
  return json<ImageItem[] | { images: ImageItem[] }>(`/api/images/gallery?offset=${offset}`)
    .then(page => Array.isArray(page) ? page : page.images ?? []);
}

/** The model chosen for this chat (or for the chat about to start). Null keeps the studio's own role models. */
const chosenModel = () => session ? session.writer_model ?? null : md.pending.model === undefined ? md.registry.value?.default ?? null : md.pending.model;
const chatAlias = (fallback: Alias) => md.aliasOf(chosenModel()) ?? fallback;

async function chooseModel(id: string | null) {
  const known = id === null || md.modelOf(id)?.usable;
  if (!known) { announce('Dieses Modell ist nicht verfügbar.'); render(); return; }
  try {
    if (session) { await md.setChatModel(session.id, id); session.writer_model = id; } else md.pending.model = id;
    announce(id ? `Dieser Chat schreibt jetzt mit ${md.modelOf(id)?.name ?? id}. Bisherige Nachrichten bleiben unverändert.` : 'Dieser Chat nutzt wieder die automatische Modellwahl.');
  } catch (error) {
    announce(md.describeModelError(error, 'Das Modell konnte nicht gewählt werden.'));
  }
  const prompt = $<HTMLTextAreaElement>('#prompt');
  const keep = prompt?.value;
  render('prompt');
  if (keep !== undefined && $<HTMLTextAreaElement>('#prompt')) { $<HTMLTextAreaElement>('#prompt')!.value = keep; draft = keep; }
}

async function ensureSession(text: string) {
  if (session) return session;
  const epoch = revision;
  const title = projectTitle(text, 'Unterhaltung');
  const { id } = await api.createSession({ title, project_id: project?.id });
  if (epoch !== revision) throw new DOMException('Navigation', 'AbortError');
  const inherited = md.registry.value?.default ?? null;                      // the backend gives a new chat the favourite
  session = { id, title, project_id: project?.id ?? null, model: null, writer_model: inherited };
  if (md.pending.model !== undefined && md.pending.model !== inherited) {
    const wanted = md.pending.model;
    await md.setChatModel(id, wanted).then(() => { if (session?.id === id) session.writer_model = wanted; }).catch(() => {});
  }
  md.pending.model = undefined;
  if (route.view === 'home') route = { view: 'chat' };
  keepLocation(editor.doc?.id);
  return session;
}

async function record(role: Msg['role'], content: string, meta?: Msg['meta']) {
  const { id } = session!;
  const message = await post<Msg>(`/api/sessions/${id}/messages`, { role, content, meta });
  if (session?.id === id) messages.push(message);
}

async function ensureProject(kind: Tool | 'custom', text: string) {
  if (project) return project;
  const epoch = revision;
  const current = await ensureSession(text);
  const { project_id: id } = await post<{project_id: string}>(`/api/sessions/${current.id}/context`, { kind, lang: prefs.lang });
  const next = await api.project(id);
  if (epoch !== revision) throw new DOMException('Navigation', 'AbortError');
  session = await api.session(current.id);
  project = next;
  await loadStory(next).catch(() => {});
  return project;
}

function selectTool(choice: Mode, prefill: boolean) {
  mode = choice;
  if (session) chatModes.set(session.id, choice);
  const t = tools.find(item => item.id === choice);
  if (t && !draft.trim() && prefill) draft = t.prompt;
  render('prompt');
  const prompt = $<HTMLTextAreaElement>('#prompt');
  if (prompt) prompt.setSelectionRange(prompt.value.length, prompt.value.length);
}

function openTools() {
  showDialog('Werkzeugoptionen', `<div class="dialog-actions">
    ${storyProject(project) ? button('visual-profile', 'Bildstil', 'picture', 'button', project?.id)
      : button('image-options', 'Bildoptionen', 'picture', 'button')}
    ${button('research-options', 'Rechercheoptionen', 'research', 'button')}
    ${project?.kind === 'game' ? button('game-role', 'Rolle ändern', 'game', 'button') : ''}
    ${button('models-open', 'Modelle', 'settings', 'button')}</div>`);
}

function toolsOptions(kind: 'image' | 'research') {
  if (kind === 'research') {
    dialogForm('Rechercheoptionen', `<label for="research-depth">Tiefe</label><select class="field" id="research-depth" name="mode">
      ${[['quick', 'Schnell'], ['deep', 'Ausführlich'], ['extended', 'Gründlich']].map(([k, label]) => option(k, label, options.research.mode === k)).join('')}</select>
      <label for="research-rounds">Maximale Runden (optional)</label><input class="field" id="research-rounds" name="rounds" type="number" min="1" max="10" value="${options.research.rounds ?? ''}">
      <label for="research-strategy">Quellenstrategie</label><select class="field" id="research-strategy" name="strategy">
      ${[['balanced', 'Ausgewogen'], ['primary', 'Primärquellen bevorzugen'], ['broad', 'Verschiedene Perspektiven']].map(([k, label]) => option(k, label, options.research.strategy === k)).join('')}</select>`, 'Übernehmen', async values => {
      options.research = { mode: String(values.get('mode')), strategy: String(values.get('strategy')) };
      if (values.get('rounds')) options.research.rounds = Number(values.get('rounds'));
    });
    return;
  }
  void api.catalog().then(catalog => {
    const models: Array<{ id: string; name?: string; installed?: boolean }> = catalog.models ?? [];
    const presets: Array<{ id: string; name?: string }> = catalog.presets ?? [];
    dialogForm('Bildoptionen', `<label for="image-model">Modell</label><select class="field" id="image-model" name="model">${option('', 'Automatisch')}
      ${models.filter(m => m.installed !== false).map(m => option(m.id, m.name ?? m.id, options.image.model === m.id)).join('')}</select>
      <label for="image-preset">Stilvorlage</label><select class="field" id="image-preset" name="preset">${option('', 'Keine')}
      ${presets.map(p => option(p.id, p.name ?? p.id, options.image.preset === p.id)).join('')}</select>
      <label for="image-size">Auflösung</label><select class="field" id="image-size" name="size">
      ${['1024x1024', '1024x576', '576x1024', '768x768', '512x512'].map(s => option(s, s.replace('x', ' × '), (options.image.size ?? '1024x1024') === s)).join('')}</select>
      <label for="image-seed">Seed (optional)</label><input class="field" id="image-seed" name="seed" type="number" min="0" max="2147483647" value="${options.image.seed ?? ''}">`, 'Übernehmen', async values => {
      options.image = { size: String(values.get('size')) };
      for (const name of ['model', 'preset']) if (values.get(name)) options.image[name] = String(values.get(name));
      if (values.get('seed')) options.image.seed = Number(values.get('seed'));
    });
  }).catch(error => {
    showDialog('Bildoptionen', '<p>' + esc(describe(error, 'Die Bildoptionen konnten nicht geladen werden.')) + '</p>');
  });
}

type EditorialChat = { mode: 'audit' | 'review' | 'rewrite' | 'both' | 'compare'; id: string; scoped: boolean };
type ChatDispatch = { handled: boolean; editorial?: EditorialChat; activity?: Mode; context_id?: string;
  manuscript_project_id?: string; choice?: 'context' | 'document'; choices?: {id: string; label: string}[] };

async function refreshChatContext(sid: string, epoch: number) {
  const updated = await api.session(sid);
  if (epoch !== revision || session?.id !== sid) return;
  session = updated;
  if (updated.project_id !== project?.id) {
    const next = updated.project_id ? await api.project(updated.project_id) : undefined;
    if (epoch !== revision || session?.id !== sid) return;
    project = next;
    story = undefined;
    storyFor = undefined;
    await loadStory(next).catch(() => {});
  }
}

async function editorialFromChat(input: EditorialChat, text: string, epoch: number) {
  const id = input.id;
  if (editor.doc?.id !== id) await openDocument(id);
  if (epoch !== revision || editor.doc?.id !== id) return;
  await record('user', text);
  const runs = await editor.fromChat(input.mode, text, input.scoped);
  if (epoch !== revision) return;
  if (input.mode === 'compare') await record('assistant', 'Der Versionsvergleich ist im Editor geöffnet.');
  for (const run of runs) {
    await record('assistant', run.mode === 'rewrite' ? 'Ein Überarbeitungsvorschlag liegt zur Freigabe vor.'
      : run.state === 'partial' ? 'Die lokalen Prüfbefunde sind verfügbar. Details zur Modellprüfung stehen im Bericht.'
        : 'Die Textprüfung liegt im Prüfverlauf.', { kind: 'editorial-run', document_id: id, run_id: run.id, mode: run.mode });
  }
}

type Outcome = 'sent' | 'failed' | 'pending' | 'stopped' | 'busy';

/** The kind of text an answer was written as: a writing answer came from the writing profile, everything else was a chat answer. */
function plainIntent(answer: Msg, text: string): 'story' | 'article' | 'game' | 'chat' {
  if (answer.meta?.model === 'creative-writing' || answer.meta?.writing === true) return routeIntent(text, 'auto', chatDraftContext ?? typeOf(project?.kind)) === 'article' ? 'article' : 'story';
  return project?.kind === 'game' ? 'game' : 'chat';
}

async function submit(text: string, selection?: Intent, chosen?: { context_id?: string; chapter_id?: string }, regenerating?: Regenerating): Promise<Outcome> {
  if (busy || !text.trim()) return 'busy';
  if (ie.state.attached && !regenerating) return submitEdit(text);
  let intent = selection ?? (regenerating?.plain ? plainIntent(regenerating.message, text) : routeIntent(text, 'auto', chatDraftContext ?? typeOf(project?.kind)));
  const epoch = revision;
  // An edited message is sent with the name of the message it revises; any other text sent meanwhile is an ordinary message.
  const edit = !regenerating && revising && revising.text === text ? revising : undefined;
  if (!edit) revising = undefined;
  // The text waiting in the composer is neither part of an edit nor of a regeneration.
  const held = (edit || regenerating) && draft !== text ? draft : undefined;
  clearViews();                                              // a new message always belongs to the current version
  let outcome: Outcome = 'sent';
  busy = true; draft = ''; status = ''; clarify = '';
  scope.revises = edit?.replaces ?? '';
  scope.regenerates = regenerating?.message.id ?? '';      // the backend stores the prompt once and tags the new answer as the next version
  if (regenerating) refreshComposerState();
  controller = new AbortController();
  const signal = controller.signal;
  try {
    await ensureSession(text);
    if (epoch !== revision) return outcome;
    chatModes.set(session!.id, mode);
    if (intent !== 'decision' && intent !== 'export' && !regenerating?.plain) {
      const sid = session!.id;
      if (pendingDispatch?.session !== sid || pendingDispatch.text !== text) {
        pendingDispatch = { session: sid, text, id: crypto.randomUUID().replaceAll('-', '') };
      }
      const dispatched = await post<ChatDispatch>('/api/chat/dispatch', {
        workflow: 'chat', session_id: sid, request_id: pendingDispatch.id, text, default_lang: prefs.lang,
        mode: selection ?? mode, document_id: editor.doc?.id, image_options: options.image, research_options: options.research,
        ...(regenerating?.scope ? { regenerate_scope: regenerating.scope } : {}),
        ...chosen,
      });
      if (epoch !== revision) return outcome;
      if (dispatched.choice && dispatched.choices?.length) {
        draft = regenerating ? '' : text;
        outcome = 'pending';
        pendingChoice = { text, kind: dispatched.choice, mode, regenerating };
        showDialog(dispatched.choice === 'context' ? 'Welche Geschichte meinst du?' : 'Welches Dokument meinst du?',
          '<div class="organizer-menu">' + dispatched.choices.map(item =>
            button('choose-chat-target', item.label, 'text', 'button quiet', item.id)).join('') + '</div>');
        return outcome;
      }
      await refreshChatContext(sid, epoch);
      if (epoch !== revision) return outcome;
      // A regenerated answer is an answer of the same kind: a text review or an export would store messages of their own.
      if (regenerating && (dispatched.editorial || dispatched.manuscript_project_id)) throw new Error('regeneration_not_started');
      if (dispatched.editorial) {
        pendingDispatch = undefined;
        await editorialFromChat(dispatched.editorial, text, epoch);
        return outcome;
      }
      if (dispatched.manuscript_project_id) {
        const format = /\bzip\b/iu.test(text) ? 'zip' : /\bmdx\b/iu.test(text) ? 'mdx' : 'md';
        if (/\bmdx\b/iu.test(text) && /\b(?:markdown|md)\b/iu.test(text)) {
          manuscriptDialog(await manuscript(dispatched.manuscript_project_id), dispatched.manuscript_project_id);
        } else {
          await exportManuscript(dispatched.manuscript_project_id, format);
        }
      }
      if (dispatched.handled) {
        messages = await api.messages(sid);
        pendingDispatch = undefined;
        return outcome;
      }
      if (dispatched.activity && dispatched.activity !== 'auto') intent = dispatched.activity;
      pendingDispatch = undefined;
      if (regenerating && intent !== 'research' && intent !== 'image') throw new Error('regeneration_not_started');
    }
    if (intent === 'clarify') {
      clarify = text;
      draft = text;
      outcome = 'pending';
    } else if (intent === 'research' || intent === 'image') {
      await enqueue(intent, text);
    } else if (intent === 'export') {
      await exportFromChat(text);
    } else if (intent === 'decision') {
      const title = text.replace(/^.*?(?:[:—]|\bfest\s*,)\s*/iu, '').trim();
      await record('user', text);
      await saveDecision(title, 'beschlossen', '');
      await record('assistant', 'Die Entscheidung steht im Decision Log.');
    } else {
      await respond(intent, text, signal, epoch, regenerating);
    }
  } catch (error) {
    if (epoch === revision) {
      if (signal.aborted) { outcome = 'stopped'; setStatus(regenerating ? 'Neue Antwort abgebrochen. Deine bisherige Antwort bleibt erhalten.' : 'Antwort gestoppt.'); }
      else {
        outcome = 'failed';
        if (!regenerating) draft = text;
        const message = error instanceof Error && error.message === 'question_required' ? 'Welche Frage möchtest du recherchieren?' :
          error instanceof Error && error.message === 'image_prompt_required' ? 'Was soll auf dem Bild zu sehen sein?' :
            error instanceof Error && error.message === 'regeneration_not_started' ? 'Die Anfrage wird nicht mehr als derselbe Auftrag erkannt, deshalb wurde nichts gestartet.' :
              describe(error, regenerating ? 'Die neue Antwort konnte nicht erstellt werden.' : 'Der Auftrag konnte nicht ausgeführt werden. Du kannst deine Nachricht erneut senden.');
        setStatus(message);
      }
    }
  } finally {
    streamEnd();
    scope.revises = '';
    scope.regenerates = '';
    if (outcome !== 'pending') revising = undefined;
    if (epoch === revision) {
      busy = false; controller = undefined;
      if (held !== undefined && outcome !== 'pending') draft = held;
      // A regeneration changes one answer: the conversation is drawn again, the composer only changes its button and hint.
      if (regenerating) { renderTranscript(); refreshComposerState(); } else render(clarify ? undefined : 'prompt');
      if (clarify) $('[data-action="clarify-tool"]')?.focus();
      refreshJobs();
      announce(status || 'Unterhaltung aktualisiert.');
      void loadNavigation().catch(() => {});
    }
  }
  return outcome;
}

// ---- editing pictures ---------------------------------------------------------------------------------------------------
let pendingEdit: { key: string; id: string } | undefined;      // the request id stays the same while the same input is sent again
let needMask: { text: string } | undefined;
let needColor: { text?: string; retry?: string } | undefined;
type Compare = { root: string; left: string; right: string; mode: 'side' | 'slider'; zoomed: string };
let cmpView: Compare | undefined;
const newId = () => crypto.randomUUID().replaceAll('-', '');

async function submitEdit(text: string): Promise<Outcome> {
  const epoch = revision;
  const source = ie.state.attached!;
  let outcome: Outcome = 'sent';
  busy = true; draft = ''; status = '';
  ie.state.error = '';
  ie.state.status = 'Vorlage wird geprüft und der Auftrag eingereiht …';
  renderTray(); refreshComposerState();
  try {
    await ensureSession(text);
    if (epoch !== revision) return outcome;
    const sid = session!.id;
    // The same input always carries the same request id: a second click or a retry after a timeout never starts a second job.
    const key = JSON.stringify([sid, text, source.id, source.version_id, ie.state.preset, ie.state.mask?.data.length, ie.state.scope, ie.state.advanced]);
    if (pendingEdit?.key !== key) pendingEdit = { key, id: newId() };
    const result = await ie.sendEdit(sid, pendingEdit.id, text);
    if (epoch !== revision) return outcome;
    if (result.needs === 'mask' && result.source) {
      draft = text; outcome = 'pending'; needMask = { text };
      showDialog('Bereich markieren?', needsMaskMarkup(result.source, result.operation, result.purpose, result.object));
      return outcome;
    }
    if (result.needs === 'color') {
      draft = text; outcome = 'pending'; needColor = { text };
      showDialog('Welche Farbe?', needsColorMarkup(result.object));
      return outcome;
    }
    pendingEdit = undefined;
    ie.reset();
    messages = await api.messages(sid);
    await ie.loadVersions(sid).catch(() => []);
    await refreshChatContext(sid, epoch);
    announce(result.refused ? 'Die Anfrage wurde nicht ausgeführt. Die Begründung steht im Chat.'
      : result.status === 'completed' ? 'Die Bearbeitung ist fertig und geprüft.' : result.status === 'failed' ? 'Die Bearbeitung hat die Prüfung nicht bestanden.' : 'Die Bildbearbeitung wurde gestartet.');
  } catch (error) {
    if (epoch === revision) {
      outcome = 'failed';
      draft = text;                                              // text and picture stay: nothing was lost
      ie.state.error = ie.describeEdit(error);
    }
  } finally {
    ie.state.status = '';
    if (epoch === revision) {
      busy = false;
      render(outcome === 'pending' ? undefined : 'prompt');
      refreshJobs();
      void loadNavigation().catch(() => {});
    }
  }
  return outcome;
}

async function attachChosen(file: File) {
  if (!$('#composer', main)) return;
  await ie.loadOptions();
  ie.state.error = '';
  ie.state.status = 'Bild wird hochgeladen …';
  renderTray();
  announce('Bild wird hochgeladen.');
  try {
    await ie.attachFile(file);
    announce('Bild angehängt. Beschreibe, was geändert werden soll.');
    renderTray();
    $('#prompt')?.focus();
  } catch (error) {
    ie.state.error = error instanceof ApiError ? ie.describeEdit(error, 'Das Bild konnte nicht angehängt werden.') : error instanceof Error ? error.message : 'Das Bild konnte nicht angehängt werden.';
    ie.state.status = '';
    renderTray();
  }
}

/** A picture the studio already has becomes the source of the next edit, in the composer of this chat or a new one. */
async function startImageEdit(source: { atelier_image_id?: string; version_id?: string }) {
  await ie.loadOptions();
  await ie.attachExisting(source);
  if (details.open) details.close();
  if ($('#composer', main)) {
    renderTray();
    $('#prompt')?.focus();
  } else go('#');
  announce('Bild als Vorlage übernommen. Beschreibe, was geändert werden soll.');
}

async function drawMask(start: boolean) {
  const source = ie.state.attached;
  if (!source) return;
  const result = await openMaskEditor({ url: source.url, width: source.width, height: source.height, name: source.name ?? undefined,
    initial: ie.state.mask?.strokes as never, confirm: start ? 'Markierung übernehmen und Bearbeitung starten' : undefined });
  if (!result) { needMask = undefined; if (!start) $('[data-action="edit-mask"]')?.focus(); return; }
  ie.state.mask = result;
  ie.state.error = '';
  renderTray();
  announce(`Fläche markiert (${(result.share * 100).toFixed(0)} Prozent des Bildes).`);
  if (start && needMask) {
    const text = needMask.text;
    needMask = undefined;
    await submitEdit(text);
  } else $('[data-action="edit-mask"]')?.focus();
}

function advancedDialog() {
  dialogForm('Erweiterte Einstellungen', advancedFields(ie.state.options, ie.state.advanced), 'Übernehmen', async data => {
    const next: ie.Advanced = {};
    const read = (name: string) => String(data.get(name) ?? '').trim();
    if (read('model')) next.model = read('model');
    for (const name of ['strength', 'feather', 'seed'] as const) {
      if (!read(name)) continue;
      const value = Number(read(name));
      if (!Number.isFinite(value)) throw new ApiError(400, 'edit_advanced_invalid');
      next[name] = name === 'strength' ? value : Math.round(value);
    }
    if (read('prompt')) next.prompt = read('prompt');
    ie.state.advanced = next;
    renderTray();
  });
}

function openCompare(id: string, original = false) {
  const list = ie.versions.get(session?.id ?? '') ?? [];
  const version = list.find(item => item.id === id);
  if (!version) return;
  const root = ie.rootOf(list, version);
  const shown = ie.treeOf(list, root.id).filter(ie.hasPicture);
  const others = shown.filter(item => item.id !== root.id);
  const right = original ? others.at(-1) : version.id === root.id ? others[0] : version;
  cmpView = { root: root.id, left: root.id, right: (right ?? root).id, mode: 'side', zoomed: '' };
  renderCompare();
}

function renderCompare(focus?: string) {
  if (!cmpView) return;
  const markup = compareMarkup(ie.versions.get(session?.id ?? '') ?? [], cmpView.root, cmpView);
  const holder = $('.cmp', details);
  if (holder && details.open) {
    holder.outerHTML = markup;
    if (focus) $<HTMLElement>(focus, details)?.focus();
  } else showDialog('Bildvergleich', markup, true);
}

/** Repeats an edit. `stronger` keeps the seed and raises the strength by 0.2, so the reader sees what the setting does. */
async function retryEdit(id: string, stronger = false, advanced: ie.Advanced = {}) {
  const sid = session?.id;
  if (!sid) return;
  const strength = ie.versionOf(sid, id)?.params.strength;
  const extra = { ...(stronger && typeof strength === 'number' ? { strength: Math.min(1, Math.round((strength + 0.2) * 100) / 100) } : {}), ...advanced };
  await post('/api/images/edit', { session_id: sid, request_id: newId(), retry_of: id, reseed: !stronger,
    ...(Object.keys(extra).length ? { advanced: extra } : {}) });
  messages = await api.messages(sid);
  await ie.loadVersions(sid);
  renderTranscript();
  refreshJobs();
  announce(advanced.color ? 'Das Bild wurde mit der neuen Farbe bearbeitet.' : 'Ein neuer Versuch mit anderem Seed wurde gestartet.');
}

async function enqueue(kind: 'research' | 'image', text: string, retry?: { id: string; variant: boolean }) {
  const sid = session!.id;
  const body = { session_id: sid, project_id: project?.id, user_content: text };
  if (kind === 'research') {
    const question = text.replace(/^(?:bitte\s+)?(?:recherchiere(?:\s+(?:ausführlich|gründlich))?|deep research(?:\s+starten)?)[\s:,.!]+/iu, '').trim();
    if (!question || /^(?:recherchiere(?:\s+ausführlich)?|deep research)[.!]?$/iu.test(question)) {
      throw new Error('question_required');
    }
    await api.research({ ...options.research, ...body, question });
  } else if (retry) {
    await post('/api/images/regen', { ...body, image_id: retry.id, variant: retry.variant });
  } else {
    const prompt = text.replace(/^(?:bitte\s+)?(?:erstelle|generiere|zeichne|male)\s+(?:mir\s+)?(?:ein\s+)?(?:bild|foto|titelbild|cover|poster|eine illustration)\s+(?:von|mit|für)\s+/iu, '').trim();
    if (/\b(?:bild\s+von|bild\s+mit|ein bild|an image)\s*[.!]?$/iu.test(prompt)) throw new Error('image_prompt_required');
    await api.generate({ ...options.image, ...body, prompt });
  }
  if (session?.id === sid) messages = await api.messages(sid);
}

function draftContext() {
  return editor.doc ? editor.body : '';
}

async function respond(intent: 'story' | 'article' | 'game' | 'chat', text: string, signal: AbortSignal, epoch: number, regenerating?: Regenerating) {
  const original = session!;
  const revises = scope.revises ? nextRevision(messages, scope.revises) : undefined;
  const sent: Msg = { id: crypto.randomUUID(), role: 'user', content: text, ...(revises ? { meta: { revision: revises } } : {}) };
  // What the model sees is the conversation as it reads now: an edited message takes the place of the old one and what followed it.
  // A regenerated answer sees what came before its prompt, never the answer it replaces or what followed that answer.
  const shown = currentVersion(messages);
  const known = regenerating ? shown.slice(0, Math.max(0, shown.findIndex(m => m.id === promptOf(shown, regenerating.message.id)?.id)))
    : currentVersion([...messages, sent]).slice(0, -1);
  const prior = known.slice(-22).flatMap(m => {
    if (!m.meta?.kind) return [{ role: m.role, content: m.content }];
    if (m.meta.kind !== 'chat-task' || !validId(m.meta.job_id)) return [];
    const id = chatTasks.get(m.meta.job_id)?.document_id;
    const doc = id && taskDocuments.get(id);
    return doc ? [{ role: 'assistant' as const, content: doc.body.slice(0, 16000) }] : [];
  }).slice(-18);
  let source = draftContext();
  if (!source && intent === 'article') {
    const lastDossier = [...known].reverse().find(m => m.meta?.kind === 'research');
    const jobId = lastDossier?.meta?.job_id;
    const docId = validId(jobId) ? researchJobs.get(jobId)?.result?.document_id : undefined;
    if (validId(docId)) source = (await api.document(docId)).body;
  }
  if (signal.aborted || epoch !== revision) return;
  const writing = intent === 'story' || intent === 'article';
  if ((intent === 'game' || writing) && !regenerating) await ensureProject(intent, text);
  if (signal.aborted || epoch !== revision) return;

  if (!regenerating) {
    messages.push(sent);
    streamStart();
    render();
  }
  let partial = '';
  const token = (value: string) => {
    if (epoch !== revision) return;
    partial += value;
    streamToken(partial);
  };

  let answer: string;
  try {
    const locale = prefs.lang === 'en' ? 'English' : 'Deutsch';
    if (writing) {
      const description = intent === 'story' ? 'eine kurze Eröffnung der Geschichte in etwa 200 bis 350 Wörtern' : 'einen klaren Artikelentwurf in etwa 250 bis 450 Wörtern';
      const previous = prior.slice(-6).map(m => m.role + ': ' + m.content.slice(0, 1000)).join('\n');
      streamSent();
      answer = await stream('/api/write', { model: chatAlias('creative-writing'), session_id: original.id, user_content: text,
        project_id: project?.id, doc_id: editor.doc?.id, lang: prefs.lang,
        instruction: `Schreibauftrag: ${text}\nSchreibe auf ${locale} ${description}, passend zum Auftrag. Gib nur den Entwurf als Markdown aus.\n` +
          (source ? 'Arbeitsstand oder Quellenmaterial:\n' + source.slice(0, 24000) : '') +
          (previous ? '\nBisheriges Gespräch als Kontext:\n' + previous : ''),
      }, token, signal);
    } else {
      const role = intent === 'game' ? {
        partner: 'Entwickle die Spielidee gemeinsam weiter. Stelle höchstens eine konkrete Anschlussfrage.',
        critical: 'Prüfe Spielspaß und Umfang kritisch. Benenne einen umsetzbaren nächsten Schritt.',
        planner: 'Gliedere die Spielidee in realistische Prototyp- und Produktionsschritte.',
      }[gameRole] : 'Antworte hilfreich, direkt und knapp. Frage bei Bedarf nach.';
      streamSent();
      answer = await chat({ model: chatAlias('research'), sessionId: original.id, userContent: text, signal, onToken: token,
        messages: [{ role: 'system', content: role + ' Antworte auf ' + locale + '.' +
          (source ? '\nArbeitsstand als Kontext:\n' + source.slice(0, 16000) : '') }, ...prior, { role: 'user', content: text }],
      });
    }
  } catch (error) {
    if (epoch === revision) messages = await api.messages(original.id).catch(() => messages);
    throw error;
  }
  if (epoch !== revision) return;
  messages = await api.messages(original.id);
  if (epoch !== revision) return;
  // A new version of an answer is the text only: no new document, no draft offer, no stored question. The earlier version keeps its own.
  if (regenerating) return;
  if (intent === 'game' && project) {
    const question = answer.split('\n').map(line => line.trim()).filter(line => line.endsWith('?')).at(-1);
    const reply = messages.at(-1);
    if (question && reply?.role === 'assistant') {
      await post('/api/memories', { project_id: project.id, kind: 'question', key: reply.id, body: question.slice(0, 450) }).catch(() => {});
    }
  }
  if (epoch !== revision) return;
  if (writing && project) {
    const activeProject = project;
    chatDraftContext = intent;
    if (!editor.doc || /\b(?:neues|nächstes|weiteres|neuen|nächsten)\s+(?:kapitel|artikel|entwurf)\b/iu.test(text)) {
      const title = answer.match(/^#{1,3}\s+(.{1,160})$/mu)?.[1] ?? (intent === 'story' ? 'Erster Entwurf' : project.name);
      const result = await api.documents({ project_id: project.id, title, kind: intent === 'story' ? 'chapter' : 'article', body: answer, lang: prefs.lang });
      if (epoch !== revision) return;
      await record('assistant', 'Der Entwurf ist im Chat gespeichert.', { kind: 'document', document_id: result.id });
    } else {
      const reply = messages.at(-1);
      if (reply?.role === 'assistant') await record('assistant', 'Du kannst den Vorschlag im Editor als Entwurf übernehmen.',
        { kind: 'draft-option', document_id: editor.doc.id, message_id: reply.id });
    }
    const next = await api.project(activeProject.id);
    if (epoch === revision) project = next;
  }
}

// ---- regenerating an answer --------------------------------------------------------------------------------------------
type RegenReply = RegenInfo & { allowed: boolean; message?: string; needs_choice?: boolean };

/** The answer of the current version that stands for `id` (the id of any version of it). */
const headOf = (id: string) => {
  const target = messages.find(m => m.id === id);
  return target ? currentVersion(messages).find(m => groupOf(m) === groupOf(target) && m.role === 'assistant') : undefined;
};

function focusRegen(id: string | undefined, fallbackFocus = false) {
  const button = id && main.querySelector<HTMLElement>(`[data-action="regenerate-message"][data-value="${id}"]`);
  if (button) button.focus();
  else if (fallbackFocus) $('#prompt', main)?.focus();
}

async function startRegeneration(id: string, button: HTMLElement | undefined) {
  if (button?.getAttribute('aria-disabled') === 'true') {
    const reason = button.dataset.reason ?? 'Im Moment lässt sich diese Antwort nicht neu erstellen.';
    actionNote(button, reason);
    announce(reason);
    return;
  }
  const head = headOf(id);
  if (!head || busy || editing || !session) return;
  if (!jobOf(head)) { await runRegeneration(head.id); return; }       // a chat answer: the same request again, nothing else is touched
  const info = await json<RegenReply>(`/api/sessions/${session.id}/messages/${head.id}/regeneration`);
  if (!info.allowed) {
    const reason = info.message ?? 'Diese Antwort lässt sich im Moment nicht neu erstellen.';
    actionNote(button, reason);
    announce(reason);
    return;
  }
  if (info.needs_choice) {
    regenChoice = { id: head.id, info };
    renderTranscript();
    $('[data-regen-choice] [data-autofocus]', main)?.focus();
    announce('Wähle, was neu erstellt werden soll. Bisherige Antworten, Bilder und Dateien bleiben erhalten.');
    return;
  }
  await runRegeneration(head.id, undefined, info);
}

/** Sends the stored prompt of an answer again and stores the result as the next version of that answer. */
async function runRegeneration(id: string, chosenScope?: string, info?: RegenInfo) {
  const head = headOf(id);
  const prompt = head && promptOf(currentVersion(messages), head.id);
  if (!head || !prompt || busy) return;
  const group = groupOf(head);
  const plain = !jobOf(head);
  const before = versionsOf(messages, group).length;
  const epoch = revision;
  regenChoice = undefined;
  regenNotes.delete(group);
  regen = { id: head.id, group, plain, scope: chosenScope };
  streamStart(false);
  renderTranscript();
  const outcome = await submit(prompt.content, undefined, undefined, { message: head, scope: chosenScope, plain });
  if (outcome === 'pending' || epoch !== revision) return;      // a question to the reader first (which story), or the reader left the chat
  finishRegeneration(group, before, outcome, plain, info);
}

function finishRegeneration(group: string, before: number, outcome: Outcome, plain: boolean, info?: RegenInfo) {
  const current = regen;
  const versions = versionsOf(messages, group);
  const made = versions.length > before;
  if (outcome === 'sent' && made) {
    regen = undefined;
    if (plain) {
      renderTranscript();
      announce(`Neue Antwort ist fertig. Version ${versions.length} von ${versions.length}.`);
    } else {
      // The job of the new version runs: the earlier answer stays on screen until it is done.
      setView(group, versions.length - 1);
      regenWatch.add(group);
      renderTranscript();
      refreshJobs();
      announce('Neue Antwort wird erstellt. Die bisherige Antwort bleibt sichtbar.');
    }
    const keep = document.activeElement;
    if (!keep || keep === document.body || !main.contains(keep)) focusRegen(currentVersion(messages).find(m => groupOf(m) === group)?.id, true);
    return;
  }
  if (outcome === 'stopped') {
    regen = undefined;
    renderTranscript();
    announce('Neue Antwort abgebrochen. Deine bisherige Antwort bleibt erhalten.');
    focusRegen(current?.id);
    return;
  }
  const detail = outcome === 'failed' && status ? status : 'Es wurde keine neue Version gespeichert.';
  if (regen) regen = { ...regen, failed: detail };
  setStatus('');
  renderTranscript();
  announce('Die neue Antwort konnte nicht erstellt werden. Deine bisherige Antwort bleibt erhalten.');
  $('[data-regen-failed] [data-action="regenerate-message"]', main)?.focus();
}

/** A job version replaces the earlier one on screen when it has finished, or says that it did not. */
function onTasksChanged() {
  for (const group of [...regenWatch]) {
    const latest = versionsOf(messages, group).at(-1);
    const job = latest && jobOf(latest);
    const task = job && taskStore.get(job.id);
    if (!job) { regenWatch.delete(group); continue; }
    if (!task || !TERMINAL.has(task.status)) continue;
    regenWatch.delete(group);
    if (task.status === 'completed' || task.status === 'partial') {
      setView(group);
      renderTranscript();
      const total = versionsOf(messages, group).length;
      announce(`Neue Antwort ist fertig. Version ${total} von ${total}.`);
    } else {
      regenNotes.set(group, `Der Auftrag der neuen Version ist ${(statusInfo[task.status]?.label ?? task.status).toLowerCase()}. Die fehlgeschlagene Version bleibt über den Versionsschalter einsehbar.`);
      renderTranscript();
      announce('Die neue Antwort konnte nicht erstellt werden. Deine bisherige Antwort bleibt erhalten.');
    }
  }
}

/** Redraws the conversation when what the answers may do changed (a job ended, a task became known), not on every poll. */
function syncRegeneration() {
  if (route.view !== 'chat' || editing || busy) return;
  const learn = (id: string) => {
    if (taskStore.get(id) || unknownTasks.has(id)) return;
    void taskStore.ensure(id).then(task => { if (!task) unknownTasks.add(id); });
  };
  for (const m of currentVersion(messages)) { const job = jobOf(m); if (job) learn(job.id); }
  for (const group of regenWatch) for (const job of earlierJobs(messages, group)) learn(job.id);
  onTasksChanged();
  const before = regenSignature;
  const probe = transcriptOf(messages, viewing);
  const reading = [...probe.versions.values()].some(info => info.position < info.total);
  const wanted = JSON.stringify([probe.list.map(m => {
    const again = regenState(m, probe.list, reading);
    const panel = regenJobPanel(m, probe.versions.get(m.id));
    return [m.id, again ? again.blocked ?? 'ok' : '', panel ? 'job' : ''];
  }), regenNotes.size, Boolean(regen), Boolean(regenChoice)]);
  if (before && wanted !== before) renderTranscript();
}

// The button that was clicked last; copy actions give their answer there (a check mark, or the reason it failed).
let clicked: HTMLButtonElement | undefined;
const copyFailure = 'Kopieren nicht möglich. Der Browser hat den Zugriff auf die Zwischenablage nicht erlaubt.';

async function copyText(text: string, message: string, target: HTMLElement | undefined = clicked, selectable?: Element | null) {
  try {
    await writeClipboard(text);
    flashCopied(target);
    announce(message);
  } catch {
    copyFailed(target, selectable ?? target?.closest('.code-block')?.querySelector('pre'));
    announce(copyFailure);
  }
}

/** Copies a whole message. An answer is copied as readable text (and as formatted text for rich editors) or as its Markdown source. */
async function copyMessage(id: string, format: 'text' | 'markdown') {
  const message = messages.find(item => item.id === id);
  const primary = main.querySelector<HTMLElement>(`[data-action="copy-message"][data-value="${id}"]`);
  if (!message) return;
  const mine = message.role === 'user';
  const markdownCopy = format === 'markdown' && hasMarkdown(message.content);
  const selectable = primary?.closest('.message')?.querySelector('.prose');
  try {
    if (mine || markdownCopy || !hasMarkdown(message.content)) await writeClipboard(message.content);
    else await writeClipboard(plainText(message.content), richHtml(message.content));
    flashCopied(primary);
    announce(mine ? 'Nachricht in die Zwischenablage kopiert.' : markdownCopy ? 'Antwort als Markdown in die Zwischenablage kopiert.' : 'Antwort in die Zwischenablage kopiert.');
  } catch {
    copyFailed(primary, selectable);
    announce(copyFailure);
  }
}

async function exportFromChat(text: string) {
  await record('user', text);
  const format = /mdx/iu.test(text) ? 'mdx' : 'md';
  if (!editor.doc && project?.documents[0]) editor.open(await api.document(project.documents[0].id));
  if (!editor.doc) {
    await record('assistant', 'Öffne das Dokument in der Bibliothek. Im Editor kannst du das Exportformat auswählen.');
    return;
  }
  await editor.export(format);
  await record('assistant', format === 'mdx' ? 'Der Astro-MDX-Download wurde gestartet.' : 'Der Markdown-Download wurde gestartet.');
  keepLocation(editor.doc.id);
}

function updateJobCard(id: string, kind: string) {
  const card = main.querySelector<HTMLElement>(`[data-job="${id}"]`);
  if (!card) return;
  const opened = new Map(Array.from(card.querySelectorAll<HTMLDetailsElement>('details'),
    (detail, index) => [detail.dataset.jobDetail ?? String(index), detail.open]));
  const focused = card.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
  const active = focused?.dataset.action ?? '';
  const summaryOf = focused?.tagName === 'SUMMARY' ? (focused.parentElement as HTMLElement | null)?.dataset.jobDetail : undefined;
  card.innerHTML = jobContent(kind, id);
  card.querySelectorAll<HTMLDetailsElement>('details').forEach((detail, index) => {
    const wasOpen = opened.get(detail.dataset.jobDetail ?? String(index));
    if (wasOpen !== undefined) detail.open = wasOpen;
  });
  if (active) card.querySelector<HTMLElement>(`[data-action="${active}"]`)?.focus();
  else if (summaryOf) card.querySelector<HTMLElement>(`[data-job-detail="${summaryOf}"] > summary`)?.focus();
  for (const key of controlBusy) {
    const [action, value] = key.split('|');
    card.querySelectorAll<HTMLButtonElement>(`[data-action="${action}"][data-value="${value}"]`).forEach(b => { b.disabled = true; });
  }
  if (kind === 'production-job') {
    refreshTimes(card, linkFor(id));
    // The planning message of a job that moved on into production keeps naming the finished stage.
    const label = main.querySelector<HTMLElement>(`[data-job-label="${id}"] p`);
    if (label && productionJobs.get(id)?.kind === 'story' && label.textContent?.trim() === 'Story-Planung') label.textContent = 'Story-Produktion';
  }
  if (active === 'pause-research' || active === 'resume-research') {
    card.querySelector<HTMLElement>('[data-action="pause-research"], [data-action="resume-research"]')?.focus();
  }
}

/** The note under the current version of an edited message: a job of an earlier version is still open (it keeps running there). */
function refreshVersionNotes() {
  for (const note of main.querySelectorAll<HTMLElement>('[data-version-note]')) {
    const group = note.dataset.versionNote!;
    for (const job of earlierJobs(messages, group)) if (!taskStore.get(job.id)) void taskStore.ensure(job.id);
    note.hidden = !earlierActive(group);
  }
}

function refreshJobs() {
  refreshVersionNotes();
  syncRegeneration();
  const visible = new Set<string>();
  for (const card of main.querySelectorAll<HTMLElement>('[data-job]')) {
    const id = card.dataset.job!;
    if (!validId(id)) continue;
    if (card.dataset.kind === 'production-job') {
      visible.add(id);
      const known = productionJobs.get(id);
      if (!known || !ended(known.status)) watchProduction(id);
    }
    void poll(card.dataset.kind!, id);
  }
  for (const [id, stream] of productionStreams) {
    if (!visible.has(id)) { stream.source.close(); productionStreams.delete(id); }
  }
}

// What changes the card layout. Clock-driven values (heartbeat age, token counter) refresh only the live panel.
function stableProduction(job: ProductionJob) {
  const monitor = job.monitor;
  return JSON.stringify(monitor ? { ...job, monitor: { ...monitor, server_time: 0, activity: null,
    health: { ...monitor.health, quiet_for: null, checks: null } } } : job);
}

function updateLivePanel(id: string) {
  const card = main.querySelector<HTMLElement>(`[data-job="${id}"]`);
  const panel = card?.querySelector<HTMLElement>('[data-live-panel]');
  const monitor = productionJobs.get(id)?.monitor;
  if (!card || !panel || !monitor) return;
  const next = document.createElement('div');
  next.innerHTML = liveMarkup(monitor, linkFor(id));
  panel.replaceWith(next.firstElementChild!);
  refreshTimes(card, linkFor(id));
}

let lastAnnouncement = 0;
function announceProduction(previous: ProductionJob | undefined, job: ProductionJob) {
  const before = previous?.monitor, now = job.monitor;
  if (!before || !now) return;
  const terminal = ['completed', 'failed', 'cancelled', 'incomplete', 'needs_decision'].includes(now.state);
  if (!terminal && Date.now() - lastAnnouncement < 4000) return;   // no chatter while the step stays the same kind of work
  let text = '';
  if (now.state !== before.state && (terminal || now.state === 'paused' || now.state === 'retrying' || before.state === 'paused' || before.state === 'retrying')) {
    text = `Produktion: ${stateInfo[now.state]?.label ?? now.state}.`;
  } else if (now.current_chapter !== before.current_chapter && now.current_chapter && !terminal) {
    text = `Kapitel ${now.current_chapter} gestartet.`;
  } else if (now.health.level !== before.health.level && ['quiet', 'stalled', 'worker_down'].includes(now.health.level)) {
    text = now.health.level === 'quiet' ? 'Seit längerer Zeit kein neuer Fortschritt bestätigt. Der Prozessstatus wird überprüft.'
      : 'Produktion: Der Fortschritt ist ausgeblieben.';
  }
  if (text) { announce(text); lastAnnouncement = Date.now(); }
}

// Accepts a job record from the event stream or from polling.
async function acceptProduction(id: string, job: ProductionJob) {
  const previous = productionJobs.get(id);
  const link = linkFor(id);
  const reconnected = link.state === 'lost';
  link.failures = 0;
  if (reconnected) link.state = productionStreams.get(id) && Date.now() - productionStreams.get(id)!.last < 7000 ? 'live' : 'polling';
  if (job.monitor) link.offset = Date.now() / 1000 - job.monitor.server_time;
  link.lastOk = Date.now();
  let changed = reconnected || stableProduction(job) !== (previous ? stableProduction(previous) : '');
  await Promise.all((job.chapter_results ?? []).map(async chapter => {
    if (productionDocuments.get(chapter.id)?.version === chapter.version) return;
    const document = await api.document(chapter.id);
    if (productionDocuments.get(chapter.id)?.version !== document.version) changed = true;
    productionDocuments.set(chapter.id, document);
  }));
  productionJobs.set(id, job);
  if (changed) updateJobCard(id, 'production-job');
  else updateLivePanel(id);
  if (reconnected) announce('Verbindung zum Studio wiederhergestellt.');
  announceProduction(previous, job);
  if (previous && job.status !== previous.status && job.status === 'completed') {
    announce(job.kind === 'story' ? 'Die Geschichte ist fertig.' :
      job.kind === 'planning' && !job.plan_version ? 'Die Antwort liegt im Chat vor.' : 'Die Story-Planung liegt vor.');
  }
}

function markLost(id: string) {
  const link = linkFor(id);
  link.failures += 1;
  if (link.state !== 'lost' && (link.failures >= 2 || !navigator.onLine) && productionJobs.has(id)) {
    link.state = 'lost';
    updateJobCard(id, 'production-job');
    announce('Verbindung zum Studio unterbrochen. Der Produktionsauftrag läuft im Backend weiter.');
  }
}

function watchProduction(id: string) {
  if (!('EventSource' in window) || productionStreams.has(id)) return;
  const source = new EventSource(`/api/production/jobs/${encodeURIComponent(id)}/events`);
  const entry = { source, last: 0 };
  productionStreams.set(id, entry);
  const parse = (event: Event) => JSON.parse((event as MessageEvent<string>).data);
  source.addEventListener('job', event => {
    entry.last = Date.now();
    const link = linkFor(id);
    if (link.state !== 'lost') link.state = 'live';
    void acceptProduction(id, parse(event) as ProductionJob);
  });
  source.addEventListener('heartbeat', event => {
    entry.last = Date.now();
    const job = productionJobs.get(id);
    const live = parse(event) as { server_time: number; status?: string; health: Monitor['health']; activity: Monitor['activity'] };
    // A heartbeat that names another state than the card shows means a state event was missed: fetch the job again.
    if (job && live.status && live.status !== job.status) void poll('production-job', id, true);
    const link = linkFor(id);
    if (link.state === 'lost') {
      link.failures = 0;
      link.state = 'live';
      updateJobCard(id, 'production-job');
      announce('Verbindung zum Studio wiederhergestellt.');
    }
    link.state = 'live';
    if (!job?.monitor) return;
    link.offset = Date.now() / 1000 - live.server_time;
    job.monitor = { ...job.monitor, server_time: live.server_time, health: live.health, activity: live.activity };
    updateLivePanel(id);
  });
  source.addEventListener('end', () => {
    source.close();
    productionStreams.delete(id);
    void poll('production-job', id, true);
  });
}

const streamFresh = (id: string) => Date.now() - (productionStreams.get(id)?.last ?? 0) < 7000;

async function poll(kind: string, id: string, force = false) {
  if (polling.has(id)) return;
  if (kind === 'image-edit') { await pollEdit(id, force); return; }
  if (kind === 'comparison') { await pollComparison(id, force); return; }
  const previous = kind === 'image' ? imageJobs.get(id) : kind === 'chat-task' ? chatTasks.get(id) :
    kind === 'story-job' ? storyJobs.get(id) : kind === 'production-job' ? productionJobs.get(id) : researchJobs.get(id);
  if (previous && ended(previous.status) && !force) return;
  polling.add(id);
  try {
    if (kind === 'production-job') {
      if (!force && streamFresh(id)) return;   // the event stream delivers this card; polling is the fallback
      let job: ProductionJob;
      try { job = await productionJob(id); } catch (error) {
        // An unreachable backend says nothing about the job: keep the last known state and report the connection.
        if (error instanceof ApiError && error.status !== 502 && error.status !== 503 && error.status !== 504) throw error;
        markLost(id);
        return;
      }
      const link = linkFor(id);
      if (link.state !== 'lost') link.state = streamFresh(id) ? 'live' : 'polling';
      await acceptProduction(id, job);
    } else if (kind === 'story-job') {
      const job = await storyJob(id);
      storyJobs.set(id, job);
      if (JSON.stringify(job) !== JSON.stringify(previous)) updateJobCard(id, kind);
      if (ended(job.status) && !ended(previous?.status ?? '')) {
        if (job.status === 'completed' && project?.id === job.project_id) {
          await refreshStory(job.project_id);
          const open = editor.doc;
          if (open?.id === job.document_id && !editor.dirty && job.action === 'generate' &&
              job.version && job.version > open!.version) {
            const updated = await api.document(job.document_id!);
            if (editor.doc === open && !editor.dirty) {
              editor.open(updated);
              renderEditor();
            }
          }
        }
        announce(job.status === 'completed' ? 'Schreibauftrag abgeschlossen.' : 'Schreibauftrag beendet.');
      }
    } else if (kind === 'chat-task') {
      const task = await json<Task>('/api/chat/tasks/' + id);
      if (validId(task.document_id) && !taskDocuments.has(task.document_id)) {
        taskDocuments.set(task.document_id, await api.document(task.document_id));
      }
      chatTasks.set(id, task);
      if (JSON.stringify(task) !== JSON.stringify(previous)) updateJobCard(id, kind);
      if (main.querySelector(`[data-job="${id}"]`) && session && validId(task.project_id) &&
          task.document_id && task.document_id !== (previous as Task | undefined)?.document_id) {
        const sid = session.id;
        const epoch = revision;
        await refreshChatContext(sid, epoch);
        if (epoch === revision && project?.id === task.project_id) await refreshStory(task.project_id);
      }
      if (ended(task.status) && !ended(previous?.status ?? '')) {
        announce(task.status === 'completed' ? 'Kreativauftrag abgeschlossen.' : 'Kreativauftrag beendet. Prüfe die einzelnen Schritte im Chat.');
      }
    } else if (kind === 'image') {
      const job = await json<ImageJob>('/api/images/jobs/' + id);
      imageJobs.set(id, job);
      if (JSON.stringify(job) !== JSON.stringify(previous)) updateJobCard(id, kind);
      if (job.status === 'completed' && previous?.status !== job.status) announce('Das Bild ist fertig.');
    } else {
      const job = await json<ResearchJob>('/api/research/' + id);
      const docId = job.result?.document_id;
      if (validId(docId) && !dossiers.has(docId)) dossiers.set(docId, await api.document(docId));
      researchJobs.set(id, job);
      if (JSON.stringify(job) !== JSON.stringify(previous)) updateJobCard(id, kind);
      if (job.status === 'completed' && previous?.status !== job.status) announce('Das Recherchedossier ist fertig.');
    }
  } catch (error) {
    const card = main.querySelector(`[data-job="${id}"]`);
    if (!previous && card) card.textContent = 'Auftragsstatus vorübergehend nicht erreichbar. Das Studio versucht es erneut.';
    // A card that cannot be drawn must not keep showing an old state as if it were current.
    else if (card && kind === 'production-job' && !(error instanceof ApiError)) {
      card.textContent = 'Der Auftragsstatus kann gerade nicht dargestellt werden. Lade die Seite neu, der Auftrag selbst ist davon nicht betroffen.';
    }
  } finally { polling.delete(id); }
}

/** One edit card: the versions of the chat are read again; the card is drawn again only when its own version changed. */
async function pollComparison(id: string, force: boolean) {
  const previous = md.comparisons.get(id);
  if (previous && md.DONE.has(previous.state) && !force) return;
  polling.add(id);
  try {
    const next = await md.loadComparison(id);
    if (JSON.stringify(next) !== JSON.stringify(previous)) {
      updateJobCard(id, 'comparison');
      if (details.open && $(`.mc[data-comparison="${id}"]`, details)) renderComparisonDialog(id);
    }
    if (previous && !md.DONE.has(previous.state) && md.DONE.has(next.state)) {
      announce(next.state === 'completed' ? 'Der Modellvergleich ist fertig.' : next.state === 'cancelled' ? 'Der Modellvergleich wurde abgebrochen.' : 'Der Modellvergleich ist beendet; nicht alle Texte sind fertig.');
    }
  } catch { /* the card keeps what it shows; the next round asks again */ } finally { polling.delete(id); }
}

let comparisonView: { id: string; run: string } | undefined;
function renderComparisonDialog(id: string, run?: string, focus?: string) {
  const found = md.comparisons.get(id);
  if (!found) return;
  const view = comparisonView?.id === id ? comparisonView : { id, run: '' };
  if (run) view.run = run;
  comparisonView = view;
  const markup = comparisonDialog(found, view.run);
  const holder = $('.mc', details);
  if (holder && details.open && holder.getAttribute('data-comparison') === id) {
    holder.outerHTML = markup;
    if (focus) $<HTMLElement>(focus, details)?.focus();
  } else showDialog('Modellvergleich', markup, true);
}

async function qualityView(action: string, documentId: string) {
  try {
    const list = await json<Array<{ id: string; version: number; note?: string; origin?: string }>>(`/api/documents/${documentId}/versions`);
    const ordered = [...list].sort((a, b) => b.version - a.version);
    const finalIndex = ordered.findIndex(item => (item.note ?? '').startsWith('Human Writing'));
    const original = finalIndex >= 0 ? ordered[finalIndex + 1] : undefined;
    if (!original) { announce('Die Originalfassung wurde nicht gefunden.'); return; }
    const [before, after] = await Promise.all([json<{ body: string }>(`/api/documents/${documentId}/versions/${original.id}`), api.document(documentId)]);
    if (action === 'quality-original') {
      showDialog('Originalfassung', `<p class="muted">Die Fassung vor der Qualitätsprüfung, unverändert gespeichert (Version ${original.version}).</p><div class="mc-original" tabindex="0">${esc(before.body)}</div>`, true);
      return;
    }
    const { diffWordsWithSpace } = await import('diff');
    const parts = diffWordsWithSpace(before.body, after.body, { timeout: 200, maxEditLength: 4000 }) ?? [];
    showDialog('Unterschiede', `<p class="muted">Gelöscht ist durchgestrichen, Neues ist unterstrichen.</p>
      <div class="mc-original qd" tabindex="0">${parts.map(part => part.added ? `<ins>${esc(part.value)}</ins>` : part.removed ? `<del>${esc(part.value)}</del>` : esc(part.value)).join('')}</div>`, true);
  } catch (error) {
    announce(describe(error, 'Die Fassungen konnten nicht geladen werden.'));
  }
}

async function modelsAction(action: string, value: string) {
  const show = (busy = '') => {
    const registry = md.registry.value;
    if (!registry) return;
    const holder = $('.mm', details);
    if (holder && details.open) holder.outerHTML = modelsDialog(registry, busy);
    else showDialog('Modelle', modelsDialog(registry, busy), true);
  };
  try {
    if (action === 'models-open') { await md.loadRegistry(); show(); return; }
    if (action === 'model-default') {
      await md.setDefaultModel(value || null);
      show();
      render('prompt');
      announce(value ? `${md.modelOf(value)?.name ?? value} ist jetzt der Standard für neue Chats.` : 'Neue Chats nutzen wieder die automatische Modellwahl.');
      return;
    }
    show(value);
    announce('Die Prüfsumme wird berechnet. Das dauert etwa eine Minute.');
    const result = await md.verifyModel(value);
    show();
    announce(result.match ? 'Die Prüfsumme stimmt mit der Veröffentlichung überein.' : 'Die Prüfsumme weicht ab. Die Datei ist beschädigt oder unvollständig.');
  } catch (error) {
    show();
    announce(md.describeModelError(error, 'Das hat nicht geklappt.'));
  }
}

async function comparisonAction(action: string, value: string) {
  const id = comparisonView?.id && action !== 'mc-open' && action !== 'mc-cancel' && action !== 'mc-retry' ? comparisonView.id : value;
  try {
    if (action === 'mc-open') { await md.loadComparison(value); comparisonView = { id: value, run: '' }; renderComparisonDialog(value); return; }
    if (action === 'mc-cancel') { await md.cancelComparison(value); await pollComparison(value, true); announce('Der Vergleich wird abgebrochen. Fertige Texte bleiben erhalten.'); return; }
    if (action === 'mc-retry') { await md.retryComparison(value); await pollComparison(value, true); announce('Die fehlgeschlagenen Läufe wurden erneut eingereiht.'); return; }
    if (action === 'mc-run') { renderComparisonDialog(id, value, `[data-action="mc-run"][data-value="${value}"]`); return; }
    if (action === 'mc-reveal') { await md.revealComparison(id); renderComparisonDialog(id, undefined, '.mc-switch button'); updateJobCard(id, 'comparison'); announce('Die Modellnamen sind aufgedeckt.'); return; }
    if (action === 'mc-rate') {
      const ratings: Record<string, { score: number | null }> = {};
      for (const field of details.querySelectorAll<HTMLSelectElement>('[data-rating]')) ratings[field.dataset.rating!] = { score: field.value ? Number(field.value) : null };
      await md.rateRun(id, value, ratings);
      renderComparisonDialog(id, undefined, '[data-action="mc-rate"]');
      announce('Deine Bewertung ist gespeichert. Sie liegt getrennt von den automatischen Messwerten.');
      return;
    }
    if (action === 'mc-audit' || action === 'mc-revise') {
      announce(action === 'mc-audit' ? 'Das Human-Writing-Audit läuft.' : 'Die überarbeitete Fassung wird erstellt. Das kann einige Minuten dauern.');
      await md.variantOf(id, value, action === 'mc-audit' ? 'audit' : 'revision');
      renderComparisonDialog(id, undefined, `[data-action="${action}"]`);
      announce('Fertig. Das Original bleibt unverändert, die neue Fassung liegt darunter.');
    }
  } catch (error) {
    announce(md.describeModelError(error, 'Das hat nicht geklappt. Die gespeicherten Texte sind unverändert.'));
  }
}

async function pollEdit(id: string, force: boolean) {
  const sid = session?.id;
  if (!sid) return;
  const previous = ie.versionOfJob(sid, id);
  if (previous && ['completed', 'failed', 'cancelled'].includes(previous.state) && !force) return;
  polling.add(id);
  try {
    const list = await ie.loadVersions(sid);
    if (session?.id !== sid) return;
    const next = list.find(item => item.job_id === id);
    if (JSON.stringify(next) !== JSON.stringify(previous)) {
      updateJobCard(id, 'image-edit');
      if (cmpView && details.open && list.some(item => item.root_id === cmpView!.root)) renderCompare();
    }
    if (next && previous?.state !== next.state) {
      if (next.state === 'completed') announce('Die Bildbearbeitung ist fertig.');
      else if (next.state === 'failed') announce('Die Bildbearbeitung ist fehlgeschlagen.');
    }
  } catch { /* the card keeps what it shows; the next round asks again */ } finally { polling.delete(id); }
}

function closeNav() {
  if (navDialog.open) navDialog.close();
}

async function openDocument(id: string) {
  if (!validId(id)) return;
  if (!session) {
    go('#document/' + id);
    return;
  }
  const epoch = revision;
  const doc = await api.document(id);
  const nextProject = project?.id === doc.project_id ? project : await api.project(doc.project_id).catch(() => project);
  if (epoch !== revision) return;
  project = nextProject;
  await loadStory(nextProject).catch(() => {});
  if (epoch !== revision) return;
  editor.open(doc);
  keepLocation(id);
  render('editor');
}

function closeEditor() {
  editor.close();
  if (!session && project) {
    go('#project/' + project.id);
    return;
  }
  keepLocation();
  render();
  const open = $('[data-action="open-doc"]');
  (open ?? $('#prompt'))?.focus();
}

function createDocument(source?: Document) {
  if (!project) return;
  const p = project;
  const defaultTitle = source ? 'Entwurf: ' + source.title : p.kind === 'novel' || p.kind === 'story' ? 'Kapitel ' + (p.documents.length + 1) : '';
  dialogForm('Neues Dokument', `<label for="new-title">Titel</label><input id="new-title" class="field" name="title" required maxlength="180" value="${esc(defaultTitle)}">`, 'Erstellen', async data => {
    const kind = source ? 'article' : ['story', 'novel'].includes(p.kind) ? 'chapter' : p.kind === 'article' || p.kind === 'devlog' ? p.kind : 'doc';
    const { id } = await api.documents({ project_id: p.id, title: String(data.get('title')).trim(), body: source?.body ?? '', lang: p.lang, kind });
    project = await api.project(p.id);
    await openDocument(id);
  });
}

const getMemories = (id: string) => json<Memory[]>('/api/projects/' + id + '/memories');
async function projectNotes() {
  const p = project;
  if (!p) return;
  const [notes, decisions] = await Promise.all([
    getMemories(p.id),
    p.kind === 'game' ? json<Decision[]>('/api/projects/' + p.id + '/decisions') : [],
  ]);
  const entries = notes.filter(n => !['decision', 'image', 'document-image'].includes(n.kind));
  showDialog('Notizen', `${entries.length ? `<ul class="plain-list note-list">${entries.map(n =>
    `<li><strong>${esc(n.kind === 'voice-profile' ? 'Schreibstimme · ' + n.key : n.kind === 'question' ? 'Offene Frage' : n.key)}</strong>
      <p>${esc(n.body)}</p></li>`).join('')}</ul>` : '<p>Hier findest du Figuren, offene Fragen und andere Notizen zu diesem Chat.</p>'}
    <div class="dialog-actions">${button('add-note', 'Notiz hinzufügen', 'plus', 'button')}
    ${button('add-voice', 'Schreibstimme hinterlegen', undefined, 'button')}
    ${p.kind === 'story' || p.kind === 'novel' ? button('continuity', 'Kontinuität prüfen', undefined, 'button') : ''}
    ${decisions.length ? button('decisions', 'Decision Log', 'game', 'button') : ''}</div>`);
}

function addNote(voice: boolean) {
  const pid = project?.id;
  if (!pid) return;
  const kind = [['bible', 'Allgemein'], ['character', 'Figur'], ['place', 'Ort'], ['plot', 'Handlung'], ['timeline', 'Zeitlinie'], ['continuity', 'Kontinuität'], ['question', 'Offene Frage']];
  dialogForm(voice ? 'Schreibstimme' : 'Notiz', `<label for="note-key">Name</label><input id="note-key" class="field" name="key" maxlength="120" required>
    ${voice ? '' : `<label for="note-type">Kategorie</label><select id="note-type" class="field" name="kind">${kind.map(([k, l]) => option(k, l)).join('')}</select>`}
    <label for="note-body">${voice ? 'Stimme beschreiben' : 'Notiz'}</label><textarea id="note-body" class="field" name="body" rows="4" maxlength="5000" required></textarea>`,
  'Speichern', async data => {
    await post(voice ? '/api/voices' : '/api/memories', {
      project_id: pid, [voice ? 'name' : 'key']: String(data.get('key')).trim(), kind: data.get('kind'), body: String(data.get('body')).trim(),
    });
    announce(voice ? 'Schreibstimme gespeichert.' : 'Notiz gespeichert.');
    await projectNotes();
  });
}

async function checkContinuity() {
  if (!project || !editor.doc) {
    showDialog('Kontinuität prüfen', '<p>Öffne zuerst ein Kapitel im Editor.</p>');
    return;
  }
  const p = project;
  const text = editor.body;
  showDialog('Kontinuität prüfen', '<p id="continuity-output" role="status">Kapitel wird mit deinen Notizen verglichen …</p>');
  try {
    const notes = (await getMemories(p.id)).filter(n => !['image', 'decision', 'document-image'].includes(n.kind)).map(n => n.key + ': ' + n.body).join('\n');
    const answer = await stream('/api/write', { model: 'human-audit', lang: p.lang, mode: 'audit',
      instruction: 'Melde Widersprüche zwischen Notizen und Kapitel.\n' + notes.slice(0, 6000) + '\nKapitel:\n' + text.slice(0, 20000) }, () => {});
    if ($('#continuity-output', details)) showDialog('Kontinuität prüfen', '<div class="prose">' + markdown(answer) + '</div>');
  } catch (error) {
    const out = $('#continuity-output', details);
    if (out) out.textContent = describe(error, 'Die Kontinuitätsprüfung ist gerade fehlgeschlagen.');
  }
}

const decisionStatuses = { idee: 'Idee', diskussion: 'In Diskussion', vorgeschlagen: 'Vorgeschlagen', beschlossen: 'Beschlossen', verworfen: 'Verworfen', spaeter: 'Später prüfen' };
async function decisionLog() {
  if (!project) return;
  const p = project;
  const items = await json<Decision[]>('/api/projects/' + p.id + '/decisions');
  showDialog('Decision Log', `${items.length ? `<ul class="plain-list note-list">${items.map(d => `<li><strong>${esc(d.title)}</strong>
     <p>${esc(decisionStatuses[d.status as keyof typeof decisionStatuses] ?? d.status)}${d.rationale ? ' · ' + esc(d.rationale) : ''}</p>
     ${button('edit-decision', 'Bearbeiten', undefined, 'button quiet', d.key)}</li>`).join('')}</ul>` : '<p>Halte hier Entscheidungen zu deiner Spielidee fest.</p>'}
     <div class="dialog-actions">${button('new-decision', 'Entscheidung hinzufügen', 'plus', 'button primary')}${button('gdd', 'GDD herunterladen', 'text', 'button')}</div>`);
}

async function saveDecision(title: string, state: string, rationale: string, key?: string) {
  if (!project || !title.trim()) throw new Error('decision_required');
  await post('/api/decisions', { project_id: project.id, title, status: state, rationale, key, engine: /godot/i.test(title) ? 'Godot' : '' });
}

async function editDecision(key?: string) {
  if (!project) return;
  const item = key ? (await json<Decision[]>('/api/projects/' + project.id + '/decisions')).find(d => d.key === key) : undefined;
  dialogForm(item ? 'Entscheidung bearbeiten' : 'Neue Entscheidung', `<label for="decision-title">Entscheidung</label>
    <input id="decision-title" name="title" class="field" required maxlength="300" value="${esc(item?.title ?? '')}">
    <label for="decision-state">Stand</label><select id="decision-state" name="state" class="field">
      ${Object.entries(decisionStatuses).map(([k, v]) => option(k, v, k === (item?.status ?? 'beschlossen'))).join('')}</select>
    <label for="decision-reason">Begründung (optional)</label><textarea id="decision-reason" name="reason" class="field" rows="3" maxlength="2000">${esc(item?.rationale ?? '')}</textarea>`,
  'Speichern', async data => {
    await saveDecision(String(data.get('title')), String(data.get('state')), String(data.get('reason')), item?.key);
    announce('Entscheidung gespeichert.');
    await decisionLog();
  });
}

async function imageInfo(id: string, linked = false) {
  return json<ImageItem>('/api/images/gallery/' + id + (linked ? '?linked=1' : ''));
}

async function previewImage(id: string) {
  if (!safeImageId(id)) return;
  const item = await imageInfo(id, true);
  if (!projectChats.size) await chatMap().catch(() => {});
  const profileId = item.visual_profile && (item.visual_profile as { id?: string }).id;
  const chat = chatOfProject(profileId) ?? (project ? chatOfProject(project.id) : undefined);
  showDialog('Bildvorschau', imageDialogMarkup(item, { storyProject: Boolean(project && ['story', 'novel'].includes(project.kind)),
    receipt: receiptMarkup(item.visual_profile),
    menu: organizer.menuButton({ kind: 'image', id, name: item.name ?? item.request?.prompt ?? 'Bild', folder_id: item.folder_id }), chat }), true);
}

async function storeImage(id: string) {
  if (!safeImageId(id)) return;
  const item = await imageInfo(id);
  const save = async (sid: string, cover: boolean) => {
    const { project_id: pid } = await post<{project_id: string}>(`/api/sessions/${sid}/context`, { kind: 'image', lang: prefs.lang });
    await post('/api/memories', { project_id: pid, kind: 'image', key: id, body: item.request?.prompt ?? 'Generiertes Bild' });
    if (cover) await post('/api/projects/' + pid, { cover: id });
    if (session?.id === sid) await refreshChatContext(sid, revision);
    setStatus('Bild im Chat gespeichert.');
    announce('Bild im Chat gespeichert.');
  };
  if (session) {
    await save(session.id, false);
    if (details.open) details.close();
    return;
  }
  const list = await api.sessions();
  if (!list.length) { showDialog('Zum Chat hinzufügen', '<p>Öffne zuerst einen Chat.</p>'); return; }
  dialogForm('Zum Chat hinzufügen', `<label for="image-chat">Chat</label><select id="image-chat" name="chat" class="field" required>
    ${list.map(item => option(item.id, item.title || 'Unterhaltung')).join('')}</select>
    <label class="check-field"><input name="cover" type="checkbox"> Als Titelbild verwenden</label>`, 'Speichern',
    async data => save(String(data.get('chat')), data.has('cover')));
}

async function insertImage(id: string) {
  if (!safeImageId(id)) return;
  const image = await imageInfo(id);
  const alt = image.request?.prompt ?? 'Generiertes Bild';
  if (editor.doc) {
    if (details.open) details.close();
    editor.insertImage(id, alt);
    focusEditor();
    return;
  }
  const docs = await allDocuments();
  if (!docs.length) { showDialog('Bild in Dokument einfügen', '<p>Lege zuerst ein Dokument im Chat an.</p>'); return; }
  dialogForm('Bild in Dokument einfügen', `<label for="image-doc">Dokument</label><select id="image-doc" class="field" name="doc">
    ${docs.map(d => option(d.id, d.title || 'Ohne Titel')).join('')}</select>`, 'Einfügen', async data => {
    const doc = await api.document(String(data.get('doc')));
    project = await api.project(doc.project_id);
    editor.open(doc);
    keepLocation(doc.id);
    if (details.open) details.close();
    render('editor');
    editor.insertImage(id, alt);
  });
}

async function selectImageForEditor() {
  const list = await galleryPage();
  showDialog('Bild einfügen', list.length ? `<div class="gallery-grid dialog-gallery">${list.filter(im => safeImageId(im.id)).map(im =>
    `<button type="button" class="image-button" data-action="insert-image" data-value="${im.id}"><img src="${imageUrl(im.id)}" alt="${esc(im.request?.prompt?.slice(0, 100) || 'Generiertes Bild')}" loading="lazy"></button>`).join('')}</div>`
    : '<p>In der Galerie liegen noch keine Bilder. Du kannst im Chat ein Bild erstellen.</p>');
}

async function jobHistory() {
  const list = await json<Array<{ id: string; state: string; payload?: { request?: { prompt?: string } } }>>('/api/images/jobs');
  const groups = [
    ['Fehlgeschlagen oder abgebrochen', list.filter(job => ['failed', 'cancelled'].includes(job.state))],
    ['Laufend und abgeschlossen', list.filter(job => !['failed', 'cancelled'].includes(job.state))],
  ] as const;
  showDialog('Bildaufträge', list.length ? groups.map(([title, jobs]) => `<details${jobs.length ? ' open' : ''}><summary>${title} (${jobs.length})</summary>
    <ul class="plain-list note-list">${jobs.map(j => `<li><strong>${esc(imageStates[j.state] ?? j.state)}</strong>
      <p>${esc(j.payload?.request?.prompt ?? 'Bildauftrag')}</p>${!ended(j.state) ? button('cancel-image', 'Bildauftrag abbrechen', undefined, 'button', j.id) : ''}</li>`).join('')}</ul></details>`).join('')
    : '<p>Bildaufträge aus deinen Unterhaltungen erscheinen hier.</p>');
}

async function runAgain(id: string, variant: boolean) {
  if (!safeImageId(id) || busy) return;
  if (details.open) details.close();
  busy = true;
  const previous = revision;
  try {
    const text = variant ? 'Erstelle eine Variante dieses Bildes.' : 'Generiere dieses Bild erneut.';
    await ensureSession(text);
    await enqueue('image', text, { id, variant });
    if (previous === revision) {
      keepLocation(editor.doc?.id);
      announce('Bildauftrag gestartet.');
    }
  } finally {
    if (previous === revision) {
      busy = false;
      render('prompt');
      refreshJobs();
      void loadNavigation().catch(() => {});
    }
  }
}

async function search(query: string) {
  const output = $('#search-results')!;
  const qs = query.trim();
  if (!qs) { output.innerHTML = SEARCH_HINT; return; }
  output.setAttribute('aria-busy', 'true');
  output.innerHTML = '<p class="muted">Suche läuft …</p>';
  const [chats, found] = await Promise.all([
    json<Session[]>('/api/sessions?q=' + encodeURIComponent(qs)),
    api.search(qs),
  ]);
  if (!output.isConnected) return;
  const chatHits: ChatHit[] = chats.map(chat => ({
    id: chat.id, title: plainTitle(chat.title) || 'Unterhaltung', folder: organizer.folderName(chat.folder_id),
    when: chat.updated ? formatDate(chat.updated) : '', menu: organizer.menuButton(chatEntry(chat)),
  }));
  const docHits: DocHit[] = found.map(doc => ({ id: doc.document_id, title: doc.title, kind: doc.kind, hit: doc.hit }));
  const total = chatHits.length + docHits.length;
  output.innerHTML = total ? searchSummary(qs, chatHits.length, docHits.length) + searchResults(qs, chatHits, docHits, kindLabel) : noHits(qs);
  output.setAttribute('aria-busy', 'false');
  announce(total ? `${total} Treffer` : 'Keine Treffer');
}

async function loadStory(p?: Project) {
  if (!p || !storyProject(p)) return;
  const next = await storyInfo(p.id);
  if (project?.id === p.id) {
    story = next;
    storyFor = p.id;
  }
}

async function refreshStory(id: string) {
  const epoch = revision;
  const current = await api.project(id);
  if (epoch !== revision || project?.id !== id) return;
  project = current;
  await loadStory(current);
  if (epoch !== revision) return;
  const section = $('.story-section');
  if (section && storyFor === id && story) section.outerHTML = storyMarkup(story);
  const outline = $('.project-outline');
  if (outline) outline.outerHTML = projectOverview(false);
  const tools = $('.story-chapter-tools');
  const chapter = story?.chapters.find(item => item.id === editor.doc?.id);
  if (tools && chapter) tools.outerHTML = chapterTools(chapter);
}

async function queueStory(request: StoryRequest, message: string) {
  const p = project;
  if (!p) return;
  if (['generate', 'review-chapter'].includes(request.action) && !request.values.document_id) {
    throw new ApiError(404, 'story_chapter_missing');
  }
  const epoch = revision;
  const ready = await ensureSession(message);
  if (ready.project_id !== p.id) {
    await post('/api/sessions/' + ready.id + '/context', { context_id: p.id });
    ready.project_id = p.id;
  }
  await storyPost(p.id, request.action, { ...request.values, message, session_id: ready.id });
  if (epoch !== revision) return;
  messages = await api.messages(ready.id);
  if (epoch !== revision) return;
  if (details.open) details.close();
  render();
  refreshJobs();
  void loadNavigation().catch(() => {});
}

async function handleStory(action: string, value: string) {
  if (action === 'story-open') {
    if (details.open) details.close();
    await openDocument(value);
    return;
  }
  const p = project;
  if (!p) return;
  if (action === 'story-cancel') {
    await storyPost(p.id, 'cancel', { job_id: value });
    await poll('story-job', value, true);
    return;
  }
  await loadStory(p);
  if (project?.id !== p.id) return;
  const info = story;
  if (!info || storyFor !== p.id) return;
  const chapter = info.chapters.find(item => item.id === value);
  if (action === 'story-menu') {
    showDialog('Story-Kapitel', storyMarkup(info, true, editor.doc?.id));
  } else if (action === 'story-settings') {
    settingsDialog(info, p.documents, async body => {
      await storyPost(p.id, 'settings', body);
      await refreshStory(p.id);
    });
  } else if (action === 'story-plan' || (action === 'story-edit-plan' && chapter)) {
    chapterPlanDialog(info, chapter, async body => {
      await storyPost(p.id, chapter ? 'edit-plan' : 'plan', body);
      await refreshStory(p.id);
    });
  } else if (action === 'story-outline') {
    requestDialog('outline', undefined, queueStory);
  } else if (action === 'story-review-all') {
    requestDialog('review-story', undefined, queueStory);
  } else if (action === 'story-next') {
    const next = info.chapters.find(item => item.status === 'planned');
    if (next) requestDialog('generate', next, queueStory);
  } else if (action === 'story-chapter' && chapter) {
    chapterMenu(chapter);
  } else if ((action === 'story-write' || action === 'story-redraft') && chapter) {
    if (editor.doc?.id === chapter.id && editor.dirty) throw new ApiError(409, 'story_save_first');
    requestDialog('generate', chapter, queueStory, action === 'story-redraft');
  } else if (action === 'story-review' && chapter) {
    requestDialog('review-chapter', chapter, queueStory);
  } else if ((action === 'story-approve' || action === 'story-draft') && chapter) {
    const approve = action === 'story-approve';
    if (editor.doc?.id === chapter.id && editor.dirty) throw new ApiError(409, 'story_save_first');
    dialogForm(approve ? 'Kapitel freigeben?' : 'Freigabe aufheben?',
      approve ? '<p>Die gespeicherte Fassung wird bis zum Aufheben der Freigabe vor Änderungen geschützt.</p>' :
        '<p>Das Kapitel kann wieder bearbeitet werden.</p>',
      approve ? 'Kapitel freigeben' : 'Freigabe aufheben', async () => {
        const version = editor.doc?.id === chapter.id ? editor.doc.version : chapter.version;
        await storyPost(p.id, 'status', { document_id: chapter.id, version, status: approve ? 'approved' : 'draft' });
        await refreshStory(p.id);
        if (editor.doc?.id === chapter.id) {
          editor.open(await api.document(chapter.id));
          renderEditor();
        }
        announce(approve ? 'Kapitel freigegeben.' : 'Freigabe aufgehoben.');
      });
  }
}

async function handleProduction(action: string, value: string) {
  const pid = validId(value) ? value : project?.id;
  const refresh = async () => {
    if (!session) return;
    messages = await api.messages(session.id);
    render();
    refreshJobs();
  };
  if (action === 'production-propose' || action === 'production-plan') {
    const info = pid ? await productionInfo(pid) : undefined;
    if (info?.plan && pid) { planDialog(info, pid); return; }
    if (info?.job && ['queued', 'running', 'paused', 'failed'].includes(info.job.status)) {
      setStatus('Die Planung steht im Chatverlauf.');
      return;
    }
    proposeDialog(prefs.lang, draft, async values => {
      const ready = await ensureSession('Story-Planung');
      const { project_id: id } = await post<{ project_id: string }>(`/api/sessions/${ready.id}/context`, { kind: 'story', lang: prefs.lang });
      await refreshChatContext(ready.id, revision);
      await productionAct(id, 'propose', { ...values, session_id: ready.id,
        image: { model: options.image.model, preset: options.image.preset } });
      draft = '';
      await refresh();
    });
    return;
  }
  if (action === 'production-plan-version') {
    const [projectId, version] = value.split(':');
    if (validId(projectId)) planDialog(await productionInfo(projectId, Number(version)), projectId);
    return;
  }
  if (action === 'production-audit-plan') {
    if (details.open) details.close();
    await submit('Prüfe unsere Story-Planung auf Widersprüche.', 'story');
    return;
  }
  if (action === 'production-adopt-plan' && pid) {
    const [job_id, version] = value.split(':');
    if (!validId(job_id)) return;
    await productionAct(pid, 'resume', { job_id, plan_version: Number(version) });
    if (details.open) details.close();
    await refresh();
    return;
  }
  if (action === 'production-edit' && pid) {
    const info = await productionInfo(pid);
    editPlanDialog(info, async values => {
      await productionAct(pid, 'save-plan', { ...values, session_id: session?.id });
      await refresh();
      const updated = await productionInfo(pid);
      if (updated.version !== info.version) planDialog(updated, pid);
    });
    return;
  }
  if (action === 'production-recover' && pid) {
    const info = await productionInfo(pid);
    await productionAct(pid, 'start', { version: info.version, session_id: session?.id, mode: 'automatic' });
    await refresh();
    return;
  }
  if ((action === 'production-approve' || action === 'production-approve-start' || action.startsWith('production-start-')) && pid) {
    const info = await productionInfo(pid);
    if (action === 'production-approve') {
      await productionAct(pid, 'approve-plan', { version: info.version, accept_impact: true });
      planDialog(await productionInfo(pid), pid);
    } else if (action === 'production-approve-start') {
      // One step for the common case: release exactly the shown plan version and start the real production.
      await productionAct(pid, 'approve-plan', { version: info.version, accept_impact: true });
      await productionAct(pid, 'start', { version: info.version, session_id: session?.id, mode: 'automatic' });
      if (details.open) details.close();
      await refresh();
    } else {
      await productionAct(pid, 'start', { version: info.version, session_id: session?.id,
        mode: action.endsWith('-together') ? 'together' : 'automatic' });
      if (details.open) details.close();
      await refresh();
    }
    return;
  }
  if (action === 'production-manuscript' && pid) {
    manuscriptDialog(await manuscript(pid), pid);
    return;
  }
  if (action === 'production-read-chapter' || action === 'production-export') {
    const [projectId, parameter] = value.split(':');
    if (!validId(projectId)) return;
    if (action === 'production-read-chapter') manuscriptDialog(await manuscript(projectId), projectId, Number(parameter));
    else await exportManuscript(projectId, parameter);
    return;
  }
  if (action === 'production-edit-chapter' && validId(value)) {
    await openDocument(value);
    if (editor.doc?.id === value && editor.doc.status === 'approved') {
      const doc = editor.doc;
      dialogForm('Kapitel zur Überarbeitung öffnen',
        '<p>Eine Änderung erfordert eine neue Prüfung des Kapitels und seiner Bildzuordnung.</p>', 'Freigabe aufheben', async () => {
          await storyPost(doc.project_id, 'status', { document_id: doc.id, version: doc.version, status: 'draft' });
          editor.open(await api.document(value));
          renderEditor();
        });
    }
    return;
  }
  if (action === 'production-export-chapter' && validId(value)) {
    const doc = await api.document(value);
    const asset = [...productionJobs.values()].flatMap(job => job.chapter_results ?? []).find(c => c.id === value && c.version === doc.version)?.image;
    const title = doc.title || 'Kapitel';
    const image = asset ? '\n\n![' + asset.alt.replace(/[\[\]\r\n]/g, ' ') + '](' + imageUrl(asset.id) + ')' : '';
    download(title.replace(/[\/\\]/g, '-') + '.md', '# ' + title + image + '\n\n' + doc.body);
    return;
  }
  if (action === 'production-art-variant') {
    const [id, number] = value.split(':');
    const production = productionJobs.get(id);
    if (!production) return;
    dialogForm('Illustration überarbeiten',
      '<label for="art-instruction">Was soll sich ändern?</label><textarea class="field" id="art-instruction" name="instruction" maxlength="400"></textarea>',
      'Bildvariante erzeugen', async data => {
        await productionAct(production.project_id, 'regenerate-art', { job_id: id, number: Number(number), instruction: data.get('instruction') });
        await poll('production-job', id, true);
      });
    return;
  }
  const job = productionJobs.get(value);
  if (job && action === 'production-approve-art') {
    artReviewDialog(job, imageMedia);
    return;
  }
  if (job && action === 'production-confirm-art') {
    await productionAct(job.project_id, 'approve-art', { job_id: job.id });
    if (details.open) details.close();
    await poll('production-job', value, true);
    return;
  }
  if (job && action === 'production-details') {
    const detail = main.querySelector<HTMLDetailsElement>(`[data-job="${value}"] [data-job-detail="technical-error"]`);
    if (detail) { detail.open = true; detail.querySelector('summary')?.focus(); detail.scrollIntoView({ block: 'nearest' }); }
    return;
  }
  if (job && action === 'production-view-images') {
    imagesDialog(job, imageMedia);
    return;
  }
  if (job && (action === 'production-plan-revise' || action === 'production-plan-accept')) {
    const key = 'production-plan|' + value;
    if (controlBusy.has(key)) return;
    controlBusy.add(key);
    main.querySelectorAll<HTMLButtonElement>(`[data-plan-conflict="${value}"] button`).forEach(b => { b.disabled = true; });
    const note = main.querySelector<HTMLTextAreaElement>(`[data-prod-note="${value}"]`)?.value.trim() ?? '';
    try {
      await productionAct(job.project_id, 'resume', { job_id: value, decision: action === 'production-plan-accept' ? 'accept' : 'revise', note });
      announce(action === 'production-plan-accept' ? 'Der Widerspruch wird übergangen, die Planung wird abgeschlossen.' : 'Die Planung wird mit deinem Hinweis überarbeitet.');
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 409)) throw error;
    } finally {
      controlBusy.delete(key);
      await poll('production-job', value, true);
    }
    return;
  }
  if (job && ['production-pause', 'production-resume', 'production-retry', 'production-cancel'].includes(action)) {
    // One request per job and action: a double click or a second tab click must not queue the step twice.
    const key = action + '|' + value;
    if (controlBusy.has(key)) return;
    controlBusy.add(key);
    main.querySelectorAll<HTMLButtonElement>(`[data-action="${action}"][data-value="${value}"]`).forEach(b => { b.disabled = true; });
    try {
      await productionAct(job.project_id, action.slice('production-'.length), { job_id: value });
    } catch (error) {
      // The job already left that state, for example after a second click: show what the backend now says.
      if (!(error instanceof ApiError && error.status === 409)) throw error;
    } finally {
      controlBusy.delete(key);
      await poll('production-job', value, true);
    }
  }
}

async function handle(action: string, value: string) {
  if (action.startsWith('production-')) { await handleProduction(action, value); return; }
  if (action === 'visual-profile' && validId(value)) { await visualProfileDialog(value); return; }
  if (action === 'write-unwritten' && /^[1-9]\d*$/.test(value)) { await submit('Schreibe Kapitel ' + value, 'story'); return; }
  if (action.startsWith('story-')) { await handleStory(action, value); return; }
  if (action.startsWith('organizer-')) { await organizer.handle(action, value); return; }
  switch (action) {
    case 'new': go('#chat'); break;
    case 'reload-view': await loadRoute(true); break;
    case 'search': case 'settings': case 'archive': case 'trash': go('#' + action); break;
    case 'library': go('#library/docs'); break;
    case 'close-nav': closeNav(); break;
    case 'theme': {
      prefs.theme = prefs.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = prefs.theme;
      if (route.view === 'settings') {
        render();
        main.querySelector<HTMLElement>('[data-action="theme"]')?.focus();
      } else {
        header();
        $('#header-actions button')?.focus();
      }
      break;
    }
    case 'tools': openTools(); break;
    case 'mode':
    case 'suggestion':
      if (details.open) details.close();
      if (value === 'auto' || value === 'chat' || tools.some(t => t.id === value)) selectTool(value as Mode, true);
      break;
    case 'clarify-tool': await submit(clarify, value as Intent); break;
    case 'stop': controller?.abort(); break;
    case 'copy-message': await copyMessage(value, 'text'); break;
    case 'copy-menu': if (clicked) toggleCopyMenu(clicked); break;
    case 'copy-text': case 'copy-markdown': {
      closeCopyMenu(true);
      await copyMessage(value, action === 'copy-text' ? 'text' : 'markdown');
      break;
    }
    case 'copy-code': {
      const code = clicked?.closest('.code-block')?.querySelector('pre')?.textContent;
      if (code) await copyText(code, 'Code in die Zwischenablage kopiert.');
      break;
    }
    case 'regenerate-message': await startRegeneration(value, clicked); break;
    case 'regen-scope': {
      const [id, scopeId] = value.split(':');
      if (regenChoice?.id === id) await runRegeneration(id!, scopeId, regenChoice.info);
      break;
    }
    case 'regen-cancel':
      regenChoice = undefined;
      renderTranscript();
      focusRegen(value);
      announce('Abgebrochen. Nichts wurde geändert.');
      break;
    case 'regen-dismiss': {
      const group = groupOf(messages.find(m => m.id === value) ?? { id: value, role: 'assistant', content: '' });
      regenNotes.delete(group);
      if (regen?.failed) regen = undefined;
      renderTranscript();
      focusRegen(value, true);
      break;
    }
    case 'edit-message': openEdit(value); break;
    case 'edit-cancel': askToLeaveEdit(); break;
    case 'edit-discard': closeEdit(true); break;
    case 'edit-resume':
      if (editing) { editing.confirm = false; editing.want = true; renderTranscript(); }
      break;
    case 'edit-job-choice': jobAnswer?.(value as JobChoice); if (details.open) details.close(); break;
    case 'version-step': {
      if (editing) break;
      const [group, delta] = value.split(':');
      const total = versionsOf(messages, group!).length;
      const next = Math.min(total, Math.max(1, (viewing.get(group!) ?? total) + Number(delta)));
      setView(group!, next === total ? undefined : next);
      renderTranscript();
      const same = main.querySelector<HTMLButtonElement>(`[data-action="version-step"][data-value="${value}"]`);
      (same && !same.disabled ? same : main.querySelector<HTMLElement>(`[data-action="version-step"][data-value^="${group}:"]:not(:disabled)`))?.focus();
      refreshJobs();
      const noun = messages.find(m => m.id === group)?.role === 'assistant' ? 'Version' : 'Fassung';
      announce(`${noun} ${next} von ${total}: ${next < total ? 'frühere' : 'aktuelle'} ${noun}.`);
      break;
    }
    case 'version-latest': {
      if (editing) break;
      setView(value);
      renderTranscript();
      main.querySelector<HTMLElement>(`[data-action="version-step"][data-value="${value}:-1"]`)?.focus();
      refreshJobs();
      announce(messages.find(m => m.id === value)?.role === 'assistant' ? 'Aktuelle Version angezeigt.' : 'Aktuelle Fassung angezeigt.');
      break;
    }
    case 'reuse-message': {
      const message = messages.find(m => m.id === value);
      if (message && !busy) { draft = message.content; render('prompt'); announce('Nachricht in die Eingabe übernommen. Du kannst sie ändern und senden.'); }
      break;
    }
    case 'save-message': {
      const message = messages.find(m => m.id === value);
      if (!message || !session) break;
      const target = await ensureProject('custom', session.title);
      const title = (message.content.match(/^#{1,3}\s+(.{1,160})$/mu)?.[1] ?? message.content.trim().split('\n')[0]!.replace(/[*_`#>]+/g, '').slice(0, 80)) || 'Notiz aus dem Chat';
      const saved = await api.documents({ project_id: target.id, title, kind: 'doc', body: message.content, lang: prefs.lang });
      announce('Antwort als Dokument gespeichert.');
      await openDocument(saved.id);
      break;
    }
    case 'mc-open': case 'mc-cancel': case 'mc-retry': case 'mc-run': case 'mc-reveal': case 'mc-rate': case 'mc-audit': case 'mc-revise':
      void comparisonAction(action, value);
      break;
    case 'models-open': case 'model-default': case 'model-verify': void modelsAction(action, value); break;
    case 'quality-original': case 'quality-diff': void qualityView(action, value); break;
    case 'research-options': toolsOptions('research'); break;
    case 'image-options': toolsOptions('image'); break;
    case 'game-role':
      showDialog('Rolle für die Spielidee', `<div class="dialog-actions">${Object.entries(roles).map(([k, v]) =>
        button('set-role', v, 'game', k === gameRole ? 'button primary' : 'button', k)).join('')}</div>`);
      break;
    case 'set-role':
      if (value in roles) gameRole = value as keyof typeof roles;
      details.close(); render('prompt');
      break;
    case 'contents': await openContents(); break;
    case 'switch-context':
      if (session) {
        const sid = session.id;
        await post('/api/sessions/' + sid + '/context', { context_id: value });
        editor.close();
        keepLocation();
        await refreshChatContext(sid, revision);
        render();
        await openContents();
      }
      break;
    case 'choose-chat-target': {
      const pending = pendingChoice;
      if (!pending) break;
      pendingChoice = undefined;
      if (details.open) details.close();
      mode = pending.mode;
      const group = pending.regenerating && groupOf(pending.regenerating.message);
      const before = group ? versionsOf(messages, group).length : 0;
      const epoch = revision;
      const outcome = await submit(pending.text, undefined, pending.kind === 'context' ? {context_id: value} : {chapter_id: value}, pending.regenerating);
      if (group && pending.regenerating && epoch === revision) finishRegeneration(group, before, outcome, pending.regenerating.plain);
      break;
    }
    case 'open-doc': await openDocument(value); break;
    case 'open-editorial-run': {
      const meta = messages.find(message => message.id === value)?.meta;
      if (validId(meta?.document_id) && validId(meta?.run_id)) {
        if (editor.doc?.id !== meta.document_id) await openDocument(meta.document_id);
        if (editor.doc?.id === meta.document_id) await editor.showEditorial(meta.run_id);
      }
      break;
    }
    case 'replace-draft': {
      const attachment = messages.find(message => message.id === value)?.meta;
      const source = messages.find(message => message.id === attachment?.message_id);
      if (validId(attachment?.document_id) && source?.role === 'assistant') {
        showDialog('Vorschlag übernehmen', '<p>Der Vorschlag ersetzt den Text im Editor. Deine gespeicherte Fassung bleibt bis zum Speichern erhalten.</p>' +
          button('apply-draft', 'Übernehmen', undefined, 'button primary', value));
      }
      break;
    }
    case 'apply-draft': {
      const attachment = messages.find(message => message.id === value)?.meta;
      const source = messages.find(message => message.id === attachment?.message_id);
      if (validId(attachment?.document_id) && source?.role === 'assistant') {
        details.close();
        if (editor.doc?.id !== attachment.document_id) await openDocument(attachment.document_id);
        if (editor.doc?.id === attachment.document_id) editor.applySuggestion(source.content);
        focusEditor();
      }
      break;
    }
    case 'close-editor': closeEditor(); break;
    case 'upload-attachment': if (session) await organizer.upload(await ensureProject('custom', session.title)); break;
    case 'create-document': if (session) { await ensureProject('custom', session.title); createDocument(); } break;
    case 'import-dossier': {
      const docs = (await allDocuments()).filter(d => d.kind === 'dossier');
      if (!docs.length) showDialog('Dossier verwenden', '<p>Starte zuerst eine Recherche im Chat, um ein Dossier zu erstellen.</p>');
      else dialogForm('Dossier verwenden', `<label for="dossier-doc">Dossier</label><select class="field" id="dossier-doc" name="doc">${docs.map(d => option(d.id, d.title)).join('')}</select>`,
        'Weiter', async data => { createDocument(await api.document(String(data.get('doc')))); });
      break;
    }
    case 'project-notes': await projectNotes(); break;
    case 'add-note': addNote(false); break;
    case 'add-voice': addNote(true); break;
    case 'continuity': await checkContinuity(); break;
    case 'decisions': await decisionLog(); break;
    case 'new-decision': await editDecision(); break;
    case 'edit-decision': await editDecision(value); break;
    case 'gdd': {
      const result = await post<{ gdd: string }>('/api/gdd', { project_id: project?.id });
      download('game-design.md', result.gdd);
      break;
    }
    case 'more-images': await loadImages(); break;
    case 'preview-image': await previewImage(value); break;
    case 'save-image': await storeImage(value); break;
    case 'cover-image':
      if (project && safeImageId(value)) {
        await post('/api/projects/' + project.id, { cover: value });
        setStatus('Titelbild gespeichert.');
        announce('Titelbild gespeichert.');
      }
      break;
    case 'insert-image': await insertImage(value); break;
    case 'editor-images': await selectImageForEditor(); break;
    case 'regen': case 'variant': await runAgain(value, action === 'variant'); break;
    case 'job-history': await jobHistory(); break;
    case 'cancel-image':
      if (validId(value)) {
        await post('/api/images/jobs/' + value + '/cancel');
        const parent = [...chatTasks.entries()].find(([, task]) => task.image?.id === value);
        await (parent ? poll('chat-task', parent[0], true) : poll('image', value, true));
        if (details.open) await jobHistory();
      }
      break;
    case 'cancel-research': case 'pause-research': case 'resume-research':
      if (validId(value)) {
        const command = action.split('-')[0];
        await post('/api/research/' + value + '/' + command);
        await poll('research', value, true);
        announce(command === 'pause' ? 'Recherche pausiert.' : command === 'cancel' ? 'Recherche abgebrochen.' : 'Recherche wird fortgesetzt.');
      }
      break;
    case 'attach-image': {
      if (ie.state.options?.available === false) { setStatus(ie.state.options.reason ?? 'Die Bildbearbeitung ist nicht verfügbar.'); break; }
      $<HTMLInputElement>('#image-file', main)?.click();
      break;
    }
    case 'remove-attachment': ie.reset(); renderTray(); announce('Bild entfernt.'); $('#prompt')?.focus(); break;
    case 'edit-mask': await drawMask(false); break;
    case 'edit-mask-clear': ie.state.mask = undefined; renderTray(); announce('Markierung entfernt.'); $('[data-action="edit-mask"]')?.focus(); break;
    case 'edit-advanced': advancedDialog(); break;
    case 'edit-image': await startImageEdit({ atelier_image_id: value }); break;
    case 'edit-from': await startImageEdit({ version_id: value }); break;
    case 'cmp-open': openCompare(value); break;
    case 'cmp-original': openCompare(value, true); break;
    case 'cmp-mode': if (cmpView && (value === 'side' || value === 'slider')) { cmpView.mode = value; renderCompare(`[data-action="cmp-mode"][data-value="${value}"]`); } break;
    case 'cmp-zoom': if (cmpView) { cmpView.zoomed = cmpView.zoomed === value ? '' : value; renderCompare(`[data-action="cmp-zoom"][data-value="${value}"]`); } break;
    case 'cmp-set-left': if (cmpView) { cmpView.left = value; renderCompare('#cmp-left'); } break;
    case 'cmp-set-right': if (cmpView) { cmpView.right = value; renderCompare('#cmp-right'); } break;
    case 'edit-with-mask': {
      // The whole picture was edited for a local instruction: offer the exact way, the same text on the same source with a marked area.
      const list = ie.versions.get(session?.id ?? '') ?? [];
      const version = list.find(item => item.id === value), parent = list.find(item => item.id === version?.parent_id);
      if (!version || !parent) break;
      await startImageEdit({ version_id: parent.id });
      draft = version.instruction;
      const prompt = $<HTMLTextAreaElement>('#prompt', main);
      if (prompt) prompt.value = draft;
      await drawMask(false);
      break;
    }
    case 'retry-edit': await retryEdit(value); break;
    case 'retry-stronger': await retryEdit(value, true); break;
    case 'needs-mask-draw': details.close(); await drawMask(true); break;
    case 'needs-mask-global': {
      const text = needMask?.text;
      needMask = undefined;
      ie.state.scope = 'global';
      details.close();
      if (text) await submitEdit(text);
      break;
    }
    case 'needs-mask-cancel': needMask = undefined; needColor = undefined; details.close(); $('#prompt')?.focus(); break;
    case 'needs-color-apply': {
      const color = $<HTMLInputElement>('#needs-color-input', details)?.value;
      const pending = needColor;
      needColor = undefined;
      if (!color || !pending) break;
      details.close();
      if (pending.retry) { await retryEdit(pending.retry, false, { color }); break; }
      ie.state.advanced = { ...ie.state.advanced, color };
      if (pending.text) await submitEdit(pending.text);
      break;
    }
    case 'edit-other-color': {
      needColor = { retry: value };
      const from = ie.versionOf(session?.id, value)?.params.plan?.local?.color;
      showDialog('Welche Farbe?', needsColorMarkup(undefined, from ?? '#ffcc00'));
      break;
    }
    case 'services': {
      const available = await api.status();
      const upstream = available.upstream as Array<{ service: string; ok: boolean }>;
      const profiles = available.aliases as string[];
      showDialog('Dienste und Schreibprofile', `<ul class="plain-list note-list">${upstream.map(s =>
        `<li>${esc(s.service)} · ${s.ok ? 'Bereit' : 'Nicht erreichbar'}</li>`).join('')}</ul>
        <p>Schreibprofile</p><ul>${profiles.map(p => `<li>${esc(p)}</li>`).join('')}</ul>`);
      break;
    }
    default:
      if (action.startsWith('editor-')) await editor.action(action, value);
  }
}

document.addEventListener('click', event => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button');
  if (!button) return;
  if (button === navToggle) {
    if (mobile.matches) navDialog.showModal();
    else {
      collapsed = !collapsed;
      $('#studio')!.classList.toggle('collapsed', collapsed);
    }
    header();
    return;
  }
  if (button.dataset.orgKindFilter !== undefined) { organizer.filterChanged(button); return; }
  const { action, value } = button.dataset;
  if (!action || pendingButtons.has(button)) return;
  const epoch = revision;
  clicked = button;
  pendingButtons.add(button);
  void handle(action, value ?? '').catch(error => {
    if (epoch !== revision) return;
    const message = describe(error);
    if (details.open) {
      let failure = $('#dialog-status', details);
      if (!failure) {
        failure = document.createElement('p');
        failure.id = 'dialog-status';
        failure.setAttribute('role', 'status');
        $('.dialog-content', details)?.append(failure);
      }
      failure.textContent = message;
    } else setStatus(message);
  }).finally(() => { pendingButtons.delete(button); });
});

main.addEventListener('input', event => {
  const target = event.target as HTMLTextAreaElement;
  if (target.id === 'prompt') draft = target.value;
  if (editing && target.classList?.contains('edit-field')) {
    editing.text = target.value;
    editing.error = '';
    editing.restored = false;
    editing.saved = saveDraft(editing);
    $('.edit-status', main)!.textContent = '';
    growField(target);
    syncEditButton();
  }
  if (organizer.filterChanged(target)) return;
  if (target.id === 'doc-title' || target.id === 'draft') editor.input(target);
});
main.addEventListener('select', event => {
  const field = event.target as HTMLTextAreaElement;
  if (field.id === 'draft') editor.remember(field);
});
main.addEventListener('change', event => {
  const field = event.target as HTMLSelectElement;
  if (field.id === 'edit-preset') { ie.state.preset = field.value; renderTray(); $('#edit-preset')?.focus(); return; }
  if (field.id === 'image-file') {
    const input = field as unknown as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void attachChosen(file);
    return;
  }
  if (field.id === 'chat-activity' && field.value in activities) {
    mode = field.value as Mode;
    if (session) chatModes.set(session.id, mode);
  }
  if (field.id === 'chat-model') { void chooseModel(field.value || null); return; }
  if (field.id === 'response-lang') prefs.lang = field.value === 'en' ? 'en' : 'de';
  if (field instanceof HTMLInputElement && (field.hasAttribute('data-organizer-select') || field.hasAttribute('data-organizer-all'))) organizer.select(field);
  if (field.hasAttribute('data-organizer-sort')) field.form?.requestSubmit();
});
main.addEventListener('keydown', event => {
  const field = event.target as HTMLTextAreaElement;
  if (field.id === 'prompt' && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (field.value.trim() && !busy) field.form?.requestSubmit();
  }
  if (editing && field.classList?.contains('edit-field') && !event.isComposing) {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); askToLeaveEdit(); }
    else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); field.form?.requestSubmit(); }
  }
  if (editing?.confirm && event.key === 'Escape' && (event.target as Element).closest('.edit-confirm')) {
    event.preventDefault();
    editing.confirm = false; editing.want = true;
    renderTranscript();
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && editor.doc) {
    event.preventDefault();
    void editor.action('editor-save', '');
  }
});
main.addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  const values = new FormData(form);
  if (form.hasAttribute('data-organizer-search')) void organizer.search(form).catch(error => setStatus(describe(error)));
  if (form.id === 'composer') void submit(String(values.get('prompt') ?? '').trim()).catch(error => setStatus(describe(error)));
  if (form.hasAttribute('data-message-editor')) void sendEdit();
  if (form.id === 'search-form') void search(String(values.get('q') ?? '')).catch(error => {
    if (form.isConnected) { $('#search-results')!.innerHTML = ''; setStatus(describe(error, 'Die Suche ist gerade nicht erreichbar.')); }
  });
});
document.addEventListener('toggle', event => {
  if (event.target instanceof HTMLDetailsElement && event.target.hasAttribute('data-studio-folder')) organizer.toggle(event.target);
}, true);
navDialog.addEventListener('click', event => {
  if ((event.target as Element).closest('a[href^="#"]')) closeNav();
});

const organizerDragType = 'application/x-studio-entry';
document.addEventListener('dragstart', event => {
  const source = (event.target as Element).closest<HTMLElement>('[data-organizer-drag]');
  if (!source || !event.dataTransfer) return;
  event.dataTransfer.setData(organizerDragType, source.dataset.organizerDrag!);
  event.dataTransfer.effectAllowed = 'move';
});
document.addEventListener('dragover', event => {
  const target = (event.target as Element).closest<HTMLElement>('[data-folder-destination]');
  if (!target || !event.dataTransfer?.types.includes(organizerDragType)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  target.classList.add('organizer-drop-target');
});
document.addEventListener('dragleave', event => {
  const target = (event.target as Element).closest<HTMLElement>('[data-folder-destination]');
  if (target && (!event.relatedTarget || !target.contains(event.relatedTarget as Node))) target.classList.remove('organizer-drop-target');
});
document.addEventListener('drop', event => {
  const target = (event.target as Element).closest<HTMLElement>('[data-folder-destination]');
  const source = event.dataTransfer?.getData(organizerDragType);
  if (!target || !source) return;
  event.preventDefault();
  target.classList.remove('organizer-drop-target');
  void organizer.drop(source, target.dataset.folderDestination ?? '');
});
document.addEventListener('dragend', () => {
  document.querySelectorAll('.organizer-drop-target').forEach(node => node.classList.remove('organizer-drop-target'));
});

navDialog.addEventListener('close', header);
mobile.addEventListener('change', () => { if (!mobile.matches) closeNav(); header(); });
window.addEventListener('hashchange', () => void loadRoute(true));
$('.skip')?.addEventListener('click', event => {
  event.preventDefault();
  main.focus();
});
window.addEventListener('beforeunload', event => {
  if (editor.dirty || (editing && editChanged(editing) && !editing.saved)) event.preventDefault();
});
// ---- pictures dropped or pasted into the composer, and the controls of the comparison ----------------------------------------
const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');
document.addEventListener('dragover', event => {
  if (!hasFiles(event) || !$('#composer', main)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  main.classList.add('drop-active');
});
document.addEventListener('dragleave', event => {
  if (!event.relatedTarget || !main.contains(event.relatedTarget as Node)) main.classList.remove('drop-active');
});
document.addEventListener('drop', event => {
  if (!hasFiles(event) || !$('#composer', main)) return;
  event.preventDefault();
  main.classList.remove('drop-active');
  const files = ie.imageFiles(event.dataTransfer);
  if (!files.length) { ie.state.error = 'Das ist kein Bild. Verwende PNG, JPEG oder WebP.'; renderTray(); return; }
  if (files.length > 1) announce('Nur das erste Bild wird als Vorlage verwendet.');
  void attachChosen(files[0]!);
});
document.addEventListener('paste', event => {
  if (!$('#composer', main) || details.open) return;
  const target = event.target as HTMLElement;
  if (target.closest('input, textarea, select') && target.id !== 'prompt') return;
  if (event.clipboardData?.getData('text/plain')) return;       // text is pasted as text
  const files = ie.imageFiles(event.clipboardData);
  if (!files.length) return;
  event.preventDefault();
  void attachChosen(files[0]!);
});
details.addEventListener('change', event => {
  const field = event.target as HTMLSelectElement;
  if (cmpView && field.dataset?.cmp && (field.dataset.cmp === 'left' || field.dataset.cmp === 'right')) {
    cmpView[field.dataset.cmp] = field.value;
    renderCompare(`#cmp-${field.dataset.cmp}`);
  }
});
details.addEventListener('input', event => {
  const field = event.target as HTMLInputElement;
  if (field.id === 'cmp-range') $<HTMLElement>('#cmp-over', details)!.style.clipPath = `inset(0 ${100 - Number(field.value)}% 0 0)`;
  if (field.id === 'needs-color-input') { const out = $<HTMLOutputElement>('#needs-color-value', details); if (out) out.value = field.value; }
});
details.addEventListener('close', () => { cmpView = undefined; });
// The editing options are read when the composer is first used, not at start-up: an extra request while the lists load only moves their timing.
main.addEventListener('focusin', event => {
  if (ie.state.options || !(event.target as Element).closest?.('#composer')) return;
  void ie.loadOptions().then(options => { if (options?.available === false) $('[data-action="attach-image"]', main)?.remove(); });
});

// The model register is read once at start. Where the composer is already on screen and still empty it gets the model choice afterwards.
void md.loadRegistry().then(() => {
  // Only the choice itself is added: a full redraw here could race the first load of the current view.
  const activity = $('#chat-activity', main);
  if (md.registry.value && activity && !$('#chat-model', main)) activity.insertAdjacentHTML('afterend', pickerMarkup(md.registry.value.models, chosenModel(), md.registry.value.retired));
});
setInterval(refreshJobs, 1800);
setInterval(() => {
  for (const card of main.querySelectorAll<HTMLElement>('[data-kind="production-job"]')) refreshTimes(card, linkFor(card.dataset.job ?? ''));
}, 1000);
window.addEventListener('offline', () => {
  for (const id of productionJobs.keys()) { linkFor(id).failures = 2; markLost(id); }
});
window.addEventListener('online', () => refreshJobs());
errorResolvers.push(code => taskFailure(code));
bindComposerCount();
bindCopyMenu();
taskStore.subscribe(syncRegeneration);
bindLibrary(() => { if (details.open) details.close(); });
taskStore.start();
let markKey = '';
mountTray(() => {
  header();
  const key = JSON.stringify(taskStore.all().filter(task => task.session_id && !['completed', 'partial', 'failed', 'cancelled'].includes(task.status))
    .map(task => [task.session_id, task.status === 'blocked_user' || task.requires_user_action, ['queued', 'paused'].includes(task.status)]));
  if (key !== markKey) { markKey = key; navigation(); }
});
void loadRoute();
void loadNavigation().catch(error => setStatus(describe(error, 'Ordner und Chats konnten gerade nicht geladen werden.')));
