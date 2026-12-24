// Route estimator. Runs as a web worker in the page and as a module in tests.
// Input: tracks = [{name, traced?, pts:[{lat,lon,ele?,gap?}]}]. gap marks a point reached after a recording break.
// A traced file (drawn on a map) is measured against the route but has no say in it.
// All geometry is in metres on a local flat grid.

const R = 6371008.8, RAD = Math.PI / 180;
const CAP = 60;            // m: cost limit when lining files up, so a detour cannot drag the match about
const LIMIT = 25;          // m: a file further than this from the others is on a different route there, and is ignored
const REJOIN = 8;          // m: a split lasts until the file is back this close,
const SETTLE = 12;         // m: and then stays within this
const SETTLED = 40;        // m: for this far along the route
const LEAD = 400;          // m: the longest lead-in or lead-out put down to a split
const FLOOR = 1.5;         // m: no file is ever trusted to better than this
const CORNER = 5;          // m: length scale of the smoothing term

const median = a => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const quantile = (a, q) => { if (!a.length) return NaN; const s = Float64Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

function makeProjection(tracks) {
  let a = 90, b = -90, lon0 = tracks[0].pts[0].lon;
  for (const t of tracks) for (const p of t.pts) { a = Math.min(a, p.lat); b = Math.max(b, p.lat); }
  const lat0 = (a + b) / 2, k = Math.cos(lat0 * RAD);
  const wrap = d => ((d + 540) % 360) - 180;
  return {
    fwd: p => [wrap(p.lon - lon0) * RAD * R * k, (p.lat - lat0) * RAD * R, Number.isFinite(p.ele) ? p.ele : NaN, p.gap ? 1 : 0],
    inv: ([x, y]) => ({ lat: lat0 + y / R / RAD, lon: wrap(lon0 + x / (R * k) / RAD) })
  };
}

function lengths(P) { const s = new Float64Array(P.length); for (let i = 1; i < P.length; i++) s[i] = s[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); return s; }

function resample(P, h) {
  const s = lengths(P), L = s[s.length - 1], n = Math.max(2, Math.round(L / h) + 1), out = [];
  for (let i = 0, j = 0; i < n; i++) {
    const d = L * i / (n - 1);
    while (j < P.length - 2 && s[j + 1] < d) j++;
    const w = s[j + 1] > s[j] ? Math.min(1, (d - s[j]) / (s[j + 1] - s[j])) : 0;
    out.push([P[j][0] + w * (P[j + 1][0] - P[j][0]), P[j][1] + w * (P[j + 1][1] - P[j][1]), w ? P[j][2] + w * (P[j + 1][2] - P[j][2]) : P[j][2], P[j + 1][3]]);
  }
  return out;
}

// Order-preserving alignment of two evenly spaced lines (dynamic time warping with a capped cost,
// so detours and missing ends cost a fixed amount rather than dragging the match about).
// band: optional [lo[], hi[]] of allowed b indexes for each a index.
function align(A, B, band) {
  const n = A.length, m = B.length, lo = band ? band[0] : null, hi = band ? band[1] : null;
  const off = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) off[i + 1] = off[i] + (band ? hi[i] - lo[i] + 1 : m);
  const dir = new Uint8Array(off[n]);
  let prev = new Float64Array(m).fill(Infinity), cur = new Float64Array(m).fill(Infinity), pl = 0, ph = -1;
  for (let i = 0; i < n; i++) {
    const a = lo ? lo[i] : 0, b = hi ? hi[i] : m - 1, ax = A[i][0], ay = A[i][1];
    for (let j = a; j <= b; j++) {
      const c = Math.min(CAP, Math.hypot(ax - B[j][0], ay - B[j][1])) + 0.05;
      let best = i || j ? Infinity : 0, d = 0;
      if (i && j - 1 >= pl && j - 1 <= ph && prev[j - 1] < best) { best = prev[j - 1]; d = 1; }
      if (i && j >= pl && j <= ph && prev[j] + c * .3 < best) { best = prev[j] + c * .3; d = 2; }
      if (j > a && cur[j - 1] + c * .3 < best) { best = cur[j - 1] + c * .3; d = 3; }
      cur[j] = best + c; dir[off[i] + j - a] = d;
    }
    pl = a; ph = b; [prev, cur] = [cur, prev];
  }
  const jl = new Int32Array(n).fill(m), jh = new Int32Array(n).fill(-1);
  let i = n - 1, j = m - 1;
  for (;;) {
    jl[i] = Math.min(jl[i], j); jh[i] = Math.max(jh[i], j);
    const d = dir[off[i] + j - (lo ? lo[i] : 0)];
    if (d === 1) { i--; j--; } else if (d === 2) i--; else if (d === 3) j--; else break;
  }
  return { cost: prev[m - 1], jl, jh };
}

