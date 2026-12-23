// Co-op puzzle modules ("Keep Talking"-style). The server generates rulebooks per match,
// creates module instances for each player, renders manuals, and validates answers.
import { mulberry32 } from './world.js';

export const TYPES = ['wires', 'keypad', 'simon', 'levers', 'password', 'morse', 'maze'];
// needs TWO manuals (Part A + Part B) held by two different players
export const DUAL_TYPES = ['vault'];
export const TYPE_NAMES = { wires: 'Power Conduits', keypad: 'Glyph Keypad', simon: 'Crystal Resonator', levers: 'Lever Bank', password: 'Cipher Lock', lingo: 'Translator', morse: 'Signal Lamp', maze: 'Navigation Grid', vault: 'Twin-Key Vault' };

// ---- language modules: only someone proficient in the language can read the manual ----
// Words (same meaning, same order across languages): dog cat fish bird horse cow elephant chicken
// water sun moon house tree book flower mountain
export const LANGS = {
  km: {
    name: 'ខ្មែរ', en: 'Khmer', flag: '🇰🇭',
    words: ['ឆ្កែ', 'ឆ្មា', 'ត្រី', 'បក្សី', 'សេះ', 'គោ', 'ដំរី', 'មាន់', 'ទឹក', 'ព្រះអាទិត្យ', 'ព្រះចន្ទ', 'ផ្ទះ', 'ដើមឈើ', 'សៀវភៅ', 'ផ្កា', 'ភ្នំ'],
    press: { red: 'ចុចប៊ូតុងពណ៌ក្រហម', blue: 'ចុចប៊ូតុងពណ៌ខៀវ', green: 'ចុចប៊ូតុងពណ៌បៃតង', yellow: 'ចុចប៊ូតុងពណ៌លឿង' },
    title: 'ម៉ូឌុលភាសា', word: 'ពាក្យ', action: 'សកម្មភាព',
    intro: 'ពាក្យមួយនឹងបង្ហាញនៅលើអេក្រង់។ រកពាក្យនោះនៅក្នុងតារាង ហើយប្រាប់ដៃគូរបស់អ្នកថាត្រូវចុចប៊ូតុងណា។ វាកើតឡើងបីដង។',
  },
  de: {
    name: 'Deutsch', en: 'German', flag: '🇩🇪',
    words: ['Hund', 'Katze', 'Fisch', 'Vogel', 'Pferd', 'Kuh', 'Elefant', 'Huhn', 'Wasser', 'Sonne', 'Mond', 'Haus', 'Baum', 'Buch', 'Blume', 'Berg'],
    press: { red: 'Drücke den roten Knopf', blue: 'Drücke den blauen Knopf', green: 'Drücke den grünen Knopf', yellow: 'Drücke den gelben Knopf' },
    title: 'Sprachmodul', word: 'Wort', action: 'Aktion',
    intro: 'Auf dem Bildschirm erscheint ein Wort. Finde das Wort in der Tabelle und sag deinem Partner, welchen Knopf er drücken soll. Das passiert dreimal.',
  },
  es: {
    name: 'Español', en: 'Spanish', flag: '🇪🇸',
    words: ['perro', 'gato', 'pez', 'pájaro', 'caballo', 'vaca', 'elefante', 'gallina', 'agua', 'sol', 'luna', 'casa', 'árbol', 'libro', 'flor', 'montaña'],
    press: { red: 'Pulsa el botón rojo', blue: 'Pulsa el botón azul', green: 'Pulsa el botón verde', yellow: 'Pulsa el botón amarillo' },
    title: 'Módulo de idioma', word: 'Palabra', action: 'Acción',
    intro: 'Aparece una palabra en la pantalla. Busca la palabra en la tabla y dile a tu compañero qué botón debe pulsar. Esto ocurre tres veces.',
  },
  fr: {
    name: 'Français', en: 'French', flag: '🇫🇷',
    words: ['chien', 'chat', 'poisson', 'oiseau', 'cheval', 'vache', 'éléphant', 'poule', 'eau', 'soleil', 'lune', 'maison', 'arbre', 'livre', 'fleur', 'montagne'],
    press: { red: 'Appuie sur le bouton rouge', blue: 'Appuie sur le bouton bleu', green: 'Appuie sur le bouton vert', yellow: 'Appuie sur le bouton jaune' },
    title: 'Module de langue', word: 'Mot', action: 'Action',
    intro: "Un mot apparaît à l'écran. Trouve le mot dans le tableau et dis à ton partenaire sur quel bouton appuyer. Cela se répète trois fois.",
  },
};
export const LANG_IDS = Object.keys(LANGS);
const LINGO_COLORS = ['red', 'blue', 'green', 'yellow'];
const WIRE_COLORS = ['red', 'blue', 'yellow', 'white', 'black', 'green'];
const SIMON_COLORS = ['red', 'blue', 'green', 'yellow'];
const LIGHT_COLORS = ['red', 'green', 'blue', 'white'];
const SYMBOLS = ['Ω', 'Ψ', 'λ', 'ξ', 'Ж', 'Ѯ', '☀', '☂', '☯', '★', '♣', '♦', '♠', '♥', '☾', '⚓', '✿', '❄', '¶', '§', '©', '¿', '※', '∞', '⌘', '✈', '♫', '⚑', 'Ϟ', 'Ѭ', 'ټ', '∆'];
const WORDS = ['ABOUT', 'AFTER', 'AGAIN', 'BELOW', 'COULD', 'EVERY', 'FIRST', 'FOUND', 'GREAT', 'HOUSE', 'LARGE', 'LEARN', 'NEVER', 'OTHER', 'PLACE', 'PLANT', 'POINT', 'RIGHT', 'SMALL', 'SOUND', 'SPELL', 'STILL', 'STUDY', 'THEIR', 'THERE', 'THESE', 'THING', 'THINK', 'THREE', 'WATER', 'WHERE', 'WHICH', 'WORLD', 'WOULD', 'WRITE', 'CRANE', 'GHOST', 'LASER', 'MAGIC', 'ROBOT', 'TOWER', 'STORM', 'PIXEL', 'BLAST', 'CAVES', 'FROST', 'LEMON', 'QUEST', 'OCEAN', 'TIGER'];
const CODENAMES = ['ORION', 'VEGA', 'NOVA', 'ATLAS', 'COBRA', 'EMBER', 'HALO', 'ZENITH', 'RAVEN', 'TITAN', 'GECKO', 'MANGO'];
const ROMAN = ['I', 'II', 'III', 'IV'];
const MAZE_N = 6;
const ORD = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];
const cap = s => s[0].toUpperCase() + s.slice(1);

