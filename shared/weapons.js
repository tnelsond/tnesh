// Primary weapons. Shared by server (damage) and client (firing, visuals).
// knock: shove on whoever you hit (per pellet); recoil: shove back on you when you fire
// heat: added per shot (0..1); bloom: extra spread at full heat. Heat cools 0.3s after you stop firing.
// dmg is per pellet/body hit; head multiplies dmg on headshots; rate = seconds between shots.
export const WEAPONS = {
  blaster: { name: 'Blaster',      icon: '🔫', desc: 'Reliable all-rounder',            rate: 0.14, dmg: 11, head: 2,   range: 120, spread: 0.012, pellets: 1, color: '#fff3b0', heat: 0.07, bloom: 0.05 , knock: 1.6, recoil: 0.3 },
  antigrav: { name: 'Anti-grav gun', icon: '🛸', desc: 'Three modes (🛸 button / T): lift people into the air, speed them up, or grow them; 1/4 blaster damage', rate: 0.14, dmg: 2.75, head: 2, range: 120, spread: 0.012, pellets: 1, color: '#b8f2e6', heat: 0.07, bloom: 0.03, modes: ['lift', 'speed', 'grow'] },
  shotgun: { name: 'Shotgun',      icon: '💥', desc: 'Devastating up close',            rate: 0.85, dmg: 9,  head: 1.5, range: 35,  spread: 0.085, pellets: 8, color: '#ffd166', heat: 0.3, bloom: 0.05 , knock: 2.4, recoil: 7 },
  minigun: { name: 'Machine gun',  icon: '⚙️', desc: 'Huge fire rate, wild spread',     rate: 0.06, dmg: 6,  head: 1.5, range: 90,  spread: 0.045, pellets: 1, color: '#fff3b0', heat: 0.035, bloom: 0.07 , knock: 0.6, recoil: 0.15 },
  sniper:  { name: 'Sniper rifle', icon: '🎯', desc: 'Slow; headshots nearly one-shot', rate: 1.3,  dmg: 45, head: 2.3, range: 260, spread: 0,     pellets: 1, color: '#9bf6ff', heat: 0.55, bloom: 0.09 , knock: 9, recoil: 3 },
  flamer:  { name: 'Flamethrower', icon: '🔥', desc: 'Short range, constant burn',      rate: 0.07, dmg: 10, head: 1,   range: 9,   spread: 0.11,  pellets: 1, color: '#ff8c42', flame: true, burn: 3, burnDps: 16, heat: 0.015, bloom: 0.05 , knock: 0.25, recoil: 0 },
  sword:   { name: 'Sword',        icon: '🗡️', desc: 'Huge melee slashes, lunges in',  rate: 0.55, dmg: 45, head: 1,   range: 3.4, spread: 0,     pellets: 1, color: '#e0fbfc', melee: true, heat: 0, bloom: 0 , knock: 6, recoil: 0 },
  grav:    { name: 'Telekinesis',  icon: '🌀', desc: 'Hold to lift people & things, let go to throw', rate: 0.2, dmg: 0, head: 1, range: 32, spread: 0, pellets: 0, color: '#c77dff', grav: true, heat: 0, bloom: 0 , knock: 0, recoil: 0 },
  zapper:  { name: 'Lightning gun', icon: '⚡', desc: 'Bolts home in on the nearest target', rate: 0.32, dmg: 9, head: 1, range: 28, spread: 0, pellets: 1, color: '#9bf6ff', homing: true, heat: 0.08, bloom: 0 , knock: 1.2, recoil: 0.3 },
  summoner: { name: 'Mob spawner', icon: '👾', desc: 'Summons a minion that hunts your enemies (2 s reload, 5 max)', rate: 2, dmg: 0, head: 1, range: 30, spread: 0, pellets: 0, color: '#80ffdb', summon: true, heat: 0, bloom: 0 , knock: 0, recoil: 0 },
  bouncer: { name: 'Ricochet gun', icon: '🎱', desc: 'Fires a giant bouncing ball (bounces 3 times)', rate: 0.7, dmg: 28, head: 1.3, range: 90, spread: 0, pellets: 1, color: '#f15bb5', bounce: 3, ball: { r: 0.6, speed: 28, grav: 14, bounce: 0.75, life: 5 }, knock: 14, recoil: 7 },
  paint:   { name: 'Paint gun', icon: '🎨', desc: 'Lobs paint: slows enemies, speeds you; painted foes take +30%', rate: 0.3, dmg: 4, head: 1, range: 40, spread: 0, pellets: 0, color: '#06d6a0', paint: true, heat: 0, bloom: 0, knock: 0, recoil: 0.5 },
  freezer: { name: 'Freeze gun', icon: '❄️', desc: 'Icy stream (2x flamethrower range): slows foes more the longer you hit them, freezes water', rate: 0.08, dmg: 5, head: 1, range: 18, spread: 0.07, pellets: 1, color: '#bde0fe', frost: true, heat: 0.015, bloom: 0.04, knock: 0, recoil: 0 },
  smoke:   { name: 'Smoke gun', icon: '🌫️', desc: 'Lobs smoke bombs: a 20 s cloud nobody can see through that stings anyone inside', rate: 1.6, dmg: 4, head: 1, range: 40, spread: 0, pellets: 0, color: '#adb5bd', smoke: true, heat: 0, bloom: 0, knock: 0, recoil: 0.6 },
  heal:    { name: 'Healing gun',  icon: '💚', desc: 'Heals teammates; drains enemies', rate: 0.1,  dmg: 3,  head: 1,   range: 24,  spread: 0,     pellets: 1, color: '#4dff91', heal: 6, beam: true, heat: 0, bloom: 0 , knock: 0, recoil: 0 },
};
export const WEAPON_IDS = Object.keys(WEAPONS);
