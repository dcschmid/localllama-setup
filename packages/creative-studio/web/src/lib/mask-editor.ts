// The mask editor: mark the area of a picture that an edit may change.
//
// The mask is drawn on the whole original (at most 1024 px on the long side, same aspect ratio) and exported as a black-and-white PNG
// (white = change). The studio cuts it with the same crop box as the picture, so a mark lands on the same picture content.
// Pointer drawing has a keyboard alternative (arrow keys move the brush, Space stamps it, Shift+arrows paint).
import { esc } from './core';
import { details, showDialog } from './studio-ui';

export type MaskResult = { data: string; share: number; strokes: Stroke[] };
type Point = [number, number];
export type Stroke = { kind: 'clear' } | { kind: 'paint'; erase: boolean; size: number; points: Point[] };
type Tool = 'paint' | 'erase' | 'pan';
type Options = { url: string; width: number; height: number; initial?: Stroke[]; name?: string; confirm?: string; note?: string };

const LONG_SIDE = 1024;
const MAX_STROKES = 400;

const group = (label: string, body: string) => `<div class="mask-group" role="group" aria-label="${esc(label)}">${body}</div>`;
const tool = (id: string, label: string, pressed: boolean) => `<button type="button" class="button quiet" data-mask-tool="${id}" aria-pressed="${pressed}">${esc(label)}</button>`;
const act = (id: string, label: string) => `<button type="button" class="button quiet" data-mask="${id}">${esc(label)}</button>`;

