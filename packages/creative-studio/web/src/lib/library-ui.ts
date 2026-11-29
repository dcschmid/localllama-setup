// Library: documents grouped by chat, attachments, the image gallery and the image dialog.
//
// Only presentation. The data comes from the same endpoints as before; the chat of a document is found by the
// project it belongs to, the caption of an image from what the studio stored with it.
import { esc } from './core';
import { icon, type IconName } from './icons';
import { button, formatDate, imageUrl, sourceLink } from './studio-ui';

export type LibDoc = { id: string; title: string; kind: string; status: string; updated: number; version: number; project_id?: string };
export type LibChat = { id: string; title: string };
export type GalleryItem = { id: string; name?: string; alt?: string; folder_id?: string | null; trashed?: boolean; favorite?: boolean; created?: number; seconds?: number;
  license?: string; visual_profile?: { name: string; version: number; ratio: string; model: string; recipe?: string; palette?: string; license?: string; license_url?: string } | null;
  request?: { prompt?: string; model?: string; size?: string; seed?: number; steps?: number; cfg_scale?: number; sampler?: string; negative_prompt?: string; preset?: string; mode?: string } };

const state = { query: '', kind: '' };
export const resetLibraryFilter = () => { state.query = ''; state.kind = ''; };

const kindIcons: Record<string, IconName> = { chapter: 'book', story: 'book', novel: 'book', game: 'game', image: 'picture', research: 'research', dossier: 'research' };
const statusLabels: Record<string, string> = { draft: 'Entwurf', final: 'Final', approved: 'Freigegeben', review: 'In Prüfung', planned: 'Geplant' };
const sizeText = (bytes: number) => bytes < 1024 ? bytes + ' Byte' : bytes < 1048576 ? (bytes / 1024).toFixed(0) + ' KB' : (bytes / 1048576).toFixed(1).replace('.', ',') + ' MB';

// ---- documents --------------------------------------------------------------------------------------------------
const toolbar = (label: string, kinds: Array<[string, string]> = [], count = 0, noun = 'Einträge') => `<div class="lib-toolbar" role="search">
  <label class="sr-only" for="lib-q">${esc(label)}</label>
  <input class="field" id="lib-q" type="search" data-lib-filter="query" placeholder="${esc(label)}" value="${esc(state.query)}" autocomplete="off">
  ${kinds.length ? `<label class="sr-only" for="lib-kind">Nach Art filtern</label><select class="field" id="lib-kind" data-lib-filter="kind">
    <option value="">Alle Arten</option>${kinds.map(([id, name]) => `<option value="${esc(id)}"${id === state.kind ? ' selected' : ''}>${esc(name)}</option>`).join('')}</select>` : ''}
  <p class="lib-count" data-lib-count data-lib-total="${count} ${esc(noun)}">${count} ${esc(noun)}</p></div><p class="sr-only" id="lib-result" role="status"></p>`;

