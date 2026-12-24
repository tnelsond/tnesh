import { startMdns } from './mdns.js';
import { makeAdventure } from './adventure.js';
import { CHAPTERS } from './shared/campaign.js';
import zlib from 'zlib';
import http from 'node:http';
import https from 'node:https';
import tls from 'node:tls';
import { domainTls } from './domain-tls.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { World, randomSpawn, mulberry32, MAP_IDS, CX, CZ, SX, SZ } from './shared/world.js';
import * as Puz from './shared/puzzles.js';
import { WEAPONS, WEAPON_IDS } from './shared/weapons.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8080;
const MAX_PLAYERS = 8;

function lanIP() {
  // the Android app writes the Wi-Fi / hotspot address here (Android hides it from Node, and the phone also has a mobile-data address nobody can reach)
  if (process.env.LAN_IP_FILE) try { const ip = fs.readFileSync(process.env.LAN_IP_FILE, 'utf8').trim(); if (ip) return ip; } catch {}
  let best = null;
  try {
    for (const [name, list] of Object.entries(os.networkInterfaces()))
      for (const a of list || []) if (a.family === 'IPv4' && !a.internal) {
        if (/^(wlan|ap|swlan|en|eth|wl)/.test(name)) return a.address; // prefer Wi-Fi / ethernet
        best ||= a.address;
      }
  } catch {}
  return best || 'localhost';
}
// a friendly LAN name: phones can open http://tnesh.local:8080/ (set TNESH_NAME to change it, TNESH_NAME=off to disable)
const MDNS_NAME = process.env.TNESH_NAME || process.env.PARTY_NAME || 'tnesh';
const LOCAL_NAME = MDNS_NAME === 'off' ? null : startMdns(MDNS_NAME, lanIP);
const HTTPS_PORT = PORT === 8080 ? 8443 : PORT + 1000;
let httpsUp = false;
const httpUrl = () => `http://${lanIP()}:${PORT}/`;
// JOIN_HTTPS=1 (the Android app sets it): the QR code and join link go to the HTTPS copy, which has tilt / gyro controls
// With a trusted domain set up (domain-tls.js), the link is https://192-168-1-9.<domain>:8443/ and phones show no certificate warning.
let DT = null;
const joinUrl = () => {
  if (!process.env.JOIN_HTTPS || !httpsUp) return httpUrl();
  const ip = lanIP();
  return `https://${DT?.hostFor(ip) || ip}:${HTTPS_PORT}/`;
};

// ---------------- static files ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const MOUNTS = [
  ['/vendor/', path.join(ROOT, 'node_modules/three/build')],
  ['/shared/', path.join(ROOT, 'shared')],
  ['/', path.join(ROOT, 'public')],
];
const server = http.createServer(async (req, res) => {
  let url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/qr.svg') {
    const svg = await QRCode.toString(joinUrl(), { type: 'svg', margin: 1, color: { dark: '#1b1b2f', light: '#ffffff' } });
    res.writeHead(200, { 'Content-Type': MIME['.svg'] }); return res.end(svg);
  }
  if (url === '/qr.png') { // for the Android app's screen
    const png = await QRCode.toBuffer(joinUrl(), { type: 'png', margin: 1, width: 480, color: { dark: '#1b1b2f', light: '#ffffff' } });
    res.writeHead(200, { 'Content-Type': MIME['.png'], 'Cache-Control': 'no-cache' }); return res.end(png);
  }
  if (url === '/favicon.ico') { res.writeHead(200, { 'Content-Type': MIME['.svg'] }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M5 0L10 9H0z" fill="#06d6a0"/></svg>'); }
  if (url === '/tls-check' && ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress)) { DT?.check(); res.writeHead(204); return res.end(); } // the Android app saved new settings
  if (url === '/info') { res.writeHead(200, { 'Content-Type': MIME['.json'] }); return res.end(JSON.stringify({ url: joinUrl(), local: LOCAL_NAME ? `http://${LOCAL_NAME}:${PORT}/` : null, tls: DT ? { status: DT.state.status, message: DT.state.message } : null })); }
  if (url === '/') url = '/index.html';
  if (url === '/host') url = '/host.html';
  for (const [prefix, dir] of MOUNTS) {
    if (!url.startsWith(prefix)) continue;
    const file = path.normalize(path.join(dir, url.slice(prefix.length)));
    if (!file.startsWith(dir)) break;
    return fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  }
  res.writeHead(404); res.end('not found');
});

// ---------------- state ----------------
const COLORS = ['#ef476f', '#ffd166', '#06d6a0', '#118ab2', '#f78c6b', '#9b5de5', '#00f5d4', '#f15bb5'];
const PASSIVES = ['none', 'waterwalk', 'climb', 'xray', 'fireproof', 'blastproof', 'bulletproof', 'heavy', 'chill', 'jammer', 'lifesteal', 'regen', 'doublejump', 'quick', 'tough', 'headhunter', 'mindshield', 'hitter'];
// on-hit passives: Chill slows whoever you shoot; Jammer shuts off their special ability for half a second
const NULL_FX = ['growUntil', 'shrinkUntil', 'invisUntil', 'shieldUntil', 'chargeUntil', 'phaseUntil'];
function onHitPassive(p, v, t) {
  if (p.passive === 'chill') { v.slowUntil = t + 1; if (v.ws) send(v.ws, { t: 'debuff', kind: 'slow', dur: 1 }); }
  if (p.passive === 'jammer') jam(v, t, 0.5);
}
// shut off someone's special ability for a while (Jammer passive, Null Field ability)
function jam(v, t, dur) {
  v.saved ||= {};
  for (const k of NULL_FX) if (v[k] > t) { v.saved[k] = v[k]; v[k] = 0; } // switched off for now, back on when the jam wears off
  v.nullUntil = Math.max(v.nullUntil || 0, t + dur);
  if (v.ws) send(v.ws, { t: 'debuff', kind: 'jam', dur });
  for (const q of players.values()) if (q.ctrlBy === v.id) q.ctrlUntil = 0; // a jammed mind controller loses their puppets
}
// passive resistances: damage multiplier by how you were hurt
const GUNS = ['blaster', 'shotgun', 'minigun', 'sniper', 'heal', 'drone'], BLASTS = ['rocket', 'grenade', 'nade', 'cluster', 'mine', 'shell', 'tank', 'shockwave', 'smoke', 'barrel'];
function resist(target, how) {
  const P = target.passive;
  if (P === 'fireproof' && how === 'flamer') return 0.7; // every resistance takes 30% off
  if (P === 'blastproof' && BLASTS.includes(how)) return 0.7;
  if (P === 'bulletproof' && GUNS.includes(how)) return 0.7;
  if (P === 'heavy' && ['sword', 'charge', 'telekinesis'].includes(how)) return 0.7;
  return 1;
}
const CLASSES = ['phase', 'shrink', 'grow', 'superjump', 'charge', 'invis', 'teleport', 'lightning', 'mind', 'recall', 'wall', 'hook', 'overload', 'speed', 'nullify', 'shield', 'shockwave', 'heal'];
const SIZE_TIME = 8; // seconds a shrink / grow lasts
const SECONDARIES = ['grapple', 'glider', 'jetpack', 'bike', 'shovel', 'stilts'];
const PICKUPS = ['rockets', 'grenades', 'nades', 'cluster', 'armor', 'health', 'haste'];
const PICKUP_WEIGHTS = { rockets: 3, grenades: 2, nades: 2, cluster: 1, armor: 2, health: 2, haste: 1 };
const TANK_HP = 150, HELI_HP = 110;
const BLAST = { barrel: { r: 4.5, dmg: 80 }, overload: { r: 7, dmg: 100 }, lightning: { r: 4.2, dmg: 70 }, rocket: { r: 3.6, dmg: 75 }, nade: { r: 3.6, dmg: 70 }, cluster: { r: 2.6, dmg: 40 }, grenade: { r: 3.3, dmg: 70 }, mine: { r: 3.4, dmg: 90 }, shell: { r: 3.8, dmg: 55 }, tank: { r: 4.5, dmg: 60 }, smoke: { r: 3, dmg: 45 }, dig: { r: 1.7, dmg: 0 }, drill: { r: 2, dmg: 0 }, impact: { r: 1.6, dmg: 0 }, smash: { r: 2.2, dmg: 0 } };
function randPickup() {
  const tot = Object.values(PICKUP_WEIGHTS).reduce((a, b) => a + b, 0);
  let r = Math.random() * tot;
  for (const k of PICKUPS) { r -= PICKUP_WEIGHTS[k]; if (r <= 0) return k; }
  return 'rockets';
}
const INV0 = () => ({ rockets: 0, grenades: 0, nades: 0, cluster: 0, armor: 0, tank: -1, hasteUntil: 0, anim: 0, sec2: 0 });
const sendInv = p => send(p.ws, { t: 'inv', rockets: p.rockets, grenades: p.grenades, nades: p.nades || 0, cluster: p.cluster || 0, armor: Math.round(p.armor), tank: p.tank });
const tankState = () => G.tanks.map(k => ({ i: k.i, p: k.p, yaw: k.yaw, driver: k.driver, hp: Math.round(k.hp), alive: k.alive }));
const players = new Map(); // id -> player
const sockets = new Set();
let nextId = 1;
let G = null; // current match
let phase = 'lobby';
let settings = { saboteur: 'auto', mode: 'versus', map: 'random', destruct: false, chapter: 0 };

const now = () => Date.now() / 1000;
// NETSTATS=1 prints bytes/messages per second in each direction (for tuning)
const NET = { out: 0, outN: 0, in: 0, inN: 0, kinds: {} };
const tally = (s, n = 1) => { if (!process.env.NETSTATS) return; NET.wire = (NET.wire || 0) + (s.length >= 400 ? zlib.deflateRawSync(s, { level: 3 }).length : s.length) * n; NET.out += s.length * n; NET.outN += n; const k = s.slice(6, s.indexOf('"', 6)); NET.kinds[k] = (NET.kinds[k] || 0) + s.length * n; };
if (process.env.NETSTATS) setInterval(() => { console.log(`[net] out ${(NET.out / 5000).toFixed(1)} KB/s (~${((NET.wire || 0) / 5000).toFixed(1)} compressed) (${(NET.outN / 5).toFixed(0)} msg/s) in ${(NET.in / 5000).toFixed(1)} KB/s (${(NET.inN / 5).toFixed(0)} msg/s) top: ${Object.entries(NET.kinds).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => k + ' ' + (v / 5000).toFixed(1)).join(', ')}`); Object.assign(NET, { wire: 0, out: 0, outN: 0, in: 0, inN: 0, kinds: {} }); }, 5000);
const send = (ws, m) => { if (ws && ws.readyState === 1) { const s = JSON.stringify(m); tally(s); ws.send(s); } };
const broadcast = (m) => { const s = JSON.stringify(m); let n = 0; for (const ws of sockets) if (ws.readyState === 1) { ws.send(s); n++; } tally(s, n); };
// only to the laptop screen and phones that are in the match (phones waiting in the lobby don't need snapshots)
const broadcastPlaying = (m) => { const s = JSON.stringify(m); let n = 0; for (const ws of sockets) if (ws.readyState === 1 && (ws.host || players.get(ws.pid)?.inMatch)) { ws.send(s); n++; } tally(s, n); };
// letters and digits from any script, plus a little punctuation. Written without \p{L}: the Android app's Node has no ICU, so Unicode property escapes don't parse there.
// Drops ASCII symbols, Latin-1 punctuation, general punctuation / symbols / arrows (U+2000-2BFF), CJK punctuation, emoji (surrogate pairs), private use and variation selectors.
const NAME_JUNK = /[^A-Za-z0-9 _\-!?.\u00C0-\u1FFF\u2C00-\u2FFF\u3040-\uD7FF\uF900-\uFDFF\uFE20-\uFE2F\uFE70-\uFEFE\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A\uFF66-\uFFDC]|[\u00D7\u00F7]/g;
const cleanName = n => String(n || '').replace(NAME_JUNK, '').trim().slice(0, 14) || 'Player';
const activePlayers = () => [...players.values()].filter(p => !p.gone);

function lobbyState() {
  return {
    t: 'lobby', phase, settings, url: joinUrl(),
    players: activePlayers().map(p => ({ id: p.id, name: p.name, color: p.color, cls: p.cls, passive: p.passive, model: p.model, sec: p.sec, weapon: p.weapon, langs: p.langs || [], connected: !!p.ws })),
  };
}

function freeColor() {
  const used = new Set(activePlayers().map(p => p.color));
  return COLORS.find(c => !used.has(c)) || COLORS[Math.floor(Math.random() * COLORS.length)];
}

// ---------------- match ----------------
function startMatch(mode) {
  const list = activePlayers().filter(p => p.ws);
  if (!list.length) return;
  const seed = Math.floor(Math.random() * 1e9);
  const coop = mode === 'coop';
  const adventure = mode === 'adventure', chapter = Math.max(0, Math.min(CHAPTERS.length - 1, settings.chapter | 0));
  const map = adventure ? CHAPTERS[chapter].map : MAP_IDS.includes(settings.map) ? settings.map : MAP_IDS[Math.floor(Math.random() * MAP_IDS.length)];
  const siege = mode === 'siege';
  const world = new World(seed, { zones: coop ? list.length : 0, map, siege });
  G = {
    mode, seed, map, world, destruct: settings.destruct, explosions: [], mines: [], mineId: 1, start: now(), drones: [], droneId: 1, nextDrone: now() + 25,
    timeLimit: coop ? 360 + 100 * list.length : 300, killLimit: 15,
    strikes: 0, saboteur: null, meeting: null, over: false, rng: mulberry32(seed), chapter,
  };
  G.pickups = world.powerSpots.map((sp, i) => ({ i, type: randPickup(), active: true, at: 0 }));
  // throwable crates and barrels lying around (for the telekinesis gun)
  G.props = []; G.grabs = []; G.blocks = new Map(); G.propId = 0;
  for (let k = 0; k < 600 && G.props.length < 26; k++) {
    const x = 30 + G.rng() * (2 * CX - 60), z = 30 + G.rng() * (2 * CZ - 60);
    if (!world.dry(x, z, 1) || world.isRing(x, z) || world.inPlot(x, z, 1) || world.laneDist(x, z) < 3) continue;
    const p0 = [x, world.heightAt(x, z), z]; G.props.push({ id: ++G.propId, kind: G.rng() < 0.4 ? 0 : 1, p: p0, home: p0.slice(), vel: null, heldBy: null });
  }
  buildMapBlocks(world, coop, siege);
  G.tanks = world.vehicleSpots.map((sp, i) => ({ i, spot: sp, heli: !!sp.heli, max: sp.heli ? HELI_HP : TANK_HP, p: [sp.x, sp.y, sp.z], yaw: sp.yaw, hp: sp.heli ? HELI_HP : TANK_HP, driver: null, alive: true, at: 0 }));
  phase = 'playing';
  list.forEach((p, i) => {
    Object.assign(p, { hp: 100, alive: true, kills: 0, deaths: 0, respawnAt: 0, shieldUntil: 0, lastHurt: 0, ghost: false, zone: i, modules: [], meetingsLeft: 1, sabotageReady: 0, inMatch: true, pos: [0, 0, 0], yaw: 0, pitch: 0, grap: null, ctrlBy: null, ctrlUntil: 0, ...INV0() });
    p.pos = coop ? world.zones[i].spawn.slice() : clearSpawn(world);
    p.credits = 0; p.up = {};
  });
  for (const p of activePlayers()) if (!list.includes(p)) p.inMatch = false;

  if (coop) setupCoop(list);
  if (adventure) ADV.start(list);
  if (siege) {
    G.timeLimit = 0;
    G.siege = { wave: 0, phase: 'prep', nextAt: now() + PREP_FIRST, core: CORE_HP, coreP: world.core, queue: [], ready: new Set(), spawns: siegeSpawns(world, G.rng), earned: 150 };
    for (const p of list) { p.credits = 150; p.pos = siegeSpawn(); }
  }
  const consoles = coop ? consoleList() : [];
  for (const ws of sockets) {
    const me = ws.pid && players.get(ws.pid);
    send(ws, {
      t: 'start', mode, seed, map, zones: coop ? list.length : 0, timeLimit: G.timeLimit, consoles,
      players: list.map(p => ({ id: p.id, name: p.name, color: p.color, cls: p.cls, passive: p.passive, model: p.model, sec: p.sec, weapon: p.weapon })),
      pickups: G.pickups, tanks: tankState(), blocks: blockState(),
      you: me && me.inMatch ? { id: me.id, spawn: me.pos } : null,
    });
  }
  if (coop) for (const p of list) sendRole(p);
  for (const p of list) { p.rideOn = null; p.mergeAsk = null; }
  if (siege) { for (const p of list) sendUp(p); broadcast(siegeState()); }
  if (adventure) ADV.sendState(true);
  broadcast(lobbyState());
  coopStatus();
}

