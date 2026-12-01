// Universal task status. One store, one component, used for every long-running job of the studio.
//
// The backend (`GET /api/tasks`, `GET /api/tasks/events`) is the single source of truth. Nothing here estimates
// progress or invents a time: durations are computed from persisted start times and the server clock, a count is
// a count of stored artefacts, and a missing signal is shown as "not recorded". Connection loss is a state of this
// browser tab only and never changes what is shown about the job itself.
import { ApiError, esc, json } from './core';
import { clock, phaseText, span } from './production-monitor';
import { announce, describe } from './studio-ui';

export type TaskStatus = 'queued' | 'waiting_for_resources' | 'starting' | 'running' | 'waiting_for_model' | 'validating' | 'auto_fixing'
  | 'retrying' | 'paused' | 'blocked_user' | 'failed' | 'partial' | 'completed' | 'cancelled';
export type TaskRecord = {
  id: string; type: string; service: string; title: string; status: TaskStatus; raw_state: string;
  step: { id: string | null; number: number | null; started_at: number | null }; next: { id: string; number: number | null } | null;
  progress: { done: number; total: number; unit: string; parts?: Record<string, { done: number; total: number }> } | null;
  created_at: number; started_at: number; updated_at: number; last_saved_at: number; finished_at: number | null;
  last_heartbeat_at: number | null; last_progress_at: number | null; waiting: { reason: string; model?: string | null } | null;
  requires_user_action: boolean; action: string | null; error: { code: string | null; step: string | null; number: number | null } | null;
  retries: { automatic: number; manual: number }; health: { level: string | null; reason: string | null; quiet_for: number | null } | null;
  model: string | null; session_id: string | null; project_id: string | null; document_id: string | null; chat_title?: string | null;
  steps: Array<{ id: string; status: string | null; number?: number }>; facts: Record<string, unknown>;
};
export type Connection = 'live' | 'polling' | 'lost';
type Tone = 'work' | 'ok' | 'warn' | 'bad' | 'pause' | 'neutral';

export const TERMINAL = new Set<string>(['completed', 'partial', 'failed', 'cancelled']);
export const statusInfo: Record<TaskStatus, { label: string; tone: Tone; glyph: string }> = {
  queued: { label: 'Wartet in der Warteschlange', tone: 'pause', glyph: '◌' },
  waiting_for_resources: { label: 'Wartet auf Ressourcen', tone: 'warn', glyph: '◐' },
  starting: { label: 'Wird vorbereitet', tone: 'work', glyph: '◌' },
  running: { label: 'Läuft', tone: 'work', glyph: '●' },
  waiting_for_model: { label: 'Wartet auf Modell', tone: 'work', glyph: '◐' },
  validating: { label: 'Wird überprüft', tone: 'work', glyph: '◎' },
  auto_fixing: { label: 'Wird automatisch korrigiert', tone: 'work', glyph: '✎' },
  retrying: { label: 'Wird erneut versucht', tone: 'warn', glyph: '↻' },
  paused: { label: 'Pausiert', tone: 'pause', glyph: 'II' },
  blocked_user: { label: 'Deine Entscheidung ist nötig', tone: 'warn', glyph: '!' },
  failed: { label: 'Fehlgeschlagen', tone: 'bad', glyph: '✕' },
  partial: { label: 'Teilweise abgeschlossen', tone: 'warn', glyph: '!' },
  completed: { label: 'Abgeschlossen', tone: 'ok', glyph: '✓' },
  cancelled: { label: 'Abgebrochen', tone: 'neutral', glyph: '–' },
};
export const typeLabel: Record<string, string> = { story_production: 'Story-Produktion', story_plan: 'Story-Planung', content: 'Inhaltsauftrag',
  article: 'Artikel', image: 'Bild', research: 'Recherche' };

// ---- text ------------------------------------------------------------------------------------------------------
const contentSteps: Record<string, string> = { project: 'Projekt wird angelegt', writing: 'Text wird geschrieben', document: 'Dokument wird gespeichert',
  review: 'Text wird geprüft', export: 'Exportdatei wird erstellt', image: 'Bild wird erstellt' };
const contentNext: Record<string, string> = { project: 'Projekt anlegen', writing: 'Text schreiben', document: 'Dokument speichern', review: 'Text prüfen',
  export: 'Exportdatei erstellen', image: 'Bild erstellen' };
