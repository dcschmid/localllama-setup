// Lists of chats, archive, trash and folders, and the search results: shared markup and a client side filter.
//
// Presentation only. Every row says what it is (kind), where it lives (folder) and when it changed; the action that matters most for
// the view (restore, bring back) is visible, everything else stays in the menu. Nothing here changes what the backend does.
import { esc } from './core';
import { icon, type IconName } from './icons';

export type ListKind = 'folder' | 'chat' | 'project' | 'document' | 'image' | 'attachment';
export const KIND_LABEL: Record<ListKind, string> = {
  folder: 'Ordner', chat: 'Chat', project: 'Chatinhalte', document: 'Dokument', image: 'Bild', attachment: 'Anhang',
};
const KIND_ORDER: ListKind[] = ['chat', 'document', 'project', 'image', 'attachment', 'folder'];

export const INTRO = {
  archive: 'Archivierte Chats und Chatinhalte sind aus der Seitenleiste verschwunden, bleiben aber vollständig erhalten. Hol sie jederzeit zurück.',
  trash: 'Gelöschte Einträge bleiben hier, bis du sie endgültig löscht. Von hier kannst du sie wiederherstellen.',
} as const;

/** `text` with every occurrence of one of `terms` marked. The text is escaped, the marks are the only markup. */
export function highlight(text: string, terms: string[]): string {
  const words = [...new Set(terms.map(term => term.trim()).filter(Boolean))].sort((a, b) => b.length - a.length).slice(0, 20);
  if (!words.length) return esc(text);
  const pattern = new RegExp(words.map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'giu');
  let out = '', last = 0;
  for (const match of text.matchAll(pattern)) {
    if (!match[0]) continue;
    out += esc(text.slice(last, match.index)) + '<mark>' + esc(match[0]) + '</mark>';
    last = match.index + match[0].length;
  }
  return out + esc(text.slice(last));
}

/** The words the document search looks for (the backend splits the query into words, too). */
export const queryWords = (query: string) => query.match(/[\p{L}\p{N}_]+/gu) ?? [];

// ---- rows ------------------------------------------------------------------------------------------------------
export type RowParts = {
  kind: ListKind; kindText?: string; glyph: IconName; title: string; place?: string; when?: string; extra?: string; snippet?: string;
  select?: string; actions?: string; text?: string; attrs?: string;
};

export function row(parts: RowParts): string {
  const meta = [`<span class="org-kind">${esc(parts.kindText ?? KIND_LABEL[parts.kind])}</span>`,
    parts.place ? `<span class="org-place">${icon('folder')}<span>${esc(parts.place)}</span></span>` : '',
    parts.when ? `<span>${esc(parts.when)}</span>` : '', parts.extra ?? ''].join('');
  return `<li class="org-row" data-org-item data-org-kind="${parts.kind}" data-org-text="${esc((parts.text ?? '').toLowerCase())}"${parts.attrs ?? ''}>
    ${parts.select ?? ''}<span class="org-icon" aria-hidden="true">${icon(parts.glyph)}</span>
    <div class="org-main">${parts.title}<p class="org-meta">${meta}</p>${parts.snippet ? `<p class="org-snippet">${parts.snippet}</p>` : ''}</div>
    <div class="org-row-actions">${parts.actions ?? ''}</div></li>`;
}

// ---- filter ----------------------------------------------------------------------------------------------------
export const FILTER_FROM = 8;           // shorter lists are read, not filtered
export type ListFilter = { query: string; kind: string };

export function filterBar(counts: Map<string, number>, total: number, filter: ListFilter): string {
  const kinds = KIND_ORDER.filter(kind => counts.has(kind));
  const chip = (value: string, label: string, count: number) =>
    `<button type="button" class="seg-btn" data-org-kind-filter="${esc(value)}" aria-pressed="${filter.kind === value}">${esc(label)} <span class="org-chip-count">${count}</span></button>`;
  return `<div class="org-filter"><label class="sr-only" for="org-filter-query">In dieser Liste suchen</label>
    <input type="search" id="org-filter-query" class="field" data-org-filter="query" maxlength="200" placeholder="In dieser Liste suchen" value="${esc(filter.query)}" autocomplete="off">
    ${kinds.length > 1 ? `<div class="seg" role="group" aria-label="Nach Art filtern">${chip('', 'Alle', total)}${kinds.map(kind => chip(kind, KIND_LABEL[kind], counts.get(kind)!)).join('')}</div>` : ''}
    <p class="org-filter-count" data-org-count data-total="${total}">${total} ${total === 1 ? 'Eintrag' : 'Einträge'}</p></div>`;
}