function setupCoop(list) {
  const R = G.rng;
  G.books = {};
  const n = list.length;
  const wantSab = false; // saboteur removed
  if (wantSab) G.saboteur = list[Math.floor(R() * n)].id;
  const LET = 'ABCDEFGHJKLMNPRSTUVWXYZ';
  const codes = new Set();
  const newCode = () => { let c; do c = LET[Math.floor(R() * LET.length)] + (2 + Math.floor(R() * 8)); while (codes.has(c)); codes.add(c); return c; };
  let ed = 0;
  const addModule = (p, type, lang) => {
    const model = newCode(), book = Puz.makeRulebook((G.seed + 7919 * ++ed) >>> 0);
    G.books[model] = book;
    const m = Puz.makeModule(type, book, p.serial, R, lang); m.model = model; m.fake = p.id === G.saboteur;
    p.modules.push(m); return m;
  };
  for (const p of list) {
    p.serial = Puz.makeSerial(R); p.modules = [];
    for (const t of [...Puz.TYPES].sort(() => R() - 0.5).slice(0, 2)) addModule(p, t);
  }
  // Twin-key vaults (need Part A + Part B from two different players): about one per three players
  if (n >= 3) {
    const nv = Math.ceil(n / 3);
    for (const p of [...list].sort(() => R() - 0.5).slice(0, nv)) addModule(p, 'vault');
  }
  const holder = new Map(); // section key -> player. key: module (single manual) or `${mid}a` / `${mid}b`
  // Language modules: each player with a language proficiency holds ONE language manual; the
  // matching module goes on someone else's terminal (preferably someone who doesn't speak it).
  if (n >= 2) {
    for (const h of [...list].sort(() => R() - 0.5)) {
      const langs = (h.langs || []).filter(l => Puz.LANG_IDS.includes(l));
      if (!langs.length) continue;
      const lang = langs[Math.floor(R() * langs.length)];
      const owner = list.filter(o => o !== h && o.modules.length < 5).sort(() => R() - 0.5)
        .sort((x, y) => (x.modules.length - y.modules.length) || ((x.langs || []).includes(lang) - (y.langs || []).includes(lang)))[0];
      if (owner) holder.set(addModule(owner, 'lingo', lang), h);
    }
  }
  // Every other manual section goes to exactly one player who isn't the module's owner.
  // A vault's Part A and Part B go to two DIFFERENT players, and a player's two regular modules
  // are covered by two different players. Loads are balanced (differ by at most one).
  const secs = list.flatMap(p => p.modules.filter(m => m.type !== 'lingo').flatMap(m =>
    m.type === 'vault' ? [{ key: m.id + 'a', m, part: 'a', owner: p }, { key: m.id + 'b', m, part: 'b', owner: p }] : [{ key: m, m, owner: p }]));
  const groupOf = x => x.m.type === 'vault' ? 'v' + x.m.id : 'r' + x.owner.id; // sections in a group need distinct holders
  if (n >= 3) {
    const cap = Math.ceil(secs.length / n);
    let best = null;
    for (let tries = 0; tries < 800 && !best; tries++) {
      const load = new Map(list.map(p => [p, 0])), h = new Map(), used = new Map();
      const order = [...secs].sort(() => R() - 0.5).sort((x, y) => (y.m.type === 'vault') - (x.m.type === 'vault'));
      let ok = true;
      for (const x of order) {
        const g = groupOf(x), taken = used.get(g) || new Set();
        const c = list.filter(q => q !== x.owner && load.get(q) < cap && !taken.has(q));
        if (!c.length) { ok = false; break; }
        const lo = Math.min(...c.map(q => load.get(q))), pickQ = c.filter(q => load.get(q) === lo);
        const q = pickQ[Math.floor(R() * pickQ.length)];
        h.set(x.key, q); load.set(q, lo + 1); taken.add(q); used.set(g, taken);
      }
      if (ok) best = h;
    }
    if (best) for (const [k, q] of best) holder.set(k, q);
    else { // fallback ring (always valid for owner != holder)
      const order = [...list].sort(() => R() - 0.5);
      secs.forEach((x, j) => { const k = order.indexOf(x.owner); holder.set(x.key, order[(k + 1 + (j % (n - 1))) % n]); });
    }
  } else for (const x of secs) holder.set(x.key, n === 2 ? list.find(q => q !== x.owner) : x.owner);
  const lingos = list.flatMap(p => p.modules.filter(m => m.type === 'lingo').map(m => ({ key: m, m, owner: p })));
  for (const p of list) {
    const mine = [...secs, ...lingos].filter(x => holder.get(x.key) === p)
      .map(x => ({ type: x.m.type, model: x.m.model, book: G.books[x.m.model], lang: x.m.lang, part: x.part }));
    p.expert = mine.map(Puz.secName);
    p.manual = Puz.manualFor(mine);
  }
}

// one terminal per module, spread around the owner's zone
function consoleList() {
  return [...players.values()].filter(p => p.inMatch && p.modules).flatMap(p => p.modules.map((m, k) => ({ owner: p.id, name: p.name, mid: m.id, pos: G.world.zones[p.zone].terminals[k] })));
}

function sendRole(p) {
  if (!G || G.mode !== 'coop') return;
  send(p.ws, {
    t: 'role', saboteur: G.saboteur === p.id, expert: p.expert || [],
    manual: p.manual, modules: p.modules.map(Puz.publicView), serial: p.serial, hasSab: !!G.saboteur,
    consoles: p.modules.map((m, k) => ({ mid: m.id, pos: G.world.zones[p.zone]?.terminals[k] })),
    sabNames: G.saboteur === p.id ? null : undefined,
  });
}

function coopStatus() {
  if (!G || G.mode !== 'coop') return;
  const real = [...players.values()].filter(p => p.inMatch).flatMap(p => p.modules.filter(m => !m.fake));
  broadcast({ t: 'coop', defused: real.filter(m => m.solved).length, total: real.length, strikes: G.strikes, timeLeft: Math.max(0, G.timeLimit - (now() - G.start)) });
  if (!G.over && real.length && real.every(m => m.solved)) endMatch('crew', 'All modules defused! The crew saved the day.');
}

function endMatch(winner, text) {
  if (!G || G.over) return;
  G.over = true;
  const sab = G.saboteur && players.get(G.saboteur);
  const board = [...players.values()].filter(p => p.inMatch).map(p => ({ id: p.id, name: p.name, color: p.color, kills: p.kills, deaths: p.deaths, saboteur: p.id === G.saboteur }))
    .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
  broadcast({ t: 'over', mode: G.mode, winner, text, board, saboteur: sab ? sab.name : null });
  phase = 'results';
  const next = G.mode === 'adventure' && winner === 'crew' ? G.nextChapter : null; // adventure: the next chapter starts by itself
  setTimeout(() => { phase = 'lobby'; G = null; for (const [id, p] of players) { if (!p.ws || p.gone) players.delete(id); else p.inMatch = false; } broadcast(lobbyState()); if (next !== null && next !== undefined) { settings.chapter = next; startMatch('adventure'); } }, 14000);
}

function damage(target, amount, attacker, how) {
  if (!target.alive || !target.inMatch || now() < (G.rewindUntil || 0)) return; // nobody gets hurt while time runs backwards
  if (target.phaseUntil > now()) return; // intangible: bullets, blasts and everything else pass straight through
  if (target.shieldUntil > now()) amount *= 0.15;
  if (target.growUntil > now()) amount *= 0.25; // giants take a quarter damage
  if (target.bigUntil > now()) amount *= 1 - 0.25 * (target.big || 0); // grown by an anti-grav gun: up to 25% less damage taken
  if (attacker && attacker.bigUntil > now()) amount *= 1 + 0.5 * (attacker.big || 0); // ...and up to 50% more dealt
  amount *= resist(target, how);
  if (attacker && attacker !== target && attacker.growUntil > now()) amount *= 6; // ...and deal six times as much
  if (attacker && attacker !== target && target.paintedUntil > now()) amount *= 1.3; // painted: 30% more from every hit
  if (G.mode === 'coop' && attacker && attacker !== target && attacker.id !== undefined) amount *= 0.5;
  if ((G.mode === 'siege' || G.mode === 'adventure') && attacker && attacker !== target && attacker.id !== undefined) return; // no friendly fire
  if (target.tank >= 0) { // the tank soaks all damage
    const k = G.tanks[target.tank];
    k.hp -= amount;
    if (attacker && attacker.ws && attacker !== target) send(attacker.ws, { t: 'hitmark', kill: false });
    if (k.hp <= 0) destroyTank(k, attacker);
    else broadcast({ t: 'tanks', tanks: tankState() });
    return;
  }
  if (target.armor > 0) { const soak = Math.min(target.armor, amount * 0.66); target.armor -= soak; amount -= soak; sendInv(target); }
  const stack = (target.rideOn || [...players.values()].some(q => q.rideOn === target.id)) ? stackMembers(target).filter(q => q.alive) : [target];
  if (stack.length > 1) { // merged: the whole stack shares one health pool
    const per = (stack.reduce((a, q) => a + q.hp, 0) - amount) / stack.length;
    for (const q of stack) { q.hp = per; q.lastHurt = now(); send(q.ws, { t: 'hurt', amount: amount / stack.length, from: attacker ? attacker.pos : null }); }
    if (attacker && attacker.ws && !stack.includes(attacker)) send(attacker.ws, { t: 'hitmark', kill: per <= 0 });
    if (per <= 0) for (const q of stack) die(q, attacker, how);
    return;
  }
  if (attacker && attacker !== target && attacker.passive === 'lifesteal' && attacker.alive) attacker.hp = Math.min(maxHp(attacker), attacker.hp + amount * 0.25); // Lifesteal: heal a quarter of what you deal
  target.hp -= amount;
  target.lastHurt = now();
  send(target.ws, { t: 'hurt', amount, from: attacker ? attacker.pos : null });
  if (attacker && attacker.ws && attacker !== target) send(attacker.ws, { t: 'hitmark', kill: target.hp <= 0 });
  if (target.hp <= 0) die(target, attacker, how);
}
function die(target, attacker, how) {
  {
    if (!target.alive) return;
    target.hp = 0; target.alive = false; target.deaths++; target.growUntil = target.shrinkUntil = target.burnUntil = 0;
    unstack(target); tkRelease(target, false);
    target.rockets = 0; target.grenades = 0; target.nades = 0; target.cluster = 0; target.armor = 0; sendInv(target);
    target.respawnAt = now() + (G.mode === 'versus' ? 4 : 6);
    if (G.mode === 'adventure') ADV.onDeath(target);
    if (attacker && attacker !== target && attacker.kills !== undefined) attacker.kills++;
    else if (G.mode === 'versus' && !attacker) target.kills = Math.max(0, target.kills - 1);
    broadcast({ t: 'kill', victim: target.id, killer: attacker ? attacker.id : null, how });
    if (G.mode === 'versus' && attacker && attacker.kills >= G.killLimit) endMatch(attacker.id, `${attacker.name} wins with ${attacker.kills} eliminations!`);
  }
}

// how hard each kind of blast hits buildings (a wall section has 1.0 health; a direct hit does the full amount)
const WALL_POWER = { overload: 0.7, lightning: 0.35, rocket: 0.55, nade: 0.45, grenade: 0.45, mine: 0.5, cluster: 0.22, smoke: 0.1, barrel: 0.6, shell: 0.7, tank: 0.9, smash: 1.5, drill: 3, dig: 0 };
// ---------------- placeable blocks (1 m cubes on a grid, 30 health, fade to black as they break) ----------------
const BLOCK_HP = 30, MAX_BLOCKS = 1500, MAX_PER_PLAYER = 250;
const blkRow = b => [b.x, b.y, b.z, b.c, Math.max(0, Math.round(b.hp))];
// Blocks must connect (face to face, through any chain of blocks) to one that rests on the
// ground or a building floor/roof. Every block on the map keeps that true.
const NB6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
function blockSupported(x, y, z) { // for a new block: grounded itself, or touching a block (which is already connected)
  return blockGrounded(x, y, z) || NB6.some(([a, b, c]) => G.blocks.has((x + a) + ',' + (y + b) + ',' + (z + c)));
}
function blockGrounded(x, y, z) {
  if (y <= G.world.heightAt(x + 0.5, z + 0.5) + 0.35) return true;
  for (const pi of G.world.panelsNear(x + 0.5, z + 0.5, 0.5)) { const P = G.world.panels[pi]; if (P.alive && Math.abs(P.max[1] - y) < 0.35 && x + 0.5 > P.min[0] && x + 0.5 < P.max[0] && z + 0.5 > P.min[2] && z + 0.5 < P.max[2]) return true; }
  return false;
}
// ---------------- block structures built into every map: walls, barricades, huts and watchtowers ----------------
// They're made of the same 1 m blocks players place, so they can be shot to pieces, while the ground and buildings can't.
function buildMapBlocks(world, coop, siege) {
  const R = G.rng, hex = c => '#' + c.toString(16).padStart(6, '0');
  const tones = { valley: [0x9a8c7a, 0xb5a48a, 0x7d7468, 0xa7795a], canyon: [0xb5653c, 0xc98a5a, 0x8f4f33, 0xd9a066], islands: [0xd8c39a, 0xb8a27a, 0x9c8a6a, 0xe8d8b0], summit: [0x8d99ae, 0xa9a9a9, 0x6c757d, 0x9a8c7a], frost: [0xcad7e6, 0xa8b8cc, 0x8d99ae, 0xe0e7ef], city: [0x9a8c7a, 0x7d7468, 0xb5653c, 0x8d99ae] }[world.map] || [0x9a8c7a, 0xb5a48a, 0x7d7468, 0xa7795a];
  const avoid = [...(world.zones || []).map(z => z.spawn), ...(world.vehicleSpots || []).map(v => [v.x, 0, v.z]), ...(world.powerSpots || []).map(v => [v.x, 0, v.z])];
  if (siege && world.core) avoid.push(world.core);
  const ok = (x, z) => world.dry(x, z, 0.8) && !world.isRing(x, z) && !world.inPlot(x, z, 2) && world.laneDist(x, z) > 5 && !avoid.some(a => Math.hypot(a[0] - x, a[2] - z) < (siege && a === world.core ? 18 : 6));
  const put = (x, y, z, c) => { const k = x + ',' + y + ',' + z; if (!G.blocks.has(k)) G.blocks.set(k, { x, y, z, c, hp: BLOCK_HP }); };
  const base = (x, z) => { // the lowest block of a column: sits in the ground a little, never buried under it
    const h = world.heightAt(x + 0.5, z + 0.5); let b = Math.floor(h - 0.2);
    if (h - b > 0.95) b++;
    return b;
  };
  const tint = c => { const v = 0.9 + R() * 0.18; return hex([16, 8, 0].reduce((a, sh) => a | (Math.min(255, Math.round(((c >> sh) & 255) * v)) << sh), 0)); };
  // a footprint is usable if every column is buildable and the ground isn't too steep
  const fits = cells => { let lo = 1e9, hi = -1e9; for (const [x, z] of cells) { if (!ok(x + 0.5, z + 0.5)) return false; const b = base(x, z); lo = Math.min(lo, b); hi = Math.max(hi, b); for (const q of G.blocks.values()) if (Math.abs(q.x - x) < 3 && Math.abs(q.z - z) < 3) return false; } return hi - lo <= 2; };
  const N = Math.round((coop ? 0.6 : 1) * (world.map === 'city' ? 1.3 : 1) * 26);
  for (let n = 0, tries = 0; n < N && tries < 2000; tries++) {
    const x0 = Math.floor(20 + R() * (2 * CX - 40)), z0 = Math.floor(20 + R() * (2 * CZ - 40)), col = tones[Math.floor(R() * tones.length)], kind = R();
    if (kind < 0.35) { // straight wall with a gap, 2-3 high
      const len = 6 + Math.floor(R() * 8), h = 2 + Math.floor(R() * 2), alongX = R() < 0.5, gap = 1 + Math.floor(R() * (len - 2));
      const cells = []; for (let i = 0; i < len; i++) cells.push(alongX ? [x0 + i, z0] : [x0, z0 + i]);
      if (!fits(cells)) continue;
      cells.forEach(([x, z], i) => { const b = base(x, z); for (let y = 0; y < (i === gap ? 1 : h); y++) put(x, b + y, z, tint(col)); });
    } else if (kind < 0.55) { // L-shaped barricade, chest high
      const a = 3 + Math.floor(R() * 4), b2 = 3 + Math.floor(R() * 4), sx = R() < 0.5 ? 1 : -1, sz = R() < 0.5 ? 1 : -1;
      const cells = []; for (let i = 0; i < a; i++) cells.push([x0 + i * sx, z0]); for (let i = 1; i < b2; i++) cells.push([x0, z0 + i * sz]);
      if (!fits(cells)) continue;
      for (const [x, z] of cells) { const b = base(x, z); put(x, b, z, tint(col)); put(x, b + 1, z, tint(col)); }
    } else if (kind < 0.85) { // hut: hollow, a door, windows and a flat roof you can stand on
      const w = 5 + Math.floor(R() * 3), d = 5 + Math.floor(R() * 3), h = 3, cells = [];
      for (let i = 0; i < w; i++) for (let j = 0; j < d; j++) cells.push([x0 + i, z0 + j]);
      if (!fits(cells)) continue;
      const top = Math.max(...cells.map(([x, z]) => base(x, z))) + h, door = 1 + Math.floor(R() * (w - 2)), side = Math.floor(R() * 4);
      for (const [x, z] of cells) {
        const i = x - x0, j = z - z0, edge = i === 0 || j === 0 || i === w - 1 || j === d - 1;
        if (edge) {
          const isDoor = (side === 0 && j === 0 && i === door) || (side === 1 && j === d - 1 && i === door) || (side === 2 && i === 0 && j === door % d) || (side === 3 && i === w - 1 && j === door % d);
          const isWin = !isDoor && (i + j) % 3 === 1 && !(i === 0 && j === 0) && !(i === w - 1 && j === d - 1) && !(i === 0 && j === d - 1) && !(i === w - 1 && j === 0);
          for (let y = base(x, z); y < top; y++) { if (isDoor && y < top - 1) continue; if (isWin && y === top - 2) continue; put(x, y, z, tint(col)); }
        }
        put(x, top, z, tint(tones[(tones.indexOf(col) + 1) % tones.length]));
      }
    } else { // watchtower: hollow 3x3 column with an open platform on top and a ladder of single-block steps
      const cells = []; for (let i = -1; i <= 3; i++) for (let j = -1; j <= 3; j++) cells.push([x0 + i, z0 + j]);
      if (!fits(cells)) continue;
      const b0 = Math.max(...cells.map(([x, z]) => base(x, z))), top = b0 + 6;
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { if (i === 1 && j === 1) continue; for (let y = base(x0 + i, z0 + j); y < top; y++) put(x0 + i, y, z0 + j, tint(col)); }
      for (let i = -1; i <= 3; i++) for (let j = -1; j <= 3; j++) if (i === -1 || j === -1 || i === 3 || j === 3) { put(x0 + i, top, z0 + j, tint(col)); if ((i + j) % 2 === 0) put(x0 + i, top + 1, z0 + j, tint(col)); }
      for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) put(x0 + i, top, z0 + j, tint(col));
      for (let y = 0; y < 6; y++) { const sx = x0 - 1 - (y % 2), sz = z0 + 1; for (let yy = base(sx, sz); yy <= b0 + y; yy++) put(sx, yy, sz - y % 3 + 1, tint(col)); } // a crude staircase up one side
    }
    n++;
  }
  // drop any block that ended up completely under the ground (all four corners of its top below the surface)
  for (const [k, b] of G.blocks) {
    const top = b.y + 1;
    if ([[0, 0], [1, 0], [0, 1], [1, 1]].every(([dx, dz]) => world.heightAt(b.x + dx, b.z + dz) >= top - 0.02)) G.blocks.delete(k);
  }
  G.mapBlocks = G.blocks.size; if (process.env.CHEATS) console.log("[map blocks]", G.mapBlocks);
}
// a random spawn that isn't inside one of the map's block structures
function clearSpawn(world) {
  for (let k = 0; k < 30; k++) {
    const p = randomSpawn(world), x = Math.floor(p[0]), z = Math.floor(p[2]);
    let hit = false;
    for (let dx = -1; dx <= 1 && !hit; dx++) for (let dz = -1; dz <= 1 && !hit; dz++) for (let y = Math.floor(p[1]) - 1; y <= Math.floor(p[1]) + 2; y++) if (G.blocks.has((x + dx) + ',' + y + ',' + (z + dz))) { hit = true; break; }
    if (!hit) return p;
  }
  return randomSpawn(world);
}
function blocksChanged(list) { // send updated health / removals for these blocks; blocks left hanging in the air disappear
  if (!list.length) return;
  const a = [], d = [];
  const gone = [];
  for (const b of new Set(list)) { if (b.hp <= 0) { if (G.blocks.delete(b.x + ',' + b.y + ',' + b.z)) { d.push([b.x, b.y, b.z]); gone.push(b); } } else a.push(blkRow(b)); }
  // anything that was attached to a removed block and is no longer connected to a grounded block falls away
  const checked = new Set();
  for (const b of gone) for (const [dx, dy, dz] of NB6) {
    const k0 = (b.x + dx) + ',' + (b.y + dy) + ',' + (b.z + dz);
    if (!G.blocks.has(k0) || checked.has(k0)) continue;
    const comp = [], stack = [k0]; let grounded = false; checked.add(k0);
    while (stack.length) {
      const k = stack.pop(), q = G.blocks.get(k); comp.push(q);
      if (!grounded && blockGrounded(q.x, q.y, q.z)) grounded = true;
      for (const [ax, ay, az] of NB6) { const kk = (q.x + ax) + ',' + (q.y + ay) + ',' + (q.z + az); if (G.blocks.has(kk) && !checked.has(kk)) { checked.add(kk); stack.push(kk); } }
    }
    if (!grounded) for (const q of comp) { G.blocks.delete(q.x + ',' + q.y + ',' + q.z); d.push([q.x, q.y, q.z]); }
  }
  if (a.length || d.length) broadcast({ t: 'blk', a, d });
}
const blockState = () => ({ t: 'blk', all: true, a: G ? [...G.blocks.values()].map(blkRow) : [], d: [] });
function blastBlocks(x, y, z, kind, B, power) {
  if (!G.blocks.size) return;
  const out = [], r = B.r;
  for (const b of G.blocks.values()) {
    const d = Math.hypot(b.x + 0.5 - x, b.y + 0.5 - y, b.z + 0.5 - z);
    if (kind === 'dig' || kind === 'drill' || kind === 'smash') { if (d < r + 0.4) { b.hp = 0; out.push(b); } }
    else if (kind === 'impact') { if (d < r) { b.hp -= power * 45 * (1 - d / (r + 0.5)); out.push(b); } }
    else if (B.dmg && d < r + 1) { b.hp -= B.dmg * 1.2 * (1 - d / (r + 1)); out.push(b); }
  }
  blocksChanged(out);
}
function blast(x, y, z, kind, owner, powerOverride) {
  const B = BLAST[kind] || BLAST.rocket, r = B.r, power = powerOverride ?? WALL_POWER[kind] ?? 0.5;
  // the ground, buildings and trees can't be destroyed: only placed blocks (and the block structures on each map) break
  broadcast({ t: 'boom', p: [x, y, z], r, owner: owner ? owner.id : null, kind, terrain: false, objects: false, power });
  if (kind !== 'dig' && kind !== 'smash') for (const o of G.props) if (o.kind === 1 && !o.heldBy && !o.boom && Math.hypot(o.p[0] - x, o.p[1] + 0.5 - y, o.p[2] - z) < r + 0.8) { o.boom = true; setTimeout(() => barrelBoom(o, owner), 140 + Math.random() * 120); } // chain reaction
  blastBlocks(x, y, z, kind, B, power);
  if (!B.dmg) return;
  for (const v of players.values()) {
    if (!v.inMatch || !v.alive) continue;
    const d = Math.hypot(v.pos[0] - x, v.pos[1] + 0.9 - y, v.pos[2] - z);
    if (kind === 'overload' && owner && (v === owner || stackMembers(owner).includes(v))) continue; // your own overload never hurts you
    if (d < r + 2) damage(v, B.dmg * (1 - d / (r + 2)) * (v === owner ? 0.3 : 1), owner, kind);
  }
  for (const k of G.tanks) if (k.alive && k.driver === null && Math.hypot(k.p[0] - x, k.p[1] - y, k.p[2] - z) < r + 2) { k.hp -= B.dmg * 0.6; if (k.hp <= 0) destroyTank(k, owner); }
  for (const d of [...G.drones]) { const dd = Math.hypot(d.p[0] - x, d.p[1] + (d.type && !ROBOTS[d.type].fly ? 1 : 0) - y, d.p[2] - z); if (owner && dd < r + 2 + (d.type ? ROBOTS[d.type].size * 0.5 : 0)) hitDrone(d.id, B.dmg * 1.1 * Math.max(0.35, 1 - dd / (r + 3)), owner); }
}

