// Shared deterministic world generation. Runs in Node (server) and the browser (clients).
// Density convention: d > 0 = solid, d <= 0 = empty. Values are roughly "meters to surface".

export const CELL = 2, NX = 160, NY = 32, NZ = 160;
export const SX = NX * CELL, SY = NY * CELL, SZ = NZ * CELL; // 320 x 64 x 320 meters
export const PX = NX + 1, PY = NY + 1, PZ = NZ + 1;
export const CX = SX / 2, CZ = SZ / 2;
export const FLOOR_H = 4;
const K = CX / 96; // layout scale relative to the original 192m map

// Map themes. Colors are [r,g,b] 0..1 for terrain faces; sky = [top, mid, horizon].
export const MAPS = {
  valley: { name: 'Green Valley', desc: 'Rolling hills, rock spires and a hilltop town', sky: [0x3a6ea5, 0x8fc1e3, 0xf6c7a6], fog: 0xf6c7a6, ground: [0.42, 0.68, 0.32], slope: [0.55, 0.6, 0.33], rock: [0.55, 0.48, 0.45], snow: 44, sand: 9, trees: 150, treeHue: 0.33 },
  canyon: { name: 'Red Canyon', desc: 'Terraced mesas, hoodoos and deep gorges', sky: [0x5a7fb5, 0xc9d8e8, 0xf4b183], fog: 0xf1c08f, ground: [0.86, 0.6, 0.38], slope: [0.8, 0.48, 0.32], rock: [0.7, 0.36, 0.26], snow: 999, sand: -1, trees: 30, treeHue: 0.22 },
  islands: { name: 'Archipelago', desc: 'Islands and sea stacks in a shallow sea', sky: [0x2e86c1, 0x9ad0ec, 0xfde2c0], fog: 0xcfe9f5, ground: [0.45, 0.74, 0.36], slope: [0.6, 0.66, 0.38], rock: [0.58, 0.55, 0.5], snow: 999, sand: 11.5, water: 9, trees: 120, treeHue: 0.3 },
  summit: { name: 'Summit Spiral', desc: 'A meadow around a mountain with a road spiralling to the top', sky: [0x3f7cc4, 0x9fd0f0, 0xfbe3b8], fog: 0xd9ecf5, ground: [0.43, 0.72, 0.3], slope: [0.52, 0.64, 0.32], rock: [0.6, 0.52, 0.44], snow: 46, sand: -1, trees: 90, treeHue: 0.31 },
  city: { name: 'Old Town', desc: 'A big walled town: streets, plazas, halls and towers to fight through', sky: [0x4a6fa5, 0xa9c4de, 0xf2d0a9], fog: 0xe6d5c3, ground: [0.55, 0.62, 0.42], slope: [0.6, 0.58, 0.45], rock: [0.6, 0.55, 0.5], snow: 999, sand: -1, trees: 60, treeHue: 0.28 },
  frost: { name: 'Frost Peaks', desc: 'A towering snowy mountain and ice spires', sky: [0x46578a, 0xb9c6e4, 0xe8e4f0], fog: 0xdfe3ee, ground: [0.9, 0.93, 0.97], slope: [0.76, 0.8, 0.88], rock: [0.5, 0.5, 0.58], snow: 0, sand: -1, trees: 110, treeHue: 0.38 },
};
export const MAP_IDS = Object.keys(MAPS);

export function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fade = t => t * t * t * (t * (t * 6 - 15) + 10);
const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
function grad(h, x, y, z) {
  const u = h < 8 ? x : y, v = h < 4 ? y : (h === 12 || h === 14 ? x : z);
  return ((h & 1) ? -u : u) + ((h & 2) ? -v : v);
}