function pick(r, arr) { return arr[Math.floor(r() * arr.length)]; }
function shuffle(r, a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

export function makeRulebook(seed) {
  const r = mulberry32(seed ^ 0x5bd1e995);
  const book = {};
  // ---- wires ----
  book.wires = {};
  for (let n = 3; n <= 6; n++) {
    const rules = [];
    const used = new Set();
    while (rules.length < 3) {
      const kind = pick(r, ['none', 'last', 'many', 'one', 'odd']);
      const color = pick(r, WIRE_COLORS);
      const key = kind + color;
      if (used.has(key) || (kind === 'odd' && [...used].some(k => k.startsWith('odd')))) continue;
      used.add(key);
      const k = Math.floor(r() * n);
      rules.push({ kind, color, k });
    }
    rules.push({ kind: 'else', k: Math.floor(r() * n) });
    book.wires[n] = rules;
  }
  // ---- keypad ----
  book.keypad = [];
  for (let c = 0; c < 6; c++) book.keypad.push(shuffle(r, SYMBOLS).slice(0, 7));
  // ---- simon ----  table[vowel][strikes] = mapping color->color
  book.simon = [0, 1].map(() => [0, 1, 2].map(() => {
    const perm = shuffle(r, SIMON_COLORS);
    const m = {}; SIMON_COLORS.forEach((c, i) => m[c] = perm[i]); return m;
  }));
  // ---- levers ----
  book.levers = [];
  const seenL = new Set(), seenT = new Set();
  while (book.levers.length < 9) {
    const lights = [pick(r, LIGHT_COLORS), pick(r, LIGHT_COLORS), pick(r, LIGHT_COLORS)];
    const target = [0, 1, 2, 3, 4].map(() => r() < 0.5);
    const lk = lights.join(), tk = target.join();
    if (seenL.has(lk) || seenT.has(tk)) continue;
    seenL.add(lk); seenT.add(tk);
    book.levers.push({ lights, target });
  }
  // ---- password ----
  book.password = shuffle(r, WORDS).slice(0, 28).sort();
  book.lingo = Array.from({ length: 16 }, () => pick(r, LINGO_COLORS));
  // ---- morse (signal lamp): 8 blink patterns, each with its own frequency ----
  const pats = new Set();
  while (pats.size < 8) { const L = 3 + Math.floor(r() * 3); let q = ''; for (let i = 0; i < L; i++) q += r() < 0.5 ? '.' : '-'; pats.add(q); }
  const freqs = shuffle(r, [505, 515, 522, 532, 535, 542, 545, 552, 555, 565, 572, 575, 582, 592, 595, 600]).slice(0, 8).sort((a, b) => a - b);
  const fo = shuffle(r, freqs);
  book.morse = [...pats].map((pat, i) => ({ pat, freq: fo[i] }));
  // ---- maze: 6 mazes, each identified by two marker circles ----
  book.maze = [];
  const usedMk = new Set();
  while (book.maze.length < 6) {
    const mk = [Math.floor(r() * 36), Math.floor(r() * 36)];
    const key = Math.min(...mk) + ',' + Math.max(...mk);
    if (mk[0] === mk[1] || usedMk.has(mk[0]) || usedMk.has(mk[1])) continue;
    usedMk.add(mk[0]); usedMk.add(mk[1]);
    // perfect maze by depth-first search; E[c] = wall on the east side of cell c, S[c] = wall on the south side
    const E = Array(36).fill(true), S = Array(36).fill(true), seen = Array(36).fill(false), st = [0]; seen[0] = true;
    while (st.length) {
      const c = st[st.length - 1], x = c % MAZE_N, y = (c / MAZE_N) | 0;
      const nb = [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]].filter(([a, b]) => a >= 0 && b >= 0 && a < MAZE_N && b < MAZE_N && !seen[b * MAZE_N + a]);
      if (!nb.length) { st.pop(); continue; }
      const [a, b] = nb[Math.floor(r() * nb.length)], n = b * MAZE_N + a;
      if (a > x) E[c] = false; else if (a < x) E[n] = false; else if (b > y) S[c] = false; else S[n] = false;
      seen[n] = true; st.push(n);
    }
    book.maze.push({ mk, E, S, key });
  }
  // ---- twin-key vault: Part A = glyph -> code name, Part B = code name x light -> button ----
  const vs = shuffle(r, SYMBOLS).slice(0, 10), vn = shuffle(r, CODENAMES).slice(0, 10);
  book.vault = { a: vs.map((g, i) => [g, vn[i]]), b: Object.fromEntries(vn.map(n => [n, LIGHT_COLORS.map(() => Math.floor(r() * 4))])) };
  return book;
}

