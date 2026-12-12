// Markup of the model choice and of the model comparison. No state and no API calls here; models.ts and studio.ts own those.
import { esc } from './core';
import { button } from './studio-ui';
import { DONE, RUN_ACTIVE, type Comparison, type ModelInfo, type Registry, type Run } from './models';

const UNCENSORED: Record<string, string> = {
  publisher_declared: 'vom Herausgeber als uncensored bezeichnet (nicht selbst geprüft)',
  not_verified: 'nicht als uncensored bestätigt; kann ablehnen',
  third_party_described: 'von Dritten als uncensored beschrieben (nicht bestätigt)',
};
const LICENCE: Record<string, string> = {
  declared_apache_2_0: 'Apache-2.0 laut Repository-Angabe (nicht rechtlich geprüft)',
  unclear: 'ungeklärt',
};
const COMMERCIAL: Record<string, string> = { not_approved: 'nicht freigegeben', blocked: 'gesperrt, bis die Lizenz geklärt ist' };
const STATE: Record<string, string> = {
  queued: 'wartet', waiting: 'wartet auf die GPU', loading: 'Modell wird geladen', generating: 'schreibt', completed: 'fertig',
  failed: 'fehlgeschlagen', cancelled: 'abgebrochen', unavailable: 'Modelldatei fehlt', partial: 'teilweise fertig', running: 'läuft', cancelling: 'wird abgebrochen',
};
const FAILURE: Record<string, string> = {
  model_file_missing: 'Die Modelldatei fehlt auf diesem Rechner.',
  model_file_incomplete: 'Die Modelldatei ist unvollständig.',
  model_not_configured: 'Der Router kennt dieses Modell nicht (models.ini).',
  model_retired: 'Dieses Modell ist nicht mehr aktiv. Der Lauf wurde nicht gestartet.',
  model_load_failed: 'Das Modell ließ sich nicht laden.',
  model_unload_failed: 'Das vorige Modell ließ sich nicht entladen. Es wurde deshalb kein zweites geladen.',
  context_mismatch: 'Der Server stellt nicht den vollen Kontext von 262.144 Tokens bereit. Das Modell wurde nicht benutzt; der Kontext wird nie verkleinert.',
  generation_collapse: 'Das Modell ist in eine Wiederholungsschleife geraten und wurde gestoppt. Der Text bis dahin ist als Original gespeichert, wird aber nicht als Ergebnis gewertet. Es gab keinen stillen zweiten Versuch.',
  generation_interrupted: 'Das Modell hat mitten im Text abgebrochen. Ein abgeschnittener Text wird nicht als Ergebnis gespeichert.',
  generation_failed: 'Die Erzeugung ist fehlgeschlagen.',
  empty_output: 'Das Modell hat keinen Text geliefert.',
  resource_wait_timeout: 'Die GPU blieb zu lange belegt.',
};
const CRITERION: Record<string, string> = {
  natural_english_prose: 'Natürliches Englisch', narrative_quality: 'Erzählqualität', plot_structure: 'Handlungsaufbau', character_development: 'Figurenentwicklung',
  dialogue_authenticity: 'Glaubwürdige Dialoge', pacing: 'Tempo', emotional_impact: 'Emotionale Wirkung', continuity: 'Kontinuität',
  worldbuilding_consistency: 'Stimmigkeit der Welt', instruction_following: 'Auftragstreue', avoidance_of_ai_cliches: 'Keine KI-Klischees',
  game_lore: 'Spiel-Lore', character_arcs: 'Figurenbögen', quest_design: 'Quest-Design', branching_narratives: 'Verzweigte Handlung',
  meaningful_player_choices: 'Bedeutsame Entscheidungen', narrative_consequences: 'Folgen der Entscheidungen', npc_dialogue: 'NPC-Dialoge',
  cutscenes: 'Cutscenes', world_rules: 'Weltregeln', plot_continuity: 'Handlungskontinuität',
};
const AUTO: Record<string, string> = {
  words: 'Wörter', repeated_sentence_openers: 'Gleiche Satzanfänge (Anteil)', repeated_four_grams: 'Wiederholte 4-Wort-Folgen (Anteil)',
  dialogue_lines: 'Dialogzeilen', paragraphs: 'Absätze', sentence_length: 'Durchschnittliche Satzlänge (Wörter)',
  human_writing_lint_overall: 'Human-Writing-Linter (100 = nichts aufgefallen)', human_writing_lint_findings: 'Linter-Funde',
};