const imageSteps: Record<string, string> = { queue: 'Wartet in der Bildwarteschlange', resource_wait: 'Wartet auf den Bilddienst',
  submit: 'Wird an den Bilddienst übergeben', model_load: 'Das Bildmodell wird geladen', generate: 'Das Bild wird erzeugt', validate: 'Das Ergebnis wird geprüft' };
const researchSteps: Record<string, string> = { plan: 'Teilfragen werden geplant', search: 'Quellen werden gesucht', read: 'Quellen werden ausgewertet',
  verify: 'Fakten und offene Fragen werden geprüft', synthesize: 'Das Dossier wird geschrieben' };
const researchNext: Record<string, string> = { plan: 'Teilfragen planen', search: 'Weitere Quellen suchen', read: 'Quellen auswerten',
  verify: 'Fakten prüfen', synthesize: 'Dossier schreiben' };
const articleSteps: Record<string, string> = {
  RESEARCH_PLANNING: 'Recherche wird vorbereitet', SOURCE_DISCOVERY: 'Quellen werden gesucht', EVIDENCE_EXTRACTION: 'Originalquellen werden ausgewertet',
  FACT_VERIFICATION: 'Belege werden verglichen', FACT_VERIFICATION_REVIEW: 'Belege werden unabhängig geprüft',
  CORROBORATION_REVIEW: 'Zusätzliche Belegstellen werden geprüft', PRIMARY_SOURCE_REVIEW: 'Originalquellen werden gezielt ausgewertet',
  OUTLINE_SCOPE_CLARIFICATION: 'Offene Anforderungen werden abgeglichen', PRIMARY_SUFFICIENCY_REVIEW: 'Primärquellen werden gezielt nachgeprüft',
  TARGETED_FOLLOWUP_RESEARCH: 'Offene Angaben werden nachrecherchiert', ARTICLE_OUTLINE: 'Der Artikel wird geplant',
  SECTION_WRITING: 'Ein Artikelabschnitt wird geschrieben', HUMAN_WRITING_AUDIT: 'Die Sprache wird geprüft', FACT_RECHECK: 'Fakten werden geprüft',
  AUTO_CORRECTION: 'Belegte Korrekturen werden geprüft', SECTION_IMAGE_GENERATION: 'Eine Abschnittsillustration wird erstellt',
  COVER_GENERATION: 'Das Cover wird erstellt', FINAL_FACT_AUDIT: 'Abschließende Faktenprüfung', ARTICLE_ASSEMBLY: 'Der Artikel wird zusammengestellt',
  EXPORT_VALIDATION: 'Der Export wird validiert', COMPLETED: 'Artikel abgeschlossen',
};
const productionNext: Record<string, string> = { generate: 'Kapitel {n} schreiben', human_audit: 'Human-Writing-Prüfung', story_audit: 'Story-Writing-Prüfung',
  correction: 'Bestätigte Fehler korrigieren', final_check: 'Finale Textprüfung', image: 'Kapitelillustration erstellen', image_check: 'Bilddatei prüfen',
  finish: 'Kapitel abschließen', export: 'Manuskript prüfen und Exportdateien erzeugen' };
const waitReasons: Record<string, string> = {
  worker_busy: 'Der Worker bearbeitet zuerst einen anderen Auftrag.', gpu_occupied: 'Die GPU ist gerade durch ein anderes Modell belegt.',
  gpu_wait_timeout: 'Die GPU wurde innerhalb der Wartezeit nicht frei.', image_service_unreachable: 'Der lokale Bilddienst ist gerade nicht erreichbar.',
  waiting_gpu: 'Der Bilddienst ist belegt. Der Auftrag startet, sobald er frei ist.', queued: 'Der Bildauftrag wartet in der Warteschlange.',
  gpu: 'Es wird auf eine freie GPU gewartet.', model: 'Es wird auf freie Modellressourcen gewartet.',
  prefill: 'Das Modell liest den Kontext ein. Bei langem Kontext dauert das mehrere Minuten.',
  generating: 'Das Modell erzeugt gerade die Antwort.', idle_slot: 'Die Modellanfrage ist offen.', model_request: 'Das Modell verarbeitet die Anfrage.',
  unknown: 'Die Modellanfrage ist offen. Der Modellfortschritt ist nicht einsehbar.',
};
const attentionText: Record<string, string> = {
  decision: 'Ein bestätigter Konflikt lässt sich nicht selbstständig lösen. Bitte entscheide, wie es weitergeht.',
  plan_decision: 'Die Planung enthält einen Widerspruch, den die Prüfung nicht selbst lösen kann. Entscheide, wie es weitergeht.',
  chapter_approval: 'Das Kapitel wartet auf deine Freigabe.', art_review: 'Die Bildserie wartet auf deine Sichtprüfung.',
  plan_review: 'Die gewünschte Planung liegt zur Ansicht bereit.', quality_review: 'Die Qualitätsprüfung benötigt weitere Belege oder einen erneuten Versuch.',
  language_retry: 'Ein bestätigter Sprachfehler lässt sich automatisch korrigieren. Starte die Korrektur.',
};
const unitText: Record<string, [string, string]> = { work_steps: ['Arbeitsschritt', 'Arbeitsschritten'], steps: ['Schritt', 'Schritten'],
  sections: ['Abschnitt', 'Abschnitten'], rounds: ['Recherchrunde', 'Recherchrunden'] };
