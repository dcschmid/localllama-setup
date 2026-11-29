// Editing pictures in the chat: the picture waiting in the composer, what the studio says about editing right now,
// and the versions of a chat. Pure state and API calls; the markup is in image-edit-ui.ts, the mask drawing in mask-editor.ts.
import { ApiError, json, post } from './core';

export type EditSource = { id: string; version_id?: string | null; width: number; height: number; aspect: string; url: string;
  name?: string | null; origin?: string; bytes?: number; had_alpha?: boolean };
export type EditPreset = { kind: 'atelier' | 'profile'; id: string; name: string; model: string | null; available: boolean;
  verified_modes: string[]; reason?: string; tip?: string };
export type EditModel = { id: string; name: string; installed: boolean; loaded: boolean; verified: string[]; strength: number | null; negative: boolean; sizes: string[] };
export type EditOptions = { available: boolean; reason: string | null; service: string; models: EditModel[]; presets: EditPreset[];
  modes: { img2img?: number; inpaint?: number };
  limits: { max_bytes: number; max_pixels: number; min_side: number; types: string[] } };
export type Check = { id: string; state: 'ok' | 'warn' | 'fail' | 'info'; text: string };
export type Version = {
  id: string; root_id: string; parent_id: string | null; kind: 'original' | 'generated' | 'edit'; label: string;
  state: 'original' | 'waiting' | 'running' | 'completed' | 'failed' | 'cancelled'; session_id: string; instruction: string;
  preset: { kind: string; id: string; name: string } | null; model: string | null; mode: string | null; size: string | null;
  params: { seed?: number; steps?: number; cfg_scale?: number; sampler?: string; strength?: number; feather?: number; prompt?: string;
    negative_prompt?: string; seconds?: number | null; plan?: Plan; validation?: Validation };
  checks: Check[]; job_id: string | null; atelier_image_id: string | null; file_id: string | null; mask_id: string | null;
  url: string | null; error: string | null; created: number; finished: number | null; download: string;
  engine: 'model' | 'local' | null; validation: Validation | null; mask_url: string | null; gallery_url: string | null };
/** What was verified: the file (technical) and the wish itself (content). A model result never claims its content was checked. */
export type Validation = { technical: 'passed' | 'warnings' | 'failed'; content: 'measured' | 'unchecked' | 'doubtful'; engine: 'model' | 'local' };
export type Plan = { operation: string; scope: string; engine?: 'model' | 'local'; label?: string; mode: string; model: string; model_name: string; model_reason: string; prompt: string;
  local?: { color?: string; color_word?: string | null; from_color?: string | null; from_word?: string | null; transform?: { kind: string } };
  negative_prompt: string; strength: number | null; feather: number | null; size: string; notes: string[]; mask_share: number | null;
  local_requested?: boolean;
  fit: { source_aspect: string; output_aspect: string; stretch_percent: number; crop: { percent: number } | null; scale: number } };
export type Advanced = { model?: string; size?: string; prompt?: string; strength?: number; feather?: number; seed?: number; color?: string };
export type EditResult = { handled: true; id?: string; version_id?: string; status?: string; plan?: Plan; needs?: 'mask' | 'color'; operation?: string;
  purpose?: string; object?: string | null; color?: string | null; source?: EditSource; refused?: string };

