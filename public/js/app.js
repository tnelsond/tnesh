import { MAPS } from '/shared/world.js';
import { LANGS } from '/shared/puzzles.js';
import { WEAPONS } from '/shared/weapons.js';
import { CHAPTERS } from '/shared/campaign.js';
import { Game, SEC_ICON } from './game.js';
import { Controls } from './controls.js';
import { PuzzleUI } from './puzzleui.js';
import { sfx, unlockAudio } from './audio.js';

const $ = id => document.getElementById(id);
const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
const screen = id => { // the lobby and your player settings share one screen
  if (id === 'lobby') { id = 'join'; $('lobbyPart').classList.remove('hidden'); $('gamePart').classList.remove('hidden'); $('joinBtn').classList.add('hidden'); $('autoSave').classList.remove('hidden'); }
  document.querySelectorAll('.screen').forEach(s => s.classList.toggle('show', s.id === id));
};
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const token = localStorage.getItem('token') || (() => { const t = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('token', t); return t; })();
let cls = localStorage.getItem('cls') || 'shrink';
if (cls === 'blink') cls = 'shrink';
let passive = localStorage.getItem('passive') || 'none';
document.querySelectorAll('#passives button').forEach(b => {
  b.classList.toggle('sel', b.dataset.pas === passive);
  b.onclick = () => { passive = b.dataset.pas; localStorage.setItem('passive', passive); document.querySelectorAll('#passives button').forEach(x => x.classList.toggle('sel', x === b)); if (joined) hello(); };
});
let sec = localStorage.getItem('sec') || 'grapple';
let weapon = WEAPONS[localStorage.getItem('weapon')] ? localStorage.getItem('weapon') : 'blaster';
let langs = JSON.parse(localStorage.getItem('langs') || '[]');
let panelMid = null;
let myId = null, lobby = null, joined = false, mode = 'versus', inGame = false;
let mergeAsk = null, mergeWait = null;
let adv = null, advMarkersSent = null, storyTimer = 0;
let siege = null, myUp = { credits: 0, up: {}, maxHp: 100 };
let role = null, modules = [], players = new Map(), coop = null, sabReadyAt = 0, meetingVoted = false;

// ---------------- network ----------------
let ws, queue = [];
const net = { send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); } };
function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => { if (joined) hello(); };
  ws.onmessage = e => onMsg(JSON.parse(e.data));
  ws.onclose = () => { setTimeout(connect, 1000); if (inGame) toast('Reconnecting…'); };
}
connect();
let color = /^#[0-9a-f]{6}$/i.test(localStorage.getItem('color') || '') ? localStorage.getItem('color') : null; // null: the server picks a free one
let model = localStorage.getItem('model') || 'bot';
function hello() { net.send({ t: 'hello', token, name: $('name').value, cls, passive, sec, langs, weapon, color, model }); }
document.querySelectorAll('#models button').forEach(b => {
  b.classList.toggle('sel', b.dataset.model === model);
  b.onclick = () => { model = b.dataset.model; localStorage.setItem('model', model); document.querySelectorAll('#models button').forEach(x => x.classList.toggle('sel', x === b)); if (joined) hello(); };
});