/** Hides the rows that do not match; returns how many are shown. Rows that are hidden are never selected, so a bulk action cannot touch them. */
export function applyFilter(root: ParentNode, filter: ListFilter): { shown: number; total: number } {
  const query = filter.query.trim().toLowerCase();
  let shown = 0, total = 0;
  root.querySelectorAll<HTMLElement>('[data-org-item]').forEach(item => {
    total += 1;
    const match = (!query || (item.dataset.orgText ?? '').includes(query)) && (!filter.kind || item.dataset.orgKind === filter.kind);
    item.hidden = !match;
    if (match) shown += 1;
  });
  const filtered = Boolean(query || filter.kind);
  const count = root.querySelector<HTMLElement>('[data-org-count]');
  if (count) count.textContent = filtered ? `${shown} von ${total}` : `${total} ${total === 1 ? 'Eintrag' : 'Einträge'}`;
  const none = root.querySelector<HTMLElement>('.org-none');
  if (none) none.hidden = shown > 0 || !total;
  root.querySelectorAll<HTMLElement>('[data-org-kind-filter]').forEach(chip => chip.setAttribute('aria-pressed', String((chip.dataset.orgKindFilter ?? '') === filter.kind)));
  const live = root.querySelector<HTMLElement>('[data-org-live]');
  if (live) live.textContent = filtered ? (shown === 1 ? '1 Eintrag gefunden.' : `${shown} Einträge gefunden.`) : '';
  return { shown, total };
}

// ---- empty states ---------------------------------------------------------------------------------------------
export function emptyState(glyph: IconName, title: string, hint: string, action = ''): string {
  return `<div class="org-empty">${icon(glyph)}<p class="org-empty-title">${esc(title)}</p><p class="muted">${esc(hint)}</p>${action}</div>`;
}

// ---- search results ----------------------------------------------------------------------------------------------
export const CHAT_LIMIT = 100;
export const DOC_LIMIT = 50;            // what the backend returns at most

export type ChatHit = { id: string; title: string; folder?: string; when?: string; menu: string };
export type DocHit = { id: string; title: string; kind: string; hit: string };

export function searchSummary(query: string, chats: number, docs: number): string {
  const total = chats + docs;
  if (!total) return '';
  const parts = [chats ? `${chats} ${chats === 1 ? 'Chat' : 'Chats'}` : '', docs ? `${docs} ${docs === 1 ? 'Dokument' : 'Dokumente'}` : ''].filter(Boolean).join(' · ');
  return `<p class="org-summary" role="status"><strong>${total} Treffer</strong> für „${esc(query)}“ <span class="muted">· ${parts}</span></p>`;
}

export function searchResults(query: string, chats: ChatHit[], docs: DocHit[], kindLabel: (kind: string) => string): string {
  const q = query.trim();
  const words = queryWords(q);
  const lower = q.toLocaleLowerCase('de');
  const shownChats = chats.slice(0, CHAT_LIMIT);
  const section = (id: string, title: string, count: number, body: string, note = '') =>
    `<section class="org-section" aria-labelledby="${id}"><h2 id="${id}">${title} <span class="lib-count">${count}</span></h2>${note}${body}</section>`;
  const chatRows = shownChats.map(chat => row({
    kind: 'chat', glyph: 'chat', text: chat.title,
    title: `<a class="organizer-link org-title" href="#chat/${esc(chat.id)}">${highlight(chat.title, [q])}</a>`,
    place: chat.folder, when: chat.when ? 'Geändert ' + chat.when : '',
    extra: chat.title.toLocaleLowerCase('de').includes(lower) ? '' : '<span class="org-hit">Treffer in den Nachrichten</span>',
    actions: chat.menu,
  })).join('');
  const docRows = docs.map(doc => row({
    kind: 'document', kindText: kindLabel(doc.kind), glyph: 'text', text: doc.title,
    title: `<button type="button" class="org-title org-title-button" data-action="open-doc" data-value="${esc(doc.id)}">${highlight(doc.title || 'Ohne Titel', words)}</button>`,
    snippet: doc.hit ? highlight(doc.hit, words) : '',
  })).join('');
  return (chats.length ? section('sr-chats', 'Chats', chats.length, `<ul class="plain-list org-list">${chatRows}</ul>`,
    chats.length > CHAT_LIMIT ? `<p class="muted org-note">Die ersten ${CHAT_LIMIT} von ${chats.length} Chats. Mit einem genaueren Begriff findest du den richtigen schneller.</p>` : '') : '') +
    (docs.length ? section('sr-docs', 'Dokumente', docs.length, `<ul class="plain-list org-list">${docRows}</ul>`,
      docs.length >= DOC_LIMIT ? `<p class="muted org-note">Es werden höchstens ${DOC_LIMIT} Dokumente angezeigt. Mit einem genaueren Begriff findest du weitere.</p>` : '') : '');
}

export const SEARCH_HINT = emptyState('search', 'Wonach suchst du?',
  'Die Suche findet Chats (Name und Nachrichten) und Dokumente (Titel und Text). Archivierte und gelöschte Inhalte werden nicht durchsucht.');

export const noHits = (query: string) => emptyState('search', 'Keine Treffer', `Für „${query}“ gibt es weder Chats noch Dokumente. Versuche einen anderen oder kürzeren Begriff.`);
