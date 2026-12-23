// Smooth destructible terrain: Surface Nets over the shared density grid, flat-shaded
// non-indexed triangles with per-face colors for a low-poly look.
import * as THREE from 'three';
import { CELL, NX, NY, NZ, PX, PY } from '/shared/world.js';

const CH = 32; // terrain never changes now, so big chunks: fewer draw calls
const CORNERS = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1]];
const EDGES = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];

function hash3(x, y, z) {
  let h = (Math.floor(x * 7.1) * 374761393 + Math.floor(y * 7.3) * 668265263 + Math.floor(z * 6.9) * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export class Terrain {
  constructor(world, scene) {
    this.world = world;
    this.scene = scene;
    this.material = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.meshes = new Map();
    this.cA = new THREE.Color(); this.cB = new THREE.Color();
  }
  buildAll() {
    for (let i = 0; i < NX / CH; i++) for (let j = 0; j < NY / CH; j++) for (let k = 0; k < NZ / CH; k++) this.rebuild(i, j, k);
  }
  rebuildKey(key) { const [i, j, k] = key.split(',').map(Number); this.rebuild(i, j, k); }

  rebuild(ci, cj, ck) {
    const key = ci + ',' + cj + ',' + ck;
    const old = this.meshes.get(key);
    const geo = this.mesh(ci, cj, ck);
    if (old) { old.geometry.dispose(); this.scene.remove(old); this.meshes.delete(key); }
    if (!geo) return;
    const m = new THREE.Mesh(geo, this.material);
    m.matrixAutoUpdate = false;
    this.scene.add(m);
    this.meshes.set(key, m);
  }

  mesh(ci, cj, ck) {
    const W = this.world, D = W.density, SY = PX, SZ = PX * PY;
    const x0 = ci * CH, y0 = cj * CH, z0 = ck * CH;
    const lx0 = Math.max(0, x0 - 1), ly0 = Math.max(0, y0 - 1), lz0 = Math.max(0, z0 - 1);
    const lx1 = Math.min(NX - 1, x0 + CH), ly1 = Math.min(NY - 1, y0 + CH), lz1 = Math.min(NZ - 1, z0 + CH);
    const sx = lx1 - lx0 + 1, sy = ly1 - ly0 + 1, sz = lz1 - lz0 + 1;
    const vid = new Int32Array(sx * sy * sz).fill(-1);
    const vp = [];
    const d = new Float32Array(8);
    for (let k = lz0; k <= lz1; k++) for (let j = ly0; j <= ly1; j++) for (let i = lx0; i <= lx1; i++) {
      let mask = 0;
      for (let c = 0; c < 8; c++) {
        const C = CORNERS[c];
        const v = D[(i + C[0]) + (j + C[1]) * SY + (k + C[2]) * SZ];
        d[c] = v; if (v > 0) mask |= 1 << c;
      }
      if (mask === 0 || mask === 255) continue;
      let ax = 0, ay = 0, az = 0, n = 0;
      for (const [a, b] of EDGES) {
        if ((d[a] > 0) === (d[b] > 0)) continue;
        const t = d[a] / (d[a] - d[b]);
        const A = CORNERS[a], B = CORNERS[b];
        ax += A[0] + (B[0] - A[0]) * t; ay += A[1] + (B[1] - A[1]) * t; az += A[2] + (B[2] - A[2]) * t; n++;
      }
      vid[(i - lx0) + (j - ly0) * sx + (k - lz0) * sx * sy] = vp.length / 3;
      vp.push((i + ax / n) * CELL, (j + ay / n) * CELL, (k + az / n) * CELL);
    }
    const V = (i, j, k) => (i < lx0 || j < ly0 || k < lz0 || i > lx1 || j > ly1 || k > lz1) ? -1 : vid[(i - lx0) + (j - ly0) * sx + (k - lz0) * sx * sy];
    const pos = [], col = [];
    const self = this;
    // Consistent winding: each axis has a fixed cell order; flip it when the solid side is reversed.
    function tri(a, b, c) {
      const ax = vp[a * 3], ay = vp[a * 3 + 1], az = vp[a * 3 + 2];
      const bx = vp[b * 3], by = vp[b * 3 + 1], bz = vp[b * 3 + 2];
      const cx = vp[c * 3], cy = vp[c * 3 + 1], cz = vp[c * 3 + 2];
      const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
      const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
      const l = Math.hypot(nx, ny, nz); if (l < 1e-9) return;
      pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      self.faceColor((ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3, ny / l, col);
    }
    function quad(a, b, c, e, flip) {
      if (a < 0 || b < 0 || c < 0 || e < 0) return;
      if (flip) { tri(a, c, b); tri(a, e, c); } else { tri(a, b, c); tri(a, c, e); }
    }
    const xe = Math.min(x0 + CH, NX), ye = Math.min(y0 + CH, NY), ze = Math.min(z0 + CH, NZ);
    for (let k = z0; k < ze; k++) for (let j = y0; j < ye; j++) for (let i = x0; i < xe; i++) {
      const o = i + j * SY + k * SZ;
      const s0 = D[o] > 0;
      // x edge
      if (j > 0 && k > 0 && (D[o + 1] > 0) !== s0) {
        const dir = s0 ? 1 : -1;
        quad(V(i, j - 1, k - 1), V(i, j, k - 1), V(i, j, k), V(i, j - 1, k), dir < 0);
      }
      // y edge
      if (i > 0 && k > 0 && (D[o + SY] > 0) !== s0) {
        const dir = s0 ? 1 : -1;
        quad(V(i - 1, j, k - 1), V(i, j, k - 1), V(i, j, k), V(i - 1, j, k), dir > 0);
      }
      // z edge
      if (i > 0 && j > 0 && (D[o + SZ] > 0) !== s0) {
        const dir = s0 ? 1 : -1;
        quad(V(i - 1, j - 1, k), V(i, j - 1, k), V(i, j, k), V(i - 1, j, k), dir < 0);
      }
    }
    if (!pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  faceColor(x, y, z, ny, out) {
    const W = this.world;
    const ci = Math.min(NX, Math.max(0, Math.round(x / CELL))), ck = Math.min(NZ, Math.max(0, Math.round(z / CELL)));
    const h = W.colH[ci + ck * PX];
    const j = hash3(x, y, z) * 0.12 - 0.06;
    const c = this.cA;
    const T = W.theme;
    let col;
    if (y < h - 2.5) col = T.rock; // dug-out crater
    else if (y > T.snow && ny > 0.55) col = [0.93, 0.95, 0.98];
    else if (ny > 0.78) col = y < T.sand ? [0.86, 0.78, 0.55] : T.ground;
    else if (ny > 0.5) col = T.slope;
    else col = T.rock;
    let sh = 1;
    if (y < h - 2.5) sh = 0.8 - Math.min(1, (h - y) / 20) * 0.25;
    else if (ny <= 0.5 && ny > -0.2) sh = 1; else if (ny <= -0.2) sh = 0.78;
    // canyon: horizontal strata bands on rock faces
    if (W.map === 'canyon' && ny < 0.78) sh *= 0.9 + 0.12 * Math.sin(y * 1.3);
    c.setRGB((col[0] + j) * sh, (col[1] + j) * sh, (col[2] + j) * sh);
    for (let v = 0; v < 3; v++) out.push(c.r, c.g, c.b);
  }
}