export class Noise {
  constructor(seed) {
    const r = mulberry32(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
    this.P = new Uint8Array(512);
    for (let i = 0; i < 512; i++) this.P[i] = p[i & 255];
  }
  n3(x, y, z) {
    const P = this.P;
    let X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    x -= X; y -= Y; z -= Z; X &= 255; Y &= 255; Z &= 255;
    const u = fade(x), v = fade(y), w = fade(z);
    const A = P[X] + Y, AA = P[A] + Z, AB = P[A + 1] + Z, B = P[X + 1] + Y, BA = P[B] + Z, BB = P[B + 1] + Z;
    return lerp(
      lerp(lerp(grad(P[AA] & 15, x, y, z), grad(P[BA] & 15, x - 1, y, z), u),
        lerp(grad(P[AB] & 15, x, y - 1, z), grad(P[BB] & 15, x - 1, y - 1, z), u), v),
      lerp(lerp(grad(P[AA + 1] & 15, x, y, z - 1), grad(P[BA + 1] & 15, x - 1, y, z - 1), u),
        lerp(grad(P[AB + 1] & 15, x, y - 1, z - 1), grad(P[BB + 1] & 15, x - 1, y - 1, z - 1), u), v), w);
  }
  fbm2(x, z, oct = 4) {
    let s = 0, a = 1, f = 1, n = 0;
    for (let i = 0; i < oct; i++) { s += a * this.n3(x * f, 0.5, z * f); n += a; a *= 0.5; f *= 2.03; }
    return s / n;
  }
}

export const PALETTE = [0xe07a5f, 0xf2cc8f, 0x81b29a, 0x9c89b8, 0xf0a6ca, 0xb8bedd, 0xffd166, 0x06d6a0, 0x118ab2, 0xef476f, 0xf4f1de, 0x8ecae6];

export class World {
  // opts.zones: number of co-op zones (0 for versus); opts.map: key of MAPS
  constructor(seed, opts = {}) {
    this.seed = seed;
    this.map = MAPS[opts.map] ? opts.map : 'valley';
    this.theme = MAPS[this.map];
    this.water = this.theme.water ?? null;
    this.nA = new Noise(seed);
    this.nB = new Noise(seed + 101);
    this.nC = new Noise(seed + 202);
    this.rng = mulberry32(seed * 7 + 13);
    this.nZones = opts.zones || 0;
    this.siege = !!opts.siege;
    this.plots = [];
    this.zones = [];
    this.buildings = [];
    this.panels = [];
    this.trees = [];
    this.pads = [];
    this.density = null;
    // terrain features that are part of the base heightfield
    const R = mulberry32(seed * 3 + 5);
    this.spires = [];
    const nSp = { valley: 9, canyon: 14, islands: 10, frost: 10, summit: 6, city: 0 }[this.map];
    for (let i = 0; i < nSp; i++) {
      const a = R() * Math.PI * 2, r = (this.map === 'summit' ? 56 + R() * 14 : 18 + R() * 62) * K;
      this.spires.push({ x: CX + Math.cos(a) * r, z: CZ + Math.sin(a) * r, r: 3 + R() * 4, top: 24 + R() * 18 });
    }
    this.isles = [{ x: CX, z: CZ, r: 34 * K, h: 9 }];
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * Math.PI * 2 + R() * 0.5, r = (52 + R() * 18) * K;
      this.isles.push({ x: CX + Math.cos(a) * r, z: CZ + Math.sin(a) * r, r: (12 + R() * 12) * K, h: 6 + R() * 8 });
    }
    this.layout();
  }

  edge(x, z) { return Math.max(Math.abs(x - CX), Math.abs(z - CZ)) / CX; }
  // the outer cliff ring: unclimbable and indestructible
  isRing(x, z) { return this.edge(x, z) > 0.8; }

  baseHeight(x, z) {
    const m = this.map, A = this.nA, B = this.nB, C = this.nC;
    const dc = Math.hypot(x - CX, z - CZ);
    let h;
    if (m === 'valley') {
      const n = A.fbm2(x * 0.011 / K, z * 0.011 / K, 4);
      h = 17 + n * 14 + Math.max(0, B.n3(x * 0.028, 3.3, z * 0.028)) * 10;
      h = lerp(h, 16 + n * 4, smoothstep(55 * K, 28 * K, dc));
    } else if (m === 'canyon') {
      const v = A.fbm2(x * 0.008, z * 0.008, 3) * 0.5 + 0.5 + B.n3(x * 0.05, 1.1, z * 0.05) * 0.04;
      const t = Math.max(0, v * 5 - 0.6), f = t - Math.floor(t);
      h = 7 + (Math.floor(t) + smoothstep(0.8, 1, f)) * 7;
      const gorge = Math.abs(C.n3(x * 0.011, 1.7, z * 0.011));
      h = lerp(h, 5, smoothstep(0.07, 0.015, gorge));
      h = lerp(h, 14, smoothstep(30 * K, 18 * K, dc)); // central plaza
    } else if (m === 'islands') {
      h = 3 + A.fbm2(x * 0.02, z * 0.02, 3) * 3;
      for (const I of this.isles) {
        const d = Math.hypot(x - I.x, z - I.z);
        if (d < I.r) h += I.h * smoothstep(I.r, I.r * 0.35, d) * (1 + B.n3(x * 0.04, 2.2, z * 0.04) * 0.35);
      }
    } else if (m === 'summit') {
      // rolling meadow; in the middle a mountain whose sides are ~12 m cliffs, with one road
      // spiralling 3 times around it from the meadow up to a flat summit (a helical ramp)
      h = 12 + A.fbm2(x * 0.014, z * 0.014, 3) * 3 + Math.max(0, B.n3(x * 0.03, 5.1, z * 0.03)) * 4;
      const RM = 48 * K, RT = 12 * K, TURNS = 3, HM = 36;
      if (dc < RM + 6) {
        const u = (RM - dc) / (RM - RT);
        const phi = (Math.atan2(z - CZ, x - CX) / (Math.PI * 2) + 1) % 1;
        let mh;
        if (u >= 1) mh = 12 + HM; // summit plateau
        else {
          const v = Math.max(0, u) * TURNS, n = Math.floor(v - phi), f = v - phi - n;
          mh = 12 + (HM / TURNS) * Math.max(0, n + phi) + (HM / TURNS) * smoothstep(0.86, 1, f); // inner edge rises as a cliff to the next turn
          if (n < 0) mh = 12 + (HM / TURNS) * smoothstep(0.86, 1, f) * phi; // below the first turn: the road starts at meadow level
          mh = Math.min(mh, 12 + HM);
        }
        h = u < 0 ? lerp(Math.max(h, 12), h, smoothstep(0, 6, -u * (RM - RT))) : Math.max(h * 0.2 + 9.6, mh);
      }
    } else if (m === 'city') { // a gently rolling town site, flat in the middle
      h = 14 + A.fbm2(x * 0.01, z * 0.01, 3) * 4 * smoothstep(40 * K, 75 * K, dc);
    } else { // frost
      const n = A.fbm2(x * 0.012, z * 0.012, 4);
      const ridge = (1 - Math.abs(B.n3(x * 0.03, 0.7, z * 0.03))) * 6;
      h = 13 + n * 7 + 34 * Math.exp(-((dc / (34 * K)) ** 2)) + ridge * smoothstep(60 * K, 10 * K, dc);
    }
    for (const S of this.spires) {
      const d = Math.hypot(x - S.x, z - S.z);
      if (d < S.r * 1.6) h = Math.max(h, lerp(h, S.top, 1 - smoothstep(S.r * 0.55, S.r * 1.6, d)));
    }
    h += smoothstep(0.82, 1.0, this.edge(x, z)) * 40;
    return Math.min(58, Math.max(3, h));
  }