function alignFine(A, B) {
  const f = Math.max(1, Math.ceil(Math.max(A.length, B.length) / 1100));
  if (f === 1) return align(A, B);
  const pick = P => { const o = []; for (let i = 0; i < P.length; i += f) o.push(P[i]); return o; };
  const c = align(pick(A), pick(B)), nc = c.jl.length, m = B.length, pad = 4 * f + 8;
  const lo = new Int32Array(A.length), hi = new Int32Array(A.length);
  for (let i = 0; i < A.length; i++) {
    const q = Math.min(nc - 1, Math.floor(i / f)), q2 = Math.min(nc - 1, q + 1);
    lo[i] = Math.max(0, c.jl[q] * f - pad); hi[i] = Math.min(m - 1, c.jh[q2] * f + pad);
  }
  lo[0] = 0; hi[A.length - 1] = m - 1;
  return align(A, B, [lo, hi]);
}

// Nearest point to p on line B between indexes a and b.
function foot(p, B, a, b) {
  let best = Infinity, x = 0, y = 0, at = a;
  for (let j = Math.max(0, a); j < Math.min(B.length - 1, Math.max(b, a + 1)); j++) {
    const ux = B[j + 1][0] - B[j][0], uy = B[j + 1][1] - B[j][1], l = ux * ux + uy * uy;
    const t = l ? Math.max(0, Math.min(1, ((p[0] - B[j][0]) * ux + (p[1] - B[j][1]) * uy) / l)) : 0;
    const qx = B[j][0] + t * ux, qy = B[j][1] + t * uy, d = (p[0] - qx) ** 2 + (p[1] - qy) ** 2;
    if (d < best) { best = d; x = qx; y = qy; at = j + t; }
  }
  return { x, y, d: Math.sqrt(best), at };
}

const closed = P => { const L = lengths(P); return L[L.length - 1] > 300 && Math.hypot(P[0][0] - P[P.length - 1][0], P[0][1] - P[P.length - 1][1]) < 80; };

// Orient B to run the same way as A, and for loops to start at the same place.
function orient(A, B, h) {
  const opts = [{ P: B, flip: false, shift: false }, { P: [...B].reverse(), flip: true, shift: false }];
  if (closed(A) && closed(B)) for (const o of opts.slice()) {
    let k = 0, best = Infinity;
    o.P.forEach((p, i) => { const d = Math.hypot(p[0] - A[0][0], p[1] - A[0][1]); if (d < best) { best = d; k = i; } });
    if (Math.min(k, B.length - k) * h > 100) opts.push({ P: o.P.slice(k).concat(o.P.slice(0, k + 1)), flip: o.flip, shift: true });
  }
  const th = P => { const f = Math.ceil(P.length / 500), o = []; for (let i = 0; i < P.length; i += f) o.push(P[i]); return o; };
  const a = th(A); let win = null;
  // A small penalty keeps the recorded direction unless turning it round is clearly better.
  opts.forEach((o, i) => { const c = align(a, th(o.P)).cost * (i ? 1.05 : 1); if (!win || c < win.c) win = { c, ...o }; });
  return win;
}

// Penalised weighted least squares: minimise  sum w_i (x_i - z_i)^2 + lam * sum (second difference of x)^2.
// The normal equations are pentadiagonal; solved by LDL' in one pass.
function smoothSolve(w, zs, lam) {
  const n = w.length, d0 = new Float64Array(n), d1 = new Float64Array(n), d2 = new Float64Array(n);
  for (let i = 0; i < n; i++) d0[i] = w[i] + 1e-9;
  for (let i = 1; i < n - 1; i++) {
    d0[i - 1] += lam; d0[i] += 4 * lam; d0[i + 1] += lam;
    d1[i - 1] -= 2 * lam; d1[i] -= 2 * lam; d2[i - 1] += lam;
  }
  const D = new Float64Array(n), e = new Float64Array(n), f = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    D[i] = d0[i] - (i > 0 ? e[i - 1] ** 2 * D[i - 1] : 0) - (i > 1 ? f[i - 2] ** 2 * D[i - 2] : 0);
    if (i < n - 1) e[i] = (d1[i] - (i > 0 ? f[i - 1] * D[i - 1] * e[i - 1] : 0)) / D[i];
    if (i < n - 2) f[i] = d2[i] / D[i];
  }
  return zs.map(z => {
    const x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = z[i] - (i > 0 ? e[i - 1] * x[i - 1] : 0) - (i > 1 ? f[i - 2] * x[i - 2] : 0);
    for (let i = 0; i < n; i++) x[i] /= D[i];
    for (let i = n - 1; i >= 0; i--) x[i] -= (i < n - 1 ? e[i] * x[i + 1] : 0) + (i < n - 2 ? f[i] * x[i + 2] : 0);
    return x;
  });
}

