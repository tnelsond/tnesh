// Tiny WebAudio synth for sound effects (no assets needed).
let ctx = null, master = null, noiseBuf = null;
export function unlockAudio() {
  if (!ctx) {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain(); master.gain.value = 0.5; master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume();
}
function tone(type, f0, f1, dur, vol = 0.3, delay = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.type = type; o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
  g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  o.connect(g); g.connect(master); o.start(t); o.stop(t + dur + 0.02);
}
function noise(dur, vol, freq = 800, delay = 0) {
  if (!ctx) return;
  const t = ctx.currentTime + delay;
  const s = ctx.createBufferSource(); s.buffer = noiseBuf;
  const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.setValueAtTime(freq, t); f.frequency.exponentialRampToValueAtTime(60, t + dur);
  const g = ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + dur);
}
export const sfx = {
  shoot: (w) => {
    if (w === 'shotgun') { noise(0.3, 0.45, 1800); tone('square', 220, 60, 0.15, 0.1); }
    else if (w === 'sniper') { noise(0.5, 0.5, 3500); tone('sawtooth', 1400, 90, 0.25, 0.12); }
    else if (w === 'minigun') tone('square', 600, 260, 0.05, 0.07);
    else if (w === 'zapper') { noise(0.18, 0.3, 5000); tone('sawtooth', 1800, 300, 0.12, 0.08); }
    else if (w === 'smoke') { noise(0.25, 0.2, 500); tone('sine', 200, 90, 0.2, 0.1); }
    else if (w === 'paint') { noise(0.12, 0.25, 900); tone('sine', 300, 150, 0.12, 0.1); }
    else if (w === 'bouncer') { tone('square', 1200, 500, 0.08, 0.1); tone('sine', 2200, 1800, 0.05, 0.05); }
    else if (w === 'summoner') { tone('sine', 200, 900, 0.5, 0.15); tone('triangle', 300, 1200, 0.6, 0.08); }
    else tone('square', 880, 220, 0.09, 0.12);
  },
  flame: () => noise(0.25, 0.12, 700),
  heal: () => tone('sine', 660, 990, 0.12, 0.05),
  remoteShot: (v = 0.5) => tone('square', 700, 200, 0.08, 0.06 * v),
  rocket: () => { noise(0.35, 0.2, 2000); tone('sawtooth', 200, 80, 0.3, 0.08); },
  boom: (v = 1) => { noise(0.9, 0.7 * v, 1200); tone('sine', 120, 30, 0.6, 0.5 * v); },
  hit: () => tone('triangle', 1400, 1800, 0.05, 0.2),
  kill: () => { tone('triangle', 900, 900, 0.08, 0.25); tone('triangle', 1350, 1350, 0.12, 0.25, 0.08); },
  hurt: () => tone('sawtooth', 220, 110, 0.15, 0.2),
  jump: () => tone('sine', 300, 600, 0.12, 0.12),
  pad: () => tone('sine', 200, 1200, 0.35, 0.25),
  grapple: () => { tone('sawtooth', 1200, 300, 0.18, 0.1); noise(0.15, 0.1, 4000); },
  ability: () => { tone('sine', 400, 1600, 0.25, 0.2); tone('triangle', 800, 2400, 0.25, 0.1); },
  click: () => tone('square', 600, 600, 0.03, 0.1),
  solve: () => [523, 659, 784, 1046].forEach((f, i) => tone('triangle', f, f, 0.18, 0.25, i * 0.09)),
  strike: () => { tone('sawtooth', 160, 150, 0.5, 0.35); tone('square', 110, 100, 0.5, 0.2); },
  alarm: () => tone('square', 1000, 1000, 0.06, 0.12),
  meeting: () => [0, 0.25, 0.5].forEach(d => tone('square', 660, 440, 0.2, 0.25, d)),
  zap: () => { tone('sawtooth', 2000, 400, 0.15, 0.15); noise(0.1, 0.1, 6000); },
};
