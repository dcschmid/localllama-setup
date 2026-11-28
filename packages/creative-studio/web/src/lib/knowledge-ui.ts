// Folder knowledge: overview, search, simple adding, editing and the default image style of one folder.
//
// The backend keeps its entries (libexec/creative_studio_knowledge.py). This file only presents them:
// entries grouped by what they are worth (confirmed, reference, idea), proposals first when there are any,
// adding with sensible defaults and the technical choices tucked away under "Weitere Angaben".
import { esc, json, post } from './core';
import { $, announce, describe, details, download, formatDate, showDialog } from './studio-ui';

export type KnowledgeEntry = { id: string; category: string; title: string; content: string; source: string;
  status: string; version: number; folder_name?: string };
export type KnowledgeView = { folder_id: string; chain: { id: string; name: string }[]; entries: KnowledgeEntry[];
  own: KnowledgeEntry[]; inherited: KnowledgeEntry[]; conflicts: [KnowledgeEntry, KnowledgeEntry][];
  suggestions: Array<{ id: string; category: string; title: string; content: string; origin: string }>;
  profile: Record<string, string> | null; hint: { folder_id: string; name: string; count: number } | null };

const path = (id: string) => '/api/folders/' + id + '/knowledge';
export const categoryLabels: Record<string, string> = {
  general: 'Allgemein', fact: 'Fakt', character: 'Figur', place: 'Ort', organization: 'Organisation', rule: 'Regel', event: 'Ereignis',
  term: 'Begriff', 'reference-document': 'Referenz', 'image-reference': 'Bildreferenz', 'visual-style': 'Bildstil', idea: 'Idee',
};
const statusInfo: Record<string, { label: string; glyph: string; tone: string; hint: string }> = {
  confirmed: { label: 'Bestätigt', glyph: '✓', tone: 'ok', hint: 'Gilt als gesicherter Kanon.' },
  reference: { label: 'Referenz', glyph: '◌', tone: 'pause', hint: 'Wird genutzt, aber nicht als gesichert behandelt.' },
  idea: { label: 'Idee', glyph: '✎', tone: 'work', hint: 'Kreative Idee ohne Anspruch auf Gültigkeit.' },
  unresolved: { label: 'Ungeklärt', glyph: '!', tone: 'warn', hint: 'Widerspruch oder offene Frage.' },
};
/** Image styles of the backend (creative_studio_visual.TEMPLATES) that make sense as a folder default. tests/creative-studio-knowledge-ui.py keeps the list inside the backend set. */
export const styleTemplates: Array<[string, string]> = [
  ['anima-aesthetic', 'Anima Aesthetic'], ['painterly-storybook', 'Painterly Storybook'], ['graphic-novel', 'Graphic Novel'],
  ['soft-cinematic-anime', 'Soft Cinematic Anime'], ['low-poly-concept-art', 'Low-Poly Concept Art'], ['high-poly-stylized', 'High-Poly Stylized'],
  ['riff-racers-low-poly', 'Riff Racers – Game Art · Low-Poly'], ['riff-racers-high-poly', 'Riff Racers – Game Art · High-Poly'],
];
const ratios = ['16:9', '1:1', '4:3', '3:4', '9:16', '3:2', '2:3'];
const VISUAL = 'visual-profile';
const MAX_TEXT = 20000;