function movingMean(v, ok, r) {
  const n = v.length, out = new Float64Array(n); let s = 0, c = 0, a = 0, b = -1;
  for (let i = 0; i < n; i++) {
    while (b < Math.min(n - 1, i + r)) { b++; if (ok[b]) { s += v[b]; c++; } }
    while (a < i - r) { if (ok[a]) { s -= v[a]; c--; } a++; }
    out[i] = c ? s / c : NaN;
  }
  return out;
}

const project = (tracks, proj) => tracks.map(t => { const o = []; for (const p of t.pts) { const q = proj.fwd(p), l = o[o.length - 1]; if (!l || Math.hypot(q[0] - l[0], q[1] - l[1]) > .3) o.push(q); } return o; });

// Overlap check, run before any route is estimated. share[a][b] = part of file a lying within NEAR of file b.
// Files are grouped when at least MIN_SHARE of the shorter one lies along the other.
const NEAR = LIMIT, MIN_SHARE = .5;
function overlap(tracks) {
  const proj = makeProjection(tracks), raw = project(tracks, proj), K = raw.length;
  const len = raw.map(P => P.length > 1 ? lengths(P)[P.length - 1] : 0);
  const S = raw.map((P, k) => P.length > 1 ? resample(P, Math.max(10, len[k] / 1500)) : []);
  // A coarse grid of cells makes "is anything of b near this point" quick for long files.
  const cells = S.map(P => { const m = new Map(); for (let j = 0; j < P.length - 1; j++) { const steps = Math.ceil(Math.hypot(P[j + 1][0] - P[j][0], P[j + 1][1] - P[j][1]) / NEAR) || 1; for (let q = 0; q <= steps; q++) { const x = P[j][0] + (P[j + 1][0] - P[j][0]) * q / steps, y = P[j][1] + (P[j + 1][1] - P[j][1]) * q / steps, c = Math.floor(x / NEAR) + ',' + Math.floor(y / NEAR); if (!m.has(c)) m.set(c, new Set()); m.get(c).add(j); } } return m; });
  const share = S.map((A, a) => S.map((B, b) => {
    if (a === b) return 1; if (!A.length || !B.length) return 0;
    let hit = 0;
    for (const p of A) { let ok = false; const cx = Math.floor(p[0] / NEAR), cy = Math.floor(p[1] / NEAR);
      for (let u = -2; u <= 2 && !ok; u++) for (let v = -2; v <= 2 && !ok; v++) for (const j of cells[b].get((cx + u) + ',' + (cy + v)) || []) if (foot(p, B, j, j + 1).d <= NEAR) { ok = true; break; }
      if (ok) hit++; }
    return hit / A.length;
  }));
  const pair = (a, b) => len[a] <= len[b] ? share[a][b] : share[b][a];
  const group = new Array(K).fill(-1); let g = 0;
  for (let i = 0; i < K; i++) if (group[i] < 0) { const q = [i]; group[i] = g; while (q.length) { const a = q.pop(); for (let b = 0; b < K; b++) if (group[b] < 0 && len[a] && len[b] && pair(a, b) >= MIN_SHARE) { group[b] = g; q.push(b); } } g++; }
  const size = i => group.filter(x => x === i).length;
  let main = 0; for (let i = 1; i < g; i++) if (size(i) > size(main)) main = i;
  // Best overlap each file has with any other file, as the pair test sees it.
  const best = group.map((_, a) => Math.max(0, ...group.map((_, b) => a === b ? 0 : pair(a, b))));
  return { share, group, main, groups: g, best, len };
}

