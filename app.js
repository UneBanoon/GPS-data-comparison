const $ = id => document.getElementById(id);
const esc = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const m = v => !Number.isFinite(v) ? '–' : v < 10 ? v.toFixed(1) : Math.round(v).toString();
const km = v => (v / 1000).toFixed(2) + ' km';
const pct = v => Math.round(v * 100) + '%';
const sign = v => (v > 0 ? '+' : v < 0 ? '−' : '') + m(Math.abs(v));
const MAPCOL = ['#257de0', '#f47230', '#00a888', '#d28e05', '#e24d8b', '#008a17', '#6a4ce2', '#ec4647', '#777777'];

const snapText = $('snapnote').textContent;
let files = [], nextId = 0, check = null, res = null, used = [], spots = [], ignored = [], allSpots = false, isExample = false, snapped = null, run = 0;

/* ---------- reading files ---------- */
function parse(text, name) {
  const doc = new DOMParser().parseFromString(text, 'text/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('is not a readable GPX file');
  const all = (n, el = doc) => [...el.getElementsByTagNameNS('*', n)], first = (el, n) => { const x = el.getElementsByTagNameNS('*', n)[0]; return x ? x.textContent.trim() : ''; };
  const pts = [], num = s => s === '' ? NaN : Number(s);
  const add = (lat, lon, ele, t, start) => { if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0)) pts.push({ lat, lon, ele, t: t ? Date.parse(t) : NaN, start }); };
  const segs = all('trkseg'), lines = segs.length ? segs.map(s => all('trkpt', s)) : [all('rtept')];
  for (const l of lines) l.forEach((p, i) => add(parseFloat(p.getAttribute('lat')), parseFloat(p.getAttribute('lon')), num(first(p, 'ele')), first(p, 'time'), i === 0));
  if (!pts.length) for (const tr of all('Track')) all('Trackpoint', tr).forEach((p, i) => add(parseFloat(first(p, 'LatitudeDegrees')), parseFloat(first(p, 'LongitudeDegrees')), num(first(p, 'AltitudeMeters')), first(p, 'Time'), i === 0));
  if (pts.length < 2) throw new Error('has no track points in it');
  // A recording break is a new segment, or a long silence, that also moved the position.
  const dist = (a, b) => Math.hypot((a.lat - b.lat) * 111195, (a.lon - b.lon) * 111195 * Math.cos(a.lat * Math.PI / 180));
  for (let i = 1; i < pts.length; i++) { const d = dist(pts[i - 1], pts[i]); pts[i].gap = (pts[i].start && d > 30) || (pts[i].t - pts[i - 1].t > 60000 && d > 150); }
  if (pts.every(p => !p.ele)) pts.forEach(p => { p.ele = NaN; });
  const root = doc.documentElement, timed = pts.filter(p => Number.isFinite(p.t)).length > pts.length / 2;
  const creator = all('Creator')[0];
  return { name: name.replace(/\.(gpx|tcx)$/i, ''), device: root.getAttribute('creator') || (creator ? first(creator, 'Name') : ''), pts, traced: !timed };
}

async function addFiles(list) {
  const bad = []; if (isExample) { files = []; isExample = false; }
  for (const f of list) {
    try {
      if (/\.fit$/i.test(f.name)) throw new Error('is a FIT file. Export it as GPX instead');
      if (f.size > 60e6) throw new Error('is over 60 MB');
      const t = parse(await f.text(), f.name);
      if (files.some(o => o.pts.length === t.pts.length && o.pts[0].lat === t.pts[0].lat && o.pts.at(-1).lon === t.pts.at(-1).lon)) throw new Error('is already loaded, so it was skipped');
      push(t);
    } catch (e) { bad.push(`${f.name} ${e.message}.`); }
  }
  note(bad.join('\n')); if (files.length) go('results'); refresh(true);
}
function push(t) { const taken = new Set(files.map(f => f.color)); let c = 0; while (c < 8 && taken.has(c)) c++; files.push({ ...t, id: nextId++, color: c, on: null }); }
function note(s) { $('note').textContent = s; $('note').hidden = !s; }

/* ---------- running the engine off the main thread ---------- */
let worker = null, jobs = new Map(), jobId = 0;
function job(data, onmsg) {
  if (!worker) { worker = new Worker('engine.js'); worker.onmessage = e => { const j = jobs.get(e.data.id); if (!j) return; if (e.data.msg) return j.onmsg && j.onmsg(e.data.msg); jobs.delete(e.data.id); e.data.error ? j.no(new Error(e.data.error)) : j.ok(e.data.result); }; worker.onerror = () => { for (const j of jobs.values()) j.no(new Error('The calculation stopped unexpectedly.')); jobs.clear(); worker = null; }; }
  return new Promise((ok, no) => { const id = ++jobId; jobs.set(id, { ok, no, onmsg }); worker.postMessage({ id, ...data }); });
}
const slim = f => ({ name: f.name, traced: f.traced, pts: f.pts });