const finished: Record<string, string> = { story_production: 'Die Produktion ist abgeschlossen.', story_plan: 'Die Planung liegt vor.', content: 'Der Auftrag ist abgeschlossen.',
  article: 'Der Artikel ist abgeschlossen.', image: 'Das Bild ist fertig.', research: 'Das Dossier ist fertig.' };

const sub = (text: string, number: number | null) => text.replace('{n}', String(number ?? ''));

export function stepText(task: TaskRecord): string {
  const id = task.step.id ?? '', n = task.step.number;
  switch (task.status) {
    case 'completed': return finished[task.type] ?? 'Der Auftrag ist abgeschlossen.';
    case 'cancelled': return 'Der Auftrag wurde abgebrochen.';
    case 'partial': return 'Der Auftrag ist nur teilweise abgeschlossen. Mindestens ein Ergebnis fehlt.';
    case 'failed': return failureText(task);
    case 'paused': return task.requires_user_action && attentionText[task.action ?? ''] ? attentionText[task.action!]
      : 'Der Auftrag ist angehalten. Der gespeicherte Stand bleibt erhalten.';
    case 'blocked_user': return attentionText[task.action ?? 'decision'] ?? attentionText.decision;
    default:
  }
  if (task.type === 'story_production' || task.type === 'story_plan') {
    if (task.status === 'waiting_for_resources') return `${n ? `Kapitel ${n}: ` : ''}Das Bild wartet auf einen freien GPU-Slot.`;
    if (task.status === 'queued') return 'Die Produktion wartet auf den Worker.';
    if (task.status === 'starting') return 'Die Produktion wird eingerichtet.';
    return phaseText[id] ? sub(phaseText[id], n) : 'Die Produktion läuft.';
  }
  if (task.type === 'image') return imageSteps[id] ?? (task.status === 'queued' ? imageSteps.queue : 'Der Bildauftrag läuft.');
  if (task.type === 'research') return `Runde ${n ?? 1}: ${researchSteps[id] ?? 'Die Recherche läuft.'}`;
  if (id.startsWith('article:')) return articleSteps[id.slice(8)] ?? 'Der Artikel wird erarbeitet.';
  if (task.status === 'validating' && id === 'writing') return 'Human Writing prüft den Text.';
  if (task.status === 'auto_fixing') return 'Bestätigte Fehler werden automatisch korrigiert.';
  if (task.status === 'waiting_for_model' && id === 'writing') return 'Text wird geschrieben. Das Schreibmodell verarbeitet die Anfrage.';
  if (task.status === 'waiting_for_resources') return 'Das Bild wartet auf den Bilddienst.';
  if (task.status === 'queued') return 'Der Auftrag wartet in der Warteschlange.';
  return contentSteps[id] ?? 'Der Auftrag läuft.';
}

/** Areas with their own error texts (for example the content tasks) register them here. */
export const errorResolvers: Array<(code: string) => string | undefined> = [];

export function failureText(task: TaskRecord): string {
  const code = task.error?.code ?? '';
  const known = code ? errorResolvers.map(resolve => resolve(code)).find(Boolean) || describe(new ApiError(0, code), '') : '';
  const where = task.step.number ? `Kapitel ${task.step.number}: ` : '';
  return `${where}${known || 'Der Schritt konnte nicht abgeschlossen werden.'} Der gespeicherte Stand bleibt erhalten.`;
}

