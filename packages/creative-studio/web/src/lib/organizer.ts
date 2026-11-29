import { ApiError, api, esc, json, post, type Project, type Session } from './core';
import { openKnowledge } from './knowledge-ui';
import { sessionMark } from './tasks';
import { FILTER_FROM, INTRO, applyFilter, emptyState, filterBar, row as listRow, type ListFilter } from './organizer-ui';
import { icon, type IconName } from './icons';
import { $, announce, button, describe, details, dialogForm, download, formatDate, iconButton, plainTitle, showDialog } from './studio-ui';

export type EntryKind = 'folder' | 'chat' | 'project' | 'document' | 'image' | 'attachment';
export type Entry = {
  kind: EntryKind; id: string; name: string; folder_id?: string | null; project_id?: string | null;
  location?: string; deleted_at?: number; archived_at?: number; updated?: number; inherited?: boolean;
};
export type ManagedView = 'folder' | 'chats' | 'archive' | 'trash';
type DeleteAction = 'trash' | 'purge' | 'empty';
type Preview = { entries: Entry[]; versions: number; notes: number; images: { id: string; name: string }[];
  preserved_documents: string[]; token: string };

const glyphs: Record<EntryKind, IconName> = {
  folder: 'folder', chat: 'chat', project: 'book', document: 'text', image: 'picture', attachment: 'paperclip',
};
const labels: Record<EntryKind, string> = {
  folder: 'Ordner', chat: 'Chat', project: 'Chatinhalte', document: 'Dokument', image: 'Bild', attachment: 'Anhang',
};
const routes = { folder: 'folder', chat: 'chat', project: 'project', document: 'document', attachment: '' };
const collator = new Intl.Collator('de', { numeric: true });
const key = (entry: Entry) => entry.kind + '/' + entry.id;
const entriesRequest = (entries: Entry[]) => entries.map(({ kind, id }) => ({ kind, id }));
const endpoint = (name: string) => '/api/organizer/' + name;
const idPattern = /^[a-f0-9]{32}$/;
const option = (value: string, label: string, selected = false) =>
  `<option value="${esc(value)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
const nameField = (label: string, name = '') =>
  `<label for="organizer-name">${esc(label)}</label><input class="field" id="organizer-name" name="name" value="${esc(name)}" required maxlength="180" autofocus>`;
const folderData = (id?: string | null) => `data-folder-destination="${esc(id ?? '')}"`;


export const chatEntry = (chat: Session): Entry => ({
  ...chat, kind: 'chat', name: plainTitle(chat.title) || 'Unterhaltung',
});
export const projectEntry = (project: Project): Entry => ({ ...project, kind: 'project' });

export class Organizer {
  private entries = new Map<string, Entry>();
  private folderEntries: Entry[] = [];
  private sessions: Session[] = [];
  private selected = new Set<string>();
  private openFolders = this.storedFolders();
  private query = '';
  private sort = 'recent';
  private filter: ListFilter = { query: '', kind: '' };
  private load = 0;
  private viewed: ManagedView | undefined;
  private selectNext?: string;

  constructor(private callbacks: {
    navigate: (hash: string) => void;
    refresh: (action: string, entries: Entry[]) => Promise<void>;
    previewImage: (entry: Entry) => Promise<void>;
    status: (message: string) => void;
  }) {}

  async fetchFolders() {
    return json<Entry[]>(endpoint('folders'));
  }

  hasFolder(id?: string) {
    return this.folderEntries.some(entry => entry.kind === 'folder' && entry.id === id);
  }

  remember(sessions: Session[], folders: Entry[]) {
    this.sessions = sessions;
    this.folderEntries = folders;
  }

  menuButton(entry: Entry) {
    this.entries.set(key(entry), entry);
    return iconButton('organizer-menu', 'Aktionen für ' + entry.name, 'more', key(entry));
  }

  private storedFolders(): Set<string> {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem('studio.open-folders') || '[]');
      return new Set(Array.isArray(stored) ? stored.filter(id => typeof id === 'string' && idPattern.test(id)) : []);
    } catch { return new Set(); }
  }

  private expand(id: string, open: boolean) {
    if (this.openFolders.has(id) === open) return;
    if (open) this.openFolders.add(id);
    else this.openFolders.delete(id);
    localStorage.setItem('studio.open-folders', JSON.stringify([...this.openFolders]));
    for (const node of document.querySelectorAll<HTMLDetailsElement>(`details[data-studio-folder="${id}"]`)) {
      if (node.open !== open) node.open = open;
    }
  }

  reveal(id: string | undefined) {
    let next = this.folderEntries.find(entry => entry.kind === 'folder' && entry.id === id);
    while (next) {
      this.expand(next.id, true);
      next = this.folderEntries.find(entry => entry.kind === 'folder' && entry.id === next!.folder_id);
    }
  }

  toggle(node: HTMLDetailsElement) {
    const id = node.dataset.studioFolder;
    if (id && idPattern.test(id)) this.expand(id, node.open);
  }

  private content() {
    return [...this.folderEntries, ...this.sessions.map(chatEntry)];
  }

  private href(entry: Entry) {
    if (entry.kind === 'attachment') return '/api/attachments/' + entry.id;
    if (entry.kind === 'image') return '';
    return '#' + routes[entry.kind] + '/' + entry.id;
  }

  private link(entry: Entry, active = false, bare = false) {
    const glyph = bare ? '' : icon(glyphs[entry.kind]);
    const content = `${glyph}<span>${esc(entry.name)}</span>${entry.kind === 'chat' ? sessionMark(entry.id) : ''}`;
    const meta = entry.archived_at || entry.deleted_at ? '' : ` draggable="true" data-organizer-drag="${key(entry)}"`;
    const css = bare ? 'org-title' : 'organizer-link';
    if (entry.deleted_at) return `<span class="${css}">${content}</span>`;
    if (entry.kind === 'image') {
      this.entries.set(key(entry), entry);
      return `<button type="button" class="${css}" data-action="organizer-open" data-value="${key(entry)}"${meta}>${content}</button>`;
    }
    return `<a class="${css}" href="${this.href(entry)}"${active ? ' aria-current="page"' : ''}${meta}>${content}</a>`;
  }

  tree(active?: string) {
    const grouped = new Map<string, Entry[]>();
    for (const entry of this.content()) {
      if (entry.kind !== 'folder' && (entry.kind !== 'chat' || !entry.folder_id)) continue;
      const parent = entry.folder_id ?? '';
      const siblings = grouped.get(parent) ?? [];
      siblings.push(entry);
      grouped.set(parent, siblings);
    }
    const render = (folder = '', depth = 0): string => (grouped.get(folder) ?? []).sort((a, b) =>
      Number(b.kind === 'folder') - Number(a.kind === 'folder') || collator.compare(a.name, b.name)).map(entry => {
      if (entry.kind !== 'folder') return `<li class="organizer-row">${this.link(entry, entry.id === active)}${this.menuButton(entry)}</li>`;
      return `<li class="organizer-folder"><details data-studio-folder="${entry.id}"${this.openFolders.has(entry.id) ? ' open' : ''}>
        <summary ${folderData(entry.id)}${entry.id === active ? ' aria-current="page"' : ''}
          draggable="true" data-organizer-drag="${key(entry)}"><span>${icon('chevron')}${icon('folder')}<span>${esc(entry.name)}</span></span></summary>
        <ul class="organizer-tree${depth >= 6 ? ' organizer-deep' : ''}">${render(entry.id, depth + 1)}</ul>
      </details><div class="organizer-folder-menu">${this.menuButton(entry)}</div></li>`;
    }).join('');
    const recent = this.sessions.filter(chat => !chat.folder_id).slice(0, 8).map(chat => this.row(chatEntry(chat), false, active)).join('');
    return `<section class="side-history"><div class="organizer-heading" ${folderData()}><h2>Ordner</h2>
      ${iconButton('organizer-new-folder', 'Neuer Ordner', 'plus')}</div>
      <ul class="organizer-tree">${render()}</ul></section>
      <section class="side-history"><div class="organizer-heading"><h2>Chats</h2>
      <a href="#chats"${location.hash === '#chats' ? ' aria-current="page"' : ''}>Alle</a></div>
      <ul class="organizer-tree">${recent}</ul></section>`;
  }

  private row(entry: Entry, select = false, active?: string, subtitle = '') {
    const checked = this.selected.has(key(entry));
    return `<li class="organizer-row"${entry.kind === 'folder' && !entry.deleted_at ? ' ' + folderData(entry.id) : ''}>
      ${select ? `<input type="checkbox" data-organizer-select="${key(entry)}" aria-label="${esc(entry.name)} auswählen"${checked ? ' checked' : ''}>` : ''}
      <div class="organizer-row-main">${this.link(entry, entry.id === active)}
      ${subtitle ? `<small>${esc(subtitle)}</small>` : ''}</div>${this.menuButton(entry)}</li>`;
  }

  folderName(id?: string | null) {
    return id ? this.folderEntries.find(entry => entry.kind === 'folder' && entry.id === id)?.name : undefined;
  }

  private listItem(view: ManagedView, entry: Entry, select: boolean) {
    const id = key(entry);
    const when = entry.deleted_at ?? entry.archived_at ?? entry.updated;
    const verb = entry.deleted_at ? 'Gelöscht' : entry.archived_at ? 'Archiviert' : 'Geändert';
    // "Studio" is how the backend names the top level; a place is only worth showing when it is a real folder or a chat.
    const place = view === 'folder' ? '' : (entry.location && !(entry.location === 'Studio' && !entry.folder_id) ? entry.location : this.folderName(entry.folder_id)) ?? '';
    const quick = (action: string, label: string) =>
      `<button type="button" class="button quiet org-quick" data-action="organizer-${action}" data-value="${id}" aria-label="${esc(label)}: ${esc(entry.name)}">${esc(label)}</button>`;
    const shortcut = entry.deleted_at ? quick('restore', 'Wiederherstellen') : view === 'archive' ? quick('unarchive', 'Zurückholen') : '';
    return listRow({
      kind: entry.kind, glyph: glyphs[entry.kind], title: this.link(entry, false, true), place, when: when ? `${verb} ${formatDate(when)}` : '',
      text: `${entry.name} ${labels[entry.kind]} ${place}`, actions: shortcut + this.menuButton(entry),
      select: select ? `<input type="checkbox" data-organizer-select="${id}" aria-label="${esc(entry.name)} auswählen"${this.selected.has(id) ? ' checked' : ''}>` : '',
      attrs: entry.kind === 'folder' && !entry.deleted_at ? ' ' + folderData(entry.id) : '',
    });
  }

  private empty(view: ManagedView) {
    if (view === 'chats') return this.query
      ? emptyState('chat', 'Keine Chats gefunden', `Für „${this.query}“ gibt es keine Treffer in Namen oder Nachrichten.`, button('organizer-clear-search', 'Suche zurücksetzen', undefined, 'button'))
      : emptyState('chat', 'Noch keine Chats', 'Lege mit „Chat anlegen“ einen Chat an oder starte mit „Neuer Chat“ in der Seitenleiste.');
    if (view === 'archive') return emptyState('archive', 'Das Archiv ist leer', 'Chats und Chatinhalte, die du archivierst, erscheinen hier und bleiben vollständig erhalten.');
    if (view === 'trash') return emptyState('trash', 'Der Papierkorb ist leer', 'Gelöschte Einträge erscheinen hier und lassen sich wiederherstellen.');
    return emptyState('folder', 'Dieser Ordner ist leer', 'Lege einen Chat oder einen Unterordner an.');
  }

  reset(view?: ManagedView) {
    this.viewed = view;
    this.load++;
    this.selected.clear();
    this.filter = { query: '', kind: '' };
  }

  html(view: ManagedView) {
    const intro = view === 'archive' || view === 'trash' ? `<p class="org-intro">${INTRO[view]}</p>` : '';
    const toolbar = view === 'chats' ? `<form data-organizer-search class="org-toolbar" role="search">
      <label class="sr-only" for="chat-query">Chats durchsuchen</label>
      <input type="search" id="chat-query" class="field" name="q" maxlength="500" placeholder="Chats nach Name oder Nachricht durchsuchen" value="${esc(this.query)}" autocomplete="off">
      <button class="button" type="submit">${icon('search')}<span>Suchen</span></button>
      <label class="sr-only" for="chat-order">Sortieren nach</label><select id="chat-order" class="field" name="sort" data-organizer-sort>
      ${option('recent', 'Zuletzt geändert', this.sort === 'recent')}${option('oldest', 'Älteste Änderung zuerst', this.sort === 'oldest')}</select>
      ${button('organizer-new-chat', 'Chat anlegen', 'plus', 'button primary')}
      </form>` : '';
    return intro + toolbar + '<div id="organizer-content" aria-busy="true"><p class="muted">Lädt …</p></div>';
  }

  async list(view: ManagedView, id?: string) {
    const region = $('#organizer-content');
    if (!region || this.viewed !== view) return;
    const epoch = ++this.load;
    let entries: Entry[];
    let pendingImages = 0;
    if (view === 'folder') {
      const folder = this.folderEntries.find(entry => entry.kind === 'folder' && entry.id === id);
      if (!folder) {
        region.innerHTML = '<p>Dieser Ordner ist nicht verfügbar.</p>';
        region.setAttribute('aria-busy', 'false');
        return;
      }
      entries = this.content().filter(entry => entry.folder_id === id).sort((a, b) =>
        Number(b.kind === 'folder') - Number(a.kind === 'folder') || collator.compare(a.name, b.name));
      const heading = $('#organizer-title');
      if (heading) heading.textContent = folder.name;
    } else if (view === 'chats') {
      const query = new URLSearchParams({ q: this.query, sort: this.sort });
      // The place of a chat is the name of its folder: when the list is drawn before the navigation has delivered the folders, ask for them here.
      const [sessions, folders] = await Promise.all([json<Session[]>('/api/sessions?' + query),
        this.folderEntries.length ? Promise.resolve(this.folderEntries) : this.fetchFolders().catch(() => [] as Entry[])]);
      if (!this.folderEntries.length) this.folderEntries = folders;
      entries = sessions.map(chatEntry);
    } else {
      if (view === 'trash') {
        const trash = await json<{ entries: Entry[]; pending_images: number }>(endpoint('trash?summary=1'));
        entries = trash.entries.filter(entry => entry.kind !== 'project' || !entry.inherited);
        pendingImages = trash.pending_images;
      } else entries = await json<Entry[]>(endpoint(view));
      entries.sort((a, b) => (b.deleted_at ?? b.archived_at ?? 0) - (a.deleted_at ?? a.archived_at ?? 0));
    }
    if (epoch !== this.load || !region.isConnected) return;
    const available = new Set(entries.map(key));
    this.selected = new Set([...this.selected].filter(value => available.has(value)));
    if (view === 'chats' && this.selectNext) {
      if (available.has(this.selectNext)) this.selected.add(this.selectNext);
      this.selectNext = undefined;
    }
    const select = view === 'chats' || view === 'trash';
    const actions = view === 'folder' ? [
      button('organizer-new-folder', 'Unterordner', 'plus', 'button', id),
      button('organizer-new-chat', 'Neuer Chat hier', 'chat', 'button', id),
      button('organizer-knowledge', 'Ordnerwissen', 'book', 'button', 'folder/' + id),
      this.menuButton(this.folderEntries.find(entry => entry.kind === 'folder' && entry.id === id)!),
    ].join('') : '';
    const counts = new Map<string, number>();
    for (const entry of entries) counts.set(entry.kind, (counts.get(entry.kind) ?? 0) + 1);
    const filterable = view !== 'chats' && entries.length >= FILTER_FROM;
    if (!filterable) this.filter = { query: '', kind: '' };
    const focused = document.activeElement as HTMLElement | null;
    const hadFocus = region.contains(focused);
    const bar = select && entries.length ? `<div class="org-bar"><label class="org-all"><input type="checkbox" data-organizer-all> <span>Alle auswählen</span></label>
      <div id="organizer-bulk" class="org-bulk" role="group" aria-label="Aktionen für die Auswahl"></div>
      ${view === 'trash' ? button('organizer-empty', 'Papierkorb leeren', 'trash', 'button quiet danger') : ''}</div>` : '';
    region.innerHTML = `${actions ? `<div class="org-actions" ${folderData(id)}>${actions}</div>` : ''}
      ${pendingImages ? `<div class="org-note" role="status"><p>Bestätigte Bildlöschungen werden noch abgeschlossen.</p>${button('reload-view', 'Aktualisieren', undefined, 'button quiet')}</div>` : ''}
      ${filterable ? filterBar(counts, entries.length, this.filter) : ''}${bar}
      ${entries.length ? `<ul class="plain-list org-list">${entries.map(entry => this.listItem(view, entry, select)).join('')}</ul>
        <p class="muted org-none" hidden>Keine Einträge passen zu diesem Filter.</p><p class="sr-only" role="status" data-org-live></p>` : this.empty(view)}`;
    if (filterable) { applyFilter(region, this.filter); this.pruneHidden(); }
    region.setAttribute('aria-busy', 'false');
    this.bulk();
    if (hadFocus && focused) {
      const target = [...region.querySelectorAll<HTMLElement>('button, a, input')].find(node =>
        focused.dataset.action ? node.dataset.action === focused.dataset.action && node.dataset.value === focused.dataset.value :
          focused.dataset.organizerSelect ? node.dataset.organizerSelect === focused.dataset.organizerSelect :
            focused.hasAttribute('data-organizer-all') ? node.hasAttribute('data-organizer-all') :
              node.getAttribute('href') === focused.getAttribute('href') && node instanceof HTMLAnchorElement);
      (target ?? region.closest('main'))?.focus({ preventScroll: true });
    }
  }

  async search(form: HTMLFormElement) {
    const data = new FormData(form);
    this.query = String(data.get('q') ?? '').trim();
    this.sort = String(data.get('sort') ?? 'recent');
    this.selected.clear();
    await this.list('chats');
  }

  private visibleBoxes() {
    return [...document.querySelectorAll<HTMLInputElement>('[data-org-item]:not([hidden]) [data-organizer-select]')];
  }

  select(input: HTMLInputElement) {
    if (input.hasAttribute('data-organizer-all')) {
      for (const box of this.visibleBoxes()) {
        box.checked = input.checked;
        if (input.checked) this.selected.add(box.dataset.organizerSelect!);
        else this.selected.delete(box.dataset.organizerSelect!);
      }
    } else {
      const id = input.dataset.organizerSelect!;
      if (input.checked) this.selected.add(id);
      else this.selected.delete(id);
    }
    this.bulk();
  }

  /** What is hidden by the filter is never selected, so a bulk action cannot touch entries the reader does not see. */
  private pruneHidden() {
    for (const box of document.querySelectorAll<HTMLInputElement>('[data-org-item][hidden] [data-organizer-select]')) {
      box.checked = false;
      this.selected.delete(box.dataset.organizerSelect!);
    }
  }

  /** The filter of a list changed (search field or kind button). Returns whether the event was one of the filter. */
  filterChanged(target: HTMLElement): boolean {
    if (target instanceof HTMLInputElement && target.dataset.orgFilter === 'query') this.filter.query = target.value;
    else if (target.dataset.orgKindFilter !== undefined) this.filter.kind = target.dataset.orgKindFilter;
    else return false;
    const region = $('#organizer-content');
    if (region) { applyFilter(region, this.filter); this.pruneHidden(); this.bulk(); }
    return true;
  }

  private bulk() {
    const toolbar = $('#organizer-bulk');
    if (!toolbar) return;
    const count = this.selected.size;
    const all = $<HTMLInputElement>('[data-organizer-all]');
    const boxes = this.visibleBoxes();
    const chosen = boxes.filter(box => box.checked).length;
    if (all) {
      all.checked = chosen === boxes.length && boxes.length > 0;
      all.indeterminate = chosen > 0 && chosen < boxes.length;
    }
    toolbar.innerHTML = !count ? '' : `<span class="org-bulk-count" role="status">${count} ${count === 1 ? 'Eintrag' : 'Einträge'} ausgewählt</span><div class="org-bulk-actions">` +
      (this.viewed === 'trash' ?
        button('organizer-bulk-restore', 'Wiederherstellen', undefined, 'button primary') +
        button('organizer-bulk-purge', 'Endgültig löschen', 'trash', 'button danger') :
        button('organizer-bulk-move', 'Verschieben', 'folder', 'button') +
        button('organizer-bulk-archive', 'Archivieren', 'archive', 'button') +
        button('organizer-bulk-trash', 'In den Papierkorb', 'trash', 'button')) +
      button('organizer-clear', 'Auswahl aufheben', 'x', 'button quiet') + '</div>';
  }

  private open(entry: Entry) {
    if (entry.kind === 'image') return this.callbacks.previewImage(entry);
    if (details.open) details.close();
    if (entry.kind === 'attachment') {
      const link = document.createElement('a');
      link.href = this.href(entry);
      link.download = '';
      link.click();
    } else this.callbacks.navigate(this.href(entry));
  }

  private menu(entry: Entry) {
    const action = (name: string, label: string, glyph?: IconName) =>
      button('organizer-' + name, label, glyph, 'button quiet', key(entry));
    const items = entry.deleted_at
      ? [action('restore', 'Wiederherstellen'), action('purge', 'Endgültig löschen', 'trash')]
      : [action('open', 'Öffnen', glyphs[entry.kind]), action('rename', 'Umbenennen'),
        action('move', 'Verschieben', 'folder'),
        ...(entry.kind === 'folder' ? [button('organizer-knowledge', 'Ordnerwissen verwalten', 'book', 'button quiet', key(entry)),
          button('organizer-new-chat', 'Chat hier erstellen', 'chat', 'button quiet', entry.id),
          button('organizer-new-folder', 'Unterordner anlegen', 'plus', 'button quiet', entry.id)] : []),
        ...(entry.kind === 'chat' && !entry.archived_at ? [action('select', 'Für Mehrfachauswahl markieren')] : []),
        ...(entry.kind === 'chat' || entry.kind === 'project' ?
          [entry.archived_at ? action('unarchive', 'Aus Archiv holen', 'archive') : action('archive', 'Archivieren', 'archive')] : []),
        action('trash', 'In den Papierkorb', 'trash')];
    showDialog(entry.name, '<div class="organizer-menu" role="group" aria-label="Aktionen">' + items.join('') + '</div>');
    $('.organizer-menu button', details)?.focus();
  }

  private async mutate(action: string, entries: Entry[], values: object = {}) {
    const data = await post<{ id?: string }>(endpoint(action), { entries: entriesRequest(entries), ...values });
    if (details.open) details.close();
    await this.callbacks.refresh(action, entries);
    const feedback: Record<string, string> = {
      folder: 'Ordner erstellt.', rename: 'Name gespeichert.',
      move: 'Verschoben.', archive: 'Archiviert.', unarchive: 'Aus dem Archiv geholt.',
      trash: 'In den Papierkorb verschoben.', restore: 'Wiederhergestellt.', purge: 'Endgültig gelöscht.', empty: 'Papierkorb geleert.',
    };
    announce(feedback[action] ?? 'Gespeichert.');
    this.callbacks.status(feedback[action] ?? 'Gespeichert.');
    return data;
  }

  private async confirm(operation: DeleteAction, entries: Entry[]) {
    const preview = await post<Preview>(endpoint('preview'), { operation, entries: entriesRequest(entries) });
    if (!preview.entries.length) return;
    const summaries = preview.entries.map(entry =>
      `<li>${esc(labels[entry.kind] + ' · ' + entry.name + ' · ' + (entry.location ?? 'Studio') +
        (preview.preserved_documents.includes(entry.id) ? ' · bleibt verknüpft' : ''))}</li>`).join('');
    const images = preview.images.length ? `<p>Mit der Bibliothek verknüpfte Bilder aus dem Chat</p><ul>
      ${preview.images.map(image => '<li>' + esc(image.name) + '</li>').join('')}</ul>` : '';
    const title = operation === 'empty' ? 'Papierkorb leeren?' : operation === 'trash' ? 'In den Papierkorb verschieben?' : 'Endgültig löschen?';
    const note = operation === 'trash' ? 'Diese Einträge kannst du im Papierkorb wiederherstellen.' :
      'Diese Aktion ist dauerhaft. Die Einträge können anschließend nicht wiederhergestellt werden.';
    dialogForm(title, `<p>${note}</p><details class="deletion-impact" open><summary>${preview.entries.length} betroffene Einträge</summary>
      <ul>${summaries}</ul>${preview.versions ? `<p>Dokumentversionen · ${preview.versions}</p>` : ''}
      ${preview.notes ? `<p>Notizen · ${preview.notes}</p>` : ''}${images}</details>`,
    operation === 'trash' ? 'In den Papierkorb' : 'Endgültig löschen',
    async () => { await this.mutate(operation, entries, { token: preview.token }); });
  }

  knowledgeDialog(entry: Entry) {
    return openKnowledge(entry);
  }

  private moveDialog(entries: Entry[]) {
    const selectedFolders = new Set(entries.filter(entry => entry.kind === 'folder').map(entry => entry.id));
    const folders = this.folderEntries.filter(entry => entry.kind === 'folder')
      .filter(entry => {
        let cursor: Entry | undefined = entry;
        while (cursor) {
          if (selectedFolders.has(cursor.id)) return false;
          cursor = this.folderEntries.find(folder => folder.kind === 'folder' && folder.id === cursor?.folder_id);
        }
        return true;
      }).map(entry => ({ id: entry.id, label: [entry.folder_id ? entry.location : '', entry.name].filter(Boolean).join(' / ') }))
      .sort((a, b) => collator.compare(a.label, b.label));
    dialogForm('Verschieben', `<label for="organizer-destination">Zielordner</label><select class="field" id="organizer-destination" name="destination">
      ${option('', 'Oberste Ebene', entries[0]?.folder_id == null)}
      ${folders.map(folder => option(folder.id, folder.label, entries.length === 1 && entries[0].folder_id === folder.id)).join('')}
    </select>`, 'Verschieben', async data => {
      const folder = String(data.get('destination')) || null;
      if (folder) this.reveal(folder);
      await this.mutate('move', entries, { folder_id: folder });
    });
  }

  async upload(project: Project, folder?: string) {
    dialogForm('Anhang hinzufügen', '<label for="organizer-file">Datei (bis 10 MB)</label><input class="field" type="file" name="file" id="organizer-file" required>',
      'Hinzufügen', async form => {
        const file = form.get('file');
        if (!(file instanceof File)) return;
        if (file.size > 10 * 1024 * 1024) throw new ApiError(413, 'attachment_too_large');
        const data = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.addEventListener('load', () => resolve(String(reader.result).split(',')[1]));
          reader.addEventListener('error', () => reject(reader.error));
          reader.readAsDataURL(file);
        });
        await post('/api/attachments', { project_id: project.id, folder_id: folder, name: file.name, data });
        if (details.open) details.close();
        await this.callbacks.refresh('upload', [projectEntry(project)]);
        announce('Anhang hinzugefügt.');
      });
  }

  async handle(raw: string, value: string) {
    const mode = raw.replace(/^organizer-/, '');
    if (mode === 'new-folder') {
      dialogForm(value ? 'Neuer Unterordner' : 'Neuer Ordner', nameField('Ordnername'), 'Erstellen', async data => {
        if (value) this.reveal(value);
        const { id } = await this.mutate('folder', [], { name: data.get('name'), folder_id: value || null });
        if (id) this.callbacks.navigate('#folder/' + id);
      });
      return;
    }
    if (mode === 'new-chat') {
      dialogForm('Neuer Chat', nameField('Chatname'), 'Erstellen', async data => {
        const folder = value || undefined;
        const { id } = await api.createSession({ title: data.get('name'), folder_id: folder });
        if (folder) this.reveal(folder);
        if (details.open) details.close();
        this.callbacks.navigate('#chat/' + id);
        await this.callbacks.refresh('create-chat', []);
      });
      return;
    }
    if (mode === 'empty') return this.confirm('empty', []);
    if (mode === 'clear') {
      this.selected.clear();
      document.querySelectorAll<HTMLInputElement>('[data-organizer-select]').forEach(box => { box.checked = false; });
      this.bulk();
      $<HTMLInputElement>('[data-organizer-all]')?.focus();
      return;
    }
    if (mode === 'clear-search') {
      this.query = '';
      const field = $<HTMLInputElement>('#chat-query');
      if (field) field.value = '';
      await this.list('chats');
      field?.focus();
      return;
    }
    if (mode === 'knowledge') {
      const folder = this.folderEntries.find(entry => entry.kind === 'folder' && entry.id === value.replace(/^folder\//, ''));
      if (folder) return this.knowledgeDialog(folder);
    }
    const single = this.entries.get(value);
    const entries = mode.startsWith('bulk-') ? [...this.selected].map(k => this.entries.get(k)).filter((e): e is Entry => !!e)
      : single ? [single] : [];
    const first = entries[0];
    if (!first) return;
    const action = mode.replace(/^bulk-/, '');
    if (action === 'menu') return this.menu(first);
    if (action === 'open') return this.open(first);
    if (action === 'select') {
      if (details.open) details.close();
      const box = $<HTMLInputElement>(`[data-organizer-select="${key(first)}"]`);
      if (box) { box.checked = true; this.select(box); box.focus(); }
      else {
        this.query = '';
        this.selectNext = key(first);
        this.callbacks.navigate('#chats');
      }
      return;
    }
    if (action === 'trash' || action === 'purge') return this.confirm(action, entries);
    if (action === 'move') return this.moveDialog(entries);
    if (action === 'knowledge' && first.kind === 'folder') return this.knowledgeDialog(first);
    if (action === 'rename') {
      dialogForm('Umbenennen', nameField('Name', first.name), 'Speichern', async data => {
        await this.mutate(action, entries, { name: data.get('name') });
      });
      return;
    }
    await this.mutate(action, entries);
  }

  async drop(source: string, folder: string) {
    const entry = this.entries.get(source);
    if (!entry || (entry.kind === 'folder' && entry.id === folder) || entry.folder_id === (folder || null)) return;
    try {
      if (folder) this.reveal(folder);
      await this.mutate('move', [entry], { folder_id: folder || null });
    } catch (error) {
      const message = describe(error);
      announce(message);
      this.callbacks.status(message);
    }
  }
}