function wireAnswer(book, wires, serial) {
  const rules = book.wires[wires.length];
  const lastDigitOdd = parseInt(serial[serial.length - 1]) % 2 === 1;
  const count = c => wires.filter(w => w === c).length;
  for (const ru of rules) {
    switch (ru.kind) {
      case 'none': if (count(ru.color) === 0) return ru.k; break;
      case 'last': if (wires[wires.length - 1] === ru.color) return ru.k; break;
      case 'many': if (count(ru.color) > 1) return wires.lastIndexOf(ru.color); break;
      case 'one': if (count(ru.color) === 1) return wires.indexOf(ru.color); break;
      case 'odd': if (lastDigitOdd) return ru.k; break;
      case 'else': return ru.k;
    }
  }
}

export function makeSerial(r) {
  const L = 'ABCDEFGHJKLMNPQRSTUVWXZ', D = '0123456789';
  let s = '';
  for (let i = 0; i < 5; i++) s += r() < 0.55 ? L[Math.floor(r() * L.length)] : D[Math.floor(r() * 10)];
  return s + D[Math.floor(r() * 10)];
}

let MID = 1;
export function makeModule(type, book, serial, r, lang) {
  const m = { id: MID++, type, solved: false, serial, fake: false };
  if (type === 'lingo') {
    m.lang = LANGS[lang] ? lang : 'de';
    m.rounds = shuffle(r, [...Array(16).keys()]).slice(0, 3);
    m.stage = 0;
    m.buttons = shuffle(r, LINGO_COLORS);
    return m;
  }
  if (type === 'morse') {
    const e = pick(r, book.morse);
    m.pat = e.pat; m.freq = e.freq; m.freqs = book.morse.map(x => x.freq).sort((a, b) => a - b);
    return m;
  }
  if (type === 'maze') {
    const mz = Math.floor(r() * book.maze.length);
    let a, b;
    do { a = Math.floor(r() * 36); b = Math.floor(r() * 36); } while (Math.abs(a % 6 - b % 6) + Math.abs(((a / 6) | 0) - ((b / 6) | 0)) < 5);
    m.maze = mz; m.mk = book.maze[mz].mk; m.pos = a; m.goal = b;
    return m;
  }
  if (type === 'vault') {
    m.rounds = shuffle(r, [...Array(10).keys()]).slice(0, 3).map(i => ({ g: i, sym: book.vault.a[i][0], light: pick(r, LIGHT_COLORS) }));
    m.stage = 0;
    return m;
  }
  if (type === 'wires') {
    const n = 3 + Math.floor(r() * 4);
    m.wires = Array.from({ length: n }, () => pick(r, WIRE_COLORS));
    m.cut = m.wires.map(() => false);
    m.answer = wireAnswer(book, m.wires, serial);
  } else if (type === 'keypad') {
    for (; ;) {
      const col = Math.floor(r() * book.keypad.length);
      const syms = shuffle(r, book.keypad[col]).slice(0, 4);
      const others = book.keypad.filter((c, i) => i !== col && syms.every(s => c.includes(s)));
      if (others.length) continue;
      m.symbols = shuffle(r, syms);
      m.order = syms.slice().sort((a, b) => book.keypad[col].indexOf(a) - book.keypad[col].indexOf(b));
      m.pressed = [false, false, false, false];
      m.progress = 0;
      break;
    }
  } else if (type === 'simon') {
    m.seq = Array.from({ length: 4 }, () => pick(r, SIMON_COLORS));
  } else if (type === 'levers') {
    const row = pick(r, book.levers);
    m.lights = row.lights.slice();
    m.target = row.target.slice();
    do { m.switches = [0, 1, 2, 3, 4].map(() => r() < 0.5); } while (m.switches.join() === m.target.join());
  } else if (type === 'password') {
    for (; ;) {
      const word = pick(r, book.password);
      const cols = [];
      for (let i = 0; i < 5; i++) {
        const set = new Set([word[i]]);
        while (set.size < 5) set.add(String.fromCharCode(65 + Math.floor(r() * 26)));
        cols.push(shuffle(r, [...set]));
      }
      const formable = book.password.filter(w => [...w].every((ch, i) => cols[i].includes(ch)));
      if (formable.length !== 1) continue;
      m.word = word; m.columns = cols;
      break;
    }
  }
  return m;
}