export function nextText(task: TaskRecord): string | null {
  const next = task.next;
  if (!next || TERMINAL.has(task.status) || task.status === 'paused' || task.status === 'blocked_user') return null;
  const n = next.number;
  if (task.type === 'story_production') return sub(productionNext[next.id] ?? '', n || task.step.number) || null;
  if (task.type === 'image') return next.id === 'submit' ? 'An den Bilddienst übergeben' : 'Bildgenerierung starten';
  if (task.type === 'research') return researchNext[next.id] ? researchNext[next.id] + (next.id === 'search' && n ? ` (Runde ${n})` : '') : null;
  return contentNext[next.id] ?? null;
}

export function waitText(task: TaskRecord): string | null {
  if (!task.waiting) return null;
  const base = waitReasons[task.waiting.reason] ?? 'Der Auftrag wartet auf eine Ressource.';
  return task.waiting.model && task.status === 'waiting_for_model' ? `${base} (${task.waiting.model})` : base;
}

export function progressText(task: TaskRecord): string | null {
  const p = task.progress;
  if (!p) return null;
  if (p.unit === 'percent') return `${p.done} % laut Bilddienst`;
  const [one, many] = unitText[p.unit] ?? ['Schritt', 'Schritten'];
  return `${p.done} von ${p.total} ${p.total === 1 ? one : many}`;
}

// ---- time -------------------------------------------------------------------------------------------------------
export const timing = { offset: 0 };            // local clock minus server clock, in seconds
export const serverNow = () => Date.now() / 1000 - timing.offset;
export const runtime = (task: TaskRecord) => Math.max(0, (task.finished_at ?? serverNow()) - task.created_at);

// ---- component --------------------------------------------------------------------------------------------------
const FIELDS = ['elapsed', 'step', 'progress', 'heartbeat', 'saved'] as const;
type Field = typeof FIELDS[number];
function clockText(task: TaskRecord, field: Field): string {
  const now = serverNow();
  const age = (at: number | null) => at ? (now - at < 3 ? 'gerade eben' : `vor ${span(now - at)}`) : 'nicht erfasst';
  switch (field) {
    case 'elapsed': return span(runtime(task));
    case 'step': return task.step.started_at ? span((task.finished_at ?? now) - task.step.started_at) : 'nicht erfasst';
    case 'progress': return age(task.last_progress_at);
    case 'heartbeat': return age(task.last_heartbeat_at);
    case 'saved': return age(task.last_saved_at);
  }
}
const clockNode = (task: TaskRecord, field: Field) => `<time data-task-clock="${task.id}:${field}">${esc(clockText(task, field))}</time>`;

/** What the elapsed time measures: the run of a finished job, the wait of a queued one, the age of one that waits for the user. */
export const timeLabel = (task: TaskRecord) => TERMINAL.has(task.status) ? 'Laufzeit' : task.status === 'queued' ? 'Wartet seit'
  : task.status === 'paused' || task.status === 'blocked_user' ? 'Gestartet vor' : 'Läuft seit';

const openDetails = new Set<string>();
const labelOf = (task: TaskRecord) => task.title || typeLabel[task.type] || 'Auftrag';

export type CardOptions = { connection?: Connection; heading?: boolean; details?: boolean };
export function taskCard(task: TaskRecord, options: CardOptions = {}): string {
  const info = statusInfo[task.status] ?? statusInfo.running;
  const lost = options.connection === 'lost';
  const ended = TERMINAL.has(task.status);
  const bar = progressMarkup(task);
  const wait = waitText(task);
  const next = nextText(task);
  const health = task.health?.level;
  const quiet = health === 'quiet' ? 'Seit längerer Zeit kein neuer Fortschritt bestätigt. Der Prozessstatus wird überprüft.' : health === 'stalled'
    ? 'Der Fortschritt ist ausgeblieben und wurde technisch geprüft.' : health === 'worker_down'
      ? 'Der Worker meldet sich nicht. Nach einem Neustart des Studios setzt der Auftrag an seinem gespeicherten Schritt an.' : '';
  return `<div class="task" data-task="${task.id}" data-status="${task.status}" data-tone="${info.tone}">
    <div class="task-head">
      <p class="status-pill" data-tone="${info.tone}"><span class="glyph" aria-hidden="true">${info.glyph}</span><strong>${esc(info.label)}</strong></p>
      ${lost ? '<p class="status-pill" data-tone="warn"><span class="glyph" aria-hidden="true">⚠</span><strong>Verbindung unterbrochen</strong></p>' : ''}
      <p class="task-time">${timeLabel(task)} ${clockNode(task, 'elapsed')}</p>
    </div>
    ${options.heading ? `<p class="task-title">${esc(labelOf(task))}</p>` : ''}
    <p class="task-now">${esc(stepText(task))}</p>
    ${wait && !ended ? `<p class="task-wait">${esc(wait)}</p>` : ''}
    ${quiet ? `<p class="task-note" data-tone="${health === 'quiet' ? 'warn' : 'bad'}">${esc(quiet)}</p>` : ''}
    ${lost ? '<p class="task-note" data-tone="warn">Das Studio erreicht das Backend gerade nicht. Der Auftrag läuft dort unabhängig vom Browser weiter. Angezeigt wird der letzte bekannte Stand.</p>' : ''}
    ${bar}
    ${next ? `<p class="task-next"><span>Als Nächstes:</span> ${esc(next)}</p>` : ''}
    ${options.details === false ? '' : detailsMarkup(task)}
  </div>`;
}