async function refresh(refit) {
  view();
  const mine = ++run; snapped = null; res = null; $('snapacts').hidden = true; $('snapnote').textContent = snapText;
  document.body.classList.toggle('empty', files.length < 2); $('clear').hidden = !files.length;
  if (!files.length) { check = null; drawFiles(); clearMap(); $('spots').innerHTML = ''; return; }
  $('answer').innerHTML = '<p class="lead" id="busy">Checking that the files overlap</p>';
  try {
    check = await job({ check: true, tracks: files.map(slim) }); if (mine !== run) return;
    files.forEach((f, i) => { f.fits = check.group[i] === check.main && files.length > 1 && check.best[i] >= .5; });
    used = files.filter(f => f.on === null ? f.fits : f.on); drawFiles();
    if (used.length < 2) {
      document.body.classList.add('empty'); clearMap(); $('spots').innerHTML = '';
      $('answer').innerHTML = `<p class="lead">${files.length < 2 ? 'One file loaded. Add at least one more recording of the same route.' : 'These files don’t overlap enough to estimate a route.'}</p>${files.length > 1 ? '<p>Two files need to share at least half of the shorter one’s length, within 25 m. You can still switch files on by hand below.</p>' : ''}`;
      return;
    }
    const r = await job({ tracks: used.map(slim) }, t => { if (mine === run && $('busy')) $('busy').textContent = t; }); if (mine !== run) return;
    document.body.classList.remove('empty'); res = r; allSpots = false; drawAll(refit);
  } catch (e) { if (mine === run) $('answer').innerHTML = `<p class="lead">${esc(e.message)}</p>`; }
}