// ---------------- join screen ----------------
document.body.classList.toggle('touch', matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window);
$('name').value = localStorage.getItem('name') || '';
$('name').onchange = () => { const n = $('name').value.trim(); if (joined && n) { localStorage.setItem('name', n); hello(); } }; // renaming from the lobby
document.querySelectorAll('#classes button').forEach(b => {
  b.classList.toggle('sel', b.dataset.cls === cls);
  b.onclick = () => { cls = b.dataset.cls; localStorage.setItem('cls', cls); document.querySelectorAll('#classes button').forEach(x => x.classList.toggle('sel', x === b)); if (joined) hello(); };
});
{ // colour picker: a palette plus "any colour"
  const PAL = ['#ef476f', '#ffd166', '#06d6a0', '#118ab2', '#f78c6b', '#9b5de5', '#00f5d4', '#f15bb5', '#ffffff', '#8d99ae', '#2b9348', '#e63946', '#fb8500', '#4361ee', '#a0522d', '#222222'];
  const paint = () => { $('colors').querySelectorAll('button').forEach(b => b.classList.toggle('sel', b.dataset.c === color)); if (color) $('anyColor').value = color; };
  $('colors').innerHTML = PAL.map(c => `<button data-c="${c}" style="background:${c}" aria-label="${c}"></button>`).join('') + '<label>or any: <input type="color" id="anyColor" value="#ff70a6"></label>';
  const pick = c => { color = c.toLowerCase(); localStorage.setItem('color', color); paint(); if (joined) hello(); };
  $('colors').querySelectorAll('button').forEach(b => b.onclick = () => pick(b.dataset.c));
  $('anyColor').oninput = e => pick(e.target.value);
  paint();
}
const curQ = localStorage.getItem('quality') || 'auto';
document.querySelectorAll('#quality button').forEach(b => {
  b.classList.toggle('sel', b.dataset.q === curQ);
  b.onclick = () => {
    localStorage.setItem('quality', b.dataset.q);
    document.querySelectorAll('#quality button').forEach(x => x.classList.toggle('sel', x === b));
    game.setQuality(b.dataset.q);
  };
});
$('langs').innerHTML = Object.entries(LANGS).map(([k, L]) => `<button data-lang="${k}" class="${langs.includes(k) ? 'sel' : ''}"><b>${L.flag} ${L.name}</b><small>${L.en}</small></button>`).join('');
$('langs').querySelectorAll('button').forEach(b => b.onclick = () => {
  const k = b.dataset.lang;
  langs = langs.includes(k) ? langs.filter(x => x !== k) : [...langs, k];
  localStorage.setItem('langs', JSON.stringify(langs)); b.classList.toggle('sel', langs.includes(k));
  if (joined) hello();
});
$('agBtn').onclick = e => { e.stopPropagation(); game?.cycleAgMode?.(); };
$('agBtn').addEventListener('touchstart', e => e.stopPropagation(), { passive: true });
$('weapons').innerHTML = Object.entries(WEAPONS).map(([k, W]) => `<button data-w="${k}" class="${k === weapon ? 'sel' : ''}"><b>${W.icon} ${W.name}</b><small>${W.desc}</small></button>`).join('');
$('weapons').querySelectorAll('button').forEach(b => b.onclick = () => { weapon = b.dataset.w; localStorage.setItem('weapon', weapon); $('weapons').querySelectorAll('button').forEach(x => x.classList.toggle('sel', x === b)); if (joined) hello(); });
document.querySelectorAll('#secs button').forEach(b => {
  b.classList.toggle('sel', b.dataset.sec === sec);
  b.onclick = () => { sec = b.dataset.sec; localStorage.setItem('sec', sec); document.querySelectorAll('#secs button').forEach(x => x.classList.toggle('sel', x === b)); if (joined) hello(); };
});
// motion controls (gyro look, shake for ability): need a secure page and, on iPhone, permission
const motionOK = window.isSecureContext && 'DeviceMotionEvent' in window;
const motionPref = k => localStorage.getItem('motion_' + k) !== '0';
document.querySelectorAll('#motion button').forEach(b => {
  b.classList.toggle('sel', motionOK && motionPref(b.dataset.m)); b.disabled = !motionOK;
  b.onclick = () => { const on = !motionPref(b.dataset.m); localStorage.setItem('motion_' + b.dataset.m, on ? '1' : '0'); b.classList.toggle('sel', on); };
});
if (!motionOK && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
  const port = location.port === '8080' || !location.port ? 8443 : +location.port + 1000;
  $('motionNote').innerHTML = `Phones only allow tilt & shake on a secure page: open <a href="https://${location.hostname}:${port}/">https://${location.hostname}:${port}</a> and accept the warning (Advanced → Proceed).`;
}
async function startMotion() {
  if (!document.body.classList.contains('touch')) return;
  if (!motionOK) { // plain http: browsers block motion sensors here
    setTimeout(() => { net.send({ t: 'clog', msg: `motion check: not a secure page (${location.origin})` }); toast(`📱 Tilt & shake only work on the secure address: ${$('motionNote').textContent ? 'see the link on the join screen' : 'https://' + location.hostname + ':8443'}`, 6000); }, 3500);
    return;
  }
  // listen first; iPhone (and some newer browsers) only start sending events once permission is granted
  controls.setupMotion(() => motionPref('look'), () => motionPref('shake'));
  let perm = 'n/a';
  try { if (typeof DeviceMotionEvent.requestPermission === 'function') perm = await DeviceMotionEvent.requestPermission(); } catch (e) { perm = 'error ' + e.message; }
  try { if (typeof DeviceOrientationEvent?.requestPermission === 'function') await DeviceOrientationEvent.requestPermission(); } catch { }
  // after a few seconds, report what the sensors are doing (shows up in the laptop's server log) and help the player
  setTimeout(() => {
    const S = controls.motionStats || {};
    net.send({ t: 'clog', msg: `motion check: secure=${isSecureContext} perm=${perm} motionEvents=${S.motion} gyro=${S.rot} accel=${S.acc} orientationEvents=${S.orient} reportedAngle=${screen.orientation?.angle ?? window.orientation} usedAngle=${controls.screenAngle?.()} size=${innerWidth}x${innerHeight} ua=${navigator.userAgent.slice(0, 90)}` });
    if ((S.motion < 5 && S.orient < 5) || perm === 'denied') toast('📱 No motion data from this phone. In Brave: tap the lion icon → turn Shields off for this site, and check Settings → Site settings → Motion sensors → Allow. Then reload.', 9000);
  }, 3500);
}
$('joinBtn').onclick = () => {
  startMotion();
  const n = $('name').value.trim();
  if (!n) { $('joinErr').textContent = 'Enter a name!'; return; }
  localStorage.setItem('name', n);
  unlockAudio();
  joined = true; hello();
  goFullscreen();
};
function goFullscreen() {
  const d = document.documentElement;
  if (document.body.classList.contains('touch') && d.requestFullscreen && !document.fullscreenElement)
    d.requestFullscreen({ navigationUI: 'hide' }).then(() => screen.orientation?.lock?.('landscape').catch(() => { })).catch(() => { });
}

// ---------------- lobby ----------------
document.querySelectorAll('.mode').forEach(b => b.onclick = () => { net.send({ t: 'settings', mode: b.dataset.mode }); });
$('chapSel').innerHTML = CHAPTERS.map((C, i) => `<button data-ch="${i}"><b>${C.icon} ${i + 1}. ${C.title}</b><small>${C.from}</small></button>`).join('');
$('chapSel').querySelectorAll('button').forEach(b => b.onclick = () => net.send({ t: 'settings', chapter: +b.dataset.ch }));
$('mapSel').innerHTML = [['random', '🎲 Random', 'Surprise me'], ...Object.entries(MAPS).map(([k, v]) => [k, v.name, v.desc])].map(([k, n, d]) => `<button data-map="${k}"><b>${n}</b><small>${d}</small></button>`).join('');
$('mapSel').querySelectorAll('button').forEach(b => b.onclick = () => net.send({ t: 'settings', map: b.dataset.map }));
$('startBtn').onclick = () => { unlockAudio(); goFullscreen(); net.send({ t: 'startGame', mode: lobby?.settings?.mode || 'versus' }); };

function renderLobby() {
  $('lobbyPlayers').innerHTML = lobby.players.map(p => `<span class="chip ${p.connected ? '' : 'off'}" style="background:${p.color}">${esc(p.name)}${p.id === myId ? ' (you)' : ''} ${{ bot: '🤖', knight: '🛡️', alien: '👽', bear: '🐻', ninja: '🥷', blob: '🟢' }[p.model] || ''}${WEAPONS[p.weapon]?.icon || ''}${SEC_ICON[p.sec] || ''}${{ waterwalk: '🌊', climb: '🧗', xray: '👁️', fireproof: '🧯', blastproof: '💥', bulletproof: '🦺', heavy: '🪨', chill: '🧊', jammer: '📵', lifesteal: '🧛', regen: '🩹', doublejump: '🦘', quick: '👟', tough: '💪', headhunter: '🎯', mindshield: '🪖', hitter: '🥊' }[p.passive] || ''}${(p.langs || []).map(l => LANGS[l]?.flag || '').join('')}</span>`).join('') || '<i>Nobody yet</i>';
  document.querySelectorAll('.mode').forEach(b => b.classList.toggle('sel', b.dataset.mode === lobby.settings.mode));
  const coopSel = lobby.settings.mode === 'coop';
  const advSel = lobby.settings.mode === 'adventure';
  show('chapRow', advSel); show('mapSel', !advSel);
  $('chapSel').querySelectorAll('button').forEach(b => b.classList.toggle('sel', +b.dataset.ch === (lobby.settings.chapter || 0)));
  show('langRow', coopSel); document.querySelectorAll('.coop-only').forEach(e => e.classList.toggle('hidden', !coopSel));
  $('mapSel').querySelectorAll('button').forEach(b => b.classList.toggle('sel', b.dataset.map === (lobby.settings.map || 'random')));
}

