// Simulated recordings of a known route, with the slowly wandering error real GPS has.
const { lengths, foot } = require('../engine.js');
const LAT = 51, LON = -1, K = 111195, KX = K * Math.cos(LAT * Math.PI / 180);

function random(seed) {
  let s = seed;
  const r = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  return { r, g: () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()) };
}
function route({ r, g }, length) {
  const P = [[0, 0]]; let a = r() * 6, x = 0, y = 0, c = 0;
  for (let d = 0; d < length; d += 2) { c = c * .97 + g() * .006; a += c * .5; if (r() < .004) a += (r() < .5 ? -1 : 1) * Math.PI / 2; x += 2 * Math.cos(a); y += 2 * Math.sin(a); P.push([x, y]); }
  return P;
}
// A path with only wide bends, so lines drawn to one side of it keep their distance.
function gentle(length) { const P = []; let x = 0, y = 0; for (let d = 0; d <= length; d += 2) { const a = .7 * Math.sin(d / 500); x += 2 * Math.cos(a); y += 2 * Math.sin(a); P.push([x, y]); } return P; }
const height = i => 200 + 60 * Math.sin(i / 300) + 15 * Math.sin(i / 70);
// o: sig (m), every (sampling), from (start share), reverse, detour [from, to, metres], bad [from, to, factor], z (height offset)
function record({ g }, P, o) {
  const e = [g() * o.sig, g() * o.sig], out = [], n = P.length, c = Math.exp(-2 / 60); let ez = 0;
  for (let i = Math.floor((o.from || 0) * n); i < n; i++) {
    const f = i / n, sg = o.sig * (o.bad && f > o.bad[0] && f < o.bad[1] ? o.bad[2] : 1);
    for (const q of [0, 1]) e[q] = e[q] * c + g() * sg * Math.sqrt(1 - c * c);
    ez = ez * Math.exp(-2 / 150) + g() * 2 * Math.sqrt(1 - Math.exp(-4 / 150));
    let x = P[i][0] + e[0]; const y = P[i][1] + e[1];
    if (o.detour && f > o.detour[0] && f < o.detour[1]) x += o.detour[2] * Math.sin(Math.PI * (f - o.detour[0]) / (o.detour[1] - o.detour[0]));
    if (i % (o.every || 4) === 0) out.push({ lat: LAT + y / K, lon: LON + x / KX, ele: height(i) + (o.z || 0) + ez });
  }
  return { name: o.name || 'file', traced: o.traced, pts: o.reverse ? out.reverse() : out };
}
const toXY = p => [(p.lon - LON) * KX, (p.lat - LAT) * K];
const errors = (pts, P) => pts.map(p => foot(toXY(p), P, 0, P.length).d);
const rms = a => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
module.exports = { random, route, gentle, record, errors, rms, height, toXY, LAT, LON, K, KX, lengths };
