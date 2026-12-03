/* El Paso Seismic Network — earthquakes in the wider region, live from USGS.
 *
 * Our catalog stops at the edge of the metro. The earthquakes people here
 * actually hear about — the Permian Basin swarms around Pecos and Mentone,
 * the Socorro area in New Mexico, northern Chihuahua — are a few hundred
 * kilometres out, and our stations often record them even though nothing
 * in El Paso is felt. This section puts them on the page.
 *
 * NO BACKEND, NO EXPORT. The USGS event service answers cross-origin
 * requests from any page, so the browser asks it directly: everything of
 * magnitude REGION.minMag or more within REGION.km of downtown over the
 * last REGION.days days. If the request fails the section says so and the
 * rest of the page is unaffected.
 *
 * These are USGS locations and magnitudes, not ours. Place names are the
 * USGS's own strings and are English only.
 */

const REGION = {
  lat: 31.7587, lon: -106.4869,   // downtown El Paso, same datum as places.js
  km: 500, days: 90, minMag: 3,
};
const USGS_QUERY = 'https://earthquake.usgs.gov/fdsnws/event/1/query';
const USGS_MAP = 'https://earthquake.usgs.gov/earthquakes/map/';
const USGS_TIMEOUT_MS = 12000;

let regionalQuakes = [], regionalMap = null, regionalMarkers = {};

function regionalKm(lat, lon) {
  // haversine: at 500 km the flat-earth shortcut in places.js is 1% off
  const R = 6371, toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat - REGION.lat), dLon = toRad(lon - REGION.lon);
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(REGION.lat)) * Math.cos(toRad(lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function regionalWhen(ms) {
  return new Intl.DateTimeFormat(document.documentElement.lang || 'en', {
    timeZone: 'America/Denver', dateStyle: 'medium', timeStyle: 'short',
  }).format(new Date(ms));
}

// M3 is the floor, so the sizes start small and grow with magnitude
const regionalRadius = m => Math.max(4, 4 + (m - REGION.minMag) * 3.2);

async function fetchRegional() {
  const start = new Date(Date.now() - REGION.days * 86400000).toISOString().slice(0, 10);
  const url = `${USGS_QUERY}?format=geojson&latitude=${REGION.lat}&longitude=${REGION.lon}` +
    `&maxradiuskm=${REGION.km}&minmagnitude=${REGION.minMag}&starttime=${start}` +
    `&orderby=time&limit=300`;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), USGS_TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error('USGS ' + r.status);
    const gj = await r.json();
    return gj.features
      .filter(f => f.properties.mag != null && f.geometry)
      .map(f => ({
        id: f.id,
        mag: f.properties.mag,
        place: f.properties.place || '',
        time: f.properties.time,
        url: f.properties.url,
        lon: f.geometry.coordinates[0],
        lat: f.geometry.coordinates[1],
        depth: f.geometry.coordinates[2],
        km: regionalKm(f.geometry.coordinates[1], f.geometry.coordinates[0]),
      }));
  } finally {
    clearTimeout(timer);
  }
}

// ── Map ────────────────────────────────────────────────────────────
/* Its own map with a fixed street backdrop. At a thousand kilometres
 * across, imagery is a dark smear with no names on it, and the main map's
 * switcher is deliberately not shared: activeBasemap is one global, and
 * two maps pulling it in different directions would restyle each other's
 * markers for a backdrop they are not showing. */
function buildRegionalMap() {
  const frame = document.querySelector('.regional-frame');
  const map = L.map('regional-map', { zoomSnap: 0, scrollWheelZoom: false,
    zoomControl: false, attributionControl: true });
  L.control.zoom({ position: 'topright' }).addTo(map);
  makeBasemapLayer('street').addTo(map);
  if (frame) frame.dataset.basemap = 'street';

  // the view first: a circle can't report its bounds on a map with no
  // centre yet, and toBounds() needs no map at all
  const centre = L.latLng(REGION.lat, REGION.lon);
  map.fitBounds(centre.toBounds(REGION.km * 2000).pad(0.02));

  L.circle(centre, {
    radius: REGION.km * 1000, color: '#55606d', weight: 1.2,
    dashArray: '5 6', fill: false, interactive: false,
  }).addTo(map);

  L.marker([REGION.lat, REGION.lon], {
    icon: L.divIcon({ className: 'sta-icon', iconSize: [12, 9] }),
    title: t('regional.legendNet'), zIndexOffset: 500,
  }).bindPopup(() => `<b>${t('brand.name')}</b>`).addTo(map);

  return map;
}

function regionalPopup(q) {
  const depth = q.depth == null ? '' : ' · ' + t('regional.depth', { d: q.depth.toFixed(0) });
  return `<b>M${q.mag.toFixed(1)}</b> ${q.place}<br>${regionalWhen(q.time)}<br>` +
    `${t('regional.from', { km: q.km.toFixed(0) })}${depth}<br>` +
    `<a href="${q.url}" target="_blank" rel="noopener">${t('regional.usgsPage')}</a>`;
}