// a gas barrel exploding: a big blast (which can set off other barrels nearby); it comes back after 45 s
function barrelBoom(o, by) {
  if (!G || !G.props.includes(o)) return;
  if (o.heldBy) { const h = players.get(o.heldBy); if (h) tkRelease(h, false); }
  G.props = G.props.filter(x => x !== o);
  blast(o.p[0], o.p[1] + 0.6, o.p[2], 'barrel', by && by.inMatch ? by : null);
  const home = o.home || o.p.slice(), g = G;
  setTimeout(() => { if (G !== g) return; G.props.push({ id: ++G.propId, kind: 1, p: home.slice(), home, vel: null, heldBy: null }); }, 45000);
}
function destroyTank(k, attacker) {
  k.alive = false; k.at = now() + 75;
  const drv = k.driver !== null ? players.get(k.driver) : null;
  k.driver = null;
  if (drv) { drv.tank = -1; sendInv(drv); }
  broadcast({ t: 'tanks', tanks: tankState() });
  blast(k.p[0], k.p[1] + 1, k.p[2], 'tank', attacker);
}

function strike(p, reason) {
  G.strikes++;
  broadcast({ t: 'strike', name: p ? p.name : '', strikes: G.strikes, reason });
  if (G.strikes >= 3) {
    const sab = G.saboteur && players.get(G.saboteur);
    endMatch('saboteur', `💥 BOOM! Three strikes.${sab ? ` The saboteur was ${sab.name}.` : ''}`);
  }
}

// ---------------- meetings ----------------
function startMeeting(caller) {
  if (G.meeting || G.over) return;
  const voters = [...players.values()].filter(p => p.inMatch && !p.ghost && p.ws);
  G.meeting = { caller: caller.id, votes: new Map(), ends: now() + 35, voters: voters.map(p => p.id) };
  broadcast({ t: 'meeting', caller: caller.name, ends: 35, candidates: [...players.values()].filter(p => p.inMatch && !p.ghost).map(p => ({ id: p.id, name: p.name, color: p.color })) });
}
function resolveMeeting() {
  const M = G.meeting; G.meeting = null;
  const tally = new Map();
  for (const v of M.votes.values()) tally.set(v, (tally.get(v) || 0) + 1);
  let best = null, bestN = 0, tie = false;
  for (const [k, n] of tally) { if (n > bestN) { best = k; bestN = n; tie = false; } else if (n === bestN) tie = true; }
  const counts = Object.fromEntries(tally);
  if (!best || best === 'skip' || tie) return broadcast({ t: 'verdict', ejected: null, counts });
  const p = players.get(best);
  if (!p) return broadcast({ t: 'verdict', ejected: null, counts });
  p.ghost = true;
  const was = p.id === G.saboteur;
  broadcast({ t: 'verdict', ejected: p.id, name: p.name, saboteur: was, counts });
  if (was) { G.timeLimit += 60; G.saboteurOut = true; }
  else strike(null, `${p.name} was innocent!`);
  coopStatus();
}

// ---------------- drones (co-op enemies) ----------------
function spawnDrone(near) {
  const a = Math.random() * Math.PI * 2;
  const x = near.pos[0] + Math.cos(a) * 25, z = near.pos[2] + Math.sin(a) * 25;
  G.drones.push({ id: G.droneId++, p: [x, G.world.heightAt(x, z) + 14, z], hp: 36, zap: 0 });
}
function updateDrones(dt) {
  const t = now();
  const alive = [...players.values()].filter(p => p.inMatch && p.alive && !p.ghost);
  if (t > G.nextDrone && alive.length) {
    G.nextDrone = t + Math.max(8, 26 - alive.length * 2);
    if (G.drones.length < alive.length + 2) spawnDrone(alive[Math.floor(Math.random() * alive.length)]);
  }
  for (const d of G.drones) {
    let best = null, bd = 1e9;
    for (const p of alive) { if (p.invisUntil > t && !(p.revealUntil > t)) continue; const dd = Math.hypot(p.pos[0] - d.p[0], p.pos[1] - d.p[1], p.pos[2] - d.p[2]); if (dd < bd) { bd = dd; best = p; } }
    if (!best) continue;
    const ground = G.world.heightAt(d.p[0], d.p[2]);
    const ty = Math.max(best.pos[1] + 1.4, ground + 2.5);
    const dx = best.pos[0] - d.p[0], dy = ty - d.p[1], dz = best.pos[2] - d.p[2];
    const l = Math.hypot(dx, dy, dz) || 1;
    const sp = 5.5 * dt;
    if (bd > 1.6) { d.p[0] += dx / l * sp; d.p[1] += dy / l * sp; d.p[2] += dz / l * sp; }
    if (bd < 3.2 && t > d.zap) { d.zap = t + 1; damage(best, 12, null, 'drone'); broadcast({ t: 'zap', d: d.id, p: best.id }); }
  }
}

// ---------------- proximity mines ----------------
const mineState = () => ({ t: 'mines', list: G.mines.map(q => [q.id, q.p[0], q.p[1], q.p[2], q.owner, now() > q.armAt ? 1 : 0]) });
function updateMines(t) {
  let changed = false;
  for (const q of [...G.mines]) {
    if (t < q.armAt) continue;
    if (!q.sentArm) { q.sentArm = true; changed = true; } // tell clients it's armed (red light)
    const owner = players.get(q.owner);
    let boom = false;
    if (G.mode === 'versus') for (const v of players.values()) {
      if (v === owner || !v.inMatch || !v.alive || v.ghost) continue;
      const S = v.growUntil > t ? 4 : 1;
      if (Math.hypot(v.pos[0] - q.p[0], v.pos[2] - q.p[2]) < 2.4 * S && Math.abs(v.pos[1] - q.p[1]) < 2.5 * S) { boom = true; break; }
    }
    if (!boom) for (const d of G.drones) {
      const T = ROBOTS[d.type];
      if (d.owner && (d.owner === q.owner || G.mode !== 'versus')) continue; // your own minions don't set off your mines
      if (T && Math.hypot(d.p[0] - q.p[0], d.p[2] - q.p[2]) < 2.2 + T.size && Math.abs(d.p[1] - q.p[1]) < (T.fly ? 4.5 : 3)) { boom = true; break; } // low-flying scouts count
    }
    if (boom) { G.mines = G.mines.filter(x => x !== q); changed = true; blast(q.p[0], q.p[1] + 0.3, q.p[2], 'mine', owner && owner.inMatch ? owner : null); }
  }
  if (changed) broadcast(mineState());
}

// ---------------- drill charge: sprint forward, tunnelling through dirt and walls and ramming people ----------------
const CHARGE_TIME = 2;
function updateCharges(t) {
  for (const p of players.values()) {
    if (!(p.chargeUntil > t)) continue;
    if (!p.alive || !p.inMatch) { p.chargeUntil = 0; continue; }
    const fx = -Math.sin(p.yaw || 0), fz = -Math.cos(p.yaw || 0), S = p.growUntil > t ? 4 : p.shrinkUntil > t ? 0.35 : 1;
    if (t >= p.chargeDig) { // carve a tunnel just ahead (always digs, even with crater-digging off) and smash through walls
      p.chargeDig = t + 0.12;
      blast(p.pos[0] + fx * 1.4 * S, p.pos[1] + 1.95 * S, p.pos[2] + fz * 1.4 * S, 'drill', p); // bottom of the hole sits at your feet, so the tunnel stays level
    }
    const hx = p.pos[0] + fx * 1.2 * S, hz = p.pos[2] + fz * 1.2 * S;
    for (const v of players.values()) {
      if (v === p || !v.inMatch || !v.alive || p.chargeHit.has(v.id) || (G.mode !== 'versus')) continue;
      if (Math.hypot(v.pos[0] - hx, v.pos[2] - hz) < 1.9 * S && Math.abs(v.pos[1] - p.pos[1]) < 2.2 * S) {
        p.chargeHit.add(v.id);
        damage(v, 40, p, 'charge');
        if (v.alive && v.passive !== 'heavy') send(v.ws, { t: "thrown", v: [fx * 13, 7, fz * 13], by: p.id }); // knocked flying (no extra landing damage)
      }
    }
    for (const d of [...G.drones]) {
      if (p.chargeHit.has('d' + d.id)) continue;
      const sz = ROBOTS[d.type]?.size || 1;
      if (Math.hypot(d.p[0] - hx, d.p[2] - hz) < 1.9 * S + sz * 0.6 && Math.abs(d.p[1] - p.pos[1]) < 2.5 * S + sz) { p.chargeHit.add('d' + d.id); hitDrone(d.id, 60, p); }
    }
  }
}