/* ---------- panels ---------- */
const med = a => { const s = Float64Array.from(a).sort(); return s[s.length >> 1]; };
function drawFiles() {
  const g = files.length - (check ? files.filter(f => f.fits).length : 0);
  $('overlapsum').textContent = !files.length ? 'No files yet.' : files.length < 2 ? 'Needs at least two files.' : g === 0 ? `All ${files.length} files cover the same route.` : `${files.length - g} of ${files.length} files cover the same route. The rest are left out.`;
  const open = new Set([...document.querySelectorAll('#files details[open]')].map(x => x.dataset.id));
  $('files').innerHTML = files.map((f, i) => {
    const on = used.includes(f), o = check && files.length > 1 ? check.best[i] : null, d = f.pts.find(p => Number.isFinite(p.t));
    const r = res && used.includes(f) ? res.files[used.indexOf(f)] : null;
    const meta = [check ? km(check.len[i]) : '', d ? new Date(d.t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '', f.traced ? 'traced on a map' : '', r && r.flip ? 'other direction' : ''].filter(Boolean).join(' · ');
    return `<div class="file ${on ? '' : 'out'}" style="--c:var(--f${f.color})"><label for="on${f.id}"><input type="checkbox" id="on${f.id}" data-on="${f.id}" ${on ? 'checked' : ''}><span><b>${esc(f.name)}</b><small>${meta}</small></span></label>
    <span class="ov">${o === null ? '' : `${pct(o)}<small>overlap</small>`}</span>
    <details data-id="${f.id}" ${open.has(String(f.id)) ? 'open' : ''}><summary aria-label="Options for ${esc(f.name)}"></summary><div>${f.device ? `<small>Recorded with ${esc(f.device)}</small>` : ''}<select id="ty${f.id}" data-type="${f.id}" aria-label="Type of file for ${esc(f.name)}"><option value="gps" ${f.traced ? '' : 'selected'}>GPS recording</option><option value="traced" ${f.traced ? 'selected' : ''}>Traced on a map</option></select><button class="link" data-rm="${f.id}">Remove</button></div></details></div>`;
  }).join('');
}

function drawAll(refit) {
  if (document.body.dataset.view !== 'results') { drawFiles(); return; }
  drawFiles(); drawAnswer(); drawTable(); drawSpots(); drawMap(refit); drawCharts();
}
function drawAnswer() {
  const r = res, xy = med(r.conf), z = r.vert && med(r.vert.conf), gps = r.vote.filter(Boolean).length, lim = +$('limit').value;
  let over = 0; for (const v of r.spread) if (v >= lim) over++; over /= r.spread.length;
  const warn = [];
  const off = r.files.reduce((a, f) => a + f.ignored, 0);
  if (off > 20) warn.push(`${km(off)} of recording was ignored because it runs more than ${LIMIT} m from the other files. It is listed under Biggest differences.`);
  if (gps === 2) warn.push('With two recordings the route is simply the line between them. A third would show which one to trust.');
  if (used.filter(f => !f.traced).length < 2) warn.push('Fewer than two of these are GPS recordings, so traced files are being counted as if they were.');
  const span = f => { const t = f.pts.map(p => p.t).filter(Number.isFinite); return t.length ? [t[0], t.at(-1)] : null; }, rec = used.filter((_, k) => r.vote[k]).map(span).filter(Boolean);
  if (rec.length > 1 && rec.every(a => a[0] < rec[0][1] && a[1] > rec[0][0])) warn.push('All of these were recorded on the same trip, so they may share errors that this comparison cannot see. The true accuracy could be worse than shown.');
  if (r.vert && r.vert.count === 1) warn.push('Only one file has elevation, so its accuracy cannot be checked.');
  $('answer').innerHTML = `<p class="lead">The files ${over < .02 ? `agree within ${lim} m almost everywhere` : `differ by more than ${lim} m on ${pct(over)} of the route`}, and the estimated line is probably within ${m(xy)} m of the truth for most of it.</p>
  <dl><div><dt>Sideways accuracy</dt><dd>±${m(xy)} m<small>±${m(Math.max(...r.conf))} m at worst</small></dd></div>
  <div><dt>Elevation accuracy</dt><dd>${z && r.vert.count > 1 ? '±' + m(z) + ' m' : 'Unknown'}<small>${r.vert ? r.vert.count > 1 ? '±' + m(Math.max(...r.vert.conf)) + ' m at worst' : 'needs two files' : 'no elevation in these files'}</small></dd></div>
  <div><dt>Distance</dt><dd>${km(r.length)}<small>files say ${rng(r.files.filter((f, k) => f.cover > .9).map(f => f.len / 1000), 2)} km</small></dd></div>
  ${r.vert ? `<div><dt>Climb</dt><dd>${Math.round(r.vert.climb)} m<small>files say ${rng(r.files.filter(f => f.z && f.cover > .9).map(f => f.z.climb), 0)} m</small></dd></div>` : ''}</dl>
  ${isExample ? '<p class="sub" style="margin:12px 0 0">This is a simulated example. Add your own files to replace it.</p>' : ''}${warn.map(w => `<p class="warn">${w}</p>`).join('')}`;
}
function rng(a, d) { if (!a.length) return '–'; const x = Math.min(...a).toFixed(d), y = Math.max(...a).toFixed(d); return x === y ? x : `${x} to ${y}`; }

function drawTable() {
  const r = res;
  $('table').innerHTML = `<thead><tr><th>File</th><th>Typical sideways<br>difference</th><th>95% of points<br>within</th><th>Worst</th><th>Height<br>offset</th><th>Climb</th><th>Distance</th><th>Route<br>compared</th><th>Say in<br>the route</th></tr></thead><tbody>` +
    used.map((f, k) => [f, r.files[k], k]).sort((a, b) => a[1].typical - b[1].typical).map(([f, x, k]) => `<tr><td><i style="background:var(--f${f.color})"></i>${esc(f.name)}</td><td>${m(x.typical)} m</td><td>${m(x.p95)} m</td><td>${m(x.worst)} m</td><td>${x.z ? sign(x.z.bias) + ' m' : '–'}</td><td>${x.z ? Math.round(x.z.climb) + ' m' : '–'}</td><td>${km(x.len)}</td><td>${pct(x.cover)}</td><td>${r.vote[k] ? pct(x.share) : 'none'}</td></tr>`).join('') +
    `<tr class="est"><td>Estimated route</td><td></td><td></td><td></td><td></td><td>${r.vert ? Math.round(r.vert.climb) + ' m' : '–'}</td><td>${km(r.length)}</td><td></td><td></td></tr></tbody>`;
}

function drawSpots() {
  const lim = +$('limit').value; $('limitv').textContent = lim; spots = findSpots(res, lim);
  const nm = k => esc(used[k].name), show = allSpots ? spots : spots.slice(0, 8);
  const say = s => { const [a, b] = s.who;
    if (s.kind === 'traced') return `${nm(a.k)} was drawn this far from the estimated route.`;
    if (s.who.length === 2) return `${nm(a.k)} and ${nm(b.k)} disagree. Nothing here says which is right.`;
    return a.d > 1.6 * b.d ? `${nm(a.k)} is the odd one out, ${m(a.d)} m from the estimate. Closest is ${nm(s.who.at(-1).k)}.` : `The files are spread out, so the true line is uncertain. Furthest off is ${nm(a.k)}.`; };
  $('spots').innerHTML = show.map((s, i) => `<li><button data-spot="${i}"><span class="n">${i + 1}</span><span>${km(res.s[s.a])}${res.s[s.b] - res.s[s.a] > 15 ? ' to ' + km(res.s[s.b]) : ''}</span><span class="m">${m(s.size) + ' m'}</span><span class="w">${say(s)}${s.kind === 'spread' ? ` Estimate here: ±${m(res.conf[s.at])} m.` : ''}</span></button></li>`).join('') || `<li class="sub">No stretch differs by more than ${lim} m.</li>`;
  ignored = findIgnored(res); $('skipbox').hidden = !ignored.length;
  if (ignored.length) {
    $('skipsum').textContent = `${ignored.length} ${ignored.length === 1 ? 'stretch' : 'stretches'} ignored`;
    $('skips').innerHTML = ignored.map((s, i) => `<li><button data-skip="${i}"><span class="sw" style="background:var(--f${used[s.k].color})"></span><span>${nm(s.k)}</span><span class="m">${km(res.s[s.b] - res.s[s.a])}</span><span class="w">${km(res.s[s.a])} to ${km(res.s[s.b])}. ${s.kind === 'route' ? `More than ${LIMIT} m from the ${used.length > 2 ? 'other files' : 'other file'}, up to ${m(s.size)} m from the route.` : 'Nothing recorded here.'}</span></button></li>`).join('');
  }
  $('more').hidden = spots.length <= 8; $('more').textContent = allSpots ? 'Show the worst 8' : `Show all ${spots.length}`;
}

/* ---------- map ---------- */
let map = null, layer, dot, bases = {}, baseNow = null;
const night = matchMedia('(prefers-color-scheme: dark)');
const NEAR_M = 12, FAR_M = LIMIT;       // files closer than this get no colour; this far apart or more is full red
const heat = v => Math.max(0, Math.min(1, (v - NEAR_M) / (FAR_M - NEAR_M)));
const RAMP = [[255, 176, 160], [246, 82, 70], [196, 0, 34]];
const red = (t, a = 1) => { const q = t * 2, i = Math.min(1, Math.floor(q)), w = q - i; return `rgba(${RAMP[i].map((c, k) => Math.round(c + w * (RAMP[i + 1][k] - c))).join(',')},${a})`; };
function initMap() {
  if (map) return; map = L.map('map', { preferCanvas: true, zoomSnap: .25 }); map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  bases = {
    plain: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 21, maxNativeZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }),
    satellite: L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', { maxZoom: 21, maxNativeZoom: 18, attribution: 'Powered by <a href="https://www.esri.com">Esri</a> | Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community' })
  };
  layer = L.layerGroup().addTo(map); L.control.scale({ imperial: true }).addTo(map);
  map.on('zoomend', () => res && drawMap()); setBase();
}
function setBase() {
  const v = document.querySelector('[name=base]:checked').value; $('map').dataset.base = v; if (!map) return;
  if (baseNow) baseNow.remove(); baseNow = bases[v] || null; if (baseNow) baseNow.addTo(map).bringToBack();
}
function clearMap() { if (layer) layer.clearLayers(); }
function runsOf(n, f) { const o = []; let a = 0; for (let i = 1; i <= n; i++) if (i === n || f(i) !== f(a)) { o.push([a, Math.min(n - 1, i), f(a)]); a = i; } return o; }