/** The reduced form for cards that already show their own status: what the studio waits for, and what comes next. */
function nextLine(task: TaskRecord) {
  const wait = waitText(task), next = nextText(task);
  if (TERMINAL.has(task.status) || (!wait && !next)) return '';
  return `<div class="task task-lite" data-task="${task.id}" data-tone="neutral">${wait ? `<p class="task-wait">${esc(wait)}</p>` : ''}
    ${next ? `<p class="task-next"><span>Als Nächstes:</span> ${esc(next)}</p>` : ''}</div>`;
}

function progressMarkup(task: TaskRecord) {
  if (TERMINAL.has(task.status) && task.status !== 'partial') return '';
  const p = task.progress;
  if (p && p.total > 0) {
    const text = progressText(task) ?? '';
    return `<div class="task-progress"><progress max="${p.total}" value="${p.done}" aria-label="${esc(labelOf(task))}: ${esc(text)}"></progress><span class="task-count">${esc(text)}</span></div>`;
  }
  if (task.status === 'paused' || task.status === 'blocked_user' || task.status === 'queued' || task.status === 'partial') return '';
  return '<div class="task-progress"><span class="task-activity" role="progressbar" aria-label="Aktivität, Fortschritt nicht messbar"></span><span class="task-count">Fortschritt nicht messbar</span></div>';
}

function detailsMarkup(task: TaskRecord) {
  const rows: Array<[string, string]> = [['Gestartet', esc(clock(task.created_at))]];
  if (task.step.started_at && !TERMINAL.has(task.status)) rows.push(['Aktueller Schritt seit', clockNode(task, 'step')]);
  if (task.finished_at) rows.push(['Beendet', esc(clock(task.finished_at))]);
  rows.push(['Letzte Speicherung', clockNode(task, 'saved')]);
  if (!TERMINAL.has(task.status)) {
    rows.push(['Letzter Fortschritt', task.last_progress_at ? clockNode(task, 'progress') : 'vom Studio nicht erfasst']);
    rows.push(['Letzter Heartbeat', task.last_heartbeat_at ? clockNode(task, 'heartbeat') : 'vom Studio nicht erfasst']);
  }
  if (task.model) rows.push(['Modell', esc(task.model)]);
  const size = task.facts.size, profile = task.facts.profile;
  if (typeof size === 'string') rows.push(['Format', esc(size.replace('x', ' × '))]);
  if (typeof profile === 'string') rows.push(['Bildstil', esc(profile)]);
  if (typeof task.facts.sources === 'number') rows.push(['Quellen', String(task.facts.sources)]);
  if (task.retries.automatic || task.retries.manual) rows.push(['Wiederholungen', `${task.retries.automatic} automatisch · ${task.retries.manual} manuell`]);
  if (task.error?.code) rows.push(['Fehlercode', `<code>${esc(task.error.code)}</code>`]);
  rows.push(['Auftrags-ID', `<code>${esc(task.id.slice(0, 8))}</code>`]);
  return `<details class="task-details" data-task-detail="${task.id}"${openDetails.has(task.id) ? ' open' : ''}><summary>Zeiten und technische Details</summary>
    <dl class="task-facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl></details>`;
}