function drawRegionalMarkers() {
  for (const m of Object.values(regionalMarkers)) regionalMap.removeLayer(m);
  regionalMarkers = {};
  // smallest on top: draw the big ones first
  for (const q of [...regionalQuakes].sort((a, b) => b.mag - a.mag)) {
    const m = L.circleMarker([q.lat, q.lon], {
      radius: regionalRadius(q.mag), color: '#14171a', weight: 1.2, opacity: 0.9,
      fillColor: QUAKE, fillOpacity: 0.85,
    }).bindPopup(() => regionalPopup(q)).addTo(regionalMap);
    m.on('click', () => markRegionalRow(q.id));
    regionalMarkers[q.id] = m;
  }
}

// ── List ───────────────────────────────────────────────────────────
function markRegionalRow(id) {
  document.querySelectorAll('#regional-list .ev-row').forEach(r => {
    const on = r.dataset.id === id;
    r.classList.toggle('active', on);
    r.setAttribute('aria-current', on ? 'true' : 'false');
  });
}

function focusRegional(q) {
  markRegionalRow(q.id);
  const m = regionalMarkers[q.id];
  if (!m || !regionalMap) return;
  regionalMap.panTo([q.lat, q.lon], { animate: true });
  m.openPopup();
}

function renderRegionalList() {
  const host = document.getElementById('regional-list');
  if (!host) return;
  host.innerHTML = '';
  for (const q of regionalQuakes) {
    const row = document.createElement('div');
    row.className = 'ev-row';
    row.dataset.id = q.id;
    row.setAttribute('role', 'button');
    row.tabIndex = 0;
    row.setAttribute('aria-label', `M${q.mag.toFixed(1)}, ${q.place}, ${regionalWhen(q.time)}`);
    row.innerHTML =
      `<i class="ev-dot eq" aria-hidden="true"></i>` +
      `<span class="ev-main"><span class="ev-when">${regionalWhen(q.time)}</span>` +
      `<span class="ev-what">${q.place} · ${t('regional.from', { km: q.km.toFixed(0) })}</span></span>` +
      `<span class="ev-mag">M${q.mag.toFixed(1)}</span>`;
    row.addEventListener('click', () => focusRegional(q));
    row.addEventListener('keydown', e => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      focusRegional(q);
    });
    host.appendChild(row);
  }
}

function renderRegionalCopy(state) {
  const vars = { km: REGION.km, days: REGION.days, minMag: REGION.minMag, n: regionalQuakes.length };
  const set = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
  set('regional-lead', t('regional.p1', vars));
  set('regional-note', t('regional.note', vars));
  set('regional-caption', t('regional.caption', vars));
  const status = state === 'loading' ? t('regional.loading')
    : state === 'error' ? t('regional.error')
    : regionalQuakes.length ? t('regional.status', vars) : t('regional.none', vars);
  set('regional-status', status);
  const st = document.getElementById('regional-status');
  if (st) st.classList.toggle('is-error', state === 'error');
  // the biggest one in the window, called out in words
  const big = regionalQuakes.reduce((a, q) => (!a || q.mag > a.mag ? q : a), null);
  set('regional-largest', big && state === 'ok'
    ? t('regional.largest', { m: big.mag.toFixed(1), place: big.place,
        date: regionalWhen(big.time), km: big.km.toFixed(0) })
    : '');
}

// ── Boot ───────────────────────────────────────────────────────────
(async function initRegional() {
  const section = document.getElementById('regional');
  if (!section) return;
  renderRegionalCopy('loading');
  const more = document.getElementById('regional-more');
  if (more) more.href = USGS_MAP + `?extent=${(REGION.lat - 5).toFixed(2)},${(REGION.lon - 6).toFixed(2)}` +
    `&extent=${(REGION.lat + 5).toFixed(2)},${(REGION.lon + 6).toFixed(2)}`;

  try {
    regionalMap = buildRegionalMap();
  } catch (e) {
    // no WebGL or Leaflet failed: keep the list, drop the map
    document.querySelector('.regional-map-col')?.setAttribute('hidden', '');
  }

  let state = 'ok';
  try {
    regionalQuakes = await fetchRegional();
  } catch {
    state = 'error';
    regionalQuakes = [];
  }
  renderRegionalList();
  if (regionalMap) drawRegionalMarkers();
  renderRegionalCopy(state);

  if (typeof onLangChange === 'function') {
    onLangChange(() => {
      renderRegionalList();
      renderRegionalCopy(state);
      if (regionalMap) regionalMap.closePopup();
    });
  }
  // the section starts below the fold; Leaflet sized the map while it was
  // laid out, but a late font swap can shift it — one recheck is cheap
  if (regionalMap) setTimeout(() => regionalMap.invalidateSize(), 800);
})();