const option = (value: string, label: string, selected = false) => `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
const pill = (status: string) => {
  const info = statusInfo[status] ?? { label: status, glyph: '•', tone: 'neutral', hint: '' };
  return `<span class="status-pill" data-tone="${info.tone}" title="${esc(info.hint)}"><span class="glyph" aria-hidden="true">${info.glyph}</span><strong>${esc(info.label)}</strong></span>`;
};

function entryRow(item: KnowledgeEntry, own: boolean, showStatus: boolean) {
  const long = item.content.length > 200;
  const meta = [item.source ? 'Quelle: ' + esc(item.source) : '', item.version > 1 ? 'Version ' + item.version : '', item.folder_name ? 'aus „' + esc(item.folder_name) + '“' : '']
    .filter(Boolean).join(' · ');
  return `<li class="kn-entry" data-kn-entry="${esc(item.id)}" data-status="${esc(item.status)}" data-kn-text="${esc((item.title + ' ' + item.content + ' ' + item.source + ' ' + (categoryLabels[item.category] ?? item.category)).toLowerCase())}">
    <div class="kn-entry-head"><strong class="kn-title">${esc(item.title)}</strong>
      <span class="kn-category">${esc(categoryLabels[item.category] ?? item.category)}</span>${showStatus ? pill(item.status) : ''}</div>
    <p class="kn-content" id="kn-c-${esc(item.id)}"${long ? ' data-clamped="true"' : ''}>${esc(item.content)}</p>
    ${long ? `<button class="kn-expand" type="button" data-kn="expand" aria-expanded="false" aria-controls="kn-c-${esc(item.id)}">Mehr anzeigen<span class="sr-only"> zu ${esc(item.title)}</span></button>` : ''}
    <div class="kn-foot">${meta ? `<p class="kn-meta">${meta}</p>` : '<span></span>'}
    ${own ? `<div class="kn-actions">
      <button class="button quiet" type="button" data-kn="edit" data-id="${esc(item.id)}" aria-label="${esc(item.title)} bearbeiten">Bearbeiten</button>
      ${item.status !== 'confirmed' ? `<button class="button quiet" type="button" data-kn="confirm" data-id="${esc(item.id)}" aria-label="${esc(item.title)} bestätigen">Bestätigen</button>` : ''}
      <button class="button quiet" type="button" data-kn="versions" data-id="${esc(item.id)}" aria-label="Versionen von ${esc(item.title)}">Versionen</button>
      <button class="button quiet" type="button" data-kn="delete" data-id="${esc(item.id)}" aria-label="${esc(item.title)} löschen">Löschen</button></div>` : ''}</div></li>`;
}

function group(title: string, hint: string, items: KnowledgeEntry[], own: boolean, empty = '', showStatus = false) {
  if (!items.length && !empty) return '';
  return `<section class="kn-group" aria-labelledby="kn-g-${esc(title)}"><h3 id="kn-g-${esc(title)}">${esc(title)} <span class="kn-count">${items.length}</span></h3>
    <p class="kn-hint">${esc(hint)}</p>
    <ul class="plain-list kn-list">${items.map(item => entryRow(item, own, showStatus)).join('') || `<li class="kn-empty">${esc(empty)}</li>`}</ul></section>`;
}

function suggestionBlock(view: KnowledgeView) {
  if (!view.suggestions.length) return '';
  return `<section class="kn-suggestions" aria-labelledby="kn-suggest"><h3 id="kn-suggest">${view.suggestions.length === 1 ? '1 Vorschlag wartet' : view.suggestions.length + ' Vorschläge warten'} auf deine Prüfung</h3>
    <p class="kn-hint">Das Studio hat diese Angaben aus Aufträgen abgeleitet. Sie gelten erst als Wissen, wenn du sie übernimmst.</p>
    <ul class="plain-list kn-list">${view.suggestions.map(item => `<li class="kn-entry" data-kn-suggestion="${esc(item.id)}">
      <div class="kn-entry-head"><strong class="kn-title">${esc(item.title)}</strong><span class="kn-category">${esc(categoryLabels[item.category] ?? item.category)}</span></div>
      <p class="kn-content">${esc(item.content)}</p>${item.origin ? `<p class="kn-meta">Herkunft: ${esc(item.origin)}</p>` : ''}
      <div class="kn-actions"><button class="button primary" type="button" data-kn="accept" data-id="${esc(item.id)}" aria-label="${esc(item.title)} als bestätigtes Wissen übernehmen">Übernehmen</button>
        <button class="button quiet" type="button" data-kn="keep" data-id="${esc(item.id)}" aria-label="${esc(item.title)} als Referenz behalten">Als Referenz behalten</button>
        <button class="button quiet" type="button" data-kn="reject" data-id="${esc(item.id)}" aria-label="${esc(item.title)} verwerfen">Verwerfen</button></div></li>`).join('')}</ul></section>`;
}

function addForm() {
  return `<section class="kn-add" id="kn-add" hidden aria-labelledby="kn-add-title"><h3 id="kn-add-title">Wissen hinzufügen</h3>
    <fieldset class="kn-kind"><legend class="sr-only">Art des Eintrags</legend>
      <label><input type="radio" name="kn-kind" value="text" checked> Text</label>
      <label><input type="radio" name="kn-kind" value="file"> Datei</label>
      <label><input type="radio" name="kn-kind" value="reference"> Referenz</label></fieldset>
    <form data-kn-form="add" data-kn-mode="text">
      <div data-kn-panel="text"><label for="kn-content">Was soll das Studio wissen?</label>
        <textarea class="field" id="kn-content" name="content" rows="4" maxlength="${MAX_TEXT}" required placeholder="z. B. Mika Blaze fährt den roten Kart mit der Nummer 7."></textarea></div>
      <div data-kn-panel="file" hidden><label for="kn-file">Textdatei (.txt oder .md, höchstens ${MAX_TEXT.toLocaleString('de')} Zeichen)</label>
        <input class="field" id="kn-file" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown">
        <p class="kn-hint">Dateien werden als Referenz gespeichert. Du bestätigst sie danach selbst.</p></div>
      <div data-kn-panel="reference" hidden><label for="kn-ref-title">Titel der Referenz</label><input class="field" id="kn-ref-title" name="ref_title" maxlength="200">
        <label for="kn-ref-source">Quelle (Adresse oder Beschreibung)</label><input class="field" id="kn-ref-source" name="ref_source" maxlength="300">
        <label for="kn-ref-note">Notiz</label><textarea class="field" id="kn-ref-note" name="ref_note" rows="3" maxlength="${MAX_TEXT}"></textarea></div>
      <details class="kn-options"><summary>Weitere Angaben</summary>
        <div class="kn-grid"><label class="kn-span">Titel<input class="field" name="title" maxlength="200" placeholder="Wird aus dem Text abgeleitet, wenn du nichts eingibst"></label>
          <label>Kategorie<select class="field" name="category">${Object.entries(categoryLabels).map(([id, label]) => option(id, label, id === 'general')).join('')}</select></label>
          <label>Status<select class="field" name="status">${option('confirmed', 'Bestätigt', true)}${option('reference', 'Referenz')}${option('idea', 'Idee')}${option('unresolved', 'Ungeklärt')}</select></label>
          <label>Quelle<input class="field" name="source" maxlength="300"></label></div></details>
      <p class="kn-error inline-message" data-tone="bad" role="alert" hidden></p>
      <div class="kn-actions"><button class="button primary" type="submit">Hinzufügen</button><button class="button quiet" type="button" data-kn="cancel-add">Abbrechen</button></div></form></section>`;
}

function profileForm(view: KnowledgeView) {
  const profile = view.profile ?? {};
  const known = styleTemplates.some(([id]) => id === profile.template);
  return `<section class="kn-profile" aria-labelledby="kn-profile-title"><h3 id="kn-profile-title">Standard-Bildstil für diesen Ordner</h3>
    <p class="kn-hint">Neue Geschichten und Bilder in diesem Ordner starten mit diesem Stil. Einzelne Chats und Geschichten können ihn überschreiben.</p>
    <form data-kn-form="profile"><div class="kn-grid">
      <label>Stil<select class="field" name="template">${option('', 'Kein Standard', !profile.template)}${styleTemplates.map(([id, label]) => option(id, label, id === profile.template)).join('')}${
        profile.template && !known ? option(profile.template, 'Eigene Vorlage: ' + profile.template, true) : ''}</select></label>
      <label>Format<select class="field" name="ratio">${ratios.map(r => option(r, r === '16:9' ? '16:9 (Standard)' : r, (profile.ratio || '16:9') === r)).join('')}</select></label></div>
      <details class="kn-options"><summary>Erweitert</summary><div class="kn-grid">
        <label>Eigene Stilvorgabe<input class="field" name="style" maxlength="400" value="${esc(profile.style ?? '')}"></label>
        <label>Farbpalette<input class="field" name="palette" maxlength="400" value="${esc(profile.palette ?? '')}"></label></div></details>
      <div class="kn-actions"><button class="button" type="submit">Bildstil speichern</button></div></form></section>`;
}

export function knowledgeMarkup(view: KnowledgeView) {
  const own = view.own.filter(item => item.category !== VISUAL);
  const inherited = view.inherited.filter(item => item.category !== VISUAL);
  const confirmed = own.filter(item => item.status === 'confirmed');
  const reference = own.filter(item => item.status === 'reference');
  const rest = own.filter(item => item.status === 'idea' || item.status === 'unresolved');
  const counts = [confirmed.length ? `${confirmed.length} bestätigt` : '', reference.length ? `${reference.length} Referenz${reference.length === 1 ? '' : 'en'}` : '',
    rest.length ? `${rest.length} Idee/Ungeklärt` : ''].filter(Boolean).join(' · ');
  const total = own.length + inherited.length;
  return `<div class="knowledge-panel kn" data-folder="${esc(view.folder_id)}">
    <header class="kn-summary"><p><strong>${total ? `${total} Einträge` : 'Noch kein Wissen hinterlegt'}</strong>${own.length ? ` · ${counts}` : ''}${inherited.length ? ` · ${inherited.length} geerbt` : ''}</p>
      <p class="kn-hint">${total ? 'Chats in diesem Ordner nutzen bestätigtes Wissen und Referenzen automatisch.' : 'Ein Ordner ohne Wissen funktioniert wie bisher. Füge Wissen hinzu, sobald du es brauchst.'}</p></header>
    ${view.conflicts.length ? `<p class="inline-message" data-tone="warn">${view.conflicts.length} Widerspruch${view.conflicts.length === 1 ? '' : 'e'} zwischen diesem Ordner und einem Unterordner. Beide Fassungen bleiben erhalten und gelten als ungeklärt.</p>` : ''}
    ${suggestionBlock(view)}
    <div class="kn-toolbar" role="search"><div class="kn-search"><label for="kn-q" class="sr-only">Wissen durchsuchen</label>
      <input class="field" id="kn-q" type="search" placeholder="Wissen durchsuchen" autocomplete="off">
      <label for="kn-filter" class="sr-only">Nach Status filtern</label>
      <select class="field" id="kn-filter">${option('', 'Alle Status')}${Object.entries(statusInfo).map(([id, info]) => option(id, info.label)).join('')}</select></div>
      <button class="button primary" type="button" data-kn="open-add" aria-expanded="false" aria-controls="kn-add">Wissen hinzufügen</button></div>
    <p class="sr-only" id="kn-result" role="status"></p>
    ${addForm()}
    <div class="kn-lists" id="kn-lists">
      ${group('Bestätigt', 'Gesicherter Kanon. Das Studio darf sich darauf stützen.', confirmed, true, own.length ? '' : 'Noch nichts bestätigt.')}
      ${group('Referenzen', 'Nützliche Angaben, die noch nicht als gesichert gelten.', reference, true)}
      ${group('Ideen und Ungeklärtes', 'Kreative Einfälle und offene Fragen.', rest, true, '', true)}
      ${inherited.length ? `<details class="kn-inherited"><summary>Geerbt aus übergeordneten Ordnern (${inherited.length})</summary>${group('Geerbt', 'Wird in diesem Ordner nur gelesen. Bearbeite es im übergeordneten Ordner.', inherited, false, '', true)}</details>` : ''}
      <p class="kn-none" hidden>Kein Eintrag passt zur Suche.</p></div>
    ${profileForm(view)}
    <div class="kn-actions kn-export"><button class="button quiet" type="button" data-kn="export-markdown">Als Markdown exportieren</button>
      <button class="button quiet" type="button" data-kn="export-json">Als JSON exportieren</button></div></div>`;
}

const deriveTitle = (text: string) => (text.split('\n').find(line => line.trim()) ?? '').trim().replace(/^[#>*\-\s]+/, '').slice(0, 80) || 'Eintrag';

export async function openKnowledge(folder: { id: string; name: string }) {
  let view = await json<KnowledgeView>(path(folder.id));
  const mount = () => {
    showDialog('Ordnerwissen · ' + folder.name, knowledgeMarkup(view), true);
    bind();
  };
  const panel = () => $('.knowledge-panel', details)!;
  const fail = (error: unknown, scope: ParentNode = panel()) => {
    const text = describe(error, 'Die Aktion ist fehlgeschlagen. Bitte versuche es erneut.');
    const target = $('.kn-error', scope) as HTMLElement | null;
    if (target) { target.textContent = text; target.hidden = false; } else announce(text);
  };
  /** Reload the entries and redraw in place. The dialog keeps its scroll position and the filter. */
  const reload = async (focus?: string, message?: string) => {
    view = await json<KnowledgeView>(path(folder.id));
    const scroll = details.scrollTop, query = ($('#kn-q', details) as HTMLInputElement | null)?.value ?? '', filter = ($('#kn-filter', details) as HTMLSelectElement | null)?.value ?? '';
    panel().outerHTML = knowledgeMarkup(view);
    bind();
    ($('#kn-q', details) as HTMLInputElement).value = query; ($('#kn-filter', details) as HTMLSelectElement).value = filter;
    applyFilter(false);
    details.scrollTop = scroll;
    if (focus) ($(focus, details) as HTMLElement | null)?.focus({ preventScroll: true });
    if (message) announce(message);
  };
  const applyFilter = (speak = true) => {
    const q = (($('#kn-q', details) as HTMLInputElement).value || '').trim().toLowerCase();
    const status = ($('#kn-filter', details) as HTMLSelectElement).value;
    let shown = 0;
    details.querySelectorAll<HTMLElement>('.kn-lists [data-kn-entry]').forEach(row => {
      const match = (!q || (row.dataset.knText ?? '').includes(q)) && (!status || row.dataset.status === status);
      row.hidden = !match;
      if (match) shown += 1;
    });
    details.querySelectorAll<HTMLElement>('.kn-group').forEach(section => { section.hidden = !section.querySelector('[data-kn-entry]:not([hidden])') && !!(q || status); });
    ($('.kn-none', details) as HTMLElement).hidden = shown > 0 || !(q || status);
    if (speak) ($('#kn-result', details) as HTMLElement).textContent = q || status ? (shown === 1 ? '1 Eintrag gefunden.' : `${shown} Einträge gefunden.`) : '';
  };
  const editForm = (item: KnowledgeEntry) => `<form class="kn-edit" data-kn-form="update" data-id="${esc(item.id)}" data-version="${item.version}">
    <label>Titel<input class="field" name="title" maxlength="200" value="${esc(item.title)}" required></label>
    <label>Inhalt<textarea class="field" name="content" rows="4" maxlength="${MAX_TEXT}" required>${esc(item.content)}</textarea></label>
    <div class="kn-grid"><label>Kategorie<select class="field" name="category">${Object.entries(categoryLabels).map(([id, label]) => option(id, label, id === item.category)).join('')}</select></label>
      <label>Status<select class="field" name="status">${Object.entries(statusInfo).map(([id, info]) => option(id, info.label, id === item.status)).join('')}</select></label>
      <label>Quelle<input class="field" name="source" maxlength="300" value="${esc(item.source)}"></label></div>
    <p class="kn-error inline-message" data-tone="bad" role="alert" hidden></p>
    <div class="kn-actions"><button class="button primary" type="submit">Änderung speichern</button><button class="button quiet" type="button" data-kn="cancel-edit" data-id="${esc(item.id)}">Abbrechen</button></div></form>`;

  function bind() {
    const root = panel();
    const q = $('#kn-q', root) as HTMLInputElement, filter = $('#kn-filter', root) as HTMLSelectElement;
    q.addEventListener('input', () => applyFilter());
    filter.addEventListener('change', () => applyFilter());
    root.querySelectorAll<HTMLInputElement>('input[name="kn-kind"]').forEach(radio => radio.addEventListener('change', () => {
      const form = $('form[data-kn-form="add"]', root) as HTMLFormElement;
      form.dataset.knMode = radio.value;
      form.querySelectorAll<HTMLElement>('[data-kn-panel]').forEach(part => { part.hidden = part.dataset.knPanel !== radio.value; });
      ($('#kn-content', root) as HTMLTextAreaElement).required = radio.value === 'text';
    }));
    // Delegated: the edit form is created later, inside an entry.
    root.addEventListener('submit', async event => {
      const form = (event.target as HTMLElement).closest<HTMLFormElement>('form[data-kn-form]');
      if (!form) return;
      event.preventDefault();
      const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      const values = Object.fromEntries(new FormData(form)) as Record<string, string>;
      const error = $('.kn-error', form) as HTMLElement | null;
      if (error) error.hidden = true;
      submit.disabled = true;
      try {
        const kind = form.dataset.knForm;
        if (kind === 'profile') {
          await post(path(folder.id), { action: 'profile', profile: { template: values.template ?? '', ratio: values.ratio ?? '16:9', style: values.style ?? '', palette: values.palette ?? '' } });
          await reload('[data-kn-form="profile"] select', 'Bildstil gespeichert.');
        } else if (kind === 'update') {
          await post(path(folder.id), { action: 'update', entry_id: form.dataset.id, version: Number(form.dataset.version), ...values });
          await reload(`[data-kn-entry="${form.dataset.id}"] [data-kn="edit"]`, 'Eintrag gespeichert.');
        } else {
          const mode = form.dataset.knMode;
          if (mode === 'file') {
            const file = ($('#kn-file', form) as HTMLInputElement).files?.[0];
            if (!file) throw Object.assign(new Error('file'), { message: 'file' });
            const text = await file.text();
            if (text.length > MAX_TEXT) { (error as HTMLElement).textContent = `Die Datei ist zu lang. Erlaubt sind ${MAX_TEXT.toLocaleString('de')} Zeichen, die Datei hat ${text.length.toLocaleString('de')}.`; (error as HTMLElement).hidden = false; return; }
            await post(path(folder.id), { action: 'import', title: file.name.slice(0, 200), content: text, source: file.name });
          } else if (mode === 'reference') {
            const note = values.ref_note?.trim() ?? '', title = values.ref_title?.trim() ?? '';
            if (!title && !note) { (error as HTMLElement).textContent = 'Gib einen Titel oder eine Notiz für die Referenz ein.'; (error as HTMLElement).hidden = false; return; }
            await post(path(folder.id), { action: 'add', category: 'reference-document', status: 'reference', title: title || deriveTitle(note), content: note || title, source: values.ref_source ?? '' });
          } else {
            await post(path(folder.id), { action: 'add', category: values.category || 'general', status: values.status || 'confirmed',
              title: values.title?.trim() || deriveTitle(values.content ?? ''), content: values.content, source: values.source ?? '' });
          }
          await reload('[data-kn="open-add"]', 'Wissen hinzugefügt.');
        }
      } catch (caught) {
        if (error && !(caught instanceof Error && caught.message === 'file')) fail(caught, form);
        else if (error) { error.textContent = 'Wähle zuerst eine Datei aus.'; error.hidden = false; }
      } finally { submit.disabled = false; }
    });
    root.addEventListener('click', async event => {
      const target = (event.target as HTMLElement).closest<HTMLElement>('[data-kn]');
      if (!target) return;
      const action = target.dataset.kn!, id = target.dataset.id ?? '';
      const row = target.closest<HTMLElement>('[data-kn-entry], [data-kn-suggestion]');
      try {
        if (action === 'open-add') {
          const form = $('#kn-add', root) as HTMLElement;
          form.hidden = !form.hidden;
          target.setAttribute('aria-expanded', String(!form.hidden));
          if (!form.hidden) ($('#kn-content', root) as HTMLElement).focus();
        } else if (action === 'expand') {
          const text = $('#' + (target.getAttribute('aria-controls') ?? ''), root);
          const open = target.getAttribute('aria-expanded') !== 'true';
          if (text) text.dataset.clamped = String(!open);
          target.setAttribute('aria-expanded', String(open));
          target.firstChild!.textContent = open ? 'Weniger anzeigen' : 'Mehr anzeigen';
        } else if (action === 'cancel-add') {
          ($('#kn-add', root) as HTMLElement).hidden = true;
          const open = $('[data-kn="open-add"]', root) as HTMLElement;
          open.setAttribute('aria-expanded', 'false'); open.focus();
        } else if (action === 'edit') {
          const item = view.own.find(entry => entry.id === id);
          if (item && row) { row.innerHTML = editForm(item); ($('input[name="title"]', row) as HTMLElement).focus(); }
        } else if (action === 'cancel-edit') {
          await reload(`[data-kn-entry="${id}"] [data-kn="edit"]`);
        } else if (action === 'delete') {
          // Deleting asks once, in place. Nothing is removed by the first click.
          if (target.dataset.confirm !== 'yes') {
            const item = view.own.find(entry => entry.id === id);
            target.dataset.confirm = 'yes';
            target.textContent = 'Endgültig löschen?';
            target.setAttribute('aria-label', `${item?.title ?? 'Eintrag'} endgültig löschen, die Versionen gehen verloren`);
            announce('Zum Löschen noch einmal bestätigen.');
            return;
          }
          await post(path(folder.id), { action: 'delete', entry_id: id });
          await reload('[data-kn="open-add"]', 'Eintrag gelöscht.');
        } else if (action === 'confirm') {
          await post(path(folder.id), { action: 'status', entry_id: id, status: 'confirmed' });
          await reload('[data-kn="open-add"]', 'Eintrag bestätigt.');
        } else if (action === 'accept' || action === 'keep' || action === 'reject') {
          await post(path(folder.id), { action, suggestion_id: id });
          await reload('[data-kn="open-add"]', action === 'reject' ? 'Vorschlag verworfen.' : action === 'accept' ? 'Als bestätigtes Wissen übernommen.' : 'Als Referenz behalten.');
        } else if (action === 'versions') {
          const history = await post<{ versions: Array<{ version: number; title: string; content: string; created: number }> }>(path(folder.id), { action: 'versions', entry_id: id });
          row?.querySelector('.kn-versions')?.remove();
          row?.insertAdjacentHTML('beforeend', `<div class="kn-versions"><h4>Frühere Versionen</h4>${history.versions.length ? `<ul class="plain-list">${history.versions.map(item =>
            `<li><span>Version ${item.version} · ${esc(formatDate(item.created))} · ${esc(item.content.slice(0, 90))}</span>
            <button class="button quiet" type="button" data-kn="restore" data-id="${esc(id)}" data-version="${item.version}">Wiederherstellen</button></li>`).join('')}</ul>` : '<p class="kn-hint">Dieser Eintrag hat noch keine früheren Versionen.</p>'}</div>`);
        } else if (action === 'restore') {
          await post(path(folder.id), { action: 'restore', entry_id: id, version: Number(target.dataset.version) });
          await reload(`[data-kn-entry="${id}"] [data-kn="edit"]`, 'Version wiederhergestellt.');
        } else if (action === 'export-markdown' || action === 'export-json') {
          const format = action === 'export-json' ? 'json' : 'markdown';
          const result = await json<{ content: unknown }>(path(folder.id) + '?format=' + format);
          download('ordnerwissen-' + folder.name + '.' + (format === 'json' ? 'json' : 'md'),
            format === 'json' ? JSON.stringify(result.content, null, 2) : String(result.content), format === 'json' ? 'application/json' : 'text/markdown');
        }
      } catch (error) { announce(describe(error)); }
    });
  }
  mount();
}