export function docsView(docs: LibDoc[], kindLabel: (kind: string) => string, chatOf: (projectId?: string) => LibChat | undefined,
  menu: (doc: LibDoc) => string, titleOf: (projectId?: string) => string | undefined, compact = false) {
  if (!docs.length) return '<p class="muted">Hier erscheinen die Dokumente aus deinen Chats.</p>';
  if (compact) return `<ul class="plain-list lib-list">${docs.map(doc => `<li class="lib-row"><span class="lib-icon" aria-hidden="true">${icon(kindIcons[doc.kind] ?? 'text')}</span>
    <div class="lib-main"><div draggable="true" data-organizer-drag="document/${esc(doc.id)}">${button('open-doc', doc.title || 'Ohne Titel', undefined, 'lib-title', doc.id)}</div>
      <p class="lib-meta"><span>${esc(kindLabel(doc.kind))}</span><span>${esc(formatDate(doc.updated))}</span>${doc.version > 1 ? `<span>Version ${doc.version}</span>` : ''}
        ${statusLabels[doc.status] ? `<span class="chip">${esc(statusLabels[doc.status]!)}</span>` : ''}</p></div>${menu(doc)}</li>`).join('')}</ul>`;
  const groups = new Map<string, { chat?: LibChat; title: string; docs: LibDoc[]; latest: number }>();
  for (const doc of docs) {
    const chat = chatOf(doc.project_id);
    const key = chat?.id ?? doc.project_id ?? 'none';
    const group = groups.get(key) ?? { chat, title: chat?.title || titleOf(doc.project_id) || 'Ohne Chat', docs: [], latest: 0 };
    group.docs.push(doc);
    group.latest = Math.max(group.latest, doc.updated);
    groups.set(key, group);
  }
  const kinds = [...new Set(docs.map(doc => doc.kind))].map(kind => [kind, kindLabel(kind)] as [string, string]).sort((a, b) => a[1].localeCompare(b[1], 'de'));
  const ordered = [...groups.values()].sort((a, b) => b.latest - a.latest);
  return toolbar('Dokumente durchsuchen', kinds, docs.length, docs.length === 1 ? 'Dokument' : 'Dokumente') + `<div class="lib-groups">${ordered.map((group, index) => `
    <section class="lib-group" aria-labelledby="lib-g${index}"><h2 id="lib-g${index}">${group.chat ? `<a href="#chat/${esc(group.chat.id)}">${esc(group.title)}</a>` : esc(group.title)}
      <span class="lib-count">${group.docs.length}</span></h2>
      <ul class="plain-list lib-list">${group.docs.map(doc => `<li class="lib-row" data-lib-item data-lib-kind="${esc(doc.kind)}" data-lib-text="${esc((doc.title + ' ' + kindLabel(doc.kind) + ' ' + group.title).toLowerCase())}">
        <span class="lib-icon" aria-hidden="true">${icon(kindIcons[doc.kind] ?? 'text')}</span>
        <div class="lib-main"><div draggable="true" data-organizer-drag="document/${esc(doc.id)}">${button('open-doc', doc.title || 'Ohne Titel', undefined, 'lib-title', doc.id)}</div>
          <p class="lib-meta"><span>${esc(kindLabel(doc.kind))}</span><span>${esc(formatDate(doc.updated))}</span>${doc.version > 1 ? `<span>Version ${doc.version}</span>` : ''}
            ${statusLabels[doc.status] ? `<span class="chip">${esc(statusLabels[doc.status]!)}</span>` : ''}</p></div>
        ${menu(doc)}</li>`).join('')}</ul></section>`).join('')}<p class="lib-none" hidden>Kein Eintrag passt zur Suche.</p></div>`;
}

export type LibAttachment = { id: string; name: string; size: number; project_id?: string };
export function attachmentsView(items: LibAttachment[], chatOf: (projectId?: string) => LibChat | undefined, menu: (item: LibAttachment) => string, compact = false) {
  if (!items.length) return '<p class="muted">Hier erscheinen die Anhänge aus deinen Chats.</p>';
  return (compact ? '' : toolbar('Anhänge durchsuchen', [], items.length, items.length === 1 ? 'Anhang' : 'Anhänge')) + `<ul class="plain-list lib-list lib-attachments">${items.map(item => {
    const chat = compact ? undefined : chatOf(item.project_id);
    return `<li class="lib-row" data-lib-item data-lib-kind="" data-lib-text="${esc((item.name + ' ' + (chat?.title ?? '')).toLowerCase())}">
      <span class="lib-icon" aria-hidden="true">${icon('paperclip')}</span>
      <div class="lib-main"><div draggable="true" data-organizer-drag="attachment/${esc(item.id)}"><a class="lib-title" href="/api/attachments/${encodeURIComponent(item.id)}">${esc(item.name)}</a></div>
        <p class="lib-meta"><span>${esc(sizeText(item.size))}</span>${chat ? `<span>Chat: <a href="#chat/${esc(chat.id)}">${esc(chat.title)}</a></span>` : ''}</p></div>
      ${menu(item)}</li>`;
  }).join('')}</ul>${compact ? '' : '<p class="lib-none" hidden>Kein Eintrag passt zur Suche.</p>'}`;
}

/** Applies the search and the kind filter to the rows on the page. Called on input and after every redraw. */
export function applyLibraryFilter(root: ParentNode = document, announce = false) {
  const q = state.query.trim().toLowerCase();
  let shown = 0, total = 0;
  root.querySelectorAll<HTMLElement>('[data-lib-item]').forEach(row => {
    total += 1;
    const match = (!q || (row.dataset.libText ?? '').includes(q)) && (!state.kind || row.dataset.libKind === state.kind);
    row.hidden = !match;
    if (match) shown += 1;
  });
  root.querySelectorAll<HTMLElement>('.lib-group').forEach(group => { group.hidden = !group.querySelector('[data-lib-item]:not([hidden])'); });
  const none = root.querySelector<HTMLElement>('.lib-none');
  if (none) none.hidden = shown > 0 || !total;
  const filtered = Boolean(q || state.kind);
  const count = root.querySelector<HTMLElement>('[data-lib-count]');
  if (count && total) count.textContent = filtered ? `${shown} von ${total}` : count.dataset.libTotal ?? count.textContent;
  if (announce) { const live = root.querySelector<HTMLElement>('#lib-result'); if (live) live.textContent = filtered ? (shown === 1 ? '1 Eintrag gefunden.' : `${shown} Einträge gefunden.`) : ''; }
}