// ---------------- telekinesis gun ----------------
// p.grab = { kind: 'player'|'drone'|'prop', id, d }; the held thing floats at p's eye + aim * d.
const TK_RANGE = 34, TK_HOLD = 6, TK_THROW = 38;
const tkTarget = g => g.kind === 'player' ? players.get(g.id) : g.kind === 'drone' ? G.drones.find(x => x.id === g.id) : g.kind === 'tank' ? G.tanks[g.id] : G.props.find(x => x.id === g.id);
const grabState = () => ({ t: 'grabs', list: [...players.values()].filter(p => p.grab).map(p => [p.id, p.grab.kind, p.grab.id]) });
function aimOf(p) { const cp = Math.cos(p.pitch || 0); return [-Math.sin(p.yaw || 0) * cp, Math.sin(p.pitch || 0), -Math.cos(p.yaw || 0) * cp]; }
function holdPoint(p) {
  const S = p.growUntil > now() ? 4 : p.shrinkUntil > now() ? 0.35 : 1, a = aimOf(p), d = p.grab.d * Math.max(1, S * 0.8);
  const eye = p.eyeH ?? 1.5 * S; // the real camera height (stilts raise it), so held things sit in the same spot on screen
  return [p.pos[0] + a[0] * d, p.pos[1] + eye + a[1] * d, p.pos[2] + a[2] * d];
}
function tkRelease(p, throwIt) { // p lets go (throwIt: fling along the aim); also frees anything holding p
  for (const q of players.values()) if (q.grab && q.grab.kind === 'player' && q.grab.id === p.id) tkRelease(q, false);
  if (!p.grab) return;
  const g = p.grab, o = tkTarget(g); p.grab = null;
  const a = aimOf(p), heavy = g.kind === 'player' ? 0.45 : 1; // people are heavy: they fly less than half as far as a crate
  const v = throwIt ? [a[0] * TK_THROW * heavy, a[1] * TK_THROW * heavy + 6 * heavy, a[2] * TK_THROW * heavy] : [0, 0, 0];
  if (o) {
    o.heldBy = null;
    if (g.kind === 'player') { o.thrownBy = p; o.thrownAt = now(); send(o.ws, { t: 'thrown', v, by: p.id }); }
    else { o.vel = v; o.thrownBy = p; }
  }
  if (G) broadcast(grabState());
}
function tkImpact(o, x, y, z, speed, by, selfDrone) { // something thrown hit hard: hurt it and whatever it hit
  if (speed < 9) return;
  const isTank = G.tanks.includes(o), big = isTank ? 3.4 : 2.4;
  const dmg = Math.min(isTank ? 60 : 40, (speed - 6) * 1.6); // never a one-shot kill: a full-power crate throw does 40, a tank 60
  if (selfDrone) hitDrone(o.id, dmg * 1.5, by);
  for (const v of players.values()) {
    if (!v.inMatch || !v.alive || v === by || v === o || G.mode !== 'versus') continue; // only opponents get hurt
    if (Math.hypot(v.pos[0] - x, v.pos[1] + 0.9 - y, v.pos[2] - z) < big) damage(v, dmg, by, 'telekinesis');
  }
  for (const d of [...G.drones]) if (d !== o && Math.hypot(d.p[0] - x, d.p[1] - y, d.p[2] - z) < 2.4 + (ROBOTS[d.type]?.size || 1)) hitDrone(d.id, dmg, by);
  broadcast({ t: 'thud', p: [x, y, z], s: speed });
}
function updateTK(t, dt) {
  for (const p of players.values()) {
    if (!p.grab) continue;
    const o = tkTarget(p.grab);
    if (!p.alive || !p.inMatch || !p.ws || !o || ((p.grab.kind === 'player' || p.grab.kind === 'tank') && !o.alive) || (p.grab.kind === 'tank' && o.driver !== null) || t - p.grab.at > TK_HOLD) { tkRelease(p, false); continue; }
    const pt = holdPoint(p);
    if (p.grab.kind === 'player') { if (t - (p.grab.sent || 0) > 0.05) { p.grab.sent = t; send(o.ws, { t: 'held', pt, by: p.id }); } }
    else { const k = Math.min(1, dt * (p.grab.kind === 'tank' ? 5 : 9)); for (let i = 0; i < 3; i++) o.p[i] += (pt[i] - (i === 1 ? (p.grab.kind === 'tank' ? 1.2 : p.grab.kind === 'prop' ? 0.5 : 0.9) : 0) - o.p[i]) * k; }
  }
  // thrown robots, props and tanks fly until they hit something. They move in small steps and stick
  // exactly where they hit, instead of being snapped onto the top of whatever they hit.
  const solidAt = (x, y, z) => {
    if (y < G.world.heightAt(x, z)) return true;
    if (G.blocks?.has(Math.floor(x) + ',' + Math.floor(y) + ',' + Math.floor(z))) return true;
    for (const pi of G.world.panelsNear(x, z, 1)) { const P = G.world.panels[pi]; if (P.alive && x > P.min[0] - 0.4 && x < P.max[0] + 0.4 && y > P.min[1] - 0.4 && y < P.max[1] + 0.4 && z > P.min[2] - 0.4 && z < P.max[2] + 0.4) return true; }
    return false;
  };
  for (const o of [...G.props, ...G.drones, ...G.tanks]) {
    if (!o.vel) continue;
    if (o.alive === false || o.driver != null) { o.vel = null; continue; }
    const isDrone = G.drones.includes(o), isTank = G.tanks.includes(o), by = o.thrownBy?.inMatch ? o.thrownBy : null;
    o.vel[1] -= 24 * dt;
    const speed = Math.hypot(...o.vel), n = Math.max(1, Math.ceil(speed * dt / 0.35));
    let hit = false, hitBody = null;
    for (let s = 0; s < n && !hit && !hitBody; s++) {
      const px = o.p[0], py = o.p[1], pz = o.p[2];
      for (let i = 0; i < 3; i++) o.p[i] += o.vel[i] * dt / n;
      if (solidAt(o.p[0], o.p[1], o.p[2])) {
        hit = true;
        o.p[0] = px; o.p[1] = py; o.p[2] = pz; // back to the last free spot: it stays right where it hit
        break;
      }
      if (speed > 8 && !o.bumped) {
        for (const v of players.values()) if (v.inMatch && v.alive && v !== o.thrownBy && G.mode === 'versus' && Math.hypot(v.pos[0] - o.p[0], v.pos[1] + 0.9 - o.p[1] - (isTank ? 1 : 0), v.pos[2] - o.p[2]) < (isTank ? 2.6 : 1.5)) { hitBody = v; break; }
        if (!hitBody) for (const d of G.drones) if (d !== o && Math.hypot(d.p[0] - o.p[0], d.p[1] - o.p[1], d.p[2] - o.p[2]) < 1 + (ROBOTS[d.type]?.size || 1)) { hitBody = d; break; }
      }
    }
    if (hit || hitBody) {
      if (!o.bumped && speed > 9) { // only the first big impact hurts
        if (hit) { const vl = speed || 1; blast(o.p[0] + o.vel[0] / vl * 0.5, o.p[1] + (isTank ? 1 : 0.3) + o.vel[1] / vl * 0.5, o.p[2] + o.vel[2] / vl * 0.5, 'impact', by, (speed - 6) / 42 * (isTank ? 2.5 : isDrone ? 1.3 : 1)); } // smashes building walls and blocks it hits
        tkImpact(o, o.p[0], o.p[1] + (isTank ? 1 : 0), o.p[2], speed * (isTank ? 1.6 : 1), by, isDrone); // tanks hit much harder
        if (isTank) { o.hp -= (speed - 6) * 2; if (o.hp <= 0) destroyTank(o, by); }
        o.bumped = true;
      }
      if (hitBody) o.vel = [o.vel[0] * -0.2, 2, o.vel[2] * -0.2];
      else { o.vel = null; o.bumped = false; } // stick right where it hit (ground, wall, cliff face or block)
      if (!o.vel && o.kind === 2) { // a thrown block settles back into the grid where it landed (if it has support there)
        const x = Math.floor(o.p[0]), y = Math.round(o.p[1]), z = Math.floor(o.p[2]);
        G.props = G.props.filter(q => q !== o);
        if (!G.blocks.has(x + ',' + y + ',' + z) && blockSupported(x, y, z)) { const b = { x, y, z, c: o.c, hp: BLOCK_HP, owner: o.thrownBy?.id }; G.blocks.set(x + ',' + y + ',' + z, b); broadcast({ t: 'blk', a: [blkRow(b)], d: [] }); }
        else broadcast({ t: 'thud', p: o.p.slice(), s: 9 });
      }
    } else if (o.p[1] < -20) o.vel = null;
  }
  for (const d of G.drones) if (!d.vel && !d.heldBy && d.type && !ROBOTS[d.type].fly) d.p[1] = Math.max(d.p[1], G.world.heightAt(d.p[0], d.p[2]));
}

// ---------------- merging ("megazord" stacks) ----------------
// p.rideOn = id of the player directly below. Only the bottom of a stack walks.
function stackState() { return { t: 'stacks', list: [...players.values()].filter(p => p.inMatch && p.rideOn).map(p => [p.id, p.rideOn]) }; }
function stackTop(p) { let top = p, guard = 0; for (;;) { const up = [...players.values()].find(q => q.rideOn === top.id); if (!up || guard++ > 8) return top; top = up; } }
const MAX_STACK = 4;
function stackBottom(p) { let b = p, guard = 0; while (b.rideOn && guard++ < 10) { const q = players.get(b.rideOn); if (!q) break; b = q; } return b; }
function stackMembers(p) { // bottom first
  const out = [stackBottom(p)]; let guard = 0;
  for (;;) { const top = out[out.length - 1], up = [...players.values()].find(q => q.rideOn === top.id); if (!up || guard++ > 10) return out; out.push(up); }
}
function equalizeStacks() { // stacked players share one health pool
  for (const p of players.values()) if (p.inMatch && p.alive && !p.rideOn && [...players.values()].some(q => q.rideOn === p.id)) {
    const ms = stackMembers(p).filter(q => q.alive), avg = ms.reduce((a, q) => a + q.hp, 0) / ms.length;
    for (const q of ms) q.hp = Math.min(maxHp(q), avg);
  }
}
function stackSize(p) { // players in p's whole stack
  let bottom = p, guard = 0; while (bottom.rideOn && guard++ < 10) { const b = players.get(bottom.rideOn); if (!b) break; bottom = b; }
  let n = 1, top = bottom; guard = 0; for (;;) { const up = [...players.values()].find(q => q.rideOn === top.id); if (!up || guard++ > 10) return n; n++; top = up; }
}
function unstack(p, quiet) { // p leaves; anyone riding p hops off too
  let changed = false;
  if (p.rideOn) { p.rideOn = null; changed = true; }
  for (const q of players.values()) if (q.rideOn === p.id) { q.rideOn = null; changed = true; }
  if (changed && !quiet && G) broadcast(stackState());
  return changed;
}

// ---------------- robot siege (co-op wave defense) ----------------
const ROBOTS = {
  scout:  { i: 0, hp: 40,   speed: 7.5, fly: true,  dmg: 7,  rate: 0.8, range: 3.2, core: 15,  bounty: 8,   size: 0.8, aggro: 18 },
  gunner: { i: 1, hp: 90,   speed: 4.2, fly: false, dmg: 5,  rate: 0.7, range: 22,  core: 20,  bounty: 15,  size: 1.0, aggro: 24 },
  brute:  { i: 2, hp: 260,  speed: 3.0, fly: false, dmg: 22, rate: 1.2, range: 3.2, core: 45,  bounty: 30,  size: 1.5, aggro: 10 },
  bomber: { i: 3, hp: 70,   speed: 5.5, fly: false, bomb: true,                         core: 160, bounty: 25,  size: 0.9, aggro: 0 },
  boss:   { i: 4, hp: 2400, speed: 2.2, fly: false, dmg: 30, rate: 1.0, range: 26,  core: 90,  bounty: 300, size: 3.0, aggro: 30 },
  minion: { i: 5, hp: 45,   speed: 6.5, fly: false, dmg: 8,  rate: 0.8, range: 2.4, core: 0,   bounty: 0,   size: 0.7, aggro: 30 }, // summoned by the mob spawner gun
};
const MIND_TIME = 6; // halved for players with the Mind Shield passive
const WAVES = 8, CORE_HP = 3000, PREP_FIRST = 35, PREP = 25;
const UPGRADES = {
  dmg:   { name: 'Damage +20%',     cost: [100, 160, 220, 300] },
  hp:    { name: 'Max health +25',  cost: [80, 130, 180, 240] },
  rate:  { name: 'Fire rate +15%',  cost: [120, 180, 260] },
  speed: { name: 'Move speed +10%', cost: [80, 130, 180] },
  regen: { name: 'Regen +3 HP/s',   cost: [100, 160, 220] },
  ammo:  { name: '+3 rockets, +2 mines', cost: [40], repeat: true },
};
const dmgMult = p => 1 + 0.2 * ((p && p.up && p.up.dmg) || 0);
const maxHp = p => 100 + 25 * ((p.up && p.up.hp) || 0) + (p.passive === 'tough' ? 40 : 0);

function siegeSpawns(world, R) {
  if (world.lanes?.length) return world.lanes.map((L, i) => [L[0][0], L[0][1], i]);
  const out = [], a0 = R() * Math.PI * 2;
  for (let k = 0; k < 3; k++) {
    for (let t = 0; t < 40; t++) {
      const a = a0 + k * Math.PI * 2 / 3 + (R() - 0.5) * 0.5, r = CX * (0.66 + R() * 0.1);
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      if (world.dry(x, z, 1)) { out.push([x, z]); break; }
    }
  }
  return out.length ? out : [[CX + 80, CZ]];
}

// what each wave sends (scaled by player count)
function waveList(n, np) {
  const k = 0.7 + 0.3 * np, L = [];
  const add = (type, c) => { for (let i = 0; i < Math.round(c); i++) L.push(type); };
  add('scout', (3 + n * 1.5) * k);
  if (n >= 2) add('gunner', (n - 1) * 1.3 * k);
  if (n >= 3) add('brute', (n - 2) * 0.8 * k);
  if (n >= 3) add('bomber', (n - 2) * 0.6 * k);
  L.sort(() => Math.random() - 0.5);
  if (n === 4 || n === WAVES) L.push('boss');
  return L;
}

function siegeState() {
  const S = G.siege;
  return { t: 'siege', wave: S.wave, waves: WAVES, phase: S.phase, next: Math.max(0, Math.ceil(S.nextAt - now())), core: Math.max(0, Math.round(S.core)), coreMax: CORE_HP, left: S.queue.length + G.drones.length, ready: [...S.ready] };
}
function siegeSpawn() {
  const C = G.world.core || [CX, 20, CZ], a = Math.random() * Math.PI * 2, r = 6 + Math.random() * 5;
  const x = C[0] + Math.cos(a) * r, z = C[2] + Math.sin(a) * r;
  return [x, G.world.heightAt(x, z) + 1.5, z];
}
function sendUp(p) { send(p.ws, { t: 'up', credits: p.credits || 0, up: p.up || {}, maxHp: maxHp(p) }); }

// ---------------- summoned minions (mob spawner gun: one per shot, 5 each at most) ----------------
// They hunt the nearest enemy: other players and their minions in Versus, hostile robots elsewhere.
// With nothing to fight they trot after their owner. They fall apart after 30 s.
// is there something solid at a minion's body height here? (building wall or floor, placed block, steep ground)
function minionBlocked(x, y, z) {
  if (G.world.heightAt(x, z) > y + 0.7) return true;
  for (const pi of G.world.panelsNear(x, z, 0.6)) { const P = G.world.panels[pi]; if (P.alive && x > P.min[0] - 0.25 && x < P.max[0] + 0.25 && z > P.min[2] - 0.25 && z < P.max[2] + 0.25 && P.max[1] > y + 0.4 && P.min[1] < y + 1.2) return true; }
  for (let yy = Math.floor(y + 0.4); yy <= Math.floor(y + 1.2); yy++) if (G.blocks.has(Math.floor(x) + ',' + yy + ',' + Math.floor(z))) return true;
  return false;
}
// the highest thing to stand on at (x, z) that isn't above y
function minionSupport(x, z, y) {
  let s = G.world.heightAt(x, z);
  for (const pi of G.world.panelsNear(x, z, 0.4)) { const P = G.world.panels[pi]; if (P.alive && P.max[1] <= y + 0.6 && P.max[1] > s && x > P.min[0] && x < P.max[0] && z > P.min[2] && z < P.max[2]) s = P.max[1]; }
  const bx = Math.floor(x), bz = Math.floor(z);
  for (let yy = Math.floor(y + 0.6) - 1; yy >= Math.floor(s) - 1 && yy > Math.floor(y) - 40; yy--) if (G.blocks.has(bx + ',' + yy + ',' + bz)) { s = Math.max(s, yy + 1); break; }
  return s;
}
// Recall: rewind everyone 6 s. Players and robots go back to where they were with the health they had;
// whoever died in those 6 s comes back to life. (Kills already scored stay scored.)
const REWIND_PLAY = 2; // seconds the 6 s of rewind takes to play back on screen (3x speed)
function rewind(by, t) {
  if (t < (G.rewindAt || 0)) return; // one rewind at a time
  const i0 = (G.hist || []).findIndex(h => h.t >= t - 6);
  if (i0 < 0) return;
  const snap = G.hist[i0];
  G.rewindAt = t + REWIND_PLAY + 0.5; G.rewindUntil = t + REWIND_PLAY;
  // the path back: newest to oldest, every 0.2 s, for everyone who was alive at each moment
  const hs = G.hist.slice(i0).reverse().filter((h, k) => k % 2 === 0);
  const frames = hs.map(h => [...h.p].filter(([, s]) => s.alive).map(([id, s]) => [id, ...s.pos.map(v => +v.toFixed(2))]));
  const dframes = hs.map(h => [...h.d].map(([id, s]) => [id, ...s.p.map(v => +v.toFixed(2))]));
  const list = [];
  for (const q of players.values()) {
    const s = snap.p.get(q.id);
    if (!q.inMatch || !s || !s.alive || q.ghost || q.tank >= 0) continue;
    q.hp = s.hp; q.armor = s.armor; q.pos = s.pos.slice(); q.burnUntil = 0;
    if (!q.alive) { q.alive = true; q.respawnAt = 0; broadcast({ t: 'respawn', id: q.id, p: q.pos }); } // back from the dead
    list.push([q.id, ...q.pos]);
    sendInv(q);
  }
  const d = [];
  for (const r of G.drones) { const s = snap.d.get(r.id); if (s) { r.p = s.p.slice(); r.hp = s.hp; r.vel = null; d.push([r.id, ...r.p]); } }
  if (G.siege && snap.core !== undefined) G.siege.core = Math.max(G.siege.core, snap.core);
  broadcast({ t: 'rewind', by: by.id, list, d, frames, dframes, dur: REWIND_PLAY });
}

