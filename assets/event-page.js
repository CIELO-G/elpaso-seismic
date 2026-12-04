/* El Paso Seismic Network — the single-event page.
 *
 * Reads an event id from the URL hash (event.html#ep20251122T095208) and
 * gives that one event the room the sidebar panel can't: a proper record
 * section, every trace at full height, the picks, and the distance working.
 *
 * Loads waveforms.js and waves.js, NOT site.js — there is no catalog map
 * here, and site.js builds one unconditionally.
 *
 * Links from before 2026-10-16 carry the old positional ids
 * (#ep20251122-0001); data/aliases.json maps them to the current ones.
 */

const EV_TZ = 'America/Denver';
const RECORD_H = 420;          // css px for the record-section canvas
const LEGACY_ID = /^[a-z]{2}\d{8}-\d{4}$/;

const localFmt = () => new Intl.DateTimeFormat(
  document.documentElement.lang || 'en',
  { timeZone: EV_TZ, dateStyle: 'medium', timeStyle: 'short' });

const esc = s => String(s).replace(/[&<>"]/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* "M1.4", or "M?" when the catalog has no magnitude for the event (a few
 * 2021 events were located but never sized). Never print a missing value
 * as M0.0. (Same helper in event-page.js; each page loads only one.) */
const fmtMag = m => (m == null ? 'M?' : 'M' + m.toFixed(1));

// ── Record section ─────────────────────────────────────────────────
// Distance up the y axis, time along x. A phase with velocity v satisfies
// d = v*t, so on these axes it is a straight line through the origin —
// which is the whole point of drawing it this way: the fan IS the physics.
// Shares the time window, axis mode and colours with the trace stack
// (waveforms.js), so zooming the stack zooms this too.
function drawRecordSection(canvas, ev) {
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth;
  const W = cssW * dpr, H = RECORD_H * dpr;
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const c = plotColors();

  const padL = 56 * dpr, padR = 14 * dpr, padT = 14 * dpr, padB = 44 * dpr;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  const traces = ev.traces;
  const [v0, v1] = viewWindow();
  const dMax = Math.max(...traces.map(t => t.distance_km)) * 1.12;

  const x = t => padL + plotW * (t - v0) / (v1 - v0);
  const y = d => padT + plotH * (1 - d / dMax);

  ctx.fillStyle = c.bg;
  ctx.fillRect(0, 0, W, H);

  // ── grid + axes
  ctx.font = `${10.5 * dpr}px ${c.mono}`;
  ctx.lineWidth = dpr;
  ctx.fillStyle = c.axis;
  const { step, ticks } = axisTicks(v0, v1, cssW - 70);
  ctx.textAlign = 'center';
  for (const tk of ticks) {
    const xx = Math.round(x(tk)) + 0.5;
    ctx.strokeStyle = c.grid;
    ctx.beginPath(); ctx.moveTo(xx, padT); ctx.lineTo(xx, padT + plotH); ctx.stroke();
    ctx.strokeStyle = c.axis;
    ctx.beginPath(); ctx.moveTo(xx, padT + plotH); ctx.lineTo(xx, padT + plotH + 5 * dpr); ctx.stroke();
    ctx.fillText(axisLabel(tk, step), xx, H - 26 * dpr);
  }
  const dStep = dMax > 80 ? 25 : dMax > 40 ? 10 : dMax > 16 ? 5 : 2;
  ctx.textAlign = 'right';
  for (let d = 0; d <= dMax; d += dStep) {
    const yy = Math.round(y(d)) + 0.5;
    ctx.strokeStyle = c.grid;
    ctx.beginPath(); ctx.moveTo(padL, yy); ctx.lineTo(W - padR, yy); ctx.stroke();
    ctx.fillText(d + ' km', padL - 8 * dpr, yy + 3.5 * dpr);
  }
  ctx.strokeStyle = c.axis;
  ctx.strokeRect(padL + 0.5, padT + 0.5, plotW, plotH);
  ctx.textAlign = 'center';
  ctx.fillText(axisTitle(), padL + plotW / 2, H - 8 * dpr);

  // everything else stays inside the frame
  ctx.save();
  ctx.beginPath(); ctx.rect(padL, padT, plotW, plotH); ctx.clip();

  // ── move-out lines: d = v*(t - shift), lined up on this event's picks
  //    (see guideShift in waveforms.js for why they don't start at 0 s)
  const t0g = guideShift(ev);
  ctx.font = `${11 * dpr}px ${c.mono}`;
  for (const g of GUIDES) {
    ctx.strokeStyle = c[g.key]; ctx.globalAlpha = 0.85;
    ctx.setLineDash([6 * dpr, 4 * dpr]); ctx.lineWidth = 1.5 * dpr;
    ctx.beginPath();
    ctx.moveTo(x(t0g), y(0));
    ctx.lineTo(x(t0g + dMax / g.v), y(dMax));
    ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;

    // label it where it leaves the plot: the top edge, or the right edge
    // when the window ends before it gets there
    const tTop = t0g + dMax / g.v;
    const atTop = tTop <= v1;
    const lx = atTop ? x(tTop) + 4 * dpr : W - padR - 4 * dpr;
    const ly = atTop ? padT + 12 * dpr : y((v1 - t0g) * g.v) - 4 * dpr;
    pillText(ctx, `${g.name} ${g.v.toFixed(1)} km/s`, lx, ly, c[g.key], c.label,
      atTop ? 'left' : 'right');
  }

  // ── one wiggle per station, centred on its own distance. The amplitude
  //    is capped by the closest pair of stations so neighbours never
  //    overprint, with a floor so two at the same distance still show.
  const ys = traces.map(tr => y(tr.distance_km)).sort((a, b) => a - b);
  let minGap = Infinity;
  for (let i = 1; i < ys.length; i++) minGap = Math.min(minGap, ys[i] - ys[i - 1]);
  const rowH = Math.max(8 * dpr,
    Math.min(30 * dpr, plotH / (traces.length * 1.6), minGap * 0.55));
  ctx.strokeStyle = c.ink; ctx.lineWidth = dpr; ctx.lineJoin = 'round';
  for (const tr of traces) tracePath(ctx, tr, x, y(tr.distance_km), rowH, v0, v1);

  // the analyst's picks, as ticks through this station's line
  ctx.lineWidth = 2 * dpr;
  for (const tr of traces) {
    const yc = y(tr.distance_km);
    for (const p of ev.picks.filter(p => p.station === tr.station)) {
      if (p.t < v0 || p.t > v1) continue;
      ctx.strokeStyle = p.phase === 'P' ? c.pickP : c.pickS;
      ctx.beginPath();
      ctx.moveTo(x(p.t), yc - rowH - 3 * dpr);
      ctx.lineTo(x(p.t), yc + rowH + 3 * dpr);
      ctx.stroke();
    }
  }

  // Station labels down the left margin. Two stations at similar
  // distances would overprint, so the labels are pushed apart to a
  // minimum spacing, in both directions, before any is drawn.
  ctx.font = `${10.5 * dpr}px ${c.mono}`;
  const gap = 13 * dpr;
  const labels = traces
    .map(tr => ({ text: tr.station, y: y(tr.distance_km) + 4 * dpr }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < labels.length; i++)
    labels[i].y = Math.max(labels[i].y, labels[i - 1].y + gap);
  for (let i = labels.length - 2; i >= 0; i--)
    labels[i].y = Math.min(labels[i].y, labels[i + 1].y - gap);
  for (const l of labels) pillText(ctx, l.text, padL + 4 * dpr, l.y, c.ink, c.label);

  ctx.restore();
}

// ── Page content ───────────────────────────────────────────────────
function renderHead(ev) {
  const evTime = new Date(ev.time);     // not `t` - that name is the translator
  const label = typeLabel(ev.event_type);

  document.title = `${label} ${fmtMag(ev.magnitude)} | El Paso Seismic Network`;
  document.getElementById('ev-eyebrow').textContent =
    label + ' · ' + ev.event_id;
  document.getElementById('ev-title').textContent =
    `${label}, ${fmtMag(ev.magnitude)}`;
  const where = describePlace(ev.latitude, ev.longitude);
  document.getElementById('ev-sub').textContent =
    (where ? where + ' · ' : '') +
    `${localFmt().format(evTime)} ${t('event.localTime')} · ` +
    `${ev.time.replace('T', ' ').slice(0, 19)} UTC`;

  const dists = ev.traces.map(x => x.distance_km);
  const km = v => (dists.length ? v.toFixed(1) + ' km' : 'n/a');
  const facts = [
    [t('event.magnitude'), ev.magnitude == null ? 'n/a' : 'M' + ev.magnitude.toFixed(2)],
    [t('event.location'), `${ev.latitude.toFixed(3)}, ${ev.longitude.toFixed(3)}`],
    [t('event.stations'), ev.traces.length],
    [t('event.phasePicks'), ev.num_picks],
    [t('event.nearest'), km(Math.min(...dists))],
    [t('event.furthest'), km(Math.max(...dists))],
  ];
  document.getElementById('ev-facts').innerHTML = facts
    .map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('');
}

function renderPicks(ev) {
  const rows = ev.picks
    .map(p => {
      const tr = ev.traces.find(t => t.station === p.station);
      return { ...p, d: tr ? tr.distance_km : null };
    })
    .sort((a, b) => (a.d ?? 1e9) - (b.d ?? 1e9) || a.phase.localeCompare(b.phase));

  document.getElementById('picks-table').innerHTML =
    `<thead><tr><th>${t('event.thStation')}</th><th>${t('event.thPhase')}</th>` +
    `<th>${t('event.thArrival')}</th><th>${t('event.thDistance')}</th></tr></thead>` +
    `<tbody>${rows.map(r => `<tr>
       <td>${esc(r.station)}</td>
       <td><span class="phase ${r.phase === 'P' ? 'p' : 's'}">${esc(r.phase)}</span></td>
       <td class="num">+${r.t.toFixed(2)} s</td>
       <td class="num">${r.d == null ? 'n/a' : r.d.toFixed(1) + ' km'}</td>
     </tr>`).join('')}</tbody>`;

  // The single-station distance rule, worked through on this event's own
  // numbers. It assumes a deep crustal path, so it overshoots for nearby
  // stations whose waves stay in slower shallow rock — say so rather than
  // printing a number that just looks wrong next to the located distance.
  // SP_K is fitted against this catalog's own station pairs (see
  // waveforms.js); the textbook Vp·Vs/(Vp−Vs) was out by 67% at the median.
  const k = SP_K;

  const pairs = ev.traces.map(tr => {
    const mine = ev.picks.filter(p => p.station === tr.station);
    const P = mine.find(p => p.phase === 'P')?.t;
    const S = mine.find(p => p.phase === 'S')?.t;
    return (P != null && S != null) ? { tr, sp: S - P } : null;
  }).filter(Boolean);

  const host = document.getElementById('sp-working');
  if (!pairs.length) { host.innerHTML = ''; return; }

  host.innerHTML =
    `<div class="working">
       <h3>${t('event.spH3')}</h3>
       <p>${t('event.spBody', { k: k.toFixed(1) })}</p>
       <table class="picks-table"><thead><tr>
         <th>${t('event.thStation')}</th><th>S&minus;P</th>
         <th>${t('event.thEstimated')}</th><th>${t('event.thLocated')}</th><th></th>
       </tr></thead><tbody>${pairs.map(({ tr, sp }) => {
         const est = sp * k;
         const off = Math.abs(est - tr.distance_km) / tr.distance_km;
         return `<tr>
           <td>${esc(tr.station)}</td>
           <td class="num">${sp.toFixed(2)} s</td>
           <td class="num">${est.toFixed(0)} km</td>
           <td class="num">${tr.distance_km.toFixed(1)} km</td>
           <td class="${off <= 0.2 ? 'ok' : 'off'}">${off <= 0.2
             ? t('event.spClose') : '+' + Math.round(off * 100) + '%'}</td></tr>`;
       }).join('')}</tbody></table>
       <p class="chart-note">${t('event.spNote')}</p>
     </div>`;
}

function renderLocator(ev, stations) {
  const used = new Set(ev.traces.map(t => t.station));
  const map = L.map('event-map', { zoomSnap: 0, scrollWheelZoom: false });
  addBasemapControl(map, document.querySelector('.locator-frame'));

  const pts = [[ev.latitude, ev.longitude]];
  for (const s of stations) {
    if (!used.has(s.station)) continue;          // only stations that recorded it
    pts.push([s.latitude, s.longitude]);
    L.marker([s.latitude, s.longitude], {
      icon: L.divIcon({ className: 'sta-icon', iconSize: [12, 9] }),
      title: `${s.network}.${s.station}`,
    }).addTo(map).bindPopup(`<b>${s.network}.${s.station}</b><br>${s.model}`);
    L.polyline([[ev.latitude, ev.longitude], [s.latitude, s.longitude]], {
      color: '#c9d1d9', weight: 1, opacity: 0.3, dashArray: '3 4',
    }).addTo(map);
  }

  const isEq = ev.event_type === 'earthquake';
  const evMarker = L.circleMarker([ev.latitude, ev.longitude], {
    radius: Math.max(7, 3.5 * ((ev.magnitude ?? 0.5) + 1.2)),
    ...markerStyle(isEq),
  }).addTo(map).bindPopup(`<b>${typeLabel(ev.event_type)}</b>`);
  // restyle when the backdrop changes, same as the main map
  if (typeof onBasemapChange === 'function') {
    onBasemapChange(() => evMarker.setStyle(markerStyle(isEq)));
  }

  map.fitBounds(L.latLngBounds(pts).pad(0.25));

  document.getElementById('locator-sub').textContent =
    t('event.whereSub', { n: used.size });

  // depth is exported but poorly resolved — say so rather than charting it
  const d = ev.depth_km;
  document.getElementById('depth-note').textContent = d == null ? '' :
    t('event.depthNote', { d: d.toFixed(2) });
}

/* Newer / older links, a copy-link button and the raw JSON. The catalog is
 * newest first, so "newer" is the previous row. Both links are rendered
 * even when one has nothing to point at — hidden, not removed — so the
 * row keeps its shape at either end of the catalog. */
function renderNav(ev, catalog) {
  const nav = document.getElementById('ev-nav');
  if (!nav) return;
  const i = catalog.findIndex(e => e.event_id === ev.event_id);
  const set = (id, target) => {
    const a = document.getElementById(id);
    if (!a) return;
    a.classList.toggle('is-off', !target);
    a.setAttribute('aria-hidden', target ? 'false' : 'true');
    a.tabIndex = target ? 0 : -1;
    if (target) {
      a.href = `event.html#${target.event_id}`;
      a.title = `${typeLabel(target.event_type)} ${fmtMag(target.magnitude)} · ${localFmt().format(new Date(target.time))}`;
    }
  };
  set('ev-newer', i > 0 ? catalog[i - 1] : null);
  set('ev-older', i >= 0 && i < catalog.length - 1 ? catalog[i + 1] : null);

  const json = document.getElementById('ev-json');
  if (json) {
    json.href = `data/events/${ev.event_id}.json`;
    json.setAttribute('download', `${ev.event_id}.json`);
  }

  const copy = document.getElementById('ev-copy');
  if (copy && !copy.dataset.wired) {
    copy.dataset.wired = '1';
    const canShare = !!(navigator.share && /Mobi|Android/i.test(navigator.userAgent));
    const paint = () => { copy.textContent = t(canShare ? 'event.share' : 'event.copyLink'); };
    paint();
    if (typeof onLangChange === 'function') onLangChange(paint);
    copy.addEventListener('click', async () => {
      const url = location.href;
      try {
        if (canShare) { await navigator.share({ title: document.title, url }); return; }
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(url);
        } else {
          // plain-http preview or an older browser: the selection route
          const ta = document.createElement('textarea');
          ta.value = url; ta.setAttribute('readonly', '');
          ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        copy.textContent = t('event.copied');
        setTimeout(paint, 1600);
      } catch { /* cancelled share, or clipboard refused: the URL bar still has it */ }
    });
  }
  nav.hidden = false;
}

function fail(msg) {
  document.getElementById('ev-title').textContent = t('event.notFound');
  document.getElementById('ev-sub').textContent = msg;
  for (const id of ['record', 'traces', 'picks', 'locator']) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }
}

// ── Boot ───────────────────────────────────────────────────────────
(async function initEventPage() {
  let id = decodeURIComponent(location.hash.slice(1));
  if (!id) {
    fail(t('event.noId'));
    return;
  }
  if (LEGACY_ID.test(id)) {
    const aliases = await loadJSON('data/aliases.json').catch(() => ({}));
    if (aliases[id]) {
      id = aliases[id];
      history.replaceState(null, '', `#${id}`);
    }
  }

  let ev, stations, meta, catalog = [];
  try {
    [ev, stations, meta] = await Promise.all([
      loadJSON(`data/events/${id}.json`),
      loadJSON('data/stations.json'),
      loadJSON('data/meta.json'),
    ]);
    // the catalog only feeds the newer / older links: never fatal
    catalog = await loadJSON('data/catalog.json').catch(() => []);
  } catch {
    fail(t('event.badId', { id }));
    return;
  }

  currentEvent = ev;
  renderHead(ev);
  renderNav(ev, catalog);
  renderPicks(ev);

  // the legend states the velocity actually used, so it cannot drift
  // away from GUIDES when those are refitted
  const setLegend = () => {
    const lp = document.getElementById('legend-p');
    const ls = document.getElementById('legend-s');
    if (lp) lp.textContent = t('event.pMoveout', { v: V_P.toFixed(1) });
    if (ls) ls.textContent = t('event.sMoveout', { v: V_S.toFixed(1) });
  };
  setLegend();
  if (typeof onLangChange === 'function') onLangChange(setLegend);

  const canvas = document.getElementById('record-canvas');
  drawRecordSection(canvas, ev);
  // zoom, axis mode and theme changes come through the stack's listeners
  onViewChange(() => drawRecordSection(canvas, ev));

  // the figure as a file: the canvas is already drawn at device resolution
  const png = document.getElementById('record-png');
  if (png) png.addEventListener('click', () => {
    canvas.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `elpaso-${ev.event_id}-record-section.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
    }, 'image/png');
  });

  const spread = Math.max(...ev.traces.map(x => x.distance_km)) -
                 Math.min(...ev.traces.map(x => x.distance_km));
  // no archived waveforms (a few 2021 events): the record section and the
  // per-station strips would be empty boxes, so drop them and say why
  if (!ev.traces.length) {
    for (const id of ['traces']) document.getElementById(id)?.setAttribute('hidden', '');
    document.querySelector('#record .record-frame')?.setAttribute('hidden', '');
  }
  const paintRecordNote = () => {
    document.getElementById('record-note').textContent =
      !ev.traces.length ? t('event.noWaves')
      : ev.traces.length < 3
        ? t('event.recordNoteFew', { n: ev.traces.length })
        : t('event.recordNote', { n: ev.traces.length, km: spread.toFixed(0) });
    if (ev.traces.length) document.getElementById('record-note').textContent +=
      ' ' + t('event.guideNote', { vp: V_P.toFixed(1), vs: V_S.toFixed(1),
                                    s: guideShift(ev).toFixed(1) });
  };
  paintRecordNote();

  renderWaves('detail-waves', 96);

  const toggle = document.getElementById('guide-toggle');
  if (toggle) {
    toggle.addEventListener('change', () => {
      showGuides = toggle.checked;
      renderWaves('detail-waves', 96);
    });
  }

  renderLocator(ev, stations);

  document.getElementById('updated').textContent = t('fresh.updated',
    { date: new Intl.DateTimeFormat(document.documentElement.lang || 'en',
        { dateStyle: 'long' }).format(new Date(meta.generated_utc)) });

  // canvases size from clientWidth, so both need a redraw on resize
  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      drawRecordSection(canvas, ev);
      renderWaves('detail-waves', 96);
    }, 150);
  });

  onLangChange(() => {
    applyI18n();
    renderHead(ev);
    renderNav(ev, catalog);
    renderPicks(ev);
    renderWaves('detail-waves', 96);
    paintRecordNote();
    document.getElementById('locator-sub').textContent =
      t('event.whereSub', { n: new Set(ev.traces.map(x => x.station)).size });
    const dn = document.getElementById('depth-note');
    if (dn && ev.depth_km != null) {
      dn.textContent = t('event.depthNote', { d: ev.depth_km.toFixed(2) });
    }
  });

  // following a link to a different event on the same page
  window.addEventListener('hashchange', () => location.reload());
})();