// What the owning player sees.
export function publicView(m) {
  const v = { id: m.id, type: m.type, name: TYPE_NAMES[m.type], model: m.model, solved: m.solved, serial: m.serial };
  if (m.type === 'wires') { v.wires = m.wires; v.cut = m.cut; }
  if (m.type === 'keypad') { v.symbols = m.symbols; v.pressed = m.pressed; }
  if (m.type === 'simon') { v.seq = m.seq; }
  if (m.type === 'levers') { v.lights = m.lights; v.switches = m.switches; }
  if (m.type === 'password') { v.columns = m.columns; }
  if (m.type === 'morse') { v.pat = m.pat; v.freqs = m.freqs; }
  if (m.type === 'maze') { v.mk = m.mk; v.pos = m.pos; v.goal = m.goal; }
  if (m.type === 'vault') { const R = m.rounds[Math.min(m.stage, 2)]; v.stage = m.stage; v.glyph = m.solved ? '✔' : R.sym; v.light = m.solved ? null : R.light; }
  if (m.type === 'lingo') { v.lang = m.lang; v.name = `${TYPE_NAMES.lingo} · ${LANGS[m.lang].en} ${LANGS[m.lang].flag}`; v.word = m.solved ? '✔' : LANGS[m.lang].words[m.rounds[m.stage]]; v.stage = m.stage; v.buttons = m.buttons; }
  return v;
}

