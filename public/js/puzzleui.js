// Renders the player's terminal modules as touch-friendly HTML.
import { sfx } from './audio.js';

const SIMON = ['red', 'blue', 'green', 'yellow'];
const LIGHT = { red: '#ff3b3b', green: '#2fff7a', blue: '#3b8bff', white: '#ffffff' };
const SIMON_C = { red: '#ff4d6d', blue: '#4d96ff', green: '#4dff91', yellow: '#ffe14d' };

export class PuzzleUI {
  constructor(el, send) {
    this.el = el; this.send = send;
    this.local = {}; // per-module local UI state (simon input, lever positions, dial indexes)
    this.timers = [];
  }
  stop() { this.timers.forEach(clearInterval); this.timers = []; }

  render(modules) {
    this.stop();
    this.modules = modules;
    this.el.innerHTML = '';
    for (const m of modules) {
      const card = document.createElement('div');
      card.className = 'mod' + (m.solved ? ' solved' : '');
      card.dataset.id = m.id;
      card.innerHTML = `<h4><span>${m.name}</span><small>Model ${m.model}</small></h4>`;
      const body = document.createElement('div');
      card.appendChild(body);
      this['r_' + m.type](m, body);
      this.el.appendChild(card);
    }
  }
  flashBad(id) {
    const c = this.el.querySelector(`.mod[data-id="${id}"]`);
    if (c) { c.classList.remove('flash-bad'); void c.offsetWidth; c.classList.add('flash-bad'); }
  }
  act(m, a) { sfx.click(); this.send({ t: 'puz', mid: m.id, a }); }

  r_lingo(m, el) {
    const C = { red: '#ff4d6d', blue: '#4d96ff', green: '#4dff91', yellow: '#ffe14d' };
    el.insertAdjacentHTML('beforeend', `<div class="lingo-screen" lang="${m.lang}">${m.word}</div><div class="lingo-stage">${[0, 1, 2].map(i => `<span class="${i < m.stage || m.solved ? 'on' : ''}"></span>`).join('')}</div>`);
    const g = document.createElement('div'); g.className = 'lingo-btns';
    for (const c of m.buttons) {
      const b = document.createElement('button');
      b.style.background = C[c];
      b.onclick = () => { if (!m.solved) this.act(m, { color: c }); };
      g.appendChild(b);
    }
    el.appendChild(g);
    el.insertAdjacentHTML('beforeend', '<small>Read the word to someone who speaks this language. They will tell you which button to press. 3 words in a row.</small>');
  }

  r_wires(m, el) {
    m.wires.forEach((c, i) => {
      const b = document.createElement('button');
      b.className = `wire c-${c}` + (m.cut[i] ? ' cut' : '');
      b.innerHTML = `<span>${i + 1}</span>`;
      b.onclick = () => {
        if (m.cut[i] || m.solved) return;
        if (this.armed === m.id + ':' + i) { this.armed = null; this.act(m, { cut: i }); return; }
        this.armed = m.id + ':' + i;
        el.querySelectorAll('.wire span').forEach((s, k) => s.textContent = k === i ? `${k + 1} ✂ TAP AGAIN TO CUT` : k + 1);
      };
      el.appendChild(b);
    });
    el.insertAdjacentHTML('beforeend', `<small>Wires listed top (1) to bottom (${m.wires.length}). Tap one to cut it.</small>`);
  }

  r_keypad(m, el) {
    const g = document.createElement('div'); g.className = 'keys';
    m.symbols.forEach((s, i) => {
      const b = document.createElement('button');
      b.className = 'key' + (m.pressed[i] ? ' on' : '');
      b.textContent = s;
      b.onclick = () => { if (!m.pressed[i] && !m.solved) this.act(m, { press: i }); };
      g.appendChild(b);
    });
    el.appendChild(g);
  }

