// Optional suggestion: line the estimated route up with nearby OpenStreetMap paths.
// Off by default. Sends only the bounding box of the route to the Overpass service.
const OVERPASS = 'https://overpass-api.de/api/interpreter';

async function fetchWays(route) {
  let a = 90, b = 180, c = -90, d = -180;
  for (const p of route) { a = Math.min(a, p.lat); c = Math.max(c, p.lat); b = Math.min(b, p.lon); d = Math.max(d, p.lon); }
  const pad = .0006, box = [a - pad, b - pad, c + pad, d + pad].map(v => v.toFixed(5));
  if ((c - a) * (d - b) > .25) throw new Error('This route covers too large an area for a path lookup.');
  const q = `[out:json][timeout:25];way[highway][highway!~"^(proposed|construction|corridor)$"](${box.join(',')});out geom qt;`;
  const res = await fetch(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: q }) });
  if (!res.ok) throw new Error('OpenStreetMap lookup is busy (' + res.status + '). Try again in a minute.');
  return (await res.json()).elements.filter(w => w.geometry && w.geometry.length > 1);
}

// Picks the most plausible sequence of ways (Viterbi): close to the route, heading the same way,
// and without jumping between parallel paths. Points with nothing suitable nearby stay where they are.
function snapRoute(route, conf, ways, h) {
  const k = 111195, kx = k * Math.cos(route[0].lat * Math.PI / 180), o = route[0];
  const xy = p => [(p.lon - o.lon) * kx, (p.lat - o.lat) * k], cell = 40, grid = new Map();
  ways.forEach((w, id) => { const g = w.geometry.map(xy); for (let i = 1; i < g.length; i++) { const [a, b] = [g[i - 1], g[i]], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / cell) || 1; for (let q = 0; q <= n; q++) { const key = Math.floor((a[0] + (b[0] - a[0]) * q / n) / cell) + ',' + Math.floor((a[1] + (b[1] - a[1]) * q / n) / cell); if (!grid.has(key)) grid.set(key, new Set()); grid.get(key).add(id + ':' + i); } } w.xy = g; });
  const X = route.map(xy), step = Math.max(1, Math.round(6 / h)), idx = []; for (let i = 0; i < X.length; i += step) idx.push(i);
  const layers = idx.map(i => {
    const p = X[i], a = X[Math.max(0, i - 3)], b = X[Math.min(X.length - 1, i + 3)], hx = b[0] - a[0], hy = b[1] - a[1], hl = Math.hypot(hx, hy) || 1;
    const lim = Math.min(25, Math.max(8, conf[i] * 1.5)), seen = new Map(), cx = Math.floor(p[0] / cell), cy = Math.floor(p[1] / cell);
    for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) for (const s of grid.get((cx + u) + ',' + (cy + v)) || []) {
      const [w, j] = s.split(':').map(Number), A = ways[w].xy[j - 1], B = ways[w].xy[j], ux = B[0] - A[0], uy = B[1] - A[1], l = Math.hypot(ux, uy); if (!l) continue;
      const t = Math.max(0, Math.min(1, ((p[0] - A[0]) * ux + (p[1] - A[1]) * uy) / l / l)), q = [A[0] + t * ux, A[1] + t * uy], d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      const turn = 1 - Math.abs(ux * hx + uy * hy) / l / hl; if (d > lim || turn > .3) continue;
      const cost = (d / (conf[i] / 2)) ** 2 / 2 + turn * 6; if (!seen.has(w) || cost < seen.get(w).cost) seen.set(w, { w, q, cost });
    }
    return [{ w: -1, q: p, cost: 2.5 }, ...[...seen.values()].sort((a, b) => a.cost - b.cost).slice(0, 5)];
  });
  layers[0].forEach(c => { c.sum = c.cost; });
  for (let i = 1; i < layers.length; i++) for (const c of layers[i]) { c.sum = Infinity; for (const p of layers[i - 1]) { const gap = Math.hypot(c.q[0] - p.q[0], c.q[1] - p.q[1]), t = p.sum + c.cost + (c.w === p.w ? 0 : (c.w < 0 || p.w < 0 ? 4 : 1 + Math.max(0, gap - step * h) * 1.5)); if (t < c.sum) { c.sum = t; c.from = p; } } }
  let c = layers[layers.length - 1].reduce((a, b) => b.sum < a.sum ? b : a); const out = [];
  while (c) { out.push(c); c = c.from; } out.reverse();
  const moved = out.map((c, i) => c.w < 0 ? null : Math.hypot(c.q[0] - X[idx[i]][0], c.q[1] - X[idx[i]][1])).filter(v => v !== null);
  return { route: out.map((c, i) => ({ lat: o.lat + c.q[1] / k, lon: o.lon + c.q[0] / kx, ele: route[idx[i]].ele })), share: moved.length / out.length, moved: moved.length ? moved.reduce((a, b) => a + b) / moved.length : 0 };
}
if (typeof module !== 'undefined') module.exports = { snapRoute };
