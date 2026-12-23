// Adventure mode (server side): runs a chapter of the co-op campaign in shared/campaign.js.
// The server owns everything: where the objectives are, who has reached / touched / freed what,
// the robots (guards, waves, the boss) and the team's lives. Phones just draw the markers and HUD.
import { CHAPTERS } from './shared/campaign.js';
import { CX, CZ } from './shared/world.js';

export function makeAdventure(ctx) {
  // ctx: { getG, players, broadcast, send, damage, blast, now, ROBOTS, endMatch }
  const { players, broadcast, damage, blast, now, ROBOTS } = ctx;
  const G = () => ctx.getG();
  const inMatch = () => [...players.values()].filter(p => p.inMatch);
  const alivePl = () => inMatch().filter(p => p.alive);
  const hdist = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);

  // a dry, open spot on the map at a distance from `ref` between lo and hi (keeps to the playable middle)
  function spot(ref, lo, hi, avoid = []) {
    const g = G(), W = g.world, R = g.rng;
    for (let pass = 0; pass < 3; pass++) {
      for (let t = 0; t < 300; t++) {
        const a = R() * Math.PI * 2, d = lo + R() * (hi - lo);
        const x = ref[0] + Math.cos(a) * d, z = ref[2] + Math.sin(a) * d;
        if (Math.hypot(x - CX, z - CZ) > CX * 0.72 || !W.dry(x, z, 1.5) || W.isRing(x, z)) continue;
        if (pass < 2 && W.panelsNear(x, z, 2).length) continue; // not inside a building
        if (avoid.some(q => Math.hypot(q[0] - x, q[2] - z) < 6)) continue;
        return [x, W.heightAt(x, z), z];
      }
      lo *= 0.5; hi *= 1.5;
    }
    return [ref[0], W.heightAt(ref[0], ref[2]), ref[2]];
  }

  function spawnBot(type, p, extra = {}) {
    const g = G(), T = ROBOTS[type], A = g.adv, np = Math.max(1, inMatch().length);
    const hp = T.hp * (0.8 + 0.15 * A.ch) * (0.7 + 0.3 * np) * (extra.hpMul || 1);
    const W = g.world, x = p[0], z = p[2], gy = W.heightAt(x, z);
    const d = { id: g.droneId++, type, p: [x, T.fly || extra.fly ? gy + 6 : gy, z], hp, max: hp, zap: now() + 1.2, smash: 0, yaw: 0, adv: true, ...extra };
    delete d.hpMul;
    g.drones.push(d);
    return d;
  }

  function start(list) {
    const g = G(), ch = Math.max(0, Math.min(CHAPTERS.length - 1, g.chapter | 0)), C = CHAPTERS[ch];
    const W = g.world;
    // the party starts out toward the edge of the map
    let st = null;
    for (let t = 0; t < 400 && !st; t++) {
      const a = g.rng() * Math.PI * 2, r = CX * (0.55 + g.rng() * 0.12), x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      if (W.dry(x, z, 2) && !W.isRing(x, z) && !W.panelsNear(x, z, 3).length) st = [x, W.heightAt(x, z), z];
    }
    st ||= [CX + 60, W.heightAt(CX + 60, CZ), CZ];
    g.adv = { ch, C, step: -1, start: st, check: st, lives: 4 + 2 * list.length, markers: [], S: null, bossId: null, stateAt: 0, done: false, nextMarker: 1 };
    for (const p of list) p.pos = spawnPos();
    g.timeLimit = 0;
    setTimeout(() => { if (G() === g) broadcast({ t: 'story', icon: C.icon, title: `Chapter ${ch + 1}: ${C.title}`, sub: C.from, lines: C.intro, dur: 9 }); }, 1200);
    nextStep();
  }

  function spawnPos() {
    const A = G().adv, c = A.check, W = G().world;
    for (let t = 0; t < 30; t++) {
      const a = Math.random() * Math.PI * 2, r = 3 + Math.random() * 4, x = c[0] + Math.cos(a) * r, z = c[2] + Math.sin(a) * r;
      if (W.dry(x, z, 0.5)) return [x, W.heightAt(x, z) + 1.5, z];
    }
    return [c[0], W.heightAt(c[0], c[2]) + 1.5, c[2]];
  }

  const mk = (k, p, extra = {}) => { const A = G().adv; const m = { id: A.nextMarker++, k, p: [+p[0].toFixed(2), +p[1].toFixed(2), +p[2].toFixed(2)], ...extra }; A.markers.push(m); return m; };

  function nextStep() {
    const g = G(), A = g.adv;
    A.step++;
    A.markers = A.markers.filter(m => m.keep); // rods stay up for the Creature
    A.S = null;
    if (A.step >= A.C.steps.length) return chapterDone();
    const st = A.C.steps[A.step], here = A.check, np = Math.max(1, inMatch().length);
    const S = A.S = { type: st.type, def: st, t0: now() };
    if (st.type === 'reach') {
      let at;
      if (st.where === 'mid') at = spot([CX, 0, CZ], 18, 34);
      else if (st.where === 'summit') at = [CX, g.world.heightAt(CX, CZ), CZ];
      else at = spot([2 * CX - A.start[0], 0, 2 * CZ - A.start[2]], 0, 30);
      S.m = mk('beacon', at, { r: 7, c: '#ffd166', label: 'GO HERE' });
    } else if (st.type === 'free') {
      S.cages = [];
      for (let i = 0; i < st.n; i++) {
        const at = spot(here, 14, 40, S.cages.map(c => c.p));
        const m = mk('cage', at, { c: '#c9a227', label: 'Captive', hold: 0 });
        S.cages.push(m);
        for (const type of st.guards) spawnBot(type, [at[0] + (Math.random() - 0.5) * 8, 0, at[2] + (Math.random() - 0.5) * 8], { home: at.slice(), aggro: ROBOTS[type].aggro });
      }
    } else if (st.type === 'posts') {
      const n = st.labels.length;
      let pts;
      if (st.layout === 'z') { // a square of posts, with "front" toward the tall tower in the middle of the map
        const c = spot(here, 20, 36), ux0 = CX - c[0], uz0 = CZ - c[2], ul = Math.hypot(ux0, uz0) || 1, ux = ux0 / ul, uz = uz0 / ul, rx = -uz, rz = ux, s = 6;
        // the Z, in order: front-left, front-right, back-left, back-right
        pts = [[ux * s - rx * s, uz * s - rz * s], [ux * s + rx * s, uz * s + rz * s], [-ux * s - rx * s, -uz * s - rz * s], [-ux * s + rx * s, -uz * s + rz * s]].map(([dx, dz]) => [c[0] + dx, g.world.heightAt(c[0] + dx, c[2] + dz), c[2] + dz]);
        S.center = c;
        mk('flag', [c[0] + ux * 16, g.world.heightAt(c[0] + ux * 16, c[2] + uz * 16), c[2] + uz * 16], { c: '#ffffff', label: '⛪ Church' });
      } else {
        const c = spot(here, 16, 30); S.center = c; pts = [];
        for (let i = 0; i < n; i++) pts.push(spot(c, 5, 14, pts));
      }
      // the labels are shuffled onto the posts; the right order is the posts in `pts` order for 'z', label order otherwise
      // posts in a Z are told apart by where they stand, so they get no names; the others carry the shuffled names
      const labs = st.labels.map((l, i) => i).sort(() => Math.random() - 0.5);
      const made = pts.map((p, i) => ({ p, label: st.layout === 'z' ? '' : st.labels[labs[i]], ord: st.layout === 'z' ? i : labs[i] })).sort(() => Math.random() - 0.5); // creation order gives nothing away
      S.posts = made.map(q => mk('post', q.p, { c: '#9bf6ff', label: q.label, on: false, ord: q.ord }));
      S.next = 0; S.hint = st.clue;
    } else if (st.type === 'collect') {
      S.items = [];
      for (let i = 0; i < st.n; i++) {
        const at = spot(here, 25, 120, S.items.map(m => m.p));
        S.items.push(mk('gem', at, { c: '#ff70a6', label: '' }));
        if (i % 2 === 0) spawnBot('gunner', [at[0] + 4, 0, at[2] + 4], { home: at.slice(), aggro: 18 });
      }
    } else if (st.type === 'plates') {
      const k = Math.min(3, np), c = spot(here, 6, 16); S.plates = [];
      for (let i = 0; i < k; i++) S.plates.push(mk('plate', spot(c, 4, 9, S.plates.map(m => m.p)), { c: '#06d6a0', r: 1.8, on: false }));
      S.heldFor = 0;
    } else if (st.type === 'hold') {
      S.rods = [];
      for (let i = 0; i < st.n; i++) S.rods.push(mk('rod', spot(here, 20, 70, S.rods.map(m => m.p)), { c: '#4dd8ff', r: 4, pct: 0, label: 'Lightning rod', keep: true }));
      S.spawnAt = now() + 6;
    } else if (st.type === 'build') {
      const c = spot(here, 8, 16), dx = CX - c[0], dz = CZ - c[2], l = Math.hypot(dx, dz) || 1;
      // a strip 9 m wide and 3 m deep, across the way toward the middle of the town
      S.zone = { c, ax: -dz / l, az: dx / l, w: 4.5, d: 1.5 };
      S.base = countZone(S.zone); S.need = st.n + 2 * np;
      S.m = mk('zone', c, { c: '#ef476f', w: 9, d: 3, yaw: Math.atan2(S.zone.ax, S.zone.az), label: 'Build here' });
    } else if (st.type === 'waves') {
      S.wave = 0; S.pauseUntil = now() + 3; S.queue = [];
      const a = Math.random() * Math.PI * 2; S.from = spot([here[0] + Math.cos(a) * 50, 0, here[2] + Math.sin(a) * 50], 0, 15);
    } else if (st.type === 'trail') {
      S.left = st.n; S.from = here; placeTrail(S);
      S.spawnAt = now() + 8;
    } else if (st.type === 'boss') {
      const b = st.boss, at = spot(here, 22, 34);
      const boss = spawnBot('boss', at, { aggro: 999, name: b.name, hpMul: b.hp / ROBOTS.boss.hp, fly: !!b.fly, boss: true });
      A.bossId = boss.id; S.addAt = now() + 6;
      S.hint = st.hint;
      broadcast({ t: 'alert', msg: `⚔️ ${b.name} appears!` });
    }
    if (st.hint && !S.hint) S.hint = st.hint;
    broadcast({ t: 'alert', msg: `📜 ${st.text}` });
    sendState(true);
  }

  function placeTrail(S) {
    const g = G(), A = g.adv, from = S.m ? S.m.p : S.from;
    if (S.m) A.markers = A.markers.filter(m => m !== S.m);
    S.m = mk('beacon', spot(from, 30, 45), { r: 5, c: '#ffd166', label: `${S.def.n - S.left + 1} / ${S.def.n}` });
  }

  function countZone(Z) {
    let n = 0;
    for (const b of G().blocks.values()) {
      const dx = b.x + 0.5 - Z.c[0], dz = b.z + 0.5 - Z.c[2];
      if (Math.abs(dx * Z.ax + dz * Z.az) <= Z.w && Math.abs(-dx * Z.az + dz * Z.ax) <= Z.d && b.y + 1 > G().world.heightAt(b.x + 0.5, b.z + 0.5) - 0.5) n++;
    }
    return n;
  }

  function stepDone(where) {
    const A = G().adv;
    A.check = where || A.check;
    broadcast({ t: 'alert', msg: `✔ ${A.C.steps[A.step].text}` });
    A.pauseUntil = now() + 2.5;
  }

  function chapterDone() {
    const g = G(), A = g.adv;
    if (A.done) return; A.done = true;
    for (const d of g.drones) if (!d.owner) d.hp = 0;
    g.drones = g.drones.filter(d => d.owner);
    const last = A.ch >= CHAPTERS.length - 1;
    g.nextChapter = last ? null : A.ch + 1;
    broadcast({ t: 'story', icon: A.C.icon, title: last ? 'The End' : `Chapter ${A.ch + 1} complete!`, lines: [A.C.outro, last ? 'You have finished every chapter of the adventure.' : `Next: Chapter ${A.ch + 2}, ${CHAPTERS[A.ch + 1].title}`], dur: 10 });
    ctx.endMatch('crew', last ? `${A.C.outro} You finished the whole adventure!` : `${A.C.outro} Next up: Chapter ${A.ch + 2}, ${CHAPTERS[A.ch + 1].title}.`);
  }

  function onDeath(p) {
    const g = G(), A = g?.adv; if (!A || A.done) return;
    A.lives--;
    if (A.lives < 0) { A.done = true; ctx.endMatch('robots', `Your party fell in Chapter ${A.ch + 1}, ${A.C.title}. Try it again!`); }
    else sendState(true);
  }

  function onDroneDown(d) {
    const A = G()?.adv; if (!A || !A.S) return;
    if (d.id === A.bossId) { A.bossId = null; stepDone(d.p); setTimeout(() => { if (G()?.adv === A && !A.done) nextStep(); }, 2500); A.S = null; }
  }

  // can the boss be hurt right now? (Javert hides behind his informers)
  function invulnerable(d) {
    const A = G()?.adv; if (!A || d.id !== A.bossId || !A.S?.def?.boss?.shieldAdds) return false;
    return G().drones.some(x => x.adv && !x.owner && x.add);
  }

  // ---------------- per-tick ----------------
  function update(dt) {
    const g = G(), A = g.adv; if (!A || A.done || g.over) return;
    const t = now(), S = A.S, al = alivePl(), np = Math.max(1, inMatch().length);
    if (S && !(A.pauseUntil > t)) {
      const near = (p, r) => al.some(q => hdist(q.pos, p) < r && Math.abs(q.pos[1] - p[1]) < 8);
      if (S.type === 'reach' && near(S.m.p, S.m.r)) { stepDone(S.m.p); nextStep(); }
      else if (S.type === 'free') {
        for (const c of S.cages) if (!c.done) {
          if (near(c.p, 3)) c.hold += dt; else c.hold = Math.max(0, c.hold - dt);
          if (c.hold > 1.5) { c.done = true; c.label = 'Freed!'; broadcast({ t: 'alert', msg: '🔓 A villager is free!' }); }
        }
        if (S.cages.every(c => c.done)) { stepDone(S.cages[S.cages.length - 1].p); nextStep(); }
      } else if (S.type === 'posts') {
        for (const m of S.posts) {
          const touching = near(m.p, 2.2);
          if (touching && !m.on && !m.cool) {
            if (m.ord === S.next) { m.on = true; S.next++; broadcast({ t: 'alert', msg: `✨ ${m.label || 'The post lights up'} (${S.next} / ${S.posts.length})` }); }
            else { // wrong post: they all go dark, and a couple of guards turn up
              for (const q of S.posts) { q.on = false; q.cool = true; }
              S.next = 0; broadcast({ t: 'alert', msg: '✖ Wrong order! The posts go dark.' });
              for (let i = 0; i < Math.min(2, np); i++) spawnBot('scout', spot(m.p, 12, 20), { aggro: 999 });
            }
          }
          if (!touching && !al.some(q => hdist(q.pos, m.p) < 3)) m.cool = false;
        }
        if (S.next >= S.posts.length) { stepDone(S.center); nextStep(); }
      } else if (S.type === 'collect') {
        for (const m of S.items) if (!m.done && near(m.p, 2.4)) { m.done = true; broadcast({ t: 'alert', msg: `💎 ${S.items.filter(x => x.done).length} / ${S.items.length}` }); }
        if (S.items.every(m => m.done)) { stepDone(null); nextStep(); }
      } else if (S.type === 'plates') {
        for (const m of S.plates) m.on = al.some(q => hdist(q.pos, m.p) < m.r && Math.abs(q.pos[1] - m.p[1]) < 3);
        // each person can only cover one stone
        const used = new Set(); let all = true;
        for (const m of S.plates) { const q = al.find(q => !used.has(q.id) && hdist(q.pos, m.p) < m.r && Math.abs(q.pos[1] - m.p[1]) < 3); if (q) used.add(q.id); else all = false; }
        S.heldFor = all ? S.heldFor + dt : 0;
        if (S.heldFor > 2) { stepDone(S.plates[0].p); nextStep(); }
      } else if (S.type === 'hold') {
        for (const m of S.rods) if (m.pct < 100 && near(m.p, m.r)) { m.pct = Math.min(100, m.pct + 100 / S.def.secs * dt); if (m.pct >= 100) broadcast({ t: 'alert', msg: '⚡ A lightning rod is charged!' }); }
        if (t > S.spawnAt) { S.spawnAt = t + Math.max(5, 11 - np); const r = S.rods.find(m => m.pct < 100) || S.rods[0]; spawnBot(Math.random() < 0.3 ? 'gunner' : 'scout', spot(r.p, 25, 35), { aggro: 999 }); }
        if (S.rods.every(m => m.pct >= 100)) { stepDone(S.rods[S.rods.length - 1].p); nextStep(); }
      } else if (S.type === 'build') {
        S.have = countZone(S.zone) - S.base;
        if (S.have >= S.need) { stepDone(S.zone.c); nextStep(); }
      } else if (S.type === 'waves') {
        const hostile = g.drones.filter(d => d.adv && !d.owner).length;
        if (!S.queue.length && !hostile && t > S.pauseUntil) {
          if (S.wave >= S.def.waves.length) { stepDone(null); nextStep(); }
          else {
            const list = S.def.waves[S.wave++], k = 0.6 + 0.4 * np;
            for (let r = 0; r < Math.round(list.length * k); r++) S.queue.push(list[r % list.length]);
            S.spawnAt = t; broadcast({ t: 'alert', msg: `🤖 Wave ${S.wave} / ${S.def.waves.length}!` });
          }
        }
        if (S.queue.length && t > S.spawnAt) { S.spawnAt = t + 1.1; spawnBot(S.queue.shift(), spot(S.from, 0, 8), { aggro: 999 }); if (!S.queue.length) S.pauseUntil = t + 4; }
      } else if (S.type === 'trail') {
        if (near(S.m.p, S.m.r)) {
          S.left--;
          if (S.left <= 0) { stepDone(S.m.p); nextStep(); }
          else { A.check = S.m.p; placeTrail(S); }
        } else if (t > S.spawnAt) { S.spawnAt = t + Math.max(7, 14 - 2 * np); spawnBot('scout', spot(S.m.p, 10, 20), { aggro: 999 }); }
      } else if (S.type === 'boss') {
        const boss = g.drones.find(d => d.id === A.bossId), b = S.def.boss;
        if (boss) {
          const adds = g.drones.filter(d => d.adv && d.add).length;
          if (t > S.addAt && adds < 3 + np) { S.addAt = t + b.every; for (let i = 0; i < 1 + Math.floor(np / 2); i++) spawnBot(b.adds, spot(boss.p, 4, 10), { aggro: 999, add: true }); }
          if (b.regen) { // the Creature heals unless someone is standing at a lightning rod
            const held = A.markers.some(m => m.k === 'rod' && al.some(q => hdist(q.pos, m.p) < m.r));
            boss.healing = !held;
            if (!held) boss.hp = Math.min(boss.max, boss.hp + boss.max * 0.015 * dt);
          }
          if (b.shieldAdds) boss.shielded = invulnerable(boss);
        }
      }
    }
    updateBots(dt);
    if (t > A.stateAt) sendState(false);
  }

  // robots in adventure mode: guards wait at home until someone comes close; everything else hunts the nearest player
  function updateBots(dt) {
    const g = G(), A = g.adv, t = now(), al = alivePl();
    for (const d of [...g.drones]) {
      if (!d.adv || d.owner || d.heldBy || d.vel) continue;
      const T = ROBOTS[d.type], fly = d.fly || T.fly;
      let tgt = null, bd = d.aggro ?? T.aggro;
      for (const p of al) { if (p.invisUntil > t && !(p.revealUntil > t)) continue; const dd = hdist(p.pos, d.p); if (dd < bd) { bd = dd; tgt = p; } }
      let tp = tgt ? tgt.pos : d.home;
      if (!tp) continue;
      const dx = tp[0] - d.p[0], dz = tp[2] - d.p[2], dist = Math.hypot(dx, dz) || 1;
      const stop = tgt ? (T.range > 6 ? T.range * 0.6 : T.range * 0.7) : 2;
      const spd = T.speed * (d.slowUntil > t ? 0.5 : 1) * (d.boss ? 1 + 0.08 * A.ch : 1);
      if (dist > stop) { d.p[0] += dx / dist * spd * dt; d.p[2] += dz / dist * spd * dt; d.yaw = Math.atan2(-dx, -dz); }
      const ground = g.world.heightAt(d.p[0], d.p[2]);
      d.p[1] = fly ? d.p[1] + ((Math.max(ground + 3, tgt ? tgt.pos[1] + (d.boss ? 5 : 1.5) : ground + 5) - d.p[1]) * Math.min(1, 2 * dt)) : ground;
      if (T.bomb) {
        if (tgt && bd < 2.5 + T.size) { g.drones = g.drones.filter(x => x !== d); blast(d.p[0], d.p[1] + 1, d.p[2], 'tank', null); broadcast({ t: 'droneDown', id: d.id, p: d.p }); }
        continue;
      }
      if (t < d.zap || !tgt) continue;
      if (Math.hypot(tgt.pos[0] - d.p[0], tgt.pos[1] - d.p[1], tgt.pos[2] - d.p[2]) < T.range + 1) {
        d.zap = t + T.rate; damage(tgt, T.dmg * (1 + 0.1 * A.ch), null, 'drone'); broadcast({ t: 'zap', d: d.id, p: tgt.id });
      }
    }
  }

  function sendState(force) {
    const g = G(), A = g.adv, S = A.S, t = now();
    A.stateAt = t + 0.5;
    const st = A.step < A.C.steps.length ? A.C.steps[A.step] : null;
    let prog = '';
    if (S?.type === 'free') prog = `${S.cages.filter(c => c.done).length} / ${S.cages.length}`;
    if (S?.type === 'posts') prog = `${S.next} / ${S.posts.length}`;
    if (S?.type === 'collect') prog = `${S.items.filter(m => m.done).length} / ${S.items.length}`;
    if (S?.type === 'plates') prog = `${S.plates.filter(m => m.on).length} / ${S.plates.length} stones`;
    if (S?.type === 'hold') prog = S.rods.map(m => `${Math.round(m.pct)}%`).join(' · ');
    if (S?.type === 'build') prog = `${Math.max(0, S.have || 0)} / ${S.need} blocks`;
    if (S?.type === 'waves') prog = `wave ${S.wave} / ${S.def.waves.length}`;
    if (S?.type === 'trail') prog = `${S.def.n - S.left + 1} / ${S.def.n}`;
    const boss = A.bossId && g.drones.find(d => d.id === A.bossId);
    broadcast({
      t: 'adv', ch: A.ch, icon: A.C.icon, title: A.C.title, step: A.step, steps: A.C.steps.length, text: st ? st.text : '', prog, hint: S?.hint || '', lives: A.lives,
      boss: boss ? { name: boss.name, hp: Math.max(0, Math.round(boss.hp)), max: Math.round(boss.max), shield: !!boss.shielded, healing: !!boss.healing } : null,
      markers: A.markers.filter(m => !m.done || m.k === 'cage').map(m => ({ id: m.id, k: m.k, p: m.p, c: m.c, r: m.r, w: m.w, d: m.d, yaw: m.yaw, label: m.label, on: !!m.on, done: !!m.done, pct: m.pct })),
    });
  }

  return { start, update, onDeath, onDroneDown, invulnerable, spawnPos, sendState, CHAPTERS };
}
