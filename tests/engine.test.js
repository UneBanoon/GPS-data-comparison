const test = require('node:test'), assert = require('node:assert/strict');
const { analyse, overlap, findSpots, findIgnored, LIMIT } = require('../engine.js');
const { snapRoute } = require('../snap.js');
const S = require('./simulate.js');

function trial(options, seeds = [1, 2, 3, 4, 5, 6]) {
  let est = 0, best = 0, inside = 0, points = 0, last;
  for (const seed of seeds) {
    const R = S.random(seed * 97), P = S.route(R, 4000), files = options.map(o => S.record(R, P, o)), r = analyse(files);
    const e = S.errors(r.route, P); est += S.rms(e); best += Math.min(...files.map(f => S.rms(S.errors(f.pts, P))));
    inside += e.filter((v, i) => v <= r.conf[i]).length; points += e.length; last = { r, P, files };
  }
  return { est: est / seeds.length, best: best / seeds.length, cover: inside / points, ...last };
}

for (const [name, o] of Object.entries({
  'two equal files': [{ sig: 4 }, { sig: 4 }],
  'three files of different quality': [{ sig: 3 }, { sig: 4 }, { sig: 6 }],
  'one poor file among five': [{ sig: 3 }, { sig: 3 }, { sig: 4 }, { sig: 4 }, { sig: 12 }],
  'a detour in one file': [{ sig: 3 }, { sig: 4, detour: [.3, .5, 200] }, { sig: 4 }],
  'reversed, partial and sparse files': [{ sig: 3 }, { sig: 4, reverse: true }, { sig: 4, from: .3 }, { sig: 3, every: 25 }]
})) test(`estimate beats the best single file: ${name}`, () => {
  const t = trial(o);
  assert.ok(t.est < t.best, `estimate ${t.est.toFixed(2)} m, best file ${t.best.toFixed(2)} m`);
  assert.ok(t.cover > .9, `accuracy band holds the truth ${(t.cover * 100).toFixed(0)}% of the time`);
});

test('a poor file is given less say', () => {
  const { r } = trial([{ sig: 3 }, { sig: 3 }, { sig: 12 }], [7]);
  assert.ok(r.files[2].share < .15 && r.files[2].typical > r.files[0].typical);
});

test('overlap check separates an unrelated file', () => {
  const R = S.random(5), P = S.route(R, 4000), Q = S.route(R, 4000).map(p => [p[0] + 9000, p[1]]);
  const o = overlap([S.record(R, P, { sig: 4 }), S.record(R, Q, { sig: 4 }), S.record(R, P, { sig: 4, reverse: true })]);
  assert.equal(o.group[0], o.group[2]); assert.notEqual(o.group[0], o.group[1]); assert.equal(o.main, o.group[0]);
});

test('a traced file is measured but does not move the route', () => {
  const R = S.random(8), P = S.route(R, 3000), a = S.record(R, P, { sig: 3 }), b = S.record(R, P, { sig: 3 });
  const far = { ...S.record(R, P, { sig: 3 }), traced: true }; far.pts = far.pts.map(p => ({ ...p, lat: p.lat + 20 / S.K }));
  const two = analyse([a, b]), three = analyse([a, b, far]);
  assert.equal(three.files[2].share, 0); assert.ok(three.files[2].typical > 5);
  assert.ok(Math.abs(two.length - three.length) < 1);
  assert.ok(findSpots(three, 15).some(s => s.kind === 'traced'));
});

test('elevation offsets are recovered', () => {
  const { r } = trial([{ sig: 3, z: -10 }, { sig: 3, z: 0 }, { sig: 3, z: 10 }], [3]);
  assert.ok(Math.abs(r.vert.files[2].bias - r.vert.files[0].bias - 20) < 2);
});

test('a different route is ignored and listed, not compared', () => {
  const { r } = trial([{ sig: 3 }, { sig: 3, detour: [.4, .6, 200] }, { sig: 3 }], [4]);
  const s = findIgnored(r).filter(x => x.k === 1);
  assert.equal(s.length, 1); assert.equal(s[0].kind, 'route'); assert.ok(s[0].size > 100 && s[0].b - s[0].a > 100);
  assert.ok(r.files[1].worst < LIMIT + 5 && Math.max(...r.apart) < 2 * LIMIT);
  assert.ok(!findSpots(r, 15).some(x => x.size > 2 * LIMIT));
});

test('the route follows the majority even where the starting file strays', () => {
  const t = trial([{ sig: 3, detour: [.1, .25, 180] }, { sig: 3, detour: [.4, .55, 180] }, { sig: 3, detour: [.7, .85, 180] }], [1, 2, 3, 4]);
  assert.ok(t.est < 4, `error ${t.est.toFixed(1)} m`);
});

test('two files on different routes are not compared there', () => {
  const { r } = trial([{ sig: 3 }, { sig: 3, detour: [.4, .6, 200] }], [4]);
  assert.ok(Math.max(...r.apart) <= LIMIT + 1); assert.ok(findIgnored(r).some(s => s.kind === 'route'));
});

test('a loop recorded from another starting point lines up', () => {
  const R = S.random(9), P = []; for (let a = 0; a < 2 * Math.PI; a += .005) P.push([400 * Math.cos(a) * (1 + .3 * Math.cos(3 * a)), 400 * Math.sin(a)]);
  const r = analyse([S.record(R, P, { sig: 2 }), S.record(R, P.slice(500).concat(P.slice(0, 500)), { sig: 2 })]);
  for (const f of r.files) assert.ok(f.cover > .97 && f.p95 < 8);
});

