const test = require('node:test'), assert = require('node:assert/strict');
const { analyse } = require('../engine.js'), Stats = require('../stats.js'), S = require('./simulate.js');
const near = (v, want, tol, what) => assert.ok(Math.abs(v - want) <= tol, `${what}: ${v.toFixed(2)}, expected ${want} ± ${tol}`);

// Sideways differences seen along a path with the given headings, for a known error in each direction.
function seen(R, headings, { e, n, avg = [0, 0] }) {
  const N = headings.length, h = 3, c = Math.exp(-h / 40), k = Math.sqrt(1 - c * c), s = { d: new Float64Array(N), nx: new Float64Array(N), ny: new Float64Array(N), h }; let x = R.g() * e, y = R.g() * n;
  headings.forEach((t, i) => { x = x * c + R.g() * e * k; y = y * c + R.g() * n * k; s.nx[i] = Math.sin(t); s.ny[i] = -Math.cos(t); s.d[i] = (x + avg[0]) * s.nx[i] + (y + avg[1]) * s.ny[i]; });
  return s;
}
const winding = N => Array.from({ length: N }, (_, i) => i / 150 + Math.sin(i / 40));

test('north/south and east/west errors are recovered from sideways differences', () => {
  const c = Stats.compass(seen(S.random(3), winding(12000), { e: 2, n: 5, avg: [3, -1] }), 400);
  near(c.avg[0], 3, .5, 'east offset'); near(c.avg[1], -1, .9, 'north offset'); near(c.e.sd, 2, .5, 'east scatter'); near(c.n.sd, 5, .7, 'north scatter');
});
test('a route of only north-south and east-west streets still gives both directions', () => {
  const c = Stats.compass(seen(S.random(4), Array.from({ length: 12000 }, (_, i) => Math.floor(i / 100) % 4 * Math.PI / 2), { e: 5, n: 2 }), 400);
  near(c.e.sd, 5, .7, 'east scatter'); near(c.n.sd, 2, .5, 'north scatter');
});
test('a route that only runs north gives no north/south figure', () => {
  const c = Stats.compass(seen(S.random(5), Array(4000).fill(Math.PI / 2), { e: 3, n: 3 }), 100);
  assert.equal(c.n, null); assert.equal(c.avg, null); near(c.e.rms, 3, .6, 'east error');
});
test('the ellipse holds the share of errors it says it does', () => {
  const R = S.random(6), c = { avg: [1, 2], cov: [9, 4, 4] }, o = Stats.ellipse(c, .95), inside = p => { let v = false; for (let i = 0, j = o.length - 1; i < o.length; j = i++) if ((o[i][1] > p[1]) !== (o[j][1] > p[1]) && p[0] < (o[j][0] - o[i][0]) * (p[1] - o[i][1]) / (o[j][1] - o[i][1]) + o[i][0]) v = !v; return v; };
  let hit = 0; for (let i = 0; i < 4000; i++) { const a = R.g(), b = R.g(), x = 3 * a; hit += inside([1 + x, 2 + 4 / 3 * a + Math.sqrt(4 - 16 / 9) * b]); } near(hit / 4000, .95, .015, 'share inside');
});
test('the range on the average allows for error that drifts slowly', () => {
  const c = Math.exp(-3 / 60); let hits = 0, drift = 0; const runs = 200, R = S.random(7);
  for (let q = 0; q < runs; q++) { let e = R.g() * 3; const v = Float64Array.from({ length: 1500 }, () => (e = e * c + R.g() * 3 * Math.sqrt(1 - c * c)) + 1), d = Stats.describe(v, 3); hits += Math.abs(d.avg - 1) < d.range; drift += d.drift; }
  assert.ok(hits / runs > .87, `held the true average ${hits / runs * 100}% of the time`); near(drift / runs, 60, 12, 'drift distance');
});
test('percentiles, RMS and steady share', () => {
  const v = Float64Array.from({ length: 1000 }, (_, i) => i % 2 ? 4 : 2), d = Stats.describe(v, 3);
  near(d.avg, 3, .01, 'average'); near(d.rms, Math.sqrt(10), .01, 'rms'); near(d.steady, .9, .01, 'steady share'); assert.equal(d.max, 4);
});
test('comparing a file with the others is not flattering, comparing it with the full estimate is', () => {
  let truth = 0, full = 0, fair = 0;
  for (const seed of [1, 2, 3, 4]) { const R = S.random(seed * 31), P = S.route(R, 4000), t = [3, 3, 3].map(sig => S.record(R, P, { sig })), r = analyse(t);
    t.forEach((f, k) => { truth += S.rms(S.errors(f.pts, P)) ** 2; }); for (const [on, add] of [[false, v => full += v], [true, v => fair += v]]) Stats.accuracy(r, on).files.forEach(f => add(f.side.rms ** 2)); }
  assert.ok(full < truth && truth < fair, `full ${full.toFixed(0)}, truth ${truth.toFixed(0)}, fair ${fair.toFixed(0)}`);
});
test('a file shifted east and up is reported that way, for the whole route and a part of it', () => {
  const R = S.random(12), P = S.route(R, 6000), t = [{ sig: 2 }, { sig: 2 }, { sig: 2, z: 12 }, { sig: 2 }].map(o => S.record(R, P, o)); t[2].pts.forEach(p => { p.lon += 5 / S.KX; });
  const r = analyse(t), f = Stats.accuracy(r, true).files[2]; near(f.avg[0], 5, 1.5, 'east offset'); near(f.avg[1], 0, 1.5, 'north offset'); near(f.up.avg, 12, 2.5, 'height offset');
  const part = Stats.accuracy(r, true, 200, 700); assert.ok(part.files[2].side.n <= 501); assert.equal(part.files.length, 4);
});
test('one file alone on a stretch is not compared with itself', () => {
  const R = S.random(13), P = S.route(R, 4000), r = analyse([S.record(R, P, { sig: 3 }), S.record(R, P, { sig: 3, from: .4 })]), a = Stats.accuracy(r, false);
  assert.ok(a.files[0].side.metres < r.length * .7);
});