// Returns 'solved' | 'strike' | 'ok'
export function act(m, book, a, strikes) {
  if (m.solved) return 'ok';
  if (m.type === 'wires') {
    const i = a.cut | 0;
    if (i < 0 || i >= m.wires.length || m.cut[i]) return 'ok';
    m.cut[i] = true;
    if (i === m.answer) { m.solved = true; return 'solved'; }
    return 'strike';
  }
  if (m.type === 'keypad') {
    const i = a.press | 0;
    if (i < 0 || i > 3 || m.pressed[i]) return 'ok';
    if (m.symbols[i] === m.order[m.progress]) {
      m.pressed[i] = true; m.progress++;
      if (m.progress === 4) { m.solved = true; return 'solved'; }
      return 'ok';
    }
    return 'strike';
  }
  if (m.type === 'simon') {
    const vowel = /[AEIOU]/.test(m.serial) ? 0 : 1;
    const map = book.simon[vowel][Math.min(2, strikes)];
    const want = m.seq.map(c => map[c]);
    if (Array.isArray(a.input) && a.input.join() === want.join()) { m.solved = true; return 'solved'; }
    return 'strike';
  }
  if (m.type === 'levers') {
    if (!Array.isArray(a.switches)) return 'ok';
    m.switches = a.switches.map(Boolean).slice(0, 5);
    if (m.switches.join() === m.target.join()) { m.solved = true; return 'solved'; }
    return 'strike';
  }
  if (m.type === 'password') {
    if (String(a.word).toUpperCase() === m.word) { m.solved = true; return 'solved'; }
    return 'strike';
  }
  if (m.type === 'morse') {
    if (+a.freq === m.freq) { m.solved = true; return 'solved'; }
    return 'strike';
  }
  if (m.type === 'maze') {
    const D = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] }[a.move];
    if (!D) return 'ok';
    const M = book.maze[m.maze], x = m.pos % 6, y = (m.pos / 6) | 0, nx = x + D[0], ny = y + D[1];
    if (nx < 0 || ny < 0 || nx > 5 || ny > 5) return 'strike';
    const wall = D[0] === 1 ? M.E[m.pos] : D[0] === -1 ? M.E[m.pos - 1] : D[1] === 1 ? M.S[m.pos] : M.S[m.pos - 6];
    if (wall) return 'strike';
    m.pos = ny * 6 + nx;
    if (m.pos === m.goal) { m.solved = true; return 'solved'; }
    return 'ok';
  }
  if (m.type === 'vault') {
    const R = m.rounds[m.stage], name = book.vault.a[R.g][1];
    if ((a.press | 0) !== book.vault.b[name][LIGHT_COLORS.indexOf(R.light)]) return 'strike';
    m.stage++;
    if (m.stage >= 3) { m.solved = true; return 'solved'; }
    return 'ok';
  }
  if (m.type === 'lingo') {
    if (!LINGO_COLORS.includes(a.color)) return 'ok';
    if (a.color !== book.lingo[m.rounds[m.stage]]) return 'strike';
    m.stage++;
    if (m.stage >= 3) { m.solved = true; return 'solved'; }
    return 'ok';
  }
  return 'ok';
}

// ---------- manual rendering (HTML) ----------
const sw = c => `<span class="sw sw-${c}"></span><b>${c}</b>`;