  heightAt(x, z) {
    let h = this.baseHeight(x, z);
    for (const p of this.plots) {
      const d = Math.hypot(x - p.x, z - p.z);
      if (d < p.r + 7) h = lerp(h, p.h, smoothstep(p.r + 7, p.r, d));
    }
    return h;
  }

  dry(x, z, margin = 0.5) { return this.water === null || this.heightAt(x, z) > this.water + margin; }

  // distance from (x,z) to the nearest siege lane (Infinity when there are none)
  laneDist(x, z) {
    let best = Infinity;
    for (const L of this.lanes || []) for (let i = 0; i + 1 < L.length; i++) {
      const [ax, az] = L[i], [bx, bz] = L[i + 1], dx = bx - ax, dz = bz - az;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
      best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
    }
    return best;
  }
  inPlot(x, z, pad = 0) {
    for (const p of this.plots) if (Math.hypot(x - p.x, z - p.z) < p.r + pad) return true;
    return false;
  }

  addPlot(x, z, r) {
    let h = Math.round(this.baseHeight(x, z));
    if (this.water !== null) h = Math.max(h, Math.ceil(this.water + 1.5));
    const p = { x, z, r, h };
    this.plots.push(p);
    return p;
  }

  freeSpot(r, minRad, maxRad, tries = 200, pad = 3) {
    const R = this.rng;
    for (let t = 0; t < tries; t++) {
      const ang = R() * Math.PI * 2, rad = (minRad + R() * (maxRad - minRad)) * K;
      const x = CX + Math.cos(ang) * rad, z = CZ + Math.sin(ang) * rad;
      let ok = !this.isRing(x, z) && !(this.map === 'summit' && Math.hypot(x - CX, z - CZ) < 48 * K + r + 6);
      for (const p of this.plots) if (ok && Math.hypot(p.x - x, p.z - z) < p.r + r + pad) ok = false;
      for (const S of this.spires) if (ok && Math.hypot(S.x - x, S.z - z) < S.r * 1.6 + r + 2) ok = false;
      if (ok && this.lanes && this.laneDist(x, z) < r + 6) ok = false;
      if (ok) return [x, z];
    }
    return null;
  }

  addBuilding(cx, cz, w, d, floors) {
    const R = this.rng, hw = w * FLOOR_H / 2, hd = d * FLOOR_H / 2;
    const plot = this.addPlot(cx, cz, Math.hypot(hw, hd) + 2.5);
    this.buildings.push({ x0: cx - hw, z0: cz - hd, w, d, floors, y: plot.h, color: PALETTE[Math.floor(R() * PALETTE.length)], trim: PALETTE[Math.floor(R() * PALETTE.length)] });
  }