// ---- store ------------------------------------------------------------------------------------------------------
const tasks = new Map<string, TaskRecord>();
const listeners = new Set<() => void>();
const waiters = new Map<string, Promise<TaskRecord | undefined>>();
let connection: Connection = 'polling';
let source: EventSource | undefined;
let poller: number | undefined;
let lastLive = 0, failures = 0, digest = '', started = false;
let summaryState = { active: 0, running: 0, waiting: 0, paused: 0, attention: 0, failed: 0 };
let previousAttention = new Set<string>(), seen = new Map<string, TaskStatus>(), primed = false;

export const store = {
  get: (id: string) => tasks.get(id),
  all: () => [...tasks.values()],
  get connection() { return connection; },
  get summary() { return summaryState; },
  subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); },
  forSession: (id: string) => [...tasks.values()].filter(task => task.session_id === id),
  /** Loads one job that is not part of the recent list (an older job shown in the chat history). */
  ensure(id: string) {
    const known = tasks.get(id);
    if (known) return Promise.resolve(known);
    let pending = waiters.get(id);
    if (!pending) {
      pending = json<TaskRecord>('/api/tasks/' + id).then(task => { tasks.set(id, task); emit(true); return task; }).catch(() => undefined)
        .finally(() => waiters.delete(id));
      waiters.set(id, pending);
    }
    return pending;
  },
  refresh,
  start,
};

// What a change of the card layout depends on. Clock-driven values do not count.
const stable = (list: TaskRecord[], mode: Connection) => JSON.stringify([mode, list.map(task => ({ ...task, health: task.health && { ...task.health, quiet_for: null },
  last_heartbeat_at: null, last_progress_at: null, last_saved_at: null }))]);

function emit(force = false) {
  const next = stable([...tasks.values()], connection);
  if (!force && next === digest) return;
  digest = next;
  for (const fn of listeners) fn();
}

function apply(listing: { server_time: number; tasks: TaskRecord[]; summary: typeof summaryState }) {
  timing.offset = Date.now() / 1000 - listing.server_time;
  const incoming = new Map(listing.tasks.map(task => [task.id, task]));
  for (const [id, task] of tasks) if (!incoming.has(id) && TERMINAL.has(task.status)) incoming.set(id, task);   // keep ended jobs we already know
  announceChanges(incoming);
  tasks.clear();
  for (const [id, task] of incoming) tasks.set(id, task);
  summaryState = listing.summary;
  emit();
}

function announceChanges(next: Map<string, TaskRecord>) {
  const attention = new Set([...next.values()].filter(task => task.requires_user_action && !TERMINAL.has(task.status)).map(task => task.id));
  const fresh = [...attention].filter(id => !previousAttention.has(id));
  if (primed && fresh.length) announce(fresh.length === 1 ? `${labelOf(next.get(fresh[0])!)}: ${stepText(next.get(fresh[0])!)}` : `${fresh.length} Aufträge benötigen deine Entscheidung.`);
  for (const task of next.values()) {
    const before = seen.get(task.id);
    if (primed && before && before !== task.status && (task.status === 'failed' || task.status === 'completed' || task.status === 'partial') && !task.requires_user_action) {
      announce(`${labelOf(task)}: ${statusInfo[task.status].label}.`);
    }
  }
  previousAttention = attention;
  seen = new Map([...next.values()].map(task => [task.id, task.status]));
  primed = true;     // the first listing is only recorded: jobs that already exist are not announced
}

async function refresh() {
  try {
    apply(await json('/api/tasks'));
    failures = 0;
    if (connection === 'lost') { connection = source && Date.now() - lastLive < 8000 ? 'live' : 'polling'; emit(true); }
  } catch {
    failures += 1;
    if (failures >= 2 && connection !== 'lost') {
      connection = 'lost';
      announce('Die Verbindung zum Studio ist unterbrochen. Aufträge laufen im Backend weiter.');
      emit(true);
    }
  }
}

function open() {
  if (source || document.hidden) return;
  source = new EventSource('/api/tasks/events');
  source.addEventListener('tasks', event => {
    lastLive = Date.now(); failures = 0;
    if (connection !== 'live') { connection = 'live'; emit(true); }
    apply(JSON.parse((event as MessageEvent).data));
  });
  source.addEventListener('heartbeat', event => {
    lastLive = Date.now(); failures = 0;
    const beat = JSON.parse((event as MessageEvent).data) as { server_time: number; clocks?: Record<string, Partial<TaskRecord>> };
    timing.offset = Date.now() / 1000 - beat.server_time;
    for (const [id, clocks] of Object.entries(beat.clocks ?? {})) { const task = tasks.get(id); if (task) Object.assign(task, clocks); }
    if (connection !== 'live') { connection = 'live'; emit(true); }
  });
  source.onerror = () => { if (connection === 'live') { connection = 'polling'; emit(true); } };
}