export const ACCEPT = 'image/png,image/jpeg,image/webp';
const TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** Sentences for the error codes of the backend. A code the browser does not know falls back to a general sentence. */
export const imageErrors: Record<string, string> = {
  image_tools_unavailable: 'Die Bildbearbeitung braucht Pillow (python3-pillow) auf diesem Rechner. Sie ist deshalb nicht verfügbar.',
  image_empty: 'Die Datei ist leer.',
  image_invalid: 'Diese Datei ist kein lesbares Bild. Verwende PNG, JPEG oder WebP.',
  image_type_unsupported: 'Dieses Bildformat wird nicht unterstützt. Verwende PNG, JPEG oder WebP.',
  image_animated: 'Animierte Bilder werden nicht unterstützt. Verwende ein Standbild.',
  image_too_large: 'Die Datei ist zu groß.',
  image_dimensions_too_large: 'Das Bild hat zu viele Pixel (höchstens 16 Megapixel).',
  image_too_small: 'Das Bild ist zu klein (mindestens 64 Pixel je Seite).',
  image_not_found: 'Dieses Bild gibt es nicht mehr.',
  image_not_ready: 'Das Ergebnis ist noch nicht fertig.',
  image_version_not_found: 'Diese Bildversion gibt es nicht mehr.',
  image_source_mismatch: 'Die Vorlage passt nicht zu dieser Version. Wähle das Bild erneut aus.',
  image_service_unreachable: 'Der Bilddienst ist nicht erreichbar. Dein Text und das Bild bleiben erhalten. Starte den Dienst und sende erneut.',
  image_service_error: 'Der Bilddienst hat die Anfrage abgelehnt.',
  image_service_upload_mismatch: 'Der Bilddienst hat die Vorlage anders gespeichert als erwartet.',
  no_verified_model: 'Kein installiertes Bildmodell hat diese Bearbeitungsart lokal verifiziert. Verifiziere die Modi mit scripts/verify-modes.py des Bilddienstes.',
  model_mode_unverified: 'Für das gewählte Modell ist dieser Bearbeitungsmodus lokal nicht verifiziert oder das Modell ist nicht installiert.',
  model_unknown: 'Dieses Bildmodell kennt der Bilddienst nicht.',
  preset_model_unverified: 'Das gewählte Preset braucht ein Modell, für das diese Bearbeitung lokal nicht verifiziert ist.',
  preset_unknown: 'Dieses Preset gibt es im aktuellen Katalog nicht.',
  preset_invalid: 'Das Preset ist ungültig.',
  mask_empty: 'Markiere zuerst die Fläche, die sich ändern soll.',
  mask_invalid: 'Die Markierung konnte nicht gelesen werden.',
  mask_size_mismatch: 'Die Markierung passt nicht zum Seitenverhältnis des Bildes.',
  size_invalid: 'Diese Bildgröße nimmt das Modell nicht an.',
  scope_invalid: 'Diese Bearbeitungsart gibt es nicht.',
  feather_invalid: 'Der Weichzeichner-Wert muss zwischen 0 und 32 liegen.',
  edit_text_required: 'Beschreibe, was am Bild geändert werden soll.',
  edit_source_required: 'Hänge zuerst ein Bild an.',
  edit_advanced_invalid: 'Prüfe die erweiterten Einstellungen.',
  edit_request_conflict: 'Diese Anfrage wurde schon mit anderem Inhalt gesendet. Versuche es noch einmal.',
  edit_request_invalid: 'Die Anfrage ist unvollständig.',
  local_tools_unavailable: 'Diese Änderung wird ohne Bildmodell lokal berechnet und braucht NumPy (python3-numpy) auf diesem Rechner. Sie ist deshalb nicht verfügbar.',
  recolor_no_target: 'In der Markierung habe ich keine Fläche gefunden, deren Farbe sich ändern lässt. Markiere den Gegenstand genauer.',
  transform_unclear: 'Das habe ich nicht eindeutig verstanden. Sage zum Beispiel „Drehe das Bild um 90 Grad nach rechts“, „Skaliere auf 50 %“ oder „Schneide auf 16:9 zu“.',
  transform_size_invalid: 'Diese Größe ist nicht möglich (16 bis 8192 Pixel je Seite, höchstens 16 Megapixel).',
};