  layout() {
    const R = this.rng;
    // --- co-op zones: one per player, around the map ---
    for (let i = 0; i < this.nZones; i++) {
      const a = (i / this.nZones) * Math.PI * 2 + 0.4;
      const zx = CX + Math.cos(a) * 62 * K, zz = CZ + Math.sin(a) * 62 * K;
      const plot = this.addPlot(zx, zz, 16);
      const tx = -Math.sin(a), tz = Math.cos(a); // tangent
      const spawn = [zx + tx * 7 - Math.cos(a) * 6, plot.h + 1.5, zz + tz * 7 - Math.sin(a) * 6];
      // separate terminal for each module: center, outer edge, far side from spawn
      const y = plot.h + 0.02, ca = Math.cos(a), sa = Math.sin(a);
      const terminals = [[zx, y, zz], [zx + ca * 10, y, zz + sa * 10], [zx - tx * 10, y, zz - tz * 10], [zx - ca * 8 - tx * 3, y, zz - sa * 8 - tz * 3], [zx + tx * 9 + ca * 5, y, zz + tz * 9 + sa * 5]];
      this.zones.push({ i, a, plot, spawn, console: terminals[0], terminals });
    }
    // --- landmark in the middle ---
    // siege: a flat plaza for the reactor core in the middle; otherwise a landmark tower
    if (this.siege) {
      const p = this.addPlot(CX, CZ, 13); this.core = [CX, p.h, CZ];
      // robots come down just TWO lanes (bent roads from the edge to the core) kept clear of buildings/trees
      this.lanes = [];
      const a0 = R() * Math.PI * 2;
      for (let k = 0; k < 2; k++) {
        let best = null;
        for (let t = 0; t < 30 && !best; t++) {
          const a = a0 + k * 2.3 + (R() - 0.5) * 0.4, bend = (k ? 1 : -1) * (0.35 + R() * 0.2);
          const sx = CX + Math.cos(a) * CX * 0.72, sz = CZ + Math.sin(a) * CX * 0.72;
          if (!this.dry(sx, sz, 1) && t < 25) continue;
          const mr = CX * 0.42, mx = CX + Math.cos(a + bend) * mr, mz = CZ + Math.sin(a + bend) * mr;
          best = [[sx, sz], [mx, mz], [CX + Math.cos(a + bend * 0.5) * 15, CZ + Math.sin(a + bend * 0.5) * 15]];
        }
        this.lanes.push(best);
      }
    }
    else if (this.map === 'summit') this.addBuilding(CX, CZ, 1, 1, 2); // lookout tower on the summit
    else if (this.map !== 'frost') this.addBuilding(CX, CZ, 3, 3, this.map === 'canyon' ? 4 : 5);
    // --- buildings ---
    if (this.map === 'city') { // town blocks on a street grid: taller in the middle, a few big halls, parks where nothing fits
      const step = 26;
      for (let gx = CX - 4 * step; gx <= CX + 4 * step; gx += step) for (let gz = CZ - 4 * step; gz <= CZ + 4 * step; gz += step) {
        const dc = Math.hypot(gx - CX, gz - CZ); if (dc < 20 || dc > 0.76 * CX || R() < 0.12) continue;
        const hall = R() < 0.15, w = hall ? 4 + Math.floor(R() * 2) : 2 + Math.floor(R() * 3), d = hall ? 3 + Math.floor(R() * 2) : 2 + Math.floor(R() * 3);
        const r = Math.hypot(w, d) * FLOOR_H / 2 + 2.5, x = gx + (R() - 0.5) * 4, z = gz + (R() - 0.5) * 4;
        if (this.plots.some(p => Math.hypot(p.x - x, p.z - z) < p.r + r + 1) || (this.lanes && this.laneDist(x, z) < r + 6)) continue;
        this.addBuilding(x, z, w, d, hall ? 1 + Math.floor(R() * 2) : 1 + Math.floor(R() * (1 + 4.5 * (1 - dc / (0.76 * CX)))));
      }
    }
    const want = (this.nZones ? 18 : 28) + (this.map === 'city' ? 6 : 0);
    for (let tries = 0; this.buildings.length < want && tries < 1200; tries++) {
      const big = R() < 0.18; // a few big halls with lots of room inside
      const w = big ? 3 + Math.floor(R() * 3) : 1 + Math.floor(R() * 3), d = big ? 3 + Math.floor(R() * 2) : 1 + Math.floor(R() * 3);
      const r = Math.hypot(w, d) * FLOOR_H / 2 + 2.5;
      const sp = this.freeSpot(r, 14, 74, 1);
      if (!sp) continue;
      if (this.water !== null && this.baseHeight(sp[0], sp[1]) < this.water + 1.5) continue;
      const near = 1 - Math.hypot(sp[0] - CX, sp[1] - CZ) / (80 * K);
      let floors = 1 + Math.floor(R() * (1 + near * 3.5));
      if (w * d === 1) floors = Math.min(floors + 1, 5);
      this.addBuilding(sp[0], sp[1], w, d, floors);
    }
    // --- jump pads (extra on the canyon to get up the mesas) ---
    const nPads = this.map === 'canyon' ? 18 : 10;
    for (let i = 0; i < nPads; i++) {
      const sp = this.freeSpot(2.5, 18, 76, 30, 2);
      if (!sp || !this.dry(sp[0], sp[1], -99) && false) continue;
      if (this.water !== null && this.baseHeight(sp[0], sp[1]) < this.water - 1) continue;
      const p = this.addPlot(sp[0], sp[1], 2.5);
      this.pads.push({ x: sp[0], y: p.h, z: sp[1], vy: this.map === 'canyon' ? 25 : 22 });
    }
    // --- tank parking spots ---
    this.tankSpots = [];
    for (let t = 0; t < 60 && this.tankSpots.length < (this.nZones ? 2 : 4); t++) {
      const sp = this.freeSpot(4, 25, 70, 5);
      if (!sp || (this.water !== null && this.baseHeight(sp[0], sp[1]) < this.water + 1)) continue;
      const p = this.addPlot(sp[0], sp[1], 4);
      this.tankSpots.push({ x: sp[0], y: p.h, z: sp[1], yaw: R() * Math.PI * 2 });
    }
    for (let t = 0; t < 80 && this.tankSpots.length < (this.nZones ? 1 : 2); t++) { // small maps / islands: try near the middle
      const sp = this.freeSpot(4, 6, 30, 5);
      if (!sp || (this.water !== null && this.baseHeight(sp[0], sp[1]) < this.water)) continue;
      const p = this.addPlot(sp[0], sp[1], 4);
      this.tankSpots.push({ x: sp[0], y: p.h, z: sp[1], yaw: R() * Math.PI * 2 });
    }
    // --- helipads: helicopters you can climb into (vehicles share the tank list, after the tanks) ---
    this.heliSpots = [];
    for (let t = 0; t < 80 && this.heliSpots.length < (this.nZones ? 1 : 2); t++) {
      const sp = this.freeSpot(4, 10, 60, 5);
      if (!sp || (this.water !== null && this.baseHeight(sp[0], sp[1]) < this.water + 1)) continue;
      const p = this.addPlot(sp[0], sp[1], 4);
      this.heliSpots.push({ x: sp[0], y: p.h, z: sp[1], yaw: R() * Math.PI * 2, heli: true });
    }
    this.vehicleSpots = [...this.tankSpots, ...this.heliSpots];
    this.buildPanels();
    this.buildBridges();
    // --- pickup spots: rooftops, open ground, near co-op zones ---
    this.powerSpots = [];
    for (const B of this.buildings) {
      if (B.w * B.d < 2) continue;
      let c = Math.floor(R() * B.w * B.d);
      if (c === B.holes[B.floors]) c = (c + 1) % (B.w * B.d);
      const i = Math.floor(c / B.d), j = c % B.d;
      this.powerSpots.push({ x: B.x0 + i * FLOOR_H + 2, y: B.y + B.floors * FLOOR_H + 1, z: B.z0 + j * FLOOR_H + 2 });
    }
    for (let t = 0; t < 400 && this.powerSpots.length < this.buildings.length + 16; t++) {
      const ang = R() * Math.PI * 2, rad = (8 + R() * 70) * K;
      const x = CX + Math.cos(ang) * rad, z = CZ + Math.sin(ang) * rad;
      if (this.inPlot(x, z, 1) || !this.dry(x, z)) continue;
      this.powerSpots.push({ x, y: this.heightAt(x, z) + 1, z });
    }
    for (const S of this.spires.slice(0, 4)) this.powerSpots.push({ x: S.x, y: this.heightAt(S.x, S.z) + 1, z: S.z }); // spire tops
    for (const Z of this.zones) this.powerSpots.push({ x: Z.spawn[0] + 4, y: Z.plot.h + 1, z: Z.spawn[2] + 4 });
    // --- trees ---
    const nTrees = Math.round(this.theme.trees * 1.5); // (maps grew 1.5x in area)
    for (let i = 0; i < nTrees * 3 && this.trees.length < nTrees; i++) {
      const x = 12 + R() * (SX - 24), z = 12 + R() * (SZ - 24);
      if (this.inPlot(x, z, 3) || this.isRing(x, z) || !this.dry(x, z, 1) || this.laneDist(x, z) < 6) continue;
      const h0 = this.heightAt(x, z);
      const slope = Math.abs(this.heightAt(x + 1.5, z) - h0) + Math.abs(this.heightAt(x, z + 1.5) - h0);
      if (slope > 1.4 || h0 > 50) continue;
      this.trees.push({ x, y: h0 - 0.3, z, h: 4 + R() * 4, alive: true, kind: this.map === 'frost' || R() < 0.7 ? 0 : 1 });
    }
  }