function analyse(tracks, progress = () => {}) {
  const proj = makeProjection(tracks), K = tracks.length;
  const raw = project(tracks, proj);
  raw.forEach((P, k) => { if (P.length < 2) throw new Error(tracks[k].name + ' has no usable movement in it.'); });
  const rawLen = raw.map(P => lengths(P)[P.length - 1]);
  // Traced files sit out unless that would leave fewer than two recordings.
  const gps = tracks.map(t => !t.traced); const G = gps.filter(Boolean).length; const vote = G >= 2 ? gps : gps.map(() => true), V = G >= 2 ? G : K;
  const h = Math.max(3, Math.max(...rawLen) / 9000);
  let T = raw.map(P => resample(P, h));

  // 1. Starting line: the file that agrees best with all the others.
  progress('Matching files to each other');
  let ref = 0;
  if (K > 2) {
    const f = Math.max(1, Math.ceil(Math.max(...T.map(t => t.length)) / 400));
    const S = T.map(P => P.filter((_, i) => i % f === 0)), sum = new Float64Array(K);
    for (let a = 0; a < K; a++) for (let b = a + 1; b < K; b++) {
      const c = Math.min(align(S[a], S[b]).cost, align(S[a], [...S[b]].reverse()).cost);
      sum[a] += c; sum[b] += c;
    }
    ref = -1; sum.forEach((v, k) => { if (vote[k] && (ref < 0 || v < sum[ref])) ref = k; });
  } else if (K === 2) ref = rawLen[0] >= rawLen[1] ? 0 : 1;
  const how = T.map((P, k) => k === ref ? { P, flip: false, shift: false } : orient(T[ref], P, h));
  T = how.map(o => o.P);

  // 2. Alternate: match every file to the current line, then re-solve the line.
  let X = T[ref], M, W, sigma = new Float64Array(K).fill(4);
  const search = Math.ceil(15 / h);
  const match = () => {
    const n = X.length;
    const all = T.map(P => {
      const al = alignFine(X, P), m = { x: new Float64Array(n), y: new Float64Array(n), d: new Float64Array(n), ok: new Uint8Array(n), here: new Uint8Array(n), z: new Float64Array(n), at: new Float64Array(n) };
      const set = (i, f) => { const j = Math.min(P.length - 2, Math.floor(f)), w = f - j; m.at[i] = f; m.x[i] = P[j][0] + w * (P[j + 1][0] - P[j][0]); m.y[i] = P[j][1] + w * (P[j + 1][1] - P[j][1]); m.z[i] = P[j][2] + w * (P[j + 1][2] - P[j][2]); m.d[i] = Math.hypot(m.x[i] - X[i][0], m.y[i] - X[i][1]); };
      for (let i = 0; i < n; i++) {
        const q = foot(X[i], P, al.jl[i] - search, al.jh[i] + search); set(i, q.at);
        // Past either end of a shorter file the nearest point is just its end: not a measurement.
        m.here[i] = q.d < CAP && !((q.at <= 0 || q.at >= P.length - 1) && q.d > 2 * h) && !P[Math.min(P.length - 1, Math.floor(q.at) + 1)][3] ? 1 : 0;
      }
      // Far from the line, nearest points jump about. Pair the two by distance travelled instead.
      for (let i = 0; i < n; i++) if (!m.here[i]) {
        let b = i; while (b < n && !m.here[b]) b++;
        if (i > 0 && b < n) {
          const f0 = m.at[i - 1], f1 = m.at[b]; let gap = f1 < f0;
          for (let j = Math.ceil(f0); j <= f1 + 1 && j < P.length; j++) if (P[j][3]) gap = true;
          if (!gap) for (let j = i; j < b; j++) { set(j, f0 + (f1 - f0) * (j - i + 1) / (b - i + 1)); m.here[j] = 2; }
        }
        i = b;
      }
      return m;
    });
    const far = (a, b, i) => Math.hypot(all[a].x[i] - all[b].x[i], all[a].y[i] - all[b].y[i]), cx = new Float64Array(n).fill(NaN), cy = new Float64Array(n);
    // The largest group of recordings at point i linked by steps of `link` metres or less.
    const crowd = (i, link) => {
      const left = []; for (let k = 0; k < K; k++) if (vote[k] && all[k].here[i]) left.push(k);
      let best = null;
      while (left.length) {
        const g = [left.shift()]; for (let q = 0; q < g.length; q++) for (let j = left.length - 1; j >= 0; j--) if (far(g[q], left[j], i) <= link) g.push(left.splice(j, 1)[0]);
        // Even split: stay with the file the line started from, so it does not hop between routes.
        const score = g.length + (g.includes(ref) ? .5 : 0); if (!best || score > best.score) best = { g, score };
      }
      return best ? best.g : [];
    };
    const kept = [];
    for (let i = 0; i < n; i++) {
      const g = kept[i] = crowd(i, LIMIT); if (!g.length) continue;
      for (const k of g) all[k].ok[i] = 1;
      cx[i] = median(g.map(k => all[k].x[i])); cy[i] = median(g.map(k => all[k].y[i]));
      for (let k = 0; k < K; k++) if (!vote[k] && all[k].here[i] && g.some(q => far(k, q, i) <= LIMIT)) all[k].ok[i] = 1;
    }
    // The way out to a different route and the way back belong to it too, and so does the way in
    // from a different start or out to a different end. Walk along from each such place until the
    // file has settled among the files that stayed on the route.
    const settled = Math.ceil(SETTLED / h), lead = Math.ceil(LEAD / h), drop = [];
    for (let k = 0; k < K; k++) {
      const m = all[k], was = m.ok.slice();
      for (const step of [1, -1]) for (let i = step > 0 ? 0 : n - 1; i >= 0 && i < n; i += step) {
        const p = i - step; if (!was[i] || (p >= 0 && p < n && was[p])) continue;
        // Compare with the files kept just before a split, or with the main group where this file begins or ends.
        const split = p >= 0 && p < n && m.here[p], main = split ? kept[p] : crowd(i, SETTLE);
        const mates = main.filter(q => q !== k); if (!mates.length || (!split && main.includes(k))) continue;
        const apart = j => { let v = Infinity; for (const q of mates) if (all[q].here[j]) v = Math.min(v, far(k, q, j)); return v; };
        let out = i; // the furthest point still counted as part of the split
        for (let j = i, calm = 0; j >= 0 && j < n && was[j] && Math.abs(j - i) <= lead; j += step) {
          const v = apart(j); if (v === Infinity) break;
          if (v > SETTLE || (!calm && v > REJOIN)) { calm = 0; out = j + step; } else if (++calm > settled) break;
        }
        for (let j = i; j !== out; j += step) drop.push([k, j]);
      }
    }
    for (const [k, j] of drop) all[k].ok[j] = 0;
    // Where the line itself is on the wrong branch, move it without discounting for distance.
    all.jump = new Uint8Array(n); for (let i = 0; i < n; i++) if (!isNaN(cx[i]) && Math.hypot(cx[i] - X[i][0], cy[i] - X[i][1]) > LIMIT * .6) all.jump[i] = 1;
    return all;
  };
  const weights = () => {
    const n = X.length;
    // Error of each file. Comparing files in pairs, not with the estimate, stops one file from pulling
    // the line onto itself and then looking perfect. Var(a - b) = var(a) + var(b), solved by least squares.
    const side = M.map(() => new Float64Array(n));
    for (let i = 0; i < n; i++) { const a = X[Math.max(0, i - 2)], b = X[Math.min(n - 1, i + 2)], tx = b[0] - a[0], ty = b[1] - a[1], l = Math.hypot(tx, ty) || 1; for (let k = 0; k < K; k++) side[k][i] = (tx * (M[k].y[i] - X[i][1]) - ty * (M[k].x[i] - X[i][0])) / l; }
    const pairs = [], v2 = new Float64Array(K).fill(16);
    for (let a = 0; a < K; a++) for (let b = a + 1; b < K; b++) if (vote[a] && vote[b]) {
      const v = []; for (let i = 0; i < n; i += 2) if (M[a].ok[i] && M[b].ok[i]) v.push((side[a][i] - side[b][i]) ** 2);
      // median of squares / .455 estimates a variance while ignoring the worst stretches
      if (v.length > 5) pairs.push([a, b, median(v) / .455]);
    }
    for (const p of pairs) { v2[p[0]] = p[2] / 2; v2[p[1]] = p[2] / 2; }
    if (V > 2) for (let it = 0; it < 60; it++) for (let k = 0; k < K; k++) { let t = 0, c = 0; for (const [a, b, d] of pairs) if (a === k || b === k) { t += d - v2[a === k ? b : a]; c++; } if (c > 1) v2[k] = Math.max(.5, t / c); }
    const mid = Math.sqrt(median(Array.from(v2).filter((_, k) => vote[k])));
    for (let k = 0; k < K; k++) sigma[k] = Math.max(FLOOR, mid * .5, Math.sqrt(v2[k]));
    if (V < K) for (let k = 0; k < K; k++) if (!vote[k]) { const v = []; for (let i = 0; i < n; i += 2) if (M[k].ok[i]) v.push(M[k].d[i] ** 2); if (v.length) sigma[k] = Math.max(FLOOR, Math.sqrt(median(v) / .455)); }
    return M.map((m, k) => {
      const w = new Float64Array(n), c = 2.4 * sigma[k];
      for (let i = 0; i < n; i++) if (vote[k] && m.ok[i]) w[i] = sigma[k] ** -2 * (V < 3 || M.jump[i] ? 1 : 1 / (1 + (m.d[i] / c) ** 2));
      return w;
    });
  };
  const rounds = 5;
  for (let r = 0; r < rounds; r++) {
    progress('Solving the route, pass ' + (r + 1) + ' of ' + rounds);
    M = match(); W = weights();
    const n = X.length, w = new Float64Array(n), zx = new Float64Array(n), zy = new Float64Array(n), used = [];
    for (let i = 0; i < n; i++) { for (let k = 0; k < K; k++) { const q = W[k][i]; w[i] += q; zx[i] += q * M[k].x[i]; zy[i] += q * M[k].y[i]; } if (w[i]) used.push(w[i]); }
    const lam = median(used) * (CORNER / h) ** 4;
    const [x, y] = smoothSolve(w, [zx, zy], lam);
    X = resample(Array.from(x, (v, i) => [v, y[i]]), h);
  }
  progress('Measuring deviations');
  M = match(); W = weights();

  // 3. Signed sideways offset of each file, agreement and confidence at each point.
  const n = X.length, s = lengths(X), span = Math.max(1, Math.round(25 / h));
  const off = T.map(() => new Float64Array(n)), spread = new Float64Array(n), conf = new Float64Array(n), count = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = X[Math.max(0, i - 2)], b = X[Math.min(n - 1, i + 2)], tx = b[0] - a[0], ty = b[1] - a[1];
    for (let k = 0; k < K; k++) {
      const c = tx * (M[k].y[i] - X[i][1]) - ty * (M[k].x[i] - X[i][0]);
      off[k][i] = M[k].d[i] * (c > 0 ? -1 : 1);       // positive = right of the direction of travel
      if (vote[k] && M[k].ok[i]) count[i]++;
    }
  }
  // Where each file runs relative to the route, for drawing. Not a number where the file is absent.
  // Ignored stretches keep their position here but have ok = 0.
  const shift = M.map(m => ({ dx: Float64Array.from(m.x, (v, i) => m.here[i] ? v - X[i][0] : NaN), dy: Float64Array.from(m.y, (v, i) => m.here[i] ? v - X[i][1] : NaN) }));
  // The same estimate made without file k, relative to the route. Not a number where no other file is present.
  const rest = M.map((_, k) => {
    const dx = new Float64Array(n).fill(NaN), dy = new Float64Array(n).fill(NaN);
    for (let i = 0; i < n; i++) { let w = 0, x = 0, y = 0; for (let q = 0; q < K; q++) if (q !== k && W[q][i]) { w += W[q][i]; x += W[q][i] * shift[q].dx[i]; y += W[q][i] * shift[q].dy[i]; } if (w) { dx[i] = x / w; dy[i] = y / w; } }
    return { dx, dy };
  });
  // Widest distance between any two files at each point.
  const apart = new Float64Array(n);
  for (let i = 0; i < n; i++) for (let a = 0; a < K; a++) for (let b = a + 1; b < K; b++) if (M[a].ok[i] && M[b].ok[i]) { const v = Math.hypot(shift[a].dx[i] - shift[b].dx[i], shift[a].dy[i] - shift[b].dy[i]); if (v > apart[i]) apart[i] = v; }

  const pooledVar = median(Array.from(sigma).filter((_, k) => vote[k])) ** 2, chi = new Float64Array(n), all = new Uint8Array(n).fill(1);
  for (let i = 0; i < n; i++) {
    let q = 0, lo = 0, hi = 0;
    for (let k = 0; k < K; k++) if (vote[k] && M[k].ok[i]) { const e = (M[k].d[i] / sigma[k]) ** 2; q += V < 3 ? e : e / (1 + e / 5.76); lo = Math.min(lo, off[k][i]); hi = Math.max(hi, off[k][i]); }
    chi[i] = count[i] > 1 ? q / (count[i] - 1) : 1; spread[i] = hi - lo;
  }
  const chiS = movingMean(chi, all, span);
  for (let i = 0; i < n; i++) {
    let info = 0; for (let k = 0; k < K; k++) if (vote[k] && M[k].ok[i]) info += W[k][i];
    // Four pseudo-observations of the typical error steady the estimate where few files overlap.
    const v = (4 + Math.max(0, count[i] - 1) * chiS[i]) / (4 + Math.max(0, count[i] - 1));
    const base = info ? 1 / info : pooledVar * 4;
    conf[i] = 2.3 * Math.sqrt(base * Math.max(v, chiS[i] * .8) + (count[i] < 2 ? 16 : 0) + .5);
  }

  // 4. Elevation, solved the same way. Each file is a true profile plus a constant offset plus noise:
  // altimeters are often tens of metres out overall yet right about the shape of a climb.
  const vert = elevation(M, vote, n, h, span, all);

  const files = tracks.map((t, k) => {
    const d = []; let worst = 0, at = 0;
    for (let i = 0; i < n; i++) if (M[k].ok[i]) { d.push(M[k].d[i]); if (M[k].d[i] > worst) { worst = M[k].d[i]; at = i; } }
    let sum = 0, share = 0, c = 0;
    for (let i = 0; i < n; i++) if (M[k].ok[i]) { let tot = 0; for (let q = 0; q < K; q++) tot += W[q][i]; share += W[k][i] / tot; c++; sum += off[k][i]; }
    return { typical: median(d), p95: quantile(d, .95), worst, at, bias: c ? sum / c : 0, share: c ? share / c : 0, cover: d.length / n, ignored: M[k].here.reduce((a, v, i) => a + (v && !M[k].ok[i] ? h : 0), 0), len: rawLen[k], flip: how[k].flip, shift: how[k].shift, z: vert && vert.files[k] };
  });
  return {
    h, s, X, raw, off, ok: M.map(m => m.ok), spread, conf, count, files, sigma: Array.from(sigma),
    vote, vert, shift, rest, apart, proj: { lat: proj.inv([0, 0]).lat, lon: proj.inv([0, 0]).lon, y: 1 / R / RAD, x: 1 / R / RAD / Math.cos(proj.inv([0, 0]).lat * RAD) }, route: X.map((p, i) => ({ ...proj.inv(p), ele: vert ? vert.z[i] : NaN })), length: s[n - 1]
  };
}

