import * as THREE from 'three';
import { WEAPONS } from '/shared/weapons.js';
import { World, CX, CZ, SX, SY, SZ, CELL } from '/shared/world.js';
import { Terrain } from './terrain.js';
import { sfx } from './audio.js';

const GRAV = 24, SPEED = 7.5, JUMP = 13.4, RAD = 0.42, EYE = 1.6, STEP = 1 / 30;
const GRAPPLE = { range: 32, pull: 28, maxSpeed: 17, time: 2, cooldown: 0.5 };
const MOVES = { rollF: { speed: 13, dur: 0.5 }, rollL: { speed: 12, dur: 0.45 }, rollR: { speed: 12, dur: 0.45 }, backflip: { speed: 5.5, up: 10.5, dur: 0.65 } };
const ANIM_CODE = { rollF: 1, backflip: 2, rollL: 3, rollR: 4 }, CODE_ANIM = ['', 'rollF', 'backflip', 'rollL', 'rollR'];
const STILT = 3.6, STILT_UP = STILT / 1.0, STILT_DOWN = STILT / 0.5; // full height in 1s, retract in 0.5s
const stepStilt = (cur, on, h) => on ? Math.min(STILT, cur + STILT_UP * h) : Math.max(0, cur - STILT_DOWN * h);
const HELI = { speed: 11, climb: 7, fuel: 14, refill: 1.2, ceiling: 45 };
const SEC = { stilts: { speed: 12 }, glider: { speed: 13, dive: 12, fall: 2.2 }, jetpack: { thrust: 42, fuel: 2.2, refill: 0.45, delay: 1.2, maxUp: 8 }, bike: { speed: 10.5, accel: 18 } };
const SEC_ICON = { grapple: '🪝', glider: '🪂', jetpack: '🔥', bike: '🚲', shovel: '⛏️', stilts: '🦩', heli: '🚁' };
const TANK = { speed: 5.2, rad: 1.25, eye: 2.7, reload: 2.2 };
// helicopter pilot's seat (in the helicopter's own frame: up, and forward toward the nose)
const HELI_SEAT = { up: 1.45, fwd: 0.45, tilt: 0.6 };
const _seat = new THREE.Vector3(), _seatE = new THREE.Euler(0, 0, 0, 'YXZ');
function vehicleEye(heli, yaw, pitch, out = _seat) { // offset from the vehicle's position to the driver's eyes
  if (!heli) return out.set(0, TANK.eye, 0);
  _seatE.set(Math.max(-HELI_SEAT.tilt, Math.min(HELI_SEAT.tilt, pitch || 0)), yaw, 0);
  return out.set(0, HELI_SEAT.up, -HELI_SEAT.fwd).applyEuler(_seatE);
}
const PICKUP_STYLE = { rockets: [0xff7b3b, '🚀'], grenades: [0x3a7d44, '🧨'], nades: [0x2d6a4f, '💣'], cluster: [0xf72585, '🎆'], armor: [0x3b8bff, '🛡️'], health: [0xff4d6d, '❤️'], haste: [0xffd166, '⚡'] };
export { SEC_ICON, PICKUP_STYLE };
const ease = k => k * k * (3 - 2 * k);
// camera/avatar spin for a move at progress k: [pitch, roll, eyeDrop]
function moveSpin(kind, k) {
  const e = ease(k) * Math.PI * 2, dip = Math.sin(Math.PI * k);
  if (kind === 'rollF') return [-e, 0, dip * 0.8];
  if (kind === 'backflip') return [e, 0, 0];
  if (kind === 'rollL') return [0, e, dip * 0.8];
  if (kind === 'rollR') return [0, -e, dip * 0.8];
  return [0, 0, 0];
}
const COOLDOWN = { fire: 0.14, rocket: 2.4, ability: { phase: 18, shrink: 14, grow: 24, superjump: 7, charge: 12, invis: 18, teleport: 9, lightning: 14, mind: 20, nullify: 15, recall: 45, wall: 14, hook: 8, overload: 22, speed: 14, shield: 10, shockwave: 7, heal: 12 } };
const SIZE = { grow: 4, shrink: 0.35, time: 8 };
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const tmp = v3(), tmp2 = v3(), g3 = [0, 0, 0];

// ---- snapshot interpolation: remote things are drawn INTERP_DELAY behind the newest server
// tick, moving smoothly between the two snapshots either side of that moment.
const TICK = 0.05, INTERP_DELAY = 0.1;
class Track {
  constructor() { this.s = []; }
  reset(x, y, z, yaw = 0, tk = -1e9) { this.s.length = 0; this.s.push({ tk, x, y, z, yaw }); }
  push(tk, x, y, z, yaw = 0) {
    const s = this.s, last = s[s.length - 1];
    if (last && tk <= last.tk) { if (tk === last.tk) Object.assign(last, { x, y, z, yaw }); return; }
    // unchanged things aren't re-sent, so after a gap the thing was still at its last spot one tick ago
    if (last && tk - last.tk > 1.5) s.push({ tk: tk - 1, x: last.x, y: last.y, z: last.z, yaw: last.yaw });
    s.push({ tk, x, y, z, yaw });
    while (s.length > 2 && s[1].tk < tk - 40) s.shift();
  }
  // Writes the position at server tick `rt` (fractional) into out; returns the yaw.
  // Between snapshots: a smooth curve through the neighbouring samples (cubic Hermite), so arcs like jumps
  // and falls stay round instead of being a chain of straight lines. Past the newest snapshot (a late
  // packet): keep going at the last velocity, and if the thing was visibly falling/jumping, keep applying
  // gravity, never sinking below `ground` - for up to ~0.25 s, then hold.
  sample(rt, out, ground) {
    const s = this.s; if (!s.length) return 0;
    let i = s.length - 1;
    while (i > 0 && s[i - 1].tk > rt) i--;
    const b = s[i], a = s[i - 1];
    if (!a || rt >= b.tk) {
      if (!a || b.tk - a.tk > 2.5) { out.set(b.x, b.y, b.z); return b.yaw; }
      const dt = b.tk - a.tk, f = Math.min(rt - b.tk, 5); // ticks ahead (max 0.25 s)
      const vx = (b.x - a.x) / dt, vz = (b.z - a.z) / dt; let vy = (b.y - a.y) / dt;
      const c = s[i - 2], G = GRAV * TICK * TICK; // gravity in m/tick²
      const airborne = c && a.tk - c.tk <= 2.5 && (vy - (a.y - c.y) / (a.tk - c.tk)) / ((b.tk - c.tk) / 2) < -0.5 * G;
      let x = b.x + vx * f, z = b.z + vz * f, y = b.y + vy * f - (airborne ? 0.5 * G * f * f : 0);
      if (ground) { const gy = ground(x, z); if (y < gy && b.y >= gy - 0.5) y = gy; } // land on the ground, don't tunnel into it
      out.set(x, y, z);
      return b.yaw;
    }
    if (rt <= a.tk) { out.set(a.x, a.y, a.z); return a.yaw; }
    const h = b.tk - a.tk, f = (rt - a.tk) / h;
    if ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 + (b.z - a.z) ** 2 > 100) { out.set(b.x, b.y, b.z); return b.yaw; } // teleport/respawn: jump, don't glide
    const p0 = s[i - 2], p3 = s[i + 1];
    // tangents (per tick), from the neighbours where they're close in time; otherwise the straight-line slope
    const tan = (k, P, Q) => (P && Q && Q.tk - P.tk <= 4 ? (Q[k] - P[k]) / (Q.tk - P.tk) : (b[k] - a[k]) / h) * h;
    const f2 = f * f, f3 = f2 * f, h00 = 2 * f3 - 3 * f2 + 1, h10 = f3 - 2 * f2 + f, h01 = -2 * f3 + 3 * f2, h11 = f3 - f2;
    const herm = k => h00 * a[k] + h10 * tan(k, p0 || a, b) + h01 * b[k] + h11 * tan(k, a, p3 || b);
    out.set(herm('x'), herm('y'), herm('z'));
    let dy = b.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    return a.yaw + dy * f;
  }
}


function labelSprite(text, color = '#fff', sub = '') {
  const c = document.createElement('canvas'); c.width = 256; c.height = 72;
  const x = c.getContext('2d');
  x.font = 'bold 34px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  const w = Math.min(250, x.measureText(text).width + 28);
  x.fillStyle = 'rgba(20,20,40,0.65)'; x.beginPath(); x.roundRect(128 - w / 2, 6, w, 46, 14); x.fill();
  x.fillStyle = color; x.fillText(text, 128, 30);
  if (sub) { x.font = 'bold 16px system-ui'; x.fillStyle = '#ffd166'; x.fillText(sub, 128, 64); }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  s.scale.set(2.4, 0.68, 1); s.renderOrder = 10;
  return s;
}

// a small health bar that floats under a player's name (the fill shrinks from the right and goes green -> yellow -> red)
function healthBar() { // one sprite drawn from a small canvas, so the fill can't drift off its background
  const c = document.createElement('canvas'); c.width = 128; c.height = 22;
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  // depthTest on: hills, walls and buildings hide the bar just like they hide the player
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sp.scale.set(1.24, 0.21, 1); sp.renderOrder = 10; sp.userData.noFade = true;
  sp.userData.canvas = c; sp.userData.f = -1;
  setHealthBar(sp, 1);
  return sp;
}
function setHealthBar(sp, f) {
  f = Math.max(0, Math.min(1, f)); if (Math.abs(f - sp.userData.f) < 0.004) return; sp.userData.f = f;
  const c = sp.userData.canvas, x = c.getContext('2d');
  x.clearRect(0, 0, c.width, c.height);
  x.fillStyle = 'rgba(20,20,42,0.9)'; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = f > 0.6 ? '#06d6a0' : f > 0.3 ? '#ffd166' : '#ef476f'; x.fillRect(4, 4, Math.round((c.width - 8) * f), c.height - 8);
  sp.material.map.needsUpdate = true;
}

function raySphere(o, d, c, r) {
  const ox = o.x - c.x, oy = o.y - c.y, oz = o.z - c.z;
  const b = ox * d.x + oy * d.y + oz * d.z, cc = ox * ox + oy * oy + oz * oz - r * r;
  const h = b * b - cc; if (h < 0) return -1;
  const t = -b - Math.sqrt(h); return t >= 0 ? t : -1;
}