  // skybridges between nearby tall buildings (L-shaped, axis-aligned walkways)
  buildBridges() {
    const Bs = this.buildings, used = new Set();
    const cen = B => [B.x0 + B.w * FLOOR_H / 2, B.z0 + B.d * FLOOR_H / 2];
    const inside = (B, x, z) => x > B.x0 - 0.3 && x < B.x0 + B.w * FLOOR_H + 0.3 && z > B.z0 - 0.3 && z < B.z0 + B.d * FLOOR_H + 0.3;
    let made = 0;
    for (let i = 0; i < Bs.length && made < 5; i++) {
      const A = Bs[i]; if (A.floors < 2 || used.has(i)) continue;
      let best = -1, bd = 30;
      for (let j = 0; j < Bs.length; j++) {
        if (j === i || used.has(j) || Bs[j].floors < 2) continue;
        const [ax, az] = cen(A), [bx, bz] = cen(Bs[j]);
        const d = Math.hypot(ax - bx, az - bz);
        if (d < bd) { bd = d; best = j; }
      }
      if (best < 0) continue;
      const B = Bs[best];
      const y = Math.min(A.y + A.floors * FLOOR_H, B.y + B.floors * FLOOR_H);
      const [ax, az] = cen(A), [bx, bz] = cen(B);
      const W = 1.3, T = 0.4, color = 0x8d99ae;
      const runs = [[ax, az, bx, az], [bx, az, bx, bz]];
      for (const [x0, z0, x1, z1] of runs) {
        const len = Math.hypot(x1 - x0, z1 - z0); if (len < 0.5) continue;
        const n = Math.ceil(len / 4);
        for (let s = 0; s < n; s++) {
          const t0 = s / n, t1 = (s + 1) / n;
          const sx0 = x0 + (x1 - x0) * t0, sz0 = z0 + (z1 - z0) * t0, sx1 = x0 + (x1 - x0) * t1, sz1 = z0 + (z1 - z0) * t1;
          const mx = (sx0 + sx1) / 2, mz = (sz0 + sz1) / 2;
          if (inside(A, mx, mz) || inside(B, mx, mz)) continue;
          const alongX = Math.abs(x1 - x0) > Math.abs(z1 - z0);
          const minx = Math.min(sx0, sx1) - (alongX ? 0 : W), maxx = Math.max(sx0, sx1) + (alongX ? 0 : W);
          const minz = Math.min(sz0, sz1) - (alongX ? W : 0), maxz = Math.max(sz0, sz1) + (alongX ? W : 0);
          this.panels.push({ min: [minx - (alongX ? 0.2 : 0), y - T, minz - (alongX ? 0 : 0.2)], max: [maxx + (alongX ? 0.2 : 0), y, maxz + (alongX ? 0 : 0.2)], color, b: i, alive: true, hp: 1 });
          // railings
          if (alongX) { this.panels.push({ min: [minx, y, minz], max: [maxx, y + 0.9, minz + 0.15], color: 0x3d405b, b: i, alive: true, hp: 1 }); this.panels.push({ min: [minx, y, maxz - 0.15], max: [maxx, y + 0.9, maxz], color: 0x3d405b, b: i, alive: true, hp: 1 }); }
          else { this.panels.push({ min: [minx, y, minz], max: [minx + 0.15, y + 0.9, maxz], color: 0x3d405b, b: i, alive: true, hp: 1 }); this.panels.push({ min: [maxx - 0.15, y, minz], max: [maxx, y + 0.9, maxz], color: 0x3d405b, b: i, alive: true, hp: 1 }); }
        }
      }
      used.add(i); used.add(best); made++;
    }
    this.buildHash();
  }