  r_simon(m, el) {
    const st = this.local[m.id] || (this.local[m.id] = { input: [] });
    const g = document.createElement('div'); g.className = 'crystals';
    const btns = {};
    for (const c of SIMON) {
      const b = document.createElement('button');
      b.className = 'crystal'; b.style.background = SIMON_C[c]; b.textContent = c.toUpperCase();
      b.onclick = () => { if (st.input.length < 4) { st.input.push(c); sfx.click(); drawInputs(); } };
      btns[c] = b; g.appendChild(b);
    }
    el.appendChild(g);
    const inputs = document.createElement('div'); inputs.className = 'inputs';
    el.appendChild(inputs);
    const drawInputs = () => { inputs.innerHTML = 'Your input: ' + st.input.map(c => `<span class="dot" style="background:${SIMON_C[c]}"></span>`).join(''); };
    drawInputs();
    const sub = document.createElement('button'); sub.className = 'mbtn'; sub.textContent = 'SUBMIT';
    sub.onclick = () => { if (st.input.length === 4) { this.act(m, { input: st.input }); st.input = []; drawInputs(); } };
    const clr = document.createElement('button'); clr.className = 'mbtn alt'; clr.textContent = 'CLEAR';
    clr.onclick = () => { st.input = []; drawInputs(); };
    el.append(sub, clr);
    el.insertAdjacentHTML('beforeend', `<div><small>Watch the flashing sequence (4 flashes, then a pause).</small></div>`);
    if (m.solved) return;
    let step = 0;
    this.timers.push(setInterval(() => {
      Object.values(btns).forEach(b => b.classList.remove('lit'));
      const k = step % 7;
      if (k < 4 && step % 1 === 0) btns[m.seq[k]].classList.add('lit');
      step++;
    }, 550));
  }

  r_levers(m, el) {
    const st = this.local[m.id] || (this.local[m.id] = { sw: m.switches.slice() });
    const lights = document.createElement('div'); lights.className = 'lights';
    lights.innerHTML = m.lights.map(c => `<div class="light" style="background:${LIGHT[c]};color:${LIGHT[c]}" title="${c}"></div>`).join('');
    el.appendChild(lights);
    el.insertAdjacentHTML('beforeend', `<div style="text-align:center"><small>Lights: ${m.lights.join(', ')}</small></div>`);
    const lv = document.createElement('div'); lv.className = 'levers';
    st.sw.forEach((up, i) => {
      const b = document.createElement('button'); b.className = 'lever';
      const draw = () => b.innerHTML = `${st.sw[i] ? '▲' : '▼'}<small>${i + 1}</small>`;
      draw();
      b.onclick = () => { st.sw[i] = !st.sw[i]; sfx.click(); draw(); };
      lv.appendChild(b);
    });
    el.appendChild(lv);
    const sub = document.createElement('button'); sub.className = 'mbtn'; sub.textContent = 'SUBMIT';
    sub.onclick = () => this.act(m, { switches: st.sw });
    el.appendChild(sub);
  }

  r_password(m, el) {
    const st = this.local[m.id] || (this.local[m.id] = { idx: [0, 0, 0, 0, 0] });
    const d = document.createElement('div'); d.className = 'dials';
    m.columns.forEach((col, i) => {
      const w = document.createElement('div'); w.className = 'dial';
      const up = document.createElement('button'); up.textContent = '▲';
      const L = document.createElement('div'); L.className = 'letter';
      const dn = document.createElement('button'); dn.textContent = '▼';
      const draw = () => L.textContent = col[st.idx[i]];
      up.onclick = () => { st.idx[i] = (st.idx[i] + col.length - 1) % col.length; sfx.click(); draw(); };
      dn.onclick = () => { st.idx[i] = (st.idx[i] + 1) % col.length; sfx.click(); draw(); };
      draw(); w.append(up, L, dn); d.appendChild(w);
    });
    el.appendChild(d);
    const sub = document.createElement('button'); sub.className = 'mbtn'; sub.textContent = 'SUBMIT';
    sub.onclick = () => this.act(m, { word: st.idx.map((k, i) => m.columns[i][k]).join('') });
    el.appendChild(sub);
  }