/** Opens the editor in the shared dialog. Resolves with the mask when it is applied, with null when the reader leaves without applying it. */
export function openMaskEditor(options: Options): Promise<MaskResult | null> {
  const scale = Math.min(1, LONG_SIDE / Math.max(options.width, options.height));
  const cw = Math.max(1, Math.round(options.width * scale)), ch = Math.max(1, Math.round(options.height * scale));
  showDialog('Fläche markieren', `<div class="mask-editor">
    <p class="mask-intro">${esc(options.note ?? 'Male über die Fläche, die sich ändern soll. Alles andere bleibt Pixel für Pixel erhalten.')}</p>
    <div class="mask-bar">
      ${group('Werkzeug', tool('paint', 'Pinsel', true) + tool('erase', 'Radierer', false) + tool('pan', 'Verschieben', false))}
      <label class="mask-size">Pinselgröße <output id="mask-size-out"></output><input type="range" id="mask-size" min="4" max="${Math.round(Math.max(cw, ch) / 4)}" value="${Math.round(Math.max(cw, ch) / 25)}"></label>
      ${group('Ansicht', act('zoom-out', 'Verkleinern') + act('zoom-in', 'Vergrößern') + act('fit', 'Einpassen')
        + `<button type="button" class="button quiet" data-mask="preview" aria-pressed="false">Vorschau der Fläche</button>`)}
      ${group('Bearbeiten', act('undo', 'Rückgängig') + act('redo', 'Wiederholen') + act('clear', 'Markierung löschen') + act('reset', 'Zurücksetzen'))}
    </div>
    <div class="mask-stage" id="mask-stage" tabindex="0" role="group" style="aspect-ratio:${options.width}/${options.height};max-width:calc(60vh * ${options.width} / ${options.height})"
      aria-label="Zeichenfläche für ${esc(options.name ?? 'das Bild')}. Mit den Pfeiltasten bewegst du den Pinsel, mit der Leertaste malst du, mit Umschalt und Pfeiltasten malst du eine Linie, mit Plus und Minus zoomst du."
      aria-describedby="mask-share">
      <div class="mask-world" id="mask-world"><img id="mask-image" src="${esc(options.url)}" alt="" draggable="false"><canvas id="mask-view" width="${cw}" height="${ch}"></canvas></div>
      <span class="mask-cursor" id="mask-cursor" hidden></span>
    </div>
    <div class="mask-actions"><p id="mask-share" class="mask-share" role="status"></p>
      <div class="mask-buttons"><button class="button quiet" type="button" data-mask="cancel">Abbrechen</button>
        <button class="button primary" type="button" data-mask="apply" disabled>${esc(options.confirm ?? 'Markierung übernehmen')}</button></div></div>
  </div>`, true);

  const root = details.querySelector<HTMLElement>('.mask-editor')!;
  const q = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const stage = q('#mask-stage'), world = q('#mask-world'), view = q<HTMLCanvasElement>('#mask-view');
  const cursor = q('#mask-cursor'), shareText = q('#mask-share'), sizeInput = q<HTMLInputElement>('#mask-size'), sizeOut = q('#mask-size-out');
  const applyButton = q<HTMLButtonElement>('[data-mask="apply"]');
  const viewContext = view.getContext('2d')!;
  const mask = document.createElement('canvas');
  mask.width = cw; mask.height = ch;
  const maskContext = mask.getContext('2d', { willReadFrequently: true })!;

  let strokes: Stroke[] = (options.initial ?? []).slice(-MAX_STROKES);
  let undone: Stroke[] = [];
  let active: Extract<Stroke, { kind: 'paint' }> | undefined;
  let current: Tool = 'paint';
  let preview = false;
  let share = 0;
  let zoom = 1, tx = 0, ty = 0;
  let key: Point = [cw / 2, ch / 2];
  let panning: { x: number; y: number; tx: number; ty: number } | undefined;
  let settled = false;
  let frame = 0;

  const brush = () => Number(sizeInput.value);

  function drawStroke(stroke: Extract<Stroke, { kind: 'paint' }>) {
    maskContext.globalCompositeOperation = stroke.erase ? 'destination-out' : 'source-over';
    maskContext.strokeStyle = maskContext.fillStyle = '#fff';
    maskContext.lineWidth = stroke.size; maskContext.lineCap = maskContext.lineJoin = 'round';
    const [first, ...rest] = stroke.points;
    if (!first) return;
    if (!rest.length) { maskContext.beginPath(); maskContext.arc(first[0], first[1], stroke.size / 2, 0, Math.PI * 2); maskContext.fill(); return; }
    maskContext.beginPath(); maskContext.moveTo(first[0], first[1]);
    for (const point of rest) maskContext.lineTo(point[0], point[1]);
    maskContext.stroke();
  }

  function rebuild() {
    maskContext.globalCompositeOperation = 'source-over';
    maskContext.clearRect(0, 0, cw, ch);
    for (const stroke of strokes) { if (stroke.kind === 'clear') maskContext.clearRect(0, 0, cw, ch); else drawStroke(stroke); }
  }

  function measure() {
    const pixels = maskContext.getImageData(0, 0, cw, ch).data;
    let marked = 0;
    for (let i = 3; i < pixels.length; i += 4) if (pixels[i]! >= 128) marked += 1;
    share = marked / (cw * ch);
    shareText.textContent = share < 0.0005 ? 'Noch nichts markiert.' : `${(share * 100).toFixed(share < 0.1 ? 1 : 0).replace('.', ',')} % der Fläche markiert.`;
    applyButton.disabled = share < 0.0005;
    for (const [id, can] of [['undo', strokes.length > 0], ['redo', undone.length > 0], ['clear', share >= 0.0005]] as const) {
      q<HTMLButtonElement>(`[data-mask="${id}"]`).disabled = !can;
    }
  }

  function redraw() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      viewContext.globalCompositeOperation = 'source-over';
      viewContext.clearRect(0, 0, cw, ch);
      if (preview) { viewContext.fillStyle = '#000'; viewContext.fillRect(0, 0, cw, ch); }
      viewContext.drawImage(mask, 0, 0);
      viewContext.globalCompositeOperation = 'source-atop';
      viewContext.fillStyle = preview ? '#fff' : 'rgba(255, 64, 64, 0.55)';
      viewContext.fillRect(0, 0, cw, ch);
    });
  }

  const commit = () => { measure(); redraw(); };
  function push(stroke: Stroke) {
    strokes.push(stroke);
    if (strokes.length > MAX_STROKES) { strokes = strokes.slice(-MAX_STROKES); rebuild(); }   // the oldest strokes are baked in: the mask stays, undo reaches back this far
    undone = [];
  }

  function place() {
    world.style.transform = `translate(${tx}px, ${ty}px) scale(${zoom})`;
  }
  function limit() {
    const rect = stage.getBoundingClientRect();
    tx = Math.min(0, Math.max(rect.width * (1 - zoom), tx));
    ty = Math.min(0, Math.max(rect.height * (1 - zoom), ty));
  }
  function zoomBy(factor: number, cx?: number, cy?: number) {
    const rect = stage.getBoundingClientRect();
    const x = cx ?? rect.width / 2, y = cy ?? rect.height / 2;
    const next = Math.min(8, Math.max(1, zoom * factor));
    tx = x - (x - tx) * (next / zoom); ty = y - (y - ty) * (next / zoom);
    zoom = next; limit(); place();
  }

  const point = (event: { clientX: number; clientY: number }): Point => {
    const rect = view.getBoundingClientRect();                                  // includes zoom and pan
    return [(event.clientX - rect.left) * cw / rect.width, (event.clientY - rect.top) * ch / rect.height];
  };
  function showCursor(at: Point) {
    const rect = view.getBoundingClientRect(), stageRect = stage.getBoundingClientRect();
    cursor.hidden = current === 'pan';
    cursor.style.setProperty('--size', `${brush() * rect.width / cw}px`);
    cursor.style.left = `${rect.left - stageRect.left + at[0] * rect.width / cw}px`;
    cursor.style.top = `${rect.top - stageRect.top + at[1] * rect.height / ch}px`;
  }

  stage.addEventListener('pointerdown', event => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(event.pointerId);
    if (current === 'pan' || event.button === 1) { panning = { x: event.clientX, y: event.clientY, tx, ty }; return; }
    active = { kind: 'paint', erase: current === 'erase', size: brush(), points: [point(event)] };
    drawStroke(active); redraw();
    event.preventDefault();
  });
  stage.addEventListener('pointermove', event => {
    if (panning) { tx = panning.tx + event.clientX - panning.x; ty = panning.ty + event.clientY - panning.y; limit(); place(); return; }
    const at = point(event);
    if (event.pointerType !== 'touch') showCursor(at);
    if (!active) return;
    for (const sample of event.getCoalescedEvents?.() ?? [event]) active.points.push(point(sample));
    rebuildActive();
  });
  function rebuildActive() {
    if (!active) return;
    // Redraw only the new part: the last segment of the stroke.
    const points = active.points;
    const segment: Stroke = { ...active, points: points.slice(-3) };
    drawStroke(segment);
    redraw();
  }
  const finish = () => {
    if (panning) { panning = undefined; return; }
    if (!active) return;
    push(active); active = undefined; commit();
  };
  stage.addEventListener('pointerup', finish);
  stage.addEventListener('pointercancel', finish);
  stage.addEventListener('pointerleave', () => { if (!active) cursor.hidden = true; });
  stage.addEventListener('wheel', event => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15, event.clientX - rect.left, event.clientY - rect.top);
  }, { passive: false });

  // Keyboard alternative to drawing.
  stage.addEventListener('keydown', event => {
    const step = Math.max(1, Math.round(Math.max(cw, ch) / 60)) * (event.altKey ? 0.25 : 1);
    const move: Record<string, Point> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    if (event.key in move) {
      event.preventDefault();
      const delta = move[event.key]!;
      const next: Point = [Math.min(cw, Math.max(0, key[0] + delta[0])), Math.min(ch, Math.max(0, key[1] + delta[1]))];
      if (event.shiftKey && current !== 'pan') {
        const stroke: Extract<Stroke, { kind: 'paint' }> = { kind: 'paint', erase: current === 'erase', size: brush(), points: [key, next] };
        drawStroke(stroke); push(stroke); commit();
      }
      key = next; showCursor(key);
      return;
    }
    if ((event.key === ' ' || event.key === 'Enter') && current !== 'pan') {
      event.preventDefault();
      const stroke: Extract<Stroke, { kind: 'paint' }> = { kind: 'paint', erase: current === 'erase', size: brush(), points: [key] };
      drawStroke(stroke); push(stroke); commit();
    } else if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(1.25); }
    else if (event.key === '-') { event.preventDefault(); zoomBy(1 / 1.25); }
    else if (event.key === '0') { event.preventDefault(); zoom = 1; tx = ty = 0; place(); }
    else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); (event.shiftKey ? redo : undo)(); }
  });
  stage.addEventListener('focus', () => { if (current !== 'pan') showCursor(key); });
  stage.addEventListener('blur', () => { cursor.hidden = true; });

  function undo() { const last = strokes.pop(); if (!last) return; undone.push(last); rebuild(); commit(); }
  function redo() { const next = undone.pop(); if (!next) return; strokes.push(next); rebuild(); commit(); }

  sizeInput.addEventListener('input', () => { sizeOut.textContent = `${Math.round(brush() / Math.max(cw, ch) * 100)} %`; showCursor(key); });
  sizeOut.textContent = `${Math.round(brush() / Math.max(cw, ch) * 100)} %`;

  const initial = strokes.slice();
  let onClose: (() => void) | undefined;
  const settle = (result: MaskResult | null, resolve: (value: MaskResult | null) => void) => {
    if (settled) return;
    settled = true;
    cancelAnimationFrame(frame);
    if (onClose) details.removeEventListener('close', onClose);
    resolve(result);
  };

  return new Promise(resolve => {
    root.addEventListener('click', event => {
      const target = (event.target as Element).closest<HTMLButtonElement>('button[data-mask], button[data-mask-tool]');
      if (!target || target.disabled) return;
      if (target.dataset.maskTool) {
        current = target.dataset.maskTool as Tool;
        for (const item of root.querySelectorAll<HTMLElement>('[data-mask-tool]')) item.setAttribute('aria-pressed', String(item === target));
        stage.dataset.tool = current;
        cursor.hidden = current === 'pan';
        return;
      }
      switch (target.dataset.mask) {
        case 'undo': undo(); break;
        case 'redo': redo(); break;
        case 'clear': push({ kind: 'clear' }); rebuild(); commit(); break;
        case 'reset': strokes = initial.slice(); undone = []; zoom = 1; tx = ty = 0; rebuild(); commit(); place(); break;
        case 'zoom-in': zoomBy(1.25); break;
        case 'zoom-out': zoomBy(1 / 1.25); break;
        case 'fit': zoom = 1; tx = ty = 0; place(); break;
        case 'preview':
          preview = !preview;
          target.setAttribute('aria-pressed', String(preview));
          stage.dataset.preview = String(preview);
          redraw();
          break;
        case 'cancel': details.close(); break;
        case 'apply': {
          if (share < 0.0005) return;
          const out = document.createElement('canvas');
          out.width = cw; out.height = ch;
          const context = out.getContext('2d')!;
          context.fillStyle = '#000'; context.fillRect(0, 0, cw, ch);
          context.drawImage(mask, 0, 0);
          const data = out.toDataURL('image/png').split(',', 2)[1] ?? '';
          settle({ data, share, strokes: strokes.slice() }, resolve);
          details.close();
          break;
        }
      }
    });
    // The "close" of a dialog that was shut just before this one opened arrives late: only a close of THIS dialog ends the editor.
    onClose = () => { if (!details.open) settle(null, resolve); };
    details.addEventListener('close', onClose);
    rebuild(); measure(); redraw(); place();
    stage.focus({ preventScroll: true });
  });
}