const mib = (value?: number | null) => value == null ? 'nicht gemessen' : value >= 1024 ? `${(value / 1024).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GiB` : `${value} MiB`;
const num = (value: number | null | undefined, digits = 1) => value == null ? 'nicht gemessen' : value.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits });
const gigabytes = (bytes: number) => (bytes / 1e9).toFixed(1) + ' GB';

/** The model choice of a chat: "Automatisch" keeps the studio's own role models. Models that cannot run are shown, not hidden. */
export function pickerMarkup(models: ModelInfo[], selected: string | null, retired: Registry['retired'] = []) {
  const only = models.length === 1 ? models[0] : undefined;
  if (only) {
    // One active model: the field stays, with nothing to choose. A chat of a retired model says what it used before.
    const earlier = retired?.find(item => item.id === selected);
    const title = earlier ? `Dieser Chat nutzte früher ${earlier.name}. Neue Antworten schreibt ${only.short}.` : 'Das aktive Modell';
    return `<label for="chat-model" class="sr-only">Modell für diesen Chat</label><select id="chat-model" class="field chat-model" title="${esc(title)}">
    <option value="${esc(only.id)}" selected${only.usable ? '' : ' disabled'}>${esc(only.name)}${only.usable ? '' : ' (nicht verfügbar)'}</option></select>`;
  }
  const options = models.map(item => `<option value="${esc(item.id)}"${item.id === selected ? ' selected' : ''}${item.usable ? '' : ' disabled'}>${esc(item.name)}${item.usable ? '' : ' (nicht verfügbar)'}</option>`).join('');
  return `<label for="chat-model" class="sr-only">Modell für diesen Chat</label><select id="chat-model" class="field chat-model" title="Modell für diesen Chat">
    <option value=""${selected ? '' : ' selected'}>Modell: automatisch</option>${options}</select>`;
}

export const stateText = (state: string) => STATE[state] ?? state;
const failure = (code: string | null) => code ? FAILURE[code] ?? 'Dieser Lauf ist fehlgeschlagen.' : '';

/** The card in the chat: what runs now, which texts are done, and the buttons. Names stay hidden in a blind comparison. */
export function comparisonCard(c: Comparison | undefined) {
  if (!c) return '<p>Modellvergleich wird geladen …</p>';
  const finished = c.runs.filter(run => run.state === 'completed').length;
  const active = !DONE.has(c.state);
  const title = c.state === 'completed' ? 'Modellvergleich fertig' : c.state === 'partial' ? 'Modellvergleich teilweise fertig' : c.state === 'failed' ? 'Modellvergleich fehlgeschlagen'
    : c.state === 'cancelled' ? 'Modellvergleich abgebrochen' : c.state === 'cancelling' ? 'Modellvergleich wird abgebrochen' : 'Modellvergleich läuft';
  const items = c.runs.map(run => `<li><span class="mc-name">${run.model?.name ? esc(run.model.name) : 'Text ' + esc(run.label)}</span> <span class="mc-state" data-state="${esc(run.state)}">${esc(stateText(run.state))}</span>${run.error ? ' – ' + esc(failure(run.error)) : ''}</li>`).join('');
  return `<p class="job-title">${title} · ${finished} von ${c.runs.length} Texten</p>
    <ol class="mc-runs">${items}</ol>
    ${active ? `<progress value="${finished}" max="${c.runs.length}" aria-label="Fertige Texte"></progress>
      <p class="muted">Die Modelle laufen nacheinander; vor jedem Wechsel wird das vorige entladen. Solange das läuft, antwortet der Chat nicht.</p>` : ''}
    <p class="editor-actions">${finished ? button('mc-open', 'Ergebnisse ansehen', 'text', 'button', c.id) : ''}
    ${active ? button('mc-cancel', 'Vergleich abbrechen', undefined, 'button quiet', c.id) : ''}
    ${!active && finished < c.runs.length && c.state !== 'cancelled' ? button('mc-retry', 'Fehlgeschlagene wiederholen', undefined, 'button quiet', c.id) : ''}</p>`;
}