test('snapping stays on one of two parallel paths and leaves the rest alone', () => {
  const at = (x, y) => ({ lat: S.LAT + y / S.K, lon: S.LON + x / S.KX }), route = [];
  for (let x = 0; x <= 600; x += 3) route.push({ ...at(x, 3 * Math.sin(x / 40)), ele: 10 });
  const ways = [{ geometry: [at(0, 1), at(400, 1)] }, { geometry: [at(0, 12), at(400, 12)] }, { geometry: [at(200, -100), at(200, 100)] }];
  const s = snapRoute(route, route.map(() => 6), ways, 3), xy = s.route.map(S.toXY);
  const on = xy.filter(p => p[0] > 10 && p[0] < 390); assert.ok(on.every(p => Math.abs(p[1] - 1) < .1));
  assert.ok(xy.filter(p => p[0] > 420).some(p => Math.abs(p[1]) > 2)); assert.ok(s.share > .6 && s.share < .72);
});

test('drawn offsets follow a detour without a break, and are missing where a file is absent', () => {
  const { r } = trial([{ sig: 3 }, { sig: 3, detour: [.4, .6, 200] }, { sig: 3, from: .5 }], [4]);
  const n = r.X.length, d = r.shift[1], size = Array.from(d.dx, (x, i) => Math.hypot(x, d.dy[i]));
  assert.ok(size.every(Number.isFinite)); assert.ok(Math.max(...size) > 150);
  for (let i = 1; i < n; i++) assert.ok(Math.hypot(d.dx[i] - d.dx[i - 1], d.dy[i] - d.dy[i - 1]) < 25);
  assert.ok(Number.isNaN(r.shift[2].dx[Math.floor(n * .2)]) && Number.isFinite(r.shift[2].dx[Math.floor(n * .8)]));
});

// Splits: every file has only 1.5 m of error, so anything listed over 14 m comes from the split itself
// (12 m is where a file counts as settled again, plus a little for the error).
// away(d) gives metres to the side of the shared path at distance d along it.
const ramp = (d, a, b) => Math.max(0, Math.min(1, (d - a) / (b - a)));
function split(aways, seed = 6, length = 3000) {
  const R = S.random(seed), P = S.gentle(length);
  const files = aways.map(f => {
    const Q = P.map((p, i) => { const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1]), v = f ? f(i * 2) : 0; return v === null ? null : [p[0] + (b[1] - a[1]) / l * v, p[1] - (b[0] - a[0]) / l * v]; }).filter(Boolean);
    return S.record(R, Q, { sig: 1.5, every: 3 });
  });
  return { r: analyse(files), P };
}
const fork = (a, b, c, d, w) => x => w * ramp(x, a, b) * (1 - ramp(x, c, d));
for (const [name, aways] of Object.entries({
  'two files, slow split and rejoin': [null, fork(800, 1100, 1700, 2000, 150)],
  'two files, sharp split': [null, fork(1000, 1040, 1700, 1740, 150)],
  'one of three files': [null, null, fork(800, 1100, 1700, 2000, 150)],
  'two files against two': [null, null, fork(800, 1100, 1700, 2000, 150), fork(800, 1100, 1700, 2000, 150)],
  'a route that crosses the shared one': [null, null, x => 120 * (ramp(x, 600, 800) - 2 * ramp(x, 1200, 1500) + ramp(x, 2000, 2200))],
  'different start, joining far away': [null, null, x => 200 * (1 - ramp(x, 200, 600))],
  'different start, joining from close by': [null, null, x => 20 * (1 - ramp(x, 60, 200))],
  'different start, two files': [null, x => 20 * (1 - ramp(x, 60, 200))],
  'different end': [null, null, x => 200 * ramp(x, 2400, 2900)],
  'a file that starts part way, off to the side': [null, null, x => x < 700 ? null : 22 * (1 - ramp(x, 760, 900))]
})) test(`a split is not listed as a difference: ${name}`, () => {
  for (const seed of [6, 7, 8]) {
    const { r, P } = split(aways, seed), found = findSpots(r, 14).map(s => `${r.s[s.a].toFixed(0)}-${r.s[s.b].toFixed(0)} m, ${s.size.toFixed(0)} m apart`);
    assert.deepEqual(found, []);
    assert.ok(findIgnored(r).some(s => s.kind === 'route'));
    // With a majority on the shared path the estimate must stay on it, junctions included.
    if (aways.filter(a => !a).length > aways.length / 2) assert.ok(Math.max(...S.errors(r.route, P)) < 7, 'the route was pulled aside');
  }
});

test('a real deviation that stays under the limit is still listed', () => {
  for (const aways of [[null, fork(1000, 1100, 1200, 1300, 20)], [null, null, fork(1000, 1100, 1200, 1300, 20)]]) {
    const { r } = split(aways), s = findSpots(r, 12);
    assert.equal(s.length, 1); assert.ok(s[0].size > 15 && r.s[s[0].at] > 1050 && r.s[s[0].at] < 1250);
    assert.ok(r.files.every(f => f.cover > .97));
  }
});