function addBox(pos, col, min, max, color, jitterSeed) {
  const [x0, y0, z0] = min, [x1, y1, z1] = max;
  const faces = [
    [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
    [[x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0]],
    [[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]],
    [[x0, y0, z1], [x0, y0, z0], [x1, y0, z0], [x1, y0, z1]],
    [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
    [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]],
  ];
  const c = new THREE.Color(color);
  faces.forEach((f, fi) => {
    const j = 1 + (((jitterSeed * 31 + fi * 17) % 7) - 3) * 0.025;
    for (const [a, b, e] of [[0, 1, 2], [0, 2, 3]]) {
      pos.push(...f[a], ...f[b], ...f[e]);
      for (let k = 0; k < 3; k++) col.push(c.r * j, c.g * j, c.b * j);
    }
  });
}

export class Game {
  constructor(canvas, opts) {
    this.canvas = canvas;
    this.net = opts.net;
    this.controls = opts.controls;
    this.spectator = !!opts.spectator;
    this.cb = opts.callbacks || {};
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !this.controls?.touch, powerPreference: 'high-performance' });
    // Render scale = internal resolution relative to CSS pixels. 'auto' adapts to frame rate.
    const q = localStorage.getItem('quality') || 'auto';
    const touch = !!this.controls?.touch;
    this.autoScale = q === 'auto' && !this.spectator;
    this.maxScale = this.spectator ? Math.min(devicePixelRatio, 2) : touch ? 0.8 : Math.min(devicePixelRatio, 1.25);
    this.minScale = 0.4;
    this.scale = this.spectator ? this.maxScale : ({ low: 0.45, medium: 0.65, high: Math.min(devicePixelRatio, 1.25) }[q] ?? this.maxScale);
    this.renderer.setPixelRatio(this.scale);
    this.fpsT = 0; this.fpsN = 0;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.spectator ? 60 : 78, 1, 0.05, 700);
    this.scene.add(this.camera);
    this.lastT = performance.now();
    this.players = new Map();
    this.drones = new Map();
    this.rockets = new Map();
    this.fx = [];
    this.running = false;
    addEventListener('resize', () => this.resize());
    this.resize();
    this.loop = this.loop.bind(this);
  }

  setQuality(q) {
    this.autoScale = q === 'auto' && !this.spectator;
    this.scale = { low: 0.45, medium: 0.65, high: Math.min(devicePixelRatio, 1.25) }[q] ?? this.maxScale;
    this.renderer.setPixelRatio(this.scale); this.resize();
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  // ---------------------------------------------------------------- setup
  start(msg) {
    this.dispose();
    this.mode = msg.mode;
    this.myId = msg.you ? msg.you.id : null;
    this.timeLimit = msg.timeLimit;
    this.world = new World(msg.seed, { zones: msg.zones, map: msg.map, siege: msg.mode === 'siege' });
    this.up = {}; this.maxHp = 100;
    const W = this.world;
    W.buildDensity();
    for (const e of msg.explosions || []) W.explode(e[0], e[1], e[2], e[3], e[4] !== 0, e[5] !== 0, e[6] ?? 0.5);
    const S = this.scene;
    S.fog = new THREE.Fog(W.theme.fog, 80, 300);
    this.buildSky();
    S.add(new THREE.HemisphereLight(0xd8ecff, 0x5a4660, 1.15));
    const sun = new THREE.DirectionalLight(0xfff0d0, 1.9); sun.position.set(0.6, 1, 0.35); S.add(sun);
    this.terrain = new Terrain(W, S);
    this.terrain.buildAll();
    this.buildBuildings();
    this.buildTrees();
    this.buildPads();
    this.buildWater();
    this.buildCore();
    this.buildParticles();
    this.buildPickups(msg.pickups || []);
    this.buildTanks(msg.tanks || []);
    this.consoles = (msg.consoles || []).map(c => this.buildConsole(c));
    if (msg.blocks) this.onBlk(msg.blocks);
    for (const p of msg.players) this.addPlayer(p);
    const sp = msg.you ? msg.you.spawn : [CX, 40, CZ];
    this.me = {
      pos: new THREE.Vector3(...sp), vel: v3(), yaw: 0, pitch: 0, grounded: false, air: 0, alive: true, hp: 100,
      anchor: null, grappleT: 0, rollT: 0, anim: null, prev: new THREE.Vector3(...sp), safe: new THREE.Vector3(...sp), cd: { fire: 0, block: 0, rocket: 0, nade: 0, cluster: 0, ability: 0, grapple: 0, move: 0, grenade: 0, shell: 0, dig: 0 }, cls: msg.players.find(p => p.id === this.myId)?.cls || 'shrink', passive: msg.players.find(p => p.id === this.myId)?.passive || 'none', chargeT: 0, size: 1, sizeUntil: 0, sizeMode: null,
      sec: msg.players.find(p => p.id === this.myId)?.sec || 'grapple', inv: { rockets: 0, grenades: 0, nades: 0, cluster: 0, armor: 0 }, tank: -1, gliding: false, biking: false, jetting: false, fuel: SEC.jetpack.fuel, haste: 0,
      ghost: false, kills: 0, deaths: 0, shield: false, bob: 0,
    };
    // face the center of the map
    this.me.yaw = Math.atan2(-(CX - sp[0]), -(CZ - sp[2]));
    if (!this.spectator && this.myId) {
      const col = msg.players.find(p => p.id === this.myId)?.color || '#fff';
      this.weapon = WEAPONS[msg.players.find(p => p.id === this.myId)?.weapon] ? msg.players.find(p => p.id === this.myId).weapon : 'blaster';
      this.myColor = col; this.myModel = msg.players.find(p => p.id === this.myId)?.model; this.buildViewModel(col);
      this.rig = new THREE.Group(); this.rigGear = this.makeGear(col); this.rig.add(this.rigGear.wing, this.rigGear.bike); this.scene.add(this.rig);
    }
    this.sendT = 0; this.t = 0; this.shake = 0; this.acc = 0; this.camY = null;
    this.running = true;
    this.lastT = performance.now();
    requestAnimationFrame(this.loop);
  }

  dispose() {
    this.running = false;
    const S = this.scene;
    for (let i = S.children.length - 1; i >= 0; i--) { const o = S.children[i]; if (o !== this.camera) S.remove(o); }
    for (let i = this.camera.children.length - 1; i >= 0; i--) this.camera.remove(this.camera.children[i]);
    this.props = null; this.blocks = null; this.blockMesh = null; this.ghostBox = null; this.grabs = []; this.beamPool = null; this.tkWant = false; this.tkSticky = false;
    this.marks = null;
    this.players.clear(); this.drones.clear(); this.rockets.clear(); this.fx = []; this.stack = new Map();
    for (const q of this.smoke?.values() || []) this.scene.remove(q.g); this.smoke?.clear(); for (const q of this.ice?.values() || []) this.scene.remove(q.mesh); this.ice?.clear(); for (const q of this.paint?.values() || []) this.scene.remove(q.mesh); this.paint?.clear(); document.body.classList.remove('insmoke');
    this.mineObjs = new Map(); this.under = false; this._fog = null; document.body.classList.remove('underwater');
    this.renderer.renderLists.dispose();
  }

  buildSky() {
    const geo = new THREE.IcosahedronGeometry(420, 2);
    const p = geo.attributes.position, col = [];
    const [t0, m0, h0] = this.world.theme.sky, top = new THREE.Color(t0), mid = new THREE.Color(m0), hor = new THREE.Color(h0), c = new THREE.Color();
    for (let i = 0; i < p.count; i += 3) {
      const y = (p.getY(i) + p.getY(i + 1) + p.getY(i + 2)) / 3 / 420;
      if (y > 0.25) c.lerpColors(mid, top, Math.min(1, (y - 0.25) / 0.6)); else c.lerpColors(hor, mid, Math.max(0, (y + 0.05) / 0.3));
      c.offsetHSL(0, 0, (Math.random() - 0.5) * 0.03);
      for (let k = 0; k < 3; k++) col.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.sky = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false }));
    this.scene.add(this.sky);
    const sunM = new THREE.Mesh(new THREE.IcosahedronGeometry(22, 0), new THREE.MeshBasicMaterial({ color: 0xfff3b0, fog: false }));
    sunM.position.set(0.6, 0.55, 0.35).normalize().multiplyScalar(380); this.sky.add(sunM);
    // clouds
    const cm = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, emissive: 0x777777 });
    const rnd = this.world.rng, parts = [];
    for (let i = 0; i < 16; i++) {
      const cx = rnd() * SX * 1.6 - SX * 0.3, cy = 72 + rnd() * 25, cz = rnd() * SZ * 1.6 - SZ * 0.3;
      for (let k = 0; k < 4; k++) {
        const b = new THREE.IcosahedronGeometry(4 + rnd() * 4, 0);
        b.scale(1, 0.55, 1); b.translate(cx + k * 5 - 8 + rnd() * 3, cy + rnd() * 2, cz + rnd() * 4);
        parts.push(b);
      }
    }
    const pos = [];
    for (const b of parts) { const a = b.attributes.position; for (let v = 0; v < a.count; v++) pos.push(a.getX(v), a.getY(v), a.getZ(v)); }
    const cg = new THREE.BufferGeometry(); cg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); cg.computeVertexNormals();
    this.clouds = new THREE.Mesh(cg, cm);
    this.scene.add(this.clouds);
  }

  buildWater() {
    const W = this.world; this.waterMesh = null;
    if (W.water === null) return;
    const g = new THREE.PlaneGeometry(SX * 3, SZ * 3, 24, 24); g.rotateX(-Math.PI / 2);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) p.setY(i, (Math.sin(p.getX(i) * 0.7) + Math.cos(p.getZ(i) * 0.9)) * 0.25);
    const ng = g.toNonIndexed(); ng.computeVertexNormals();
    this.waterMesh = new THREE.Mesh(ng, new THREE.MeshLambertMaterial({ color: 0x2f9fd0, transparent: true, opacity: 0.78, flatShading: true, side: THREE.DoubleSide }));
    this.waterMesh.position.set(CX, W.water, CZ);
    this.scene.add(this.waterMesh);
  }

  // adventure mode: objective markers sent by the server (beacons, cages, posts, gems, stones, rods, build zones)
  setMarkers(list) {
    this.marks ||= new Map();
    const seen = new Set();
    const lam = (c, e) => new THREE.MeshLambertMaterial({ color: c, emissive: e ?? 0x000000, flatShading: true });
    for (const m of list || []) {
      seen.add(m.id);
      let M = this.marks.get(m.id);
      if (!M) {
        const g = new THREE.Group(); g.position.set(...m.p); M = { g, k: m.k, spin: null, glow: null, lbl: null, lblText: null };
        const col = new THREE.Color(m.c || '#ffd166');
        if (m.k === 'beacon') {
          const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 60, 6, 1, true), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide }));
          beam.position.y = 30; g.add(beam);
          const ring = new THREE.Mesh(new THREE.RingGeometry((m.r || 5) - 0.5, m.r || 5, 24), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.6, side: THREE.DoubleSide, depthWrite: false }));
          ring.rotation.x = -Math.PI / 2; ring.position.y = 0.15; g.add(ring); M.spin = ring;
        } else if (m.k === 'cage') {
          const bar = lam(0x6b4f2a), top = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.2, 2.2), bar); top.position.y = 2.4; g.add(top);
          const bottom = top.clone(); bottom.position.y = 0.1; g.add(bottom);
          for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2, b = new THREE.Mesh(new THREE.BoxGeometry(0.12, 2.3, 0.12), bar); b.position.set(Math.cos(a) * 1, 1.25, Math.sin(a) * 1); g.add(b); }
          const prisoner = new THREE.Mesh(new THREE.ConeGeometry(0.45, 1.6, 5), lam(0xf4d35e)); prisoner.position.y = 1; g.add(prisoner); M.glow = prisoner;
          M.bars = g.children.slice(0, 14);
        } else if (m.k === 'post') {
          const post = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.45, 3, 6), lam(0x5c677d)); post.position.y = 1.5; g.add(post);
          const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), lam(0x334455, 0x000000)); gem.position.y = 3.4; g.add(gem); M.glow = gem; M.spin = gem;
        } else if (m.k === 'gem') {
          const gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.6, 0), lam(col, col.clone().multiplyScalar(0.5))); gem.position.y = 1.3; g.add(gem); M.spin = gem;
          const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 30, 5, 1, true), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.3, depthWrite: false })); beam.position.y = 15; g.add(beam);
        } else if (m.k === 'plate') {
          const plate = new THREE.Mesh(new THREE.CylinderGeometry(m.r || 1.8, (m.r || 1.8) + 0.2, 0.3, 8), lam(0x8d99ae)); plate.position.y = 0.15; g.add(plate); M.glow = plate;
          const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 25, 5, 1, true), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.3, depthWrite: false })); beam.position.y = 12.5; g.add(beam);
        } else if (m.k === 'rod') {
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.3, 9, 5), lam(0x8d99ae)); pole.position.y = 4.5; g.add(pole);
          const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(0.6, 0), lam(0x334455)); ball.position.y = 9.3; g.add(ball); M.glow = ball;
          const ring = new THREE.Mesh(new THREE.RingGeometry((m.r || 4) - 0.4, m.r || 4, 20), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false })); ring.rotation.x = -Math.PI / 2; ring.position.y = 0.15; g.add(ring);
        } else if (m.k === 'flag') {
          const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 10, 5), lam(0xdddddd)); pole.position.y = 5; g.add(pole);
          const cloth = new THREE.Mesh(new THREE.PlaneGeometry(3, 1.8), new THREE.MeshLambertMaterial({ color: 0xf4f1de, side: THREE.DoubleSide, flatShading: true })); cloth.position.set(1.5, 9, 0); g.add(cloth);
          const cross = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.2, 0.05), lam(0xc9a227)); cross.position.set(1.5, 9, 0.03); g.add(cross);
          const bar = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.2, 0.05), lam(0xc9a227)); bar.position.set(1.5, 9.2, 0.03); g.add(bar);
        } else if (m.k === 'zone') {
          const box = new THREE.Mesh(new THREE.BoxGeometry(m.w || 9, 3, m.d || 3), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.18, depthWrite: false }));
          box.position.y = 1.5; box.rotation.y = m.yaw || 0; g.add(box);
          const edge = new THREE.LineSegments(new THREE.EdgesGeometry(box.geometry), new THREE.LineBasicMaterial({ color: col })); edge.position.copy(box.position); edge.rotation.copy(box.rotation); g.add(edge);
        }
        this.scene.add(g); this.marks.set(m.id, M);
      }
      M.m = m;
      const txt = m.k === 'rod' ? `⚡ ${Math.round(m.pct || 0)}%` : m.label || '';
      if (txt !== M.lblText) {
        if (M.lbl) M.g.remove(M.lbl);
        M.lblText = txt; M.lbl = txt ? labelSprite(txt, m.done ? '#9f9' : '#ffd166') : null;
        if (M.lbl) { M.lbl.position.y = m.k === 'flag' ? 11 : m.k === 'rod' ? 11 : m.k === 'post' ? 4.6 : m.k === 'beacon' ? 4 : 3.2; M.g.add(M.lbl); }
      }
      // lit / done states
      if (m.k === 'post') M.glow.material.emissive.set(m.on ? 0x9bf6ff : 0x000000), M.glow.material.color.set(m.on ? 0x9bf6ff : 0x334455);
      if (m.k === 'plate') M.glow.material.color.set(m.on ? 0x06d6a0 : 0x8d99ae);
      if (m.k === 'rod') { const f = (m.pct || 0) / 100; M.glow.material.color.setRGB(0.2 + 0.1 * f, 0.27 + 0.6 * f, 0.33 + 0.67 * f); M.glow.material.emissive.setRGB(0, 0.3 * f, 0.5 * f); }
      if (m.k === 'cage' && m.done && M.bars) { for (const b of M.bars) b.visible = false; M.bars = null; }
    }
    for (const [id, M] of this.marks) if (!seen.has(id)) { this.scene.remove(M.g); this.marks.delete(id); }
  }

  // reactor core the team defends in Robot Siege
  buildCore() {
    this.core = null;
    const C = this.world.core; if (!C) return;
    const g = new THREE.Group();
    const dark = new THREE.MeshLambertMaterial({ color: 0x3d405b, flatShading: true });
    const base = new THREE.Mesh(new THREE.CylinderGeometry(4, 5, 1.2, 8), dark); base.position.y = 0.6; g.add(base);
    for (let i = 0; i < 4; i++) { const p = new THREE.Mesh(new THREE.BoxGeometry(0.6, 4, 0.6), dark); const a = i * Math.PI / 2 + 0.4; p.position.set(Math.cos(a) * 3.4, 2.6, Math.sin(a) * 3.4); g.add(p); }
    const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(2, 0), new THREE.MeshLambertMaterial({ color: 0x4dd8ff, emissive: 0x1b6f8f, flatShading: true }));
    crystal.scale.y = 1.6; g.add(crystal);
    g.position.set(...C); this.scene.add(g);
    this.core = { g, crystal, baseY: 4.6 };
    // lane markers: orange chevrons on the ground pointing toward the core, and a red gate where robots enter
    const W = this.world, chev = new THREE.ConeGeometry(0.9, 1.8, 3), cm = new THREE.MeshBasicMaterial({ color: 0xff8c42 });
    const gm = new THREE.MeshLambertMaterial({ color: 0x8d2b3b, emissive: 0x5a0f1c, flatShading: true });
    for (const L of W.lanes || []) {
      for (let i = 0; i + 1 < L.length; i++) {
        const [ax, az] = L[i], [bx, bz] = L[i + 1], len = Math.hypot(bx - ax, bz - az);
        for (let d = (i ? 0 : 10); d < len; d += 9) {
          const x = ax + (bx - ax) * d / len, z = az + (bz - az) * d / len;
          const m = new THREE.Mesh(chev, cm); m.rotation.x = -Math.PI / 2; m.rotation.z = Math.atan2(bx - ax, bz - az) + Math.PI;
          m.position.set(x, W.heightAt(x, z) + 0.12, z); m.scale.z = 0.05; this.scene.add(m);
        }
      }
      const [sx, sz] = L[0], gy = W.heightAt(sx, sz), dir = Math.atan2(L[1][0] - sx, L[1][1] - sz);
      const gate = new THREE.Group();
      for (const side of [-1, 1]) { const p = new THREE.Mesh(new THREE.BoxGeometry(1.2, 9, 1.2), gm); p.position.set(side * 5, 4.5, 0); gate.add(p); }
      const top = new THREE.Mesh(new THREE.BoxGeometry(11.2, 1.2, 1.2), gm); top.position.y = 9; gate.add(top);
      gate.position.set(sx, gy, sz); gate.rotation.y = dir; this.scene.add(gate);
    }
    crystal.position.y = 4.6;
  }

  makeRobot(type, tint) {
    const g = new THREE.Group(), body = new THREE.Group(); g.add(body);
    const lam = c => new THREE.MeshLambertMaterial({ color: c, flatShading: true });
    const eyeM = new THREE.MeshBasicMaterial({ color: 0xff2244 });
    const D = { g, body, target: v3(), fly: false, size: 1, cy: 1, type };
    if (type === 5) { // summoned minion: a stubby little bot in its owner's colour
      const col = tint || '#80ffdb';
      const torso = new THREE.Mesh(new THREE.IcosahedronGeometry(0.42, 0), lam(col)); torso.position.y = 0.75; body.add(torso);
      const eye = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.1, 0.06), new THREE.MeshBasicMaterial({ color: 0x80ffdb })); eye.position.set(0, 0.85, -0.38); body.add(eye);
      const horn = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.3, 4), lam(0x22223b)); horn.position.y = 1.25; body.add(horn);
      D.legs = [-0.16, 0.16].map(x => { const l = new THREE.Group(); const m = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.45, 0.14), lam(0x22223b)); m.position.y = -0.22; l.add(m); l.position.set(x, 0.45, 0); body.add(l); return l; });
      Object.assign(D, { size: 0.55, cy: 0.75 });
    } else if (type === 0) { // scout drone
      const b = new THREE.Mesh(new THREE.OctahedronGeometry(0.7, 0), lam(0x2b2d42));
      const eye = new THREE.Mesh(new THREE.IcosahedronGeometry(0.25, 0), eyeM); eye.position.z = 0.55;
      body.add(b, eye);
      D.ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.07, 3, 6), new THREE.MeshBasicMaterial({ color: 0xff5566 })); D.ring.rotation.x = Math.PI / 2; g.add(D.ring);
      Object.assign(D, { fly: true, size: 0.9, cy: 0 });
    } else {
      const S = { 1: 1, 2: 1.5, 3: 0.9, 4: 3 }[type], col = { 1: 0x6c757d, 2: 0x8d5a3b, 3: 0x3a3a3a, 4: 0x5b2a86 }[type];
      body.scale.setScalar(S);
      const torso = type === 3 ? new THREE.Mesh(new THREE.IcosahedronGeometry(0.6, 0), lam(col)) : new THREE.Mesh(new THREE.BoxGeometry(type === 2 || type === 4 ? 1.2 : 0.8, 0.8, 0.6), lam(col));
      torso.position.y = 1.25; body.add(torso);
      const head = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.35, 0.4), lam(0x22223b)); head.position.y = 1.85; body.add(head);
      const eye = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 0.05), eyeM); eye.position.set(0, 1.88, -0.21); body.add(eye);
      D.legs = [-0.22, 0.22].map(x => { const l = new THREE.Group(); const m = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.85, 0.2), lam(0x22223b)); m.position.y = -0.42; l.add(m); l.position.set(x, 0.85, 0); body.add(l); return l; });
      if (type === 1 || type === 4) { const gun = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.14, 0.8), lam(0x111111)); gun.position.set(0.5, 1.3, -0.35); body.add(gun); }
      if (type === 2 || type === 4) for (const x of [-0.75, 0.75]) { const fist = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.7, 0.35), lam(col)); fist.position.set(x, 1.05, 0); body.add(fist); }
      if (type === 3) { D.blink = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 0), new THREE.MeshBasicMaterial({ color: 0xff2244 })); D.blink.position.y = 1.85 + 0.3; body.add(D.blink); }
      Object.assign(D, { size: 0.65 * S + 0.2, cy: 1.2 * S });
    }
    // health bar
    D.barWrap = new THREE.Group(); D.barWrap.position.y = type === 0 ? 1.3 : type === 5 ? 1.6 : D.cy * 1.75 + 0.4; D.barWrap.visible = false;
    const back = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.16), new THREE.MeshBasicMaterial({ color: 0x220000, depthTest: false }));
    D.bar = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 0.16), new THREE.MeshBasicMaterial({ color: 0xff4455, depthTest: false }));
    D.bar.geometry.translate(0.7, 0, 0); D.bar.position.x = -0.7; D.bar.position.z = 0.01;
    D.barWrap.add(back, D.bar); D.barWrap.scale.setScalar(type === 4 ? 2.2 : 1); g.add(D.barWrap);
    return D;
  }

  buildBuildings() {
    this.bMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.bMeshes = this.world.buildings.map(() => null);
    this.world.buildings.forEach((_, i) => this.rebuildBuilding(i));
  }
  rebuildBuilding(bi) {
    const old = this.bMeshes[bi];
    if (old) { this.scene.remove(old); old.geometry.dispose(); }
    const pos = [], col = [];
    // each piece is drawn a few mm smaller (by a slightly different amount) so touching/overlapping
    // pieces never share an exact surface: no flickering z-fighting. Damaged pieces darken.
    const dark = new THREE.Color();
    this.world.panels.forEach((p, i) => {
      if (p.b !== bi || !p.alive) return;
      const e = 0.004 + (i % 7) * 0.003, hp = Math.max(0, Math.min(1, p.hp ?? 1));
      const c = hp < 1 ? dark.set(p.color).lerp(new THREE.Color(0x111111), (1 - hp) * 0.75).getHex() : p.color;
      addBox(pos, col, [p.min[0] + e, p.min[1] + e, p.min[2] + e], [p.max[0] - e, p.max[1] - e, p.max[2] - e], c, i);
    });
    if (!pos.length) { this.bMeshes[bi] = null; return; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, this.bMat); this.scene.add(m); this.bMeshes[bi] = m;
  }

  buildTrees() {
    const T = this.world.trees;
    const trunkG = new THREE.CylinderGeometry(0.25, 0.4, 1, 5); trunkG.translate(0, 0.5, 0);
    const pineG = new THREE.ConeGeometry(1, 1, 6); pineG.translate(0, 0.5, 0);
    const roundG = new THREE.IcosahedronGeometry(1, 0);
    const mat = new THREE.MeshLambertMaterial({ flatShading: true });
    this.trunks = new THREE.InstancedMesh(trunkG, mat, T.length);
    this.pines = new THREE.InstancedMesh(pineG, mat, T.length * 2);
    this.rounds = new THREE.InstancedMesh(roundG, mat, T.length);
    const m = new THREE.Matrix4(), c = new THREE.Color();
    let np = 0, nr = 0;
    T.forEach((t, i) => {
      m.makeScale(1, t.h * 0.45, 1).setPosition(t.x, t.y, t.z); this.trunks.setMatrixAt(i, m);
      this.trunks.setColorAt(i, c.setHex(0x7a5236));
      if (t.kind === 0) {
        t.inst = [np, np + 1, -1];
        for (let k = 0; k < 2; k++) {
          const s = (2.2 - k * 0.7) * (t.h / 6);
          m.makeScale(s, t.h * 0.45, s).setPosition(t.x, t.y + t.h * (0.35 + k * 0.28), t.z);
          this.pines.setMatrixAt(np, m); this.pines.setColorAt(np, this.world.map === 'frost' && k === 1 ? c.setHSL(0.6, 0.2, 0.9) : c.setHSL(this.world.theme.treeHue + (i % 5) * 0.015, 0.45, 0.3 + k * 0.06)); np++;
        }
      } else {
        t.inst = [-1, -1, nr];
        const s = t.h * 0.36;
        m.makeScale(s, s * 0.9, s).setPosition(t.x, t.y + t.h * 0.75, t.z);
        this.rounds.setMatrixAt(nr, m); this.rounds.setColorAt(nr, c.setHSL(0.18 + (i % 7) * 0.03, 0.55, 0.45)); nr++;
      }
    });
    this.pines.count = np; this.rounds.count = nr;
    for (const im of [this.trunks, this.pines, this.rounds]) this.scene.add(im);
  }
  killTree(i) {
    const t = this.world.trees[i], z = new THREE.Matrix4().makeScale(0, 0, 0);
    this.trunks.setMatrixAt(i, z); this.trunks.instanceMatrix.needsUpdate = true;
    if (t.inst[0] >= 0) { this.pines.setMatrixAt(t.inst[0], z); this.pines.setMatrixAt(t.inst[1], z); this.pines.instanceMatrix.needsUpdate = true; }
    if (t.inst[2] >= 0) { this.rounds.setMatrixAt(t.inst[2], z); this.rounds.instanceMatrix.needsUpdate = true; }
    for (let k = 0; k < 10; k++) this.particle(tmp.set(t.x, t.y + 1 + Math.random() * t.h, t.z), k < 3 ? 0x7a5236 : 0x3f7d45, 8);
  }

  buildPads() {
    const g = new THREE.CylinderGeometry(1.1, 1.3, 0.3, 8);
    const ring = new THREE.TorusGeometry(0.9, 0.08, 3, 8); ring.rotateX(Math.PI / 2);
    this.padRings = [];
    for (const p of this.world.pads) {
      const m = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x00f5d4, emissive: 0x00a090, flatShading: true }));
      m.position.set(p.x, p.y + 0.1, p.z); this.scene.add(m);
      const r = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: 0xb8fff4, transparent: true, opacity: 0.8 }));
      r.position.set(p.x, p.y + 0.4, p.z); this.scene.add(r); this.padRings.push(r);
    }
  }

  buildCrystals() {
    const W = this.world, rnd = W.rng;
    const base = new THREE.OctahedronGeometry(0.6, 0); base.scale(0.6, 1.8, 0.6);
    const colors = [0x00f5d4, 0xf15bb5, 0x9b5de5, 0xfee440].map(c => new THREE.Color(c));
    const pos = [], col = [];
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), sc = v3(), p = v3();
    let placed = 0;
    for (let i = 0; i < 900 && placed < 70; i++) {
      const x = 8 + rnd() * (SX - 16), z = 8 + rnd() * (SZ - 16);
      const h = W.heightAt(x, z);
      for (let y = h - 4; y > 4; y -= 0.5) {
        if (W.sample(x, y, z) <= 0 && W.sample(x, y - 0.6, z) > 0) {
          const c = colors[placed % 4];
          for (let k = 0; k < 3; k++) {
            q.setFromEuler(e.set((rnd() - 0.5) * 0.8, rnd() * 3, (rnd() - 0.5) * 0.8));
            m.compose(p.set(x + (rnd() - 0.5) * 0.8, y - 0.2, z + (rnd() - 0.5) * 0.8), q, sc.setScalar(0.6 + rnd() * 0.8));
            const g = base.clone().applyMatrix4(m), a = g.attributes.position;
            for (let v = 0; v < a.count; v++) { pos.push(a.getX(v), a.getY(v), a.getZ(v)); col.push(c.r, c.g, c.b); }
          }
          placed++;
          break;
        }
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    this.scene.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true })));
  }

  buildConsole(c) {
    const grp = new THREE.Group();
    const mine = c.owner === this.myId;
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.2, 1.1, 6), new THREE.MeshLambertMaterial({ color: 0x3d405b, flatShading: true }));
    base.position.y = 0.55; grp.add(base);
    const screen = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.9, 0.12), new THREE.MeshBasicMaterial({ color: mine ? 0x06d6a0 : 0x555577 }));
    screen.position.set(0, 1.5, 0); screen.rotation.x = -0.5; grp.add(screen);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.5, 0.1, 3, 6), new THREE.MeshBasicMaterial({ color: mine ? 0xffd166 : 0x9b5de5 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.05; grp.add(ring);
    const lbl = labelSprite(mine ? 'YOUR TERMINAL' : `${c.name}'s terminal`, mine ? '#ffd166' : '#ddd');
    let beamMesh = null;
    lbl.position.y = 2.6; grp.add(lbl);
    if (mine) {
      const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 110, 6, 1, true), new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.28, depthWrite: false, fog: false }));
      beam.position.y = 55; grp.add(beam); beamMesh = beam;
    }
    grp.position.set(...c.pos);
    this.scene.add(grp);
    return { ...c, grp, screen, mine, beam: beamMesh, solved: false };
  }

  buildParticles() {
    const pool = (N, geo, mat, grow) => {
      const mesh = new THREE.InstancedMesh(geo, mat, N);
      mesh.frustumCulled = false;
      const m = new THREE.Matrix4().makeScale(0, 0, 0), c = new THREE.Color(1, 1, 1);
      for (let i = 0; i < N; i++) { mesh.setMatrixAt(i, m); mesh.setColorAt(i, c); }
      this.scene.add(mesh);
      return { mesh, grow, next: 0, parts: Array.from({ length: N }, () => ({ life: 0, p: v3(), v: v3(), s: 1, r: 0 })) };
    };
    this.pPool = pool(500, new THREE.TetrahedronGeometry(0.22, 0), new THREE.MeshLambertMaterial({ flatShading: true }), false);
    // flames: see-through, glowing (additive), and they swell as they fly
    this.fPool = pool(260, new THREE.IcosahedronGeometry(0.22, 0), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.2, depthWrite: false }), true);
  }
  particle(pos, color, speed = 6, life = 1.2, scale = 1, vel = null, grav = 16, pool = this.pPool) {
    const i = pool.next; pool.next = (pool.next + 1) % pool.parts.length;
    const P = pool.parts[i];
    P.life = life * (0.6 + Math.random() * 0.6); P.max = P.life; P.s = scale * (0.6 + Math.random() * 1.2);
    P.p.copy(pos); P.v.set((Math.random() - 0.5) * speed, Math.random() * speed * 0.9, (Math.random() - 0.5) * speed); P.g = grav;
    if (vel) P.v.add(vel);
    P.r = Math.random() * 6;
    pool.mesh.setColorAt(i, (this._pc || (this._pc = new THREE.Color())).set(color));
    pool.mesh.instanceColor.needsUpdate = true;
  }
  flame(pos, color, speed, life, scale, vel, grav) { this.particle(pos, color, speed, life, scale, vel, grav, this.fPool); }
  updateParticles(dt) {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = v3();
    for (const pool of [this.pPool, this.fPool]) {
      let any = false;
      pool.parts.forEach((P, i) => {
        if (P.life <= 0) return;
        any = true;
        P.life -= dt; P.v.y -= (P.g ?? 16) * dt; P.p.addScaledVector(P.v, dt);
        if (this.world.sample(P.p.x, P.p.y, P.p.z) > 0) { P.v.multiplyScalar(-0.3); P.p.addScaledVector(P.v, dt * 2); }
        const f = Math.max(0, P.life / P.max);
        const k = (pool.grow ? (0.5 + 1.6 * (1 - f)) * Math.min(1, f * 4) : f) * P.s;
        P.r += dt * 5;
        q.setFromEuler(e.set(P.r, P.r * 0.7, 0));
        m.compose(P.p, q, s.set(k, k, k));
        pool.mesh.setMatrixAt(i, m);
      });
      if (any) pool.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  buildViewModel(color) {
    const g = new THREE.Group(), w = this.weapon || 'blaster';
    const mat = new THREE.MeshLambertMaterial({ color, flatShading: true });
    const dark = new THREE.MeshLambertMaterial({ color: 0x2b2d42, flatShading: true });
    const box = (sx, sy, sz, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), m); o.position.set(x, y, z); g.add(o); return o; };
    const tube = (r0, r1, len, m, x, y, z) => { const o = new THREE.Mesh(new THREE.CylinderGeometry(r0, r1, len, 6), m); o.rotation.x = Math.PI / 2; o.position.set(x, y, z); g.add(o); return o; };
    let muzzleZ = -0.56, spin = null;
    box(0.08, 0.16, 0.09, dark, 0, -0.12, 0.1).rotation.x = 0.3; // grip
    if (w === 'blaster') { box(0.12, 0.14, 0.42, mat, 0, 0, 0); tube(0.035, 0.05, 0.4, dark, 0, 0.03, -0.32); }
    if (w === 'shotgun') { box(0.14, 0.13, 0.5, mat, 0, 0, 0); tube(0.04, 0.04, 0.55, dark, -0.03, 0.03, -0.45); tube(0.04, 0.04, 0.55, dark, 0.03, 0.03, -0.45); box(0.12, 0.07, 0.18, dark, 0, -0.05, -0.32); muzzleZ = -0.75; }
    if (w === 'minigun') { box(0.18, 0.18, 0.4, mat, 0, 0, 0); spin = new THREE.Group(); spin.position.set(0, 0.02, -0.4); for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2; const t = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.5, 4), dark); t.rotation.x = Math.PI / 2; t.position.set(Math.cos(a) * 0.06, Math.sin(a) * 0.06, 0); spin.add(t); } g.add(spin); muzzleZ = -0.68; }
    if (w === 'sniper') { box(0.1, 0.12, 0.55, mat, 0, 0, 0.02); tube(0.025, 0.03, 0.75, dark, 0, 0.02, -0.6); tube(0.045, 0.045, 0.28, dark, 0, 0.12, -0.05); muzzleZ = -0.98; }
    if (w === 'flamer') { box(0.13, 0.13, 0.36, mat, 0, 0, 0); tube(0.05, 0.08, 0.35, dark, 0, 0.02, -0.33); const tank = tube(0.07, 0.07, 0.3, new THREE.MeshLambertMaterial({ color: 0xef476f, flatShading: true }), 0, -0.1, 0.02); tank.rotation.x = 0; muzzleZ = -0.52; }
    if (w === 'sword') { // grip low, long blade up and forward
      box(0.06, 0.06, 0.2, dark, 0, -0.02, 0.06); box(0.26, 0.05, 0.05, new THREE.MeshLambertMaterial({ color: 0xffd166, flatShading: true }), 0, 0, -0.05);
      const blade = box(0.07, 0.025, 1.3, new THREE.MeshLambertMaterial({ color: 0xe0fbfc, emissive: 0x334455, flatShading: true }), 0, 0, -0.72);
      muzzleZ = -1.3; g.userData.sword = true;
    }
    if (w === 'grav') { box(0.14, 0.15, 0.4, new THREE.MeshLambertMaterial({ color: 0x3c096c, flatShading: true }), 0, 0, 0);
      for (let k = 0; k < 3; k++) { const r = new THREE.Mesh(new THREE.TorusGeometry(0.09, 0.018, 4, 8), new THREE.MeshBasicMaterial({ color: 0xc77dff })); r.position.set(0, 0.02, -0.25 - k * 0.1); g.add(r); }
      muzzleZ = -0.55; }
    if (w === 'zapper') { box(0.13, 0.14, 0.36, new THREE.MeshLambertMaterial({ color: 0x1d3557, flatShading: true }), 0, 0, 0);
      for (let k = 0; k < 3; k++) { const c = new THREE.Mesh(new THREE.TorusGeometry(0.07 - k * 0.012, 0.016, 4, 8), new THREE.MeshBasicMaterial({ color: 0x9bf6ff })); c.position.set(0, 0.02, -0.22 - k * 0.09); g.add(c); }
      tube(0.015, 0.015, 0.3, new THREE.MeshBasicMaterial({ color: 0xffffff }), 0, 0.02, -0.3); muzzleZ = -0.5; }
    if (w === 'summoner') { box(0.16, 0.16, 0.34, new THREE.MeshLambertMaterial({ color: 0x2d6a4f, flatShading: true }), 0, 0, 0);
      tube(0.05, 0.11, 0.28, mat, 0, 0.02, -0.3); const orb = new THREE.Mesh(new THREE.IcosahedronGeometry(0.08, 0), new THREE.MeshBasicMaterial({ color: 0x80ffdb })); orb.position.set(0, 0.14, -0.05); g.add(orb); muzzleZ = -0.48; }
    if (w === 'bouncer') { box(0.13, 0.13, 0.4, mat, 0, 0, 0); tube(0.035, 0.035, 0.42, dark, 0, 0.03, -0.35); const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(0.06, 0), new THREE.MeshBasicMaterial({ color: 0xf15bb5 })); ball.position.set(0, 0.12, -0.05); g.add(ball); muzzleZ = -0.58; }
    if (w === 'freezer') { box(0.13, 0.13, 0.36, mat, 0, 0, 0); tube(0.05, 0.07, 0.35, dark, 0, 0.02, -0.33); tube(0.07, 0.07, 0.3, new THREE.MeshLambertMaterial({ color: 0x8ecae6, flatShading: true }), 0, -0.1, 0.02); muzzleZ = -0.52; }
    if (w === 'smoke') { box(0.15, 0.14, 0.32, mat, 0, 0, 0); tube(0.07, 0.06, 0.32, dark, 0, 0.02, -0.3); const c = tube(0.08, 0.08, 0.2, new THREE.MeshLambertMaterial({ color: 0x6c757d, flatShading: true }), 0, 0.16, 0.02); c.rotation.x = 0; muzzleZ = -0.48; }
    if (w === 'paint') { box(0.14, 0.12, 0.34, mat, 0, 0, 0); tube(0.05, 0.035, 0.3, dark, 0, 0.02, -0.3); const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.09, 0.16, 6), new THREE.MeshLambertMaterial({ color, flatShading: true })); pot.position.set(0, 0.15, 0.02); g.add(pot); muzzleZ = -0.48; }
    if (w === 'heal') { box(0.12, 0.14, 0.38, new THREE.MeshLambertMaterial({ color: 0xf4f1de, flatShading: true }), 0, 0, 0); tube(0.04, 0.06, 0.32, mat, 0, 0.03, -0.32); box(0.1, 0.03, 0.03, new THREE.MeshBasicMaterial({ color: 0x4dff91 }), 0, 0.09, 0); box(0.03, 0.03, 0.1, new THREE.MeshBasicMaterial({ color: 0x4dff91 }), 0, 0.09, 0); muzzleZ = -0.5; }
    const muzzle = new THREE.Mesh(new THREE.IcosahedronGeometry(0.09, 0), new THREE.MeshBasicMaterial({ color: new THREE.Color(WEAPONS[w].color) }));
    muzzle.position.set(0, 0.03, muzzleZ); muzzle.visible = false; g.add(muzzle);
    g.position.set(0.25, -0.24, -0.45); g.scale.setScalar(0.45);
    this.vm = { g, muzzle, kick: 0, spin };
    this.camera.add(g);
  }

  buildPickups(list) {
    this.pickups = [];
    this.puGeos = { rockets: new THREE.ConeGeometry(0.35, 0.9, 5), grenades: new THREE.CylinderGeometry(0.42, 0.5, 0.22, 8), nades: new THREE.IcosahedronGeometry(0.42, 0), cluster: new THREE.ConeGeometry(0.42, 0.95, 6), armor: new THREE.OctahedronGeometry(0.52, 0), health: new THREE.BoxGeometry(0.62, 0.62, 0.62), haste: new THREE.TetrahedronGeometry(0.6, 0) };
    this.world.powerSpots.forEach(sp => {
      const g = new THREE.Group(); g.position.set(sp.x, sp.y, sp.z);
      const mesh = new THREE.Mesh(this.puGeos.rockets, new THREE.MeshLambertMaterial({ flatShading: true, emissive: 0x333333 }));
      g.add(mesh); g.visible = false; this.scene.add(g);
      this.pickups.push({ g, mesh, sp, active: false, type: null, label: null, tryT: 0 });
    });
    for (const pu of list) this.setPickup(pu.i, pu.active, pu.type);
  }
  setPickup(i, active, type) {
    const P = this.pickups?.[i]; if (!P) return;
    P.active = active; P.g.visible = active;
    if (type && type !== P.type) {
      P.type = type;
      const [col, icon] = PICKUP_STYLE[type];
      P.mesh.geometry = this.puGeos[type]; P.mesh.material.color.setHex(col);
      if (P.label) P.g.remove(P.label);
      P.label = null;
    }
  }
  onPickup(m) {
    const P = this.pickups?.[m.i]; if (!P) return;
    if (!m.active && P.active) for (let k = 0; k < 10; k++) this.particle(tmp.set(P.sp.x, P.sp.y, P.sp.z), PICKUP_STYLE[P.type]?.[0] || 0xffffff, 5, 0.7);
    this.setPickup(m.i, m.active, m.type);
    if (!m.active && m.by === this.myId) sfx.pad();
  }

  makeTankMesh() {
    const g = new THREE.Group();
    const olive = new THREE.MeshLambertMaterial({ color: 0x6b8f3a, flatShading: true });
    const dark = new THREE.MeshLambertMaterial({ color: 0x2b2d42, flatShading: true });
    const hull = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.9, 3.4), olive); hull.position.y = 0.75; g.add(hull);
    for (const sx of [-1.3, 1.3]) { const tr = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.8, 3.7), dark); tr.position.set(sx, 0.4, 0); g.add(tr); }
    const turret = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 1.0, 0.7, 6), olive); turret.position.y = 1.55; g.add(turret);
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.16, 2.2, 6), dark); barrel.rotation.x = Math.PI / 2; barrel.position.set(0, 1.6, -1.6); g.add(barrel);
    return g;
  }
  makeHeliMesh() { // a chunky little low-poly chopper: open cockpit, tail boom, skids, two rotors
    const g = new THREE.Group(), body = new THREE.MeshLambertMaterial({ color: 0xe76f51, flatShading: true }), dark = new THREE.MeshLambertMaterial({ color: 0x264653, flatShading: true });
    const cab = new THREE.Mesh(new THREE.IcosahedronGeometry(1.2, 0), body); cab.scale.set(1, 0.7, 1.4); cab.position.y = 1.2; g.add(cab);
    const glass = new THREE.Mesh(new THREE.IcosahedronGeometry(0.75, 0), new THREE.MeshLambertMaterial({ color: 0x9bf6ff, flatShading: true, transparent: true, opacity: 0.45 })); glass.scale.set(1, 0.8, 1); glass.position.set(0, 1.55, -0.95); g.add(glass);
    const boom = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.3, 3.2, 5), body); boom.rotation.x = Math.PI / 2; boom.position.set(0, 1.35, 2.6); g.add(boom);
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.8, 0.5), dark); fin.position.set(0, 1.75, 4.1); g.add(fin);
    for (const x of [-0.75, 0.75]) { const sk = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.1, 2.6), dark); sk.position.set(x, 0.08, 0); g.add(sk); for (const z of [-0.6, 0.6]) { const st = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.5, 0.08), dark); st.position.set(x, 0.35, z); g.add(st); } }
    const rotor = new THREE.Group(); rotor.position.y = 2.25; g.add(rotor);
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.45, 5), dark); mast.position.y = -0.2; rotor.add(mast);
    for (const a of [0, Math.PI / 2]) { const bl = new THREE.Mesh(new THREE.BoxGeometry(6, 0.05, 0.28), dark); bl.rotation.y = a; rotor.add(bl); }
    const tail = new THREE.Group(); tail.position.set(0.12, 1.8, 4.1); g.add(tail);
    const tb = new THREE.Mesh(new THREE.BoxGeometry(0.04, 1.1, 0.14), dark); tail.add(tb);
    // the cockpit frame you see from the pilot's seat (only drawn for the pilot): wide enough to reach the
    // edges of a landscape phone screen: dashboard, windscreen pillars, roof bar, door posts and sills
    const cockpit = new THREE.Group(); cockpit.visible = false; g.add(cockpit);
    const frame = new THREE.MeshLambertMaterial({ color: 0x1d2d35, flatShading: true }), dash = new THREE.MeshLambertMaterial({ color: 0x3a3a3a, flatShading: true });
    const strut = (a, b, w = 0.09) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), m = new THREE.Mesh(new THREE.BoxGeometry(w, w, A.distanceTo(B)), frame); m.position.copy(A).add(B).multiplyScalar(0.5); m.lookAt(B.clone().add(g.position)); m.lookAt(B); cockpit.add(m); };
    const panel = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.18, 0.55), dash); panel.position.set(0, 0.95, -1.2); panel.rotation.x = -0.2; cockpit.add(panel);
    for (const [cx, col] of [[-0.45, 0x06d6a0], [0, 0xffd166], [0.45, 0xef476f]]) { const gauge = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.03, 6), new THREE.MeshBasicMaterial({ color: col })); gauge.position.set(cx, 1.06, -1.12); gauge.rotation.x = -0.2 + Math.PI / 2; cockpit.add(gauge); }
    strut([-1.35, 1.06, -1.45], [1.35, 1.06, -1.45]); // bottom of the windscreen
    strut([-0.9, 2.05, -0.95], [0.9, 2.05, -0.95]); // roof bar over the windscreen
    for (const sx of [-1, 1]) {
      strut([sx * 1.35, 1.04, -1.45], [sx * 0.9, 2.05, -0.95], 0.12); // windscreen pillar
      strut([sx * 1.25, 0.8, -0.15], [sx * 1.0, 2.05, -0.3], 0.12); // door post beside you
      strut([sx * 1.35, 1.0, -1.45], [sx * 1.25, 0.9, 0.7], 0.14); // door sill
      strut([sx * 0.9, 2.05, -0.95], [sx * 1.0, 2.05, 0.6]); // roof rail
    }
    cockpit.traverse(o => { o.userData.noFade = true; }); // the frame stays solid while the hull goes see-through
    g.userData.cockpit = cockpit;
    g.userData.rotor = rotor; g.userData.tail = tail;
    return g;
  }
  buildTanks(list) {
    this.tanks = (this.world.vehicleSpots || this.world.tankSpots).map((sp, i) => {
      const g = sp.heli ? this.makeHeliMesh() : this.makeTankMesh(); g.position.set(sp.x, sp.y, sp.z); g.rotation.y = sp.yaw; this.scene.add(g);
      return { i, g, heli: !!sp.heli, target: v3(sp.x, sp.y, sp.z), yaw: sp.yaw, driver: null, hp: sp.heli ? 110 : 150, alive: true };
    });
    this.setTanks(list);
  }
  setTanks(tk, list) {
    if (Array.isArray(tk)) { list = tk; tk = this.lastTick ?? 0; } // the 'tanks' event has no tick
    for (const k of list) {
      const T = this.tanks?.[k.i]; if (!T) continue;
      const wasAlive = T.alive;
      T.target.set(...k.p); T.yaw = k.yaw; T.driver = k.driver; T.hp = k.hp; T.alive = k.alive;
      (T.track || (T.track = new Track())).push(tk, ...k.p, k.yaw);
      if (!wasAlive && k.alive) { T.g.position.copy(T.target); T.track.reset(...k.p, k.yaw, tk); }
    }
  }
  nearTank() {
    const me = this.me;
    if (!this.tanks || !me?.alive || me.ghost) return null;
    if (me.tank >= 0) return { exit: true };
    for (const T of this.tanks) if (T.alive && !T.driver && Math.hypot(T.g.position.x - me.pos.x, T.g.position.z - me.pos.z) < 4.5 && Math.abs(T.g.position.y - me.pos.y) < 3) return T;
    return null;
  }
  setTank(i) {
    const me = this.me, was = me.tank;
    me.tank = i;
    if (i >= 0 && was < 0) { me.anchor = null; me.gliding = me.biking = me.stilts = false; this.teleport(this.tanks[i].g.position.clone().setY(this.tanks[i].g.position.y + 0.3)); me.yaw = this.tanks[i].yaw; }
    if (i < 0 && was >= 0) { me.pos.y += 2.4; me.prev.copy(me.pos); me.vel.set(0, 4, 0); }
  }

  makeGear(color) {
    const dark = new THREE.MeshLambertMaterial({ color: 0x22223b, flatShading: true });
    const wg = new THREE.BufferGeometry();
    const N = [0, 0, -1.6], L = [-2.3, 0, 1.0], Rr = [2.3, 0, 1.0], K = [0, 0.35, 0.7];
    wg.setAttribute('position', new THREE.Float32BufferAttribute([...N, ...L, ...K, ...N, ...K, ...Rr], 3)); wg.computeVertexNormals();
    const wing = new THREE.Mesh(wg, new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide, flatShading: true }));
    wing.position.y = 2.35; wing.visible = false;
    const pack = new THREE.Group();
    const flame = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.7, 5), new THREE.MeshBasicMaterial({ color: 0xffa62b })); flame.rotation.x = Math.PI; flame.position.set(0, 0.5, 0.36); pack.add(flame);
    pack.visible = false; flame.visible = false;
    const bike = new THREE.Group();
    const wheelG = new THREE.TorusGeometry(0.42, 0.07, 3, 8); wheelG.rotateY(Math.PI / 2);
    for (const z of [-0.75, 0.75]) { const w = new THREE.Mesh(wheelG, dark); w.position.set(0, 0.42, z); bike.add(w); }
    const frame = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 1.5), new THREE.MeshLambertMaterial({ color, flatShading: true })); frame.position.y = 0.8; bike.add(frame);
    const bar = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.06, 0.06), dark); bar.position.set(0, 1.15, -0.65); bike.add(bar);
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.4, 0.06), dark); post.position.set(0, 0.95, -0.65); bike.add(post);
    bike.visible = false;
    const stilts = new THREE.Group();
    for (const x of [-0.18, 0.18]) { const geo = new THREE.BoxGeometry(0.09, 1, 0.09); geo.translate(0, 0.5, 0); const s = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0xc8a26b, flatShading: true })); s.position.set(x, -0.05, 0); stilts.add(s); }
    stilts.visible = false;
    const rotor = new THREE.Group(); // helicopter: a mast and two long blades above the head
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.04, 0.5, 5), dark); mast.position.y = 0.25; rotor.add(mast);
    for (const a of [0, Math.PI / 2]) { const bl = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.04, 0.16), new THREE.MeshLambertMaterial({ color, flatShading: true })); bl.position.y = 0.5; bl.rotation.y = a; rotor.add(bl); }
    rotor.position.y = 2.0; rotor.visible = false;
    return { wing, pack, flame, bike, stilts, rotor };
  }

  // Player models: all ~1.75 m tall, facing -z, pivot (inner) at the body's centre for flips and rolls.
  // Each returns the same parts so animation, hit boxes and effects work for every model.
  makeAvatar(color, model = 'bot') {
    const g = new THREE.Group();
    const inner = new THREE.Group(); inner.position.y = 0.9; g.add(inner);
    const L = c => new THREE.MeshLambertMaterial({ color: c, flatShading: true });
    const mat = L(color), dark = L(0x22223b), light = L(new THREE.Color(color).lerp(new THREE.Color(0xffffff), 0.45)), deep = L(new THREE.Color(color).multiplyScalar(0.55));
    const glow = c => new THREE.MeshBasicMaterial({ color: c });
    const add = (geo, m, x, y, z, parent = inner) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y - (parent === inner ? 0.9 : 0), z); parent.add(o); return o; };
    const box = (w, h, d) => new THREE.BoxGeometry(w, h, d), cyl = (a, b, h, n = 6) => new THREE.CylinderGeometry(a, b, h, n), ico = (r, d = 0) => new THREE.IcosahedronGeometry(r, d), cone = (r, h, n = 5) => new THREE.ConeGeometry(r, h, n);
    // limbs hang from a pivot so they can swing
    const limb = (geo, m, x, y, z, len) => { const piv = new THREE.Group(); piv.position.set(x, y - 0.9, z); inner.add(piv); const o = new THREE.Mesh(geo, m); o.position.y = -len / 2; piv.add(o); piv.userData.len = len; return piv; };
    let head, legL, legR, armL, armR, headY = 1.5;
    if (model === 'knight') { // armoured knight: barrel chest, bucket helm with a plume, pauldrons
      add(cyl(0.34, 0.4, 0.8, 8), light, 0, 0.82, 0); add(cyl(0.4, 0.3, 0.22, 8), mat, 0, 0.42, 0);
      add(box(0.62, 0.08, 0.36), mat, 0, 0.62, 0);
      head = add(cyl(0.26, 0.28, 0.42, 8), light, 0, 1.46, 0);
      add(box(0.38, 0.05, 0.05), dark, 0, 1.48, -0.27); add(box(0.05, 0.22, 0.05), dark, 0, 1.44, -0.27);
      add(cone(0.1, 0.55, 5), mat, 0, 1.9, 0.05).rotation.x = 0.5;
      for (const s of [-1, 1]) add(ico(0.17), mat, s * 0.38, 1.17, 0).scale.set(1, 0.7, 1);
      armL = limb(box(0.15, 0.55, 0.15), light, -0.42, 1.15, 0, 0.55); armR = limb(box(0.15, 0.55, 0.15), light, 0.42, 1.15, 0, 0.55);
      legL = limb(box(0.18, 0.42, 0.2), dark, -0.15, 0.42, 0, 0.42); legR = limb(box(0.18, 0.42, 0.2), dark, 0.15, 0.42, 0, 0.42);
    } else if (model === 'alien') { // big-headed alien: slim body, huge eyes, antennae
      add(cone(0.3, 0.85, 6), mat, 0, 0.82, 0).rotation.x = Math.PI;
      head = add(ico(0.42, 1), light, 0, 1.45, 0); head.scale.set(1, 0.85, 1); headY = 1.45;
      for (const s of [-1, 1]) { add(ico(0.12), glow(0x111111), s * 0.17, 1.47, -0.33).scale.set(1, 1.4, 0.5); const an = add(cyl(0.02, 0.02, 0.35, 4), dark, s * 0.14, 1.9, 0); an.rotation.z = -s * 0.35; add(ico(0.06), glow(0x80ffdb), s * 0.21, 2.06, 0); }
      armL = limb(cyl(0.05, 0.06, 0.6, 5), mat, -0.3, 1.1, 0, 0.6); armR = limb(cyl(0.05, 0.06, 0.6, 5), mat, 0.3, 1.1, 0, 0.6);
      legL = limb(cyl(0.06, 0.07, 0.45, 5), deep, -0.12, 0.45, 0, 0.45); legR = limb(cyl(0.06, 0.07, 0.45, 5), deep, 0.12, 0.45, 0, 0.45);
    } else if (model === 'bear') { // round bear: belly patch, ears, snout
      add(ico(0.48, 1), mat, 0, 0.85, 0).scale.set(1, 1.1, 0.9); add(ico(0.32), light, 0, 0.8, -0.24).scale.set(1, 1.2, 0.5);
      head = add(ico(0.33, 1), mat, 0, 1.47, 0);
      add(ico(0.14), light, 0, 1.42, -0.29).scale.set(1, 0.8, 0.8); add(ico(0.05), glow(0x111111), 0, 1.47, -0.4);
      for (const s of [-1, 1]) { add(ico(0.11), mat, s * 0.22, 1.74, 0); add(ico(0.045), glow(0x111111), s * 0.12, 1.55, -0.28); }
      armL = limb(cyl(0.1, 0.12, 0.5, 6), mat, -0.46, 1.1, 0, 0.5); armR = limb(cyl(0.1, 0.12, 0.5, 6), mat, 0.46, 1.1, 0, 0.5);
      legL = limb(cyl(0.12, 0.13, 0.38, 6), deep, -0.2, 0.38, 0, 0.38); legR = limb(cyl(0.12, 0.13, 0.38, 6), deep, 0.2, 0.38, 0, 0.38);
    } else if (model === 'ninja') { // slim ninja: wrapped head, eye slit, scarf tails, belt
      add(cyl(0.26, 0.32, 0.8, 6), dark, 0, 0.85, 0); add(box(0.6, 0.08, 0.4), mat, 0, 0.55, 0);
      head = add(ico(0.28, 1), dark, 0, 1.5, 0);
      add(box(0.34, 0.07, 0.1), light, 0, 1.53, -0.24); add(box(0.6, 0.06, 0.5), mat, 0, 1.62, 0.02);
      for (const s of [-1, 1]) { const t = add(box(0.05, 0.45, 0.04), mat, s * 0.08, 1.38, 0.33); t.rotation.x = 0.6; }
      armL = limb(box(0.11, 0.6, 0.11), dark, -0.34, 1.15, 0, 0.6); armR = limb(box(0.11, 0.6, 0.11), dark, 0.34, 1.15, 0, 0.6);
      legL = limb(box(0.13, 0.45, 0.13), dark, -0.13, 0.45, 0, 0.45); legR = limb(box(0.13, 0.45, 0.13), dark, 0.13, 0.45, 0, 0.45);
    } else if (model === 'blob') { // wobbly slime: one big drop with a face; stubby feet
      add(ico(0.55, 1), new THREE.MeshLambertMaterial({ color, flatShading: true, transparent: true, opacity: 0.85 }), 0, 0.85, 0).scale.set(1, 1.25, 1);
      head = add(ico(0.3, 1), mat, 0, 1.45, 0); headY = 1.45;
      for (const s of [-1, 1]) { add(ico(0.1), glow(0xffffff), s * 0.16, 1.2, -0.48); add(ico(0.05), glow(0x111111), s * 0.16, 1.2, -0.56); }
      add(box(0.2, 0.04, 0.04), dark, 0, 1.0, -0.53);
      armL = limb(ico(0.12), mat, -0.55, 0.95, 0, 0.12); armR = limb(ico(0.12), mat, 0.55, 0.95, 0, 0.12);
      legL = limb(ico(0.15), deep, -0.2, 0.2, 0, 0.15); legR = limb(ico(0.15), deep, 0.2, 0.2, 0, 0.15);
    } else { // bot: chunky robot with a visor, shoulder plates and an antenna
      add(cyl(0.32, 0.42, 0.75, 6), mat, 0, 0.88, 0); add(box(0.5, 0.18, 0.34), deep, 0, 0.45, 0);
      add(box(0.3, 0.22, 0.06), light, 0, 0.95, -0.35);
      head = add(box(0.46, 0.4, 0.42), mat, 0, 1.5, 0);
      add(box(0.4, 0.12, 0.05), glow(0x9bf6ff), 0, 1.53, -0.22);
      add(cyl(0.02, 0.02, 0.25, 4), dark, 0.12, 1.82, 0); add(ico(0.05), glow(0xef476f), 0.12, 1.96, 0);
      for (const s of [-1, 1]) add(box(0.22, 0.12, 0.3), deep, s * 0.42, 1.22, 0);
      armL = limb(box(0.13, 0.55, 0.13), dark, -0.42, 1.16, 0, 0.55); armR = limb(box(0.13, 0.55, 0.13), dark, 0.42, 1.16, 0, 0.55);
      legL = limb(box(0.17, 0.42, 0.17), dark, -0.15, 0.42, 0, 0.42); legR = limb(box(0.17, 0.42, 0.17), dark, 0.15, 0.42, 0, 0.42);
    }
    armR.rotation.x = 1.25; armR.userData.aim = true; // the gun arm points forward
    const gun = new THREE.Mesh(box(0.1, 0.45, 0.13), dark); gun.position.set(0, -armR.userData.len - 0.12, -0.04); armR.add(gun); // the gun in hand
    this.mergeParts(inner, head);
    return { g, inner, head, legL, legR, armL, armR, mat, headY };
  }
  // fewer draw calls: fold an avatar's fixed body parts into one mesh per material
  mergeParts(parent, keep) {
    const groups = new Map();
    for (const o of [...parent.children]) if (o.isMesh && o !== keep) { if (!groups.has(o.material)) groups.set(o.material, []); groups.get(o.material).push(o); }
    for (const [m, list] of groups) {
      if (list.length < 2) continue;
      const pos = [];
      for (const o of list) {
        o.updateMatrix(); const g = (o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone()).applyMatrix4(o.matrix);
        pos.push(...g.attributes.position.array); g.dispose(); parent.remove(o);
      }
      const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); geo.computeVertexNormals();
      parent.add(new THREE.Mesh(geo, m));
    }
  }

  addPlayer(p) {
    if (p.id === this.myId || this.players.has(p.id)) return;
    const av = this.makeAvatar(p.color, p.model);
    const label = labelSprite(p.name, p.color); label.position.y = 2.25; av.g.add(label);
    const hpBar = healthBar(); hpBar.position.y = 1.98; av.g.add(hpBar);
    const shield = new THREE.Mesh(new THREE.IcosahedronGeometry(1.25, 1), new THREE.MeshBasicMaterial({ color: 0x9bf6ff, transparent: true, opacity: 0.3, depthWrite: false }));
    shield.position.y = 0.9; shield.visible = false; av.g.add(shield);
    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1, 3), new THREE.MeshBasicMaterial({ color: 0xffd166 }));
    rope.visible = false; this.scene.add(rope);
    const xr = new THREE.Mesh(new THREE.BoxGeometry(0.75, 1.8, 0.5), new THREE.MeshBasicMaterial({ color: p.color, transparent: true, opacity: 0.45, depthTest: false, depthWrite: false }));
    xr.position.y = 0.9; xr.renderOrder = 20; xr.visible = false; av.g.add(xr); av.xr = xr;
    const gear = this.makeGear(p.color); av.g.add(gear.wing, gear.bike, gear.stilts, gear.rotor); av.inner.add(gear.pack); gear.pack.position.y = -0.9; gear.pack.visible = p.sec === 'jetpack';
    av.g.visible = false;
    this.scene.add(av.g);
    this.players.set(p.id, { ...p, av, label, hpBar, shield, rope, gear, pos: v3(), target: v3(), yaw: 0, ty: 0, hp: 100, flags: 0, first: true, walk: 0, grap: null, sec2: 0, tank: -1, alive: false });
  }

  // ---------------------------------------------------------------- network events
  onSnap(m) {
    this.timeLeft = m.time;
    if (m.n !== undefined) {
      const now = performance.now() / 1000, off = now - m.n * TICK;
      if (this.clockOff === undefined || m.n < (this.lastTick ?? 0) || off < this.clockOff) this.clockOff = off; // earliest arrival = least delayed
      else this.clockOff += Math.min(off - this.clockOff, 0.002); // drift slowly toward later arrivals (clock skew)
      this.lastTick = m.n;
    }
    const tk = m.n ?? this.lastTick ?? 0;
    for (const a of m.p || []) { // only players whose state changed (everyone on full snapshots)
      const [id, x, y, z, yaw, pitch, hp, flags, grap, kills, deaths, anim, sec2, armor, tank, age = 0] = a;
      if (id === this.myId) {
        this.me.hp = hp; this.me.ghost = !!(flags & 4); this.me.burning = !!(flags & 64); this.me.invis = !!(flags & 128); this.me.shield = !!(flags & 2); this.me.kills = kills; this.me.deaths = deaths; this.me.inv.armor = armor || 0;
        continue;
      }
      const P = this.players.get(id); if (!P) continue;
      P.target.set(x, y, z); (P.track || (P.track = new Track())).push(tk - age / 100 / TICK, x, y, z, yaw); P.ty = yaw; P.pitch = pitch; P.hp = hp; P.flags = flags; P.grap = grap; P.kills = kills; P.deaths = deaths;
      if (anim && anim !== P.animCode) P.animS = { kind: CODE_ANIM[anim], t: -INTERP_DELAY, dur: MOVES[CODE_ANIM[anim]].dur }; // starts in step with the (delayed) interpolated position
      P.animCode = anim || 0; P.sec2 = sec2 || 0; P.tank = tank ?? -1;
      if (P.first) { P.pos.copy(P.target); P.yaw = yaw; P.first = false; P.track.reset(x, y, z, yaw, tk); }
    }
    if (m.k) this.setTanks(tk, m.k.map(([i, x, y, z, yaw, driver, hp, alive]) => ({ i, p: [x, y, z], yaw, driver: driver || null, hp, alive: !!alive })));
    const seen = new Set();
    for (const [id, x, y, z, type = 0, hpf = 1, yaw = 0, owner = 0] of m.d || []) {
      seen.add(id);
      let D = this.drones.get(id);
      if (!D) {
        D = this.makeRobot(type, owner ? (owner === this.myId ? this.myColor : this.players.get(owner)?.color) : null); D.owner = owner || null; D.g.position.set(x, y, z); this.scene.add(D.g); this.drones.set(id, D);
        D.xr = new THREE.Mesh(new THREE.IcosahedronGeometry(D.size, 0), new THREE.MeshBasicMaterial({ color: 0xff3b3b, transparent: true, opacity: 0.4, depthTest: false, depthWrite: false }));
        D.xr.position.y = D.cy; D.xr.renderOrder = 20; D.xr.visible = false; D.g.add(D.xr);
      }
      D.target.set(x, y, z); D.yaw = yaw; (D.track || (D.track = new Track())).push(tk, x, y, z, yaw);
      if (D.bar) { D.bar.scale.x = Math.max(0.01, hpf); D.barWrap.visible = hpf < 0.999; }
    }
    if (m.d) for (const [id, D] of this.drones) if (!seen.has(id)) { this.scene.remove(D.g); this.drones.delete(id); }
    if (m.o) { // throwable crates / barrels
      if (!this.props) this.props = new Map();
      const seenP = new Set();
      for (const [id, x, y, z, kind, col] of m.o) {
        seenP.add(id);
        let o = this.props.get(id);
        if (!o) {
          const mesh = kind === 2 ? new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: col || 0x888888, flatShading: true })) // a block lifted out of the grid
            : kind ? this.makeBarrel()
            : new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshLambertMaterial({ color: 0xb5835a, flatShading: true }));
          mesh.position.set(x, y + 0.5, z); this.scene.add(mesh);
          o = { mesh, kind, target: v3(x, y + 0.5, z) }; this.props.set(id, o);
        }
        o.target.set(x, y + 0.5, z); (o.track || (o.track = new Track())).push(tk, x, y + 0.5, z);
      }
    }
    if (this.props) for (const [id, o] of this.props) if ((m.og && m.og.includes(id)) || (m.full && m.o && !m.o.some(r => r[0] === id))) { this.scene.remove(o.mesh); this.props.delete(id); }
  }
  makeBarrel() { // red gas barrel with hazard bands: explodes when shot, burned or zapped
    const g = new THREE.Group();
    g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 1.05, 8), new THREE.MeshLambertMaterial({ color: 0xc1121f, flatShading: true })));
    for (const y of [-0.3, 0.3]) { const band = new THREE.Mesh(new THREE.CylinderGeometry(0.44, 0.44, 0.1, 8), new THREE.MeshLambertMaterial({ color: 0xffd166, flatShading: true })); band.position.y = y; g.add(band); }
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.12, 6), new THREE.MeshLambertMaterial({ color: 0x333333 })); cap.position.set(0.2, 0.56, 0); g.add(cap);
    return g;
  }
  // ---- placeable blocks: 1 m cubes on a grid; colour fades to black as they lose health (30)
  onPdmg(m) { // building pieces chipped by gunfire: [index, health]
    const W = this.world, bs = new Set();
    for (const [i, hp] of m.list) {
      const P = W.panels[i]; if (!P) continue;
      P.hp = hp; bs.add(P.b);
      if (hp <= 0 && P.alive) {
        P.alive = false;
        for (let k = 0; k < 4; k++) this.particle(tmp.set(P.min[0] + Math.random() * (P.max[0] - P.min[0]), P.min[1] + Math.random() * (P.max[1] - P.min[1]), P.min[2] + Math.random() * (P.max[2] - P.min[2])), P.color, 7, 1.5, 2);
      }
    }
    for (const b of bs) this.rebuildBuilding(b);
  }
  onBlk(m) {
    if (!this.blocks) this.blocks = new Map();
    if (m.all) this.blocks.clear();
    let added = !!m.all;
    const recolor = [];
    for (const [x, y, z, c, hp] of m.a || []) { const k = x + ',' + y + ',' + z, b = this.blocks.get(k); if (b && b.c === c && b.i !== undefined && !m.all) { b.hp = hp; recolor.push(b); } else { this.blocks.set(k, { x, y, z, c, hp }); added = true; } }
    for (const [x, y, z] of m.d || []) {
      if (this.blocks.delete(x + ',' + y + ',' + z)) { added = true; for (let k = 0; k < 6; k++) this.particle(tmp.set(x + 0.5, y + 0.5, z + 0.5), 0x333333, 5, 0.7, 1); }
    }
    if (added) this.drawBlocks();
    else if (recolor.length && this.blockMesh) { // just damage: recolour those few instances
      const c = new THREE.Color(), black = new THREE.Color(0x060606);
      for (const b of recolor) this.blockMesh.setColorAt(b.i, c.set(b.c).lerp(black, Math.min(1, Math.max(0, 1 - b.hp / 30))));
      this.blockMesh.instanceColor.needsUpdate = true;
    }
  }
  drawBlocks() {
    const need = this.blocks.size + 200;
    if (!this.blockMesh || this.blockCap < need) { // grows to fit the map's structures plus whatever players build
      if (this.blockMesh) { this.scene.remove(this.blockMesh); this.blockMesh.dispose(); }
      this.blockCap = Math.max(1600, Math.ceil(need * 1.3));
      this.blockMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.blockMat ||= new THREE.MeshLambertMaterial({ flatShading: true }), this.blockCap);
      this.blockMesh.frustumCulled = false; this.scene.add(this.blockMesh);
    }
    const M = new THREE.Matrix4(), c = new THREE.Color(), black = new THREE.Color(0x060606);
    let i = 0;
    for (const b of this.blocks.values()) {
      M.makeTranslation(b.x + 0.5, b.y + 0.5, b.z + 0.5); this.blockMesh.setMatrixAt(i, M); b.i = i;
      this.blockMesh.setColorAt(i, c.set(b.c).lerp(black, Math.min(1, Math.max(0, 1 - b.hp / 30))));
      i++;
    }
    this.blockMesh.count = i;
    this.blockMesh.instanceMatrix.needsUpdate = true; if (this.blockMesh.instanceColor) this.blockMesh.instanceColor.needsUpdate = true;
  }
  isBlock(x, y, z) { return !!this.blocks?.has(Math.floor(x) + ',' + Math.floor(y) + ',' + Math.floor(z)); }
  solidAt(p) { // anything you could put a block against
    if (this.isBlock(p.x, p.y, p.z) || this.world.sample(p.x, p.y, p.z) > 0) return true;
    for (const pi of this.world.panelsNear(p.x, p.z, 0.5)) { const P = this.world.panels[pi]; if (P.alive && p.x > P.min[0] && p.x < P.max[0] && p.y > P.min[1] && p.y < P.max[1] && p.z > P.min[2] && p.z < P.max[2]) return true; }
    return false;
  }
  blockTarget() { // the empty cell just in front of whatever you're looking at (within 8 m)
    const o = this.camera.position, d = this.eyeDir(tmp2), S = Math.max(1, this.me.size || 1);
    let last = null; const p = v3();
    for (let t = 0.3; t < 8 * S; t += 0.06) {
      p.copy(o).addScaledVector(d, t);
      const cell = [Math.floor(p.x), Math.floor(p.y), Math.floor(p.z)];
      if (this.solidAt(p)) return last;
      if (!last || last[0] !== cell[0] || last[1] !== cell[1] || last[2] !== cell[2]) last = cell;
    }
    return null;
  }
  placeBlock() {
    const me = this.me; me.cd.block = 0.18;
    const c = this.blockTarget();
    if (!c) { this.cb.toast?.('🧱 Aim at the ground, a wall or another block (within 8 m)', 1200); return; }
    const S = me.size || 1, R = RAD * S, H = (1.75 + (me.stiltH || 0)) * S;
    if (me.pos.x + R > c[0] && me.pos.x - R < c[0] + 1 && me.pos.z + R > c[2] && me.pos.z - R < c[2] + 1 && me.pos.y + H > c[1] && me.pos.y < c[1] + 1) return; // not inside yourself (jump first to build under your feet)
    if (!this.blockSupported(...c)) { this.cb.toast?.('🧱 Blocks must connect to the ground or to other blocks', 1200); return; }
    this.net.send({ t: 'place', c }); sfx.click?.();
  }
  blockSupported(x, y, z) { // same rule as the server: on the ground / a floor or roof, or touching another block
    if (y <= this.world.heightAt(x + 0.5, z + 0.5) + 0.35) return true;
    if ([[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]].some(([a, b, c]) => this.blocks?.has((x + a) + ',' + (y + b) + ',' + (z + c)))) return true;
    for (const pi of this.world.panelsNear(x + 0.5, z + 0.5, 0.5)) { const P = this.world.panels[pi]; if (P.alive && Math.abs(P.max[1] - y) < 0.35 && x + 0.5 > P.min[0] && x + 0.5 < P.max[0] && z + 0.5 > P.min[2] && z + 0.5 < P.max[2]) return true; }
    return false;
  }
  updateBlockGhost() {
    const on = this.me?.alive && this.me.tank < 0 && (this.slotOf('R') === 'block' || this.slotOf('L') === 'block');
    if (!this.ghostBox) {
      this.ghostBox = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.02, 1.02, 1.02)), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8 }));
      this.scene.add(this.ghostBox);
    }
    const c = on ? this.blockTarget() : null;
    this.ghostBox.visible = !!c;
    if (c) this.ghostBox.position.set(c[0] + 0.5, c[1] + 0.5, c[2] + 0.5);
  }
  // ---- telekinesis
  onGrabs(m) { this.grabs = m.list; }
  onHeld(m) { this.me.heldPt = v3(...m.pt); this.me.heldAt = performance.now(); this.me.anchor = null; this.me.gliding = false; }
  onThrown(m) { const me = this.me; me.heldPt = null; me.vel.set(...m.v); me.thrownT = 3; me.air = 1; me.grounded = false; if (Math.hypot(...m.v) > 1) this.shake = Math.max(this.shake, 0.3); }
  onThud(m) { const p = v3(...m.p); for (let k = 0; k < 14; k++) this.particle(p, 0xb5835a, 6, 0.6); sfx.boom?.(Math.max(0, 0.5 - this.camera.position.distanceTo(p) / 80)); this.shake = Math.max(this.shake, Math.max(0, 0.3 - this.camera.position.distanceTo(p) / 60)); }
  tkPos(kind, id) {
    if (kind === 'player') return id === this.myId ? tmp2.copy(this.me.pos).setY(this.me.pos.y + 0.9) : (this.players.get(id) ? tmp2.copy(this.players.get(id).pos).setY(this.players.get(id).pos.y + 0.9) : null);
    if (kind === 'drone') { const D = this.drones.get(id); return D ? tmp2.copy(D.g.position).setY(D.g.position.y + D.cy) : null; }
    if (kind === 'tank') { const T = this.tanks?.[id]; return T ? tmp2.copy(T.g.position).setY(T.g.position.y + 1.2) : null; }
    const o = this.props?.get(id); return o ? tmp2.copy(o.mesh.position) : null;
  }
  tkFindTarget() { // what's under the crosshair: a player, robot or crate within reach
    const o = this.camera.position, d = this.eyeDir(new THREE.Vector3()), R = 34 * Math.max(1, this.me.size || 1);
    const r = this.castRay(o, d, R);
    let best = r.t, hit = r.hit && (r.hit.type === 'player' || r.hit.type === 'drone') ? { kind: r.hit.type, id: r.hit.id } : r.hit?.type === 'block' ? { kind: 'block', id: r.hit.c } : null;
    for (const [id, P] of this.props || []) { const t = raySphere(o, d, P.mesh.position, 0.9); if (t >= 0 && t < best) { best = t; hit = { kind: 'prop', id }; } }
    for (const T of this.tanks || []) { if (!T.alive || T.i === this.me.tank) continue; const t = raySphere(o, d, tmp.copy(T.g.position).setY(T.g.position.y + 1.1), 2); if (t >= 0 && t < best) { best = t; hit = { kind: 'tank', id: T.i }; } }
    return hit;
  }
  // Telekinesis: a tap (or click) grabs what's under the crosshair. While holding it:
  // left-stick tap = PUSH (shove it away hard), right-stick tap = PULL (yank it closer).
  // Mouse: hold to lift, release to push.
  tkUpdate(tapL, tapR, held) {
    const mine = (this.grabs || []).some(g => g[0] === this.myId) || !!this.tkWant;
    if (this.tkWant && performance.now() > this.tkWant) this.tkWant = false; // server didn't confirm the grab
    const push = () => { this.net.send({ t: 'throw', y: this.me.yaw, x: this.me.pitch }); this.tkWant = false; sfx.rocket?.(); if (this.vm) this.vm.kick = 2; };
    if (tapL || tapR) {
      if (!mine) { this.tkTry(); return; }
      push(); // either stick pushes (throws) what you hold
      return;
    }
    if (held) { if (!mine) this.tkTry(); this.tkHeld = true; }
    else if (this.tkHeld) { this.tkHeld = false; if (mine) push(); }
  }
  tkTry() {
    if (this.me.cd.fire > 0) return;
    this.me.cd.fire = 0.25;
    const h = this.tkFindTarget();
    { // the beam shoots out green while it's looking for something to grab
      const o = this.camera.position, d = this.eyeDir(new THREE.Vector3()), r = this.castRay(o, d, WEAPONS.grav.range);
      const muzzle = new THREE.Vector3(0.25, -0.2, -0.9).applyQuaternion(this.camera.quaternion).add(o), end = o.clone().addScaledVector(d, r.t);
      this.shotFx('grav', muzzle, end, true);
      this.net.send({ t: 'shoot', o: [muzzle.x, muzzle.y, muzzle.z].map(v => +v.toFixed(2)), es: [[end.x, end.y, end.z].map(v => +v.toFixed(2))], hits: [] });
    }
    if (!h) { this.tkSticky = false; return; }
    this.net.send({ t: 'grab', kind: h.kind, id: h.id }); this.tkWant = performance.now() + 600; sfx.heal?.();
  }
  updateXray() { // X-ray passive: everyone shows through walls as a glowing silhouette (except invisible players)
    const on = this.me?.passive === 'xray' && this.me.alive;
    for (const P of this.players.values()) {
      const inv = !!(P.flags & 128);
      if (P.av.xr) P.av.xr.visible = on && P.alive && !(P.flags & 4) && !inv; // invisibility beats X-ray
      P.av.inner.visible = !inv; P.label.visible = !inv;
      if (inv) { P.gear.wing.visible = P.gear.bike.visible = P.gear.stilts.visible = P.shield.visible = false; }
    }
    for (const D of this.drones.values()) if (D.xr) D.xr.visible = on;
  }
  updateBeams() {
    this.updateXray(); this.updateBlockGhost(); // purple telekinesis beams between each grabber and what they hold
    if (!this.beamPool) this.beamPool = [];
    const list = this.grabs || [];
    while (this.beamPool.length < list.length) {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.12, 1, 5, 1, true), new THREE.MeshBasicMaterial({ color: 0xc77dff, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
      this.scene.add(b); this.beamPool.push(b);
    }
    this.beamPool.forEach((b, i) => {
      const g = list[i]; b.visible = false; if (!g) return;
      const [by, kind, id] = g;
      const to = this.tkPos(kind, id); if (!to) return;
      const end = to.clone();
      const from = by === this.myId ? this.camera.position.clone().add(v3(0.25, -0.25, -0.5).applyQuaternion(this.camera.quaternion)) : (this.players.get(by) ? this.players.get(by).pos.clone().setY(this.players.get(by).pos.y + 1.3 * (this.players.get(by).size || 1)) : null);
      if (!from) return;
      const len = from.distanceTo(end); if (len < 0.1) return;
      b.visible = true; b.scale.set(1, len, 1); b.position.copy(from).lerp(end, 0.5);
      b.quaternion.setFromUnitVectors(v3(0, 1, 0), end.sub(from).normalize());
      if (Math.random() < 0.4) this.flame(to, 0xc77dff, 1.5, 0.4, 0.8, null, 0);
    });
    if (this.props) for (const o of this.props.values()) { const before = o.mesh.position.clone(); o.track ? o.track.sample(this.renderTick ?? Infinity, o.mesh.position) : o.mesh.position.lerp(o.target, 0.35); const sp = before.distanceTo(o.mesh.position); if (sp > 0.05) { o.mesh.rotation.x += sp * 0.6; o.mesh.rotation.z += sp * 0.4; } }
  }

  onShot(m) {
    if (m.id === this.myId) return;
    if (m.w === 'bouncer') { // a giant ricochet ball: a path to roll along, or (no path) where it just hit someone
      if (m.v) this.spawnBall(new THREE.Vector3(...m.o), new THREE.Vector3(...m.v), m.id, false);
      else { const B = this.balls?.find(b => b.owner === m.id && !b.done); if (B) this.popBall(B, new THREE.Vector3(...m.o)); }
      sfx.remoteShot(Math.max(0, 1 - this.camera.position.distanceTo(new THREE.Vector3(...m.o)) / 60)); return;
    }
    const o = new THREE.Vector3(...m.o);
    for (const e of m.es || [m.e]) if (e) this.shotFx(m.w || 'blaster', o, new THREE.Vector3(...e), false);
    const d = this.camera.position.distanceTo(o);
    if (m.w !== 'flamer' && m.w !== 'heal' && m.w !== 'freezer') sfx.remoteShot(Math.max(0, 1 - d / 60));
  }
  onRgone(m) { const R = this.rockets.get(m.rid); if (R) { this.scene.remove(R.mesh); this.rockets.delete(m.rid); } }
  onRocket(m) {
    if (m.id === this.myId) return;
    this.spawnRocket(m.rid, m.id, new THREE.Vector3(...m.o), new THREE.Vector3(...m.v), m.kind);
  }
  onBoom(m) {
    const [x, y, z] = m.p, r = m.r;
    const R = this.rockets.get(m.rid); if (R) { this.scene.remove(R.mesh); this.rockets.delete(m.rid); }
    const res = this.world.explode(x, y, z, r, m.terrain !== false, m.objects !== false, m.power ?? 0.5);
    if (m.kind === 'dig' || m.kind === 'drill' || m.kind === 'impact') { // shovel / drill charge / thrown thing: dust puff, no flash or knockback
      for (const k of res.chunks) this.terrain.rebuildKey(k);
      if (m.kind !== 'dig') for (const b of new Set([...res.panels, ...res.hurt].map(i => this.world.panels[i].b))) this.rebuildBuilding(b);
      const c = new THREE.Vector3(x, y, z);
      for (let k = 0; k < 10; k++) this.particle(c, k % 2 ? 0x8a7560 : 0x6b5a45, 5, 0.9, 0.9);
      if (this.camera.position.distanceTo(c) < 25) sfx.click();
      return;
    }
    for (const k of res.chunks) this.terrain.rebuildKey(k);
    const bs = new Set([...res.panels, ...res.hurt].map(i => this.world.panels[i].b));
    for (const b of bs) this.rebuildBuilding(b);
    for (const pi of res.panels.slice(0, 12)) {
      const P = this.world.panels[pi];
      for (let k = 0; k < 4; k++) this.particle(tmp.set(P.min[0] + Math.random() * (P.max[0] - P.min[0]), P.min[1] + Math.random() * (P.max[1] - P.min[1]), P.min[2] + Math.random() * (P.max[2] - P.min[2])), P.color, 9, 1.8, 2.2);
    }
    for (const ti of res.trees) this.killTree(ti);
    const c = new THREE.Vector3(x, y, z);
    for (let k = 0; k < 26; k++) this.particle(c, k % 3 ? 0x8a7560 : (k % 2 ? 0xffa62b : 0xff5d3b), 13, 1.4, 1.4);
    const flash = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshBasicMaterial({ color: 0xffc857, transparent: true, opacity: 0.9, depthWrite: false }));
    flash.position.copy(c); this.scene.add(flash);
    this.fx.push({ t: 0, dur: 0.4, update: (k) => { flash.scale.setScalar(1 + k * r * 1.6); flash.material.opacity = 0.9 * (1 - k); }, end: () => this.scene.remove(flash) });
    const eye = this.camera.position;
    const dist = eye.distanceTo(c);
    sfx.boom(Math.max(0.15, 1 - dist / 80));
    this.shake = Math.max(this.shake, Math.max(0, 1 - dist / 25) * 0.6);
    // knockback self (rocket jumping!)
    if (this.myId && this.me.alive) {
      const mc = tmp.copy(this.me.pos); mc.y += 0.9;
      const d = mc.distanceTo(c);
      if (d < r + 2.5) {
        const k = (1 - d / (r + 2.5)) * 17;
        const dir = mc.sub(c).normalize();
        this.me.vel.addScaledVector(dir, k); this.me.vel.y += k * 0.45;
        this.me.grounded = false;
      }
    }
  }
  onStackSec(m) { // a rider on my shoulders used their grapple / jetpack / glider: I fly the stack
    const me = this.me; if (!me.alive || me.tank >= 0) return;
    if (m.k === 'grapple') {
      if (me.anchor) this.releaseGrapple();
      else if (m.a) { me.anchor = v3(...m.a); me.grappleT = 0; me.grounded = false; sfx.grapple(); }
    } else if (m.k === 'jet') {
      me.lentJet = !!m.on; me.lentFrom = m.on ? m.from : null;
    } else if (m.k === 'glide') {
      if (me.gliding) me.gliding = false;
      else if (me.air >= 0.15 && !me.grounded) { me.gliding = true; me.biking = false; } // only opens in mid-air
    }
  }
  inMyStack(id) { // is player `id` in the same merged stack as me?
    if (!this.stack?.size) return false;
    const bottom = x => { let g = 0; while (this.stack.has(x) && g++ < 10) x = this.stack.get(x); return x; };
    return bottom(id) === bottom(this.myId);
  }
  onAbility(m) {
    const p = m.id === this.myId ? null : this.players.get(m.id);
    const pos = new THREE.Vector3(...m.p);
    const me = this.me;
    if (m.ids?.includes(this.myId) && m.id !== this.myId && me.alive) { // a stack-mate's ability works on me too
      if (m.cls === 'grow' || m.cls === 'shrink') { me.sizeMode = m.cls; me.sizeUntil = performance.now() / 1000 + SIZE.time; }
      if (m.cls === 'invis') this.cb.toast?.('👻 Your stack is invisible for 7 s', 1500);
      if (m.base === this.myId) { // I'm the legs: movement abilities move me (and everyone on top)
        if (m.cls === 'superjump') { me.vel.y = 28; me.vel.x += -Math.sin(me.yaw) * 5; me.vel.z += -Math.cos(me.yaw) * 5; me.grounded = false; me.air = 1; me.anchor = null; }
        if (m.cls === 'teleport' && m.to) { this.teleport(tmp.set(...m.to)); me.vel.set(0, 0, 0); me.anchor = null; }
        if (m.cls === 'charge') me.chargeT = 2;
      }
    }
    if (m.cls === 'teleport' && p) { for (let k = 0; k < 14; k++) this.particle(p.pos, 0xc77dff, 5, 0.7); if (m.to) for (let k = 0; k < 14; k++) this.particle(tmp.set(m.to[0], m.to[1] + 1, m.to[2]), 0xc77dff, 5, 0.7); }
    if (m.cls === 'superjump' && p) for (let k = 0; k < 18; k++) this.particle(pos, 0x9bf6ff, 7, 0.7, 1, null, 8);
    if (m.cls === 'shockwave') {
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.18, 3, 12), new THREE.MeshBasicMaterial({ color: 0xff70a6, transparent: true }));
      ring.rotation.x = Math.PI / 2; ring.position.copy(pos).y += 0.5; this.scene.add(ring);
      this.fx.push({ t: 0, dur: 0.5, update: k => { ring.scale.setScalar(1 + k * 7); ring.material.opacity = 1 - k; }, end: () => this.scene.remove(ring) });
      if (p && this.me.alive && !this.inMyStack(m.id)) {
        const d = this.me.pos.distanceTo(pos);
        if (d < 7.5) { const dir = tmp.copy(this.me.pos).sub(pos).normalize(); this.me.vel.addScaledVector(dir, 16); this.me.vel.y += 8; }
      }
    }
    if (m.cls === 'heal') for (let k = 0; k < 16; k++) this.particle(tmp.copy(pos).setY(pos.y + 1), 0x06d6a0, 4, 1.2);
    if (m.cls === 'hook' && m.to) { // a chain from the hooker to the victim
      const from = p ? p.pos.clone().setY(p.pos.y + 1.3) : this.camera.position.clone().add(v3(0.2, -0.3, 0));
      this.tracer(from, new THREE.Vector3(...m.to), '#adb5bd', 0.06, 0.35, 0xadb5bd); sfx.grapple?.();
    }
    if (m.cls === 'nullify') { // a grey shockwave ring: powers off within 12 m
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.15, 3, 20), new THREE.MeshBasicMaterial({ color: 0xdee2e6, transparent: true, depthWrite: false }));
      ring.rotation.x = Math.PI / 2; ring.position.copy(pos).y += 1; this.scene.add(ring);
      this.fx.push({ t: 0, dur: 0.6, update: k => { ring.scale.setScalar(1 + k * 11); ring.material.opacity = 1 - k; }, end: () => this.scene.remove(ring) });
    }
    if (m.cls === 'speed') for (let k = 0; k < 14; k++) this.particle(tmp.copy(pos).setY(pos.y + 0.5), 0xffd166, 6, 0.5);
    if (m.cls === 'overload') { // a pulsing red sphere around them until it goes off
      const who = m.id;
      const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(1.2, 1), new THREE.MeshBasicMaterial({ color: 0xff3b1f, transparent: true, opacity: 0.35, depthWrite: false, blending: THREE.AdditiveBlending }));
      this.scene.add(ball);
      this.fx.push({ t: 0, dur: 1.5, update: k => { const at = who === this.myId ? this.me.pos : this.players.get(who)?.pos; if (at) ball.position.copy(at).y += 1; ball.scale.setScalar(1 + k * 4 + Math.sin(k * 30) * 0.3); ball.material.opacity = 0.2 + 0.3 * (Math.sin(k * 30) * 0.5 + 0.5); if (Math.random() < 0.15) sfx.click?.(); }, end: () => this.scene.remove(ball) });
    }
    if (m.cls === 'lightning' && m.to) { // a crackling warning ring where it'll land, then the bolt from the sky
      const at = new THREE.Vector3(...m.to);
      const ring = new THREE.Mesh(new THREE.TorusGeometry(4.2, 0.12, 3, 16), new THREE.MeshBasicMaterial({ color: 0x9bf6ff, transparent: true, depthWrite: false }));
      ring.rotation.x = Math.PI / 2; ring.position.copy(at).y += 0.3; this.scene.add(ring);
      this.fx.push({ t: 0, dur: 0.6, update: k => { ring.scale.setScalar(1.3 - k * 0.3); ring.material.opacity = 0.3 + 0.7 * (Math.sin(k * 40) * 0.5 + 0.5); }, end: () => {
        this.scene.remove(ring);
        this.bolt(at.clone().setY(at.y + 70), at, 0x9bf6ff, 0.18, 0.35, 0.9);
        this.bolt(at.clone().setY(at.y + 70).add(v3(3, 0, -2)), at, 0xcaf0f8, 0.08, 0.25, 0.9);
        for (let k = 0; k < 20; k++) this.particle(at.clone().setY(at.y + 0.5), k % 2 ? 0x9bf6ff : 0xffffff, 9, 0.6, 1);
        const d = this.camera.position.distanceTo(at); sfx.boom(Math.max(0.2, 1 - d / 80)); if (d < 30) this.shake = Math.max(this.shake, 0.35 * (1 - d / 30));
      } });
    }
    if ((m.cls === 'grow' || m.cls === 'shrink') && p) for (let k = 0; k < 16; k++) this.particle(tmp.copy(pos).setY(pos.y + 1), m.cls === 'grow' ? 0xff9f1c : 0x9b5de5, 6, 0.8);
  }
  onKill(m) {
    const P = this.players.get(m.victim);
    const pos = m.victim === this.myId ? this.me.pos : P?.pos;
    if (pos) for (let k = 0; k < 24; k++) this.particle(tmp.copy(pos).setY(pos.y + 1), k % 2 ? (P?.color || '#ffffff') : 0x22223b, 9, 1.6, 1.5);
    if (m.victim === this.myId) { this.me.alive = false; this.me.anchor = null; this.me.gliding = this.me.biking = this.me.stilts = false; this.me.stiltH = 0; this.me.tank = -1; this.deathPos = this.me.pos.clone(); }
    if (P) P.av.g.visible = false;
  }
  // Recall: time runs back 6 s for everyone. People (and robots) jump back to where they were, with the health they had;
  // anyone who died in those 6 s is alive again.
  // It plays back on screen: everybody slides backwards along the path they took (6 s of it in m.dur seconds).
  onRewind(m) {
    const toMaps = fr => fr.map(f => new Map(f.map(([id, x, y, z]) => [id, v3(x, y, z)])));
    this.rw = { start: performance.now() / 1000, dur: m.dur || 0.01, frames: toMaps(m.frames || []), dframes: toMaps(m.dframes || []), list: m.list || [], d: m.d || [] };
    this.me.vel.set(0, 0, 0); this.me.anchor = null; this.me.heldPt = null; this.me.thrownT = 0; this.me.gliding = false;
    this.rewindFx = 1; sfx.ability();
    this.cb.toast?.(`⏪ ${m.by === this.myId ? 'You' : this.players.get(m.by)?.name || 'Someone'} rewound time 6 s!`, 2200);
  }
  rwPos(frames, id, k, out) { // where id was at playback position k (0 = now .. frames.length-1 = 6 s ago)
    const i = Math.floor(k), a = frames[i]?.get(id) || frames.slice(0, i + 1).reverse().find(f => f.has(id))?.get(id), b = frames[Math.min(frames.length - 1, i + 1)]?.get(id) || a;
    if (!a) return null;
    return out.copy(a).lerp(b, k - i);
  }
  rwStep() { // advance the rewind playback; returns the playback position, or -1 when it has just ended
    const R = this.rw; if (!R) return null;
    const f = (performance.now() / 1000 - R.start) / R.dur;
    if (f < 1) return Math.max(0, f) * Math.max(0, R.frames.length - 1);
    for (const [id, x, y, z] of R.list) { // finished: everyone lands exactly where the server put them
      if (id === this.myId) this.teleport(tmp.set(x, y, z));
      else { const P = this.players.get(id); if (P) { P.target.set(x, y, z); P.pos.set(x, y, z); P.track?.reset(x, y, z, P.yaw, this.lastTick ?? 0); } }
      for (let k = 0; k < 10; k++) this.particle(tmp.set(x, y + 1, z), 0x4cc9f0, 4, 0.7);
    }
    for (const [id, x, y, z] of R.d) { const D = this.drones.get(id); if (D) { D.g.position.set(x, y, z); D.target.set(x, y, z); D.track?.reset(x, y, z, D.yaw || 0, this.lastTick ?? 0); } }
    this.rw = null; this.me.vel.set(0, 0, 0);
    return -1;
  }
  onRespawn(m) {
    if (m.id === this.myId) {
      this.me.alive = true; this.me.hp = 100; this.teleport(tmp.set(...m.p)); this.me.vel.set(0, 0, 0); this.me.anchor = null; this.me.anim = null; this.me.gliding = this.me.biking = this.me.stilts = this.me.heli = false; this.me.heliFuel = HELI.fuel; this.me.stiltH = 0; this.me.tank = -1; this.me.fuel = SEC.jetpack.fuel; this.me.overheat = false; this.me.jetOn = false;
    } else { const P = this.players.get(m.id); if (P) { P.target.set(...m.p); P.pos.set(...m.p); P.track?.reset(...m.p, P.yaw, this.lastTick ?? 0); } }
  }
  onDroneDown(m) {
    const D = this.drones.get(m.id);
    const p = D ? D.g.position : new THREE.Vector3(...m.p);
    for (let k = 0; k < 18; k++) this.particle(p, k % 2 ? 0xff2244 : 0x2b2d42, 10, 1.3, 1.3);
    sfx.boom(0.4);
    if (D) { this.scene.remove(D.g); this.drones.delete(m.id); }
  }
  onZap(m) {
    const D = this.drones.get(m.d);
    const tgt = m.p === this.myId ? this.me.pos : this.players.get(m.p)?.pos;
    const from = D ? D.g.position.clone().setY(D.g.position.y + D.cy) : null;
    if (from && m.dp) { this.tracer(from, new THREE.Vector3(m.dp[0], m.dp[1] + 1, m.dp[2]), '#80ffdb'); return; }
    if (from && m.core) { this.tracer(from, new THREE.Vector3(m.core[0], m.core[1] + 3, m.core[2]), '#ff2244'); return; }
    if (from && tgt) { this.tracer(from, tgt.clone().setY(tgt.y + 1), '#ff2244'); if (m.p === this.myId) sfx.zap(); }
  }

  // ---------------------------------------------------------------- effects
  tracer(a, b, color, thick = 0.035, dur = 0.12, sparkColor = 0xffe08a) {
    const len = a.distanceTo(b);
    if (len < 0.1) return;
    const m = new THREE.Mesh(new THREE.CylinderGeometry(thick, thick, len, 3), new THREE.MeshBasicMaterial({ color, transparent: true }));
    m.position.copy(a).lerp(b, 0.5);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tmp.copy(b).sub(a).normalize());
    this.scene.add(m);
    this.fx.push({ t: 0, dur, update: k => m.material.opacity = 1 - k, end: () => { this.scene.remove(m); m.geometry.dispose(); } });
    const spark = b.clone();
    for (let k = 0; k < 3; k++) this.particle(spark, sparkColor, 4, 0.35, 0.6);
  }
  // a jagged lightning bolt from a to b (lightning gun, lightning strike)
  bolt(a, b, color, thick = 0.04, dur = 0.15, jag = 0.35) {
    const n = Math.max(3, Math.min(14, Math.round(a.distanceTo(b) / 2.5))), pts = [a.clone()];
    const dir = b.clone().sub(a), side = new THREE.Vector3(-dir.z, 0, dir.x).normalize(), up = new THREE.Vector3().crossVectors(dir, side).normalize();
    const amp = Math.min(1.6, a.distanceTo(b) * 0.06) * jag / 0.35;
    for (let k = 1; k < n; k++) pts.push(a.clone().addScaledVector(dir, k / n).addScaledVector(side, (Math.random() - 0.5) * 2 * amp).addScaledVector(up, (Math.random() - 0.5) * 2 * amp));
    pts.push(b.clone());
    const hex = '#' + new THREE.Color(color).getHexString();
    for (let k = 0; k < pts.length - 1; k++) { this.tracer(pts[k], pts[k + 1], hex, thick, dur, color); this.tracer(pts[k], pts[k + 1], '#ffffff', thick * 0.4, dur * 0.7, color); }
  }

  spawnRocket(rid, owner, o, v, kind = 'rocket') {
    const g = new THREE.Group();
    if (kind === 'mine') g.add(this.mineMesh(false));
    else if (kind === 'nade') { g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.2, 0), new THREE.MeshLambertMaterial({ color: 0x2d6a4f, flatShading: true }))); const L = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.08), new THREE.MeshBasicMaterial({ color: 0xff3b1f })); L.position.y = 0.2; g.add(L); }
    else if (kind === 'smoke') { const can = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.36, 6), new THREE.MeshLambertMaterial({ color: 0x6c757d, flatShading: true })); can.rotation.z = Math.PI / 2; g.add(can); }
    else if (kind === 'paint') { const c = owner === this.myId ? this.myColor : this.players.get(owner)?.color; g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.28, 0), new THREE.MeshLambertMaterial({ color: c || '#06d6a0', flatShading: true }))); }
    else if (kind === 'cluster') { const body = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.8, 6), new THREE.MeshLambertMaterial({ color: 0xf72585, flatShading: true })); body.rotation.x = -Math.PI / 2; g.add(body); const glow = new THREE.Mesh(new THREE.IcosahedronGeometry(0.22, 0), new THREE.MeshBasicMaterial({ color: 0xffd166 })); glow.position.z = 0.4; g.add(glow); }
    else {
      const big = kind === 'shell' ? 1.6 : 1;
      const body = new THREE.Mesh(new THREE.ConeGeometry(0.16 * big, 0.7 * big, 5), new THREE.MeshLambertMaterial({ color: kind === 'shell' ? 0x3d405b : 0xff5d3b, flatShading: true }));
      body.rotation.x = -Math.PI / 2; g.add(body);
      const glow = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2 * big, 0), new THREE.MeshBasicMaterial({ color: 0xffd166 })); glow.position.z = 0.35 * big; g.add(glow);
    }
    g.position.copy(o); this.scene.add(g);
    this.rockets.set(rid, { mesh: g, pos: o.clone(), vel: v.clone(), owner, life: 0, kind });
  }

  mineMesh(armed) {
    const g = new THREE.Group();
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.38, 0.12, 8), new THREE.MeshLambertMaterial({ color: 0x3d405b, flatShading: true }));
    disc.position.y = 0.06; g.add(disc);
    const led = new THREE.Mesh(new THREE.IcosahedronGeometry(0.08, 0), new THREE.MeshBasicMaterial({ color: armed ? 0xff2244 : 0xffd166 }));
    led.position.y = 0.15; g.add(led); g.userData.led = led;
    return g;
  }
  onMines(m) {
    if (!this.mineObjs) this.mineObjs = new Map();
    const keep = new Set();
    for (const [id, x, y, z, owner, armed] of m.list) {
      keep.add(id);
      let o = this.mineObjs.get(id);
      if (!o) { o = { g: this.mineMesh(armed), owner }; o.g.position.set(x, y, z); this.scene.add(o.g); this.mineObjs.set(id, o); }
      o.armed = !!armed;
    }
    for (const [id, o] of this.mineObjs) if (!keep.has(id)) { this.scene.remove(o.g); this.mineObjs.delete(id); }
  }
  projectileHitsBody(R, p) {
    for (const [id, P] of this.players) {
      if (id === R.owner || !P.alive) continue;
      const S = P.size || 1;
      if (tmp.copy(P.pos).setY(P.pos.y + 0.9 * S).distanceTo(p) < (P.tank >= 0 ? 2 : S)) return true;
    }
    if (R.owner !== this.myId && this.myId && this.me.alive && tmp.copy(this.me.pos).setY(this.me.pos.y + 0.9 * this.me.size).distanceTo(p) < (this.me.tank >= 0 ? 2 : this.me.size)) return true;
    for (const T of this.tanks || []) if (T.alive && !T.driver && tmp.copy(T.g.position).setY(T.g.position.y + 0.9).distanceTo(p) < 2) return true;
    for (const D of this.drones.values()) if (!(D.owner && D.owner === R.owner) && tmp.copy(D.g.position).setY(D.g.position.y + D.cy).distanceTo(p) < D.size + 0.3) return true;
    return false;
  }

  updateRockets(dt) {
    const W = this.world;
    for (const [rid, R] of this.rockets) {
      R.life += dt;
      const gren = R.kind === 'mine' || R.kind === 'nade';
      R.vel.y -= (gren ? 20 : R.kind === 'paint' || R.kind === 'smoke' ? 16 : R.kind === 'shell' ? 4 : 2.5) * dt;
      const steps = 3;
      let hit = false;
      for (let s = 0; s < steps && !hit; s++) {
        const h = dt / steps;
        R.pos.addScaledVector(R.vel, h);
        const p = R.pos;
        let solid = W.sample(p.x, p.y, p.z) > 0, panel = this.isBlock(p.x, p.y, p.z);
        if (!solid) for (const pi of W.panelsNear(p.x, p.z, 1)) {
          const P = W.panels[pi];
          if (p.x > P.min[0] && p.x < P.max[0] && p.y > P.min[1] && p.y < P.max[1] && p.z > P.min[2] && p.z < P.max[2]) { panel = true; break; }
        }
        if (gren && (solid || panel)) {
          // bounce
          R.pos.addScaledVector(R.vel, -h);
          if (solid) {
            W.gradient(p.x, p.y, p.z, g3, 0.6);
            const nx = -g3[0], ny = -g3[1], nz = -g3[2], vn = R.vel.x * nx + R.vel.y * ny + R.vel.z * nz;
            if (vn < 0) { R.vel.x -= 2 * vn * nx; R.vel.y -= 2 * vn * ny; R.vel.z -= 2 * vn * nz; }
          } else { R.vel.x *= -1; R.vel.z *= -1; }
          R.vel.multiplyScalar(0.45);
          if (R.vel.lengthSq() < 0.5) { R.vel.set(0, 0, 0); R.rest = true; }
          continue;
        }
        if (solid || panel || this.projectileHitsBody(R, p)) hit = true;
      }
      if (R.kind === 'nade' && R.life > 1.8) { // fuse runs out
        if (R.owner === this.myId) this.net.send({ t: 'explode', p: [R.pos.x, R.pos.y + 0.2, R.pos.z], rid, kind: 'nade' });
        this.scene.remove(R.mesh); this.rockets.delete(rid); continue;
      }
      if (R.kind === 'nade') { R.mesh.position.copy(R.pos); R.mesh.rotation.x += dt * 8 * R.vel.length() / 6; continue; }
      if (gren && (R.rest || R.life > 2.5)) { // a thrown mine comes to rest: the server arms it
        if (R.owner === this.myId && !R.sent) { R.sent = true; this.net.send({ t: 'mine', rid, p: [R.pos.x, R.pos.y, R.pos.z] }); }
        if (R.life > 4) { this.scene.remove(R.mesh); this.rockets.delete(rid); }
        R.mesh.rotation.set(0, 0, 0); R.mesh.position.copy(R.pos);
        continue;
      }
      if (R.life > 5 || p_outside(R.pos)) hit = true;
      R.mesh.position.copy(R.pos);
      if (gren) R.mesh.rotation.x += dt * 8;
      else if (R.kind === 'paint') R.mesh.rotation.x += dt * 6;
      else if (R.kind === 'smoke') { R.mesh.rotation.x += dt * 8; if (Math.random() < 0.6) this.particle(R.pos, 0xadb5bd, 1, 0.6, 1); }
      else { R.mesh.lookAt(tmp.copy(R.pos).sub(R.vel)); if (Math.random() < 0.8) this.particle(R.pos, 0xbbbbbb, 1, 0.5, 0.8); }
      if (hit) {
        if (R.owner === this.myId) this.net.send({ t: 'explode', p: [R.pos.x, R.pos.y, R.pos.z], rid, kind: R.kind });
        if (R.owner === this.myId || !gren || R.life > 3) { this.scene.remove(R.mesh); this.rockets.delete(rid); }
        else R.vel.set(0, 0, 0);
      }
    }
  }

  // ---------------------------------------------------------------- raycasting
  castRay(o, d, max, { players = true } = {}) {
    const W = this.world;
    let best = max, hit = null;
    const tt = W.rayTerrain(o.x, o.y, o.z, d.x, d.y, d.z, max);
    if (tt >= 0 && tt < best) { best = tt; hit = { type: 'terrain' }; }
    const pp = W.rayPanels(o.x, o.y, o.z, d.x, d.y, d.z, best);
    if (pp && pp.t < best) { best = pp.t; hit = { type: 'panel', i: pp.i }; }
    if (this.blocks?.size) { // walk the block grid cell by cell along the ray (cheap even with thousands of blocks)
      let x = Math.floor(o.x), y = Math.floor(o.y), z = Math.floor(o.z);
      const sx = d.x > 0 ? 1 : -1, sy = d.y > 0 ? 1 : -1, sz = d.z > 0 ? 1 : -1;
      const dx = Math.abs(1 / d.x), dy = Math.abs(1 / d.y), dz = Math.abs(1 / d.z);
      let tx = (d.x > 0 ? x + 1 - o.x : o.x - x) * dx, ty = (d.y > 0 ? y + 1 - o.y : o.y - y) * dy, tz = (d.z > 0 ? z + 1 - o.z : o.z - z) * dz, t = 0;
      for (let n = 0; n < 600 && t < best; n++) {
        if (this.blocks.has(x + ',' + y + ',' + z)) { best = t; hit = { type: 'block', c: [x, y, z] }; break; }
        if (tx < ty && tx < tz) { t = tx; tx += dx; x += sx; } else if (ty < tz) { t = ty; ty += dy; y += sy; } else { t = tz; tz += dz; z += sz; }
      }
    }
    if (players) {
      const assist = this.controls?.touch ? 0.25 : 0.08;
      for (const [id, P] of this.players) {
        if (!P.alive || (P.flags & 4)) continue;
        if (P.tank >= 0) {
          const tt = raySphere(o, d, tmp.copy(P.pos).setY(P.pos.y + 1), 1.8);
          if (tt >= 0 && tt < best) { best = tt; hit = { type: 'player', id, head: false }; }
          continue;
        }
        const lift = P.stiltH || 0, S = P.size || 1;
        const th = raySphere(o, d, tmp.copy(P.pos).setY(P.pos.y + (1.52 + lift) * S), 0.34 * S + assist * 0.5);
        if (th >= 0 && th < best) { best = th; hit = { type: 'player', id, head: true }; }
        const tb = raySphere(o, d, tmp.copy(P.pos).setY(P.pos.y + (0.8 + lift) * S), 0.55 * S + assist);
        if (tb >= 0 && tb < best) { best = tb; hit = { type: 'player', id, head: false }; }
      }
      for (const [id, O] of this.props || []) if (O.kind === 1) { // gas barrels
        const t = raySphere(o, d, O.mesh.position, 0.55); if (t >= 0 && t < best) { best = t; hit = { type: 'prop', id }; }
      }
      for (const [id, D] of this.drones) {
        if (this.isFriendlyDrone(D)) continue; // your own (or your team's) minions don't block your shots
        const t = raySphere(o, d, tmp.copy(D.g.position).setY(D.g.position.y + D.cy), D.size + assist);
        if (t >= 0 && t < best) { best = t; hit = { type: 'drone', id }; }
      }
    }
    return { t: best, hit };
  }

  // ---------------------------------------------------------------- local player physics
  // Fixed-timestep simulation (STEP) with render interpolation for smooth motion.
  resolve(me, nx, ny, nz, pen, isFeet) {
    if (isFeet && ny > 0.6) {
      // walkable floor: push straight up so we never slide or jitter on slopes
      me.pos.y += Math.min(pen / ny, 0.6);
      if (me.vel.y < 0) me.vel.y = 0;
      me.grounded = true;
      return;
    }
    if (Math.abs(ny) < 0.4 && me === this.me) { me.wallX = nx; me.wallZ = nz; me.wallT = 0.15; }
    pen = Math.min(pen, 0.5);
    me.pos.x += nx * pen; me.pos.y += ny * pen; me.pos.z += nz * pen;
    const vn = me.vel.x * nx + me.vel.y * ny + me.vel.z * nz;
    if (vn < 0) { me.vel.x -= nx * vn; me.vel.y -= ny * vn; me.vel.z -= nz * vn; }
  }

  terrainPush(me, oy, isFeet) {
    const W = this.world;
    const cx = me.pos.x, cy = me.pos.y + oy, cz = me.pos.z;
    const d = W.sample(cx, cy, cz);
    if (d < -this.R * 2.5) return;
    const gl = Math.max(W.gradient(cx, cy, cz, g3, 0.8), 0.5);
    const dist = d / gl; // > 0 inside rock, < 0 outside
    const pen = this.R + dist;
    if (pen <= 0) return;
    if (dist > 1.0) { this.stuck = true; return; }
    const ny = -g3[1];
    if (ny < 0.6 && ny > -0.4) { me.wallX = -g3[0]; me.wallZ = -g3[2]; me.wallT = 0.15; }
    this.resolve(me, -g3[0], -g3[1], -g3[2], pen, isFeet);
  }

  collide() {
    const me = this.me, W = this.world;
    this.stuck = false;
    const S = me.tank >= 0 ? 1 : (me.size || 1);
    this.R = me.tank >= 0 ? TANK.rad : RAD * S;
    const offs = me.tank >= 0 ? [TANK.rad] : (me.stiltH > 0.05 ? [RAD, 0.88, 1.75 - RAD, 1.75 - RAD + me.stiltH * 0.5, 1.75 - RAD + me.stiltH] : S > 1.5 ? [RAD, 0.5, 0.88, 1.3, 1.75 - RAD] : [RAD, 0.88, 1.75 - RAD]).map(o => o * S);
    const near = W.panelsNear(me.pos.x, me.pos.z, 1.5 * Math.max(1, S), this._near || (this._near = []));
    let phasing = performance.now() / 1000 < (me.phaseUntil || 0);
    if (!phasing && me.phaseUntil && this.insideSolid(me)) { phasing = true; me.phaseUntil = performance.now() / 1000 + 0.2; } // still inside a wall when it ends: keep drifting until you're out
    for (let it = 0; it < 2; it++) {
      for (let si = 0; si < offs.length; si++) {
        const oy = offs[si];
        const isFeet = si === 0;
        this.terrainPush(me, oy, isFeet);
        const cx = me.pos.x, cy = me.pos.y + oy, cz = me.pos.z;
        for (const t of W.trees) {
          if (!t.alive || Math.abs(t.x - cx) > 1 || Math.abs(t.z - cz) > 1 || cy < t.y || cy > t.y + t.h * 0.5) continue;
          const dx = cx - t.x, dz = cz - t.z, dl = Math.hypot(dx, dz), rr = this.R + 0.35;
          if (dl < rr && dl > 1e-4) this.resolve(me, dx / dl, 0, dz / dl, rr - dl, false);
        }
        for (const T of this.tanks || []) { // other tanks are solid obstacles
          if (!T.alive || T.i === me.tank || Math.abs(cy - T.g.position.y - 1) > 1.6) continue;
          const dx = cx - T.g.position.x, dz = cz - T.g.position.z, dl = Math.hypot(dx, dz), rr = this.R + 1.5;
          if (dl < rr && dl > 1e-4) this.resolve(me, dx / dl, 0, dz / dl, rr - dl, false);
        }
        for (const pi of near) {
          const P = W.panels[pi];
          if (!P.alive) continue;
          if (phasing && !(isFeet && P.max[1] - P.min[1] < 0.9 && me.pos.y > P.max[1] - 0.4)) continue; // intangible: only floors underfoot are solid
          const px = me.pos.x, py = me.pos.y + oy, pz = me.pos.z;
          const qx = Math.max(P.min[0], Math.min(px, P.max[0]));
          const qy = Math.max(P.min[1], Math.min(py, P.max[1]));
          const qz = Math.max(P.min[2], Math.min(pz, P.max[2]));
          const dx = px - qx, dy = py - qy, dz = pz - qz;
          const dl = Math.hypot(dx, dy, dz);
          if (dl >= this.R) continue;
          if (dl > 1e-5) { this.resolve(me, dx / dl, dy / dl, dz / dl, this.R - dl, isFeet); continue; }
          // center inside the box: push out along the shallowest axis
          const c = [px, py, pz];
          let bestA = 0, bestS = 1, bestD = 1e9;
          for (let ax = 0; ax < 3; ax++) {
            const dMin = c[ax] - P.min[ax], dMax = P.max[ax] - c[ax];
            if (dMin < bestD) { bestD = dMin; bestA = ax; bestS = -1; }
            if (dMax < bestD) { bestD = dMax; bestA = ax; bestS = 1; }
          }
          this.resolve(me, bestA === 0 ? bestS : 0, bestA === 1 ? bestS : 0, bestA === 2 ? bestS : 0, bestD + this.R, isFeet);
        }
      }
    }
    if (this.blocks?.size) for (let it = 0; it < 2; it++) for (let si = 0; si < offs.length; si++) { // stand on / bump into blocks
      const oy = offs[si], py = me.pos.y + oy, r = this.R;
      for (let bx = Math.floor(me.pos.x - r); bx <= Math.floor(me.pos.x + r); bx++)
        for (let by = Math.floor(py - r); by <= Math.floor(py + r); by++)
          for (let bz = Math.floor(me.pos.z - r); bz <= Math.floor(me.pos.z + r); bz++)
            if (this.blocks.has(bx + ',' + by + ',' + bz) && !(phasing && !(si === 0 && me.pos.y > by + 0.65))) this.boxPush(me, [bx, by, bz], [bx + 1, by + 1, bz + 1], oy, si === 0);
    }
    if (this.stuck && me.safe) { me.pos.copy(me.safe); me.vel.set(0, 0, 0); }
    me.pos.x = Math.min(SX - 1, Math.max(1, me.pos.x));
    me.pos.z = Math.min(SZ - 1, Math.max(1, me.pos.z));
    if (me.pos.y > SY + 30) me.pos.y = SY + 30;
  }

  insideSolid(me) { // is any part of my body inside a wall or block?
    for (const oy of [0.5, 1.2]) {
      const x = me.pos.x, y = me.pos.y + oy, z = me.pos.z;
      if (this.isBlock(x, y, z)) return true;
      for (const pi of this.world.panelsNear(x, z, 0.3)) { const P = this.world.panels[pi]; if (P.alive && x > P.min[0] && x < P.max[0] && y > P.min[1] && y < P.max[1] && z > P.min[2] && z < P.max[2]) return true; }
    }
    return false;
  }
  boxPush(me, min, max, oy, isFeet) {
    const px = me.pos.x, py = me.pos.y + oy, pz = me.pos.z;
    const qx = Math.max(min[0], Math.min(px, max[0])), qy = Math.max(min[1], Math.min(py, max[1])), qz = Math.max(min[2], Math.min(pz, max[2]));
    const dx = px - qx, dy = py - qy, dz = pz - qz, dl = Math.hypot(dx, dy, dz);
    if (dl >= this.R) return;
    if (dl > 1e-5) { this.resolve(me, dx / dl, dy / dl, dz / dl, this.R - dl, isFeet); return; }
    const c = [px, py, pz]; let bestA = 0, bestS = 1, bestD = 1e9;
    for (let ax = 0; ax < 3; ax++) {
      const dMin = c[ax] - min[ax], dMax = max[ax] - c[ax];
      if (dMin < bestD) { bestD = dMin; bestA = ax; bestS = -1; }
      if (dMax < bestD) { bestD = dMax; bestA = ax; bestS = 1; }
    }
    this.resolve(me, bestA === 0 ? bestS : 0, bestA === 1 ? bestS : 0, bestA === 2 ? bestS : 0, bestD + this.R, isFeet);
  }

  // after walking off a small ledge / down a slope, stick to the ground instead of bouncing
  snapToGround(me) {
    const W = this.world, x = me.pos.x, z = me.pos.z;
    for (let s = 0.08; s <= 0.5; s += 0.06) {
      const y = me.pos.y - s + this.R;
      const d = W.sample(x, y, z);
      if (d < -this.R * 2) continue;
      const gl = Math.max(W.gradient(x, y, z, g3, 0.8), 0.5);
      if (d / gl + this.R > 0 && -g3[1] > 0.6) { me.pos.y -= s - 0.04; me.grounded = true; if (me.vel.y < 0) me.vel.y = 0; return; }
    }
  }

  eyeDir(out) {
    const me = this.me, cp = Math.cos(me.pitch);
    return out.set(-Math.sin(me.yaw) * cp, Math.sin(me.pitch), -Math.cos(me.yaw) * cp);
  }

  teleport(p) { this.me.pos.copy(p); this.me.prev.copy(p); this.me.safe.copy(p); this.camY = null; }

  // weapon slots for the two touch sticks
  slotsAvail() { const inv = this.me.inv || {}; return ['gun', 'block', ...(inv.rockets > 0 ? ['rocket'] : []), ...(inv.grenades > 0 ? ['grenade'] : []), ...(inv.nades > 0 ? ['nade'] : []), ...(inv.cluster > 0 ? ['cluster'] : [])]; }
  slotOf(k) {
    if (!this.slots) this.slots = { L: 'gun', R: 'gun' };
    if (this.me.tank >= 0) return 'gun';
    if (!this.slotsAvail().includes(this.slots[k])) this.slots[k] = 'gun';
    return this.slots[k];
  }
  swapSlot(k) {
    const av = this.slotsAvail(), cur = this.slotOf(k);
    this.slots[k] = av[(av.indexOf(cur) + 1) % av.length];
    const N = { block: '🧱 build blocks', gun: (WEAPONS[this.weapon]?.icon || '🔫') + ' gun', rocket: '🚀 rockets', grenade: '🧨 proximity mines', nade: '💣 grenades', cluster: '🎆 cluster rockets' };
    this.cb.toast?.(`${k === 'L' ? 'Left' : 'Right'} tap: ${N[this.slots[k]]}${av.length === 1 ? ' (find 🚀 / 🧨 pickups for more)' : ''}`, 1200);
  }
  releaseGrapple() { this.me.anchor = null; this.me.hookDir = null; this.me.cd.grapple = GRAPPLE.cooldown; }

  doMove(kind) {
    const me = this.me;
    if (me.cd.move > 0 || me.anchor || me.air > 0.2 || me.biking || me.tank >= 0) return;
    me.gliding = false;
    const fx = -Math.sin(me.yaw), fz = -Math.cos(me.yaw), rx = Math.cos(me.yaw), rz = -Math.sin(me.yaw);
    const M = MOVES[kind];
    if (kind === 'rollF') { me.vel.set(fx * M.speed, 0, fz * M.speed); }
    if (kind === 'rollL') { me.vel.set(-rx * M.speed, 0, -rz * M.speed); }
    if (kind === 'rollR') { me.vel.set(rx * M.speed, 0, rz * M.speed); }
    if (kind === 'backflip') { me.vel.set(-fx * M.speed, M.up, -fz * M.speed); me.grounded = false; me.air = 1; }
    me.rollT = M.dur * 0.85;
    me.cd.move = M.dur + 0.25;
    me.anim = { kind, t: 0, dur: M.dur };
    sfx.jump();
  }

  physicsStep(h, wx, wz, wl, secHeld) {
    const me = this.me;
    me.prev.copy(me.pos);
    const wasGrounded = me.grounded;
    me.air = wasGrounded ? 0 : me.air + h;
    me.rollT = Math.max(0, me.rollT - h);
    const rolling = me.rollT > 0;
    const inTank = me.tank >= 0;
    me.stiltH = stepStilt(me.stiltH || 0, me.stilts && !inTank, h);
    const mgSlow = this.weapon === 'minigun' && this.t - (me.lastShot ?? -9) < 0.25 ? 0.5 : 1; // lugging a firing machine gun: half speed
    const speed = mgSlow * (inTank ? TANK.speed : (me.biking ? SEC.bike.speed : SPEED + (SEC.stilts.speed - SPEED) * (me.stiltH / STILT)) * (me.haste > 0 ? 1.45 : 1) * (performance.now() / 1000 < (me.slowUntil || 0) ? 0.6 : 1) * (performance.now() / 1000 < (me.frostUntil || 0) ? 1 - (me.frost || 0) : 1) * (me.passive === 'quick' ? 1.15 : me.passive === 'tough' ? 0.9 : 1) * this.paintMul() * (1 + 0.1 * (this.up?.speed || 0)) * (performance.now() / 1000 < (me.zoomUntil || 0) ? 1 + (me.zoom || 0) : 1) * (performance.now() / 1000 < (me.floatUntil || 0) && !me.grounded ? 0.35 : 1) * (inTank ? 1 : me.size > 1.5 ? 1.4 : me.size < 0.7 ? 0.9 : 1));
    if (me.gliding && wasGrounded && me.air === 0 && me.vel.y <= 0) me.gliding = false;
    me.heli = inTank && !!this.tanks?.[me.tank]?.heli; // flying a helicopter
    if (me.heli) { // stick forward/back flies forward/back, stick right/left climbs/dives; let go to hover
      const k = Math.min(1, 3 * h);
      me.vel.x += (wx * HELI.speed - me.vel.x) * k; me.vel.z += (wz * HELI.speed - me.vel.z) * k;
      const up = this.heliUp || 0; let vy = Math.abs(up) > 0.12 ? HELI.climb * up : 0;
      if (vy > 0 && me.pos.y - this.world.heightAt(me.pos.x, me.pos.z) > HELI.ceiling) vy = 0;
      me.vel.y += (vy - me.vel.y) * Math.min(1, 4 * h) + GRAV * h; // (gravity is cancelled below)
      if (Math.random() < 0.3 && me.pos.y - this.world.heightAt(me.pos.x, me.pos.z) < 5) this.particle(tmp.copy(me.pos), 0xd9d9d9, 5, 0.4, 0.8); // rotor wash kicks up dust
    } else if (me.gliding) {
      const fx = -Math.sin(me.yaw), fz = -Math.cos(me.yaw), dive = Math.max(0, -me.pitch);
      const tgt = SEC.glider.speed + dive * SEC.glider.dive, k = Math.min(1, 2.5 * h);
      me.vel.x += (fx * tgt + wx * 3 - me.vel.x) * k; me.vel.z += (fz * tgt + wz * 3 - me.vel.z) * k;
    } else if (wasGrounded && !me.anchor && !rolling && !(me.knockT > 0)) {
      const a = (inTank ? 20 : me.biking ? SEC.bike.accel : 55) * h;
      let dx = wx * speed - me.vel.x, dz = wz * speed - me.vel.z; const dl = Math.hypot(dx, dz);
      if (dl > a) { dx *= a / dl; dz *= a / dl; }
      me.vel.x += dx; me.vel.z += dz;
    } else if (!rolling && wl > 0.05) {
      const nx = wx / wl, nz = wz / wl;
      const cur = me.vel.x * nx + me.vel.z * nz;
      const add = speed * Math.min(1, wl) - cur;
      if (add > 0) { const a = Math.min(add, 22 * h); me.vel.x += nx * a; me.vel.z += nz * a; }
    }
    if (rolling && wasGrounded) { me.vel.x *= 1 - 1.5 * h; me.vel.z *= 1 - 1.5 * h; }
    const floating = performance.now() / 1000 < (me.floatUntil || 0) && !me.grounded; // anti-grav: falls slowly
    me.vel.y -= GRAV * (me.anchor ? 0.4 : floating ? 0.3 : 1) * h; // (the helicopter adds this back above, so it hovers)
    if (me.gliding) {
      const minVy = -(SEC.glider.fall + Math.max(0, -me.pitch) * 7);
      if (me.vel.y < minVy) me.vel.y += (minVy - me.vel.y) * Math.min(1, 8 * h);
    }
    me.jetting = false;
    if (me.lentJet && !inTank) { // a rider is firing THEIR jetpack (their fuel): it lifts the whole stack, i.e. me
      me.vel.y = Math.min(SEC.jetpack.maxUp, me.vel.y + SEC.jetpack.thrust * h); me.jetting = true; me.grounded = false;
      if (Math.random() < 0.5) this.particle(tmp.copy(me.pos).setY(me.pos.y + 2.3), Math.random() < 0.5 ? 0xffa62b : 0xff5d3b, 2, 0.4, 0.7);
    } else if (me.sec === 'jetpack' && !inTank) {
      if ((secHeld || me.jetOn) && me.fuel > 0 && !me.overheat) {
        me.vel.y = Math.min(SEC.jetpack.maxUp, me.vel.y + SEC.jetpack.thrust * h);
        me.fuel -= h; me.jetting = true; me.grounded = false;
        if (Math.random() < 0.5) this.particle(tmp.copy(me.pos).setY(me.pos.y + 0.3), Math.random() < 0.5 ? 0xffa62b : 0xff5d3b, 2, 0.4, 0.7);
        me.jetRest = 0;
        if (me.fuel <= 0) { me.fuel = 0; me.jetOn = false; me.overheat = true; this.cb.toast?.('🔥 Jetpack overheated — land to cool it down', 1500); }
      } else {
        if (me.jetOn && me.overheat) me.jetOn = false;
        // refills only after resting on the ground for a moment; once emptied it must refill fully
        if (wasGrounded) { me.jetRest = (me.jetRest || 0) + h; if (me.jetRest > SEC.jetpack.delay) me.fuel = Math.min(SEC.jetpack.fuel, me.fuel + SEC.jetpack.refill * h); }
        if (me.fuel >= SEC.jetpack.fuel) me.overheat = false;
      }
    }
    if (me.chargeT > 0 && !inTank) { // drill charge: barrel forward at full tilt, chewing through whatever's in front
      me.chargeT -= h;
      const cs = 17 * (me.size > 1.5 ? 1.5 : 1);
      me.vel.x = -Math.sin(me.yaw) * cs; me.vel.z = -Math.cos(me.yaw) * cs; me.anchor = null; me.gliding = false;
      if (Math.random() < 0.8) this.particle(tmp.copy(me.pos).setY(me.pos.y + 0.6), Math.random() < 0.5 ? 0x8a7560 : 0x6b5a45, 5, 0.6, 1);
      this.shake = Math.max(this.shake, 0.08);
    }
    // water: float and swim slowly (or stroll across it with Water Walker)
    const wl0 = this.world.water;
    if ((me.passive === 'waterwalk' || this.onIceAt(me.pos)) && wl0 !== null && !inTank && me.pos.y < wl0 + 0.05 && me.pos.y > wl0 - 1.2 && me.vel.y <= 0.5) {
      me.pos.y = wl0 + 0.05; if (me.vel.y < 0) me.vel.y = 0; me.grounded = true; me.air = 0; me.swimming = false;
      if (Math.random() < 0.15 && Math.hypot(me.vel.x, me.vel.z) > 2) this.particle(tmp.copy(me.pos), 0xbde0fe, 2, 0.4, 0.6, null, 6);
    }
    if (wl0 !== null && me.pos.y < wl0 - 0.9 && !inTank) {
      me.vel.y += (me.pos.y < wl0 - 1.4 ? 34 : 18) * h; me.vel.y = Math.min(me.vel.y, 3);
      me.vel.x *= 1 - 2.5 * h; me.vel.z *= 1 - 2.5 * h; me.gliding = false; me.biking = false; me.stilts = false;
      me.swimming = true; me.air = 0;
    } else me.swimming = false;
    if (me.heldPt && performance.now() - me.heldAt < 350) { // floating in someone's telekinetic grip
      const to = tmp.copy(me.heldPt).sub(me.pos); to.y -= 0.9;
      me.vel.copy(to.multiplyScalar(9)); if (me.vel.length() > 22) me.vel.setLength(22);
      me.vel.y += GRAV * h; me.air = 1; // cancel this step's gravity
    } else if (me.heldPt) me.heldPt = null;
    if (me.vaultT > 0 && me.vaultDir && !me.anchor) { // keep pushing over the roof edge for a moment after a grapple
      me.vaultT -= h;
      const along = me.vel.x * me.vaultDir.x + me.vel.z * me.vaultDir.z;
      if (along < 3.5) { me.vel.x += me.vaultDir.x * (3.5 - along); me.vel.z += me.vaultDir.z * (3.5 - along); }
      if (me.grounded) me.vaultT = 0;
    }
    if (me.anchor) {
      me.grappleT += h;
      // swing target: above the hook and a little past it, so you clear roof edges and parapets
      const hd = me.hookDir || (me.hookDir = new THREE.Vector3(me.anchor.x - me.pos.x, 0, me.anchor.z - me.pos.z).normalize());
      const to = tmp.copy(me.anchor).addScaledVector(hd, 1.5).sub(me.pos); to.y += 3.1;
      // pinned against the wall under the hook: climb straight up instead of pushing into it
      if (Math.hypot(me.anchor.x - me.pos.x, me.anchor.z - me.pos.z) < 1.3 && me.pos.y < me.anchor.y + 1.7) { to.x *= 0.15; to.z *= 0.15; }
      const dist = to.length();
      const over = me.pos.y > me.anchor.y + 1.7 && Math.hypot(me.anchor.x - me.pos.x, me.anchor.z - me.pos.z) < 2.5;
      if (dist < 1.5 || over) { // arrived: fling over the top instead of stopping dead
        me.vel.y = Math.min(Math.max(me.vel.y, 3.5), 6);
        me.vel.x = hd.x * 4.2; me.vel.z = hd.z * 4.2; me.vaultT = 0.4; me.vaultDir = hd.clone();
        this.releaseGrapple(); me.air = 1;
      } else if (me.grappleT > GRAPPLE.time) { // 2s limit: if we're at the lip and rising, still vault over
        if (me.vel.y > 2 && Math.hypot(me.anchor.x - me.pos.x, me.anchor.z - me.pos.z) < 2.5) { me.vel.y = Math.max(me.vel.y, 7); me.vel.x = hd.x * 3.2; me.vel.z = hd.z * 3.2; me.vaultT = 0.7; me.vaultDir = hd.clone(); }
        this.releaseGrapple(); me.air = 1;
      }
      else {
        me.vel.addScaledVector(to.multiplyScalar(1 / dist), GRAPPLE.pull * h);
        me.vel.multiplyScalar(1 - 1.2 * h);
        if (me.vel.length() > GRAPPLE.maxSpeed) me.vel.setLength(GRAPPLE.maxSpeed);
      }
    } else if (!wasGrounded && !me.gliding) { me.vel.x *= 1 - 0.15 * h; me.vel.z *= 1 - 0.15 * h; }
    const n = Math.min(4, Math.max(1, Math.ceil(me.vel.length() * h / 0.25)));
    me.grounded = false;
    const tk = me.thrownT > 0 || !!me.heldPt, v0 = tk ? me.vel.clone() : null;
    for (let i = 0; i < n; i++) { me.pos.addScaledVector(me.vel, h / n); this.collide(); }
    if (me.thrownT > 0) me.thrownT -= h;
    if (me.knockT > 0) me.knockT -= h;
    me.slamCd = Math.max(0, (me.slamCd || 0) - h);
    if (tk && me.slamCd <= 0) { // in a telekinetic grip or thrown: getting smacked against anything hurts (by how much speed the hit took away)
      const lost = v0.sub(me.vel).length();
      if (lost > 6) { this.net.send({ t: 'slam', s: +lost.toFixed(1) }); me.slamCd = 0.45; this.shake = Math.max(this.shake, Math.min(0.6, lost / 30)); }
    }
    if (!me.grounded && wasGrounded && me.vel.y <= 0.5 && !me.anchor) this.snapToGround(me);
    if (me.grounded && !this.stuck) me.safe.copy(me.pos);
    // crawl up steep dirt walls, but only out of dug holes (below the original ground level),
    // so natural cliffs like the outer mountain ring can't be climbed
    me.wallT = (me.wallT || 0) - h;
    const wasClimbing = me.climbing;
    me.climbing = false;
    const ground = me.wallT > 0 ? this.world.heightAt(me.pos.x, me.pos.z) : 0;
    const inHole = me.pos.y < ground - 1 || (wasClimbing && me.pos.y < ground + 0.3);
    if ((inHole || me.passive === 'climb') && !this.world.isRing(me.pos.x, me.pos.z) && me.wallT > 0 && wl > 0.2 && me.tank < 0 && !me.anchor) {
      const into = -(wx * me.wallX + wz * me.wallZ) / (Math.hypot(me.wallX, me.wallZ) || 1);
      if (into > 0.35) {
        me.climbing = true; me.air = 0;
        me.vel.y = Math.max(me.vel.y, 4.2);
        me.vel.x += wx * 6 * h; me.vel.z += wz * 6 * h; // keep pressing over the lip
      }
    }
    for (const p of this.world.pads) {
      if (Math.hypot(me.pos.x - p.x, me.pos.z - p.z) < 1.4 && me.pos.y - p.y > -0.5 && me.pos.y - p.y < 0.9 && me.vel.y < p.vy * 0.5) {
        me.vel.y = p.vy; me.grounded = false; me.air = 1; sfx.pad();
      }
    }
    if (me.pos.y < -10) { this.net.send({ t: 'fell' }); this.teleport(me.safe); }
  }

  // Mind control. While I'm looking through a puppet's eyes my stick, look and taps go to its phone and my own
  // body stands still; while someone controls me, their input replaces mine.
  inputSource(real, dt) {
    const me = this.me;
    const E = ['jump', 'sec', 'tapfire', 'tapL', 'tapR', 'swapL', 'swapR', 'rocket', 'grenade', 'nade', 'block', 'rollF', 'rollL', 'rollR', 'backflip'];
    if (this.view && !(this.puppets?.has(this.view) && this.players.get(this.view)?.alive && me.alive)) this.setView(null);
    if (this.view) {
      const [lx, ly] = real.consumeLook(), pp = this.puppets.get(this.view);
      pp.yaw -= lx; pp.pitch = Math.max(-1.5, Math.min(1.5, pp.pitch - ly));
      const e = E.filter(k => real.take(k)), on = real.enabled;
      this.pinT = (this.pinT || 0) - dt;
      if (e.length || this.pinT <= 0) {
        this.pinT = 0.05;
        this.net.send({ t: 'pin', id: this.view, mx: on ? +real.move.x.toFixed(2) : 0, my: on ? +real.move.y.toFixed(2) : 0, y: +pp.yaw.toFixed(3), x: +pp.pitch.toFixed(3), f: on && real.fire ? 1 : 0, h: on && real.held.has('sec') ? 1 : 0, e });
      }
      return { enabled: true, move: { x: 0, y: 0 }, fire: false, held: new Set(), consumeLook: () => [0, 0], take: k => k === 'ability' ? real.take(k) : false };
    }
    if (this.ctrlBy) {
      if (me.cls === 'nullify' && real.take('ability') && me.cd.ability <= 0 && !(performance.now() / 1000 < (me.jamUntil || 0))) { me.cd.ability = COOLDOWN.ability.nullify; sfx.ability(); this.net.send({ t: 'ability', to: [me.pos.x, me.pos.y, me.pos.z] }); } // Null Field works even while you're controlled
      real.consumeLook(); real.edges.clear();
      const P = this.pin || {}, fresh = performance.now() - (this.pinAt || 0) < 600;
      if (P.y !== undefined) { me.yaw = P.y; me.pitch = P.x; }
      const fe = new Set(this.pinEdges); this.pinEdges?.clear();
      return { enabled: true, move: { x: fresh ? P.mx : 0, y: fresh ? P.my : 0 }, fire: fresh && !!P.f, held: new Set(fresh && P.h ? ['sec'] : []), consumeLook: () => [0, 0], take: k => fe.delete(k) };
    }
    return real;
  }
  onDebuff(m) { // hit by someone with Chill Shot or Jammer
    const me = this.me; if (!me) return;
    if (m.kind === 'slow') { me.slowUntil = performance.now() / 1000 + m.dur; for (let k = 0; k < 3; k++) this.particle(tmp.copy(me.pos).setY(me.pos.y + 1), 0x9bf6ff, 2, 0.5, 0.7); }
    if (m.kind === 'frost') { me.frostUntil = performance.now() / 1000 + m.dur; me.frost = m.amt; if (Math.random() < 0.4) this.particle(tmp.copy(me.pos).setY(me.pos.y + 1), 0xe3f4ff, 2, 0.5, 0.7); }
    const now = performance.now() / 1000;
    if (m.kind === 'lift') { // anti-grav: floated up into the air, with little control until you land
      me.vel.y = Math.max(me.vel.y, m.vy); me.grounded = false; me.air = Math.max(me.air || 0, 0.2); me.floatUntil = now + m.dur;
      for (let k = 0; k < 6; k++) this.particle(tmp.copy(me.pos).setY(me.pos.y + 0.3), 0xb8f2e6, 3, 0.5, 0.8);
    }
    if (m.kind === 'zoom') { me.zoom = m.amt; me.zoomUntil = now + m.dur; if (m.amt >= 0.1 && m.amt < 0.15) this.cb.toast?.('⚡ Sped up!', 900); }
    if (m.kind === 'big') { me.big = m.amt; me.bigUntil = now + m.dur; if (m.amt >= 0.1 && m.amt < 0.15) this.cb.toast?.('🍄 Growing!', 900); }
    if (m.kind === 'jam') { me.jamUntil = performance.now() / 1000 + m.dur; me.chargeT = 0; if (m.dur > 1) this.cb.toast?.(`🚫 Your powers are nullified for ${m.dur} s`, 1500); }
  }
  onBig(m) { // someone grew from an anti-grav shot
    if (m.id === this.myId) return;
    const P = this.players.get(m.id); if (!P) return;
    P.bigS = m.s; P.bigUntil = performance.now() / 1000 + m.dur;
    for (let k = 0; k < 8; k++) this.particle(tmp.copy(P.pos).setY(P.pos.y + 1), 0x06d6a0, 4, 0.5, 0.8);
  }
  cycleAgMode() { // anti-grav gun: lift -> speed -> grow
    const W = WEAPONS[this.weapon]; if (!W?.modes) return;
    this.agMode = ((this.agMode || 0) + 1) % W.modes.length; sfx.ability?.();
    this.cb.toast?.(['🛸 LIFT: shots float people up into the air', '⚡ SPEED: shots speed people up (up to 2x)', '🍄 GROW: shots grow people (up to 2x)'][this.agMode], 1300);
  }
  onPin(m) { if (!this.ctrlBy) return; this.pin = m; this.pinAt = performance.now(); (this.pinEdges ||= new Set()); for (const e of m.e || []) this.pinEdges.add(e); }
  onMind(m) {
    if (m.tgt === this.myId) {
      if (m.end) { this.ctrlBy = null; this.pin = null; this.cb.toast?.('🧠 You have your body back', 1500); }
      else { this.ctrlBy = m.ctl; this.pin = null; this.cb.toast?.(`🧠 ${this.players.get(m.ctl)?.name || 'Someone'} is controlling you!`, 2500); }
    }
    if (m.ctl === this.myId) {
      this.puppets ||= new Map();
      if (m.end) { this.puppets.delete(m.tgt); if (this.view === m.tgt) this.setView(null); }
      else {
        const P = this.players.get(m.tgt);
        this.puppets.set(m.tgt, { until: performance.now() / 1000 + m.dur, yaw: P?.yaw ?? 0, pitch: P?.pitch ?? 0 });
        this.setView(m.tgt);
        this.cb.toast?.(`🧠 You're controlling ${P?.name || 'them'} for ${m.dur} s. Tap 🧠 to switch back`, 2500);
      }
    }
    const P = this.players.get(m.tgt); if (P && !m.end) for (let k = 0; k < 14; k++) this.particle(tmp.copy(P.pos).setY(P.pos.y + 1.8), 0xff70a6, 3, 0.8);
  }
  setView(id) {
    if (this.view && this.view !== id) this.net.send({ t: 'pin', id: this.view, mx: 0, my: 0, y: this.puppets?.get(this.view)?.yaw ?? 0, x: this.puppets?.get(this.view)?.pitch ?? 0, f: 0, h: 0, e: [] }); // leave it standing still
    this.view = id || null;
  }
  switchView() { // cycle: my body -> each puppet -> my body
    const order = [null, ...(this.puppets?.keys() || [])];
    if (order.length < 2) return;
    this.setView(order[(order.indexOf(this.view) + 1) % order.length]);
  }
  mindTarget(range = 50) { // the player under (or closest to) the crosshair, within range
    const o = this.camera.position, aim = this.eyeDir(new THREE.Vector3()), r = this.castRay(o, aim, range);
    if (r.hit?.type === 'player' && r.hit.id !== this.view) return r.hit.id;
    let best = null, ba = 0.2;
    for (const [id, P] of this.players) {
      if (!P.alive || id === this.view || (P.flags & 128)) continue;
      const d = tmp.copy(P.pos).setY(P.pos.y + 1).sub(o), l = d.length(); if (l > range) continue;
      const a = Math.acos(Math.min(1, d.dot(aim) / l)); if (a < ba) { ba = a; best = id; }
    }
    return best;
  }

  updateLocal(dt) {
    const me = this.me, c = this.inputSource(this.controls, dt);
    if (this.rw) { // time is running backwards: no control, I slide back along my own path
      const k = this.rwStep();
      if (k !== null && k >= 0 && this.rwPos(this.rw.frames, this.myId, k, tmp)) { me.pos.copy(tmp); me.prev.copy(tmp); me.vel.set(0, 0, 0); }
      c.consumeLook(); for (const e of [...(this.controls.edges || [])]) this.controls.edges.delete(e);
      if (this.rw) return;
    }
    const [lx, ly] = c.consumeLook();
    me.yaw -= lx; me.pitch = Math.max(-1.5, Math.min(1.5, me.pitch - ly));
    for (const k in me.cd) me.cd[k] -= dt;
    { const want = me.alive && me.tank < 0 && performance.now() / 1000 < me.sizeUntil && !(performance.now() / 1000 < (me.jamUntil || 0)) ? SIZE[me.sizeMode] : 1; // jammed: back to normal size for a moment
      if (!me.alive) me.sizeUntil = 0;
      const want2 = want * (performance.now() / 1000 < (me.bigUntil || 0) && me.alive ? 1 + (me.big || 0) : 1); // grown by an anti-grav gun (up to 2x)
      me.size += (want2 - me.size) * Math.min(1, dt * 5); if (Math.abs(want2 - me.size) < 0.01) me.size = want2; }
    if (this.t - (me.lastShot || 0) > 0.3) me.heat = Math.max(0, (me.heat || 0) - 0.9 * dt);
    me.haste -= dt;
    if (me.anim) { me.anim.t += dt; if (me.anim.t >= me.anim.dur) me.anim = null; }
    if (!me.alive && me.cls === 'recall' && !me.ghost && c.take('ability') && me.cd.ability <= 0) { me.cd.ability = COOLDOWN.ability.recall; sfx.ability(); this.net.send({ t: 'ability', to: [me.pos.x, me.pos.y, me.pos.z] }); } // Recall works even when you're dead
    if (!me.alive) { for (const e of ['jump', 'sec', 'tapfire', 'tapL', 'tapR', 'swapL', 'swapR', 'rocket', 'grenade', 'block', 'ability', 'rollF', 'rollL', 'rollR', 'backflip']) c.take(e); this.acc = 0; return; }
    const blocked = !c.enabled;
    const riding = this.stack?.has(this.myId);
    const mx = blocked ? 0 : c.move.x, my = blocked ? 0 : c.move.y;
    const fx = -Math.sin(me.yaw), fz = -Math.cos(me.yaw), rx = Math.cos(me.yaw), rz = -Math.sin(me.yaw);
    const flying = me.tank >= 0 && !!this.tanks?.[me.tank]?.heli;
    this.heliUp = flying ? mx : 0; // in a helicopter the stick's left/right is down/up instead of sideways
    const sx = flying ? 0 : me.biking || me.tank >= 0 ? mx * 0.35 : mx;
    let wx = fx * my + rx * sx, wz = fz * my + rz * sx;
    let wl = Math.hypot(wx, wz);
    if (wl > 1) { wx /= wl; wz /= wl; wl = 1; }
    // one-shot movement actions
    if (me.air < 0.15) me.dj = false; // back on the ground: the double jump recharges
    if (c.take('agmode')) this.cycleAgMode();
    if (c.take('jump')) {
      if (riding) this.net.send({ t: 'unmerge' });
      else if (me.anchor) { this.releaseGrapple(); me.vel.y += 5; sfx.jump(); }
      else if (me.tank < 0 && (me.air < 0.15 || me.swimming)) { me.vel.y = (me.biking ? JUMP * 1.1 : JUMP) * (me.size > 1.5 ? 1.6 : 1); me.air = 1; me.grounded = false; me.dj = false; sfx.jump(); }
      else if (me.tank < 0 && me.passive === 'doublejump' && !me.dj && !me.gliding) { me.dj = true; me.vel.y = JUMP * 0.85 * (me.size > 1.5 ? 1.6 : 1); sfx.jump(); for (let k = 0; k < 8; k++) this.particle(me.pos, 0xffffff, 3, 0.4, 0.7); } // Double Jump passive
    }
    for (const k of ['rollF', 'rollL', 'rollR', 'backflip']) if (c.take(k) && !riding) this.doMove(k);
    let secEdge = c.take('sec');
    if (riding) {
      // riders can't move themselves, but their grapple / jetpack / glider moves the whole stack (the bottom player flies it)
      if (secEdge && me.tank < 0 && !this.cb.useAction?.()) {
        if (me.sec === 'grapple' && me.cd.grapple <= 0) {
          const o = tmp2.copy(this.camera.position), d = this.eyeDir(new THREE.Vector3());
          const r = this.castRay(o, d, GRAPPLE.range, { players: false });
          if (r.hit) { const a = o.clone().addScaledVector(d, r.t); this.net.send({ t: 'stackSec', k: 'grapple', a: [+a.x.toFixed(2), +a.y.toFixed(2), +a.z.toFixed(2)] }); sfx.grapple(); me.cd.grapple = 0.4; }
          else this.cb.toast?.(`Grapple: nothing within ${GRAPPLE.range}m`);
        } else if (me.sec === 'jetpack') { if (me.riderJet) me.riderJet = false; else if (me.fuel > 0 && !me.overheat) me.riderJet = true; }
        else if (me.sec === 'glider') this.net.send({ t: 'stackSec', k: 'glide' });
      }
      secEdge = false; me.anchor = null; me.gliding = me.biking = me.stilts = me.jetOn = me.heli = false;
      // my jetpack, my fuel: burn it while thrusting; it cools/refills once the stack is resting on the ground
      const nowS = performance.now() / 1000, rdt = Math.min(0.25, nowS - (this.rideT ?? nowS)); this.rideT = nowS; // real time (frame dt is capped)
      const sp = this.stackPos(this.myId), vy = sp && this.lastRideY !== undefined ? (sp.y - this.lastRideY) / Math.max(rdt, 1e-3) : 0; if (sp) this.lastRideY = sp.y;
      if (me.riderJet) {
        me.fuel -= rdt; me.jetting = true;
        if (me.fuel <= 0) { me.fuel = 0; me.riderJet = false; me.overheat = true; this.cb.toast?.('🔥 Jetpack overheated — land to cool it down', 1500); }
      } else if (Math.abs(vy) < 0.3) { me.jetRest = (me.jetRest || 0) + rdt; if (me.jetRest > SEC.jetpack.delay) { me.fuel = Math.min(SEC.jetpack.fuel, me.fuel + SEC.jetpack.refill * rdt); if (me.fuel >= SEC.jetpack.fuel) me.overheat = false; } }
      else me.jetRest = 0;
      if (me.riderJet) me.jetRest = 0;
      if (!!me.riderJet !== !!this.sentRiderJet) { this.sentRiderJet = !!me.riderJet; this.net.send({ t: 'stackSec', k: 'jet', on: this.sentRiderJet }); }
    } else if (me.riderJet || this.sentRiderJet) { me.riderJet = false; this.sentRiderJet = false; }
    if (secEdge) { const use = this.cb.useAction?.(); if (use) { use(); secEdge = false; } }
    if (secEdge && me.tank < 0) {
      if (me.sec === 'jetpack' && !c.held.has('sec')) { me.jetOn = !me.jetOn; } else if (me.sec === 'grapple') {
        if (me.anchor) this.releaseGrapple();
        else if (me.cd.grapple <= 0) {
          const o = tmp2.copy(this.camera.position), d = this.eyeDir(new THREE.Vector3());
          const r = this.castRay(o, d, GRAPPLE.range, { players: false });
          if (r.hit) { me.anchor = o.clone().addScaledVector(d, r.t); me.grappleT = 0; sfx.grapple(); me.grounded = false; }
          else this.cb.toast?.(`Grapple: nothing within ${GRAPPLE.range}m`);
        }
      } else if (me.sec === 'glider') {
        if (me.gliding) me.gliding = false;
        else if (me.air < 0.15 || me.grounded) this.cb.toast?.('🪂 Jump or step off a ledge first, then open the glider', 1400); // no gliding from the ground
        else { me.gliding = true; me.biking = false; sfx.grapple(); }
      } else if (me.sec === 'bike') {
        me.biking = !me.biking; me.gliding = false; sfx.click();
      } else if (me.sec === 'stilts') {
        if (me.stilts) { me.stilts = false; sfx.click(); }
        else if (!me.swimming) { me.stilts = true; sfx.click(); }
      } else if (me.sec === 'shovel' && me.cd.dig <= 0) {
        const o = tmp2.copy(this.camera.position), d = this.eyeDir(new THREE.Vector3());
        const r = this.castRay(o, d, 10 * Math.max(1, me.size || 1), { players: false });
        if (r.hit?.type === 'terrain' || r.hit?.type === 'block') { me.cd.dig = 0.3; const p = o.clone().addScaledVector(d, r.t + 0.6); this.net.send({ t: 'dig', p: [+p.x.toFixed(2), +p.y.toFixed(2), +p.z.toFixed(2)] }); }
        else this.cb.toast?.('⛏️ Look at the ground (within 10m) to dig', 1200);
      }
    }
    // fixed-step physics
    this.acc = Math.min(this.acc + dt, STEP * 8);
    const held = c.held.has('sec') && !blocked;
    if (riding) { // ride on top of the stack: the bottom player does the walking
      const p = this.stackPos(this.myId);
      if (p) { me.pos.copy(p); me.prev.copy(p); me.safe.copy(p); }
      me.vel.set(0, 0, 0); me.grounded = true; me.air = 0; this.acc = 0;
    } else while (this.acc >= STEP) { this.physicsStep(STEP, wx, wz, wl, held); this.acc -= STEP; }
    me.bob += Math.hypot(me.vel.x, me.vel.z) * dt * (me.grounded ? 1.6 : 0);
    if (blocked) return;
    // each touch stick has its own weapon slot (gun / rockets / grenades); a quick tap fires it,
    // a quick swipe left switches it. The FIRE button and the mouse fire the right-hand slot.
    for (const k of ['L', 'R']) if (c.take('swap' + k)) this.swapSlot(k);
    const want = new Set();
    const tapL = c.take('tapL'), tapR = c.take('tapR') | c.take('tapfire');
    if (tapL) want.add(this.slotOf('L'));
    if (tapR || c.fire) want.add(this.slotOf('R'));
    if (want.has('gun') && !me.ghost) {
      if (me.tank >= 0) { if (me.cd.shell <= 0) this.fireProjectile('shell'); }
      else if (me.cd.fire <= 0 && this.weapon !== 'grav') this.fire();
    }
    if ((c.take('rocket') || want.has('rocket')) && me.cd.rocket <= 0 && !me.ghost && me.tank < 0) {
      if (me.inv.rockets > 0) this.fireProjectile('rocket'); else this.cb.toast?.('No rockets — find 🚀 pickups!');
    }
    if ((c.take('grenade') || want.has('grenade')) && me.cd.grenade <= 0 && !me.ghost && me.tank < 0) {
      if (me.inv.grenades > 0) this.fireProjectile('grenade'); else this.cb.toast?.('No mines — find 🧨 pickups!');
    }
    if ((want.has('block') || c.take('block')) && me.cd.block <= 0 && !me.ghost && me.tank < 0) this.placeBlock();
    for (const [k, f] of [['nade', 'nades'], ['cluster', 'cluster']]) if ((want.has(k) || (k === 'nade' && c.take('nade'))) && me.cd[k] <= 0 && !me.ghost && me.tank < 0) { if (me.inv[f] > 0) this.fireProjectile(k); else this.cb.toast?.(k === 'nade' ? 'No grenades — find 💣 pickups!' : 'No cluster rockets — find 🎆 pickups!'); }
    if (this.weapon === 'grav' && !me.ghost && me.tank < 0) this.tkUpdate(tapL && this.slotOf('L') === 'gun', tapR && this.slotOf('R') === 'gun', c.fire && this.slotOf('R') === 'gun');
    if (c.take('ability') && me.cd.ability <= 0 && !me.ghost) { if (performance.now() / 1000 < (me.jamUntil || 0)) this.cb.toast?.('📵 Jammed!', 600); else this.useAbility(); }
  }

  meleeSwing(W) {
    const me = this.me, o = this.camera.position.clone(), aim = this.eyeDir(new THREE.Vector3()), S = me.size || 1;
    me.cd.fire = W.rate / (1 + 0.15 * (this.up.rate || 0)); me.fireRate = me.cd.fire;
    const hits = [], reach = W.range * S;
    const inArc = (c, rad) => { const d = tmp.copy(c).sub(o), l = d.length(); return l < reach + rad && (l < rad + 0.3 || d.dot(aim) / l > 0.72); };
    for (const [id, P] of this.players) if (P.alive && !(P.flags & 4) && hits.length < 3 && inArc(tmp2.copy(P.pos).setY(P.pos.y + 0.9 * (P.size || 1)), 0.6 * (P.size || 1))) hits.push({ type: 'player', id, head: false });
    for (const [id, D] of this.drones) if (hits.length < 4 && inArc(tmp2.copy(D.g.position).setY(D.g.position.y + D.cy), D.size)) hits.push({ type: 'drone', id });
    { const r = this.castRay(o, aim, reach); if ((r.hit?.type === 'block' || r.hit?.type === 'panel') && hits.length < 4) hits.push(r.hit); } // slash blocks and walls too
    if (me.grounded) { me.vel.x += aim.x * 5; me.vel.z += aim.z * 5; } // lunge
    const end = o.clone().addScaledVector(aim, reach);
    this.shotFx('sword', o, end, true);
    if (this.vm) this.vm.swingT = 0.28;
    sfx.jump?.(); if (hits.length) sfx.boom?.(0.15);
    this.net.send({ t: 'shoot', o: [o.x, o.y, o.z].map(v => +v.toFixed(2)), es: [[end.x, end.y, end.z].map(v => +v.toFixed(2))], hits });
  }
  // which way the surface we just hit faces (for ricochets): probe for solid on each side of the hit point
  // ---- ricochet gun: a giant ball that arcs under gravity and bounces off the world up to 3 times ----
  // Its flight off walls and ground is worked out when it's fired (every phone works out the same arc from the
  // same start and speed); people and robots are checked every frame as it goes, so it can be dodged.
  // The shooter's phone decides hits, like for bullets.
  ballPath(o, v0) {
    const W = WEAPONS.bouncer, B = W.ball, R = B.r, pts = [{ p: o.clone(), t: 0 }], bounces = [];
    const pos = o.clone(), vel = v0.clone(), dt = 0.03, step = new THREE.Vector3();
    let t = 0, n = 0;
    while (t < B.life && n <= W.bounce) {
      vel.y -= B.grav * dt;
      const len = vel.length() * dt; step.copy(vel).normalize();
      const r = this.castRay(pos, step, len + R * 0.5, { players: false });
      if (r.hit && r.hit.type !== 'prop') {
        const hitP = pos.clone().addScaledVector(step, r.t);
        const nrm = r.hit.type === 'terrain' ? this.groundNormal(hitP) : this.surfaceNormal(hitP, step);
        pos.copy(hitP).addScaledVector(nrm, R);
        const vn = vel.dot(nrm); vel.addScaledVector(nrm, -(1 + B.bounce) * vn).multiplyScalar(0.92); // bounce: lose a little speed
        t += dt * Math.min(1, r.t / Math.max(1e-3, len)); n++;
        pts.push({ p: pos.clone(), t }); bounces.push({ t, hit: r.hit.type === 'block' ? r.hit : null, at: pos.clone() });
        if (vel.length() < 3) break;
        continue;
      }
      pos.addScaledVector(vel, dt); t += dt;
      pts.push({ p: pos.clone(), t });
      if (pos.y < -5) break;
    }
    return { pts, bounces };
  }
  fireBall(W) {
    const o = this.camera.position.clone(), d = this.eyeDir(new THREE.Vector3());
    const v0 = d.clone().multiplyScalar(W.ball.speed);
    const B = this.spawnBall(o, v0, this.myId, true);
    this.net.send({ t: 'shoot', o: [o.x, o.y, o.z].map(v => +v.toFixed(2)), v: [v0.x, v0.y, v0.z].map(v => +v.toFixed(3)), es: [B.end.map(v => +v.toFixed(2))], hits: [] });
    sfx.shoot('bouncer'); if (this.vm) this.vm.kick = 1.5; this.recoil(W);
    const muzzle = new THREE.Vector3(0.25, -0.2, -0.9).applyQuaternion(this.camera.quaternion).add(o);
    for (let k = 0; k < 5; k++) this.particle(muzzle, 0xf15bb5, 3, 0.3, 0.6);
  }
  groundNormal(p) {
    const W = this.world, e = 0.6, hx = W.heightAt(p.x + e, p.z) - W.heightAt(p.x - e, p.z), hz = W.heightAt(p.x, p.z + e) - W.heightAt(p.x, p.z - e);
    return new THREE.Vector3(-hx / (2 * e), 1, -hz / (2 * e)).normalize();
  }
  spawnBall(o, v0, owner, local) {
    const W = WEAPONS.bouncer, { pts, bounces } = this.ballPath(o, v0);
    if (!this.ballGeo) { this.ballGeo = new THREE.IcosahedronGeometry(W.ball.r, 0); this.ballMat = new THREE.MeshLambertMaterial({ color: 0xf15bb5, emissive: 0x5a1040, flatShading: true }); }
    const mesh = new THREE.Mesh(this.ballGeo, this.ballMat); mesh.visible = false; this.scene.add(mesh);
    const last = pts[pts.length - 1].p;
    const B = { mesh, pts, bounces, t: local ? 0 : 0.05, i: 1, owner, local, done: false, end: [last.x, last.y, last.z] };
    (this.balls ||= []).push(B);
    return B;
  }
  popBall(B, at) {
    B.done = true; this.scene.remove(B.mesh);
    for (let k = 0; k < 14; k++) this.particle(at, k % 2 ? 0xf15bb5 : 0xffffff, 6, 0.5, 0.8);
  }
  ballAt(B, t, out, vel) { // position (and velocity) along the worked-out arc at time t
    const P = B.pts; let i = Math.max(1, Math.min(B.i, P.length - 1));
    while (i > 1 && P[i - 1].t > t) i--;
    while (i < P.length - 1 && P[i].t < t) i++;
    B.i = i;
    const a = P[i - 1], b = P[i], f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1;
    out.copy(a.p).lerp(b.p, f);
    if (vel) vel.copy(b.p).sub(a.p).divideScalar(Math.max(1e-3, b.t - a.t));
    return out;
  }
  updateBalls(dt) {
    if (!this.balls?.length) return;
    const W = WEAPONS.bouncer, R = W.ball.r, v = new THREE.Vector3(), vel = new THREE.Vector3();
    for (const B of this.balls) {
      if (B.done) continue;
      const t0 = B.t, total = B.pts[B.pts.length - 1].t;
      B.t = Math.min(total, B.t + dt);
      if (B.local) { // check people and robots along the stretch just travelled, in small steps so nobody is skipped
        const steps = Math.max(1, Math.ceil((B.t - t0) * W.ball.speed / 0.3));
        for (let k = 1; k <= steps && !B.done; k++) {
          this.ballAt(B, t0 + (B.t - t0) * k / steps, v, vel);
          const hit = this.ballTouch(v, R);
          if (hit) { const kd = vel.clone().normalize(); this.net.send({ t: 'shoot', o: [v.x, v.y, v.z].map(x => +x.toFixed(2)), es: [], kd: [kd.x, kd.y, kd.z].map(x => +x.toFixed(3)), hits: [hit] }); this.popBall(B, v.clone()); }
        }
        if (B.done) continue;
      }
      while (B.bounces.length && B.bounces[0].t <= B.t) { // thud off a wall or the ground (and chip a block)
        const bh = B.bounces.shift();
        if (B.local && bh.hit) this.net.send({ t: 'shoot', o: bh.at.toArray().map(x => +x.toFixed(2)), es: [], hits: [bh.hit] });
        for (let k = 0; k < 6; k++) this.particle(bh.at, 0xf15bb5, 4, 0.35, 0.6);
        sfx.remoteShot?.(Math.max(0, 0.6 - this.camera.position.distanceTo(bh.at) / 60));
      }
      this.ballAt(B, B.t, v);
      B.mesh.position.copy(v); B.mesh.rotation.x += dt * 9; B.mesh.rotation.z += dt * 5;
      B.mesh.visible = !B.local || B.t > 0.06; // don't fill your own screen as it leaves the gun
      if (B.t >= total) this.popBall(B, v.clone());
    }
    this.balls = this.balls.filter(B => !B.done);
  }
  ballTouch(c, R) { // a player or robot the ball (centre c, radius R) is touching
    if (this.mode === 'versus') for (const [id, P] of this.players) {
      if (!P.alive || (P.flags & 4) || (P.flags & 512) || this.inMyStack?.(id)) continue;
      const S = P.tank >= 0 ? 1.6 : (P.size || 1), lift = P.stiltH || 0;
      const y0 = P.pos.y, y1 = P.pos.y + (1.8 + lift) * S, cy = Math.min(y1, Math.max(y0, c.y));
      if (Math.hypot(c.x - P.pos.x, c.y - cy, c.z - P.pos.z) < R + 0.45 * S) return { type: 'player', id, head: false }; // a ball this big just hits you (no headshots)
    }
    for (const [id, O] of this.props || []) if (O.kind === 1 && O.mesh.position.distanceTo(c) < R + 0.55) return { type: 'prop', id }; // gas barrels go up
    for (const [id, D] of this.drones) {
      if (this.isFriendlyDrone(D)) continue;
      const sz = D.size || 1, p = D.g.position;
      if (Math.hypot(c.x - p.x, c.y - (p.y + (D.cy || 1)), c.z - p.z) < R + 0.6 * sz) return { type: 'drone', id };
    }
    return null;
  }
  surfaceNormal(p, inDir) {
    const n = new THREE.Vector3(), e = 0.25, q = p.clone().addScaledVector(inDir, -0.05);
    for (const ax of ['x', 'y', 'z']) { const a = q.clone(), b = q.clone(); a[ax] -= e; b[ax] += e; n[ax] = (this.solidAt(a) ? 1 : 0) - (this.solidAt(b) ? 1 : 0); }
    if (n.lengthSq() < 0.01) return inDir.clone().negate();
    return n.normalize();
  }
  recoil(W) { // pushed back opposite to where you aim; shoot the ground with a shotgun for a hop
    const me = this.me, d = this.eyeDir(new THREE.Vector3()), k = W.recoil * (me.size > 1.5 ? 0.5 : 1);
    me.vel.addScaledVector(d, -k);
    if (k >= 2) { me.knockT = 0.3; if (me.grounded && d.y > -0.3) me.vel.y = Math.max(me.vel.y, 2.5); me.grounded = false; }
  }
  onKnock(m) { // someone shot me: shoved away from them
    const me = this.me; if (!me?.alive || me.tank >= 0) return;
    me.vel.x += m.v[0]; me.vel.z += m.v[2]; me.vel.y = Math.max(me.vel.y, m.v[1]); me.knockT = 0.4; me.grounded = false;
  }
  // paint on the ground: a splat of the painter's colour hugging the terrain (or flat on a roof)
  onPaint(m) {
    this.paint ||= new Map();
    if (m.full) { for (const q of this.paint.values()) this.scene.remove(q.mesh); this.paint.clear(); }
    for (const id of m.del || []) { const q = this.paint.get(id); if (q) { this.scene.remove(q.mesh); q.mesh.geometry.dispose(); this.paint.delete(id); } }
    for (const [id, x, y, z, r, owner, c] of m.add || []) {
      const geo = new THREE.CircleGeometry(r, 9); geo.rotateX(-Math.PI / 2);
      const pos = geo.attributes.position, a0 = Math.random() * 6;
      for (let i = 0; i < pos.count; i++) {
        const k = i === 0 ? 1 : 0.75 + 0.35 * Math.sin(i * 2.3 + a0); pos.setX(i, pos.getX(i) * k); pos.setZ(i, pos.getZ(i) * k); // splotchy edge
        const sy = this.surfaceBelow(x + pos.getX(i), y + 0.8, z + pos.getZ(i)); // hug whatever is under each corner
        pos.setY(i, (Math.abs(sy - y) < 1.6 ? sy - y : 0) + 0.06);
      }
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: c, flatShading: true, polygonOffset: true, polygonOffsetFactor: -2 }));
      mesh.position.set(x, y, z); this.scene.add(mesh);
      this.paint.set(id, { x, y, z, r, owner, mesh });
      if (this.camera.position.distanceTo(mesh.position) < 40) for (let k = 0; k < 8; k++) this.particle(tmp.set(x, y + 0.3, z), new THREE.Color(c).getHex(), 4, 0.5, 0.8);
    }
  }
  paintMul() { // standing in paint: your own (or your team's) is fast, an enemy's is sticky
    if (!this.paint?.size) return 1;
    const p = this.me.pos;
    let mul = 1;
    for (const q of this.paint.values()) {
      if (Math.abs(p.y - q.y) > 1.5 || Math.hypot(p.x - q.x, p.z - q.z) > q.r) continue;
      const mine = q.owner === this.myId || this.inMyStack(q.owner) || this.mode !== 'versus';
      if (!mine) return 0.6;
      mul = 1.3;
    }
    return mul;
  }
  // where a blob of paint settles: march down from the hit point to the first solid thing (ground, roof, block)
  surfaceBelow(x, y, z) {
    const W = this.world; let yy = y + 0.6;
    for (let i = 0; i < 300; i++, yy -= 0.15) {
      if (W.sample(x, yy, z) > 0) return yy + 0.15;
      if (this.isBlock(x, yy, z)) return Math.floor(yy) + 1;
      for (const pi of W.panelsNear(x, z, 0.2)) { const P = W.panels[pi]; if (P.alive && x > P.min[0] && x < P.max[0] && z > P.min[2] && z < P.max[2] && yy < P.max[1] && yy > P.min[1]) return P.max[1]; }
    }
    return W.heightAt(x, z);
  }
  onPainted(m) { // the server says who got caught in a splash: show the paint on them in the painter's colour
    for (const id of m.ids) {
      if (id === this.myId) { this.cb.toast?.('🎨 You got painted: you take +30% damage for 5 s', 1600); this.me.paintedC = m.c; continue; }
      const P = this.players.get(id); if (!P) continue;
      if (!P.coat) {
        P.coat = new THREE.Group();
        const geo = new THREE.IcosahedronGeometry(1, 0);
        for (let k = 0; k < 14; k++) {
          const b = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: m.c, flatShading: true }));
          const a = Math.random() * Math.PI * 2, yy = 0.15 + Math.random() * 1.6, r = yy > 1.35 ? 0.27 : 0.3;
          b.position.set(Math.sin(a) * r, yy, Math.cos(a) * r); b.scale.setScalar(0.1 + Math.random() * 0.09); b.scale.y *= 0.6;
          P.coat.add(b);
        }
        P.av.g.add(P.coat);
      }
      P.coat.children.forEach(b => b.material.color.set(m.c));
    }
  }
  // freeze gun: ice floes on the water you can walk on
  onIce(m) {
    this.ice ||= new Map();
    if (m.full) { for (const q of this.ice.values()) this.scene.remove(q.mesh); this.ice.clear(); }
    for (const id of m.del || []) { const q = this.ice.get(id); if (q) { this.scene.remove(q.mesh); this.ice.delete(id); } }
    const wl = this.world?.water; if (wl == null) return;
    this.iceMat ||= new THREE.MeshLambertMaterial({ color: 0xe3f4ff, flatShading: true, transparent: true, opacity: 0.92 });
    for (const [id, x, z, r] of m.add || []) {
      const geo = new THREE.CylinderGeometry(r * (0.9 + Math.random() * 0.2), r, 0.22, 6); geo.rotateY(Math.random());
      const mesh = new THREE.Mesh(geo, this.iceMat); mesh.position.set(x, wl - 0.06, z); this.scene.add(mesh);
      this.ice.set(id, { x, z, r, mesh });
      if (this.camera.position.distanceTo(mesh.position) < 30) for (let k = 0; k < 4; k++) this.particle(tmp.set(x, wl + 0.3, z), 0xe3f4ff, 2, 0.4, 0.6);
    }
  }
  onIceAt(p) { if (!this.ice?.size) return false; for (const q of this.ice.values()) if (Math.hypot(p.x - q.x, p.z - q.z) < q.r + 0.2) return true; return false; }
  // smoke gun: thick clouds that hide anyone inside
  onSmoke(m) {
    this.smoke ||= new Map();
    if (m.full) { for (const q of this.smoke.values()) this.scene.remove(q.g); this.smoke.clear(); }
    for (const id of m.del || []) { const q = this.smoke.get(id); if (q) { this.scene.remove(q.g); this.smoke.delete(id); } }
    for (const [id, x, y, z, r, left] of m.add || []) {
      const g = new THREE.Group(), geo = new THREE.IcosahedronGeometry(1, 0), puffs = [];
      for (let k = 0; k < 16; k++) {
        const mat = new THREE.MeshLambertMaterial({ color: [0x9a9fa5, 0xb6bbc0, 0x868b91][k % 3], flatShading: true, transparent: true, opacity: 0, depthWrite: false });
        const b = new THREE.Mesh(geo, mat), a = Math.random() * Math.PI * 2, d = Math.random() * r * 0.75;
        b.position.set(Math.sin(a) * d, 0.8 + Math.random() * r * 0.6, Math.cos(a) * d); b.scale.setScalar(r * (0.32 + Math.random() * 0.22));
        b.userData.spin = (Math.random() - 0.5) * 0.4; g.add(b); puffs.push(b);
      }
      g.position.set(x, y, z); this.scene.add(g);
      this.smoke.set(id, { x, y, z, r, g, puffs, born: performance.now() / 1000, end: performance.now() / 1000 + left });
    }
  }
  inSmokeAt(p, pad = 0) { if (!this.smoke?.size) return false; for (const q of this.smoke.values()) if (Math.hypot(p.x - q.x, p.z - q.z) < q.r * 0.9 + pad && p.y > q.y - 1.5 && p.y < q.y + q.r * 0.85) return true; return false; }
  updateSmoke(dt) {
    if (!this.smoke?.size) return;
    const now = performance.now() / 1000;
    for (const q of this.smoke.values()) {
      const op = 0.62 * Math.min(1, (now - q.born) / 0.8, Math.max(0, (q.end - now) / 2.5));
      for (const b of q.puffs) { b.material.opacity = op; b.rotation.y += b.userData.spin * dt; b.position.y += Math.sin(now + b.id) * 0.002; }
    }
  }
  isFriendlyDrone(D) { return !!D.owner && (D.owner === this.myId || this.mode !== 'versus'); }
  // lightning gun: the enemy (or hostile robot) closest to the crosshair, within ~20 degrees
  homingTarget(o, aim, range) {
    let best = null, ba = 0.35;
    const consider = c => { const d = tmp2.copy(c).sub(o), l = d.length(); if (l > range || l < 0.5) return; const a = Math.acos(Math.min(1, d.dot(aim) / l)); if (a < ba) { ba = a; best = c.clone(); } };
    if (this.mode === 'versus') for (const [id, P] of this.players) if (P.alive && !(P.flags & 4) && !(P.flags & 128) && !this.inMyStack(id)) consider(tmp.copy(P.pos).setY(P.pos.y + 0.9 * (P.size || 1)));
    for (const D of this.drones.values()) if (!this.isFriendlyDrone(D)) consider(tmp.copy(D.g.position).setY(D.g.position.y + D.cy));
    return best;
  }
  fire() {
    const me = this.me, W = WEAPONS[this.weapon] || WEAPONS.blaster;
    if (W.melee) return this.meleeSwing(W);
    me.cd.fire = W.rate / (1 + 0.15 * (this.up.rate || 0)); me.fireRate = me.cd.fire;
    if (W.recoil) this.recoil(W); // every gun shoves you back a little (the shotgun a lot)
    if (W.ball) { this.fireBall(W); return; }
    if (W.paint || W.smoke) { this.fireProjectile(W.paint ? 'paint' : 'smoke'); if (this.vm) this.vm.kick = 1; return; }
    if (W.summon) { // mob spawner: a minion pops up where you aim (on the ground)
      const o = this.camera.position, d = this.eyeDir(new THREE.Vector3()), r = this.castRay(o, d, W.range, { players: false });
      const at = o.clone().addScaledVector(d, Math.max(0, r.t - 0.5)); at.y = this.world.heightAt(at.x, at.z);
      const muzzle = new THREE.Vector3(0.25, -0.2, -0.9).applyQuaternion(this.camera.quaternion).add(o);
      this.shotFx('summoner', muzzle, at, true); sfx.shoot('summoner'); if (this.vm) this.vm.kick = 2;
      this.net.send({ t: 'summon', p: [at.x, at.y, at.z].map(v => +v.toFixed(2)), o: [muzzle.x, muzzle.y, muzzle.z].map(v => +v.toFixed(2)) });
      return;
    }
    const spread = W.spread + (W.bloom || 0) * (me.heat || 0);
    me.heat = Math.min(1, (me.heat || 0) + (W.heat || 0)); me.lastShot = this.t;
    const o = this.camera.position.clone(), aim = this.eyeDir(new THREE.Vector3());
    const muzzle = new THREE.Vector3(0.25, -0.2, -0.9).applyQuaternion(this.camera.quaternion).add(o);
    const hits = [], ends = [];
    const lock = W.homing ? this.homingTarget(o, aim, W.range) : null; // lightning gun bends toward the nearest target
    for (let i = 0; i < W.pellets; i++) {
      const d = lock ? lock.clone().sub(o).normalize() : aim.clone();
      d.x += (Math.random() - 0.5) * spread * 2; d.y += (Math.random() - 0.5) * spread * 2; d.z += (Math.random() - 0.5) * spread * 2; d.normalize();
      let from = o, seg = d, left = W.range, start = muzzle;
      for (let b = 0; b <= (W.bounce || 0); b++) { // ricochet gun: up to 3 bounces off walls and ground
        const r = this.castRay(from, seg, left);
        const end = from.clone().addScaledVector(seg, r.t);
        ends.push([end.x, end.y, end.z].map(v => +v.toFixed(2)));
        if (r.hit && (r.hit.type === 'player' || r.hit.type === 'drone' || r.hit.type === 'block' || r.hit.type === 'prop')) hits.push(r.hit);
        this.shotFx(this.weapon, start, end, true);
        if (!W.bounce || !r.hit || r.hit.type === 'player' || r.hit.type === 'drone') break;
        left -= r.t; if (left < 1) break;
        const n = this.surfaceNormal(end, seg); seg = seg.clone().addScaledVector(n, -2 * seg.dot(n)).normalize();
        from = end.clone().addScaledVector(n, 0.05); start = from;
        for (let k = 0; k < 3; k++) this.particle(end, 0xf15bb5, 3, 0.3, 0.6);
      }
    }
    if (W.frost && this.world.water !== null && o.y > this.world.water && aim.y < -0.02) { // spraying the sea: freeze it
      const wl = this.world.water, tw = (o.y - wl) / -aim.y;
      if (tw < W.range && this.t - (this.iceSent || 0) > 0.12) {
        const r = this.castRay(o, aim, tw, { players: false });
        if (r.t >= tw - 0.3) { this.iceSent = this.t; const p = o.clone().addScaledVector(aim, tw); this.net.send({ t: 'ice', p: [+p.x.toFixed(2), +p.z.toFixed(2)] }); }
      }
    }
    if (this.weapon === 'flamer' || this.weapon === 'freezer') { if (Math.random() < 0.3) sfx.flame?.(); } else if (this.weapon === 'heal') { if (Math.random() < 0.2) sfx.heal?.(); } else sfx.shoot(this.weapon);
    if (this.vm) { this.vm.kick = this.weapon === 'sniper' || this.weapon === 'shotgun' ? 2 : this.weapon === 'minigun' || this.weapon === 'flamer' || this.weapon === 'freezer' ? 0.35 : 1; this.vm.muzzle.visible = true; this.vm.muzzleT = 0.05; }
    if (this.weapon === 'sniper' || this.weapon === 'shotgun') this.shake = Math.max(this.shake, 0.12);
    this.net.send({ t: 'shoot', o: [muzzle.x, muzzle.y, muzzle.z].map(v => +v.toFixed(2)), es: ends, hits, mode: W.modes ? W.modes[this.agMode || 0] : undefined });
  }

  // weapon-specific shot visuals (local and remote)
  shotFx(w, from, to, local) {
    const W = WEAPONS[w] || WEAPONS.blaster;
    if (W.melee) { // a white arc sweeping across in front
      const d = to.clone().sub(from).normalize(), side = v3(-d.z, 0, d.x).normalize();
      for (let k = 0; k < 9; k++) { const a = (k / 8 - 0.5) * 1.6; const p = from.clone().addScaledVector(d, 1.6 + Math.cos(a) * 0.6).addScaledVector(side, Math.sin(a) * 1.4); p.y -= 0.2 + a * 0.15; this.flame(p, 0xe0fbfc, 0.4, 0.22, 1.1, null, 0); }
      return;
    }
    if (W.grav) { // telekinesis reaching out: a green beam (it turns purple once it locks on)
      this.tracer(from, to, '#4dff91', 0.06, 0.22, 0x4dff91);
      return;
    }
    if (W.homing) { // lightning gun: a jagged electric bolt
      this.bolt(from, to, 0x9bf6ff, 0.035, 0.14);
      return;
    }
    if (W.summon) { // mob spawner: a green swirl where the minions appear
      this.tracer(from, to, '#80ffdb', 0.05, 0.25, 0x80ffdb);
      for (let k = 0; k < 14; k++) this.particle(to.clone().setY(to.y + 0.5), k % 2 ? 0x80ffdb : 0x2d6a4f, 5, 1, 1.2, null, -2);
      return;
    }
    if (W.frost) { // freeze gun: a pale blue, see-through stream of frost (twice the flamethrower's reach)
      const dir = to.clone().sub(from), len = dir.length(); dir.normalize();
      const reach = Math.min(len, 18);
      for (let k = 0; k < (local ? 5 : 4); k++) {
        const p = from.clone().addScaledVector(dir, Math.random() * 0.6);
        this.flame(p, [0xe3f4ff, 0xbde0fe, 0xa2d2ff, 0xffffff][k % 4], 1.2, 0.5, 2, dir.clone().multiplyScalar(reach / 0.5 * (0.6 + Math.random() * 0.5)), 1);
      }
      return;
    }
    if (W.flame) {
      const dir = to.clone().sub(from), len = dir.length(); dir.normalize();
      const reach = Math.min(len, 9);
      for (let k = 0; k < (local ? 5 : 4); k++) {
        const p = from.clone().addScaledVector(dir, Math.random() * 0.6);
        // flames fly forward ~reach metres over their short life, rising slightly
        this.flame(p, [0xff5d3b, 0xff8c42, 0xffd166, 0xff3b1f][k % 4], 1.5, 0.45, 2.4, dir.clone().multiplyScalar(reach / 0.45 * (0.6 + Math.random() * 0.5)), -3);
      }
      return;
    }
    this.tracer(from, to, W.color, w === 'sniper' ? 0.06 : w === 'heal' ? 0.05 : 0.035);
  }

  fireProjectile(kind) {
    const me = this.me, cam = this.camera;
    const d = this.eyeDir(new THREE.Vector3());
    let o, v;
    if (kind === 'rocket') { me.cd.rocket = 0.8; me.inv.rockets--; o = cam.position.clone().addScaledVector(d, 0.9); o.y -= 0.15; v = d.clone().multiplyScalar(40); sfx.rocket(); }
    else if (kind === 'grenade') { kind = 'mine'; me.cd.grenade = 0.6; me.inv.grenades--; o = cam.position.clone().addScaledVector(d, 0.6); v = d.clone().multiplyScalar(11).add(tmp.set(me.vel.x * 0.5, 3, me.vel.z * 0.5)); sfx.jump(); }
    else if (kind === 'nade') { me.cd.nade = 0.5; me.inv.nades--; o = cam.position.clone().addScaledVector(d, 0.6); v = d.clone().multiplyScalar(17).add(tmp.set(me.vel.x * 0.5, 4, me.vel.z * 0.5)); sfx.jump(); }
    else if (kind === 'smoke') { const W = WEAPONS.smoke; me.cd.fire = W.rate; me.fireRate = W.rate; o = cam.position.clone().addScaledVector(d, 0.8); o.y -= 0.1; v = d.clone().multiplyScalar(22).add(tmp.set(me.vel.x * 0.4, 3, me.vel.z * 0.4)); sfx.shoot('smoke'); }
    else if (kind === 'paint') { const W = WEAPONS.paint; me.cd.fire = W.rate; me.fireRate = W.rate; o = cam.position.clone().addScaledVector(d, 0.8); o.y -= 0.1; v = d.clone().multiplyScalar(24).add(tmp.set(me.vel.x * 0.4, 3, me.vel.z * 0.4)); sfx.shoot('paint'); }
    else if (kind === 'cluster') { me.cd.cluster = 1; me.inv.cluster--; o = cam.position.clone().addScaledVector(d, 0.9); o.y -= 0.15; v = d.clone().multiplyScalar(30); sfx.rocket(); }
    else { me.cd.shell = TANK.reload; o = cam.position.clone().addScaledVector(d, 3); o.y -= 1; v = d.clone().multiplyScalar(55); sfx.rocket(); sfx.boom(0.3); this.shake = Math.max(this.shake, 0.3); }
    const rid = this.myId + '-' + Math.random().toString(36).slice(2, 8);
    this.spawnRocket(rid, this.myId, o, v, kind);
    this.net.send({ t: 'rocket', rid, kind, o: [o.x, o.y, o.z], v: [v.x, v.y, v.z] });
    if (this.vm) this.vm.kick = 2;
  }

  // Teleport: to the spot you're looking at, as long as there's land there (ground, a roof or a block top)
  teleportTarget() {
    const o = this.camera.position, d = this.eyeDir(new THREE.Vector3()), S = Math.max(1, this.me.size || 1);
    const r = this.castRay(o, d, 60 * S, { players: false });
    if (!r.hit) return null;
    const p = o.clone().addScaledVector(d, Math.max(0, r.t - 0.05));
    if (!this.solidAt(tmp.copy(p).setY(p.y - 0.6))) return null; // a wall face or ceiling, not land
    if (this.solidAt(tmp.copy(p).setY(p.y + 1.2))) return null; // no room to stand
    if (this.world.water !== null && p.y < this.world.water) return null;
    if (this.world.isRing(p.x, p.z)) return null;
    return p.setY(p.y + 0.15);
  }
  useAbility() {
    const me = this.me;
    let tp = null;
    if (me.cls === 'teleport' && !(tp = this.teleportTarget())) { this.cb.toast?.('✨ Look at some land to teleport there', 1200); return; }
    let mindOn = null;
    if (me.cls === 'mind' && !(mindOn = this.mindTarget())) { this.cb.toast?.('🧠 Look at someone to take control of them', 1200); return; }
    if (me.cls === 'hook' && !(mindOn = this.mindTarget(28))) { this.cb.toast?.('⛓️ Look at someone within 28 m to hook them', 1200); return; }
    if (me.cls === 'overload') this.cb.toast?.('☢️ Overload in 1.5 s!', 1400);
    let strikeAt = null;
    if (me.cls === 'lightning') { // the bolt lands on whatever you're looking at, up to 100 m away
      const o = this.camera.position, d = this.eyeDir(new THREE.Vector3()), r = this.castRay(o, d, 100);
      strikeAt = o.clone().addScaledVector(d, r.t);
      if (!r.hit) strikeAt.y = this.world.heightAt(strikeAt.x, strikeAt.z);
    }
    me.cd.ability = COOLDOWN.ability[me.cls];
    sfx.ability();
    if (tp) {
      for (let k = 0; k < 16; k++) this.particle(tmp.copy(me.pos).setY(me.pos.y + 1), 0xc77dff, 5, 0.7);
      this.teleport(tp); me.vel.set(0, 0, 0); me.anchor = null;
      for (let k = 0; k < 16; k++) this.particle(tmp.copy(tp).setY(tp.y + 1), 0xc77dff, 5, 0.7);
    }
    if (me.cls === 'invis') this.cb.toast?.('👻 Invisible for 7 s', 1500);
    if (me.cls === 'phase') { me.phaseUntil = performance.now() / 1000 + 5; this.cb.toast?.('🌀 Intangible for 5 s: walk through walls; nothing can hurt you', 1600); }
    if (me.cls === 'grow' || me.cls === 'shrink') {
      me.sizeMode = me.cls; me.sizeUntil = performance.now() / 1000 + SIZE.time;
      for (let k = 0; k < 16; k++) this.particle(tmp.copy(me.pos).setY(me.pos.y + 1), me.cls === 'grow' ? 0xff9f1c : 0x9b5de5, 6, 0.8);
      if (me.cls === 'grow') { this.shake = Math.max(this.shake, 0.4); me.vel.y = Math.max(me.vel.y, 4); }
    }
    if (me.cls === 'shockwave' && !me.grounded) me.vel.y = Math.max(me.vel.y, 5);
    if (me.cls === 'charge') { me.chargeT = 2; this.shake = Math.max(this.shake, 0.3); }
    if (me.cls === 'superjump') { // ~16 m straight up, with a little push the way you're looking
      me.vel.y = 28; me.vel.x += -Math.sin(me.yaw) * 5; me.vel.z += -Math.cos(me.yaw) * 5;
      me.grounded = false; me.air = 1; me.anchor = null; this.shake = Math.max(this.shake, 0.25);
      for (let k = 0; k < 18; k++) this.particle(tmp.copy(me.pos), 0x9bf6ff, 7, 0.7, 1, null, 8);
    }
    const to = strikeAt || me.pos;
    this.net.send({ t: 'ability', to: [to.x, to.y, to.z], target: mindOn ?? undefined });
  }

  // ---- merged stacks: rider id -> base id
  onStacks(m) {
    const was = this.stack?.has(this.myId);
    this.stack = new Map(m.list);
    if (this.me?.lentJet && !this.inMyStack(this.me.lentFrom)) this.me.lentJet = false; // the rider whose jetpack was lifting us got off
    if (was && !this.stack.has(this.myId) && this.me) { this.me.vel.set(0, 5, 0); this.me.air = 1; } // hop off
  }
  posOf(id) { return id === this.myId ? this.me?.pos : this.players.get(id)?.pos; }
  stackPos(id, depth = 0) {
    const base = this.stack?.get(id);
    if (base === undefined || depth > 8) return this.posOf(id);
    const bp = this.stackPos(base, depth + 1); if (!bp) return this.posOf(id);
    const B = base === this.myId ? this.me : this.players.get(base);
    const h = B?.stiltH || 0, S = B?.size || 1; // ride on top of the base's head, even when it has grown or shrunk
    return (this._sp || (this._sp = new THREE.Vector3())).set(bp.x, bp.y + (1.75 + h) * S, bp.z);
  }
  riders(id) { let n = 0; for (const b of this.stack?.values() || []) if (b === id) n++; return n; }
  nearestPlayer(range) {
    let best = null, bd = range;
    for (const P of this.players.values()) {
      if (!P.alive || (P.flags & 8) || P.tank >= 0) continue;
      const d = Math.hypot(P.pos.x - this.me.pos.x, P.pos.z - this.me.pos.z);
      if (d < bd && Math.abs(P.pos.y - this.me.pos.y) < 4) { bd = d; best = P; }
    }
    return best;
  }

  // radar contacts relative to me: [dx, dz, dy, kind, color]
  radar() {
    const me = this.me, out = [];
    if (!me) return out;
    const add = (p, kind, color) => out.push([p.x - me.pos.x, p.z - me.pos.z, p.y - me.pos.y, kind, color]);
    for (const P of this.players.values()) if (P.alive && !(P.flags & 8) && P.tank < 0 && !(P.flags & 128)) add(P.pos, 'p', P.color);
    for (const D of this.drones.values()) add(D.g.position, 'd', '#ff2244');
    if (this.tanks) for (const T of this.tanks) if (T.alive !== false) add(T.g.position, T.driver ? 'T' : 't', T.driver ? (this.players.get(T.driver)?.color || '#ccc') : '#9aa');
    if (this.pickups) for (const P of this.pickups) if (P.active) add(P.sp, 'i', '#ffd166');
    if (this.consoles) for (const C of this.consoles) if (C.mine && !C.solved) add(C.grp.position, 'c', '#06d6a0');
    if (this.core) add(this.core.g.position, 'c', '#4dd8ff');
    if (this.marks) for (const M of this.marks.values()) if (!M.m.done && !(M.k === 'post' && M.m.on) && !(M.k === 'rod' && M.m.pct >= 100)) add(M.g.position, 'c', M.m.c || '#ffd166');
    return out;
  }

  spreadPx() { // how far from the centre shots can land, in screen pixels (for the reticle)
    const W = WEAPONS[this.weapon] || WEAPONS.blaster;
    if (this.me.tank >= 0 || W.melee || W.grav || W.beam) return 4;
    const a = (W.spread + (W.bloom || 0) * (this.me.heat || 0)) * 1.25;
    return 4 + Math.tan(a) / Math.tan(this.camera.fov * Math.PI / 360) * innerHeight / 2;
  }
  cooldowns() {
    const me = this.me;
    return {
      fire: me.fireRate ? Math.max(0, me.cd.fire / me.fireRate) : 0, heat: me.heat || 0, spread: this.spreadPx(), abilityS: Math.max(0, me.cd.ability),
      rocket: Math.max(0, me.cd.rocket / 0.8),
      ability: Math.max(0, me.cd.ability / COOLDOWN.ability[me.cls]),
      grapple: me.anchor ? 1 : 0,
      grappleCd: me.anchor ? me.grappleT / GRAPPLE.time : Math.max(0, me.cd.grapple / GRAPPLE.cooldown),
      sec: me.sec, secActive: !!(me.anchor || me.gliding || me.biking || me.jetting || me.jetOn || me.stilts),
      secCd: me.sec === 'grapple' ? (me.anchor ? me.grappleT / GRAPPLE.time : Math.max(0, me.cd.grapple / GRAPPLE.cooldown)) : me.sec === 'jetpack' ? 1 - me.fuel / SEC.jetpack.fuel : 0, overheat: !!me.overheat,
      inv: me.inv, tank: me.tank, haste: Math.max(0, me.haste),
      tankHp: me.tank >= 0 ? this.tanks[me.tank]?.hp : 0,
    };
  }

  // grey out terminals whose module is defused
  markConsoles(modules) {
    for (const c of this.consoles || []) {
      const m = modules.find(x => x.id === c.mid);
      if (!c.mine || !m) continue;
      c.solved = m.solved;
      if (c.beam) c.beam.visible = !m.solved;
      if (m.solved) c.screen.material.color.set(0x335544);
    }
  }

  nearConsole() {
    if (!this.consoles || !this.me) return null;
    let best = null, bd = 4.5;
    for (const c of this.consoles) {
      if (!c.mine) continue;
      const d = Math.hypot(this.me.pos.x - c.pos[0], this.me.pos.z - c.pos[2]);
      if (d < bd && Math.abs(this.me.pos.y - c.pos[1]) < 5) { bd = d; best = c; }
    }
    return best;
    return null;
  }

  // ---------------------------------------------------------------- frame
  loop() {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    const nowT = performance.now(); const dt = Math.min(0.05, (nowT - this.lastT) / 1000); this.lastT = nowT;
    this.t += dt;
    const cam = this.camera;
    if (this.myId && !this.spectator) {
      this.updateLocal(dt);
      const me = this.me;
      const spin = me.anim ? moveSpin(me.anim.kind, Math.min(1, me.anim.t / me.anim.dur)) : [0, 0, 0];
      if (me.alive) {
        const r = tmp.copy(me.prev).lerp(me.pos, this.acc / STEP);
        const seat = me.tank >= 0 ? vehicleEye(this.tanks?.[me.tank]?.heli, me.yaw, me.pitch) : null; // in a helicopter you sit in the cockpit
        if (seat) { r.x += seat.x; r.z += seat.z; }
        const ty = r.y + (seat ? seat.y : (EYE + (me.stiltH || 0)) * (me.size || 1)) - spin[2] + Math.sin(me.bob * 2.2) * 0.04;
        // smooth small vertical corrections (steps, collision nudges); snap on big moves
        this.camY = this.camY === null || Math.abs(ty - this.camY) > 1.2 ? ty : this.camY + (ty - this.camY) * Math.min(1, dt * 25);
        cam.position.set(r.x, this.camY, r.z);
      } else if (this.deathPos) {
        cam.position.lerp(tmp.copy(this.deathPos).add(tmp2.set(0, 7, 0)), dt * 2);
      }
      cam.rotation.set(me.pitch + spin[0], me.yaw, spin[1], 'YXZ');
      if (this.view) { // seeing through a mind-controlled player's eyes
        const P = this.players.get(this.view), pp = this.puppets?.get(this.view);
        if (P && pp) { cam.position.copy(P.pos); if (P.tank >= 0) cam.position.add(vehicleEye(this.tanks?.[P.tank]?.heli, pp.yaw, pp.pitch)); else cam.position.y += EYE * (P.size || 1); cam.rotation.set(pp.pitch, pp.yaw, 0, 'YXZ'); }
      }
      if (this.shake > 0) { cam.rotation.x += (Math.random() - 0.5) * this.shake * 0.1; cam.rotation.y += (Math.random() - 0.5) * this.shake * 0.1; this.shake -= dt * 2; }
      if (this.vm) {
        this.vm.kick = Math.max(0, this.vm.kick - dt * 10);
        this.vm.g.position.set(0.17 + Math.sin(me.bob * 1.1) * 0.008, -0.16 + Math.abs(Math.cos(me.bob * 1.1)) * 0.01, -0.36 + this.vm.kick * 0.03);
        this.vm.g.rotation.x = this.vm.kick * 0.12;
        if (this.vm.swingT > 0) { this.vm.swingT -= dt; const k = 1 - Math.max(0, this.vm.swingT) / 0.28; this.vm.g.rotation.set(-0.6 + k * 0.4, 1.2 - k * 2.4, 0.6 - k * 0.6); }
        else if (this.weapon === 'sword') this.vm.g.rotation.set(0.25 + this.vm.kick * 0.12, 0, 0.35);
        this.vm.g.visible = me.alive && me.tank < 0 && !this.view;
        if (this.vm.muzzleT > 0) { this.vm.muzzleT -= dt; if (this.vm.muzzleT <= 0) this.vm.muzzle.visible = false; }
        if (this.vm.spin) this.vm.spin.rotation.z += dt * (this.controls.fire ? 30 : 2);
      }
      this.sendT -= dt;
      if (this.sendT <= 0) {
        this.sendT = 0.05;
        const a = me.anchor;
        const st = { t: 's', p: [+me.pos.x.toFixed(2), +me.pos.y.toFixed(2), +me.pos.z.toFixed(2)], y: +me.yaw.toFixed(3), x: +me.pitch.toFixed(3), g: a ? [+a.x.toFixed(2), +a.y.toFixed(2), +a.z.toFixed(2)] : 0, a: me.anim ? ANIM_CODE[me.anim.kind] : 0, e: +(this.camera.position.y - me.pos.y).toFixed(2), s2: me.gliding ? 1 : me.jetting ? 2 : me.biking ? 3 : me.stiltH > 0.05 ? 4 : 0 };
        const key = JSON.stringify(st), now = performance.now();
        if (key !== this.lastSt || now - (this.lastStAt || 0) > 1000) { this.net.send(st); this.lastSt = key; this.lastStAt = now; } // nothing changed: skip (but keep a 1 s heartbeat)
      }
      this.updateRope(dt);
      if (this.rig) {
        this.rig.position.copy(tmp.copy(me.prev).lerp(me.pos, this.acc / STEP)); this.rig.rotation.y = me.yaw;
        this.rigGear.wing.visible = me.gliding && me.alive; this.rigGear.bike.visible = me.biking && me.alive;
      }
      // pickups: touch to collect
      if (me.alive && this.pickups) for (let i = 0; i < this.pickups.length; i++) {
        const P = this.pickups[i];
        if (!P.active || this.t < P.tryT) continue;
        if (Math.hypot(P.sp.x - me.pos.x, P.sp.y - me.pos.y - 1, P.sp.z - me.pos.z) < (me.tank >= 0 ? 2.8 : 1.8)) { P.tryT = this.t + 0.6; this.net.send({ t: 'pickup', i }); }
      }
    } else {
      // spectator orbit
      const a = this.t * 0.06;
      cam.position.set(CX + Math.cos(a) * 215, 120, CZ + Math.sin(a) * 215);
      cam.lookAt(CX, 12, CZ);
    }
    if (this.view && !this.selfAv && this.myColor) { this.selfAv = this.makeAvatar(this.myColor, this.myModel); this.scene.add(this.selfAv.g); }
    if (this.selfAv) { const on = !!this.view && this.me?.alive; this.selfAv.g.visible = on; if (on) { this.selfAv.g.position.copy(this.me.pos); this.selfAv.g.rotation.y = this.me.yaw; } }
    const rwk = this.rw ? this.rwStep() : null; // rewind playback position for everyone else
    if (this.rewindFx > 0) { this.rewindFx -= dt * 1.2; document.body.style.setProperty('--rewind', Math.max(0, this.rewindFx).toFixed(2)); }
    // remote players
    const k = 1 - Math.exp(-14 * dt);
    const rt = this.clockOff === undefined ? Infinity : (performance.now() / 1000 - this.clockOff - INTERP_DELAY) / TICK; // render tick
    this.renderTick = rt;
    this.groundFn ||= (x, z) => this.world.heightAt(x, z);
    for (const P of this.players.values()) {
      P.alive = !P.first && !!(P.flags & 1);
      const rwp = rwk !== null && rwk >= 0 ? this.rwPos(this.rw.frames, P.id, rwk, tmp2) : null;
      const vis = (P.alive || !!rwp) && P.tank < 0;
      P.av.g.visible = vis && P.id !== this.view; // don't draw the head you're looking out of
      if (!vis) {
        P.rope.visible = false;
        if (P.alive && P.tank >= 0 && P.track) { P.iy = P.track.sample(rt, P.pos, this.groundFn); P.yaw = P.iy; } // driving: keep following them so their tank or helicopter moves
        continue;
      }
      const before = P.pos.clone();
      if (rwp) P.pos.copy(rwp); // sliding backwards through time
      else if (P.track) P.iy = P.track.sample(rt, P.pos, this.groundFn); else P.pos.lerp(P.target, k);
      if (this.stack?.has(P.id)) { const sp = this.stackPos(P.id); if (sp) P.pos.copy(sp); }
      if (P.track) P.yaw = P.iy; else { let dy = P.ty - P.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); P.yaw += dy * k; }
      { const want = (P.flags & 16 ? SIZE.grow : P.flags & 32 ? SIZE.shrink : 1) * (performance.now() / 1000 < (P.bigUntil || 0) ? P.bigS || 1 : 1); P.size = (P.size || 1) + (want - (P.size || 1)) * Math.min(1, dt * 5); }
      P.av.g.position.copy(P.pos); P.av.g.rotation.y = P.yaw; P.av.g.scale.setScalar(P.size);
      P.av.head.rotation.x = P.pitch || 0;
      if (P.animS) {
        P.animS.t += dt;
        const k = Math.max(0, Math.min(1, P.animS.t / P.animS.dur)), sp = moveSpin(P.animS.kind, k);
        P.av.inner.rotation.set(-sp[0], 0, sp[1]);
        if (k >= 1) { P.animS = null; P.av.inner.rotation.set(0, 0, 0); }
      }
      const sp = before.distanceTo(P.pos) / Math.max(dt, 1e-3);
      P.walk += sp * dt * 3;
      P.av.legL.rotation.x = Math.sin(P.walk) * Math.min(1, sp / 4) * 0.7; P.av.legR.rotation.x = -P.av.legL.rotation.x;
      if (P.av.armL) P.av.armL.rotation.x = -P.av.legL.rotation.x * 0.8; // arms swing with the stride (the gun arm stays up)
      P.shield.visible = !!(P.flags & 2);
      P.gear.wing.visible = P.sec2 === 1; P.gear.flame.visible = P.sec2 === 2; P.gear.bike.visible = P.sec2 === 3; P.stiltH = stepStilt(P.stiltH || 0, P.sec2 === 4, dt);
      P.gear.stilts.visible = P.stiltH > 0.02; P.gear.stilts.children.forEach(c => c.scale.y = P.stiltH + 0.15);
      P.av.inner.position.y = 0.9 + P.stiltH; P.label.position.y = 2.25 + P.stiltH; P.hpBar.position.y = 1.98 + P.stiltH;
      { const ph = !!(P.flags & 512); if (ph !== !!P.phased) { P.phased = ph; P.av.g.traverse(o => { if (o.material && o !== P.label && !o.userData.noFade) { o.material.userData.op ??= o.material.opacity; o.material.userData.wasT ??= o.material.transparent; o.material.transparent = ph || o.material.userData.wasT; o.material.opacity = ph ? 0.3 : (o.material.userData.op ?? 1); } }); } }
      if (P.coat) P.coat.visible = !!(P.flags & 256) && !(P.flags & 128); // painted: splotches of the painter's colour, takes +30%
      if (P.label && this.smoke?.size) P.label.visible = !(P.flags & 128) && !(this.inSmokeAt(tmp.copy(P.pos).setY(P.pos.y + 1)) && P.pos.distanceTo(this.camera.position) > 3); // hidden in smoke
      else if (P.label && P.smokeHid !== false) P.label.visible = !(P.flags & 128);
      P.smokeHid = !!this.smoke?.size;
      P.hpBar.visible = P.label.visible && P.alive !== false; if (P.hpBar.visible) setHealthBar(P.hpBar, (P.hp || 0) / (P.passive === 'tough' ? 140 : 100));
      if ((P.flags & 64) && Math.random() < 0.7) this.flame(tmp.copy(P.pos).setY(P.pos.y + (0.4 + Math.random() * 1.3) * (P.size || 1)), Math.random() < 0.5 ? 0xff5d3b : 0xffa62b, 1.2, 0.5, 1.6 * (P.size || 1), null, -4);
      if (P.sec2 === 2 && Math.random() < 0.4) this.particle(tmp.copy(P.pos).setY(P.pos.y + 0.3), 0xffa62b, 2, 0.4, 0.7);
      if (!P.animS) P.av.inner.rotation.x = P.sec2 === 1 ? -1.1 : 0;
      P.av.mat.transparent = !!(P.flags & 4); P.av.mat.opacity = (P.flags & 4) ? 0.35 : 1;
      if (P.grap) {
        const a = tmp.copy(P.pos).setY(P.pos.y + 1.1), b = tmp2.set(...P.grap);
        const len = a.distanceTo(b);
        P.rope.visible = true; P.rope.scale.set(1, len, 1); P.rope.position.copy(a).lerp(b, 0.5);
        P.rope.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
      } else P.rope.visible = false;
    }
    for (const [did, D] of this.drones) {
      if (rwk !== null && rwk >= 0 && this.rwPos(this.rw.dframes, did, rwk, tmp2)) D.g.position.copy(tmp2);
      else if (D.track) D.track.sample(rt, D.g.position, D.fly ? null : this.groundFn); else D.g.position.lerp(D.target, k);
      if (D.fly) {
        D.ring.rotation.z += dt * 4;
        D.g.position.y += Math.sin(this.t * 3 + D.g.id) * 0.01;
        D.body.lookAt(this.camera.position);
      } else {
        D.body.rotation.y += (((D.yaw - D.body.rotation.y + Math.PI * 3) % (Math.PI * 2)) - Math.PI) * Math.min(1, dt * 6);
        const moving = D.track ? D.track.s.length > 1 && D.track.s[D.track.s.length - 1].tk >= rt - 1 && (D.track.s.at(-1).x !== D.track.s.at(-2).x || D.track.s.at(-1).z !== D.track.s.at(-2).z) : D.g.position.distanceToSquared(D.target) > 0.0004;
        D.walk = (D.walk || 0) + dt * (moving ? 7 : 0);
        if (D.legs) { D.legs[0].rotation.x = Math.sin(D.walk) * 0.5; D.legs[1].rotation.x = -Math.sin(D.walk) * 0.5; }
        if (D.blink) D.blink.material.color.setHex(Math.sin(this.t * 12) > 0 ? 0xff2244 : 0x330000);
      }
      if (D.barWrap) D.barWrap.quaternion.copy(this.camera.quaternion);
    }
    if (this.marks) for (const M of this.marks.values()) if (M.spin) { M.spin.rotation.y += dt * 1.5; if (M.k === 'gem') M.spin.position.y = 1.3 + Math.sin(this.t * 2) * 0.25; }
    if (this.core) { this.core.crystal.rotation.y += dt * 0.8; this.core.crystal.position.y = this.core.baseY + Math.sin(this.t * 1.5) * 0.3; }
    for (const T of this.tanks || []) {
      T.g.visible = T.alive;
      if (!T.alive) continue;
      let yaw = T.yaw, tilt = 0;
      if (T.driver === this.myId && this.me.tank === T.i) { T.g.position.copy(tmp.copy(this.me.prev).lerp(this.me.pos, this.acc / STEP)); yaw = this.me.yaw; tilt = this.me.pitch; }
      else if (T.driver && this.players.get(T.driver)?.alive) { const P = this.players.get(T.driver); T.g.position.copy(P.pos); yaw = P.yaw; tilt = P.pitch || 0; }
      else if (T.track) yaw = T.track.sample(rt, T.g.position, this.groundFn);
      else T.g.position.lerp(T.target, k);
      if (T.heli) { T.g.rotation.order = 'YXZ'; T.tilt = (T.tilt || 0) + ((T.driver ? Math.max(-HELI_SEAT.tilt, Math.min(HELI_SEAT.tilt, tilt)) : 0) - (T.tilt || 0)) * Math.min(1, dt * 8); T.g.rotation.set(T.tilt, yaw, 0); { const mine = T.driver === this.myId && this.me.tank === T.i; T.g.userData.rotor.visible = !mine; T.g.userData.cockpit.visible = mine; } } // the nose follows where the pilot looks (the rotor overhead is hidden from the pilot so it never blocks the view)
      else T.g.rotation.y = yaw;
      if (T.heli) { const sp = T.driver ? 28 : (T.spin = Math.max(0, (T.spin ?? 0) - dt * 6)); T.g.userData.rotor.rotation.y += sp * dt; T.g.userData.tail.rotation.x += sp * 1.5 * dt; if (T.driver) T.spin = 28; }

    }
    if (this.mineObjs) for (const o of this.mineObjs.values()) { // armed mines blink red, fast for the owner's
      const on = o.armed ? Math.sin(this.t * (o.owner === this.myId ? 10 : 5)) > 0.3 : true;
      o.g.userData.led.material.color.setHex(o.armed ? (on ? 0xff2244 : 0x330000) : 0xffd166);
    }
    if (this.pickups) for (const P of this.pickups) if (P.active) { P.mesh.rotation.y += dt * 2; P.mesh.position.y = Math.sin(this.t * 3 + P.sp.x) * 0.15; }
    this.updateRockets(dt);
    this.updateParticles(dt); this.updateBeams();
    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i]; f.t += dt;
      const kk = Math.min(1, f.t / f.dur); f.update(kk);
      if (kk >= 1) { f.end(); this.fx.splice(i, 1); }
    }
    for (const r of this.padRings) { r.position.y += Math.sin(this.t * 4) * 0.004; r.rotation.y += dt; }
    if (this.consoles) for (const c of this.consoles) if (c.mine && !c.solved) c.screen.material.color.setHSL(0.45, 0.8, 0.4 + Math.sin(this.t * 4) * 0.1);
    this.clouds.position.x = (this.t * 1.5) % 80;
    if (this.waterMesh) this.waterMesh.position.y = this.world.water + Math.sin(this.t * 0.8) * 0.12;
    this.sky.position.copy(cam.position);
    this.cb.frame?.(dt);
    if (this.autoScale) {
      this.fpsT += dt; this.fpsN++;
      if (this.fpsT > 2) {
        const fps = this.fpsN / this.fpsT; this.fpsT = 0; this.fpsN = 0;
        let s = this.scale;
        if (fps < 40) s = Math.max(this.minScale, s * 0.82);
        else if (fps > 57) s = Math.min(this.maxScale, s * 1.08);
        if (Math.abs(s - this.scale) > 0.02) { this.scale = s; this.renderer.setPixelRatio(s); this.resize(); }
      }
    }
    // underwater: everything tinted blue, short murky fog
    this.updateSmoke(dt);
    this.updateBalls(dt);
    { const under = this.waterMesh && cam.position.y < this.waterMesh.position.y - 0.05 ? 'water' : this.inSmokeAt(cam.position) ? 'smoke' : false; // inside smoke: you can barely see past your hand
      if (under !== this.under) {
        const F = this.scene.fog;
        if (!this.under) this._fog = [F.color.getHex(), F.near, F.far];
        if (under === 'water') { F.color.setHex(0x1b6a9c); F.near = 1; F.far = 34; }
        else if (under === 'smoke') { F.color.setHex(0x9a9fa5); F.near = 0.3; F.far = 5; }
        else if (this._fog) { F.color.setHex(this._fog[0]); F.near = this._fog[1]; F.far = this._fog[2]; }
        this.under = under;
        document.body.classList.toggle('underwater', under === 'water'); document.body.classList.toggle('insmoke', under === 'smoke');
      } }
    if (this.me?.burning && this.me.alive && Math.random() < 0.5) { // you're on fire: flames lick up in front of you
      const f = this.eyeDir(tmp2); this.flame(tmp.copy(cam.position).addScaledVector(f, 1.1).add(tmp2.set((Math.random() - 0.5) * 1.4, -0.9, (Math.random() - 0.5) * 1.4)), Math.random() < 0.5 ? 0xff5d3b : 0xffa62b, 0.8, 0.45, 1.4, null, -5);
    }
    document.body.classList.toggle('burning', !!(this.me?.burning && this.me.alive));
    document.body.classList.toggle('phasing', !!this.me && performance.now() / 1000 < (this.me.phaseUntil || 0));
    document.body.classList.toggle('invisible', !!(this.me?.invis && this.me.alive));
    if (!this.spectator) this.updateSeeThrough(cam);
    if (this.spectator && this.split !== false && this.players.size) this.renderSplit();
    else { if (this.splitBox) this.splitBox.style.display = 'none'; this.renderer.render(this.scene, cam); }
  }

  // Anything right in front of the camera that would blind you turns see-through: the vehicle you're in,
  // a building wall or floor the camera has poked into (giants, stilts, flips), and blocks.
  updateSeeThrough(cam) {
    const c = cam.position, me = this.me;
    const fade = (obj, on, op) => { if (!obj || !!obj.userData.faded === on) return; obj.userData.faded = on; obj.traverse(o => { if (!o.material || o.userData.noFade) return; o.material.userData.op ??= o.material.opacity; o.material.userData.wasT ??= o.material.transparent; o.material.transparent = on || o.material.userData.wasT; o.material.opacity = on ? op : o.material.userData.op; o.material.depthWrite = !on; }); };
    for (const T of this.tanks || []) fade(T.g, T.i === me?.tank && T.alive, 0.22);
    // only things between your body and the camera (the camera poking through a wall, floor or block as a giant,
    // on stilts or pressed up against it) turn see-through; walls out in front of you stay solid
    const pts = [];
    if (me && me.alive) {
      const S = me.tank >= 0 ? 1 : (me.size || 1), bx = me.pos.x, by = me.pos.y + 0.9 * S, bz = me.pos.z;
      const L = Math.hypot(c.x - bx, c.y - by, c.z - bz), n = Math.max(1, Math.ceil(L / 0.2));
      for (let k = 1; k <= n; k++) { const f = k / n; pts.push([bx + (c.x - bx) * f, by + (c.y - by) * f, bz + (c.z - bz) * f]); }
    }
    const hit = new Set(), e = 0.03;
    for (const [x, y, z] of pts) for (const pi of this.world.panelsNear(x, z, 0.1)) {
      const P = this.world.panels[pi];
      if (x > P.min[0] - e && x < P.max[0] + e && y > P.min[1] - e && y < P.max[1] + e && z > P.min[2] - e && z < P.max[2] + e) hit.add(P.b);
    }
    if (!this.bMatT) { this.bMatT = this.bMat.clone(); this.bMatT.transparent = true; this.bMatT.opacity = 0.3; this.bMatT.depthWrite = false; }
    this.bMeshes?.forEach((m, i) => { if (m) m.material = hit.has(i) ? this.bMatT : this.bMat; });
    if (this.blockMesh) {
      const inB = pts.some(([x, y, z]) => this.isBlock(x, y, z));
      const m = this.blockMesh.material; if (m.transparent !== inB) { m.transparent = inB; m.opacity = inB ? 0.35 : 1; m.depthWrite = !inB; m.needsUpdate = true; }
    }
  }
  // Spectator split screen: every player's own first-person view, tiled across the host screen.
  renderSplit() {
    const list = [...this.players.values()].filter(P => !(P.flags & 8) || P.alive).sort((a, b) => a.id - b.id).slice(0, 8);
    if (!list.length) { this.renderer.render(this.scene, this.camera); return; }
    const n = list.length, cols = n <= 2 ? n : n <= 4 ? 2 : n <= 6 ? 3 : 4, rows = Math.ceil(n / cols);
    const W = innerWidth, H = innerHeight, cw = Math.floor(W / cols), ch = Math.floor(H / rows);
    const cam = this.splitCam ||= new THREE.PerspectiveCamera(75, 1, 0.05, 700);
    cam.aspect = cw / ch; cam.updateProjectionMatrix();
    if (!this.splitBox) { this.splitBox = document.createElement('div'); this.splitBox.id = 'splitBox'; document.body.appendChild(this.splitBox); }
    this.splitBox.style.display = '';
    const R = this.renderer; R.setScissorTest(true);
    let html = '';
    list.forEach((P, i) => {
      const c = i % cols, r = Math.floor(i / cols), x = c * cw, y = H - (r + 1) * ch;
      const veh = P.tank >= 0 ? this.tanks?.[P.tank] : null;
      cam.position.copy(P.av.g.position); if (veh) cam.position.add(vehicleEye(veh.heli, P.av.g.rotation.y, P.pitch)); else cam.position.y += (1.6 + (P.stiltH || 0)) * (P.size || 1);
      cam.rotation.set(P.pitch || 0, P.av.g.rotation.y, 0, 'YXZ'); cam.updateMatrixWorld();
      const vis = P.av.g.visible; P.av.g.visible = false; // don't see the inside of your own head
      if (veh) this.fadeObj(veh.g, true, 0.22);
      R.setViewport(x, y, cw, ch); R.setScissor(x, y, cw, ch); R.render(this.scene, cam);
      P.av.g.visible = vis; if (veh) this.fadeObj(veh.g, false);
      html += `<div style="left:${x}px;top:${r * ch}px;width:${cw - 4}px;height:${ch - 4}px;border-color:${P.color}"><span style="background:${P.color}">${String(P.name).replace(/[<>&]/g, '')}${P.alive ? '' : ' 💀'} · ${Math.max(0, Math.round(P.hp || 0))}♥</span><i>+</i></div>`;
    });
    R.setScissorTest(false); R.setViewport(0, 0, W, H);
    if (this.splitHtml !== html) { this.splitHtml = html; this.splitBox.innerHTML = html; }
  }
  fadeObj(obj, on, op = 0.25) { obj.traverse(o => { if (!o.material || o.userData.noFade) return; o.material.userData.op ??= o.material.opacity; o.material.userData.wasT ??= o.material.transparent; o.material.transparent = on || o.material.userData.wasT; o.material.opacity = on ? op : o.material.userData.op; }); }
  updateRope() {
    const me = this.me;
    if (!this.myRope) {
      this.myRope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1, 3), new THREE.MeshBasicMaterial({ color: 0xffd166 }));
      this.scene.add(this.myRope);
    }
    if (!me.anchor || !me.alive) { this.myRope.visible = false; return; }
    const a = new THREE.Vector3(0.3, -0.3, -0.5).applyQuaternion(this.camera.quaternion).add(this.camera.position);
    const b = me.anchor;
    this.myRope.visible = true;
    this.myRope.scale.set(1, a.distanceTo(b), 1);
    this.myRope.position.copy(a).lerp(b, 0.5);
    this.myRope.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tmp.copy(b).sub(a).normalize());
  }

  // project a world point to screen; returns {x,y,behind}
  project(p) {
    const v = tmp.set(...p).project(this.camera);
    const behind = v.z > 1;
    return { x: (v.x * 0.5 + 0.5) * innerWidth, y: (-v.y * 0.5 + 0.5) * innerHeight, behind };
  }
}

function p_outside(p) { return p.x < -10 || p.z < -10 || p.x > SX + 10 || p.z > SZ + 10 || p.y < -5 || p.y > SY + 60; }
