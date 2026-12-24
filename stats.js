// Accuracy statistics for each file, for the whole route or the part of it in view.
// Works on the result of analyse(). Everything is in metres.
//
// Only sideways error can be measured: being ahead or behind along the path looks the same as being right.
// So at one point a file only shows its error across the path, and north/south and east/west errors are
// worked out from how the sideways error changes as the route turns.
(() => {
const MIN_FACING = .1, MIN_METRES = 200;   // share and length of route needed facing a direction to judge it

const rank = (sorted, q) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : NaN;

// Unit vector pointing right of the direction of travel, as [east, north].
function across(X, i) { const a = X[Math.max(0, i - 2)], b = X[Math.min(X.length - 1, i + 2)], x = b[0] - a[0], y = b[1] - a[1], l = Math.hypot(x, y) || 1; return [y / l, -x / l]; }

// Differences of file k along points a to b. fair: compare with an estimate made without file k,
// because a file that helped to make the estimate looks better against it than it really is.
function sample(r, k, fair, a = 0, b = r.X.length - 1) {
  const n = b - a + 1, d = new Float64Array(n).fill(NaN), z = new Float64Array(n).fill(NaN), nx = new Float64Array(n), ny = new Float64Array(n);
  for (let i = a, j = 0; i <= b; i++, j++) {
    const u = across(r.X, i); nx[j] = u[0]; ny[j] = u[1];
    const o = r.rest[k];
    // Where no other file is present there is nothing to compare with.
    if (r.ok[k][i] && Number.isFinite(o.dx[i])) d[j] = (r.shift[k].dx[i] - (fair ? o.dx[i] : 0)) * u[0] + (r.shift[k].dy[i] - (fair ? o.dy[i] : 0)) * u[1];
    if (r.vert && Number.isFinite(r.vert.rest[k][i])) z[j] = r.vert.off[k][i] - (fair ? r.vert.rest[k][i] : 0);
  }
  return { d, z, nx, ny, h: r.h };
}

// Error at neighbouring points is alike, so 1000 points are not 1000 independent measurements.
// drift: distance over which the error stops resembling itself. count: how many independent measurements there are.
function memory(v, avg, h) {
  const n = v.length, step = Math.max(1, Math.floor(n / 4000)), at = lag => { let s = 0, c = 0; for (let i = 0; i + lag < n; i += step) { const q = (v[i] - avg) * (v[i + lag] - avg); if (q === q) { s += q; c++; } } return c > 20 ? s / c : NaN; };
  const v0 = at(0); let c = 0; for (const x of v) if (x === x) c++;
  if (!(v0 > 0)) return { drift: NaN, count: c ? 1 : 0 };
  let sum = 0, drift = NaN, last = 1; const jump = Math.max(1, Math.round(6 / h)), most = Math.min(n >> 1, Math.ceil(1500 / h));
  for (let lag = jump; lag <= most; lag += jump) {
    const p = at(lag) / v0; if (!(p > .05)) { if (isNaN(drift)) drift = lag * h; break; }
    if (isNaN(drift) && p < Math.exp(-1)) drift = (lag - jump * (Math.exp(-1) - p) / (last - p || 1)) * h;
    sum += p * jump; last = p;
  }
  return { drift, count: Math.max(1, Math.min(c, c / (1 + 2 * sum))) };
}

// Average, spread and percentiles of signed differences.
function describe(v, h) {
  const a = []; let s = 0, q = 0; for (const x of v) if (x === x) { a.push(Math.abs(x)); s += x; q += x * x; }
  const n = a.length; if (n < 10) return null;
  const abs = Float64Array.from(a).sort(), avg = s / n, rms = Math.sqrt(q / n), sd = Math.sqrt(Math.max(0, q / n - avg * avg)), m = memory(v, avg, h);
  // Range that holds the true average 95 times in 100, allowing for neighbouring points being alike.
  const range = m.count > 2 ? 1.96 * sd / Math.sqrt(m.count - 1) : Infinity;
  return { n, metres: n * h, avg, rms, sd, p50: rank(abs, .5), p68: rank(abs, .68), p95: rank(abs, .95), max: abs[n - 1], abs, drift: m.drift, count: m.count, range, steady: rms ? avg * avg / q * n : 0, real: Math.abs(avg) > range };
}

function solve(A, b) { // Gaussian elimination for the small normal equations below
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) { let p = i; for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j; [M[i], M[p]] = [M[p], M[i]]; if (Math.abs(M[i][i]) < 1e-12) return null; for (let j = i + 1; j < n; j++) { const f = M[j][i] / M[i][i]; for (let c = i; c <= n; c++) M[j][c] -= f * M[i][c]; } }
  const x = new Array(n); for (let i = n - 1; i >= 0; i--) { x[i] = M[i][n]; for (let j = i + 1; j < n; j++) x[i] -= M[i][j] * x[j]; x[i] /= M[i][i]; } return x;
}

// East/west and north/south error from sideways differences d = e.n, where n is the direction across the path.
// The steady offset b solves d = b.n, and the scatter C solves (d - b.n)^2 = n'Cn, both by least squares.
function compass(s, count) {
  let n = 0, ee = 0, en = 0, nn = 0, de = 0, dn = 0, eFacing = 0;
  for (let i = 0; i < s.d.length; i++) { const d = s.d[i], x = s.nx[i], y = s.ny[i]; if (d !== d) continue; n++; ee += x * x; en += x * y; nn += y * y; de += d * x; dn += d * y; if (x * x > .5) eFacing++; }
  const enough = c => c >= n * MIN_FACING && c * s.h >= MIN_METRES, seesE = enough(eFacing), seesN = enough(n - eFacing);
  const out = { e: null, n: null, avg: null, cov: null }; if (n < 10) return out;
  const both = seesE && seesN, g = n * 1e-3, avg = both ? solve([[ee + g, en], [en, nn + g]], [de, dn]) : [0, 0];
  // Written as size + stretch + tilt. The small ridge on the tilt keeps grid-like routes, which never show it, solvable.
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], t = [0, 0, 0];
  for (let i = 0; i < s.d.length; i++) { const d = s.d[i], x = s.nx[i], y = s.ny[i]; if (d !== d) continue; const q = (d - avg[0] * x - avg[1] * y) ** 2, f = [1, x * x - y * y, 2 * x * y]; for (let a = 0; a < 3; a++) { t[a] += f[a] * q; for (let b = 0; b < 3; b++) A[a][b] += f[a] * f[b]; } }
  if (!both) { // The path only ever faces one way, so only the error across it can be given.
    const v = Math.sqrt(t[0] / n); if (seesE) out.e = { rms: v, count: count }; else if (seesN) out.n = { rms: v, count: count }; return out;
  }
  A[1][1] += n * .01; A[2][2] += n * .01;
  const [size, stretch, tilt0] = solve(A, t), floor = Math.max(size, 0) * .02, ve = Math.max(floor, size + stretch), vn = Math.max(floor, size - stretch), lim = Math.sqrt(ve * vn) * .98, tilt = Math.max(-lim, Math.min(lim, tilt0));
  out.avg = avg; out.cov = [ve, tilt, vn];
  out.e = { rms: Math.sqrt(ve + avg[0] ** 2), avg: avg[0], sd: Math.sqrt(ve), count: count * eFacing / n };
  out.n = { rms: Math.sqrt(vn + avg[1] ** 2), avg: avg[1], sd: Math.sqrt(vn), count: count * (1 - eFacing / n) };
  return out;
}