// ---------------- paint gun ----------------
// A blob that lands leaves a splat of the shooter's colour for 25 s. Enemies on it are slowed, the painter (and in
// Co-op/Siege their team) is sped up; anyone (or any robot) caught in the splash is "painted" for 5 s and takes +30% damage.
const PAINT_R = 2.2, PAINT_LIFE = 25;
const paintRow = q => [q.id, +q.x.toFixed(2), +q.y.toFixed(2), +q.z.toFixed(2), q.r, q.owner, q.c];
function paintSplat(p, x, y, z, t) {
  G.paint ||= []; G.paintId ||= 1;
  y = surfaceBelow(x, y, z); // a blob that hit a wall, a tree or a person drips down onto whatever is below
  const q = { id: G.paintId++, x, y, z, r: PAINT_R, owner: p.id, c: p.color, until: t + PAINT_LIFE };
  G.paint.push(q);
  const del = [];
  const mine = G.paint.filter(s => s.owner === p.id);
  if (mine.length > 60) { del.push(mine[0].id); G.paint = G.paint.filter(s => s !== mine[0]); }
  if (G.paint.length > 300) { del.push(G.paint[0].id); G.paint.shift(); }
  broadcast({ t: 'paint', add: [paintRow(q)], del });
  const hitIds = [];
  for (const v of players.values()) {
    if (v === p || !v.inMatch || !v.alive || (G.mode !== 'versus') || stackMembers(p).includes(v)) continue;
    if (Math.hypot(v.pos[0] - x, v.pos[1] + 0.9 - y, v.pos[2] - z) < PAINT_R + 1.2) { v.paintedUntil = t + 5; hitIds.push(v.id); damage(v, WEAPONS.paint.dmg, p, 'paint'); }
  }
  if (hitIds.length) broadcast({ t: 'painted', ids: hitIds, c: p.color, dur: 5 });
  for (const d of G.drones) if (!(d.owner && (d.owner === p.id || G.mode !== 'versus')) && Math.hypot(d.p[0] - x, d.p[1] - y, d.p[2] - z) < PAINT_R + 1) { d.paintedUntil = t + 5; hitDrone(d.id, WEAPONS.paint.dmg, p); }
}
// the top of whatever is under (x, y, z): ground (including craters), a roof or floor, or a placed block
function surfaceBelow(x, y, z) {
  const W = G.world;
  let yy = y + 0.6;
  for (let i = 0; i < 300; i++, yy -= 0.15) {
    if (yy <= W.heightAt(x, z)) return W.heightAt(x, z); // (the server has no density field; phones fit splats into craters themselves)
    if (G.blocks.has(Math.floor(x) + ',' + Math.floor(yy) + ',' + Math.floor(z))) return Math.floor(yy) + 1;
    for (const pi of W.panelsNear(x, z, 0.2)) { const P = W.panels[pi]; if (P.alive && x > P.min[0] && x < P.max[0] && z > P.min[2] && z < P.max[2] && yy < P.max[1] && yy > P.min[1]) return P.max[1]; }
  }
  return W.heightAt(x, z);
}
// ---------------- freeze gun ice / smoke gun clouds ----------------
const iceRow = q => [q.id, q.x, q.z, q.r];
const SMOKE_R = 6, SMOKE_LIFE = 20;
const smokeRow = q => [q.id, +q.x.toFixed(2), +q.y.toFixed(2), +q.z.toFixed(2), q.r, +(q.until - now()).toFixed(1), q.owner];
function smokeCloud(p, x, y, z, t) {
  G.smoke ||= []; G.smokeId ||= 1;
  y = surfaceBelow(x, y, z);
  const q = { id: G.smokeId++, x, y, z, r: SMOKE_R, owner: p.id, until: t + SMOKE_LIFE };
  G.smoke.push(q); const del = [];
  const mine = G.smoke.filter(s => s.owner === p.id);
  if (mine.length > 4) { del.push(mine[0].id); G.smoke = G.smoke.filter(s => s !== mine[0]); }
  broadcast({ t: 'smoke', add: [smokeRow(q)], del });
}
const inSmoke = (q, x, y, z) => Math.hypot(x - q.x, z - q.z) < q.r && y > q.y - 1.5 && y < q.y + q.r * 0.9;
function updateSmoke(t, dt) {
  if (!G.smoke?.length) return;
  const gone = G.smoke.filter(q => t > q.until);
  if (gone.length) { G.smoke = G.smoke.filter(q => t <= q.until); broadcast({ t: 'smoke', add: [], del: gone.map(q => q.id) }); }
  if (Math.floor(t * 2) === Math.floor((t - dt) * 2)) return; // stings twice a second
  for (const q of G.smoke) {
    const o = players.get(q.owner);
    for (const v of players.values()) {
      if (!v.inMatch || !v.alive || v.id === q.owner || G.mode !== 'versus' || (o && stackMembers(o).includes(v))) continue;
      if (inSmoke(q, v.pos[0], v.pos[1] + 0.9, v.pos[2])) damage(v, WEAPONS.smoke.dmg / 2, o, 'smoke');
    }
    for (const d of G.drones) if (!(d.owner && (d.owner === q.owner || G.mode !== 'versus')) && inSmoke(q, d.p[0], d.p[1], d.p[2])) hitDrone(d.id, WEAPONS.smoke.dmg / 2, o);
  }
}
function updateIce(t) {
  if (!G.ice?.length || !G.ice.some(q => t > q.until)) return;
  const del = G.ice.filter(q => t > q.until).map(q => q.id); G.ice = G.ice.filter(q => t <= q.until);
  broadcast({ t: 'ice', add: [], del });
}
const onEnemyPaint = (d, t) => (G.paint || []).some(q => q.until > t && (!d.owner || q.owner !== d.owner) && Math.hypot(d.p[0] - q.x, d.p[2] - q.z) < q.r && Math.abs(d.p[1] - q.y) < 2);

function updateMinions(t, dt) {
  const T = ROBOTS.minion;
  for (const d of [...G.drones]) {
    if (!d.owner) continue;
    const owner = players.get(d.owner);
    if (!owner || !owner.inMatch || t > d.until) { G.drones = G.drones.filter(q => q !== d); broadcast({ t: 'droneDown', id: d.id, p: d.p }); continue; }
    if (d.heldBy || d.vel) continue;
    let tgt = null, tp = null, bd = T.aggro;
    if (G.mode === 'versus') {
      const mates = new Set(stackMembers(owner).map(q => q.id));
      for (const v of players.values()) {
        if (!v.inMatch || !v.alive || v.ghost || mates.has(v.id) || (v.invisUntil > t && !(v.revealUntil > t))) continue;
        const dd = Math.hypot(v.pos[0] - d.p[0], v.pos[1] - d.p[1], v.pos[2] - d.p[2]); if (dd < bd) { bd = dd; tgt = v; tp = v.pos; }
      }
    }
    for (const e of G.drones) {
      if (e === d || (e.owner && (G.mode !== 'versus' || e.owner === d.owner))) continue;
      const dd = Math.hypot(e.p[0] - d.p[0], e.p[1] - d.p[1], e.p[2] - d.p[2]); if (dd < bd) { bd = dd; tgt = e; tp = e.p; }
    }
    const goal = tp || owner.pos, dx = goal[0] - d.p[0], dz = goal[2] - d.p[2], dist = Math.hypot(dx, dz) || 1;
    // walk toward it; a wall, cliff or block in the way gets climbed (straight up, then over the top)
    d.climbing = false;
    if (dist > (tgt ? T.range * 0.8 : 4)) {
      const sp = Math.min(dist, T.speed * (d.slowUntil > t ? 0.5 : 1) * dt * (tgt ? 1 : dist > 15 ? 1.5 : 1)), nx = d.p[0] + dx / dist * sp, nz = d.p[2] + dz / dist * sp;
      d.yaw = Math.atan2(-dx, -dz);
      if (minionBlocked(nx + dx / dist * 0.35, d.p[1], nz + dz / dist * 0.35)) { d.p[1] += 4 * dt; d.vy = 0; d.climbing = true; }
      else { d.p[0] = nx; d.p[2] = nz; }
    }
    if (!d.climbing) { // stand on whatever is underneath (ground, floor, roof or block), or fall onto it
      const s = minionSupport(d.p[0], d.p[2], d.p[1]);
      if (d.p[1] > s + 0.05) { d.vy = (d.vy || 0) - 20 * dt; d.p[1] = Math.max(s, d.p[1] + d.vy * dt); } else { d.p[1] = s; d.vy = 0; }
    }
    if (tgt && t > d.zap && bd < T.range + 1 && Math.abs((tgt.pos || tgt.p)[1] - d.p[1]) < 2.5) {
      d.zap = t + T.rate;
      if (tgt.pos) { damage(tgt, T.dmg, owner, 'minion'); broadcast({ t: 'zap', d: d.id, p: tgt.id }); }
      else { hitDrone(tgt.id, T.dmg * 1.5, owner); broadcast({ t: 'zap', d: d.id, dp: tgt.p }); }
    }
  }
}

function spawnRobot(type) {
  const S = G.siege, T = ROBOTS[type], [sx, sz, lane] = S.spawns[Math.floor(Math.random() * S.spawns.length)];
  const x = sx + (Math.random() - 0.5) * 6, z = sz + (Math.random() - 0.5) * 6;
  const g = G.world.heightAt(x, z);
  const hp = T.hp * (1 + 0.12 * (S.wave - 1)) * (type === 'boss' && S.wave < WAVES ? 0.55 : 1);
  G.drones.push({ id: G.droneId++, type, p: [x, T.fly ? g + 6 : g, z], hp, max: hp, zap: now() + 1, smash: 0, yaw: 0, lane, wp: 1 });
}

function updateSiege(dt) {
  const S = G.siege, t = now();
  if (S.phase === 'prep') {
    const ready = [...players.values()].filter(p => p.inMatch && p.ws);
    if (t > S.nextAt || (ready.length && ready.every(p => S.ready.has(p.id)))) {
      S.wave++; S.phase = 'wave'; S.ready.clear();
      S.queue = waveList(S.wave, Math.max(1, ready.length)); S.spawnAt = t;
      broadcast({ t: 'alert', msg: S.wave === WAVES ? `🤖 FINAL WAVE ${S.wave}!` : `🤖 Wave ${S.wave} incoming!` });
    }
  } else {
    const np = [...players.values()].filter(p => p.inMatch).length;
    const hostile = G.drones.filter(d => !d.owner).length;
    if (S.queue.length && t > S.spawnAt && hostile < 10 + 3 * np) { spawnRobot(S.queue.shift()); S.spawnAt = t + Math.max(0.5, 1.6 - S.wave * 0.12); }
    if (!S.queue.length && !hostile) {
      if (S.wave >= WAVES) return endMatch('crew', `You held the line through all ${WAVES} waves!`);
      const bonus = 80 + S.wave * 20;
      for (const p of players.values()) if (p.inMatch) { p.credits = (p.credits || 0) + bonus; sendUp(p); }
      S.earned += bonus;
      S.phase = 'prep'; S.nextAt = t + PREP;
      broadcast({ t: 'alert', msg: `✔ Wave ${S.wave} cleared! +${bonus} 💰 — upgrade in the 🛒 shop` });
    }
  }
  // robot AI
  const alive = [...players.values()].filter(p => p.inMatch && p.alive);
  const C = S.coreP;
  for (const d of [...G.drones]) {
    const T = ROBOTS[d.type];
    if (d.owner) continue; // summoned minions have their own brain (updateMinions)
    if (d.heldBy || d.vel) continue; // in someone's telekinetic grip, or flying through the air
    let tgt = null, bd = T.aggro;
    for (const p of alive) { if (p.invisUntil > t && !(p.revealUntil > t)) continue; const dd = Math.hypot(p.pos[0] - d.p[0], p.pos[2] - d.p[2]); if (dd < bd) { bd = dd; tgt = p; } }
    // no player nearby: march along the lane's waypoints, then on to the core
    let tp = tgt ? tgt.pos : C;
    const L = d.lane !== undefined && G.world.lanes?.[d.lane];
    if (!tgt && L && d.wp < L.length) {
      const w = L[d.wp];
      if (Math.hypot(w[0] - d.p[0], w[1] - d.p[2]) < 5) d.wp++;
      else tp = [w[0], 0, w[1]];
    }
    const dx = tp[0] - d.p[0], dz = tp[2] - d.p[2], dist = Math.hypot(dx, dz) || 1;
    const coreDist = Math.hypot(C[0] - d.p[0], C[2] - d.p[2]);
    const stop = tgt ? (T.range > 6 ? T.range * 0.6 : T.range * 0.7) : 4 + T.size;
    const spd = T.speed * (d.slowUntil > t ? 0.5 : 1);
    if (dist > stop) { d.p[0] += dx / dist * spd * dt; d.p[2] += dz / dist * spd * dt; d.yaw = Math.atan2(-dx, -dz); }
    const ground = G.world.heightAt(d.p[0], d.p[2]);
    d.p[1] = T.fly ? d.p[1] + ((Math.max(ground + 3, (tgt ? tgt.pos[1] + 1.5 : C[1] + 4)) - d.p[1]) * Math.min(1, 2 * dt)) : ground;
    // ground robots smash through walls in their way
    if (!T.fly && t > d.smash) {
      const y = d.p[1] + 1, rr = T.size * 0.7 + 0.4;
      for (const pi of G.world.panelsNear(d.p[0], d.p[2], rr + 2)) {
        const P = G.world.panels[pi];
        if (!P.alive) continue;
        if (d.p[0] > P.min[0] - rr && d.p[0] < P.max[0] + rr && d.p[2] > P.min[2] - rr && d.p[2] < P.max[2] + rr && y > P.min[1] - 1 && y < P.max[1] + 1) { d.smash = t + 0.6; blast(d.p[0] - dx / dist, y, d.p[2] - dz / dist, 'smash', null); break; }
      }
    }
    if (T.bomb) {
      if (coreDist < 5 + T.size) { G.drones = G.drones.filter(x => x !== d); S.core -= T.core; blast(d.p[0], d.p[1] + 1, d.p[2], 'tank', null); broadcast({ t: 'droneDown', id: d.id, p: d.p }); }
      continue;
    }
    if (t < d.zap) continue;
    if (tgt && Math.hypot(tgt.pos[0] - d.p[0], tgt.pos[1] - d.p[1], tgt.pos[2] - d.p[2]) < T.range + 1) {
      d.zap = t + T.rate; damage(tgt, T.dmg * (1 + 0.06 * (S.wave - 1)), null, 'drone'); broadcast({ t: 'zap', d: d.id, p: tgt.id });
    } else if (!tgt && coreDist < 5 + T.size + (T.range > 6 ? 8 : 0)) {
      d.zap = t + T.rate; S.core -= T.core * 0.5; broadcast({ t: 'zap', d: d.id, core: C });
    }
  }
  if (S.core <= 0 && !G.over) return endMatch('robots', `The reactor core was destroyed on wave ${S.wave}.`);
  if (t > (S.stateAt || 0)) { S.stateAt = t + 0.5; broadcast(siegeState()); }
}

const ADV = makeAdventure({ getG: () => G, players, broadcast, send, damage, blast, now, ROBOTS, endMatch });