// Moving average that skips missing values and keeps them missing.
function mean(v, w, out = new Float64Array(v.length)) {
  const n = v.length; let s = 0, c = 0, a = 0, b = -1;
  for (let i = 0; i < n; i++) { while (b < Math.min(n - 1, i + w)) if (!isNaN(v[++b])) { s += v[b]; c++; } while (a < i - w) { if (!isNaN(v[a])) { s -= v[a]; c--; } a++; } out[i] = isNaN(v[i]) ? NaN : s / c; }
  return out;
}

// How much wider than life to draw the gaps, so a 20 m difference can be seen on a 5 km route.
// Stretches where the files agree are left alone, and the effect fades to nothing as you zoom in.
function gaps() {
  const r = res, n = r.apart.length, sm = new Float64Array(n), mpp = 40075016 * Math.cos(r.proj.lat * Math.PI / 180) / 256 / 2 ** map.getZoom(), target = 32 * mpp, w = Math.max(1, Math.round(Math.max(15, 5 * mpp) / r.h));
  mean(r.apart, w, sm);
  const top = $('stretch').checked ? Math.max(1, Math.min(12, target / FAR_M)) : 1;
  const gain = sm.map(v => { const t = Math.max(0, Math.min(1, (v - NEAR_M * .8) / (NEAR_M * .5))); return 1 + (Math.max(1, Math.min(top, target / Math.max(v, 1))) - 1) * t * t * (3 - 2 * t); });
  // Wider-than-life gaps would turn every wobble into a spike, so the drawn offsets are smoothed to match the zoom.
  const w2 = top > 1.05 ? Math.max(1, Math.round(5 * mpp / r.h)) : 0;
  const only = (v, k) => Float64Array.from(v, (x, i) => r.ok[k][i] ? x : NaN);
  const shift = r.shift.map((s, k) => ({ dx: only(s.dx, k), dy: only(s.dy, k) })).map(s => w2 ? { dx: mean(s.dx, w2), dy: mean(s.dy, w2) } : s);
  let most = 1; for (const g of gain) if (g > most) most = g;
  return { sm, gain, shift, top: most };
}

