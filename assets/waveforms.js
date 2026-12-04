/* El Paso Seismic Network — shared waveform drawing.
 *
 * Split out of site.js so more than one page can draw traces. index.html
 * uses it for the detail panel; event.html uses it for the full-page view
 * and borrows its helpers for the record section. It owns nothing
 * page-specific: no map, no event list, no routing.
 *
 * What it draws: a stack of seismograms on ONE common time axis, with a
 * toolbar (full record / arrivals, seconds / UTC), drag-to-zoom, picks,
 * optional move-out guides, and a labelled axis under the stack. Colours
 * come from CSS custom properties so the plots follow the page theme.
 *
 * Load this FIRST on any page that shows a waveform. waves.js (the
 * interactive explainer) reads `currentEvent`, `viewWindow()` and
 * `waveDragEnded` from here.
 */

const TYPE_CLASS = { quarry_blast: 'blast', earthquake: 'eq' };

/* Event type in the reader's language. Keep calling this rather than
 * caching the string — it has to change when the language toggles. */
const typeLabel = kind =>
  kind === 'earthquake' ? t('type.quake') : t('type.blast');

/* The two validated categorical slots — see charts.js and the README. */
const BLAST = '#2f6db5', QUAKE = '#d6452b';

/* Rg is switched off for now. Flip this back to true to restore it
 * everywhere — the move-out guide below, and the Rg window in the
 * interactive wave explainer (waves.js reads this flag). The explainer
 * SECTION was removed from index.html and would need putting back too. */
const SHOW_RG = false;

/* Move-out guides: typical local speeds, LINED UP WITH THIS EVENT's picks.
 *
 * The catalog origin times are early. Locations come from a deliberately
 * slow homogeneous model with free depth, so many blasts solve several km
 * deep with an origin time ~1.4 s before the real one. A line through
 * (0 s, 0 km) then has to be fitted absurdly slow to reach the picks at
 * all (it was 3.94 / 2.53 km/s), and it still crosses them at the wrong
 * slope. Fitting a common slope plus one time shift per event to all
 * 587 picks (2026-11-06) gives:
 *
 *   through the origin      P 4.32  S 2.56 km/s   median |miss| 0.68 s
 *   slope + event shift     P 5.8   S 3.1  km/s   median |miss| 0.28 s
 *
 * So the guides use 5.8 / 3.1 and start at guideShift(ev): the median of
 * (pick time - distance / speed) over the event's own picks. The guides
 * then follow the dots with a physical slope, and the page says how far
 * after the catalog origin time they start.
 *
 * SP_K is the single-station distance rule, distance ≈ (S−P) × SP_K,
 * fitted directly against 88 station pairs. S−P does not depend on the
 * origin time, so it is unaffected by the shift.
 *
 * REFIT these if the catalog grows substantially — see the README. */
const V_P = 5.8, V_S = 3.1, SP_K = 5.66;
const DEFAULT_SHIFT = 1.4;   // catalog median, for an event with no usable picks

function guideShift(ev) {
  if (!ev) return 0;
  const dist = Object.fromEntries((ev.traces || []).map(tr => [tr.station, tr.distance_km]));
  const r = (ev.picks || [])
    .filter(p => dist[p.station] != null && (p.phase === 'P' || p.phase === 'S'))
    .map(p => p.t - dist[p.station] / (p.phase === 'P' ? V_P : V_S))
    .sort((a, b) => a - b);
  if (!r.length) return DEFAULT_SHIFT;
  const m = r.length >> 1;
  return r.length % 2 ? r[m] : (r[m - 1] + r[m]) / 2;
}

/* `key` names the colour slot in plotColors(); predicted arrivals are
 * drawn in their own hues (teal / amber) so they can never be mistaken
 * for the analyst's red / green picks. */
const GUIDES = [
  { name: 'P',  v: V_P, key: 'predP' },
  { name: 'S',  v: V_S, key: 'predS' },
  { name: 'Rg', v: 1.8, key: 'rg' },
].filter(g => g.name !== 'Rg' || SHOW_RG);

let currentEvent = null, showGuides = false;

async function loadJSON(path) {
  const r = await fetch(path);
  if (!r.ok) throw new Error(path + ' -> ' + r.status);
  return r.json();
}