// ---------------- tick ----------------
let lastTick = now();
setInterval(() => {
  const t = now(), dt = t - lastTick; lastTick = t;
  if (phase !== 'playing' || !G) return;
  // abandoned match (everyone disconnected for 15s) -> back to lobby
  if ([...players.values()].some(p => p.inMatch && p.ws)) G.emptySince = null;
  else if (!G.emptySince) G.emptySince = t;
  else if (t - G.emptySince > 15) {
    phase = 'lobby'; G = null;
    for (const [id, p] of players) if (!p.ws) players.delete(id); else p.inMatch = false;
    broadcast(lobbyState());
    return;
  }
  for (const p of players.values()) {
    if (!p.inMatch) continue;
    if (!p.alive && t > p.respawnAt && !G.over) {
      p.alive = true; p.hp = maxHp(p);
      p.pos = G.mode === 'coop' ? G.world.zones[p.zone].spawn.slice() : G.mode === 'siege' ? siegeSpawn() : G.mode === 'adventure' ? ADV.spawnPos() : clearSpawn(G.world);
      broadcast({ t: 'respawn', id: p.id, p: p.pos });
    }
    if (p.alive && p.hp < maxHp(p) && t - p.lastHurt > (p.passive === 'regen' ? 1.5 : 4)) p.hp = Math.min(maxHp(p), p.hp + (p.passive === 'regen' ? 24 : 12) * dt); // Fast Regen: sooner and twice as fast
    if (p.alive && p.up?.regen) p.hp = Math.min(maxHp(p), p.hp + 3 * p.up.regen * dt);
    if ((!p.alive || !p.ws) && p.tank >= 0) { const k = G.tanks[p.tank]; k.driver = null; p.tank = -1; broadcast({ t: 'tanks', tanks: tankState() }); }
  }
  for (const pu of G.pickups) if (!pu.active && t > pu.at) { pu.active = true; pu.type = randPickup(); broadcast({ t: 'pu', i: pu.i, active: true, type: pu.type }); }
  for (const k of G.tanks) if (!k.alive && t > k.at) { Object.assign(k, { alive: true, hp: k.max, vel: null, p: [k.spot.x, k.spot.y, k.spot.z], yaw: k.spot.yaw, driver: null }); broadcast({ t: 'tanks', tanks: tankState() }); }
  if (G.mode === 'coop' && !G.over) {
    if (G.meeting && (t > G.meeting.ends || G.meeting.voters.every(id => G.meeting.votes.has(id) || !players.get(id)?.ws))) resolveMeeting();
    if (t - G.start > G.timeLimit) {
      const sab = G.saboteur && players.get(G.saboteur);
      endMatch('saboteur', `💥 Time ran out!${sab ? ` The saboteur was ${sab.name}.` : ''}`);
    }
  }
  const rewinding = t < (G.rewindUntil || 0);
  updateSmoke(t, dt); updateIce(t);
  if (G.paint?.length && G.paint[0] && G.paint.some(q => t > q.until)) { const del = G.paint.filter(q => t > q.until).map(q => q.id); G.paint = G.paint.filter(q => t <= q.until); broadcast({ t: 'paint', add: [], del }); }
  if (G.paint?.length && Math.floor(t * 4) !== Math.floor((t - dt) * 4)) for (const d of G.drones) if (onEnemyPaint(d, t)) d.slowUntil = Math.max(d.slowUntil || 0, t + 0.3); // robots wade through paint
  if (G.mode === 'siege' && !G.over && !rewinding) updateSiege(dt);
  if (G.mode === 'adventure' && !G.over && !rewinding) ADV.update(dt);
  if (G.drones.length && !rewinding) updateMinions(t, dt);
  if (!G.hist?.length || t - G.hist.at(-1).t >= 0.1) { // Recall: the last 6.5 s of everyone's position and health
    (G.hist ||= []).push({ t, p: new Map([...players.values()].filter(q => q.inMatch).map(q => [q.id, { pos: q.pos.slice(), hp: q.hp, armor: q.armor || 0, alive: q.alive }])), d: new Map(G.drones.map(d => [d.id, { p: d.p.slice(), hp: d.hp }])), core: G.siege?.core });
    while (G.hist.length && t - G.hist[0].t > 6.5) G.hist.shift();
  }
  if (G.tempBlocks?.length && G.tempBlocks.some(b => t > b.until)) { const old = G.tempBlocks.filter(b => t > b.until); G.tempBlocks = G.tempBlocks.filter(b => t <= b.until); for (const b of old) b.hp = 0; blocksChanged(old.filter(b => G.blocks.get(b.x + ',' + b.y + ',' + b.z) === b)); }
  for (const v of players.values()) if (v.saved && !(v.nullUntil > t)) { for (const k in v.saved) if (v.saved[k] > t) v[k] = v.saved[k]; v.saved = null; } // the jam wears off
  for (const v of players.values()) if (v.ctrlBy) { // mind control ends: time up, either one died or left
    const c = players.get(v.ctrlBy);
    if (t > v.ctrlUntil || !v.alive || !v.inMatch || !c || !c.alive || !c.inMatch) { broadcast({ t: 'mind', ctl: v.ctrlBy, tgt: v.id, end: true }); v.ctrlBy = null; }
  }
  updateTK(t, dt);
  updateCharges(t);
  if (G.mines.length) updateMines(t);
  // burning (flamethrower): damage over time in small chunks; water puts it out
  for (const v of players.values()) {
    if (!(v.burnUntil > t)) continue;
    if (!v.alive || (G.world.water !== null && v.pos[1] < G.world.water - 0.3)) { v.burnUntil = 0; continue; }
    v.burnAcc = (v.burnAcc || 0) + v.burnDps * dt;
    if (v.burnAcc >= 3) { const a = v.burnAcc; v.burnAcc = 0; damage(v, a, v.burnBy?.inMatch ? v.burnBy : null, 'flamer'); }
  }
  for (const d of G.drones) {
    if (!(d.burnUntil > t)) continue;
    d.burnAcc = (d.burnAcc || 0) + d.burnDps * dt;
    if (d.burnAcc >= 4) { const a = d.burnAcc; d.burnAcc = 0; hitDrone(d.id, a, d.burnBy?.inMatch ? d.burnBy : null); }
  }
  if (G.mode === 'versus' && !G.over && t - G.start > G.timeLimit) {
    const best = [...players.values()].filter(p => p.inMatch).sort((a, b) => b.kills - a.kills)[0];
    endMatch(best?.id, best ? `Time! ${best.name} wins with ${best.kills} eliminations.` : 'Time!');
  }
  equalizeStacks();
  // Snapshots only carry the players / tanks / crates whose state changed since the last one
  // (robots move constantly, so they always go out). Every 20th snapshot (1 s) is a full one.
  const N = G.net || (G.net = { tick: 0, p: new Map(), k: new Map(), o: new Map() }), full = N.tick++ % 20 === 0;
  const diff = (kind, rows) => {
    const last = N[kind], out = [], seen = new Set();
    // Unchanged rows aren't re-sent, but the first tick something is unchanged IS sent: that repeat
    // tells phones it has stopped (zero velocity), so their prediction doesn't carry it past where it stopped.
    const moved = N[kind + 'Moved'] || (N[kind + 'Moved'] = new Set());
    for (const r of rows) {
      const s = JSON.stringify(r), id = r[0]; seen.add(id);
      const changed = last.get(id) !== s;
      if (full || changed || moved.has(id)) { out.push(r); last.set(id, s); if (changed) r.changed = true; }
      if (changed) moved.add(id); else moved.delete(id);
    }
    const gone = []; for (const id of last.keys()) if (!seen.has(id)) { last.delete(id); moved.delete(id); gone.push(id); }
    return [out, gone];
  };
  const [pr] = diff('p', [...players.values()].filter(p => p.inMatch).map(p => [p.id, +p.pos[0].toFixed(2), +p.pos[1].toFixed(2), +p.pos[2].toFixed(2), +p.yaw.toFixed(2), +p.pitch.toFixed(2), Math.round(p.hp), (p.alive ? 1 : 0) | (p.shieldUntil > t ? 2 : 0) | (p.ghost ? 4 : 0) | (p.ws ? 0 : 8) | (p.growUntil > t ? 16 : 0) | (p.shrinkUntil > t ? 32 : 0) | (p.burnUntil > t ? 64 : 0) | (p.invisUntil > t && !(p.revealUntil > t) ? 128 : 0) | (p.paintedUntil > t ? 256 : 0) | (p.phaseUntil > t ? 512 : 0), p.grap || 0, p.kills, p.deaths, p.anim || 0, p.sec2 || 0, Math.round(p.armor || 0), p.tank ?? -1]));
  // how old each position is, in 1/100 s, so phones can place it at the moment it was true (phones and server tick out of step)
  for (const r of pr) { const q = players.get(r[0]); r.push(r.changed ? Math.max(0, Math.min(9, Math.round((t - (q?.posT ?? t)) * 100))) : 0); } // a repeat (stopped) row means "still here now"
  const [kr] = diff('k', G.tanks.map(k => [k.i, +k.p[0].toFixed(2), +k.p[1].toFixed(2), +k.p[2].toFixed(2), +k.yaw.toFixed(2), k.driver || 0, Math.round(k.hp), k.alive ? 1 : 0]));
  const [orows, ogone] = diff('o', G.props.map(o => [o.id, +o.p[0].toFixed(2), +o.p[1].toFixed(2), +o.p[2].toFixed(2), o.kind, o.c || 0]));
  const snap = { t: 'snap', n: N.tick, time: Math.round(Math.max(0, G.timeLimit - (t - G.start)) * 10) / 10 };
  if (pr.length) snap.p = pr;
  if (kr.length) snap.k = kr;
  if (orows.length) snap.o = orows;
  if (ogone.length) snap.og = ogone;
  if (full) snap.full = 1;
  if (G.drones.length || full || N.hadD) snap.d = G.drones.map(d => [d.id, +d.p[0].toFixed(2), +d.p[1].toFixed(2), +d.p[2].toFixed(2), d.type ? ROBOTS[d.type].i : 0, d.max ? +(d.hp / d.max).toFixed(2) : 1, +(d.yaw || 0).toFixed(2), d.owner || 0]);
  N.hadD = G.drones.length > 0; // one empty list after the last robot dies, so phones clear it
  broadcastPlaying(snap);
  if (G.mode === 'coop' && Math.floor(t) !== Math.floor(t - dt)) coopStatus();
}, 50);