function drawMap(refit) {
  initMap(); map.invalidateSize(); const r = res, P = r.route, n = P.length, R = P.map(p => [p.lat, p.lon]);
  // Fitting can change the zoom, which redraws by itself, so fit first.
  if (refit || !map._loaded) { map.fitBounds(L.latLngBounds(R), { padding: [30, 30], animate: false }); }
  layer.clearLayers(); dot = null;
  const { sm, gain, shift, top } = gaps(), dark = $('map').dataset.base === 'satellite' || night.matches, ink = dark ? '#fff' : '#141414', edge = dark ? 'rgba(0,0,0,.55)' : '#fff';
  const put = (k, i) => [P[i].lat + shift[k].dy[i] * gain[i] * r.proj.y, P[i].lon + shift[k].dx[i] * gain[i] * r.proj.x];
  const level = i => Math.round(heat(sm[i]) * 24), show = allSpots ? spots : spots.slice(0, 8);

  // The spread: the area between the outermost files, redder as they move apart.
  const normal = i => { const a = r.X[Math.max(0, i - 2)], b = r.X[Math.min(n - 1, i + 2)], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return [(b[1] - a[1]) / l, -(b[0] - a[0]) / l]; };
  const outer = i => { const [x, y] = normal(i); let lo = null, hi = null, a = 0, b = 0; shift.forEach((s, k) => { const v = s.dx[i] * x + s.dy[i] * y; if (!r.ok[k][i] || !Number.isFinite(v)) return; if (lo === null || v < a) { a = v; lo = k; } if (hi === null || v > b) { b = v; hi = k; } }); return lo === null ? [R[i], R[i]] : [put(lo, i), put(hi, i)]; };
  for (const [a, b, l] of runsOf(n, level)) if (l) {
    const left = [], right = []; for (let i = a; i <= b; i++) { const [p, q] = outer(i); left.push(p); right.push(q); }
    L.polygon(left.concat(right.reverse()), { stroke: false, fillColor: red(l / 24), fillOpacity: .3 + .3 * l / 24, interactive: false, smoothFactor: 0 }).addTo(layer);
  }
  if ($('showfiles').checked) used.forEach((f, k) => {
    const lines = []; let seg = null;
    for (let i = 0; i < n; i++) if (Number.isFinite(shift[k].dx[i])) { if (!seg) lines.push(seg = []); seg.push(put(k, i)); } else seg = null;
    for (const g of ignored) if (g.k === k && g.kind === 'route') L.polyline(Array.from({ length: Math.min(n - 1, g.b + 1) - Math.max(0, g.a - 1) + 1 }, (_, q) => Math.max(0, g.a - 1) + q).filter(i => Number.isFinite(r.shift[k].dx[i])).map(i => [P[i].lat + r.shift[k].dy[i] * r.proj.y, P[i].lon + r.shift[k].dx[i] * r.proj.x]), { color: dark ? '#b9c4c0' : '#7c8783', weight: 2, dashArray: '2 6', smoothFactor: .5 }).bindTooltip(`${esc(f.name)}: ignored here`, { sticky: true }).addTo(layer);
    L.polyline(lines, { color: MAPCOL[f.color], weight: 2.2, opacity: 1, dashArray: f.traced ? '6 5' : null, smoothFactor: .5 }).bindTooltip(esc(f.name), { sticky: true }).addTo(layer);
  });
  L.polyline(R, { color: edge, weight: 6.5, interactive: false }).addTo(layer);
  L.polyline(R, { color: ink, weight: 3.5, interactive: false }).addTo(layer);
  for (const [a, b, l] of runsOf(n, level)) if (l) L.polyline(R.slice(a, b + 1), { color: red(l / 24), weight: 4, interactive: false, smoothFactor: .5 }).addTo(layer);
  if (snapped) L.polyline(snapped.route.map(p => [p.lat, p.lon]), { color: dark ? '#d9ff43' : '#a0148c', weight: 3, dashArray: '8 6', interactive: false }).addTo(layer);
  show.forEach((s, i) => { L.marker(R[s.at], { icon: L.divIcon({ className: 'pin', html: String(i + 1), iconSize: [27, 27], iconAnchor: [-4, 31] }), keyboard: false }).on('click', () => goSpot(i)).addTo(layer); });
  $('key').innerHTML = `<span class="ramp">Within ${NEAR_M} m<i></i>${FAR_M} m apart</span>${ignored.some(g => g.kind === 'route') ? '<span><i class="dots"></i>Ignored, different route</span>' : ''}${snapped ? `<span><i style="background:${dark ? '#8aa31f' : '#a0148c'}"></i>Snap suggestion</span>` : ''}<span>${top > 1.05 ? `Gaps drawn up to ${top < 3 ? top.toFixed(1) : Math.round(top)}× wider than life so you can see them. Zoom in for true scale.` : 'Gaps drawn at true scale.'}</span>`;
}
function mark(i) {
  if (!map || !res) return; const p = i === null ? null : res.route[i];
  if (!p) { if (dot) { dot.remove(); dot = null; } return; }
  if (!dot) dot = L.circleMarker(p, { radius: 8, color: '#0c2a25', weight: 3, fillColor: '#d9ff43', fillOpacity: 1, interactive: false }).addTo(layer); else dot.setLatLng(p);
}
function goSpot(i, list = spots) { const s = list[i]; if (!s) return; const a = Math.max(0, s.a - 15), b = s.b + 15; map.fitBounds(L.latLngBounds(res.route.slice(a, b).map(p => [p.lat, p.lon])), { padding: [40, 40], maxZoom: 18.5 }); mark(s.at); if (innerWidth <= 940) $('mapwrap').scrollIntoView({ block: 'start' }); }