  r_morse(m, el) {
    const st = this.local[m.id] || (this.local[m.id] = { k: 0 });
    const lamp = document.createElement('div'); lamp.className = 'lamp';
    el.appendChild(lamp);
    const row = document.createElement('div'); row.className = 'tuner';
    const lt = document.createElement('button'), rt = document.createElement('button'), f = document.createElement('div');
    lt.textContent = '◀'; rt.textContent = '▶'; f.className = 'freq';
    const draw = () => f.textContent = `3.${m.freqs[st.k]} MHz`;
    lt.onclick = () => { st.k = (st.k + m.freqs.length - 1) % m.freqs.length; sfx.click(); draw(); };
    rt.onclick = () => { st.k = (st.k + 1) % m.freqs.length; sfx.click(); draw(); };
    draw(); row.append(lt, f, rt); el.appendChild(row);
    const sub = document.createElement('button'); sub.className = 'mbtn'; sub.textContent = 'TRANSMIT';
    sub.onclick = () => this.act(m, { freq: m.freqs[st.k] });
    el.appendChild(sub);
    el.insertAdjacentHTML('beforeend', '<div><small>Describe the blinking — short and long flashes, then a pause.</small></div>');
    if (m.solved) return;
    // timeline in 200ms ticks: dot = 1 on, dash = 3 on, 1 off between, 6 off at the end
    const tl = [];
    for (const c of m.pat) { for (let i = 0; i < (c === '.' ? 1 : 3); i++) tl.push(1); tl.push(0); }
    for (let i = 0; i < 6; i++) tl.push(0);
    let t = 0;
    this.timers.push(setInterval(() => { lamp.classList.toggle('on', !!tl[t % tl.length]); t++; }, 200));
  }

  r_maze(m, el) {
    const g = document.createElement('div'); g.className = 'maze play';
    for (let c = 0; c < 36; c++) {
      const d = document.createElement('div');
      if (m.mk.includes(c)) d.innerHTML = '<i class="mk"></i>';
      if (c === m.goal) d.innerHTML = '<i class="goal">▲</i>';
      if (c === m.pos) d.innerHTML = '<i class="me"></i>';
      g.appendChild(d);
    }
    el.appendChild(g);
    const pad = document.createElement('div'); pad.className = 'dpad';
    for (const [k, t] of [['u', '▲'], ['l', '◀'], ['r', '▶'], ['d', '▼']]) {
      const b = document.createElement('button'); b.textContent = t; b.className = 'dp-' + k;
      b.onclick = () => { if (!m.solved) this.act(m, { move: k }); };
      pad.appendChild(b);
    }
    el.appendChild(pad);
  }

  r_vault(m, el) {
    const L = { red: '#ff3b3b', green: '#2fff7a', blue: '#3b8bff', white: '#ffffff' };
    el.insertAdjacentHTML('beforeend', `<div class="vault"><div class="glyph big">${m.glyph}</div>${m.light ? `<div class="light" style="background:${L[m.light]};color:${L[m.light]}"></div><small>${m.light} light</small>` : ''}</div>
      <div class="lingo-stage">${[0, 1, 2].map(i => `<span class="${i < m.stage || m.solved ? 'on' : ''}"></span>`).join('')}</div>`);
    const g = document.createElement('div'); g.className = 'vault-btns';
    ['I', 'II', 'III', 'IV'].forEach((t, i) => {
      const b = document.createElement('button'); b.textContent = t;
      b.onclick = () => { if (!m.solved) this.act(m, { press: i }); };
      g.appendChild(b);
    });
    el.appendChild(g);
    el.insertAdjacentHTML('beforeend', '<small>Needs TWO helpers: Part A turns the glyph into a code name, Part B turns the code name + light into a button. 3 rounds.</small>');
  }
}