// ---------------- messages ----------------
function handle(ws, m) {
  const p = ws.pid ? players.get(ws.pid) : null;
  if (m.t === 'clog') { const who = players.get(ws.pid); console.log(`[client ${who?.name || '?'}] ${String(m.msg).slice(0, 400)}`); return; }
  switch (m.t) {
    case 'hello': { // host screen or player
      if (m.host) { ws.host = true; send(ws, { t: 'build', build: BUILD }); send(ws, lobbyState()); if (G) sendSpectatorStart(ws); return; }
      let pl = [...players.values()].find(x => x.token === m.token && m.token);
      // same name from the same device under another address (tnesh.local vs IP, http vs https
      // keep separate logins): that's the same person, not a second player
      const nm = cleanName(m.name).toLowerCase();
      if (!pl && nm !== 'player') pl = [...players.values()].find(x => !x.gone && x.ip && x.ip === ws.ip && (x.name || '').toLowerCase() === nm);
      if (pl && m.token) pl.token = m.token;
      if (!pl) {
        if (activePlayers().length >= MAX_PLAYERS) return send(ws, { t: 'error', msg: 'Game is full (8 players).' });
        pl = { id: nextId++, token: m.token, color: freeColor(), inMatch: false, kills: 0, deaths: 0, modules: [], pos: [0, 0, 0], yaw: 0, pitch: 0, hp: 100, alive: false };
        players.set(pl.id, pl);
      }
      if (pl.ws && pl.ws !== ws) { try { pl.ws.close(); } catch { } }
      pl.ws = ws; pl.gone = false; ws.pid = pl.id; pl.ip = ws.ip;
      pl.name = cleanName(m.name); pl.cls = CLASSES.includes(m.cls) ? m.cls : 'shrink'; pl.passive = PASSIVES.includes(m.passive) ? m.passive : 'none'; pl.sec = SECONDARIES.includes(m.sec) ? m.sec : 'grapple';
      pl.weapon = WEAPON_IDS.includes(m.weapon) ? m.weapon : 'blaster';
      pl.model = ['bot', 'knight', 'alien', 'bear', 'ninja', 'blob'].includes(m.model) ? m.model : 'bot';
      if (typeof m.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(m.color)) pl.color = m.color.toLowerCase(); // picked on the join screen
      pl.langs = Array.isArray(m.langs) ? m.langs.filter(l => Puz.LANG_IDS.includes(l)) : [];
      send(ws, { t: 'welcome', id: pl.id, color: pl.color, build: BUILD });
      broadcast(lobbyState());
      if (G && phase !== 'lobby') {
        if (!pl.inMatch && G.mode !== 'coop') { // late join into versus / siege
          Object.assign(pl, { inMatch: true, hp: 100, alive: true, kills: 0, deaths: 0, respawnAt: 0, shieldUntil: 0, lastHurt: 0, ghost: false, modules: [], grap: null, ...INV0() });
          pl.pos = G.mode === 'siege' ? siegeSpawn() : G.mode === 'adventure' ? ADV.spawnPos() : clearSpawn(G.world);
          if (G.siege) { pl.credits = G.siege.earned; pl.up = {}; }
        }
        send(ws, {
          t: 'start', mode: G.mode, seed: G.seed, map: G.map, zones: G.mode === 'coop' ? G.world.zones.length : 0, timeLimit: G.timeLimit, rejoin: true,
          consoles: G.mode === 'coop' ? consoleList() : [],
          players: [...players.values()].filter(x => x.inMatch).map(x => ({ id: x.id, name: x.name, color: x.color, cls: x.cls, passive: x.passive, model: x.model, sec: x.sec, weapon: x.weapon })),
    pickups: G.pickups, tanks: tankState(), blocks: blockState(),
          you: pl.inMatch ? { id: pl.id, spawn: pl.pos } : null, explosions: G.explosions,
        });
        if (pl.inMatch) sendRole(pl);
        broadcast({ t: 'joined', id: pl.id, name: pl.name, color: pl.color, cls: pl.cls, passive: pl.passive, model: pl.model, sec: pl.sec, weapon: pl.weapon });
        if (pl.inMatch) sendInv(pl);
        send(ws, mineState()); send(ws, grabState()); send(ws, blockState()); send(ws, { t: 'paint', add: (G.paint || []).map(paintRow), full: 1 });
        send(ws, { t: 'ice', add: (G.ice || []).map(iceRow), full: 1 }); send(ws, { t: 'smoke', add: (G.smoke || []).map(smokeRow), full: 1 });
        send(ws, { t: 'pdmg', list: G.world.panels.map((P, i) => [i, P.alive ? P.hp : 0]).filter(([, hp]) => hp < 1) }); // building damage so far
        send(ws, stackState());
        if (G.siege && pl.inMatch) { sendUp(pl); send(ws, siegeState()); }
        if (G.adv) ADV.sendState(true);
        coopStatus();
      }
      return;
    }
    case 'settings': if (m.saboteur) settings.saboteur = m.saboteur; if (m.mode) settings.mode = m.mode; if (Number.isInteger(m.chapter) && m.chapter >= 0 && m.chapter < CHAPTERS.length) settings.chapter = m.chapter; if (m.map && (m.map === 'random' || MAP_IDS.includes(m.map))) settings.map = m.map; if (typeof m.destruct === 'boolean') settings.destruct = m.destruct; broadcast(lobbyState()); return;
    case 'startGame': if (phase === 'lobby') startMatch(['coop', 'siege', 'adventure'].includes(m.mode) ? m.mode : 'versus'); return;
    case 'endGame': if (G && !G.over) endMatch(null, 'Match ended by host.'); return;
    case 'leave': if (p) { p.gone = true; p.inMatch = false; broadcast(lobbyState()); } return;
  }
  if (!p || !G || !p.inMatch || G.over) return;
  const t = now();
  switch (m.t) {
    case 's': // movement state
      if (!p.alive) return;
      if (Array.isArray(m.p) && m.p.length === 3 && m.p.every(Number.isFinite)) { p.pos = m.p; p.posT = t; }
      p.yaw = +m.y || 0; p.pitch = +m.x || 0;
      p.grap = Array.isArray(m.g) ? m.g.map(v => +(+v).toFixed(2)) : null;
      p.anim = m.a | 0; p.sec2 = m.s2 | 0; if (Number.isFinite(m.e)) p.eyeH = Math.max(0.3, Math.min(12, m.e));
      if (p.tank >= 0) { const k = G.tanks[p.tank]; k.p = p.pos.slice(); k.yaw = p.yaw; }
      return;
    case 'shoot': {
      if (!p.alive) return;
      const W = WEAPONS[p.weapon] || WEAPONS.blaster;
      p.revealUntil = t + 0.6; // firing gives away an invisible player for a moment
      const ends = Array.isArray(m.es) ? m.es.slice(0, 10) : [m.e];
      const bv = W.ball && Array.isArray(m.v) && m.v.length === 3 && m.v.every(Number.isFinite) ? m.v : undefined; // a ricochet ball's launch speed: every phone works out the same arc
      broadcast({ t: 'shot', id: p.id, o: m.o, es: ends, w: p.weapon, v: bv });
      if (p.ghost) return;
      const hits = (Array.isArray(m.hits) ? m.hits : m.hit ? [m.hit] : []).slice(0, W.melee ? 5 : Math.max(1, W.pellets));
      const blkHurt = [], pHurt = new Map(), knocked = new Map();
      for (const h of hits) {
        if (!h) continue;
        if (h.type === 'prop') { // gas barrels go up when shot, burned or zapped (not frozen, painted or slashed)
          const o = G.props.find(x => x.id === h.id);
          if (o && o.kind === 1 && !o.boom && !W.frost && !W.paint && !W.melee && !W.heal && !W.grav && Math.hypot(o.p[0] - p.pos[0], o.p[2] - p.pos[2]) < W.range + 5) { o.boom = true; barrelBoom(o, p); }
          continue;
        }
        if (h.type === 'panel' && false) { // (buildings are indestructible now)
          const P = G.world.panels[h.i];
          if (P && P.alive && !W.flame && !W.heal && !W.frost) { P.hp -= W.dmg * (W.melee ? 1.5 : 1) * (p.growUntil > t ? 6 : 1) / 450; if (P.hp <= 0.001) { P.hp = 0; P.alive = false; } pHurt.set(h.i, +P.hp.toFixed(4)); }
          continue;
        }
        if (h.type === 'block' && Array.isArray(h.c)) { const b = G.blocks.get(h.c.join(',')); if (b) { b.hp -= W.dmg * (W.melee ? 1.5 : 1); blkHurt.push(b); } continue; }
        if (h.type === 'player') {
          const v = players.get(h.id);
          if (!v || v === p) continue;
          if (W.heal && G.mode !== 'versus') { // heal a teammate
            if (v.alive && v.hp < maxHp(v)) { v.hp = Math.min(maxHp(v), v.hp + W.heal); send(p.ws, { t: 'hitmark', kill: false, heal: true }); }
            continue;
          }
          if (W.modes) { // anti-grav gun: lift, speed up or grow whoever you shoot (teammates too, outside Versus, as a buff)
            const mode = W.modes.includes(m.mode) ? m.mode : 'lift';
            if (v.alive && v.tank < 0 && !(v.phaseUntil > t)) {
              if (mode === 'lift' && v.passive !== 'heavy') send(v.ws, { t: 'debuff', kind: 'lift', vy: 7, dur: 2.5 });
              if (mode === 'speed') { v.zoom = Math.min(1, (v.zoomUntil > t ? v.zoom || 0 : 0) + 0.1); v.zoomUntil = t + 5; send(v.ws, { t: 'debuff', kind: 'zoom', amt: +v.zoom.toFixed(2), dur: 5 }); }
              if (mode === 'grow') { v.big = Math.min(1, (v.bigUntil > t ? v.big || 0 : 0) + 0.1); v.bigUntil = t + 8; send(v.ws, { t: 'debuff', kind: 'big', amt: +v.big.toFixed(2), dur: 8 }); broadcast({ t: 'big', id: v.id, s: +(1 + v.big).toFixed(2), dur: 8 }); }
            }
            if (G.mode !== 'versus') continue; // only hurts in Versus
          }
          damage(v, W.dmg * (h.head ? W.head * (p.passive === 'headhunter' ? 1.3 : 1) : 1), p, p.weapon || 'blaster');
          if (W.knock && (G.mode === 'versus' || v === p)) knocked.set(v, (knocked.get(v) || 0) + W.knock);
          if (G.mode === 'versus' && v.alive && !W.heal) onHitPassive(p, v, t);
          if (W.frost && v.alive && G.mode === 'versus') { v.frost = Math.min(0.75, Math.max(0.4, (t - (v.frostAt || 0) < 1 ? v.frost || 0 : 0) + 0.08)); v.frostAt = t; v.slowUntil = t + 1.5; if (v.ws) send(v.ws, { t: 'debuff', kind: 'frost', amt: +v.frost.toFixed(2), dur: 1.5 }); } // freeze: the first hit slows 40%, building to 75%
          if (W.burn && v.alive && (G.mode === 'versus' || v === p)) { v.burnUntil = t + W.burn; v.burnBy = p; v.burnDps = W.burnDps; } // sets them on fire
          if (W.heal && p.alive) p.hp = Math.min(maxHp(p), p.hp + W.dmg * 0.7); // versus: drain
        } else if (h.type === 'drone') { hitDrone(h.id, W.dmg * 1.1, p); if (p.passive === 'chill') { const d = G.drones.find(x => x.id === h.id); if (d && !(d.owner && (d.owner === p.id || G.mode !== 'versus'))) d.slowUntil = t + 1; } if (W.frost) { const d = G.drones.find(x => x.id === h.id); if (d && !(d.owner && (d.owner === p.id || G.mode !== 'versus'))) d.slowUntil = t + 1.5; } if (W.burn) { const d = G.drones.find(x => x.id === h.id); if (d) { d.burnUntil = t + W.burn; d.burnBy = p; d.burnDps = W.burnDps; } } if (W.heal && p.alive) p.hp = Math.min(maxHp(p), p.hp + W.dmg * 0.5); }
      }
      blocksChanged(blkHurt);
      if (pHurt.size) broadcast({ t: 'pdmg', list: [...pHurt] });
      for (const [v, k0] of knocked) { // knockback: shoved away from the shooter (Heavy Hitter shoves 2x harder, Heavy players half as far)
        if (!v.alive || v.tank >= 0) continue;
        const k = k0 * (p.passive === 'hitter' ? 2 : 1) * (v.passive === 'heavy' ? 0.5 : 1) * (p.growUntil > t ? 2 : 1);
        let dx = v.pos[0] - p.pos[0], dz = v.pos[2] - p.pos[2];
        if (W.ball && Array.isArray(m.kd) && m.kd.length === 3 && m.kd.every(Number.isFinite)) { dx = m.kd[0]; dz = m.kd[2]; } // a ricochet ball shoves you the way it was rolling
        const l = Math.hypot(dx, dz) || 1;
        send(v.ws, { t: 'knock', v: [dx / l * k, Math.min(W.ball ? 9 : 8, 1.5 + k * 0.25), dz / l * k] });
      }
      return;
    }
    case 'pin': { // mind control: the controller's stick, look and taps, passed on to the puppet's phone
      const v = players.get(m.id);
      if (!v || v.ctrlBy !== p.id || !v.ws) return;
      const num = (x, lim) => Number.isFinite(+x) ? Math.max(-lim, Math.min(lim, +x)) : 0;
      send(v.ws, { t: 'pin', mx: num(m.mx, 1), my: num(m.my, 1), y: num(m.y, 1e4), x: num(m.x, 1.6), f: m.f ? 1 : 0, h: m.h ? 1 : 0, e: Array.isArray(m.e) ? m.e.filter(e => typeof e === 'string').slice(0, 8) : [] });
      return;
    }
    case 'ice': { // freeze gun spraying water: a patch of ice you can walk on (30 s)
      if (!p.alive || p.weapon !== 'freezer' || G.world.water === null || !Array.isArray(m.p)) return;
      const [x, z] = m.p.map(Number); if (![x, z].every(Number.isFinite) || Math.hypot(x - p.pos[0], z - p.pos[2]) > 22) return;
      if (G.world.heightAt(x, z) > G.world.water - 0.2) return; // only over water
      G.ice ||= []; G.iceId ||= 1;
      const near = G.ice.find(q => Math.hypot(q.x - x, q.z - z) < 1.3);
      if (near) { near.until = t + 30; return; }
      const q = { id: G.iceId++, x: +x.toFixed(2), z: +z.toFixed(2), r: 1.9, until: t + 30 };
      G.ice.push(q); const del = [];
      if (G.ice.length > 500) del.push(G.ice.shift().id);
      broadcast({ t: 'ice', add: [iceRow(q)], del });
      return;
    }
    case 'summon': { // mob spawner gun: three minions appear where you aimed
      if (!p.alive || p.ghost || p.weapon !== 'summoner' || p.tank >= 0 || (p.summonAt || 0) > t) return;
      if (!(Array.isArray(m.p) && m.p.length === 3 && m.p.every(Number.isFinite))) return;
      const [x, , z] = m.p; if (Math.hypot(x - p.pos[0], z - p.pos[2]) > 40) return;
      p.summonAt = t + 1.85; p.revealUntil = t + 0.6;
      const mine = G.drones.filter(d => d.owner === p.id);
      for (const d of mine.slice(0, Math.max(0, mine.length + 1 - 5))) { G.drones = G.drones.filter(q => q !== d); broadcast({ t: 'droneDown', id: d.id, p: d.p }); } // at most 5 each: the oldest falls apart
      {
        const mx = x, mz = z, T = ROBOTS.minion;
        G.drones.push({ id: G.droneId++, type: 'minion', owner: p.id, p: [mx, G.world.heightAt(mx, mz), mz], hp: T.hp, max: T.hp, zap: t + 0.8, yaw: p.yaw || 0, until: t + 30 });
      }
      broadcast({ t: 'shot', id: p.id, o: m.o || m.p, es: [m.p], w: 'summoner' });
      return;
    }
    case 'cheat': { // test servers only (CHEATS=1): set inventory fields
      if (!process.env.CHEATS || !m.set) return;
      for (const k of ['rockets', 'grenades', 'nades', 'cluster', 'hp']) if (k in m.set) p[k] = +m.set[k];
      if (m.set.hitDrone) hitDrone(m.set.hitDrone, +m.set.dmg || 100, p);
      sendInv(p); return;
    }
    case 'rocket': { // kind: rocket | grenade | shell
      if (!p.alive || p.ghost) return;
      const kind = ['rocket', 'mine', 'shell', 'nade', 'cluster', 'paint', 'smoke'].includes(m.kind) ? m.kind : 'rocket';
      if ((kind === 'paint' || kind === 'smoke') && p.weapon !== kind) return;
      p.revealUntil = t + 0.6;
      if (kind === 'nade') { if (!(p.nades > 0)) return; p.nades--; }
      if (kind === 'cluster') { if (!(p.cluster > 0)) return; p.cluster--; }
      if (kind === 'rocket') { if (p.rockets <= 0) return; p.rockets--; }
      if (kind === 'mine') { if (p.grenades <= 0) return; p.grenades--; } // inventory field 'grenades' now holds mines
      if (kind === 'shell' && p.tank < 0) return;
      broadcast({ t: 'rocket', id: p.id, rid: m.rid, o: m.o, v: m.v, kind });
      sendInv(p);
      return;
    }
    case 'pickup': {
      const pu = G.pickups[m.i | 0];
      if (!pu || !pu.active || !p.alive) return;
      const sp = G.world.powerSpots[pu.i];
      if (Math.hypot(sp.x - p.pos[0], sp.y - (p.pos[1] + 1), sp.z - p.pos[2]) > 4) return;
      const ty = pu.type;
      if (ty === 'health' && p.hp >= 100) return;
      if (ty === 'armor' && p.armor >= 100) return;
      if (ty === 'rockets') p.rockets = Math.min(9, p.rockets + 3);
      if (ty === 'grenades') p.grenades = Math.min(9, p.grenades + 3);
      if (ty === 'nades') p.nades = Math.min(9, (p.nades || 0) + 3);
      if (ty === 'cluster') p.cluster = Math.min(6, (p.cluster || 0) + 2);
      if (ty === 'armor') p.armor = Math.min(100, p.armor + 50);
      if (ty === 'health') p.hp = Math.min(maxHp(p), p.hp + 50);
      if (ty === 'haste') { p.hasteUntil = t + 12; send(ws, { t: 'buff', kind: 'haste', dur: 12 }); }
      pu.active = false; pu.at = t + 20;
      broadcast({ t: 'pu', i: pu.i, active: false, type: ty, by: p.id });
      sendInv(p);
      return;
    }
    case 'tank': {
      if (!m.exit) unstack(p);
      if (m.exit) {
        if (p.tank >= 0) { const k = G.tanks[p.tank]; k.driver = null; k.p = p.pos.slice(); k.yaw = p.yaw; p.tank = -1; if (k.heli && k.p[1] > G.world.heightAt(k.p[0], k.p[2]) + 1) { k.vel = [0, 0, 0]; k.thrownBy = null; } } // an abandoned helicopter drops out of the sky
      } else {
        const k = G.tanks[m.i | 0];
        if (!k || !k.alive || k.driver !== null || k.heldBy || k.vel || p.tank >= 0 || !p.alive || p.ghost) return; // not while it's being lifted or flying
        if (Math.hypot(k.p[0] - p.pos[0], k.p[2] - p.pos[2]) > 6) return;
        k.driver = p.id; p.tank = k.i; p.pos = k.p.slice();
      }
      sendInv(p);
      broadcast({ t: 'tanks', tanks: tankState() });
      return;
    }
    case 'explode': {
      if (p.ghost || !Array.isArray(m.p)) return;
      const [x, y, z] = m.p.map(Number); if (![x, y, z].every(Number.isFinite)) return;
      if (m.kind === 'paint') { broadcast({ t: 'rgone', rid: m.rid }); if (Math.hypot(x - p.pos[0], z - p.pos[2]) < 60) paintSplat(p, x, y, z, t); return; }
      if (m.kind === 'smoke') { broadcast({ t: 'rgone', rid: m.rid }); if (Math.hypot(x - p.pos[0], z - p.pos[2]) < 60) { blast(x, y, z, 'smoke', p); smokeCloud(p, x, y, z, t); } return; } // the canister itself hits hard; the cloud only stings
      const kind = ['rocket', 'shell', 'nade', 'cluster'].includes(m.kind) ? m.kind : 'rocket';
      broadcast({ t: 'rgone', rid: m.rid });
      if (kind === 'cluster') { // bursts into 6 bomblets that land in a ring
        blast(x, y, z, 'cluster', p);
        for (let k = 0; k < 6; k++) { const a = k / 6 * Math.PI * 2 + Math.random(), r = 3 + Math.random() * 2.5, bx = x + Math.cos(a) * r, bz = z + Math.sin(a) * r;
          setTimeout(() => { if (G) blast(bx, Math.max(G.world.heightAt(bx, bz), y - 3) + 0.3, bz, 'cluster', p); }, 250 + k * 90); }
      } else blast(x, y, z, kind, p);
      return;
    }
    case 'mine': { // a thrown mine has come to rest: arm it
      if (!Array.isArray(m.p)) return;
      const [x, y, z] = m.p.map(Number); if (![x, y, z].every(Number.isFinite)) return;
      if (Math.hypot(x - p.pos[0], z - p.pos[2]) > 45) return;
      broadcast({ t: 'rgone', rid: m.rid });
      const mine = G.mines.filter(q => q.owner === p.id);
      if (mine.length >= 3) G.mines = G.mines.filter(q => q !== mine[0]); // max 3 each: the oldest fizzles
      G.mines.push({ id: G.mineId++, owner: p.id, p: [x, y, z], armAt: t + 1.2, until: t + 120 });
      broadcast(mineState());
      return;
    }
    case 'grab': { // telekinesis gun: pick something up
      if (!p.alive || p.ghost || p.weapon !== 'grav' || p.grab || p.tank >= 0) return;
      if (m.kind === 'block' && Array.isArray(m.id)) { // pluck a placed block out of the grid: it becomes a loose block you can throw
        const b = G.blocks.get(m.id.join(',')); if (!b) return;
        if (Math.hypot(b.x + 0.5 - p.pos[0], b.y - p.pos[1], b.z + 0.5 - p.pos[2]) > TK_RANGE * (p.growUntil > t ? 4 : 1) + 2) return;
        b.hp = 0; blocksChanged([b]);
        const o = { id: ++G.propId, kind: 2, c: b.c, hp: Math.max(1, b.hpWas || 30), p: [b.x + 0.5, b.y, b.z + 0.5], vel: null, heldBy: null };
        G.props.push(o); m.kind = 'prop'; m.id = o.id;
      }
      let kind = ['player', 'drone', 'prop', 'tank'].includes(m.kind) ? m.kind : null; if (!kind) return;
      if (kind === 'player' && players.get(m.id | 0)?.phaseUntil > t) return; // you can't grab someone who's intangible
      if (kind === 'tank') { // a driven tank: lift the driver, and the tank comes with them
        const k = G.tanks[m.id | 0]; if (!k || !k.alive) return;
        if (k.driver !== null) { m.id = k.driver; kind = 'player'; }
      }
      const g = { kind, id: kind === 'player' ? +m.id : m.id | 0, at: t };
      const o = tkTarget(g); if (!o || o === p || o.heldBy) return;
      if (kind === 'player' && (!o.alive || o.passive === 'heavy' || players.get(o.rideOn))) return; // Heavy players can't be lifted
      const op = kind === 'player' ? o.pos : o.p, dist = Math.hypot(op[0] - p.pos[0], op[1] - p.pos[1], op[2] - p.pos[2]);
      if (dist > TK_RANGE * (p.growUntil > t ? 4 : 1) + 2) return;
      g.d = Math.max(kind === 'tank' || o.tank >= 0 ? 6 : 3.5, Math.min(9, dist * 0.6));
      o.heldBy = p.id; o.vel = null; p.grab = g;
      if (kind === 'player') unstack(o);
      broadcast(grabState());
      return;
    }
    case 'throw': if (Number.isFinite(m.y) && Number.isFinite(m.x)) { p.yaw = m.y; p.pitch = m.x; } tkRelease(p, !m.drop); return;
    case 'slam': { // I hit something hard while held or thrown by someone's telekinesis
      const holder = [...players.values()].find(q => q.grab && q.grab.kind === 'player' && q.grab.id === p.id);
      const by = holder || (t - (p.thrownAt || 0) < 3.5 ? p.thrownBy : null);
      if (!p.alive || !by || t - (p.slamAt || 0) < 0.8) return;
      if (G.mode !== 'versus') return; // teammates can be carried around safely
      const s = Math.min(45, +m.s || 0); if (s < 6) return;
      p.slamAt = t;
      damage(p, Math.min(35, 5 + (s - 6) * 1.5), by.inMatch ? by : null, 'telekinesis'); // at most 35 per slam
      if (s > 10) tkImpact(p, p.pos[0], p.pos[1] + 0.9, p.pos[2], s * 0.8, by.inMatch ? by : null, false);
      return;
    }
    case 'place': { // put a block in an empty grid cell next to something solid
      if (!p.alive || p.ghost || p.tank >= 0 || t < (p.placeAt || 0) || !Array.isArray(m.c) || m.c.length !== 3 || !m.c.every(Number.isInteger)) return;
      const [x, y, z] = m.c, k = x + ',' + y + ',' + z;
      if (G.blocks.has(k) || y < 0 || y > 90 || x < 0 || z < 0 || x >= SX || z >= SZ) return;
      const S = p.growUntil > t ? 4 : 1;
      if (Math.hypot(x + 0.5 - p.pos[0], y + 0.5 - p.pos[1] - 1.5 * S, z + 0.5 - p.pos[2]) > 9 * S) return;
      for (const v of players.values()) { // never inside someone
        if (!v.inMatch || !v.alive) continue;
        const R = 0.38 * (v.growUntil > t ? 4 : 1), H = 1.75 * (v.growUntil > t ? 4 : 1);
        if (v.pos[0] + R > x && v.pos[0] - R < x + 1 && v.pos[2] + R > z && v.pos[2] - R < z + 1 && v.pos[1] + H > y && v.pos[1] < y + 1) return;
      }
      if (G.blocks.size >= MAX_BLOCKS + (G.mapBlocks || 0) || !blockSupported(x, y, z)) return;
      p.blocksPlaced = [...(p.blocksPlaced || [])].filter(q => G.blocks.has(q));
      if (p.blocksPlaced.length >= MAX_PER_PLAYER) { const old = G.blocks.get(p.blocksPlaced.shift()); if (old) { old.hp = 0; blocksChanged([old]); } } // oldest one crumbles
      const b = { x, y, z, c: p.color, hp: BLOCK_HP, owner: p.id };
      G.blocks.set(k, b); p.blocksPlaced.push(k); p.placeAt = t + 0.15;
      broadcast({ t: 'blk', a: [blkRow(b)], d: [] });
      return;
    }
    case 'tkpull': { // yank what you're holding much closer
      if (!p.grab) return;
      p.grab.d = p.grab.kind === 'tank' || players.get(p.grab.id)?.tank >= 0 && p.grab.kind === 'player' ? 5 : 1.8; p.grab.at = Math.min(t, p.grab.at + 1.5); // reel them all the way in, right in front of you (buys a little more hold time)
      return;
    }
    case 'dig': { // shovel: carve a little dirt where you're looking
      if (p.ghost || !p.alive || p.sec !== 'shovel' || !Array.isArray(m.p) || t < (p.digAt || 0)) return;
      const [x, y, z] = m.p.map(Number); if (![x, y, z].every(Number.isFinite)) return;
      if (Math.hypot(x - p.pos[0], y - p.pos[1] - 1.5, z - p.pos[2]) > 12 * (p.growUntil > t ? 4 : 1)) return;
      p.digAt = t + 0.3;
      blast(x, y, z, 'dig', p);
      return;
    }
    case 'ability': {
      if (p.cls === 'recall' && !p.ghost && p.inMatch && !(p.nullUntil > t)) { if (t - (p.recallAt ?? -99) < 44) return; p.recallAt = t; rewind(p, t); return; } // works even when you're dead
      if (p.cls === 'nullify' && p.alive && !p.ghost) { // Null Field: shut off everyone's powers within 12 m for 3 s, and break any mind control
        if (p.ctrlBy) p.ctrlUntil = 0; // works even while you're being controlled: you break free
        for (const q of players.values()) if (q.ctrlBy === p.id) q.ctrlUntil = 0;
        for (const v of players.values()) {
          if (v === p || !v.inMatch || !v.alive || Math.hypot(v.pos[0] - p.pos[0], v.pos[1] - p.pos[1], v.pos[2] - p.pos[2]) > 12) continue;
          if (v.ctrlBy) v.ctrlUntil = 0; // puppets nearby are freed
          if (G.mode === 'versus' || v.ctrlBy) jam(v, t, 3); else for (const q of players.values()) if (q.ctrlBy === v.id) q.ctrlUntil = 0;
        }
        broadcast({ t: 'ability', id: p.id, cls: 'nullify', p: p.pos });
        return;
      }
      if (!p.alive || p.ghost || p.nullUntil > t) return;
      // merged: an ability affects the whole stack, and movement abilities move the bottom player (who carries everyone)
      const team = stackMembers(p).filter(q => q.alive), base = team[0];
      for (const q of team) {
        if (p.cls === 'shield') q.shieldUntil = t + 3.5;
        if (p.cls === 'grow') { q.growUntil = t + SIZE_TIME; q.shrinkUntil = 0; }
        if (p.cls === 'shrink') { q.shrinkUntil = t + SIZE_TIME; q.growUntil = 0; }
        if (p.cls === 'invis') q.invisUntil = t + 7;
        if (p.cls === 'phase') q.phaseUntil = t + 5;
      }
      if (p.cls === 'teleport' && Array.isArray(m.to) && m.to.length === 3 && m.to.every(Number.isFinite) && Math.hypot(m.to[0] - p.pos[0], m.to[2] - p.pos[2]) < 70) base.pos = m.to.slice();
      if (p.cls === 'speed') for (const v of players.values()) { // you, your stack and (outside Versus) teammates within 10 m run 45% faster for 5 s
        if (!v.inMatch || !v.alive) continue;
        if (v === p || team.includes(v) || (G.mode !== 'versus' && Math.hypot(v.pos[0] - p.pos[0], v.pos[2] - p.pos[2]) < 10)) { v.hasteUntil = t + 5; send(v.ws, { t: 'buff', kind: 'haste', dur: 5 }); }
      }
      if (p.cls === 'hook') { // yank the player you're looking at over to you
        const v = players.get(m.target);
        if (!v || v === p || !v.inMatch || !v.alive || v.tank >= 0 || v.phaseUntil > t || team.includes(v) || Math.hypot(v.pos[0] - p.pos[0], v.pos[1] - p.pos[1], v.pos[2] - p.pos[2]) > 28) return;
        if (G.mode === 'versus') damage(v, 15, p, 'hook');
        if (v.alive && v.passive !== 'heavy') {
          // a hop timed so they land about 2.5 m in front of you
          const dx = p.pos[0] - v.pos[0], dz = p.pos[2] - v.pos[2], l = Math.hypot(dx, dz) || 1, vy = 7 + Math.max(0, p.pos[1] - v.pos[1]) * 0.8, T = 2 * vy / 24;
          const sp = Math.min(38, Math.max(0, l - 2.5) / T);
          send(v.ws, { t: 'thrown', v: [dx / l * sp, vy, dz / l * sp], by: p.id });
        }
        m.to = [v.pos[0], v.pos[1] + 1, v.pos[2]];
      }
      if (p.cls === 'wall') { // a 5 x 3 wall of blocks pops up 3 m in front of you, then crumbles after 10 s
        const fx = -Math.sin(p.yaw || 0), fz = -Math.cos(p.yaw || 0), rx = -fz, rz = fx, out = [];
        for (let i = -2; i <= 2; i++) {
          const cx = Math.floor(p.pos[0] + fx * 3 + rx * i), cz = Math.floor(p.pos[2] + fz * 3 + rz * i);
          let y0 = Math.floor(G.world.heightAt(cx + 0.5, cz + 0.5) + 0.3);
          if (p.pos[1] > y0 + 1.5) y0 = Math.floor(p.pos[1] + 0.3); // standing on a roof or block: build up from there
          for (let j = 0; j < 3; j++) {
            const y = y0 + j, k = cx + ',' + y + ',' + cz;
            if (G.blocks.has(k) || G.blocks.size >= MAX_BLOCKS + (G.mapBlocks || 0)) continue;
            const inside = [...players.values()].some(v => v.inMatch && v.alive && v.pos[0] + 0.4 > cx && v.pos[0] - 0.4 < cx + 1 && v.pos[2] + 0.4 > cz && v.pos[2] - 0.4 < cz + 1 && v.pos[1] + 1.75 > y && v.pos[1] < y + 1);
            if (inside) continue;
            const b = { x: cx, y, z: cz, c: p.color, hp: BLOCK_HP * 2, owner: p.id, until: t + 10 };
            G.blocks.set(k, b); out.push(b); (G.tempBlocks ||= []).push(b);
          }
        }
        if (out.length) broadcast({ t: 'blk', a: out.map(blkRow), d: [] });
      }
      if (p.cls === 'overload') { // 1.5 s of warning beeps, then a huge blast all around you (it never hurts you)
        const g0 = G;
        setTimeout(() => { if (G === g0 && !G.over && p.alive && p.inMatch) blast(p.pos[0], p.pos[1] + 1, p.pos[2], 'overload', p); }, 1500);
      }
      if (p.cls === 'mind') { // mind control: take over the player you're looking at for 12 s
        const v = players.get(m.target);
        const near = q => q && Math.hypot(v.pos[0] - q.pos[0], v.pos[1] - q.pos[1], v.pos[2] - q.pos[2]) < 50;
        if (!v || v === p || !v.inMatch || !v.alive || v.ghost) return;
        if (!(near(p) || [...players.values()].some(q => q.ctrlBy === p.id && near(q)))) return; // from your body or through a puppet's eyes
        if (v.ctrlBy && v.ctrlBy !== p.id) send(players.get(v.ctrlBy)?.ws, { t: 'mind', ctl: v.ctrlBy, tgt: v.id, end: true });
        const dur = MIND_TIME * (v.passive === 'mindshield' ? 0.5 : 1);
        v.ctrlBy = p.id; v.ctrlUntil = t + dur;
        broadcast({ t: 'mind', ctl: p.id, tgt: v.id, dur });
      }
      if (p.cls === 'lightning') { // a bolt from the sky lands where you're looking, 0.6 s later
        if (!(Array.isArray(m.to) && m.to.length === 3 && m.to.every(Number.isFinite) && Math.hypot(m.to[0] - p.pos[0], m.to[2] - p.pos[2]) < 110)) return;
        const [x, y, z] = m.to, g0 = G;
        setTimeout(() => { if (G === g0 && !G.over) blast(x, y + 0.3, z, 'lightning', p); }, 600);
      }
      if (p.cls === 'charge') { base.chargeUntil = t + CHARGE_TIME; base.chargeHit = new Set(team.map(q => q.id)); base.chargeDig = 0; }
      if (p.cls === 'heal' && team.length > 1) for (const q of team) q.hp = Math.min(maxHp(q), q.hp + 40);
      if (p.cls === 'heal') {
        for (const v of players.values()) if (v.inMatch && v.alive && (v === p || (G.mode !== 'versus' && Math.hypot(v.pos[0] - p.pos[0], v.pos[2] - p.pos[2]) < 9))) v.hp = Math.min(maxHp(v), v.hp + 40);
      }
      if (p.cls === 'shockwave') {
        for (const v of players.values()) {
          if (v === p || !v.inMatch || !v.alive) continue;
          if (Math.hypot(v.pos[0] - p.pos[0], v.pos[1] - p.pos[1], v.pos[2] - p.pos[2]) < 7.5) damage(v, 28, p, 'shockwave');
        }
        for (const d of [...G.drones]) if (Math.hypot(d.p[0] - p.pos[0], d.p[1] - p.pos[1], d.p[2] - p.pos[2]) < 8) hitDrone(d.id, 40, p);
      }
      broadcast({ t: 'ability', id: p.id, cls: p.cls, p: p.pos, to: m.to, ids: team.length > 1 ? team.map(q => q.id) : undefined, base: team.length > 1 ? base.id : undefined });
      return;
    }
    case 'stackSec': { // a rider's grapple / jetpack / glider moves the whole stack: hand it to the bottom player
      if (!p.alive || !p.rideOn || !['grapple', 'jet', 'glide'].includes(m.k)) return;
      const base = stackBottom(p);
      send(base.ws, { t: 'stackSec', k: m.k, on: !!m.on, a: Array.isArray(m.a) && m.a.length === 3 && m.a.every(Number.isFinite) ? m.a : null, from: p.id });
      return;
    }
    case 'fell': if (p.alive) damage(p, 999, null, 'fell'); return;
    case 'puz': {
      if (G.mode !== 'coop' || G.meeting) return;
      const mod = p.modules.find(x => x.id === m.mid);
      if (!mod) return;
      const r = Puz.act(mod, G.books[mod.model], m.a || {}, G.strikes);
      send(ws, { t: 'modules', modules: p.modules.map(Puz.publicView), result: r, mid: mod.id });
      if (r === 'strike') strike(p, `${p.name} made a mistake`);
      if (r === 'solved') broadcast({ t: 'solved', name: p.name });
      coopStatus();
      return;
    }
    case 'buy': {
      if (!G.siege) return;
      const U = UPGRADES[m.k]; if (!U) return;
      p.up = p.up || {};
      const lvl = p.up[m.k] || 0, cost = U.repeat ? U.cost[0] : U.cost[lvl];
      if (cost === undefined || (p.credits || 0) < cost) return;
      p.credits -= cost;
      if (U.repeat) { p.rockets = Math.min(12, (p.rockets || 0) + 3); p.grenades = Math.min(12, (p.grenades || 0) + 2); sendInv(p); }
      else { p.up[m.k] = lvl + 1; if (m.k === 'hp' && p.alive) p.hp += 25; }
      sendUp(p);
      return;
    }
    case 'ready':
      if (G.siege && G.siege.phase === 'prep') { if (G.siege.ready.has(p.id)) G.siege.ready.delete(p.id); else G.siege.ready.add(p.id); broadcast(siegeState()); }
      return;
    case 'mergeReq': return; // merging was removed
    case 'mergeReqOld': { // (old) ask another player to be my legs
      const b = players.get(+m.to);
      if (!b || b === p || !b.inMatch || !b.alive || !p.alive || p.rideOn || p.tank >= 0 || b.tank >= 0) return;
      if ([...players.values()].some(q => q.rideOn === p.id)) return; // can't bring your own riders
      if (Math.hypot(b.pos[0] - p.pos[0], b.pos[2] - p.pos[2]) > 6) return;
      if (stackSize(b) >= MAX_STACK) return send(p.ws, { t: 'alert', msg: `🤖 That stack is full (${MAX_STACK} high)` });
      b.mergeAsk = { from: p.id, at: t };
      send(b.ws, { t: 'mergeAsk', from: p.id, name: p.name });
      return;
    }
    case 'mergeOk': return; // merging was removed
    case 'mergeOkOld': {
      const a = players.get(+m.from);
      if (!a || !p.mergeAsk || p.mergeAsk.from !== a.id || t - p.mergeAsk.at > 12) return;
      p.mergeAsk = null;
      if (!a.alive || !p.alive || a.rideOn || a.tank >= 0 || p.tank >= 0) return;
      if (Math.hypot(a.pos[0] - p.pos[0], a.pos[2] - p.pos[2]) > 7) return;
      const top = stackTop(p);
      if (top === a || stackSize(p) >= MAX_STACK) return;
      a.rideOn = top.id;
      equalizeStacks();
      broadcast(stackState());
      broadcast({ t: 'alert', msg: `🤖 ${a.name} merged onto ${p.name}!` });
      return;
    }
    case 'unmerge': unstack(p); return;
    case 'callMeeting':
      if (G.mode === 'coop' && G.saboteur && p.meetingsLeft > 0 && !p.ghost && !G.meeting) { p.meetingsLeft--; startMeeting(p); }
      return;
    case 'vote':
      if (G.meeting && G.meeting.voters.includes(p.id) && !G.meeting.votes.has(p.id)) {
        G.meeting.votes.set(p.id, m.target === 'skip' ? 'skip' : +m.target);
        broadcast({ t: 'voted', id: p.id, n: G.meeting.votes.size, of: G.meeting.voters.length });
      }
      return;
    case 'sabotage': {
      if (G.saboteur !== p.id || G.saboteurOut || t < p.sabotageReady) return;
      const target = players.get(+m.target);
      if (!target || !target.inMatch) return;
      p.sabotageReady = t + 35;
      if (m.kind === 'blackout') send(target.ws, { t: 'effect', kind: 'blackout', dur: 15 });
      else if (m.kind === 'jam') send(target.ws, { t: 'effect', kind: 'jam', dur: 25 });
      else if (m.kind === 'clock') { G.timeLimit -= 20; broadcast({ t: 'alert', msg: '⚠️ Power surge! The bomb lost 20 seconds.' }); }
      send(ws, { t: 'sabReady', at: 35 });
      return;
    }
  }
}