/* ---------- charts ---------- */
const nice = (lo, hi, n) => { const w = (hi - lo) / n || 1, p = 10 ** Math.floor(Math.log10(w)), s = [1, 2, 5, 10].map(q => q * p).find(q => q >= w), o = []; for (let v = Math.ceil(lo / s) * s; v <= hi + 1e-9; v += s) o.push(+v.toFixed(6)); return o; };
function chart(el, H, series, band, lo, hi, fmt, tip) {
  const W = el.clientWidth; if (W < 80) return; const n = res.s.length, l = 44, rt = 10, t = 8, b = 26, X = i => l + (W - l - rt) * res.s[i] / res.length, Y = v => t + (H - t - b) * (hi - Math.max(lo, Math.min(hi, v))) / (hi - lo), N = Math.min(n, Math.round(W * 1.2)), step = n / N;
  // Each column shows its most extreme value, so short spikes are not lost.
  const path = s => { let d = '', pen = false; for (let c = 0; c < N; c++) { const a = Math.floor(c * step), z = Math.max(a + 1, Math.floor((c + 1) * step)); let at = -1; for (let i = a; i < z; i++) if (Number.isFinite(s.v[i]) && (!s.ok || s.ok[i]) && (at < 0 || Math.abs(s.v[i] - (s.mid || 0)) > Math.abs(s.v[at] - (s.mid || 0)))) at = i; if (at < 0) { pen = false; continue; } d += (pen ? 'L' : 'M') + X(at).toFixed(1) + ' ' + Y(s.v[at]).toFixed(1); pen = true; } return d; };
  let up = '', dn = ''; for (let c = 0; c < N; c++) { const i = Math.min(n - 1, Math.floor(c * step)); up += (c ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(band[i][1]).toFixed(1); dn = 'L' + X(i).toFixed(1) + ' ' + Y(band[i][0]).toFixed(1) + dn; }
  el.innerHTML = `<svg height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${fmt.label}">` +
    nice(lo, hi, 4).map(v => `<line x1="${l}" x2="${W - rt}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--line)"/><text x="${l - 6}" y="${Y(v) + 4}" text-anchor="end">${v < 0 ? '−' + -v : v}</text>`).join('') +
    nice(0, res.length / 1000, W < 500 ? 4 : 8).map(v => `<text x="${l + (W - l - rt) * v * 1000 / res.length}" y="${H - 6}" text-anchor="${v ? 'middle' : 'start'}">${v}${v ? '' : ' km'}</text>`).join('') +
    `<path d="${up}${dn}Z" fill="var(--dim)" opacity=".28"/>` + series.map(s => `<path d="${path(s)}" fill="none" stroke="${s.c}" stroke-width="${s.w || 1.6}" stroke-linejoin="round" ${s.dash ? 'stroke-dasharray="5 4"' : ''}/>`).join('') +
    `<line class="x" y1="${t}" y2="${H - b}" stroke="var(--ink)" visibility="hidden"/></svg><div class="tip" hidden></div>`;
  const line = el.querySelector('.x'), box = el.querySelector('.tip');
  el.onpointermove = e => { const x = e.clientX - el.getBoundingClientRect().left, d = Math.max(0, Math.min(1, (x - l) / (W - l - rt))) * res.length; let i = Math.min(n - 1, Math.round(d / res.length * (n - 1))); line.setAttribute('x1', X(i)); line.setAttribute('x2', X(i)); line.setAttribute('visibility', 'visible'); box.innerHTML = `${km(res.s[i])}<br>` + tip(i); box.hidden = false; box.style.left = Math.max(0, x > W / 2 ? X(i) - box.offsetWidth - 10 : Math.min(W - box.offsetWidth, X(i) + 10)) + 'px'; mark(i); };
  el.onpointerleave = () => { line.setAttribute('visibility', 'hidden'); box.hidden = true; mark(null); };
}
function drawCharts() {
  if (!res) return; const r = res, col = f => `var(--f${f.color})`;
  const top = Math.min(60, Math.max(12, ...r.files.map(f => f.worst), Math.max(...r.conf)) * 1.05);
  const row = (f, t) => `<i style="background:${col(f)}"></i>${esc(f.name.length > 26 ? f.name.slice(0, 25) + '…' : f.name)}: ${t}<br>`;
  chart($('c1'), 230, used.map((f, k) => ({ v: r.off[k], ok: r.ok[k], c: col(f), dash: f.traced })), Array.from(r.conf, v => [-v, v]), -top, top, { label: 'Sideways difference of each file from the estimated route' },
    i => used.map((f, k) => row(f, r.ok[k][i] ? `${m(Math.abs(r.off[k][i]))} m ${r.off[k][i] > 0 ? 'right' : 'left'}` : Number.isFinite(r.shift[k].dx[i]) ? 'ignored' : 'not here')).join('') + `Estimate ±${m(r.conf[i])} m`);
  const has = !!r.vert; $('c2').hidden = !has; $('elesub').textContent = has ? 'Metres above sea level: each file, the estimate in bold, and its likely error in grey.' : 'None of these files contain elevation.';
  if (!has) return;
  const v = r.vert, mid = med(v.z); let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < v.z.length; i++) { lo = Math.min(lo, v.z[i] - v.conf[i]); hi = Math.max(hi, v.z[i] + v.conf[i]); v.off.forEach(o => { if (Number.isFinite(o[i])) { lo = Math.min(lo, v.z[i] + o[i]); hi = Math.max(hi, v.z[i] + o[i]); } }); }
  const p = Math.max(3, (hi - lo) * .05); lo -= p; hi += p;
  chart($('c2'), 230, used.map((f, k) => ({ v: v.z.map((z, i) => z + v.off[k][i]), c: col(f), dash: f.traced, mid })).concat({ v: v.z, c: 'var(--ink)', w: 2.6, mid }), Array.from(v.z, (z, i) => [z - v.conf[i], z + v.conf[i]]), lo, hi, { label: 'Elevation of each file and the estimate' },
    i => used.map((f, k) => Number.isFinite(v.off[k][i]) ? row(f, `${Math.round(v.z[i] + v.off[k][i])} m`) : '').join('') + `Estimate ${Math.round(v.z[i])} m ±${m(v.conf[i])} m`);
}