// ── Colours ────────────────────────────────────────────────────────
// Read at draw time, so a theme switch only needs a redraw.
function plotColors() {
  const cs = getComputedStyle(document.documentElement);
  const v = (name, fb) => (cs.getPropertyValue(name) || '').trim() || fb;
  return {
    bg:    v('--plot-bg',       '#ffffff'),
    ink:   v('--plot-ink',      '#1a1f26'),
    grid:  v('--plot-grid',     '#e8ebee'),
    zero:  v('--plot-zero',     '#d5d9de'),
    axis:  v('--plot-axis-ink', '#5f6873'),
    label: v('--plot-label-bg', 'rgba(255,255,255,.85)'),
    pickP: v('--p-ink',         '#b32b2b'),
    pickS: v('--s-ink',         '#17803a'),
    predP: v('--pred-p',        '#1f7f93'),
    predS: v('--pred-s',        '#a8701a'),
    rg:    v('--rg-wave',       '#ffd23f'),
    mono:  v('--mono', 'ui-monospace, Menlo, monospace'),
  };
}

// ── The time window ────────────────────────────────────────────────
// Every trace in the stack, and the record section, share ONE window.
// Each trace carries its own t0/dt, so the window is in event time and
// each canvas maps it independently — a station with a shorter archive
// window simply stops early instead of being stretched to fit.
const VIEW = { mode: 'full', t0: null, t1: null };   // mode: full | arrivals | custom
const MIN_SPAN = 0.5;                                  // seconds; below this the bins are the data
let axisMode = 'rel';                                  // rel = seconds after origin, utc = clock
const viewListeners = [];
const onViewChange = fn => viewListeners.push(fn);
let lastRender = null, renderedEvent = null;
let waveDragEnded = false;   // waves.js skips the click that ends a drag

function fullWindow(ev) {
  const trs = ev?.traces || [];
  if (!trs.length) return [-2, 18];
  return [
    Math.min(...trs.map(tr => tr.t0)),
    Math.max(...trs.map(tr => tr.t0 + tr.dt * tr.minmax.length)),
  ];
}

// From a second before the first arrival to a little after the last one,
// so the P–S move-out fills the plot instead of a fifth of it.
function arrivalsWindow(ev) {
  const [f0, f1] = fullWindow(ev);
  const times = (ev?.picks || []).map(p => p.t);
  let a, b;
  if (times.length) {
    a = Math.min(...times); b = Math.max(...times);
  } else {
    const d = (ev?.traces || []).map(tr => tr.distance_km);
    const s = guideShift(ev);
    a = s + Math.min(...d) / V_P; b = s + Math.max(...d) / V_S;
  }
  const pad = Math.max(1.5, (b - a) * 0.6);
  return [Math.max(f0, a - 1), Math.min(f1, b + pad)];
}

function viewWindow() {
  const [f0, f1] = fullWindow(currentEvent);
  if (VIEW.mode === 'full' || VIEW.t0 == null) return [f0, f1];
  return [Math.max(f0, VIEW.t0), Math.min(f1, VIEW.t1)];
}

function setView(mode, t0, t1) {
  if (mode === 'arrivals') [t0, t1] = arrivalsWindow(currentEvent);
  if (mode !== 'full' && t1 - t0 < MIN_SPAN) {
    const m = (t0 + t1) / 2; t0 = m - MIN_SPAN / 2; t1 = m + MIN_SPAN / 2;
  }
  VIEW.mode = mode; VIEW.t0 = t0; VIEW.t1 = t1;
  rerenderWaves();
}

function setAxisMode(mode) {
  axisMode = mode === 'utc' ? 'utc' : 'rel';
  rerenderWaves();
}

function rerenderWaves() {
  if (lastRender) renderWaves(lastRender.host, lastRender.height);
  for (const fn of viewListeners) fn();
}

// A theme switch changes every plot colour: redraw rather than restyle.
new MutationObserver(() => { if (currentEvent) rerenderWaves(); })
  .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

// ── Axis helpers (shared with the record section) ──────────────────
const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60];

function axisTicks(v0, v1, cssWidth) {
  const span = v1 - v0;
  const step = TICK_STEPS.find(s => cssWidth * s / span >= 64) || 60;
  const ticks = [];
  for (let k = Math.ceil(v0 / step - 1e-9); k * step <= v1 + 1e-9; k++) ticks.push(+(k * step).toFixed(3));
  return { step, ticks };
}