  buildPanels() {
    const R = this.rng;
    const P = this.panels;
    const add = (b, x0, y0, z0, x1, y1, z1, color) => {
      P.push({ min: [x0, y0, z0], max: [x1, y1, z1], color, b, alive: true, hp: 1 });
    };
    this.buildings.forEach((B, bi) => {
      const F = FLOOR_H, T = 0.5;
      const xs = B.x0, zs = B.z0, xe = B.x0 + B.w * F, ze = B.z0 + B.d * F;
      // perimeter wall segments: [side, index]
      const segs = [];
      for (let i = 0; i < B.w; i++) { segs.push(['n', i]); segs.push(['s', i]); }
      for (let j = 0; j < B.d; j++) { segs.push(['w', j]); segs.push(['e', j]); }
      const door = Math.floor(R() * segs.length), door2 = segs.length > 6 ? (door + Math.floor(segs.length / 2)) % segs.length : -1;
      // hole cells per floor (floor index 1..floors)
      let prevHole = -1;
      const holes = [];
      for (let f = 1; f <= B.floors; f++) {
        let h = Math.floor(R() * B.w * B.d);
        if (B.w * B.d > 1) while (h === prevHole) h = Math.floor(R() * B.w * B.d);
        holes[f] = h; prevHole = h;
      }
      B.holes = holes;
      for (let f = 0; f < B.floors; f++) {
        const y0 = B.y + f * F, y1 = y0 + F;
        segs.forEach(([side, k], si) => {
          let a0, a1, b0, b1;
          if (side === 'n') { a0 = xs + k * F; a1 = a0 + F; b0 = zs; b1 = zs + T; }
          if (side === 's') { a0 = xs + k * F; a1 = a0 + F; b0 = ze - T; b1 = ze; }
          // east/west walls stop short of the north/south walls so corners don't overlap
          if (side === 'w') { b0 = Math.max(zs + T, zs + k * F); b1 = Math.min(ze - T, zs + k * F + F); a0 = xs; a1 = xs + T; }
          if (side === 'e') { b0 = Math.max(zs + T, zs + k * F); b1 = Math.min(ze - T, zs + k * F + F); a0 = xe - T; a1 = xe; }
          if (f === 0 && (si === door || si === door2)) {
            add(bi, a0, y0 + 2.8, b0, a1, y1, b1, B.trim); // lintel over doorway
            return;
          }
          if (f > 0 && R() < 0.45) { // window
            add(bi, a0, y0, b0, a1, y0 + 1.1, b1, B.color);
            add(bi, a0, y0 + 2.9, b0, a1, y1, b1, B.color);
            return;
          }
          add(bi, a0, y0, b0, a1, y1, b1, (f + si) % 5 === 0 ? B.trim : B.color);
        });
      }
      // inside walls: bigger buildings are split into rooms (one doorway through each wall, on every floor)
      if (B.w >= 2 && B.d >= 2) for (let f = 0; f < B.floors; f++) {
        const y0 = B.y + f * F, y1 = y0 + F;
        const mx = xs + Math.floor(B.w / 2) * F, gap = Math.floor(R() * B.d);
        for (let j = 0; j < B.d; j++) { const z0 = Math.max(zs + T, zs + j * F), z1 = Math.min(ze - T, zs + j * F + F); if (j === gap) add(bi, mx - T / 2, y0 + 2.8, z0, mx + T / 2, y1, z1, B.trim); else add(bi, mx - T / 2, y0, z0, mx + T / 2, y1, z1, B.color); }
        if (B.d >= 3) { // and a cross wall on one side of it
          const mz = zs + Math.floor(B.d / 2) * F, gap2 = Math.floor(R() * Math.floor(B.w / 2)), half = R() < 0.5;
          for (let i = half ? 0 : Math.floor(B.w / 2); i < (half ? Math.floor(B.w / 2) : B.w); i++) { const x0 = Math.max(xs + T, xs + i * F + (i === Math.floor(B.w / 2) ? T / 2 : 0)), x1 = Math.min(xe - T, xs + i * F + F - (i + 1 === Math.floor(B.w / 2) ? T / 2 : 0)); if (i % Math.max(1, Math.floor(B.w / 2)) === gap2) add(bi, x0, y0 + 2.8, mz - T / 2, x1, y1, mz + T / 2, B.trim); else add(bi, x0, y0, mz - T / 2, x1, y1, mz + T / 2, B.color); }
        }
      }
      // slabs for floors 1..floors (top one is the roof)
      for (let f = 1; f <= B.floors; f++) {
        const ys = B.y + f * F;
        for (let i = 0; i < B.w; i++) for (let j = 0; j < B.d; j++) {
          const ci = i * B.d + j;
          const cx0 = xs + i * F, cz0 = zs + j * F;
          if (ci === holes[f]) {
            // jump pad below the hole
            const rise = (B.w * B.d === 1) ? B.floors * F : F;
            this.pads.push({ x: cx0 + F / 2, y: ys - F, z: cz0 + F / 2, vy: Math.sqrt(2 * 24 * (rise + 1.8)) });
            continue;
          }
          // floor slabs sit inside the walls (not poking through them)
          add(bi, Math.max(cx0, xs + T), ys - 0.4, Math.max(cz0, zs + T), Math.min(cx0 + F, xe - T), ys, Math.min(cz0 + F, ze - T), f === B.floors ? B.trim : 0xcfc6b8);
        }
      }
      // roof parapet
      const ry = B.y + B.floors * F;
      add(bi, xs, ry, zs, xe, ry + 0.8, zs + 0.3, B.trim);
      add(bi, xs, ry, ze - 0.3, xe, ry + 0.8, ze, B.trim);
      add(bi, xs, ry, zs + 0.3, xs + 0.3, ry + 0.8, ze - 0.3, B.trim);
      add(bi, xe - 0.3, ry, zs + 0.3, xe, ry + 0.8, ze - 0.3, B.trim);
    });
  }