/** The notes of a plan, in words. Each one says what the edit does not promise. */
export const noteText: Record<string, string> = {
  anatomy_unchecked: 'Für Hände, Gesichter und Anatomie gibt es keine automatische Prüfung. Prüfe das Ergebnis selbst.',
  preserve_unguaranteed: 'Ohne markierte Fläche kann das Modell auch Bereiche verändern, die gleich bleiben sollen.',
  local_without_mask: 'Die Änderung gilt dem ganzen Bild, weil keine Fläche markiert ist. Andere Bereiche können sich mitverändern.',
  cropped: 'Das Seitenverhältnis passt zu keiner Modellgröße. Die Ränder wurden mittig beschnitten. Das Original bleibt vollständig erhalten.',
  stretched: 'Das Bild wurde minimal an das Seitenverhältnis des Modells angepasst. Das Original bleibt unverändert.',
  upscaled: 'Das Original ist kleiner als die Modellgröße und wurde vergrößert. Es entsteht dabei kein Detail.',
};

export const operationLabel: Record<string, string> = {
  recolor: 'Farbe ändern', cutout: 'Freistellen', transform: 'Bild drehen, skalieren oder zuschneiden',
  remove: 'Objekt entfernen', replace: 'Objekt ersetzen', add: 'Objekt hinzufügen', fix: 'Detail korrigieren', style: 'Stil ändern',
  lighting: 'Licht oder Farben ändern', variation: 'Variante erstellen', generic: 'Bild bearbeiten',
};
export const modeLabel: Record<string, string> = { img2img: 'Bild neu gestalten (img2img)', inpaint: 'Fläche bearbeiten (Inpainting)',
  recolor: 'Lokale Farbkorrektur (ohne KI-Modell)', cutout: 'Lokale Freistellung (ohne KI-Modell)', transform: 'Lokale Bildverarbeitung (ohne KI-Modell)' };

export const state = {
  options: undefined as EditOptions | undefined,
  attached: undefined as EditSource | undefined,
  mask: undefined as { data: string; share: number; strokes?: unknown[] } | undefined,
  preset: '',                                        // '' = no preset; otherwise 'kind:id'
  scope: 'auto' as 'auto' | 'global',
  advanced: {} as Advanced,
  status: '',                                        // what the picture in the composer is doing right now (upload, check)
  error: '',
};
export const versions = new Map<string, Version[]>();   // chat id -> versions

export const reset = () => { state.attached = undefined; state.mask = undefined; state.preset = ''; state.scope = 'auto'; state.advanced = {}; state.error = ''; state.status = ''; };

let pending: Promise<EditOptions | undefined> | undefined;
export async function loadOptions(force = false): Promise<EditOptions | undefined> {
  if (state.options && !force) return state.options;
  pending ??= json<EditOptions>('/api/images/edit-options').then(options => (state.options = options), () => undefined).finally(() => { pending = undefined; });
  return pending;      // one request at a time; the composer works without the answer
}

export function describeEdit(error: unknown, fallback = 'Die Bildbearbeitung ist fehlgeschlagen.'): string {
  if (error instanceof ApiError) return imageErrors[error.code] ?? fallback;
  return fallback;
}

/** Checks a chosen file before it is sent. The backend checks the content again; this only saves a round trip. */
export function precheck(file: File): string {
  const limit = state.options?.limits.max_bytes ?? 12 * 1024 * 1024;
  if (file.size === 0) return imageErrors.image_empty;
  if (file.type && !TYPES.has(file.type)) return imageErrors.image_type_unsupported;
  if (file.size > limit) return `Die Datei ist zu groß (${(file.size / 1048576).toFixed(1).replace('.', ',')} MB, erlaubt sind ${Math.round(limit / 1048576)} MB).`;
  return '';
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
    reader.readAsDataURL(blob);
  });
}

/** Sends a picture to the studio (private storage, validated by its content) and keeps it as the picture of the composer. */
export async function attachFile(file: File): Promise<EditSource> {
  const problem = precheck(file);
  if (problem) throw new Error(problem);
  state.status = 'Bild wird hochgeladen …';
  try {
    const info = await post<EditSource>('/api/chat-images', { data: await toBase64(file), name: file.name });
    reset();
    state.attached = { ...info, version_id: null };
    return state.attached;
  } finally { state.status = ''; }
}