// ---------------- game ----------------
const controls = new Controls(document.body, $('c'));
const puzzles = new PuzzleUI($('modules'), m => net.send(m));
const game = new Game($('c'), { net, controls, callbacks: { toast, frame, useAction: () => useAction() } });
window.__game = game;

function setOverlay(id, on) {
  show(id, on);
  const anyOpen = ['panel', 'manual', 'meeting', 'sabMenu', 'role', 'results', 'shop'].some(x => !$(x).classList.contains('hidden'));
  controls.enabled = !anyOpen;
  if (anyOpen) { controls.reset(); if (document.pointerLockElement) document.exitPointerLock(); }
}
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => { setOverlay(b.dataset.close, false); if (b.dataset.close === 'panel') puzzles.stop(); });

function toast(msg, ms = 2200) {
  const t = $('toast'); t.innerHTML = msg; t.classList.add('on');
  clearTimeout(toast.tm); toast.tm = setTimeout(() => t.classList.remove('on'), ms);
}
function feed(html) {
  const d = document.createElement('div'); d.innerHTML = html; $('feed').prepend(d);
  setTimeout(() => d.remove(), 5000);
  while ($('feed').children.length > 5) $('feed').lastChild.remove();
}
const pname = id => { const p = players.get(id); return p ? `<span style="color:${p.color}">${esc(p.name)}</span>` : '???'; };
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

let loading = false, pending = [];
function startGame(m) {
  screen('loading');
  loading = true; pending = [];
  players = new Map(m.players.map(p => [p.id, p]));
  mode = m.mode;
  for (const id of ['panel', 'manual', 'meeting', 'sabMenu', 'results', 'shop']) setOverlay(id, false);
  siege = null; adv = null; advMarkersSent = null; myUp = { credits: 0, up: {}, maxHp: 100 }; mergeAsk = mergeWait = null;
  show('advHint', false); show('bossBar', false);
  show('shopBtn', m.mode === 'siege');
  show('manualBtn', false); show('meetBtn', false); show('sabBtn', false); show('ghostMsg', false); show('deadMsg', false);
  setTimeout(() => {
    game.start(m);
    loading = false;
    inGame = true; document.body.classList.add('ingame');
    screen(null); show('hud', true);
    const q = pending; pending = [];
    q.forEach(onMsg);
    if (!m.you) toast('Spectating this round — you will join the next one!', 5000);
  }, 60);
}
const GAME_EVENTS = new Set(['snap', 'shot', 'rocket', 'boom', 'ability', 'kill', 'respawn', 'droneDown', 'zap', 'joined', 'inv', 'pu', 'tanks', 'rgone', 'buff']);

