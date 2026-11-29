// Markup of editing pictures in the chat: the picture in the composer, the picture in a sent message, the result card,
// the comparison and the questions the studio asks before it starts. No state of its own: everything is passed in.
import { esc } from './core';
import { icon } from './icons';
import { button } from './studio-ui';
import { canDraw, duration, hasPicture, modeLabel, noteText, operationLabel, rootOf, treeOf,
  type Advanced, type Check, type EditOptions, type EditPreset, type EditSource, type Plan, type Version } from './image-edit';

const dims = (size: string | null | undefined) => esc((size ?? '').replace('x', ' × '));
const option = (value: string, label: string, selected: boolean, disabled = false) =>
  `<option value="${esc(value)}"${selected ? ' selected' : ''}${disabled ? ' disabled' : ''}>${esc(label)}</option>`;

/** The optional style: "Kein Preset" first, then what the current catalog offers. A preset is never claimed to edit when its model cannot. */
export function presetOptions(options: EditOptions | undefined, selected: string) {
  const list = options?.presets ?? [];
  const entry = (item: EditPreset) => {
    const only = item.available && !item.verified_modes.includes('img2img') ? ' (nur mit markierter Fläche)' : '';
    return option(`${item.kind}:${item.id}`, item.name + (item.available ? only : ' (nicht verfügbar)'), selected === `${item.kind}:${item.id}`, !item.available);
  };
  return `${option('', 'Kein Preset', !selected)}
    <optgroup label="Atelier-Stile">${list.filter(item => item.kind === 'atelier').map(entry).join('')}</optgroup>
    <optgroup label="Visual Profiles">${list.filter(item => item.kind === 'profile').map(entry).join('')}</optgroup>`;
}

type Tray = { preset: string; mask?: { share: number }; status: string; error: string; scope: string; advanced: Advanced };

/** What waits in the composer: the picture, the optional style and area, and what is happening with the file. */
export function composerTray(source: EditSource | undefined, options: EditOptions | undefined, tray: Tray) {
  if (!source && !tray.status && !tray.error) return '';
  const chosen = options?.presets.find(item => `${item.kind}:${item.id}` === tray.preset);
  const advanced = Object.keys(tray.advanced).length;
  return `<div class="attach" role="group" aria-label="Bildvorlage">
    ${source ? `<div class="attach-main"><figure class="attach-chip"><img src="${esc(source.url)}" alt="Vorlage${source.name ? ': ' + esc(source.name) : ''}">
        <figcaption><strong>${esc(source.name || (source.origin === 'generated' ? 'Erzeugtes Bild' : 'Bild'))}</strong>
        <span>${source.width} × ${source.height} · ${esc(source.aspect)}</span></figcaption></figure>
      <button type="button" class="icon-button attach-remove" data-action="remove-attachment" aria-label="Bild entfernen" title="Bild entfernen">${icon('x')}</button></div>
      <div class="attach-controls">
        <label class="attach-preset">Stil (optional)<select class="field" id="edit-preset" aria-describedby="edit-preset-note">${presetOptions(options, tray.preset)}</select></label>
        ${tray.mask
          ? `<span class="attach-mask" role="status">${icon('check')}Fläche markiert (${(tray.mask.share * 100).toFixed(tray.mask.share < 0.1 ? 1 : 0).replace('.', ',')} %)</span>
             ${button('edit-mask', 'Fläche ändern', 'pencil', 'button quiet')}${button('edit-mask-clear', 'Markierung entfernen', undefined, 'button quiet')}`
          : button('edit-mask', 'Fläche markieren', 'pencil', 'button quiet')}
        ${button('edit-advanced', advanced ? `Erweitert (${advanced})` : 'Erweitert', 'settings', 'button quiet')}
      </div>
      <p class="attach-note" id="edit-preset-note">${chosen ? esc(chosen.tip || chosen.name) + ' · ' : ''}Ein Preset ist freiwillig: Ohne Preset bestimmt allein deine Anweisung das Ergebnis.
        Das Seitenverhältnis ${esc(source.aspect)} bleibt erhalten, das Original wird nie überschrieben.${source.had_alpha ? ' Transparente Bereiche wurden weiß aufgefüllt.' : ''}</p>` : ''}
    ${tray.status ? `<p class="attach-status" role="status">${esc(tray.status)}</p>` : ''}
    ${tray.error ? `<p class="attach-error" role="alert">${esc(tray.error)}</p>` : ''}</div>`;
}