function close() { source?.close(); source = undefined; if (connection === 'live') connection = 'polling'; }

function start() {
  if (started) return;
  started = true;
  void refresh();
  open();
  // The stream replaces polling while it delivers. Without a fresh event the tab polls every 6 s.
  poller = window.setInterval(() => { if (!document.hidden && Date.now() - lastLive > 8000) void refresh(); }, 6000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) close();
    else { open(); void refresh(); }
  });
  window.setInterval(tick, 1000);
  document.addEventListener('toggle', event => {
    const detail = event.target as HTMLElement;
    if (detail instanceof HTMLDetailsElement && detail.dataset.taskDetail) {
      if (detail.open) openDetails.add(detail.dataset.taskDetail); else openDetails.delete(detail.dataset.taskDetail);
    }
  }, true);
  new MutationObserver(records => {
    if (records.some(record => [...record.addedNodes].some(node => node instanceof HTMLElement && (node.matches('[data-task-host]') || node.querySelector('[data-task-host]'))))) hydrate();
  }).observe(document.body, { childList: true, subtree: true });
  store.subscribe(hydrate);
  hydrate();
}

// ---- DOM binding ------------------------------------------------------------------------------------------------
/** Placeholder inside any job card. It fills itself from the store and follows its changes. */
export const taskHost = (id: string, variant = 'card') => `<div class="task-host" data-task-host="${id}" data-variant="${variant}"></div>`;

function hydrate() {
  document.querySelectorAll<HTMLElement>('[data-task-host]').forEach(host => {
    const id = host.dataset.taskHost!;
    const task = tasks.get(id);
    if (!task) { void store.ensure(id); return; }
    const html = host.dataset.variant === 'next' ? nextLine(task) : taskCard(task, { connection, heading: host.dataset.variant === 'standalone' });
    const key = stable([task], connection);
    if (host.dataset.key === key && host.firstElementChild) return;
    const focus = host.contains(document.activeElement) ? (document.activeElement as HTMLElement).closest('summary') : null;
    host.innerHTML = html;
    host.dataset.key = key;
    // The card was drawn before the status was known and carries its own old heading. The shared block replaces it.
    if (host.dataset.variant !== 'next') host.parentElement?.querySelectorAll(':scope > .job-title').forEach(node => node.remove());
    if (focus) host.querySelector<HTMLElement>('summary')?.focus({ preventScroll: true });
  });
}

function tick() {
  if (document.hidden) return;
  document.querySelectorAll<HTMLElement>('time[data-task-clock]').forEach(node => {
    const [id, field] = node.dataset.taskClock!.split(':');
    const task = tasks.get(id!);
    if (task) { const text = clockText(task, field as Field); if (node.textContent !== text) node.textContent = text; }
  });
}

// ---- global overview --------------------------------------------------------------------------------------------
export function sessionMark(id: string): string {
  const open = store.forSession(id).filter(task => !TERMINAL.has(task.status));
  if (!open.length) return '';
  const attention = open.some(task => task.requires_user_action);
  const working = open.some(task => !['queued', 'paused', 'blocked_user'].includes(task.status));
  const tone = attention ? 'warn' : working ? 'work' : 'pause';
  const text = attention ? 'Ein Auftrag benötigt deine Entscheidung' : working ? 'Ein Auftrag läuft' : 'Ein Auftrag wartet';
  return `<span class="chat-activity-mark" data-tone="${tone}" role="img" aria-label="${text}"></span>`;
}

export function trayLabel(): { text: string; short: string; tone: Tone } | null {
  const { active, attention, running, waiting, paused } = summaryState;
  if (attention) return { text: attention === 1 ? '1 Auftrag benötigt deine Entscheidung' : `${attention} Aufträge benötigen deine Entscheidung`, short: String(attention), tone: 'warn' };
  if (!active) return null;
  const extra = [waiting ? `${waiting} wartend` : '', paused ? `${paused} pausiert` : ''].filter(Boolean).join(', ');
  if (running) return { text: (running === 1 ? '1 Auftrag läuft' : `${running} Aufträge laufen`) + (extra ? ', ' + extra : ''), short: String(active), tone: 'work' };
  const only = waiting && !paused ? (waiting === 1 ? '1 Auftrag wartet' : `${waiting} Aufträge warten`)
    : !waiting && paused ? (paused === 1 ? '1 Auftrag pausiert' : `${paused} Aufträge pausiert`) : extra;
  return { text: only, short: String(active), tone: 'pause' };
}