function hitDrone(id, dmg, p) {
  const d = G.drones.find(x => x.id === id);
  if (!d) return;
  if (d.owner && p && (d.owner === p.id || G.mode !== 'versus')) return; // your own (or your team's) minions
  if (G.adv && ADV.invulnerable(d)) { if (p) send(p.ws, { t: 'hitmark', kill: false, shield: true }); return; } // adventure boss shielded by its adds
  d.hp -= dmg * dmgMult(p) * (p && p.growUntil > now() ? 6 : 1) * (d.paintedUntil > now() ? 1.3 : 1);
  if (p) send(p.ws, { t: 'hitmark', kill: d.hp <= 0 });
  if (d.hp <= 0) {
    G.drones = G.drones.filter(x => x !== d); broadcast({ t: 'droneDown', id, p: d.p, by: p ? p.id : null, type: d.type });
    if (G.adv) { ADV.onDroneDown(d); if (p && !d.owner) p.kills++; }
    if (G.siege && d.type && !d.owner) { // bounty goes to the whole team
      const b = ROBOTS[d.type].bounty; G.siege.earned += b;
      for (const q of players.values()) if (q.inMatch) { q.credits = (q.credits || 0) + b; sendUp(q); }
      if (p) p.kills++;
    }
  }
}

function sendSpectatorStart(ws) {
  send(ws, {
    t: 'start', mode: G.mode, seed: G.seed, map: G.map, zones: G.mode === 'coop' ? G.world.zones.length : 0, timeLimit: G.timeLimit, rejoin: true,
    consoles: G.mode === 'coop' ? consoleList() : [],
    players: [...players.values()].filter(x => x.inMatch).map(x => ({ id: x.id, name: x.name, color: x.color, cls: x.cls, passive: x.passive, model: x.model, sec: x.sec, weapon: x.weapon })),
    pickups: G.pickups, tanks: tankState(), blocks: blockState(),
    you: null, explosions: G.explosions,
  });
}

// build id = newest modification time of the game's files; phones reload when it changes
function buildId() {
  let m = 0;
  for (const dir of ['public', 'public/js', 'public/css', 'shared']) {
    const d = path.join(ROOT, dir);
    try { for (const f of fs.readdirSync(d)) { const st = fs.statSync(path.join(d, f)); if (st.isFile()) m = Math.max(m, st.mtimeMs); } } catch { }
  }
  return Math.floor(m).toString(36);
}
let BUILD = buildId();
setInterval(() => { const b = buildId(); if (b !== BUILD) { BUILD = b; broadcast({ t: 'build', build: b }); } }, 3000);

// compress larger messages (match starts, snapshots); tiny ones go as-is
const DEFLATE = { threshold: 400, zlibDeflateOptions: { level: 3 } };
const wss = new WebSocketServer({ server, path: '/ws', perMessageDeflate: DEFLATE });
wss.on('connection', (ws, req) => {
  sockets.add(ws); ws.ip = String(req?.socket?.remoteAddress || '').replace(/^::ffff:/, '');
  ws.on('message', data => { if (process.env.NETSTATS) { NET.in += data.length; NET.inN++; } let m; try { m = JSON.parse(data); } catch { return; } try { handle(ws, m); } catch (e) { console.error(e); } });
  ws.on('close', () => {
    sockets.delete(ws);
    const p = ws.pid && players.get(ws.pid);
    if (p && p.ws === ws) {
      p.ws = null;
      if (G) unstack(p);
      if (phase === 'lobby') { p.gone = true; players.delete(p.id); }
      broadcast(lobbyState());
    }
  });
});

// HTTPS copy of the game: phones only allow motion sensors (tilt-to-look, shake) on secure pages.
// Same game, same players, just a different address. Two certificates:
//  - self-signed, in ./certs: for https://<ip>:8443/ (the browser warns once)
//  - trusted, for *.<domain>, if TNESH_DOMAIN is set up (see domain-tls.js): no warning
let secure = null, domainCtx = null;
const selfSigned = (() => { try { return { key: fs.readFileSync(path.join(ROOT, 'certs/key.pem')), cert: fs.readFileSync(path.join(ROOT, 'certs/cert.pem')) }; } catch { return null; } })();
function startSecure(opts) {
  secure = https.createServer({
    ...opts,
    // browsers send the name they asked for: names under the domain get the trusted certificate, plain IP addresses the default one
    SNICallback: (name, cb) => cb(null, domainCtx && DT && name.endsWith('.' + DT.state.domain) ? domainCtx : undefined),
  }, server.listeners('request')[0]);
  const wss2 = new WebSocketServer({ server: secure, path: '/ws', perMessageDeflate: DEFLATE });
  wss2.on('connection', wss.listeners('connection')[0]);
  secure.listen(HTTPS_PORT, '0.0.0.0', () => { httpsUp = true; console.log(`  Motion controls (tilt / shake):      ${joinUrl().startsWith('https') ? joinUrl() : httpUrl().replace('http:', 'https:').replace(':' + PORT, ':' + HTTPS_PORT)}\n`); });
}
if (process.env.TNESH_DOMAIN || process.env.TNESH_DOMAIN_FILE) {
  DT = domainTls({
    dir: process.env.TLS_DIR || path.join(ROOT, 'certs-domain'),
    onCert: st => {
      domainCtx = tls.createSecureContext({ key: st.key, cert: st.cert });
      if (!secure) startSecure({ key: st.key, cert: st.cert });
    },
  });
}
if (!secure && selfSigned) startSecure(selfSigned);
if (!secure && !DT) console.log('  (no certs/ folder: HTTPS for motion controls is off)');

server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  🎮 Tnesh running!\n\n  Host screen (open on this laptop):  http://localhost:${PORT}/host`);
  console.log(`  Players join on their phones:       ${joinUrl()}`);
  if (LOCAL_NAME) console.log(`                                 or:  http://${LOCAL_NAME}:${PORT}/  (and https://${LOCAL_NAME}:${HTTPS_PORT}/ for motion controls)`);
  console.log('');
});