// contextual "use" (swipe up / F): terminal or tank, if one is nearby
function useAction() {
  const me = game.me; if (!me?.alive) return null;
  if (mode === 'coop' && role) { const c = game.nearConsole(); if (c) return () => openPanel(c); }
  const tank = game.nearTank();
  if (tank?.exit) return () => net.send({ t: 'tank', exit: true });
  if (tank) return () => net.send({ t: 'tank', i: tank.i });
  return null;
}
let lastSec = -1;
// GoldenEye-style radar: rotates with you, forward is up. Hollow = below you, ▲ = above.
const RADAR_RANGE = 70;
function drawRadar() {
  const cv = $('radar'), x = cv.getContext('2d'), W = cv.width, R = W / 2 - 3, me = game.me;
  x.clearRect(0, 0, W, W);
  x.fillStyle = 'rgba(10,25,20,.55)'; x.beginPath(); x.arc(W / 2, W / 2, R, 0, 7); x.fill();
  x.strokeStyle = 'rgba(120,255,190,.55)'; x.lineWidth = 2; x.stroke();
  x.lineWidth = 1; x.strokeStyle = 'rgba(120,255,190,.2)';
  x.beginPath(); x.arc(W / 2, W / 2, R / 2, 0, 7); x.moveTo(W / 2, 3); x.lineTo(W / 2, W - 3); x.moveTo(3, W / 2); x.lineTo(W - 3, W / 2); x.stroke();
  // sweep
  const sw = (performance.now() / 1000) * 2.5;
  const g = x.createConicGradient ? x.createConicGradient(sw - 0.8, W / 2, W / 2) : null;
  if (g) { g.addColorStop(0, 'rgba(120,255,190,0)'); g.addColorStop(0.12, 'rgba(120,255,190,.18)'); g.addColorStop(0.125, 'rgba(120,255,190,0)'); x.fillStyle = g; x.beginPath(); x.arc(W / 2, W / 2, R, 0, 7); x.fill(); }
  const cy = Math.cos(me.yaw), sy = Math.sin(me.yaw), sc = R / RADAR_RANGE;
  const contacts = game.radar().sort((a, b) => (a[3] === 'p') - (b[3] === 'p'));
  for (const [dx, dz, dy, kind, color] of contacts) {
    // camera forward is (-sin yaw, -cos yaw); right is (cos yaw, -sin yaw)
    let rx = (dx * cy - dz * sy) * sc, ry = -(-dx * sy - dz * cy) * sc;
    const d = Math.hypot(rx, ry), edge = d > R - 4;
    if (edge) { if (kind === 'i') continue; rx *= (R - 4) / d; ry *= (R - 4) / d; }
    const px = W / 2 + rx, py = W / 2 + ry;
    x.fillStyle = color; x.strokeStyle = color; x.lineWidth = 2;
    if (kind === 'p') {
      const r = edge ? 3.5 : 4.5;
      x.beginPath();
      if (dy > 3) { x.moveTo(px, py - r - 1); x.lineTo(px + r, py + r); x.lineTo(px - r, py + r); x.closePath(); x.fill(); }
      else if (dy < -3) { x.arc(px, py, r, 0, 7); x.stroke(); }
      else { x.arc(px, py, r, 0, 7); x.fill(); }
    } else if (kind === 'd') { x.fillRect(px - 2, py - 2, 4, 4); }
    else if (kind === 't' || kind === 'T') { x.fillRect(px - 4, py - 3, 8, 6); if (kind === 'T') { x.strokeStyle = '#fff'; x.lineWidth = 1; x.strokeRect(px - 4, py - 3, 8, 6); } }
    else if (kind === 'c') { x.beginPath(); x.moveTo(px, py - 5); x.lineTo(px + 5, py); x.lineTo(px, py + 5); x.lineTo(px - 5, py); x.closePath(); x.fill(); }
    else { x.globalAlpha = 0.7; x.fillRect(px - 1.5, py - 1.5, 3, 3); x.globalAlpha = 1; }
  }
  // me
  x.fillStyle = '#fff'; x.beginPath(); x.moveTo(W / 2, W / 2 - 6); x.lineTo(W / 2 + 4, W / 2 + 4); x.lineTo(W / 2 - 4, W / 2 + 4); x.closePath(); x.fill();
}
let radarT = 0;
function frame(dt) {
  const me = game.me;
  if (!me) return;
  radarT += dt; if (radarT > 1 / 20) { radarT = 0; drawRadar(); }
  $('hpBar').style.width = Math.max(0, Math.min(100, me.hp / (siege ? myUp.maxHp || 100 : game.me.passive === 'tough' ? 140 : 100) * 100)) + '%';
  $('hpBar').style.background = me.hp > 50 ? '' : me.hp > 25 ? '#ffd166' : '#ef476f';
  { const n = game.stack?.size ? [...game.players.keys()].filter(id => game.inMyStack(id)).length + 1 : 1; // merged: show the stack's shared pool
    $('hpText').textContent = n > 1 ? `🤖 ${Math.ceil(me.hp * n)} shared ×${n}` : Math.ceil(me.hp); }
  const cd = game.cooldowns();
  $('gAbil').style.opacity = cd.ability > 0 ? 0.45 : 1;
  $('gAbil').textContent = cd.abilityS > 0 ? `✨ ${Math.ceil(cd.abilityS)}s` : '✨ ability';
  // reticle: the four ticks sit where your shots can land, so they spread apart as your aim gets worse
  { const R = $('reticle'); R.style.setProperty('--gap', cd.spread.toFixed(1) + 'px'); R.classList.toggle('hot', cd.heat > 0.7); R.classList.toggle('reload', cd.fire > 0.15); }
  { const S = $('sumInfo'), on = game.weapon === 'summoner' && game.me.alive && game.me.tank < 0;
    S.classList.toggle('hidden', !on);
    if (on) { const out = [...game.drones.values()].filter(D => D.owner === game.myId).length, left = game.me.cd.fire, ready = left <= 0;
      S.className = ready ? 'ready' : 'wait'; S.textContent = `👾 ${ready ? 'READY' : left.toFixed(1) + 's'} · ${out}/5`; } }
  $('armorBar').style.width = Math.min(100, cd.inv.armor) + '%';
  $('gSec').textContent = SEC_ICON[cd.sec] || '';
  $('gSec').parentElement.classList.toggle('on', cd.secActive);
  $('gSecBar').style.width = Math.round((1 - cd.secCd) * 100) + '%';
  $('gSecBar').style.background = cd.overheat ? '#ef476f' : '';
  $('gRocket').textContent = `🚀 ${cd.inv.rockets}`; $('gNade').textContent = `🧨 ${cd.inv.grenades}`; $('gBomb').textContent = `💣 ${cd.inv.nades || 0}`; $('gClus').textContent = `🎆 ${cd.inv.cluster || 0}`;
  $('gBomb').classList.toggle('empty', !cd.inv.nades); $('gClus').classList.toggle('empty', !cd.inv.cluster);
  { const I = { gun: cd.tank >= 0 ? '💥' : (WEAPONS[game.weapon]?.icon || '🔫'), rocket: '🚀', grenade: '🧨', nade: '💣', cluster: '🎆', block: '🧱' }, l = I[game.slotOf('L')], r = I[game.slotOf('R')];
    if ($('gL').dataset.v !== l) { $('gL').dataset.v = l; $('gL').innerHTML = `tap<br>${l}`; }
    if ($('gR').dataset.v !== r) { $('gR').dataset.v = r; $('gR').innerHTML = `tap<br>${r}`; $('fireBtn').firstChild.textContent = r; } }
  $('gRocket').classList.toggle('empty', !cd.inv.rockets); $('gNade').classList.toggle('empty', !cd.inv.grenades);
  $('buffs').innerHTML = (cd.haste > 0 ? `⚡ Haste ${Math.ceil(cd.haste)}s<br>` : '') + (cd.inv.armor > 0 ? `🛡️ Armor ${cd.inv.armor}<br>` : '') + (cd.tank >= 0 ? `${game.tanks?.[cd.tank]?.heli ? '🚁 Helicopter' : '🛞 Tank'} ${cd.tankHp}♥` : '');
  show('deadMsg', !me.alive);
  show('ghostMsg', me.ghost);
  // status line
  const t = game.timeLeft ?? 0;
  if (mode === 'versus') {
    const top = [...game.players.values()].filter(p => !(p.flags & 8)).map(p => ({ name: p.name, color: p.color, k: p.kills || 0 }));
    top.push({ name: 'You', color: '#fff', k: me.kills });
    top.sort((a, b) => b.k - a.k);
    $('status').innerHTML = `<span class="timer">${fmt(t)}</span>` + top.slice(0, 3).map(p => `<span style="color:${p.color}">${esc(p.name)} ${p.k}</span>`).join(' · ');
  } else if (mode === 'adventure' && adv) {
    $('status').innerHTML = `<span class="timer">${adv.icon} ${adv.step + 1}/${adv.steps}</span>${esc(adv.text)}${adv.prog ? ` · <b>${esc(adv.prog)}</b>` : ''} · <span title="team lives">❤ ${Math.max(0, adv.lives)}</span>`;
    show('advHint', !!adv.hint); if (adv.hint && $('advHint').textContent !== adv.hint) $('advHint').textContent = adv.hint;
    show('bossBar', !!adv.boss);
    if (adv.boss) {
      $('bossName').textContent = `${adv.boss.name}${adv.boss.shield ? ' 🛡️ shielded' : adv.boss.healing ? ' 💚 healing' : ''}`;
      $('bossFill').style.width = (adv.boss.hp / adv.boss.max * 100) + '%';
      $('bossBar').classList.toggle('shield', adv.boss.shield); $('bossBar').classList.toggle('heal', adv.boss.healing);
    }
    if (advMarkersSent !== adv) { advMarkersSent = adv; game.setMarkers?.(adv.markers); }
  } else if (mode === 'siege' && siege) {
    const pct = Math.round(siege.core / siege.coreMax * 100);
    const coreBar = `<span class="corebar"><i style="width:${pct}%;background:${pct > 50 ? '#4dd8ff' : pct > 25 ? '#ffd166' : '#ef476f'}"></i></span>`;
    $('status').innerHTML = siege.phase === 'prep'
      ? `<span class="timer">${siege.wave === 0 ? 'Wave 1' : `Wave ${siege.wave + 1}`} in ${siege.next}s</span>💰 ${myUp.credits} · CORE ${coreBar}`
      : `<span class="timer">WAVE ${siege.wave}/${siege.waves}</span>🤖 ${siege.left} · 💰 ${myUp.credits} · CORE ${coreBar}`;
  } else if (coop) {
    $('status').innerHTML = `<span class="timer ${t < 30 ? 'urgent' : ''}">💣 ${fmt(t)}</span>DEFUSED ${coop.defused}/${coop.total} <span class="strikes">${'✖'.repeat(coop.strikes)}${'○'.repeat(Math.max(0, 3 - coop.strikes))}</span>`;
    const s = Math.floor(t);
    if (t < 30 && s !== lastSec) { lastSec = s; sfx.alarm(); }
  }
  // mind control: switch between my body and the people I'm controlling; or a warning that someone is controlling me
  {
    const b = $('mindBtn'), pups = game.puppets ? [...game.puppets.entries()] : [];
    let label = null;
    if (game.ctrlBy) label = `🧠 ${game.players.get(game.ctrlBy)?.name || 'Someone'} is controlling you`;
    else if (pups.length && me.alive) {
      const order = [null, ...pups.map(p => p[0])], next = order[(order.indexOf(game.view) + 1) % order.length];
      const left = id => Math.max(0, Math.ceil(game.puppets.get(id).until - performance.now() / 1000));
      label = next === null ? `🧠 Back to my body (${left(game.view)}s)` : `🧠 Control ${game.players.get(next)?.name || '?'} (${left(next)}s)`;
    }
    { // anti-grav gun: a button to switch its mode (lift / speed / grow)
      const W = WEAPONS[game.weapon], on = !!W?.modes && me.alive && me.tank < 0;
      show('agBtn', on);
      if (on) { const t = ['🛸 Lift ⟳', '⚡ Speed ⟳', '🍄 Grow ⟳'][game.agMode || 0]; if ($('agBtn').textContent !== t) $('agBtn').textContent = t; }
    }
    show('mindBtn', !!label);
    if (label && b.textContent !== label) b.textContent = label;
    b.onclick = game.ctrlBy ? null : () => game.switchView();
    b.classList.toggle('red', !!game.ctrlBy); b.classList.toggle('glow', !!game.view);
  }
  // terminal interaction
  const near = mode === 'coop' && role && game.nearConsole();
  const tank = !near && game.nearTank();
  const touch = document.body.classList.contains('touch');
  { // the prompt fades after a couple of seconds so it doesn't block the view (e.g. while driving)
    const txt = `${touch ? 'Tap here or swipe →' : 'Press F'} to ${near ? 'open terminal' : tank?.exit ? (game.tanks?.[game.me?.tank]?.heli ? 'get out of the helicopter' : 'exit tank') : tank?.heli ? 'fly the helicopter' : 'drive tank'}`, on = (!!near || !!tank) && me.alive;
    if (!on) promptSince = 0; else if (txt !== promptTxt || !promptSince) { promptTxt = txt; promptSince = Date.now(); }
    show('usePrompt', on && Date.now() - promptSince < 2500);
    if ($('usePrompt').textContent !== txt) $('usePrompt').textContent = txt;
  }
  if (controls.take('use')) useAction()?.();
  // marker toward my terminal
  const mk = $('marker');
  let tgt = null;
  if (mode === 'coop' && role?.consoles && !near && me.alive) {
    let bd = 1e9;
    for (const c of role.consoles) {
      if (modules.find(m => m.id === c.mid)?.solved || !c.pos) continue;
      const d = game.me.pos.distanceTo({ x: c.pos[0], y: c.pos[1], z: c.pos[2] });
      if (d < bd) { bd = d; tgt = c.pos; }
    }
  }
  if (tgt) {
    const p = game.project(tgt);
    let { x, y } = p;
    if (p.behind) { x = innerWidth - x; y = innerHeight - 30; }
    x = Math.min(innerWidth - 30, Math.max(30, x)); y = Math.min(innerHeight - 30, Math.max(50, y));
    mk.style.display = 'block'; mk.style.left = x + 'px'; mk.style.top = y + 'px';
    const d = game.me.pos.distanceTo({ x: tgt[0], y: tgt[1], z: tgt[2] });
    mk.querySelector('span').textContent = `TERMINAL ${Math.round(d)}m`;
  } else mk.style.display = 'none';
  // sabotage cooldown
  if (role?.saboteur) $('sabBtn').classList.toggle('cool', Date.now() < sabReadyAt);
}