function wiresManual(book) {
  let h = `<h3>⚡ ${TYPE_NAMES.wires}</h3><p>The console has 3–6 conduit wires, top to bottom. Cut exactly <b>one</b> wire. Find the section for the number of wires, then use the <b>first rule that applies</b>.</p>`;
  for (let n = 3; n <= 6; n++) {
    h += `<h4>${n} wires</h4><ol>`;
    for (const ru of book.wires[n]) {
      let t;
      if (ru.kind === 'none') t = `If there are no ${sw(ru.color)} wires, cut the <b>${ORD[ru.k]}</b> wire.`;
      if (ru.kind === 'last') t = `If the last wire is ${sw(ru.color)}, cut the <b>${ORD[ru.k]}</b> wire.`;
      if (ru.kind === 'many') t = `If there is more than one ${sw(ru.color)} wire, cut the <b>last ${ru.color}</b> wire.`;
      if (ru.kind === 'one') t = `If there is exactly one ${sw(ru.color)} wire, cut <b>that</b> wire.`;
      if (ru.kind === 'odd') t = `If the last digit of the serial number is <b>odd</b>, cut the <b>${ORD[ru.k]}</b> wire.`;
      if (ru.kind === 'else') t = `Otherwise, cut the <b>${ORD[ru.k]}</b> wire.`;
      h += `<li>${t}</li>`;
    }
    h += `</ol>`;
  }
  return h;
}
function keypadManual(book) {
  let h = `<h3>🔣 ${TYPE_NAMES.keypad}</h3><p>The console shows 4 glyph buttons. Exactly one column below contains all four. Press them in the order they appear in that column, top to bottom.</p><div class="cols">`;
  for (const col of book.keypad) h += `<div class="col">${col.map(s => `<div class="glyph">${s}</div>`).join('')}</div>`;
  return h + `</div>`;
}
function simonManual(book) {
  let h = `<h3>💎 ${TYPE_NAMES.simon}</h3><p>The crystals flash a sequence of 4 colors. For each flash, press the crystal given by the table. The table depends on whether the serial number contains a <b>vowel</b>, and on the team's current number of <b>strikes</b>. Enter all 4, then press SUBMIT.</p>`;
  ['Serial HAS a vowel', 'Serial has NO vowel'].forEach((title, v) => {
    h += `<h4>${title}</h4><table><tr><th>Flash →</th>${SIMON_COLORS.map(c => `<th>${sw(c)}</th>`).join('')}</tr>`;
    for (let s = 0; s < 3; s++) h += `<tr><td>${s === 2 ? '2+' : s} strikes</td>${SIMON_COLORS.map(c => `<td>${sw(book.simon[v][s][c])}</td>`).join('')}</tr>`;
    h += `</table>`;
  });
  return h;
}
function leversManual(book) {
  let h = `<h3>🎚️ ${TYPE_NAMES.levers}</h3><p>Three indicator lights sit above five levers. Find the light pattern (left to right) and set the levers to match (▲ = up, ▼ = down), then press SUBMIT.</p><table><tr><th>Lights</th><th>Levers 1–5</th></tr>`;
  for (const row of book.levers) h += `<tr><td>${row.lights.map(c => `<span class="sw sw-${c}"></span>`).join(' ')} <small>${row.lights.join(', ')}</small></td><td class="mono">${row.target.map(t => t ? '▲' : '▼').join(' ')}</td></tr>`;
  return h + `</table>`;
}
function passwordManual(book) {
  return `<h3>🔐 ${TYPE_NAMES.password}</h3><p>The lock has 5 letter dials. Each dial can show 5 letters. Exactly one word below can be spelled. Have them read out the letters on each dial.</p><div class="words">${book.password.map(w => `<span>${w}</span>`).join('')}</div>`;
}
function lingoManual(book, lang) {
  const L = LANGS[lang];
  const rows = L.words.map((w, i) => [w, L.press[book.lingo[i]]]).sort((a, b) => a[0].localeCompare(b[0], lang));
  return `<div lang="${lang}"><h3>🗣️ ${L.title} ${L.flag}</h3><p>${L.intro}</p><table><tr><th>${L.word}</th><th>${L.action}</th></tr>${rows.map(([w, a]) => `<tr><td><b class="lingo-w">${w}</b></td><td>${a}</td></tr>`).join('')}</table></div>`;
}
function morseManual(book) {
  const show = p => [...p].map(c => c === '.' ? '<b class="mdot">•</b>' : '<b class="mdash">━</b>').join(' ');
  const rows = book.morse.slice().sort((a, b) => a.pat.length - b.pat.length || a.pat.localeCompare(b.pat));
  return `<h3>💡 ${TYPE_NAMES.morse}</h3><p>The lamp blinks a pattern of <b>short</b> (•) and <b>long</b> (━) flashes, then pauses and repeats. Find the pattern, then have them tune the dial to its frequency and press TRANSMIT.</p><table><tr><th>Pattern</th><th>Frequency</th></tr>${rows.map(e => `<tr><td class="mono">${show(e.pat)}</td><td><b>3.${e.freq} MHz</b></td></tr>`).join('')}</table>`;
}
function mazeGrid(M) {
  let h = '<div class="maze">';
  for (let c = 0; c < 36; c++) {
    const cls = [M.E[c] && c % 6 !== 5 ? 'we' : '', M.S[c] && c < 30 ? 'ws' : ''].join(' ');
    h += `<div class="${cls}">${M.mk.includes(c) ? '<i class="mk"></i>' : ''}</div>`;
  }
  return h + '</div>';
}
function mazeManual(book) {
  return `<h3>🧭 ${TYPE_NAMES.maze}</h3><p>The screen shows a 6×6 grid with two <b>green circles</b>, a <b>white dot</b> (you) and a <b>red triangle</b> (exit). The walls are invisible to them! Find the maze with the same two circles and guide the dot to the triangle using ▲▼◀▶. Bumping a wall is a strike. Columns and rows count 1–6 from the top left.</p><div class="mazes">${book.maze.map(mazeGrid).join('')}</div>`;
}
function vaultManual(book, _lang, part) {
  if (part === 'a') return `<h3>🔑 ${TYPE_NAMES.vault} — PART A</h3><p>The vault shows a glyph and a light. You know the <b>code name</b> of each glyph; someone else holds <b>Part B</b>, which turns the code name and the light colour into a button. Tell the code name to the vault's owner so they can ask Part B. 3 rounds.</p><table><tr><th>Glyph</th><th>Code name</th></tr>${book.vault.a.map(([g, n]) => `<tr><td class="glyph">${g}</td><td><b>${n}</b></td></tr>`).join('')}</table>`;
  const names = Object.keys(book.vault.b).sort();
  return `<h3>🔑 ${TYPE_NAMES.vault} — PART B</h3><p>You can't tell which code name is showing — <b>Part A</b> (held by someone else) turns the vault's glyph into a code name. Once you have the code name and the light colour, say which button to press. 3 rounds.</p><table><tr><th>Code name</th>${LIGHT_COLORS.map(c => `<th><span class="sw sw-${c}"></span>${c}</th>`).join('')}</tr>${names.map(n => `<tr><td><b>${n}</b></td>${book.vault.b[n].map(k => `<td><b>${ROMAN[k]}</b></td>`).join('')}</tr>`).join('')}</table>`;
}
const MANUALS = { morse: morseManual, maze: mazeManual, vault: vaultManual, wires: wiresManual, keypad: keypadManual, simon: simonManual, levers: leversManual, password: passwordManual, lingo: lingoManual };

// Every module has its own model code and rulebook, so each manual matches exactly one module.
// sections: [{ type, model, book, lang? }]
export const secName = s => s.type === 'lingo' ? `${TYPE_NAMES.lingo} (${LANGS[s.lang].en}) ${s.model}` : s.type === 'vault' ? `${TYPE_NAMES.vault} ${s.model} (Part ${s.part.toUpperCase()})` : `${TYPE_NAMES[s.type]} ${s.model}`;
export function manualFor(sections) {
  let h = `<div class="manual-head">You hold the only manuals for <b class="tname">${sections.map(secName).join(' & ')}</b>. Find who has these modules (check the model code!) and talk them through it. Never show them this screen!</div>`;
  for (const s of sections) h += `<section><div class="manual-owners">📟 Model <b>${s.model}</b> only — other models use different rules</div>${MANUALS[s.type](s.book, s.lang, s.part)}</section>`;
  return h;
}

export { cap };