export function bindLibrary(close: () => void) {
  document.addEventListener('click', event => { if ((event.target as HTMLElement).closest('[data-close-dialog]')) close(); });
  document.addEventListener('input', event => {
    const target = event.target as HTMLElement;
    const kind = target.dataset?.libFilter;
    if (!kind) return;
    state[kind as 'query' | 'kind'] = (target as HTMLInputElement).value;
    applyLibraryFilter(document, true);
  });
  document.addEventListener('change', event => {
    const target = event.target as HTMLElement;
    if (target.dataset?.libFilter === 'kind') { state.kind = (target as HTMLSelectElement).value; applyLibraryFilter(document, true); }
  });
}

export function thumbGrid(items: Array<{ id: string; caption: string }>) {
  return `<ul class="plain-list gal-grid gal-small">${items.map(item => `<li class="gal-tile"><div class="gal-frame"><button type="button" class="image-button" aria-label="Bild vergrößern: ${esc(item.caption.slice(0, 80))}"
    data-action="preview-image" data-value="${esc(item.id)}"><img src="${imageUrl(item.id)}" alt="${esc(item.caption)}" loading="lazy"></button></div></li>`).join('')}</ul>`;
}

// ---- images -----------------------------------------------------------------------------------------------------
/** The caption of an image: a stored name or description, else the subject of the prompt, else its first words. */
const clip = (text: string, limit: number) => {
  if (text.length <= limit) return text;
  const cut = text.slice(0, limit - 1), space = cut.lastIndexOf(' ');
  return (space > limit * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:]+$/, '') + '…';
};
export function imageCaption(item: GalleryItem, limit = 140): string {
  const direct = (item.name || item.alt || '').replace(/\s+/g, ' ').trim();
  if (direct) return clip(direct, limit);
  const prompt = (item.request?.prompt ?? '').replace(/\s+/g, ' ').trim();
  const subject = /Main subject:\s*(.+?)(?:\.\s+[A-ZÄÖÜ]|\.\.\s|$)/.exec(prompt)?.[1];
  const text = (subject ?? prompt.replace(/^single image,[^.]*?(?:colors|palette|look|style)[.,]\s*/i, '')).trim();
  return clip(text, limit) || 'Generiertes Bild';
}
const sizeLabel = (size?: string) => size ? size.replace('x', ' × ') : '';
const modelLabel = (model?: string) => ({ moss: 'MOSS', anima: 'Anima', 'z-image': 'Z-Image' } as Record<string, string>)[model ?? ''] ?? model ?? '';

export function galleryView(images: GalleryItem[], more: boolean, menu: (item: GalleryItem, caption: string) => string) {
  const tiles = images.map(item => {
    const caption = imageCaption(item);
    const meta = [modelLabel(item.request?.model), sizeLabel(item.request?.size)].filter(Boolean).join(' · ');
    return `<li class="gal-tile" data-lib-item data-lib-kind="" data-lib-text="${esc((caption + ' ' + meta).toLowerCase())}">
      <div class="gal-frame" draggable="true" data-organizer-drag="image/${esc(item.id)}"><button type="button" class="image-button" aria-label="Bild vergrößern: ${esc(caption.slice(0, 80))}" data-action="preview-image" data-value="${esc(item.id)}">
        <img src="${imageUrl(item.id)}" alt="${esc(caption)}" loading="lazy">${item.favorite ? '<span class="gal-fav" aria-label="Favorit" role="img">★</span>' : ''}</button></div>
      <div class="gal-caption"><p class="gal-title">${esc(caption)}</p>${menu(item, caption)}</div>
      ${meta ? `<p class="gal-meta">${esc(meta)}${item.created ? ' · ' + esc(formatDate(item.created)) : ''}</p>` : ''}</li>`;
  }).join('');
  const head = images.length ? toolbar('Bilder durchsuchen', [], images.length, more ? 'Bilder geladen' : images.length === 1 ? 'Bild' : 'Bilder') : '';
  return head + (images.length ? `<ul class="plain-list gal-grid">${tiles}</ul><p class="lib-none" hidden>Unter den geladenen Bildern passt keines zur Suche.${more ? ' Lade weitere Bilder.' : ''}</p>` : '')
    + (more ? button('more-images', 'Weitere Bilder laden', undefined, 'button') :
      images.length ? '' : '<p class="muted">Hier erscheinen deine erzeugten Bilder. Du kannst im Chat mit einem Bildwunsch beginnen.</p>');
}