  buildHash() {
    // spatial hash (8m columns)
    this.hash = new Map();
    this.panels.forEach((p, i) => {
      for (let gx = Math.floor(p.min[0] / 8); gx <= Math.floor(p.max[0] / 8); gx++)
        for (let gz = Math.floor(p.min[2] / 8); gz <= Math.floor(p.max[2] / 8); gz++) {
          const k = gx * 1000 + gz;
          if (!this.hash.has(k)) this.hash.set(k, []);
          this.hash.get(k).push(i);
        }
    });
  }

  panelsNear(x, z, r, out = []) {
    out.length = 0;
    const seen = new Set();
    for (let gx = Math.floor((x - r) / 8); gx <= Math.floor((x + r) / 8); gx++)
      for (let gz = Math.floor((z - r) / 8); gz <= Math.floor((z + r) / 8); gz++) {
        const l = this.hash.get(gx * 1000 + gz);
        if (l) for (const i of l) if (!seen.has(i) && this.panels[i].alive) { seen.add(i); out.push(i); }
      }
    return out;
  }

  // ---------- density field (client side) ----------
  buildDensity() {
    const D = new Float32Array(PX * PY * PZ);
    this.colH = new Float32Array(PX * PZ);
    const plotMask = new Uint8Array(PX * PZ);
    for (let k = 0; k < PZ; k++) for (let i = 0; i < PX; i++) {
      const x = i * CELL, z = k * CELL;
      this.colH[i + k * PX] = this.heightAt(x, z);
      plotMask[i + k * PX] = this.inPlot(x, z, 4) ? 1 : 0;
    }
    for (let k = 0; k < PZ; k++) for (let j = 0; j < PY; j++) for (let i = 0; i < PX; i++) {
      const x = i * CELL, y = j * CELL, z = k * CELL;
      const h = this.colH[i + k * PX];
      let d = h - y;
      d = Math.max(d, 2.5 - y);
      if (i === 0 || k === 0 || i === NX || k === NZ) d = Math.max(d, 1);
      if (j === NY) d = -1;
      D[i + j * PX + k * PX * PY] = d;
    }
    this.density = D;
    return D;
  }

  // trilinear sample, in meters
  sample(x, y, z) {
    if (y >= SY - 0.01) return -1;
    if (y <= 0 || x <= 0 || z <= 0 || x >= SX || z >= SZ) return 1;
    const D = this.density;
    const fx = x / CELL, fy = y / CELL, fz = z / CELL;
    const i = Math.min(NX - 1, fx | 0), j = Math.min(NY - 1, fy | 0), k = Math.min(NZ - 1, fz | 0);
    const tx = fx - i, ty = fy - j, tz = fz - k;
    const o = i + j * PX + k * PX * PY, sy = PX, sz = PX * PY;
    const c00 = D[o] + (D[o + 1] - D[o]) * tx;
    const c10 = D[o + sy] + (D[o + sy + 1] - D[o + sy]) * tx;
    const c01 = D[o + sz] + (D[o + sz + 1] - D[o + sz]) * tx;
    const c11 = D[o + sy + sz] + (D[o + sy + sz + 1] - D[o + sy + sz]) * tx;
    const c0 = c00 + (c10 - c00) * ty, c1 = c01 + (c11 - c01) * ty;
    return c0 + (c1 - c0) * tz;
  }

  gradient(x, y, z, out, e = 0.5) {
    out[0] = this.sample(x + e, y, z) - this.sample(x - e, y, z);
    out[1] = this.sample(x, y + e, z) - this.sample(x, y - e, z);
    out[2] = this.sample(x, y, z + e) - this.sample(x, y, z - e);
    const l = Math.hypot(out[0], out[1], out[2]) || 1;
    out[0] /= l; out[1] /= l; out[2] /= l;
    return l / (2 * e);
  }