/** The picture a message was sent with. */
export function userImages(meta: Record<string, unknown> | undefined, list: Version[] | undefined) {
  const images = Array.isArray(meta?.images) ? (meta!.images as Array<{ version_id?: string }>) : [];
  if (!images.length) return '';
  const edit = (meta?.edit ?? {}) as { mask?: boolean; preset?: { name?: string } | null };
  return `<div class="msg-images">${images.map(item => {
    const version = list?.find(entry => entry.id === item.version_id);
    if (!version?.url) return '<p class="msg-image-wait">Vorlage wird geladen …</p>';
    return `<figure class="msg-image"><button type="button" class="image-button" data-action="cmp-open" data-value="${esc(version.id)}"
      aria-label="Vorlage ansehen und Versionen vergleichen: ${esc(version.label)}"><img src="${esc(version.url)}" alt="Vorlage: ${esc(version.label)}${version.size ? ', ' + dims(version.size) : ''}" loading="lazy"></button>
      <figcaption>Vorlage · ${esc(version.label)}${edit.mask ? ' · Fläche markiert' : ''}${edit.preset?.name ? ' · Stil ' + esc(edit.preset.name) : ''}</figcaption></figure>`;
  }).join('')}</div>`;
}

const mark = (state: Check['state']) => ({ ok: '✓', warn: '!', fail: '✕', info: 'i' })[state];
const stateName = (state: Check['state']) => ({ ok: 'bestanden', warn: 'Hinweis', fail: 'fehlgeschlagen', info: 'Information' })[state];

export function checksMarkup(checks: Check[]) {
  if (!checks.length) return '';
  const warn = checks.filter(item => item.state === 'warn').length, fail = checks.filter(item => item.state === 'fail').length;
  return `<details class="edit-checks" data-job-detail="checks"><summary>Prüfung · ${checks.length} Punkte${warn ? `, ${warn} Hinweis${warn === 1 ? '' : 'e'}` : ''}${fail ? `, ${fail} fehlgeschlagen` : ''}</summary>
    <ul>${checks.map(item => `<li data-state="${item.state}"><span class="check-mark" aria-hidden="true">${mark(item.state)}</span><span class="sr-only">${stateName(item.state)}: </span>${esc(item.text)}</li>`).join('')}</ul>
    <p class="edit-limits">Geprüft werden nur messbare Eigenschaften der Datei. Eine Prüfung von Anatomie, Gesichtern oder Bildqualität findet nicht statt.</p></details>`;
}

