import { Game, SEC_ICON } from './game.js';
import { sfx, unlockAudio } from './audio.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

fetch('/qr.svg').then(r => r.text()).then(t => $('qr').innerHTML = t);
fetch('/info').then(r => r.json()).then(i => { $('url').innerHTML = esc(i.url) + (i.local ? `<br><small>or ${esc(i.local)}</small>` : ''); $('url2').innerHTML = esc(i.url) + (i.local ? `<br><small>or ${esc(i.local)}</small>` : ''); });

let ws, lobby = null, mode = 'versus', coop = null, players = new Map(), inGame = false;
const net = { send(m) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); } };
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = () => net.send({ t: 'hello', host: true });
  ws.onmessage = e => onMsg(JSON.parse(e.data));
  ws.onclose = () => setTimeout(connect, 1000);
}
connect();
addEventListener('pointerdown', unlockAudio);

const game = new Game($('c'), { net, spectator: true, callbacks: { frame } });

document.querySelectorAll('.mode').forEach(b => b.onclick = () => net.send({ t: 'settings', mode: b.dataset.mode }));
$('sabSel').onchange = e => net.send({ t: 'settings', saboteur: e.target.value });
$('startBtn').onclick = () => net.send({ t: 'startGame', mode: lobby?.settings?.mode || 'versus' });
const setView = split => { game.split = split; $('viewBtn').textContent = split ? '🗺️ Overview' : '📺 Split screen'; };
$('viewBtn').onclick = () => setView(game.split === false);
addEventListener('keydown', e => { if (e.code === 'KeyV') setView(game.split === false); });
$('endBtn').onclick = () => { if (confirm('End the match now?')) net.send({ t: 'endGame' }); };

function feed(html) {
  const d = document.createElement('div'); d.innerHTML = html; $('hostFeed').prepend(d);
  setTimeout(() => d.remove(), 6000);
}
const pname = id => { const p = players.get(id); return p ? `<span style="color:${p.color}">${esc(p.name)}</span>` : '???'; };

function frame() {
  const t = game.timeLeft ?? 0;
  const list = [...game.players.values()].sort((a, b) => (b.kills || 0) - (a.kills || 0));
  $('hostBoard').innerHTML = `<b>${mode === 'versus' ? '⚔️ VERSUS' : '💣 CO-OP BOMB'}</b><table>${list.map(p => `<tr><td style="color:${p.color}">${esc(p.name)}${(p.flags & 4) ? ' 👻' : ''}${(p.flags & 8) ? ' 📵' : ''}</td><td>${mode === 'versus' ? `${p.kills || 0} / ${p.deaths || 0}` : `${p.hp ?? 100}♥`}</td></tr>`).join('')}</table>`;
  if (mode === 'coop' && coop) $('hostStatus').innerHTML = `💣 ${fmt(t)}<br><small>DEFUSED ${coop.defused}/${coop.total} · STRIKES ${'✖'.repeat(coop.strikes)}${'○'.repeat(Math.max(0, 3 - coop.strikes))}</small>`;
  else $('hostStatus').innerHTML = fmt(t);
}

function renderLobby() {
  $('lobbyPlayers').innerHTML = lobby.players.map(p => `<span class="chip ${p.connected ? '' : 'off'}" style="background:${p.color}">${esc(p.name)} <small>${p.cls} ${SEC_ICON[p.sec] || ''}</small></span>`).join('') || '<i>Waiting for players…</i>';
  document.querySelectorAll('.mode').forEach(b => b.classList.toggle('sel', b.dataset.mode === lobby.settings.mode));
  $('sabSel').value = lobby.settings.saboteur;
}