/* ---------- downloads and snapping ---------- */
function save(name, type, text) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
const gpx = (route, name) => `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="True route finder" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>${name}</name><trkseg>\n` + route.map(p => `<trkpt lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">${Number.isFinite(p.ele) ? `<ele>${p.ele.toFixed(1)}</ele>` : ''}</trkpt>`).join('\n') + '\n</trkseg></trk>\n</gpx>\n';
$('dlgpx').onclick = () => save('estimated-route.gpx', 'application/gpx+xml', gpx(res.route, 'Estimated route'));
$('dlsnap').onclick = () => save('snapped-route.gpx', 'application/gpx+xml', gpx(snapped.route, 'Snapped route'));
$('dlcsv').onclick = () => {
  const q = s => { s = String(s); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; }, f = (v, d = 1) => Number.isFinite(v) ? v.toFixed(d) : '';
  const head = ['distance_m', 'lat', 'lon', 'elevation_m', 'sideways_accuracy_m', 'elevation_accuracy_m', ...used.flatMap(u => [q(u.name + ' sideways difference (m, right is positive)'), q(u.name + ' elevation difference (m)')])];
  save('route-differences.csv', 'text/csv', '\ufeff' + [head.join(',')].concat(res.route.map((p, i) => [f(res.s[i]), f(p.lat, 7), f(p.lon, 7), f(p.ele), f(res.conf[i]), res.vert && res.vert.count > 1 ? f(res.vert.conf[i]) : '', ...used.flatMap((_, k) => [res.ok[k][i] ? f(res.off[k][i]) : '', res.vert ? f(res.vert.off[k][i]) : ''])].join(','))).join('\n'));
};
$('snap').onclick = async () => {
  const mine = run; $('snap').disabled = true; $('snapnote').textContent = 'Looking up mapped paths near the route.';
  try {
    const ways = await fetchWays(res.route); if (mine !== run) return;
    const s = ways.length ? snapRoute(res.route, res.conf, ways, res.h) : null;
    if (!s || s.share < .05) $('snapnote').textContent = 'No mapped path runs close enough along this route to suggest a snap.';
    else { snapped = s; $('snapnote').textContent = `Mapped paths match ${pct(s.share)} of the route, on average ${m(s.moved)} m from the estimate. The suggestion is the dashed purple line. The rest is left as estimated. Mapped paths can be wrong too, so check it before relying on it.`; $('snapacts').hidden = false; drawMap(); }
  } catch (e) { $('snapnote').textContent = e instanceof TypeError ? 'Could not reach the OpenStreetMap lookup service.' : e.message; } finally { $('snap').disabled = false; }
};
$('unsnap').onclick = () => { snapped = null; $('snapacts').hidden = true; $('snapnote').textContent = snapText; drawMap(); };

/* ---------- events ---------- */
$('pick').onchange = e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) addFiles(l); };
$('clear').onclick = () => { files = []; used = []; isExample = false; note(''); go(''); refresh(); };
$('example').onclick = () => { files = []; exampleFiles().forEach(push); isExample = true; note(''); go('results'); refresh(true); };
$('files').onchange = e => { const d = e.target.dataset, f = files.find(x => x.id === +(d.on ?? d.type)); if (!f) return; if ('on' in d) f.on = e.target.checked; else f.traced = e.target.value === 'traced'; refresh(); };
$('files').onclick = e => { const id = e.target.dataset.rm; if (id !== undefined) { files = files.filter(f => f.id !== +id); if (!files.length) isExample = false; refresh(true); } };
$('limit').oninput = () => { if (res) { drawSpots(); drawAnswer(); drawMap(); } };
$('spots').onclick = e => { const b = e.target.closest('[data-spot]'); if (b) goSpot(+b.dataset.spot); };
$('skips').onclick = e => { const b = e.target.closest('[data-skip]'); if (b) goSpot(+b.dataset.skip, ignored); };
$('more').onclick = () => { allSpots = !allSpots; drawSpots(); drawMap(); };
for (const b of document.querySelectorAll('[name=base]')) b.onchange = () => { setBase(); if (res) drawMap(); };
night.addEventListener('change', () => res && drawMap());
$('showfiles').onchange = $('stretch').onchange = () => res && drawMap();
$('fit').onclick = () => map.fitBounds(L.latLngBounds(res.route.map(p => [p.lat, p.lon])), { padding: [24, 24] });
let depth = 0; const isFile = e => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragenter', e => { if (isFile(e)) { depth++; $('drop').hidden = false; } });
addEventListener('dragleave', e => { if (isFile(e) && --depth <= 0) { depth = 0; $('drop').hidden = true; } });
addEventListener('dragover', e => { if (isFile(e)) e.preventDefault(); });
addEventListener('drop', e => { if (!isFile(e)) return; e.preventDefault(); depth = 0; $('drop').hidden = true; addFiles([...e.dataTransfer.files]); });
let lastW = 0; const sized = new ResizeObserver(() => { const w = $('charts').clientWidth; if (w !== lastW) { lastW = w; if (map) map.invalidateSize(); drawCharts(); } }); sized.observe($('charts'));