function facts(version: Version, plan: Plan | undefined) {
  const p = version.params, rows: Array<[string, string]> = [['Anweisung', version.instruction]];
  if (version.preset) rows.push(['Preset', version.preset.name]);
  rows.push(['Modell', plan ? `${plan.model_name} (${plan.model_reason})` : version.model ?? '']);
  if (version.mode) rows.push(['Modus', modeLabel[version.mode] ?? version.mode]);
  if (version.size) rows.push(['Größe', `${dims(version.size)}${plan ? ' · Seitenverhältnis ' + plan.fit.output_aspect : ''}`]);
  if (p.strength != null) rows.push(['Stärke', String(p.strength)]);
  if (version.mode === 'inpaint' && p.feather != null) rows.push(['Weicher Rand', `${p.feather} px`]);
  if (p.seed != null) rows.push(['Seed', String(p.seed)]);
  if (p.steps != null) rows.push(['Sampling', [`${p.steps} Schritte`, p.cfg_scale != null ? `CFG ${p.cfg_scale}` : '', p.sampler ?? ''].filter(Boolean).join(' · ')]);
  if (p.prompt) rows.push(['Prompt', p.prompt]);
  if (p.negative_prompt) rows.push(['Negativ-Prompt', p.negative_prompt]);
  if (p.seconds) rows.push(['Laufzeit', duration(p.seconds)]);
  rows.push(['Auftrag', version.job_id ?? '']);
  rows.push(['Erstellt', new Date(version.created * 1000).toLocaleString('de', { dateStyle: 'medium', timeStyle: 'short' })]);
  return `<dl class="imgd-facts">${rows.filter(([, value]) => value).map(([key, value]) => `<div><dt>${esc(key)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>`;
}

/** The card an edit shows in the chat: the live task while it runs, then the picture with what can be done next. */
export function editCard(version: Version | undefined, list: Version[], host: string) {
  if (!version) return '<p>Bildbearbeitung wird geladen …</p>';
  const plan = version.params.plan;
  const summary = plan ? `<p class="edit-summary">${esc(operationLabel[plan.operation] ?? 'Bild bearbeiten')} · ${esc(plan.model_name)} · ${esc(modeLabel[plan.mode] ?? plan.mode)} · ${dims(plan.size)}</p>` : '';
  const notes = plan?.notes.length ? `<ul class="edit-notes">${plan.notes.map(note => `<li>${esc(noteText[note] ?? note)}</li>`).join('')}</ul>` : '';
  const root = rootOf(list, version);
  if (version.state === 'waiting' || version.state === 'running') {
    return `<div class="edit-card" data-state="${version.state}">${host}${summary}${notes}
      ${button('cancel-image', 'Bearbeitung abbrechen', undefined, 'button quiet', version.job_id ?? '')}</div>`;
  }
  if (version.state === 'failed' || version.state === 'cancelled') {
    return `<div class="edit-card" data-state="${version.state}">${summary}
      <p class="inline-message" data-tone="${version.state === 'failed' ? 'bad' : 'warn'}">${version.state === 'cancelled' ? 'Die Bearbeitung wurde abgebrochen.' : esc(failureText(version.error))}
      Das Original und alle früheren Versionen sind unverändert.</p>
      <div class="editor-actions">${button('retry-edit', 'Mit neuem Seed erneut versuchen', 'refresh', 'button', version.id)}
        ${button('cmp-original', 'Original ansehen', undefined, 'button quiet', root.id)}</div></div>`;
  }
  const flagged = version.checks.some(item => item.state === 'warn');
  return `<div class="edit-card" data-state="completed">
    <figure class="image-result edit-result"><button type="button" class="image-button" data-action="cmp-open" data-value="${esc(version.id)}"
      aria-label="Bearbeitetes Bild mit Original vergleichen">${hasPicture(version) ? `<img src="${esc(version.url ?? '')}" alt="Bearbeitetes Bild (${esc(version.label)}): ${esc(version.instruction.slice(0, 140))}">` : 'Das Bild ist nicht mehr verfügbar.'}</button>
      <figcaption><strong>${esc(version.label)}</strong> · ${esc(plan?.model_name ?? version.model ?? '')} · ${esc(version.mode ?? '')} · ${dims(version.size)}${version.params.seconds ? ' · ' + duration(version.params.seconds) : ''}</figcaption></figure>
    ${flagged ? '<p class="inline-message" data-tone="warn">Die Prüfung hat einen Hinweis. Sieh dir das Ergebnis genau an.</p>' : ''}${notes}
    <div class="editor-actions">
      ${button('cmp-original', 'Original ansehen', undefined, 'button', root.id)}
      ${button('cmp-open', 'Vergleichen', undefined, 'button', version.id)}
      ${button('edit-from', 'Erneut bearbeiten', 'pencil', 'button', version.id)}
      ${version.url ? `<a class="button" href="${esc(version.url)}" download="${esc(version.download)}">Herunterladen</a>` : ''}
      ${version.atelier_image_id ? button('preview-image', 'In Bibliothek öffnen', 'library', 'button', version.atelier_image_id) : ''}
      ${button('retry-edit', 'Anderes Ergebnis (neuer Seed)', 'refresh', 'button quiet', version.id)}
      ${plan?.local_requested && version.mode === 'img2img' ? button('edit-with-mask', 'Gezielt wiederholen: Fläche markieren', 'pencil', 'button', version.id) : ''}
      ${version.mode === 'img2img' && version.params.strength != null && version.params.strength < 0.9
        ? button('retry-stronger', 'Stärker ändern', 'refresh', 'button quiet', version.id) : ''}</div>
    ${checksMarkup(version.checks)}
    <details class="plan-fold" data-job-detail="settings"><summary>Einstellungen dieser Version</summary>${facts(version, plan)}</details></div>`;
}

const failures: Record<string, string> = {
  image_check_failed: 'Das Ergebnis hat die Prüfung nicht bestanden (Datei, Größe oder Vorlage stimmten nicht).',
  image_auth_required: 'Der Bilddienst verlangt einen Zugangsschlüssel.',
  gpu_wait_timeout: 'Der Bilddienst blieb zu lange belegt.',
  image_job_not_found: 'Der Bilddienst kennt den Auftrag nicht mehr.',
};
export function failureText(error: string | null) {
  const code = (error ?? '').split(':')[0] ?? '';
  if (failures[code]) return failures[code]!;
  if (/service stopped/iu.test(error ?? '')) return 'Der Bilddienst wurde währenddessen neu gestartet. Der Auftrag wurde nicht wiederholt.';
  return error ? `Die Bearbeitung ist fehlgeschlagen (${error.slice(0, 160)}).` : 'Die Bearbeitung ist fehlgeschlagen.';
}

/** The comparison of two versions of one picture, with the whole tree next to it. */
export function compareMarkup(list: Version[], rootId: string, view: { left: string; right: string; mode: 'side' | 'slider'; zoomed: string }) {
  const tree = treeOf(list, rootId);
  const shown = tree.filter(hasPicture);
  const by = (id: string) => shown.find(item => item.id === id) ?? shown[0];
  const left = by(view.left), right = by(view.right);
  const choose = (name: string, label: string, selected: string) => `<div class="cmp-pick"><label for="cmp-${name}">${label}</label>
    <select class="field" id="cmp-${name}" data-cmp="${name}">${shown.map(item => option(item.id, `${item.label}${item.instruction ? ' – ' + item.instruction.slice(0, 50) : ''}`, item.id === selected)).join('')}</select></div>`;
  const picture = (item: Version, name: string) => `<figure class="cmp-figure"><figcaption>${esc(item.label)}${item.model ? ' · ' + esc(item.model) : ''}</figcaption>
    <button type="button" class="image-button cmp-zoom" data-action="cmp-zoom" data-value="${name}" aria-pressed="${view.zoomed === name}" aria-label="${view.zoomed === name ? 'Ansicht verkleinern' : 'Bild vergrößern'}: ${esc(item.label)}">
    <img src="${esc(item.url ?? '')}" alt="${esc(item.label)}${item.instruction ? ': ' + esc(item.instruction.slice(0, 100)) : ''}"></button></figure>`;
  const stage = !left || !right ? '<p>Es gibt noch kein Ergebnis zum Vergleichen.</p>' : view.mode === 'slider'
    ? `<div class="cmp-slider" data-zoomed="${view.zoomed}"><img class="cmp-under" src="${esc(right.url ?? '')}" alt="${esc(right.label)}">
        <img class="cmp-over" src="${esc(left.url ?? '')}" alt="${esc(left.label)}" id="cmp-over" style="clip-path: inset(0 50% 0 0)">
        <input type="range" id="cmp-range" min="0" max="100" value="50" aria-label="Regler zwischen ${esc(left.label)} (links) und ${esc(right.label)} (rechts)"></div>`
    : `<div class="cmp-side" data-zoomed="${view.zoomed}">${picture(left, 'left')}${picture(right, 'right')}</div>`;
  return `<div class="cmp">
    <div class="cmp-controls">${choose('left', 'Links', left?.id ?? '')}${choose('right', 'Rechts', right?.id ?? '')}
      <div class="mask-group" role="group" aria-label="Darstellung">
        <button type="button" class="button quiet" data-action="cmp-mode" data-value="side" aria-pressed="${view.mode === 'side'}">Nebeneinander</button>
        <button type="button" class="button quiet" data-action="cmp-mode" data-value="slider" aria-pressed="${view.mode === 'slider'}">Schieberegler</button></div></div>
    ${stage}
    <h3 class="cmp-heading">Versionen</h3>
    <ul class="cmp-tree">${tree.map(item => `<li style="--depth:${item.depth}" data-state="${item.state}"><div class="cmp-row">
      <span class="cmp-name"><strong>${esc(item.label)}</strong>${item.instruction ? ' – ' + esc(item.instruction.slice(0, 90)) : ''}
        <small>${item.kind === 'edit' ? esc([item.model, item.mode, dims(item.size)].filter(Boolean).join(' · ')) + (item.state !== 'completed' ? ' · ' + (({ waiting: 'wartet', running: 'läuft', failed: 'fehlgeschlagen', cancelled: 'abgebrochen' } as Record<string, string>)[item.state] ?? item.state) : '') : (dims(item.size) || 'Vorlage')}</small></span>
      <span class="cmp-buttons">${hasPicture(item) ? `${button('cmp-set-left', 'Links', undefined, 'button quiet', item.id)}${button('cmp-set-right', 'Rechts', undefined, 'button quiet', item.id)}
        <a class="button quiet" href="${esc(item.url ?? '')}" download="${esc(item.download)}" aria-label="${esc(item.label)} herunterladen">Herunterladen</a>
        ${button('edit-from', 'Weiter bearbeiten', 'pencil', 'button quiet', item.id)}` : ''}</span></div></li>`).join('')}</ul>
    ${right && right.kind === 'edit' ? `<h3 class="cmp-heading">Einstellungen von ${esc(right.label)}</h3>${facts(right, right.params.plan)}${checksMarkup(right.checks)}` : ''}
    <div class="editor-actions cmp-foot">${button('cmp-original', 'Zum Original zurückkehren', 'left', 'button', rootId)}</div></div>`;
}

/** The question for a local instruction without a marked area: the studio does not pretend it can isolate an object by words alone. */
export function needsMaskMarkup(source: EditSource, operation: string | undefined) {
  const what = operation ? (operationLabel[operation] ?? 'Diese Änderung') : 'Diese Änderung';
  return `<div class="needs-mask"><p>Für „${esc(what)}“ brauche ich eine markierte Fläche. Ein Text allein beschreibt keine genaue Pixelmaske, und ohne Markierung kann das Modell auch Bereiche verändern, die gleich bleiben sollen.</p>
    <p class="attach-note">Mit Markierung bleibt alles außerhalb der Fläche Pixel für Pixel erhalten. Das prüft das Studio nach dem Ergebnis.</p>
    <div class="editor-actions">${canDraw() ? button('needs-mask-draw', 'Fläche markieren', 'pencil', 'button primary') : ''}
      ${button('needs-mask-global', 'Ganzes Bild bearbeiten (kann auch anderes verändern)', undefined, 'button')}
      ${button('needs-mask-cancel', 'Abbrechen', undefined, 'button quiet')}</div>
    <p class="sr-only">Vorlage: ${source.width} × ${source.height}</p></div>`;
}

/** The settings most people never need: model, size, strength, edge, seed and the prompt the studio built. */
export function advancedFields(options: EditOptions | undefined, value: Advanced) {
  const models = (options?.models ?? []).filter(item => item.installed);
  const field = (id: string, label: string, control: string, hint = '') => `<label for="${id}">${label}</label>${control}${hint ? `<p class="field-hint">${hint}</p>` : ''}`;
  return `<p class="field-hint">Meist brauchst du nichts davon. Leere Felder übernimmt das Studio selbst.</p>
    ${field('adv-model', 'Modell', `<select class="field" id="adv-model" name="model">${option('', 'Automatisch wählen', !value.model)}${models.map(item =>
      option(item.id, `${item.name}${item.verified.length ? '' : ' (Bearbeitung nicht verifiziert)'}`, item.id === value.model, !item.verified.length)).join('')}</select>`,
      'Nur Modelle mit lokal verifiziertem Bearbeitungsmodus sind wählbar.')}
    ${field('adv-strength', 'Stärke (0 = Bild beibehalten, 1 = frei gestalten)', `<input class="field" id="adv-strength" name="strength" type="number" min="0" max="1" step="0.05" value="${value.strength ?? ''}" placeholder="automatisch">`,
      'Wird nur gesendet, wenn das gewählte Modell eine Stärke kennt.')}
    ${field('adv-feather', 'Weicher Rand der Markierung in Pixeln', `<input class="field" id="adv-feather" name="feather" type="number" min="0" max="32" step="1" value="${value.feather ?? ''}" placeholder="8">`)}
    ${field('adv-seed', 'Seed', `<input class="field" id="adv-seed" name="seed" type="number" min="0" max="2147483647" value="${value.seed ?? ''}" placeholder="zufällig">`)}
    ${field('adv-prompt', 'Eigener Prompt (ersetzt den vom Studio gebauten)', `<textarea class="field" id="adv-prompt" name="prompt" rows="3" maxlength="2800" placeholder="leer lassen für automatisch">${esc(value.prompt ?? '')}</textarea>`,
      'Beschreibe das gewünschte Ergebnis, nicht die Änderung.')}
    ${(options?.modes?.inpaint ?? 0) ? '' : '<p class="inline-message" data-tone="warn">Für Flächenbearbeitung (Inpainting) ist derzeit kein Modell lokal verifiziert.</p>'}`;
}

