// Simulated recordings of an invented moorland loop, so the page has something to show on first visit.
function exampleFiles() {
  let s = 11; const r = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  const g = () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(6.2831853 * r());
  const lat0 = 50.62, lon0 = -3.97, k = 111195, kx = k * Math.cos(lat0 * Math.PI / 180), P = [];
  for (let a = 0; a < 6.2832; a += .0025) { const q = 900 * (1 + .22 * Math.cos(2 * a + 1) + .13 * Math.sin(5 * a) + .05 * Math.cos(11 * a)); P.push([q * 1.25 * Math.cos(a), q * Math.sin(a), 430 + 55 * Math.sin(a - .6) + 14 * Math.sin(4 * a)]); }
  const make = (name, day, o) => {
    let e = [0, 0, 0], out = []; const n = P.length, base = Date.UTC(2026, 5, day, 9);
    for (let i = 0; i < n; i++) {
      const f = i / n, sg = o.sig * (o.bad && f > o.bad[0] && f < o.bad[1] ? o.bad[2] : 1);
      for (let q = 0; q < 3; q++) { const c = Math.exp(-2.8 / (q < 2 ? 60 : 160)); e[q] = e[q] * c + g() * (q < 2 ? sg : 1.8) * Math.sqrt(1 - c * c); }
      let x = P[i][0] + e[0], y = P[i][1] + e[1]; if (o.detour && f > o.detour[0] && f < o.detour[1]) { const u = Math.sin(Math.PI * (f - o.detour[0]) / (o.detour[1] - o.detour[0])); x -= 150 * u; y -= 60 * u; }
      if (i % o.every === 0) out.push({ lat: lat0 + y / k, lon: lon0 + x / kx, ele: o.noele ? NaN : P[i][2] + o.z + e[2], t: o.traced ? NaN : base + i * 2100 });
    }
    return { name, device: o.device, pts: out, traced: !!o.traced };
  };
  return [
    make('Watch A, 3 June', 3, { sig: 2.6, every: 2, z: 2, device: 'Example watch' }),
    make('Watch B, 3 June', 3, { sig: 3.2, every: 3, z: -6, bad: [.33, .43, 5], device: 'Example watch' }),
    make('Watch A, 17 June', 17, { sig: 2.8, every: 2, z: 5, detour: [.66, .75], device: 'Example watch' }),
    make('Phone, 17 June', 17, { sig: 5, every: 6, z: 14, device: 'Example phone' }),
    make('Traced on a map', 1, { sig: 6, every: 26, z: 0, noele: true, traced: true })
  ];
}