// Date parsing is only guaranteed to three fractional digits.
const originMs = ev => new Date(String(ev.time).replace(/(\.\d{3})\d+/, '$1')).getTime();

function axisLabel(t, step) {
  if (axisMode === 'utc' && currentEvent?.time) {
    const d = new Date(originMs(currentEvent) + t * 1000);
    const two = n => String(n).padStart(2, '0');
    let s = `${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
    if (step < 1) s += '.' + Math.round(d.getUTCMilliseconds() / 100) % 10;
    return s;
  }
  return (step < 1 ? t.toFixed(1) : String(t)) + ' s';
}

const axisTitle = () => axisMode === 'utc' ? 'UTC' : t('wave.axisRel');

// One wiggle. Each bin holds [min, max]; drawn as an alternating polyline
// inside the bin so it reads as a seismogram at any zoom: an envelope when
// bins are sub-pixel, a wiggle once they are not.
function tracePath(ctx, tr, xOf, yc, amp, v0, v1) {
  const mm = tr.minmax, n = mm.length, dt = tr.dt;
  const i0 = Math.max(0, Math.floor((v0 - tr.t0) / dt) - 1);
  const i1 = Math.min(n - 1, Math.ceil((v1 - tr.t0) / dt) + 1);
  if (i1 < i0) return;
  const w = xOf(tr.t0 + dt) - xOf(tr.t0);
  const q = Math.min(w * 0.25, 2);
  ctx.beginPath();
  for (let i = i0; i <= i1; i++) {
    const xc = xOf(tr.t0 + (i + 0.5) * dt);
    ctx.lineTo(xc - q, yc - mm[i][0] * amp);
    ctx.lineTo(xc + q, yc - mm[i][1] * amp);
  }
  ctx.stroke();
}

// A small text label with a backing pill, for legibility over a trace.
function pillText(ctx, text, x, y, color, bg, align = 'left') {
  const dpr = window.devicePixelRatio || 1;
  const w = ctx.measureText(text).width + 6 * dpr, h = 13 * dpr;
  const x0 = align === 'right' ? x - w : x;
  ctx.fillStyle = bg;
  ctx.fillRect(x0, y - 10 * dpr, w, h);
  ctx.fillStyle = color;
  ctx.textAlign = 'left';
  ctx.fillText(text, x0 + 3 * dpr, y);
}

// ── One trace, one canvas ──────────────────────────────────────────
function drawTrace(canvas, trace, picks, height = 84) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth;
  const W = cssW * dpr, H = height * dpr;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const c = plotColors();
  const [v0, v1] = viewWindow();
  const xOf = t => W * (t - v0) / (v1 - v0);
  const mid = H / 2, amp = H * 0.44;

  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, W, H);

  // time grid, on the same ticks as the axis under the stack
  ctx.strokeStyle = c.grid; ctx.lineWidth = dpr;
  for (const tk of axisTicks(v0, v1, cssW).ticks) {
    const x = Math.round(xOf(tk)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
  }
  ctx.strokeStyle = c.zero;
  ctx.beginPath(); ctx.moveTo(0, Math.round(mid) + 0.5); ctx.lineTo(W, Math.round(mid) + 0.5); ctx.stroke();

  // the seismogram
  ctx.strokeStyle = c.ink; ctx.lineWidth = dpr; ctx.lineJoin = 'round';
  tracePath(ctx, trace, xOf, mid, amp, v0, v1);

  ctx.font = `${10.5 * dpr}px ${c.mono}`;

  // predicted arrival for each phase, off by default (see GUIDES)
  if (showGuides) {
    for (const g of GUIDES) {
      const x = xOf(guideShift(currentEvent) + trace.distance_km / g.v);
      if (x < 0 || x > W) continue;
      ctx.strokeStyle = c[g.key]; ctx.lineWidth = dpr;
      ctx.setLineDash([3 * dpr, 3 * dpr]);
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
      ctx.setLineDash([]);
      pillText(ctx, g.name, x + 3 * dpr, 12 * dpr, c[g.key], c.label);
    }
  }

  // the analyst's picks for this station: P solid, S dashed
  for (const p of picks.filter(p => p.station === trace.station)) {
    const x = xOf(p.t);
    if (x < 0 || x > W) continue;
    const hue = p.phase === 'P' ? c.pickP : c.pickS;
    ctx.strokeStyle = hue; ctx.lineWidth = 1.5 * dpr;
    ctx.setLineDash(p.phase === 'P' ? [] : [5 * dpr, 3 * dpr]);
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke();
    ctx.setLineDash([]);
    pillText(ctx, p.phase, x + 3 * dpr, H - 5 * dpr, hue, c.label);
  }
}

// ── The axis under the stack ───────────────────────────────────────
function drawAxis(canvas, height = 26) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth;
  const W = cssW * dpr, H = height * dpr;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const c = plotColors();
  const [v0, v1] = viewWindow();
  const xOf = t => W * (t - v0) / (v1 - v0);
  const { step, ticks } = axisTicks(v0, v1, cssW);

  ctx.fillStyle = c.bg; ctx.fillRect(0, 0, W, H);
  ctx.font = `${10.5 * dpr}px ${c.mono}`;
  ctx.fillStyle = c.axis;

  // the title sits at the right end; tick labels keep clear of it. On a
  // narrow plot it would crowd them out, so it goes and the units on the
  // tick labels carry the meaning.
  let title = axisTitle();
  let titleW = ctx.measureText(title).width;
  if (titleW > W * 0.34) { title = axisMode === 'utc' ? 'UTC' : ''; titleW = ctx.measureText(title).width; }
  ctx.textAlign = 'right';
  if (title) ctx.fillText(title, W - 6 * dpr, 18 * dpr);

  ctx.strokeStyle = c.axis; ctx.lineWidth = dpr;
  for (const tk of ticks) {
    const x = Math.round(xOf(tk)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 5 * dpr); ctx.stroke();
    const label = axisLabel(tk, step);
    const lw = ctx.measureText(label).width;
    if (x + lw / 2 > W - titleW - 14 * dpr) continue;
    ctx.textAlign = x - lw / 2 < 0 ? 'left' : 'center';
    ctx.fillText(label, x - lw / 2 < 0 ? 2 * dpr : x, 18 * dpr);
  }
}

// ── Toolbar ────────────────────────────────────────────────────────
function buildToolbar() {
  const bar = document.createElement('div');
  bar.className = 'wave-toolbar';
  const seg = (label, items, attr, current) => {
    const g = document.createElement('div');
    g.className = 'wave-seg'; g.setAttribute('role', 'group');
    g.setAttribute('aria-label', label);
    for (const [val, text] of items) {
      const b = document.createElement('button');
      b.type = 'button'; b.dataset[attr] = val; b.textContent = text;
      b.classList.toggle('on', val === current);
      b.setAttribute('aria-pressed', val === current ? 'true' : 'false');
      g.appendChild(b);
    }
    return g;
  };
  const viewSel = VIEW.mode === 'custom' ? null : VIEW.mode;
  bar.appendChild(seg(t('wave.windowLabel'),
    [['full', t('wave.full')], ['arrivals', t('wave.arrivals')]], 'view', viewSel));
  bar.appendChild(seg(t('wave.axisLabel'),
    [['rel', t('wave.secs')], ['utc', 'UTC']], 'axis', axisMode));

  if (VIEW.mode === 'custom') {
    const [v0, v1] = viewWindow();
    const chip = document.createElement('button');
    chip.type = 'button'; chip.className = 'chip wave-zoom-chip';
    chip.dataset.view = 'full';
    chip.title = t('wave.resetZoom');
    chip.innerHTML = `${v0.toFixed(1)} – ${v1.toFixed(1)} s <span aria-hidden="true">×</span>` +
      `<span class="sr-only">${t('wave.resetZoom')}</span>`;
    bar.appendChild(chip);
  }

  const note = document.createElement('span');
  note.className = 'wave-norm';
  note.textContent = t('wave.norm');
  bar.appendChild(note);
  return bar;
}

// ── Zoom by dragging (mouse / pen; touch keeps scrolling the page) ──
const zoomWired = new Set();

function wireZoom(host) {
  if (zoomWired.has(host.id)) return;
  zoomWired.add(host.id);
  let drag = null;
  const clamp = f => Math.max(0, Math.min(1, f));
  const selects = () => host.querySelectorAll('.wave-select');

  host.addEventListener('click', e => {
    const b = e.target.closest('button[data-view], button[data-axis]');
    if (!b) return;
    if (b.dataset.view) setView(b.dataset.view);
    else setAxisMode(b.dataset.axis);
  });

  host.addEventListener('pointerdown', e => {
    if (e.pointerType === 'touch' || e.button !== 0) return;
    const plot = e.target.closest('.trace-plot');
    if (!plot) return;
    drag = { plot, x0: e.clientX, moved: false, a: 0, b: 0 };
    try { plot.setPointerCapture(e.pointerId); } catch { /* not fatal */ }
  });

  host.addEventListener('pointermove', e => {
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientX - drag.x0) < 6) return;
    drag.moved = true;
    const r = drag.plot.getBoundingClientRect();
    drag.a = clamp((Math.min(drag.x0, e.clientX) - r.left) / r.width);
    drag.b = clamp((Math.max(drag.x0, e.clientX) - r.left) / r.width);
    for (const s of selects()) {
      s.style.left = (drag.a * 100).toFixed(2) + '%';
      s.style.width = ((drag.b - drag.a) * 100).toFixed(2) + '%';
      s.hidden = false;
    }
  });

  const finish = apply => e => {
    if (!drag) return;
    const d = drag; drag = null;
    for (const s of selects()) s.hidden = true;
    if (!d.moved || !apply) return;
    waveDragEnded = true;                 // the click that follows is not a click
    setTimeout(() => { waveDragEnded = false; }, 0);
    const [v0, v1] = viewWindow();
    setView('custom', v0 + d.a * (v1 - v0), v0 + d.b * (v1 - v0));
  };
  host.addEventListener('pointerup', finish(true));
  host.addEventListener('pointercancel', finish(false));

  host.addEventListener('dblclick', e => {
    if (e.target.closest('.trace-plot') && VIEW.mode !== 'full') setView('full');
  });
}

// ── The stack of traces ────────────────────────────────────────────
// Traces come sorted by distance, so the stack doubles as a small record
// section: the further down you read, the further the station.
function renderWaves(hostId = 'detail-waves', height = 84) {
  const waves = document.getElementById(hostId);
  if (!waves || !currentEvent) return;
  lastRender = { host: hostId, height };
  if (renderedEvent !== currentEvent) {      // a new event starts at full width
    renderedEvent = currentEvent;
    VIEW.mode = 'full'; VIEW.t0 = VIEW.t1 = null;
  }
  waves.innerHTML = '';
  if (!currentEvent.traces.length) return;

  waves.appendChild(buildToolbar());
  const stack = document.createElement('div');
  stack.className = 'wave-stack';
  waves.appendChild(stack);

  currentEvent.traces.forEach((tr, i) => {
    const div = document.createElement('div');
    div.className = 'trace';
    // waves.js reads the index back to find this trace's timing + picks
    div.dataset.idx = i;
    div.tabIndex = 0;
    div.setAttribute('role', 'button');
    div.setAttribute('aria-label',
      `Waveform from station ${tr.network}.${tr.station}, ${tr.distance_km} ` +
      `kilometres away. Explore what each part of this wave is.`);
    div.innerHTML =
      `<div class="trace-plot" style="height:${height}px">` +
        `<canvas></canvas>` +
        `<div class="trace-label"><b>${tr.station}</b> ${tr.network} · ${tr.distance_km} km</div>` +
        `<div class="wave-region" hidden></div>` +
        `<div class="wave-select" hidden></div>` +
        `<div class="wave-cursor" hidden></div>` +
        `<div class="wave-readout" hidden></div>` +
      `</div>`;
    stack.appendChild(div);
    drawTrace(div.querySelector('canvas'), tr, currentEvent.picks, height);
  });

  const axis = document.createElement('div');
  axis.className = 'wave-axis';
  axis.innerHTML = '<canvas></canvas>';
  stack.appendChild(axis);
  drawAxis(axis.querySelector('canvas'));

  wireZoom(waves);
  if (typeof wireWaves === 'function') wireWaves(hostId);
}