let loading = false, pending = [];
function onMsg(m) {
  if (['snap', 'shot', 'rocket', 'boom', 'ability', 'kill', 'respawn', 'droneDown', 'zap', 'joined', 'pu', 'tanks', 'rgone'].includes(m.t) && (loading || !game.running)) { if (loading) pending.push(m); return; }
  switch (m.t) {
    case 'build':
      if (window.BUILD && window.BUILD !== m.build) { if (inGame) window.reloadPending = true; else location.reload(); }
      window.BUILD = window.BUILD || m.build; break;
    case 'lobby':
      lobby = m; renderLobby();
      if (m.phase === 'lobby' && window.reloadPending) { location.reload(); return; }
      if (m.phase === 'lobby') {
        if (inGame) { inGame = false; game.dispose(); }
        $('hostHud').classList.add('hidden'); $('results').classList.add('hidden'); $('lobby').classList.add('show');
      }
      break;
    case 'start':
      loading = true; mode = m.mode; coop = null;
      players = new Map(m.players.map(p => [p.id, p]));
      setTimeout(() => {
        game.start(m); loading = false; inGame = true;
        $('lobby').classList.remove('show'); $('hostHud').classList.remove('hidden'); $('results').classList.add('hidden');
        const q = pending; pending = []; q.forEach(onMsg);
      }, 30);
      break;
    case 'joined': players.set(m.id, m); game.addPlayer(m); feed(`${pname(m.id)} joined`); break;
    case 'snap': game.onSnap(m); break;
    case 'shot': game.onShot(m); break;
    case 'rocket': game.onRocket(m); break;
    case 'boom': game.onBoom(m); break;
    case 'rgone': game.onRgone(m); break;
    case 'mines': game.onMines(m); break;
    case 'blk': game.onBlk(m); break;
    case 'pdmg': game.onPdmg(m); break;
    case 'grabs': game.onGrabs(m); break;
    case 'thud': game.onThud(m); break;
    case 'pu': game.onPickup(m); break;
    case 'tanks': game.setTanks(m.tanks); break;
    case 'stacks': game.onStacks(m); break;
    case 'ability': game.onAbility(m); break;
    case 'respawn': game.onRespawn(m); break;
    case 'paint': game.onPaint(m); break;
    case 'painted': game.onPainted(m); break;
    case 'big': game.onBig(m); break;
    case 'ice': game.onIce(m); break;
    case 'smoke': game.onSmoke(m); break;
    case 'rewind': game.onRewind(m); break;
    case 'droneDown': game.onDroneDown(m); break;
    case 'zap': game.onZap(m); break;
    case 'kill': {
      game.onKill(m);
      const how = { blaster: '🔫', sword: '🗡️', telekinesis: '🌀', charge: '🦏', nade: '💣', cluster: '🎆', rocket: '🚀', grenade: '💣', mine: '🧨', shell: '🛞', tank: '💥', shockwave: '💥', drone: '🤖', fell: '🕳️' }[m.how] || '☠️';
      feed(m.killer && m.killer !== m.victim ? `${pname(m.killer)} ${how} ${pname(m.victim)}` : `${how} ${pname(m.victim)}`);
      break;
    }
    case 'coop': coop = m; break;
    case 'strike': sfx.strike(); feed(`<b style="color:#ef476f">✖ STRIKE ${m.strikes}</b> ${esc(m.reason || '')}`); break;
    case 'solved': sfx.solve(); feed(`✔ ${esc(m.name)} defused a module`); break;
    case 'alert': feed(esc(m.msg)); break;
    case 'adv': game.setMarkers?.(m.markers); break;
    case 'story': feed(`${esc(m.icon || '')} <b>${esc(m.title)}</b> ${esc((m.lines || []).join(' '))}`); break;
    case 'meeting': sfx.meeting(); feed(`🚨 <b>${esc(m.caller)}</b> called a meeting!`); break;
    case 'verdict': feed(m.ejected ? `${esc(m.name)} was ejected — ${m.saboteur ? 'the SABOTEUR!' : 'innocent!'}` : 'No one was ejected.'); break;
    case 'over':
      $('resTitle').innerHTML = m.mode === 'versus' ? '🏆 MATCH OVER' : (m.winner === 'crew' ? '🎉 CREW WINS!' : '💥 SABOTAGE!');
      $('resText').textContent = m.text;
      $('resBoard').innerHTML = `<table><tr><th>Player</th><th>Kills</th><th>Deaths</th></tr>${m.board.map(b => `<tr><td style="color:${b.color}">${esc(b.name)}${b.saboteur ? ' 😈' : ''}</td><td>${b.kills}</td><td>${b.deaths}</td></tr>`).join('')}</table>`;
      $('results').classList.remove('hidden');
      break;
  }
}