function climb(z) { let up = 0, low = Infinity, high = -Infinity; for (const v of z) if (Number.isFinite(v)) { if (low === Infinity) { low = high = v; continue; } if (v > high) high = v; if (high - v > 3) { up += Math.max(0, high - low); low = high = v; } else if (v < low && high - low < 3) { low = high = v; } } return up + (high > low ? high - low : 0); }

function elevation(M, vote, n, h, span, all) {
  const K = M.length, has = M.map((m, k) => { let c = 0; const seen = new Set(); for (let i = 0; i < n; i++) if (m.ok[i] && Number.isFinite(m.z[i])) { c++; if (seen.size < 3) seen.add(m.z[i]); } return c > 20 && seen.size > 1; });
  const ks = M.map((_, k) => k).filter(k => has[k] && vote[k]); if (!ks.length) return null;
  const use = (k, i) => M[k].ok[i] && Number.isFinite(M[k].z[i]);
  const bias = new Float64Array(K), sig = new Float64Array(K).fill(3); let z;
  for (let it = 0; it < 12; it++) {
    const w = new Float64Array(n), zz = new Float64Array(n), some = [];
    for (let i = 0; i < n; i++) { for (const k of ks) if (use(k, i)) { const e = z ? Math.abs(M[k].z[i] - bias[k] - z[i]) / sig[k] : 0, q = sig[k] ** -2 / (1 + (e / 2.4) ** 2); w[i] += q; zz[i] += q * (M[k].z[i] - bias[k]); } if (w[i]) some.push(w[i]); }
    [z] = smoothSolve(w, [zz], median(some) * (12 / h) ** 4);
    if (ks.length < 2) break;
    for (const k of ks) { const v = []; for (let i = 0; i < n; i += 2) if (use(k, i)) v.push(M[k].z[i] - z[i]); bias[k] = median(v); }
    const mean = ks.reduce((a, k) => a + bias[k], 0) / ks.length; for (const k of ks) bias[k] -= mean;
    for (const k of ks) { const v = []; for (let i = 0; i < n; i += 2) if (use(k, i)) v.push((M[k].z[i] - bias[k] - z[i]) ** 2); const c = ks.length > 2 ? ks.reduce((a, q) => a + sig[q] ** -2, 0) : 0; sig[k] = Math.max(1, Math.sqrt(median(v) / .455 / (c ? Math.max(.3, 1 - sig[k] ** -2 / c) : .5))); }
    if (ks.length < 3) { const m = median(ks.map(k => sig[k])); for (const k of ks) sig[k] = m; }
  }
  const off = M.map((m, k) => { const o = new Float64Array(n).fill(NaN); if (has[k]) for (let i = 0; i < n; i++) if (use(k, i)) o[i] = m.z[i] - z[i]; return o; });
  // What the other files say at each point, relative to the estimate.
  const rest = off.map((_, k) => { const o = new Float64Array(n).fill(NaN); if (has[k]) for (let i = 0; i < n; i++) if (use(k, i)) { let w = 0, v = 0; for (const q of ks) if (q !== k && use(q, i)) { w += sig[q] ** -2; v += sig[q] ** -2 * off[q][i]; } if (w) o[i] = v / w; } return o; });
  // Overall height error: spread of the constant offsets, steadied by a 5 m prior worth four files.
  const bv = (4 * 25 + ks.reduce((a, k) => a + bias[k] ** 2, 0)) / (4 + ks.length - 1) / ks.length;
  const spread = new Float64Array(n), chi = new Float64Array(n), conf = new Float64Array(n), cnt = new Uint8Array(n);
  for (let i = 0; i < n; i++) { let lo = Infinity, hi = -Infinity, q = 0; for (const k of ks) if (use(k, i)) { cnt[i]++; lo = Math.min(lo, off[k][i]); hi = Math.max(hi, off[k][i]); q += ((off[k][i] - bias[k]) / sig[k]) ** 2; } spread[i] = cnt[i] > 1 ? hi - lo : 0; chi[i] = cnt[i] > 1 ? q / (cnt[i] - 1) : 1; }
  const cs = movingMean(chi, all, span * 2);
  for (let i = 0; i < n; i++) { let info = 0; for (const k of ks) if (use(k, i)) info += sig[k] ** -2; conf[i] = 2.3 * Math.sqrt(bv + (info ? Math.max(.8, cs[i]) / info : 36) + 1); }
  const files = M.map((m, k) => {
    if (!has[k]) return null; const d = [], a = [], own = []; let worst = 0, at = 0;
    for (let i = 0; i < n; i++) if (use(k, i)) { const v = Math.abs(off[k][i]); a.push(v); d.push(Math.abs(off[k][i] - bias[k])); own.push(m.z[i]); if (v > worst) { worst = v; at = i; } }
    if (!vote[k]) { const own2 = []; for (let i = 0; i < n; i++) if (use(k, i)) own2.push(off[k][i]); bias[k] = median(own2); }
    return { bias: bias[k], typical: median(a), shape: median(d), worst, at, climb: climb(own) };
  });
  return { z, off, rest, conf, spread, files, count: ks.length, climb: climb(z) };
}