/* ---------- views: introduction, results, about ---------- */
const at = () => location.hash.slice(1);
function go(v) { if (at() !== v) history.pushState(null, '', v ? '#' + v : location.pathname + location.search); view(); }
function view() {
  if (at() === 'results' && !files.length) history.replaceState(null, '', location.pathname + location.search);
  const v = at() === 'about' ? 'about' : at() === 'results' ? 'results' : 'intro', was = document.body.dataset.view;
  document.body.dataset.view = v; $('toresults').hidden = $('back').hidden = !files.length; if (v === 'results') $('back').hidden = true;
  $('example').hidden = files.length > 0;
  for (const [id, n] of [['home', 'intro'], ['toresults', 'results'], ['toabout', 'about']]) n === v ? $(id).setAttribute('aria-current', 'page') : $(id).removeAttribute('aria-current');
  if (was && was !== v) scrollTo(0, 0);
  // The map and charts cannot measure themselves while hidden.
  if (v === 'results' && was !== v && res) drawAll(true);
}
addEventListener('hashchange', view); addEventListener('popstate', view);
for (const a of document.querySelectorAll('a[data-go]')) a.onclick = e => { e.preventDefault(); go(a.dataset.go); };

/* ---------- about: one point solved by least squares ---------- */
function drawPoint() {
  const P = [['Watch A', +$('la').value, 3, 'var(--f0)'], ['Watch B', +$('lb').value, 3, 'var(--f1)'], ['Phone', +$('lp').value, 6, 'var(--f2)']], X = v => 320 + v * 16;
  const w = P.map(p => p[2] ** -2), est = P.reduce((a, p, i) => a + p[1] * w[i], 0) / w.reduce((a, b) => a + b), avg = P.reduce((a, p) => a + p[1], 0) / 3;
  const side = v => Math.abs(v) < .05 ? 'on the centre line' : `${Math.abs(v).toFixed(1)} m ${v > 0 ? 'right' : 'left'}`;
  $('lsq').innerHTML = [-15, -10, -5, 0, 5, 10, 15].map(v => `<line x1="${X(v)}" x2="${X(v)}" y1="14" y2="172" stroke="var(--line)"/><text x="${X(v)}" y="196" text-anchor="middle">${v ? Math.abs(v) + ' m' : '0'}</text>`).join('') +
    `<line x1="${X(avg)}" x2="${X(avg)}" y1="14" y2="172" stroke="var(--dim)" stroke-width="2" stroke-dasharray="5 5"/><line x1="${X(est)}" x2="${X(est)}" y1="14" y2="172" stroke="var(--ink)" stroke-width="5" stroke-linecap="round"/>` +
    P.map((p, i) => `<line x1="${X(p[1] - p[2])}" x2="${X(p[1] + p[2])}" y1="${42 + i * 50}" y2="${42 + i * 50}" stroke="${p[3]}" stroke-width="4" stroke-linecap="round" opacity=".45"/><circle cx="${X(p[1])}" cy="${42 + i * 50}" r="9" fill="${p[3]}" stroke="var(--soft)" stroke-width="2"/>`).join('');
  $('lsqout').innerHTML = `<b>Least squares: ${side(est)}</b> (solid line)<br>Plain average: ${side(avg)} (dashed line)`;
}
for (const id of ['la', 'lb', 'lp']) $(id).oninput = drawPoint;
drawPoint();
// Average error in metres over 12 simulated routes each: [set, estimate, best single file].
$('bars').innerHTML = [['Two similar files', 2.8, 3.9], ['Three files of mixed quality', 2.4, 3.0], ['Five files, one poor', 1.8, 2.9], ['Three files, one with a bad stretch', 2.1, 3.0]].map(([n, a, b]) => `<div><b>${n}</b><span><i class="est" style="width:${a / 4 * 100}%"></i>${a.toFixed(1)} m estimate</span><span><i style="width:${b / 4 * 100}%"></i>${b.toFixed(1)} m best file</span></div>`).join('');

refresh();