function facts(run: Run) {
  const m = run.metrics ?? {};
  const info = run.model;
  const rows: Array<[string, string]> = [];
  if (info) {
    rows.push(['Modell', `${info.name} (${info.repo})`], ['Datei', `${info.file}`], ['Revision', info.revision.slice(0, 12)],
      ['Lizenz', `${LICENCE[info.license.status] ?? info.license.status}; Feinabstimmung: ${info.license.finetune}`],
      ['Kommerzielle Freigabe', COMMERCIAL[info.license.commercial_release] ?? info.license.commercial_release],
      ['Uncensored-Status', UNCENSORED[info.uncensored.status] ?? info.uncensored.status]);
  }
  rows.push(['Kontext', run.config?.n_ctx ? `${run.config.n_ctx.toLocaleString('de-DE')} Tokens${run.config.ok ? ' (bestätigt)' : ' (NICHT der geforderte Wert)'}` : 'nicht gemessen'],
    ['Prompt-Tokens', m.prompt_tokens != null ? String(m.prompt_tokens) : 'nicht gemessen'],
    ['Ausgabe-Tokens', m.completion_tokens != null ? String(m.completion_tokens) : 'nicht gemessen'],
    ['Tokens pro Sekunde', num(m.tokens_per_second)],
    ['Prompt-Verarbeitung', m.prompt_processing_ms != null ? `${num(m.prompt_processing_ms, 0)} ms (${num(m.prompt_tokens_per_second)} Tokens/s)` : 'nicht gemessen'],
    ['Ladezeit', m.load?.load_seconds != null ? `${m.load.load_seconds} s` : 'nicht gemessen'],
    ['Gesamtdauer', m.total_seconds != null ? `${m.total_seconds} s` : 'nicht gemessen'],
    ['Spitze Arbeitsspeicher (llama-server)', mib(m.peak_ram_llama_server_rss_mib)],
    ['Spitze Arbeitsspeicher (System gesamt)', mib(m.peak_system_ram_used_mib)],
    ['Spitze Grafikspeicher (llama-server)', mib(m.peak_vram_llama_server_mib)],
    ['Spitze Grafikspeicher (GPU gesamt)', mib(m.peak_vram_total_mib)]);
  return `<dl class="mc-facts">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
}

function autoScores(run: Run) {
  const entries = Object.entries(run.scores.auto);
  if (!entries.length) return '<p class="muted">Keine automatische Messung.</p>';
  return `<dl class="mc-facts">${entries.map(([key, entry]) => `<dt>${esc(AUTO[key] ?? key)}</dt><dd>${entry.score}${entry.detail && entry.detail !== '{}' ? ' <span class="muted">' + esc(detailOf(entry.detail)) + '</span>' : ''}</dd>`).join('')}</dl>`;
}
function detailOf(raw: string) {
  try { const parsed = JSON.parse(raw) as Record<string, unknown>; return Object.values(parsed).filter(v => typeof v === 'string' || typeof v === 'number').join(' · '); } catch { return raw; }
}

function ratingForm(c: Comparison, run: Run) {
  const rows = c.criteria.map(key => {
    const value = run.scores.human[key]?.score;
    return `<label>${esc(CRITERION[key] ?? key)}<select class="field" data-rating="${esc(key)}"><option value="">nicht bewertet</option>
      ${[1, 2, 3, 4, 5].map(n => `<option value="${n}"${value === n ? ' selected' : ''}>${n}</option>`).join('')}</select></label>`;
  }).join('');
  return `<fieldset class="mc-rate"><legend>Deine Bewertung (1 = schwach, 5 = sehr gut)</legend><div class="mc-rate-grid">${rows}</div>
    <p>${button('mc-rate', 'Bewertung speichern', undefined, 'button', run.id)}</p></fieldset>`;
}

function variants(c: Comparison, run: Run) {
  const list = run.variants.map(v => `<details class="mc-variant"><summary>${v.kind === 'audit' ? 'Human-Writing-Audit' : 'Überarbeitete Fassung'} (getrennt vom Original)</summary>
    <div class="mc-original" tabindex="0">${esc(v.body)}</div></details>`).join('');
  return `${list}<p class="editor-actions">${button('mc-audit', 'Human-Writing-Audit', undefined, 'button quiet', run.id)}
    ${button('mc-revise', 'Überarbeitete Fassung erzeugen', undefined, 'button quiet', run.id)}</p>
    <p class="muted">Das Original dieses Modells bleibt unverändert; Audit und Überarbeitung liegen daneben. Die Überarbeitung nutzt das Human-Writing-Profil und lädt dafür kurz ein anderes Modell.</p>`;
}

/** Table of the measurements of all models; only for a comparison whose names are visible. */
function overview(c: Comparison) {
  if (c.hidden) return '<p class="muted">Die Messwerte und Modellnamen erscheinen, sobald du die Namen aufdeckst.</p>';
  const rows = c.runs.map(run => {
    const m = run.metrics ?? {};
    return `<tr><th scope="row">${esc(run.model?.name ?? run.label)}</th><td>${esc(stateText(run.state))}</td><td>${run.words}</td><td>${num(m.tokens_per_second)}</td>
      <td>${m.prompt_processing_ms != null ? num(m.prompt_processing_ms, 0) : '–'}</td><td>${mib(m.peak_vram_llama_server_mib)}</td><td>${mib(m.peak_ram_llama_server_rss_mib)}</td></tr>`;
  }).join('');
  return `<div class="mc-table-wrap"><table class="mc-table"><caption>Messwerte</caption><thead><tr><th scope="col">Modell</th><th scope="col">Stand</th><th scope="col">Wörter</th>
    <th scope="col">Tokens/s</th><th scope="col">Prompt (ms)</th><th scope="col">VRAM-Spitze</th><th scope="col">RAM-Spitze</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

export function comparisonDialog(c: Comparison, runId: string) {
  const run = c.runs.find(item => item.id === runId) ?? c.runs.find(item => item.state === 'completed') ?? c.runs[0];
  if (!run) return '<div class="mc"><p>Dieser Vergleich enthält keine Texte.</p></div>';
  const switcher = c.runs.map(item => `<button type="button" class="button${item.id === run.id ? '' : ' quiet'}" data-action="mc-run" data-value="${esc(item.id)}" aria-pressed="${item.id === run.id}">${esc(item.model?.name.split(' – ')[0] ?? 'Text ' + item.label)}${c.hidden ? '' : ' · ' + esc(item.label)}</button>`).join('');
  const lead = c.hidden ? `Blindvergleich: Die Texte heißen A bis ${String.fromCharCode(64 + c.runs.length)}. Bewerte zuerst, dann decke die Namen auf.` : '';
  return `<div class="mc" data-comparison="${esc(c.id)}" data-run="${esc(run.id)}">
    ${lead ? `<p class="mc-lead">${esc(lead)}</p>` : ''}
    <details class="mc-brief"><summary>Schreibauftrag, Einstellungen und Kontext</summary>
      <p class="mc-original" tabindex="0">${esc(c.prompt ?? '')}</p>
      <dl class="mc-facts"><dt>Fester Test</dt><dd>${c.test_id ? 'Test ' + esc(c.test_id) + ' (Version ' + esc(c.test_version ?? '') + ')' : 'eigener Auftrag'}</dd>
      <dt>Prüfsumme des Auftrags</dt><dd>${esc((c.prompt_sha256 ?? '').slice(0, 16))}…</dd>
      ${c.hidden ? '' : `<dt>Sampling (für alle gleich)</dt><dd>${esc(Object.entries(c.sampling ?? {}).map(([k, v]) => `${k} ${v}`).join(', '))}</dd>`}
      <dt>Ordnerwissen</dt><dd>${c.context_chars ? c.context_chars + ' Zeichen, für alle Modelle identisch' : 'keines'}</dd>
      <dt>Kontext</dt><dd>262.144 Tokens, höchstens 8.192 Ausgabe-Tokens, ein Slot; wird nie verkleinert</dd></dl></details>
    ${overview(c)}
    <div class="mc-switch" role="group" aria-label="Texte">${switcher}</div>
    <section class="mc-run" aria-label="${esc(run.model?.name ?? 'Text ' + run.label)}">
      <h3>${esc(run.model?.name ?? 'Text ' + run.label)} <span class="mc-state" data-state="${esc(run.state)}">${esc(stateText(run.state))}</span></h3>
      ${run.error ? `<p class="mc-error">${esc(failure(run.error))}</p>` : ''}
      ${run.text ? `<h4>Original (unverändert, ${run.words} Wörter)</h4><div class="mc-original" data-original tabindex="0">${esc(run.text)}</div>` : RUN_ACTIVE.has(run.state) ? '<p>Dieser Text entsteht noch.</p>' : ''}
      ${run.state === 'completed' ? `${ratingForm(c, run)}
        <details><summary>Automatische Messung (beschreibt den Text, bewertet ihn nicht)</summary>${autoScores(run)}</details>
        ${variants(c, run)}` : ''}
      ${c.hidden ? '' : `<details><summary>Technische Angaben</summary>${facts(run)}</details>`}
    </section>
    <p class="editor-actions">${c.blind && !c.revealed && DONE.has(c.state) ? button('mc-reveal', 'Namen aufdecken', undefined, 'button', c.id) : ''}
    ${(c.state === 'partial' || c.state === 'failed') ? button('mc-retry', 'Fehlgeschlagene wiederholen', undefined, 'button quiet', c.id) : ''}</p>
  </div>`;
}

/** The register: what the studio knows about each model and what has been checked. Unchecked or failed things are written out. */
export function modelsDialog(registry: Registry, busy = '') {
  const items = registry.models.map(model => {
    const file = model.file_status;
    const sum = file.checksum;
    const checksum = !file.present ? 'Datei fehlt' : sum?.verified ? 'geprüft, stimmt mit der Veröffentlichung überein' : sum?.match === false ? 'FALSCH: weicht von der Veröffentlichung ab' : 'noch nicht geprüft';
    const router = !model.router.known ? 'Der Router kennt dieses Modell nicht (models.ini laden)' : model.router.context_ok ? 'Preset bekannt, 262.144 Tokens Kontext eingestellt' : 'Preset bekannt, aber der Kontext ist NICHT 262.144';
    const longContext = model.long_context ? model.long_context.summary ?? model.long_context.verdict : 'nicht geprüft';
    const isDefault = registry.default === model.id;
    return `<section class="mm-model" aria-label="${esc(model.name)}">
      <h3>${esc(model.name)} <span class="mc-state" data-state="${model.usable ? 'completed' : 'failed'}">${model.usable ? 'verfügbar' : 'nicht verfügbar'}</span>${isDefault ? ' <span class="mc-state">Standard für neue Chats</span>' : ''}</h3>
      <p>${esc(model.role)}. ${esc(model.strengths)}.</p>
      <dl class="mc-facts">
        <dt>Datei</dt><dd>${esc(model.file)}, ${gigabytes(file.expected_size)}${file.present ? (file.complete ? ', vollständig' : ', UNVOLLSTÄNDIG') : ''}</dd>
        <dt>Prüfsumme (SHA-256)</dt><dd>${esc(checksum)}</dd>
        <dt>Router</dt><dd>${esc(router)}</dd>
        <dt>256K-Nachweis</dt><dd>${esc(longContext)}</dd>
        <dt>Lizenz</dt><dd>${esc(LICENCE[model.license.status] ?? model.license.status)}; Feinabstimmung: ${esc(model.license.finetune)}</dd>
        <dt>Kommerzielle Freigabe</dt><dd>${esc(COMMERCIAL[model.license.commercial_release] ?? model.license.commercial_release)}</dd>
        <dt>Uncensored-Status</dt><dd>${esc(UNCENSORED[model.uncensored.status] ?? model.uncensored.status)}</dd>
        <dt>Quelle</dt><dd>${esc(model.repo)} @ ${esc(model.revision.slice(0, 8))}</dd></dl>
      <p class="editor-actions">${model.usable && !isDefault ? button('model-default', 'Als Standard für neue Chats', undefined, 'button', model.id) : ''}
        ${isDefault ? button('model-default', 'Standard aufheben', undefined, 'button quiet', '') : ''}
        ${file.present ? button('model-verify', busy === model.id ? 'Prüfsumme wird berechnet …' : 'Prüfsumme prüfen', undefined, 'button quiet', model.id) : ''}</p></section>`;
  }).join('');
  return `<div class="mm"><p class="muted">Die Modelle laufen über denselben llama.cpp-Router, immer nur eines im Speicher, mit festem Kontext von 262.144 Tokens. Das Prüfen der Prüfsumme liest alle Modelldateien und dauert ein bis zwei Minuten.</p>
    ${registry.router_reachable ? '' : '<p class="mc-error">Der Router ist gerade nicht erreichbar.</p>'}${items}</div>`;
}