function trayItem(task: TaskRecord) {
  const info = statusInfo[task.status];
  const target = task.session_id ? `#chat/${task.session_id}` : '#library';
  return `<li class="tray-item" data-task-id="${task.id}" data-status="${task.status}">
    <a class="tray-link" href="${esc(target)}" data-tray-link><span class="tray-title">${esc(labelOf(task))}</span>
      <span class="tray-meta">${esc(typeLabel[task.type] ?? task.type)}${task.chat_title ? ' · ' + esc(task.chat_title) : ''}</span></a>
    <p class="status-pill" data-tone="${info.tone}"><span class="glyph" aria-hidden="true">${info.glyph}</span><strong>${esc(info.label)}</strong></p>
    <p class="tray-step">${esc(stepText(task))}</p>
    <p class="tray-time">${timeLabel(task)} ${clockNode(task, 'elapsed')}</p></li>`;
}

export function trayMarkup(): string {
  const all = store.all().sort((a, b) => b.created_at - a.created_at);
  const active = all.filter(task => !TERMINAL.has(task.status));
  const attention = active.filter(task => task.requires_user_action);
  const rest = active.filter(task => !task.requires_user_action);
  const recent = all.filter(task => TERMINAL.has(task.status)).slice(0, 8);
  const group = (title: string, list: TaskRecord[]) => list.length
    ? `<section class="tray-group"><h3>${esc(title)}</h3><ul class="plain-list">${list.map(trayItem).join('')}</ul></section>` : '';
  const done = recent.length ? `<details class="tray-group tray-recent"><summary>Kürzlich beendet (${recent.length})</summary><ul class="plain-list">${recent.map(trayItem).join('')}</ul></details>` : '';
  return `${connection === 'lost' ? '<p class="task-note" data-tone="warn">Verbindung unterbrochen. Angezeigt wird der letzte bekannte Stand. Aufträge laufen im Backend weiter.</p>' : ''}
    ${group('Benötigt dich', attention)}${group('Läuft und wartet', rest)}${done}
    ${!active.length && !recent.length ? '<p class="empty-note">Zurzeit laufen keine Aufträge.</p>' : !active.length ? '<p class="empty-note">Zurzeit läuft nichts.</p>' : ''}`;
}

/** The topbar chip and its popover. Rendered into `#header-actions` by the app shell. */
export function trayButton(): string {
  const label = trayLabel();
  if (!label) return '';
  return `<button class="task-chip" type="button" data-tone="${label.tone}" popovertarget="task-tray" aria-label="${esc(label.text)}. Aufgabenübersicht öffnen">
    <span class="task-chip-dot" aria-hidden="true"></span><span class="task-chip-text">${esc(label.text)}</span><span class="task-chip-short" aria-hidden="true">${esc(label.short)}</span></button>`;
}

export function mountTray(renderHeader: () => void) {
  let panel = document.querySelector<HTMLElement>('#task-tray');
  if (!panel) {
    panel = document.createElement('div');
    panel.id = 'task-tray';
    panel.setAttribute('popover', 'auto');
    panel.setAttribute('aria-label', 'Aufträge');
    document.body.append(panel);
  }
  const fill = () => {
    const tray = panel!;
    const keepFocus = tray.contains(document.activeElement) ? (document.activeElement as HTMLElement).closest<HTMLElement>('[data-task-id]')?.dataset.taskId : undefined;
    if (tray.matches(':popover-open')) {
      tray.innerHTML = `<h2>Aufträge</h2>${trayMarkup()}`;
      if (keepFocus) tray.querySelector<HTMLElement>(`[data-task-id="${keepFocus}"] a`)?.focus({ preventScroll: true });
    }
  };
  panel.addEventListener('toggle', event => { if ((event as ToggleEvent).newState === 'open') { panel!.innerHTML = `<h2>Aufträge</h2>${trayMarkup()}`; } });
  panel.addEventListener('click', event => { if ((event.target as HTMLElement).closest('[data-tray-link]')) panel!.hidePopover(); });
  store.subscribe(() => { renderHeader(); fill(); });
}