/** A picture the studio already has: a generated image (by its id in the library) or a version of an edit. */
export async function attachExisting(source: { atelier_image_id?: string; version_id?: string }): Promise<EditSource> {
  state.status = 'Bild wird als Vorlage vorbereitet …';
  try {
    const info = await post<EditSource & { version_id?: string }>('/api/chat-images/from', source);
    reset();
    state.attached = { ...info, version_id: info.version_id ?? source.version_id ?? null };
    return state.attached;
  } finally { state.status = ''; }
}

export const presetOf = (key: string): { kind: 'atelier' | 'profile'; id: string } | undefined => {
  const [kind, ...rest] = key.split(':');
  return (kind === 'atelier' || kind === 'profile') && rest.length ? { kind, id: rest.join(':') } : undefined;
};

export async function sendEdit(sessionId: string, requestId: string, text: string, extra: Record<string, unknown> = {}): Promise<EditResult> {
  const source = state.attached;
  if (!source) throw new ApiError(400, 'edit_source_required');
  const preset = presetOf(state.preset);
  return post<EditResult>('/api/images/edit', {
    session_id: sessionId, request_id: requestId, text, source: { file_id: source.id, version_id: source.version_id ?? null },
    ...(preset ? { preset } : {}), ...(state.mask ? { mask: { data: state.mask.data } } : {}),
    ...(state.scope === 'global' ? { scope: 'global' } : {}),
    ...(Object.keys(state.advanced).length ? { advanced: state.advanced } : {}), ...extra,
  });
}

export async function loadVersions(sessionId: string): Promise<Version[]> {
  const list = await json<Version[]>(`/api/sessions/${sessionId}/image-versions`);
  versions.set(sessionId, list);
  return list;
}

export const versionOf = (sessionId: string | undefined, id: string | undefined) =>
  sessionId && id ? versions.get(sessionId)?.find(item => item.id === id) : undefined;
export const versionOfJob = (sessionId: string | undefined, job: string | undefined) =>
  sessionId && job ? versions.get(sessionId)?.find(item => item.job_id === job) : undefined;
export const childrenOf = (list: Version[], id: string) => list.filter(item => item.parent_id === id);
export const rootOf = (list: Version[], version: Version) => list.find(item => item.id === version.root_id) ?? version;

/** Everything of one tree, the original first, each variant after its parent. */
export function treeOf(list: Version[], rootId: string): Array<Version & { depth: number }> {
  const out: Array<Version & { depth: number }> = [];
  const walk = (id: string, depth: number) => {
    const node = list.find(item => item.id === id);
    if (!node) return;
    out.push({ ...node, depth });
    for (const child of list.filter(item => item.parent_id === id).sort((a, b) => a.created - b.created)) walk(child.id, depth + 1);
  };
  walk(rootId, 0);
  return out;
}

export const hasPicture = (version: Version) => Boolean(version.url) && (version.kind !== 'edit' || version.state === 'completed');

export function duration(seconds: number | null | undefined) {
  if (!seconds || seconds < 0) return '';
  return seconds < 90 ? `${Math.round(seconds)} s` : `${Math.floor(seconds / 60)} min ${String(Math.round(seconds % 60)).padStart(2, '0')} s`;
}

/** Does the browser support what is needed to draw a mask? */
export const canDraw = () => typeof HTMLCanvasElement !== 'undefined' && Boolean(document.createElement('canvas').getContext?.('2d'));

/** Image files among the items of a drop or a paste, in order. Anything else is ignored. */
export function imageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []);
  const fromItems = Array.from(data.items ?? []).filter(item => item.kind === 'file').map(item => item.getAsFile()).filter((file): file is File => Boolean(file));
  const all = files.length ? files : fromItems;
  return all.filter(file => file.type.startsWith('image/') || /\.(?:png|jpe?g|webp)$/iu.test(file.name));
}