// Stretches where the files disagree by at least `limit` metres, or where a file leaves the route.
function findSpots(r, limit) {
  const n = r.X.length, out = [], join = Math.round(30 / r.h);
  const runs = (test, minLen) => { const o = []; let a = -1, last = -1; for (let i = 0; i <= n; i++) { const t = i < n && test(i); if (t) { if (a < 0) a = i; last = i; } else if (a >= 0 && (i === n || i - last > join)) { if ((last - a) * r.h >= minLen) o.push([a, last]); a = -1; } } return o; };
  for (const [a, b] of runs(i => r.spread[i] >= limit, 0)) {
    let at = a; for (let i = a; i <= b; i++) if (r.spread[i] > r.spread[at]) at = i;
    const who = r.off.map((o, k) => ({ k, d: r.vote[k] && r.ok[k][at] ? Math.abs(o[at]) : -1 })).filter(x => x.d >= 0).sort((x, y) => y.d - x.d);
    out.push({ kind: 'spread', a, b, at, size: r.spread[at], who });
  }
  r.off.forEach((o, k) => { if (!r.vote[k]) for (const [a, b] of runs(i => r.ok[k][i] && Math.abs(o[i]) >= limit, 0)) {
    let at = a; for (let i = a; i <= b; i++) if (r.ok[k][i] && Math.abs(o[i]) > Math.abs(o[at])) at = i;
    out.push({ kind: 'traced', a, b, at, size: Math.abs(o[at]), who: [{ k, d: Math.abs(o[at]) }] });
  } });
  return out.sort((x, y) => y.size - x.size);
}