// report client-side problems to the server log (helps debug real phones)
function clog(msg) { try { net.send({ t: 'clog', msg: String(msg).slice(0, 400) }); } catch { } }
addEventListener('error', e => clog(`${e.message} @ ${e.filename?.split('/').pop()}:${e.lineno}`));
addEventListener('unhandledrejection', e => clog('promise: ' + (e.reason?.stack || e.reason)));

function openPanel(c) {
  if (c) panelMid = c.mid;
  let mods = modules.filter(m => m.id === panelMid);
  if (!mods.length && c && role?.consoles) { // fall back to the terminal's slot index
    const k = role.consoles.findIndex(x => x.pos && Math.hypot(x.pos[0] - c.pos[0], x.pos[2] - c.pos[2]) < 0.5);
    if (modules[k]) { mods = [modules[k]]; panelMid = modules[k].id; }
  }
  if (!mods.length && modules.length) { mods = modules; panelMid = null; }
  if (!mods.length) { clog(`openPanel: no modules (mid ${c?.mid}, role ${!!role}, consoles ${role?.consoles?.length})`); toast('Terminal not ready — try again in a second'); return; }
  if (panelMid === null) clog(`openPanel fallback: mid ${c?.mid} not in [${modules.map(m => m.id)}]`);
  puzzles.render(mods);
  $('serialTag').innerHTML = `SERIAL: <b class="mono">${esc(role.serial)}</b>`;
  setOverlay('panel', true);
}
$('manualBtn').onclick = () => setOverlay('manual', true);
let promptSince = 0, promptTxt = '';
const UPG = { dmg: ['💥', 'Damage +20%', [100, 160, 220, 300]], hp: ['❤️', 'Max health +25', [80, 130, 180, 240]], rate: ['🔫', 'Fire rate +15%', [120, 180, 260]], speed: ['👟', 'Move speed +10%', [80, 130, 180]], regen: ['➕', 'Regen +3 HP/s', [100, 160, 220]], ammo: ['🚀', '+3 rockets, +2 mines', [40], true] };
function renderShop() {
  $('shopCredits').textContent = `💰 ${myUp.credits}`;
  $('shopBody').innerHTML = Object.entries(UPG).map(([k, [ic, name, costs, rep]]) => {
    const lvl = myUp.up[k] || 0, cost = rep ? costs[0] : costs[lvl], max = !rep && lvl >= costs.length;
    return `<div class="upg"><b>${ic} ${name}</b><span class="lv">${rep ? '' : '▮'.repeat(lvl) + '▯'.repeat(costs.length - lvl)}</span><button data-k="${k}" ${max || myUp.credits < cost ? 'disabled' : ''}>${max ? 'MAX' : `💰 ${cost}`}</button></div>`;
  }).join('');
  $('shopBody').querySelectorAll('button').forEach(b => b.onclick = () => { net.send({ t: 'buy', k: b.dataset.k }); sfx.click(); });
  const iReady = siege?.ready?.includes(myId);
  $('readyBtn').textContent = siege?.phase === 'prep' ? (iReady ? '⏳ Waiting for others… (tap to cancel)' : '✔ READY FOR NEXT WAVE') : 'Wave in progress';
  $('readyBtn').disabled = siege?.phase !== 'prep';
}
$('shopBtn').onclick = () => { renderShop(); setOverlay('shop', true); };
$('readyBtn').onclick = () => net.send({ t: 'ready' });
$('usePrompt').onclick = () => useAction()?.();
$('meetBtn').onclick = () => {
  const b = $('meetBtn');
  if (b.dataset.armed) { delete b.dataset.armed; b.textContent = '🚨 Meeting'; net.send({ t: 'callMeeting' }); return; }
  b.dataset.armed = 1; b.textContent = '🚨 Tap again!';
  setTimeout(() => { delete b.dataset.armed; b.textContent = '🚨 Meeting'; }, 2500);
};
$('sabBtn').onclick = () => {
  if (Date.now() < sabReadyAt) return toast(`Sabotage recharging… ${Math.ceil((sabReadyAt - Date.now()) / 1000)}s`);
  const others = [...players.values()].filter(p => p.id !== myId);
  const opts = [['blackout', '🌑 Blackout', "Darken a player's screen for 15s"], ['jam', '📡 Jam manual', "Scramble a player's manual for 25s"], ['clock', '⏱️ Power surge', 'Take 20 seconds off the bomb (everyone is told)']];
  $('sabBody').innerHTML = opts.map(([k, n, d]) => `<div class="sabopt"><b>${n}</b> <small>${d}</small><div class="sabtargets">${k === 'clock' ? `<button data-k="${k}" data-t="${myId}" style="background:#ef476f">ACTIVATE</button>` : others.map(p => `<button data-k="${k}" data-t="${p.id}" style="background:${p.color}">${esc(p.name)}</button>`).join('')}</div></div>`).join('');
  $('sabBody').querySelectorAll('button').forEach(b => b.onclick = () => { net.send({ t: 'sabotage', kind: b.dataset.k, target: +b.dataset.t }); setOverlay('sabMenu', false); });
  setOverlay('sabMenu', true);
};
addEventListener('keydown', e => {
  if (!inGame) return;
  if (e.code === 'KeyM' && role) setOverlay('manual', $('manual').classList.contains('hidden'));
  if (e.code === 'KeyH' && inGame && e.target.tagName !== 'INPUT') $('keyHelp').classList.toggle('hidden');
  if (e.code === 'KeyV' && inGame && e.target.tagName !== 'INPUT') game?.switchView?.();
  if (e.code === 'Escape') ['panel', 'manual', 'sabMenu'].forEach(id => setOverlay(id, false));
});

