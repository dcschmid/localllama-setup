// Model choice and model comparison in the chat. State and API calls only; the markup is in models-ui.ts.
import { ApiError, json, post, type Alias } from './core';

export type Licence = { finetune: string; base: string; status: string; internal_use: string; commercial_release: string; note: string };
export type Uncensored = { status: string; source: string; locally_verified: boolean };
export type ModelInfo = {
  id: string; name: string; short: string; alias: string; role: string; strengths: string; file: string; size: number; sha256: string;
  repo: string; revision: string; base: string; license: Licence; uncensored: Uncensored; usable: boolean;
  file_status: { present: boolean; complete: boolean; size: number | null; expected_size: number; checksum: { verified: boolean; sha256: string | null; match: boolean | null } | null };
  router: { known: boolean; state: string | null; context_ok: boolean; configuration: Record<string, string | boolean> | null };
  long_context: { verdict: string; summary?: string } | null;
};
export type Registry = { models: ModelInfo[]; context: Record<string, number | boolean>; sampling: Record<string, number>; router_reachable: boolean; comparison_running: boolean; default: string | null; retired?: Array<{ id: string; name: string; short: string }> };
export type Metrics = {
  prompt_tokens?: number | null; completion_tokens?: number | null; prompt_processing_ms?: number | null; prompt_tokens_per_second?: number | null;
  tokens_per_second?: number | null; total_seconds?: number; words?: number; load?: { load_seconds?: number; unloaded?: string[]; gpu_freed_mib?: number | null };
  peak_vram_total_mib?: number | null; peak_vram_llama_server_mib?: number | null; peak_ram_llama_server_rss_mib?: number | null; peak_system_ram_used_mib?: number | null;
};
export type Score = { score: number | null; detail?: string | null; note?: string | null };
export type Variant = { id: string; kind: 'audit' | 'revision'; body: string; created: number; meta: Record<string, unknown> };
export type Run = {
  id: string; label: string; state: string; text: string; finish_reason: string | null; words: number; error: string | null;
  scores: { auto: Record<string, Score>; human: Record<string, Score> }; variants: Variant[];
  model_id?: string; alias?: string; position?: number; metrics?: Metrics; config?: { n_ctx?: number | null; ok?: boolean; configuration?: Record<string, unknown> };
  model?: { name: string; license: Licence; uncensored: Uncensored; file: string; revision: string; repo: string };
};
export type Comparison = {
  id: string; session_id: string | null; state: string; error: string | null; blind: boolean; revealed: boolean; hidden: boolean; created: number; updated: number;
  finished: number | null; test_id: string | null; test_version: string | null; criteria: string[]; runs: Run[];
  prompt?: string; prompt_sha256?: string; system?: string; context_sha256?: string; context_chars?: number; request_text?: string;
  sampling?: Record<string, number>; models?: string[];
};

export const registry: { value: Registry | undefined } = { value: undefined };
export const comparisons = new Map<string, Comparison>();
/** The model picked in a chat that does not exist yet: it is stored as soon as the chat is created. */
/** undefined: nothing chosen yet (the favourite applies); null: automatic was chosen on purpose. */
export const pending: { model: string | null | undefined } = { model: undefined };

export const DONE = new Set(['completed', 'failed', 'cancelled', 'partial']);
export const RUN_ACTIVE = new Set(['queued', 'waiting', 'loading', 'generating']);

export const modelErrors: Record<string, string> = {
  comparison_running: 'Ein Modellvergleich läuft gerade und belegt die GPU. Warte, bis er fertig ist, oder brich ihn in seiner Karte ab. Deine Nachricht wurde nicht gesendet.',
  comparison_prompt_invalid: 'Der Schreibauftrag fehlt oder ist zu lang.',
  comparison_models_invalid: 'Wähle mindestens zwei verschiedene Modelle aus.',
  comparison_test_unknown: 'Diesen festen Test gibt es nicht. Gültig sind A bis E.',
  comparison_not_finished: 'Der Vergleich läuft noch. Die Namen lassen sich erst danach aufdecken.',
  comparison_not_blind: 'Dieser Vergleich war nicht blind.',
  comparison_not_retryable: 'Hier gibt es nichts zu wiederholen.',
  run_not_completed: 'Dieser Text ist nicht fertig.',
  revision_failed: 'Die überarbeitete Fassung konnte nicht erstellt werden. Das Original bleibt unverändert.',
  rating_criterion_invalid: 'Dieses Bewertungskriterium gibt es nicht.',
  rating_score_invalid: 'Eine Bewertung geht von 1 bis 5.',
  model_unknown: 'Dieses Modell kennt das Studio nicht.',
};
export const describeModelError = (error: unknown, fallback: string) =>
  error instanceof ApiError ? modelErrors[error.code] ?? fallback : fallback;

export async function loadRegistry(): Promise<Registry | undefined> {
  try { registry.value = await json<Registry>('/api/models'); } catch { /* the picker then offers only the automatic choice */ }
  return registry.value;
}
export const modelOf = (id: string | null | undefined) => registry.value?.models.find(item => item.id === id);
/** The router alias a chat answers with when a model is chosen for it, else undefined (the studio then keeps its role models). */
export const aliasOf = (id: string | null | undefined) => modelOf(id)?.alias as Alias | undefined;

export async function setChatModel(sessionId: string, modelId: string | null) {
  await post(`/api/sessions/${sessionId}/model`, { model_id: modelId });
}

export async function loadComparison(id: string): Promise<Comparison> {
  const found = await json<Comparison>(`/api/comparisons/${id}`);
  comparisons.set(id, found);
  return found;
}
export const cancelComparison = (id: string) => post(`/api/comparisons/${id}/cancel`, {});
export const retryComparison = (id: string) => post(`/api/comparisons/${id}/retry`, {});
export const revealComparison = async (id: string) => { const found = await post<Comparison>(`/api/comparisons/${id}/reveal`, {}); comparisons.set(id, found); return found; };
export async function rateRun(id: string, run: string, ratings: Record<string, { score: number | null }>) {
  const found = await post<Comparison>(`/api/comparisons/${id}/runs/${run}/ratings`, { ratings });
  comparisons.set(id, found);
  return found;
}
export async function variantOf(id: string, run: string, kind: 'audit' | 'revision') {
  const found = await post<Comparison>(`/api/comparisons/${id}/runs/${run}/${kind}`, {});
  comparisons.set(id, found);
  return found;
}

export async function setDefaultModel(id: string | null) {
  await post('/api/models/default', { model_id: id });
  await loadRegistry();
}
export async function verifyModel(id: string) {
  const found = await post<{ match: boolean }>(`/api/models/${id}/verify`, {});
  await loadRegistry();
  return found;
}