type DialogContext = { storyProject: boolean; receipt: string; menu: string; chat?: LibChat };
export function imageDialogMarkup(item: GalleryItem, context: DialogContext) {
  const caption = imageCaption(item, 260), request = item.request ?? {};
  const facts: Array<[string, string]> = [];
  if (item.created) facts.push(['Erstellt', new Date(item.created * 1000).toLocaleString('de', { dateStyle: 'medium', timeStyle: 'short' })]);
  if (item.seconds) facts.push(['Dauer', item.seconds < 90 ? Math.round(item.seconds) + ' Sekunden' : Math.round(item.seconds / 60) + ' Minuten']);
  if (request.model) facts.push(['Modell', modelLabel(request.model) + (request.preset && request.preset !== 'none' ? ' · Preset ' + request.preset : '')]);
  if (request.size) facts.push(['Format', sizeLabel(request.size)]);
  if (item.visual_profile) facts.push(['Bildstil', `${item.visual_profile.name} · Version ${item.visual_profile.version}`]);
  const technical = [request.seed != null ? 'Seed ' + request.seed : '', request.steps != null ? request.steps + ' Schritte' : '', request.cfg_scale != null ? 'CFG ' + request.cfg_scale : '', request.sampler ?? ''].filter(Boolean).join(' · ');
  if (technical) facts.push(['Einstellungen', technical]);
  const license = item.visual_profile?.license_url ? sourceLink(item.visual_profile.license_url, item.visual_profile.license || item.license || 'Lizenz') : esc(item.license ?? '');
  if (license) facts.push(['Lizenz', license]);
  const id = item.id;
  return `<div class="imgd"><div class="imgd-view"><img class="large-image" src="${imageUrl(id)}" alt="${esc(caption)}"></div>
    <div class="imgd-side"><h3 class="imgd-title">${esc(caption)}</h3>
      ${item.trashed ? '<p class="inline-message" data-tone="warn">Das Bild liegt im Papierkorb und wird noch verwendet.</p>' : ''}
      <p><a class="button primary" href="${imageUrl(id)}" download="illustration-${esc(id)}.png">Bild herunterladen</a></p>
      ${item.trashed ? '' : `<div class="imgd-actions"><p class="imgd-label" id="imgd-use">Weiterverwenden</p><div class="imgd-group" role="group" aria-labelledby="imgd-use">
        ${button('save-image', 'Zum Chat hinzufügen', undefined, 'button', id)}${button('insert-image', 'In Dokument einfügen', undefined, 'button', id)}
        ${context.storyProject ? button('cover-image', 'Als Titelbild verwenden', undefined, 'button', id) : ''}</div>
        <p class="imgd-label" id="imgd-edit">Bearbeiten</p><div class="imgd-group" role="group" aria-labelledby="imgd-edit">${button('edit-image', 'Bild bearbeiten', 'pencil', 'button', id)}</div>
        <p class="imgd-label" id="imgd-new">Neu erzeugen</p><div class="imgd-group" role="group" aria-labelledby="imgd-new">
        ${button('regen', 'Erneut generieren', undefined, 'button quiet', id)}${button('variant', 'Variante erstellen', undefined, 'button quiet', id)}${context.menu}</div></div>`}
      ${context.chat ? `<p class="imgd-chat">Aus dem Chat <a href="#chat/${esc(context.chat.id)}" data-close-dialog>${esc(context.chat.title)}</a></p>` : ''}
      <dl class="imgd-facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('')}</dl>
      ${context.receipt}
      ${request.prompt ? `<details class="plan-fold"><summary>Prompt</summary><p class="imgd-prompt">${esc(request.prompt)}</p>${request.negative_prompt ? `<p class="imgd-label">Negativ-Prompt</p><p class="imgd-prompt">${esc(request.negative_prompt)}</p>` : ''}</details>` : ''}</div></div>`;
}

// ---- research sources -------------------------------------------------------------------------------------------
export type Source = { url: string; title?: string };
const host = (url: string) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
/** The sources of a research as a readable list: number, title, site and link. Nothing about a source is invented. */
export function sourcesMarkup(sources: Source[], open: string[] = []) {
  const list = sources.length ? `<ol class="src-list">${sources.map((source, index) => {
    const site = /^https?:\/\//i.test(source.url) ? host(source.url) : '';
    return `<li class="src-item"><span class="src-no" aria-hidden="true">${index + 1}</span><div><p class="src-title">${sourceLink(source.url, source.title || site || source.url)}</p>
      ${site ? `<p class="src-site">${esc(site)}</p>` : ''}</div></li>`;
  }).join('')}</ol>` : '';
  const questions = open.length ? `<section class="src-open"><h4>Noch offen <span class="plan-count">${open.length}</span></h4><ul>${open.map(question => `<li>${esc(question)}</li>`).join('')}</ul></section>` : '';
  return `${list}${questions}`;
}
