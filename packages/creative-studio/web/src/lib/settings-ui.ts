// System status for the settings page: which local services answer, which writing profiles exist and what the
// browser knows about running jobs. Every line comes from `GET /api/status` or the task store.
import { api, esc } from './core';
import { store } from './tasks';

type Upstream = { service: string; ok: boolean; error?: string };
export type StudioStatus = { upstream: Upstream[]; aliases: string[] };

const services: Record<string, { name: string; purpose: string; down: string }> = {
  'llama-cpp-router': { name: 'Schreib- und Chatmodelle', purpose: 'llama.cpp-Router für Chat, Schreiben, Prüfen und Recherche.',
    down: 'Texte, Chats und Recherchen können gerade nicht erzeugt werden. Gespeicherte Inhalte bleiben lesbar.' },
  'local-image-ai': { name: 'Bilddienst', purpose: 'Lokaler Image-AI-Dienst für Bilder und Kapitelillustrationen.',
    down: 'Bildaufträge warten, bis der Dienst wieder erreichbar ist. Bereits erzeugte Bilder bleiben erhalten.' },
  'websearch-mcp': { name: 'Websuche', purpose: 'Quellensuche für Deep Research und Artikel.',
    down: 'Recherchen können keine neuen Quellen abrufen, bis die Websuche wieder erreichbar ist.' },
};

export function statusMarkup(status: StudioStatus) {
  const rows = status.upstream.map(item => {
    const info = services[item.service] ?? { name: item.service, purpose: '', down: 'Der Dienst antwortet nicht.' };
    const tone = item.ok ? 'ok' : 'bad';
    return `<li class="svc"><div><strong>${esc(info.name)}</strong>${info.purpose ? `<p class="svc-purpose">${esc(info.purpose)}</p>` : ''}</div>
      <p class="status-pill" data-tone="${tone}"><span class="glyph" aria-hidden="true">${item.ok ? '✓' : '✕'}</span><strong>${item.ok ? 'Bereit' : 'Nicht erreichbar'}</strong></p>
      ${item.ok ? '' : `<p class="svc-down">${esc(info.down)}</p>`}</li>`;
  }).join('');
  const summary = store.summary;
  const jobs = summary.active ? `${summary.running} laufen${summary.waiting ? `, ${summary.waiting} warten` : ''}${summary.paused ? `, ${summary.paused} pausiert` : ''}${summary.attention ? `, ${summary.attention} brauchen deine Entscheidung` : ''}`
    : 'Zurzeit läuft kein Auftrag.';
  const link = store.connection === 'lost' ? 'unterbrochen. Aufträge laufen im Backend weiter.' : store.connection === 'live' ? 'live' : 'Abfrage alle paar Sekunden';
  return `<ul class="plain-list svc-list">${rows}</ul>
    <dl class="svc-facts"><dt>Aufträge</dt><dd>${esc(jobs)}</dd><dt>Verbindung dieses Fensters</dt><dd>${esc(link)}</dd>
      <dt>Schreibprofile</dt><dd>${status.aliases.map(esc).join(' · ')}</dd></dl>`;
}

export async function loadSystemStatus(target: HTMLElement | null) {
  if (!target) return;
  try {
    const status = await api.status() as StudioStatus;
    if (target.isConnected) target.innerHTML = statusMarkup(status);
  } catch {
    if (target.isConnected) target.innerHTML = '<p class="inline-message" data-tone="warn">Der Studio-Status konnte nicht abgerufen werden. Das Backend antwortet gerade nicht.</p>';
  }
}