// Outline of the area expected to hold a share p of the errors: [east, north] points.
function ellipse(c, p, steps = 72) {
  const [a, b, d] = c.cov, m = (a + d) / 2, q = Math.hypot((a - d) / 2, b), k = Math.sqrt(-2 * Math.log(1 - p)), l1 = k * Math.sqrt(m + q), l2 = k * Math.sqrt(Math.max(0, m - q)), t = .5 * Math.atan2(2 * b, a - d), o = [];
  for (let i = 0; i < steps; i++) { const w = i / steps * 2 * Math.PI, x = l1 * Math.cos(w), y = l2 * Math.sin(w); o.push([c.avg[0] + x * Math.cos(t) - y * Math.sin(t), c.avg[1] + x * Math.sin(t) + y * Math.cos(t)]); }
  return o;
}

function accuracy(r, fair, a = 0, b = r.X.length - 1) {
  const files = r.shift.map((_, k) => { const s = sample(r, k, fair, a, b), side = describe(s.d, r.h), up = describe(s.z, r.h); return { k, s, side, up, ...compass(s, side ? side.count : 0) }; });
  // Typical difference between each two files.
  const pairs = r.shift.map((p, i) => r.shift.map((q, j) => {
    if (i === j) return null; let s = 0, c = 0; const step = Math.max(1, Math.floor((b - a) / 3000));
    for (let t = a; t <= b; t += step) if (r.ok[i][t] && r.ok[j][t]) { const u = across(r.X, t); s += ((p.dx[t] - q.dx[t]) * u[0] + (p.dy[t] - q.dy[t]) * u[1]) ** 2; c++; }
    return c > 10 ? Math.sqrt(s / c) : null;
  }));
  // The recordings taken together, by direction.
  const pool = get => { const v = files.filter(f => r.vote[f.k] && get(f)); if (!v.length) return null; const w = v.reduce((t, f) => t + get(f).n0, 0); return { rms: Math.sqrt(v.reduce((t, f) => t + get(f).rms ** 2 * get(f).n0, 0) / w), count: v.reduce((t, f) => t + get(f).count, 0) }; };
  const tag = (x, f) => x && { ...x, n0: f.n };
  const all = { side: pool(f => tag(f.side, f.side || {})), e: pool(f => tag(f.e, f.side || {})), n: pool(f => tag(f.n, f.side || {})), up: pool(f => tag(f.up, f.up || {})) };
  return { files, pairs, all };
}

// Is one of two RMS values larger by more than chance would explain?
const differs = (p, q) => Math.abs(Math.log(p.rms / q.rms)) > Math.max(Math.log(1.15), 1.96 * Math.sqrt(.5 / Math.max(1, p.count) + .5 / Math.max(1, q.count)));

const api = { accuracy, sample, describe, compass, ellipse, differs, across };
if (typeof module !== 'undefined') module.exports = api; else window.Stats = api;
})();