  // Apply an explosion. Returns info about what changed (for remeshing / effects).
  // terrain=false: blasts don't dig the ground; objects=false: shovel digs only dirt
  explode(x, y, z, r, terrain = true, objects = true, power = 0.5) {
    const res = { chunks: new Set(), panels: [], trees: [], hurt: [] };
    if (this.density && terrain) {
      const D = this.density;
      const i0 = Math.max(1, Math.floor((x - r) / CELL) - 1), i1 = Math.min(NX - 1, Math.ceil((x + r) / CELL) + 1);
      const j0 = Math.max(1, Math.floor((y - r) / CELL) - 1), j1 = Math.min(NY - 1, Math.ceil((y + r) / CELL) + 1);
      const k0 = Math.max(1, Math.floor((z - r) / CELL) - 1), k1 = Math.min(NZ - 1, Math.ceil((z + r) / CELL) + 1);
      for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const dist = Math.hypot(i * CELL - x, j * CELL - y, k * CELL - z) - r;
        const o = i + j * PX + k * PX * PY;
        if (j * CELL < 2.6 || this.isRing(i * CELL, k * CELL)) continue; // bedrock / outer cliffs are indestructible
        if (dist < D[o]) D[o] = dist;
      }
      const CH = 16;
      for (let ci = Math.floor((i0 - 1) / CH); ci <= Math.floor((i1 + 1) / CH); ci++)
        for (let cj = Math.floor((j0 - 1) / CH); cj <= Math.floor((j1 + 1) / CH); cj++)
          for (let ck = Math.floor((k0 - 1) / CH); ck <= Math.floor((k1 + 1) / CH); ck++)
            if (ci >= 0 && cj >= 0 && ck >= 0 && ci < NX / CH && cj < NY / CH && ck < NZ / CH) res.chunks.add(ci + ',' + cj + ',' + ck);
    }
    if (!objects) return res;
    const near = this.panelsNear(x, z, r + 4);
    for (const pi of near) {
      const p = this.panels[pi];
      const qx = Math.max(p.min[0], Math.min(x, p.max[0]));
      const qy = Math.max(p.min[1], Math.min(y, p.max[1]));
      const qz = Math.max(p.min[2], Math.min(z, p.max[2]));
      if (!p.alive) continue;
      const d = Math.hypot(qx - x, qy - y, qz - z), reach = r * 0.85;
      if (d >= reach) continue;
      p.hp -= power * Math.min(1, Math.pow(1 - d / reach, 1.5) * 1.15); // ~2 direct rocket hits per wall section; near misses barely scratch it
      if (p.hp <= 0.001) { p.alive = false; res.panels.push(pi); } else res.hurt.push(pi);
    }
    this.trees.forEach((t, ti) => {
      if (t.alive && power > 0.2 && Math.hypot(t.x - x, Math.max(0, t.y - y, y - (t.y + t.h)), t.z - z) < r + 0.5) { t.alive = false; res.trees.push(ti); }
    });
    return res;
  }

  // ray vs terrain: returns distance or -1
  rayTerrain(ox, oy, oz, dx, dy, dz, max) {
    if (!this.density) return -1;
    const step = 0.4;
    let prev = 0;
    if (this.sample(ox, oy, oz) > 0) return 0;
    for (let t = step; t <= max; t += step) {
      if (this.sample(ox + dx * t, oy + dy * t, oz + dz * t) > 0) {
        let a = prev, b = t;
        for (let s = 0; s < 6; s++) {
          const m = (a + b) / 2;
          if (this.sample(ox + dx * m, oy + dy * m, oz + dz * m) > 0) b = m; else a = m;
        }
        return a;
      }
      prev = t;
    }
    return -1;
  }

  // ray vs building panels; returns {t, i} or null
  rayPanels(ox, oy, oz, dx, dy, dz, max) {
    let best = max, bi = -1;
    const o = [ox, oy, oz], d = [dx, dy, dz];
    for (let i = 0; i < this.panels.length; i++) {
      const p = this.panels[i];
      if (!p.alive) continue;
      let t0 = 0, t1 = best, ok = true;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(d[a]) < 1e-8) { if (o[a] < p.min[a] || o[a] > p.max[a]) { ok = false; break; } continue; }
        let ta = (p.min[a] - o[a]) / d[a], tb = (p.max[a] - o[a]) / d[a];
        if (ta > tb) { const s = ta; ta = tb; tb = s; }
        if (ta > t0) t0 = ta;
        if (tb < t1) t1 = tb;
        if (t0 > t1) { ok = false; break; }
      }
      if (ok && t0 < best) { best = t0; bi = i; }
    }
    return bi >= 0 ? { t: best, i: bi } : null;
  }
}

export function randomSpawn(world, rng = Math.random) {
  for (let i = 0; i < 50; i++) {
    const a = rng() * Math.PI * 2, r = (10 + rng() * 62) * K;
    const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
    if (world.inPlot(x, z, 1) || !world.dry(x, z, 0.8)) continue;
    return [x, world.heightAt(x, z) + 2.5, z];
  }
  return [CX, world.heightAt(CX, CZ) + 3, CZ];
}