// Stretches of one file that were left out because it was more than LIMIT from the others,
// or because it has nothing recorded there.
function findIgnored(r) {
  const n = r.X.length, out = [];
  r.shift.forEach((s, k) => {
    const state = i => r.ok[k][i] ? 0 : Number.isFinite(s.dx[i]) ? 1 : 2;
    for (let a = 0, i = 1; i <= n; i++) if (i === n || state(i) !== state(a)) {
      const b = i - 1, t = state(a); let at = a, size = 0; for (let j = a; j <= b; j++) { const v = Math.hypot(s.dx[j], s.dy[j]); if (v > size) { size = v; at = j; } }
      if ((t === 1 && (b - a) * r.h > 10) || (t === 2 && (b - a) * r.h > 60)) out.push({ kind: t === 1 ? 'route' : 'missing', k, a, b, at: t === 1 ? at : Math.round((a + b) / 2), size });
      a = i;
    }
  });
  return out.sort((x, y) => x.a - y.a);
}

if (typeof module !== 'undefined') module.exports = { analyse, overlap, LIMIT, findIgnored, findSpots, makeProjection, lengths, foot };
else if (typeof window === 'undefined') self.onmessage = e => {
  try { self.postMessage({ id: e.data.id, result: e.data.check ? overlap(e.data.tracks) : analyse(e.data.tracks, msg => self.postMessage({ id: e.data.id, msg })) }); }
  catch (err) { self.postMessage({ id: e.data.id, error: String(err.message || err) }); }
};