function hitmark(kill) {
  const h = $('hitmark'); h.classList.add('on'); h.classList.toggle('kill', kill);
  setTimeout(() => h.classList.remove('on'), 80);
  kill ? sfx.kill() : sfx.hit();
}

// ---------------- messages ----------------
// auto-update: reload when the server's game files change (right away in the lobby, else after the match)
let BUILD = null, reloadPending = false;
function checkBuild(b) {
  if (!b) return;
  if (BUILD === null) { BUILD = b; return; }
  if (b === BUILD) return;
  if (!inGame) autoReload();
  else if (!reloadPending) { reloadPending = true; toast('🔄 The game was updated — your phone will reload after this match', 5000); }
}
function autoReload() { if (joined) sessionStorage.setItem('autoJoin', '1'); location.reload(); }
// came back from an automatic update: rejoin with the same name and picks
if (sessionStorage.getItem('autoJoin') && $('name').value.trim()) {
  sessionStorage.removeItem('autoJoin'); joined = true;
  if (ws.readyState === 1) hello();
}
function onMsg(m) {
  if (GAME_EVENTS.has(m.t) && (loading || !game.running)) { if (loading) pending.push(m); return; }
  switch (m.t) {
    case 'welcome': myId = m.id; checkBuild(m.build); if (!inGame) screen('lobby'); break;
    case 'build': checkBuild(m.build); break;
    case 'error': $('joinErr').textContent = m.msg; joined = false; break;
    case 'lobby':
      lobby = m; renderLobby();
      if (m.phase === 'lobby' && inGame) {
        inGame = false; game.dispose(); show('hud', false); document.body.classList.remove('ingame');
        for (const id of ['panel', 'manual', 'meeting', 'sabMenu', 'results', 'role', 'shop']) setOverlay(id, false);
        role = null; coop = null; modules = [];
        if (reloadPending) { autoReload(); return; }
        screen('lobby');
      }
      break;
    case 'start': if (!localStorage.getItem('gestSeen2') && document.body.classList.contains('touch')) { localStorage.setItem('gestSeen2', 1); setTimeout(() => toast('Left: drag = move · tap = fire · swipe ← = switch weapon<br>Right: drag = look · tap = fire · swipe ↑ jump · → secondary/use · ← switch weapon · ↓ ability', 8000), 1500); }
      if (!document.body.classList.contains('touch') && !m.rejoin) setTimeout(() => toast('⌨️ Press H to see the controls', 4000), 1500);
      role = null; coop = null; modules = []; startGame(m); break;
    case 'joined': players.set(m.id, m); game.addPlayer(m); feed(`${pname(m.id)} joined`); break;
    case 'snap': game.onSnap(m); break;
    case 'shot': game.onShot(m); break;
    case 'rocket': game.onRocket(m); break;
    case 'boom': game.onBoom(m); break;
    case 'rgone': game.onRgone(m); break;
    case 'mines': game.onMines(m); break;
    case 'blk': game.onBlk(m); break;
    case 'stackSec': game.onStackSec(m); break;
    case 'pin': game.onPin(m); break;
    case 'mind': game.onMind(m); break;
    case 'pdmg': game.onPdmg(m); break;
    case 'grabs': game.onGrabs(m); break;
    case 'held': game.onHeld(m); break;
    case 'thrown': game.onThrown(m); break;
    case 'thud': game.onThud(m); break;
    case 'pu': game.onPickup(m); if (m.by === myId && !m.active) toast({ rockets: '🚀 +3 rockets', grenades: '🧨 +3 mines', nades: '💣 +3 grenades', cluster: '🎆 +2 cluster rockets', armor: '🛡️ +50 armor', health: '❤️ +50 health', haste: '⚡ HASTE!' }[m.type] || m.type, 1200); break;
    case 'tanks': game.setTanks(m.tanks); break;
    case 'stacks': game.onStacks(m); mergeWait = null; break;
    case 'mergeAsk': mergeAsk = { from: m.from, name: m.name, until: Date.now() + 10000 }; sfx.meeting?.(); toast(`🤖 ${esc(m.name)} wants to merge onto you — tap ✔ at the top to be the legs`, 4000); break;
    case 'inv': Object.assign(game.me.inv, { rockets: m.rockets, grenades: m.grenades, nades: m.nades || 0, cluster: m.cluster || 0, armor: m.armor }); if (m.tank !== game.me.tank) { game.setTank(m.tank); if (m.tank >= 0) { const heli = game.tanks?.[m.tank]?.heli, touch = document.body.classList.contains('touch'); toast(heli ? (touch ? '🚁 Flying! Stick ↑↓ = forward/back, stick → = climb, ← = dive · Tap = cannon · swipe → = get out' : '🚁 Flying! W/S = forward/back, D = climb, A = dive · Click = cannon · F = get out') : (touch ? '🛞 Driving a tank! Tap = cannon · swipe → = exit' : '🛞 Driving a tank! Click = cannon · F = exit'), 3000); } } break;
    case 'buff': if (m.kind === 'haste') game.me.haste = m.dur; break;
    case 'debuff': game.onDebuff(m); break;
    case 'knock': game.onKnock(m); break;
    case 'paint': game.onPaint(m); break;
    case 'painted': game.onPainted(m); break;
    case 'big': game.onBig(m); break;
    case 'ice': game.onIce(m); break;
    case 'smoke': game.onSmoke(m); break;
    case 'ability': game.onAbility(m); break;
    case 'hitmark': if (m.heal) { $('hitmark').classList.add('on'); setTimeout(() => $('hitmark').classList.remove('on'), 80); break; } hitmark(m.kill); break;
    case 'hurt': {
      sfx.hurt();
      const v = $('vignette'); v.style.transition = 'none'; v.style.opacity = Math.min(1, 0.3 + m.amount / 40);
      requestAnimationFrame(() => { v.style.transition = 'opacity .6s'; v.style.opacity = 0; });
      game.shake = Math.max(game.shake, 0.25);
      break;
    }
    case 'kill': {
      game.onKill(m);
      const how = { blaster: '🔫', shotgun: '💥', minigun: '⚙️', sniper: '🎯', flamer: '🔥', heal: '💚', sword: '🗡️', telekinesis: '🌀', bouncer: '🎱', paint: '🎨', freezer: '❄️', smoke: '🌫️', barrel: '🛢️', zapper: '⚡', summoner: '👾', minion: '👾', lightning: '🌩️', hook: '⛓️', overload: '☢️', charge: '🦏', nade: '💣', cluster: '🎆', rocket: '🚀', grenade: '💣', mine: '🧨', shell: '🛞', tank: '💥', shockwave: '💥', drone: '🤖', fell: '🕳️' }[m.how] || '☠️';
      feed(m.killer && m.killer !== m.victim ? `${m.killer === myId ? '<b>You</b>' : pname(m.killer)} ${how} ${m.victim === myId ? '<b>You</b>' : pname(m.victim)}` : `${how} ${m.victim === myId ? '<b>You</b>' : pname(m.victim)}`);
      if (m.victim === myId) $('deadText').textContent = m.killer && m.killer !== myId ? `Eliminated by ${players.get(m.killer)?.name || '?'}` : 'You died';
      break;
    }
    case 'respawn': game.onRespawn(m); break;
    case 'rewind': game.onRewind(m); break;
    case 'droneDown': game.onDroneDown(m); break;
    case 'zap': game.onZap(m); break;
    case 'role': {
      role = m; modules = m.modules; setTimeout(() => game.markConsoles(modules), 0);
      $('manualBody').innerHTML = m.manual || '<p>No manual this round.</p>';
      show('manualBtn', !!m.manual); show('meetBtn', !!m.hasSab); show('sabBtn', !!m.saboteur);
      $('roleBody').innerHTML = m.saboteur
        ? `<div class="role-big role-sab">😈 YOU ARE THE SABOTEUR</div><p>Your terminal is a <b>decoy</b> — solving it doesn't help anyone. Blend in, give bad instructions, and use 😈 Sabotage. Win if the bomb explodes (time runs out or 3 strikes).</p><p>You're the expert for <b>${esc((m.expert || []).join(' & '))}</b>. Will you help… or not?</p>`
        : `<div class="role-big role-crew">🛠️ YOU ARE CREW</div><p>You have <b>${m.modules.length} terminals</b>, one per module (follow the ▼ marker). Describe what you see out loud. Other players have the instructions for your modules — ask around!</p><p>You hold the only 📖 manuals for <b>${esc((m.expert || []).join(' & '))}</b>. Find who has those modules and help them.</p>${m.hasSab ? '<p>⚠️ There is a saboteur among you. Call a 🚨 meeting to vote them out.</p>' : '<p>No saboteur this round — everyone is on your side.</p>'}`;
      setOverlay('role', true);
      break;
    }
    case 'modules': {
      modules = m.modules;
      if (m.result === 'strike') puzzles.flashBad(m.mid);
      if (m.result === 'solved') toast('✔ Module defused!');
      game.markConsoles(modules);
      if (!$('panel').classList.contains('hidden')) puzzles.render(panelMid === null ? modules : modules.filter(x => x.id === panelMid));
      break;
    }
    case 'coop': coop = m; break;
    case 'siege': {
      const was = siege?.phase; siege = m;
      if (was === 'wave' && m.phase === 'prep') sfx.solve();
      if (!$('shop').classList.contains('hidden')) renderShop();
      break;
    }
    case 'up': {
      myUp = m; game.up = m.up; game.maxHp = m.maxHp;
      if (!$('shop').classList.contains('hidden')) renderShop();
      break;
    }
    case 'strike': sfx.strike(); toast(`✖ STRIKE ${m.strikes}! ${esc(m.reason || '')}`, 3000); game.shake = 0.5; break;
    case 'solved': sfx.solve(); feed(`✔ ${esc(m.name)} defused a module`); break;
    case 'alert': toast(m.msg, 3500); sfx.alarm(); break;
    case 'adv': adv = m; break;
    case 'story': {
      $('storyIcon').textContent = m.icon || ''; $('storyTitle').textContent = m.title; $('storySub').textContent = m.sub || '';
      $('storyLines').innerHTML = (m.lines || []).map(l => `<p>${esc(l)}</p>`).join('');
      show('story', true); clearTimeout(storyTimer); storyTimer = setTimeout(() => show('story', false), (m.dur || 8) * 1000);
      sfx.solve?.(); break;
    }
    case 'effect': {
      if (m.kind === 'blackout') { $('blackout').classList.add('on'); toast('🌑 Something cut your lights…'); setTimeout(() => $('blackout').classList.remove('on'), m.dur * 1000); }
      if (m.kind === 'jam') { $('manualBody').classList.add('jammed'); toast('📡 Your manual is being jammed!'); setTimeout(() => $('manualBody').classList.remove('jammed'), m.dur * 1000); }
      break;
    }
    case 'sabReady': sabReadyAt = Date.now() + m.at * 1000; toast('😈 Sabotage deployed'); break;
    case 'meeting': {
      sfx.meeting(); meetingVoted = false;
      $('meetTitle').textContent = `🚨 MEETING called by ${m.caller}`;
      $('meetInfo').textContent = 'Who is the saboteur? Discuss out loud, then vote! (The bomb timer keeps running!)';
      const canVote = !game.me?.ghost;
      $('voteList').innerHTML = m.candidates.map(c => `<button class="vote" data-v="${c.id}" style="background:${c.color}">${esc(c.name)}${c.id === myId ? ' (you)' : ''}</button>`).join('') + `<button class="vote skip" data-v="skip">SKIP VOTE</button>`;
      $('voteList').querySelectorAll('.vote').forEach(b => { b.disabled = !canVote; b.onclick = () => {
        if (meetingVoted) return; meetingVoted = true;
        net.send({ t: 'vote', target: b.dataset.v }); b.classList.add('mine');
        $('voteList').querySelectorAll('.vote').forEach(x => x.disabled = true);
      }; });
      let left = m.ends;
      clearInterval(onMsg.mt); $('meetTimer').textContent = left + 's';
      onMsg.mt = setInterval(() => { left--; $('meetTimer').textContent = Math.max(0, left) + 's'; if (left <= 0) clearInterval(onMsg.mt); }, 1000);
      setOverlay('meeting', true);
      break;
    }
    case 'voted': $('meetInfo').textContent = `Votes: ${m.n}/${m.of}`; break;
    case 'verdict': {
      clearInterval(onMsg.mt);
      let msg;
      if (!m.ejected) msg = 'No one was ejected.';
      else msg = `${esc(m.name)} was ejected… ${m.saboteur ? '<b style="color:#06d6a0">They WERE the saboteur! +60s</b>' : '<b style="color:#ef476f">They were innocent. STRIKE!</b>'}`;
      $('meetInfo').innerHTML = msg;
      $('voteList').querySelectorAll('.vote').forEach(b => { const n = m.counts?.[b.dataset.v]; if (n) b.textContent += ` — ${n} vote${n > 1 ? 's' : ''}`; b.disabled = true; });
      setTimeout(() => setOverlay('meeting', false), 4500);
      break;
    }
    case 'over': {
      puzzles.stop();
      for (const id of ['panel', 'manual', 'meeting', 'sabMenu', 'role', 'shop']) setOverlay(id, false);
      const won = m.mode === 'versus' ? m.winner === myId : m.mode === 'siege' || m.mode === 'adventure' ? m.winner === 'crew' : (m.winner === 'crew') !== !!role?.saboteur;
      $('resTitle').innerHTML = m.mode === 'adventure' ? (won ? '📜 CHAPTER COMPLETE!' : '💀 THE PARTY FELL') : m.mode === 'versus' ? (won ? '🏆 VICTORY!' : 'MATCH OVER') : m.mode === 'siege' ? (won ? '🛡️ CORE DEFENDED!' : '💥 CORE DESTROYED') : (m.winner === 'crew' ? '🎉 CREW WINS!' : '💥 SABOTAGE!');
      $('resText').textContent = m.text;
      $('resBoard').innerHTML = `<table><tr><th>Player</th><th>Kills</th><th>Deaths</th></tr>${m.board.map(b => `<tr><td style="color:${b.color}">${esc(b.name)}${b.saboteur ? ' 😈' : ''}</td><td>${b.kills}</td><td>${b.deaths}</td></tr>`).join('')}</table>`;
      setOverlay('results', true);
      won ? sfx.solve() : sfx.boom(1);
      break;
    }
  }
}
