// Input: virtual joystick + drag-look + buttons on touch devices; WASD + mouse on desktop.
export class Controls {
  constructor(root, canvas) {
    this.root = root; this.canvas = canvas;
    this.move = { x: 0, y: 0 };
    this.lookDX = 0; this.lookDY = 0;
    this.fire = false;
    this.edges = new Set(); // one-shot actions: jump, grapple, rocket, ability, use
    this.held = new Set();
    this.enabled = true;
    this.touch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
    this.sens = +(localStorage.getItem('sens') || 1);
    this.keys = new Set();
    this.joy = { id: null, ox: 0, oy: 0, t0: 0, moved: 0 };
    this.look = { id: null, x: 0, y: 0, mode: 'look' };
    this.fireTouch = { id: null, x: 0, y: 0 };
    this.setupTouch();
    this.setupDesktop();
  }
  take(name) { const h = this.edges.has(name); this.edges.delete(name); return h; }
  consumeLook() {
    const t = performance.now(), dt = Math.min(0.1, (t - (this.lookT || t)) / 1000); this.lookT = t;
    if (this.edgeX && this.enabled) this.lookDX += this.edgeX * 2.2 * dt * this.sens; // edge turning (~2 rad/s)
    const r = [this.lookDX, this.lookDY]; this.lookDX = this.lookDY = 0; return r;
  }

  // Touch scheme (plus a hold-to-fire button on the right edge):
  //  LEFT side  : move stick. Released quickly: tap = fire the left weapon slot, swipe left = switch it.
  //  RIGHT side : look stick (moves the camera immediately). Released quickly: tap = fire the right
  //               weapon slot, swipe up = jump, right = secondary / use, left = switch weapon, down = ability.
  //               A recognized gesture undoes the look movement it caused.
  setupTouch() {
    const base = document.getElementById('joyBase'), knob = document.getElementById('joyKnob');
    const TAP_PX = 14, SWIPE_PX = 34, LOOK = 0.0105; // right-stick look speed (radians per pixel)
    this.gestMs = 260; // a touch released within this time counts as a tap or swipe
    const flash = txt => { const h = document.getElementById('gestFlash'); if (!h) return; h.textContent = txt; h.classList.remove('on'); void h.offsetWidth; h.classList.add('on'); };
    const NAMES = { jump: '⤒ jump', sec: '➡', ability: '⬇ ✨' };
    // fire button (right side): hold to keep shooting
    const fb = document.getElementById('fireBtn');
    if (fb) {
      fb.addEventListener('touchstart', e => {
        e.preventDefault(); e.stopPropagation();
        if (!this.enabled || this.fireTouch.id !== null) return;
        this.fireTouch.id = e.changedTouches[0].identifier; this.fire = true; fb.classList.add('on');
      }, { passive: false });
      this.releaseFire = () => { this.fireTouch.id = null; this.fire = false; fb.classList.remove('on'); };
    }
    const area = document.getElementById('touchArea');
    area.addEventListener('touchstart', e => {
      e.preventDefault();
      if (!this.enabled) return;
      const now = performance.now();
      for (const t of e.changedTouches) {
        if (t.clientX < innerWidth * 0.45) {
          if (this.joy.id !== null) continue;
          this.joy = { id: t.identifier, ox: t.clientX, oy: t.clientY, t0: now, moved: 0 };
          base.style.display = 'block'; base.style.left = t.clientX + 'px'; base.style.top = t.clientY + 'px';
          knob.style.transform = 'translate(-50%,-50%)';
        } else if (this.look.id === null) {
          this.look = { id: t.identifier, x: t.clientX, y: t.clientY, ox: t.clientX, oy: t.clientY, t0: now, ax: 0, ay: 0 };
        }
      }
    }, { passive: false });
    const onMove = e => {
      for (const t of e.changedTouches) {
        if (t.identifier === this.joy.id) {
          let dx = t.clientX - this.joy.ox, dy = t.clientY - this.joy.oy;
          const R = 55, l = Math.hypot(dx, dy);
          this.joy.moved = Math.max(this.joy.moved, l);
          if (l > R) { dx *= R / l; dy *= R / l; }
          this.move.x = dx / R; this.move.y = -dy / R;
          knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
        } else if (t.identifier === this.look.id) {
          const L = this.look;
          const ddx = (t.clientX - L.x) * LOOK * this.sens, ddy = (t.clientY - L.y) * LOOK * this.sens;
          L.x = t.clientX; L.y = t.clientY;
          this.lookDX += ddx; this.lookDY += ddy; L.ax += ddx; L.ay += ddy;
        }
      }
    };
    const onEnd = e => {
      const now = performance.now();
      for (const t of e.changedTouches) {
        if (t.identifier === this.fireTouch.id) this.releaseFire?.();
        if (t.identifier === this.joy.id) {
          const J = this.joy, quick = e.type === 'touchend' && now - J.t0 < this.gestMs;
          const d = Math.hypot(t.clientX - J.ox, t.clientY - J.oy);
          if (quick && J.moved < TAP_PX) this.edges.add('tapL');
          else if (quick && d > SWIPE_PX && -(t.clientX - J.ox) > Math.abs(t.clientY - J.oy)) this.edges.add('swapL');
          this.joy.id = null; this.move.x = this.move.y = 0; base.style.display = 'none';
        }
        if (t.identifier === this.look.id) {
          const L = this.look, quick = e.type === 'touchend' && now - L.t0 < this.gestMs;
          const tx = t.clientX - L.ox, ty = t.clientY - L.oy, d = Math.hypot(tx, ty);
          if (quick && d < TAP_PX) { this.edges.add('tapR'); this.lookDX -= L.ax; this.lookDY -= L.ay; }
          else if (quick && d > SWIPE_PX) {
            const g = Math.abs(ty) > Math.abs(tx) ? (ty < 0 ? 'jump' : 'ability') : (tx < 0 ? 'swapR' : 'sec');
            this.edges.add(g); if (NAMES[g]) flash(NAMES[g]);
            this.lookDX -= L.ax; this.lookDY -= L.ay; // a gesture shouldn't turn the camera
          }
          this.look.id = null;
        }
      }
    };
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onEnd);
    document.addEventListener('touchcancel', onEnd);
  }

  // Motion: the gyroscope turns the camera as you turn/tilt the phone; a hard shake fires the ability.
  setupMotion(lookOn, shakeOn) {
    if (this.motionSet) return; this.motionSet = true;
    let last = 0, peaks = [], shakeAt = 0, prevO = null;
    const S = this.motionStats = { motion: 0, rot: 0, acc: 0, orient: 0 };
    // Which way the screen is turned. Some browsers (Brave) report 0 even in landscape, so when the
    // screen is wider than tall, work out landscape-left vs -right from gravity instead.
    const iOS = /iPhone|iPad|iPod/i.test(navigator.userAgent);
    this.screenAngle = () => {
      let a = +(screen.orientation?.angle ?? window.orientation ?? 0) || 0;
      a = ((a % 360) + 360) % 360;
      if ((a === 0 || a === 180) && innerWidth > innerHeight) a = this.gravAngle ?? 90;
      return a;
    };
    let up = null; // world-up direction in screen coordinates (from gravity), when known
    const look = (bx, gy, bz = 0) => { // rotation (radians) about the device's x / y / z axes since last time
      const a = (this.screenAngle() * Math.PI) / 180;
      const sx = bx * Math.cos(a) - gy * Math.sin(a); // about the screen's horizontal axis (pitch)
      const sy = bx * Math.sin(a) + gy * Math.cos(a); // about the screen's vertical axis
      let yaw = sy;
      if (up) { // "player space": left/right follows the turn around world-up, however the phone is held,
        // but a pure wrist twist (about the screen's own vertical axis) still gets full speed
        const world = sy * up[1] + bz * up[2];
        yaw = Math.sign(world) * Math.min(Math.abs(world) * 1.41, Math.hypot(sy, bz));
      }
      // sensitive: a small wrist twist turns you a fair way (2.5x for left/right, 2x for up/down)
      this.lookDX -= yaw * 2.5 * this.sens; this.lookDY -= sx * 2 * this.sens;
    };
    // fallback for phones that report tilt angles but no gyro rates
    addEventListener('deviceorientation', e => {
      if (e.beta == null) return;
      S.orient++;
      const o = [e.beta, e.gamma];
      if (prevO && !S.rot && this.enabled && lookOn()) {
        const wrap = d => ((d + 540) % 360) - 180, D = Math.PI / 180;
        const db = wrap(o[0] - prevO[0]) * D, dg = wrap(o[1] - prevO[1]) * D;
        if (Math.abs(db) < 0.3 && Math.abs(dg) < 0.3 && (Math.abs(db) > 0.0015 || Math.abs(dg) > 0.0015)) look(db, dg);
      }
      prevO = o;
    });
    addEventListener('devicemotion', e => {
      const now = performance.now(), dt = last ? Math.min(0.1, (now - last) / 1000) : 0; last = now;
      S.motion++; if (e.rotationRate && e.rotationRate.beta != null) S.rot++; if (e.acceleration && e.acceleration.x != null) S.acc++;
      const G = e.accelerationIncludingGravity; // Android reports this pointing UP (iOS the other way)
      if (G && G.x != null && Math.abs(G.x) > 5 && Math.abs(G.x) > Math.abs(G.y)) this.gravAngle = (G.x > 0) !== iOS ? 90 : 270;
      if (!this.enabled) return;
      const r = e.rotationRate && e.rotationRate.beta != null ? e.rotationRate : null;
      if (r && dt && lookOn()) {
        const D = Math.PI / 180, dz = v => Math.abs(v) < 0.03 ? 0 : v; // ignore sensor drift
        // Chrome/Brave on Android give rotationRate as alpha = about x, beta = about y, gamma = about z
        // (not the spec's order, which iPhones follow: alpha = z, beta = x, gamma = y). Worked out on a real phone.
        const rx = iOS ? r.beta : r.alpha, ry = iOS ? r.gamma : r.beta, rz = iOS ? r.alpha : r.gamma;
        const G = e.accelerationIncludingGravity;
        if (G && G.x != null) { // gravity reading points up on Android, down on iOS
          const a = (this.screenAngle() * Math.PI) / 180, k = (iOS ? -1 : 1) / (Math.hypot(G.x, G.y, G.z) || 1);
          up = [(G.x * Math.cos(a) - G.y * Math.sin(a)) * k, (G.x * Math.sin(a) + G.y * Math.cos(a)) * k, G.z * k];
        }
        look(dz((rx || 0) * D) * dt, dz((ry || 0) * D) * dt, dz((rz || 0) * D) * dt);
      }
      let acc = e.acceleration && e.acceleration.x != null ? e.acceleration : null;
      if (!acc && e.accelerationIncludingGravity?.x != null) { // no gravity-free reading: subtract ~1g crudely
        const g = e.accelerationIncludingGravity, m = Math.hypot(g.x, g.y, g.z);
        acc = { x: Math.max(0, m - 9.8), y: 0, z: 0 };
      }
      if (acc && shakeOn()) {
        const m = Math.hypot(acc.x || 0, acc.y || 0, acc.z || 0);
        if (m > 17 && (!peaks.length || now - peaks[peaks.length - 1] > 90)) peaks.push(now);
        peaks = peaks.filter(t => now - t < 600);
        if (peaks.length >= 2 && now > shakeAt) { shakeAt = now + 1500; peaks = []; this.edges.add('ability'); this.onShake?.(); }
      }
    });
  }

  reset() {
    this.move.x = this.move.y = 0; this.fire = false; this.joy.id = null; this.look.id = null; this.fireTouch.id = null;
    this.edges.clear(); this.held.clear();
    const b = document.getElementById('joyBase'); if (b) b.style.display = 'none';
  }

  setupDesktop() {
    const map = { Space: 'jump', KeyE: 'sec', KeyR: 'rocket', KeyG: 'grenade', KeyB: 'block', KeyQ: 'ability', ShiftLeft: 'ability', KeyF: 'use', KeyX: 'swapR', KeyT: 'agmode' };
    addEventListener('keydown', e => {
      if (e.target.tagName === 'INPUT') return;
      if (this.enabled && e.code !== 'Escape' && document.pointerLockElement !== this.canvas) this.canvas.requestPointerLock?.(); // any key grabs the mouse (browsers need a key or click for this)
      if (!this.keys.has(e.code) && map[e.code] && this.enabled) { this.edges.add(map[e.code]); this.held.add(map[e.code]); }
      if (!this.keys.has(e.code) && e.code === 'KeyC' && this.enabled) {
        const k = this.keys; this.edges.add(k.has('KeyS') ? 'backflip' : k.has('KeyA') ? 'rollL' : k.has('KeyD') ? 'rollR' : 'rollF');
      }
      this.keys.add(e.code);
      if (e.code === 'Space') e.preventDefault();
      this.updateKeys();
    });
    addEventListener('keyup', e => { this.keys.delete(e.code); if (map[e.code]) this.held.delete(map[e.code]); this.updateKeys(); });
    // the touch layer covers the canvas, so listen on both (touch input never produces these mouse events: touchstart is preventDefault'ed)
    const onDown = e => {
      if (!this.enabled) return;
      if (document.pointerLockElement !== this.canvas) { this.canvas.requestPointerLock?.(); return; }
      if (e.button === 0) this.fire = true;
      if (e.button === 2) { this.edges.add('sec'); this.held.add('sec'); }
      if (e.button === 1) this.edges.add('rocket');
    };
    this.canvas.addEventListener('mousedown', onDown);
    // show "click to look around" while a mouse is present but not captured
    const hint = document.getElementById('lockHint');
    this.updateLockHint = () => hint?.classList.toggle('hidden', !this.enabled || document.pointerLockElement === this.canvas || !matchMedia('(any-pointer: fine)').matches);
    document.addEventListener('pointerlockchange', this.updateLockHint);
    setInterval(this.updateLockHint, 500);
    document.getElementById('touchArea')?.addEventListener('mousedown', onDown);
    addEventListener('mouseup', e => { if (e.button === 0) this.fire = false; if (e.button === 2) this.held.delete('sec'); });
    addEventListener('contextmenu', e => e.preventDefault());
    addEventListener('wheel', e => { // scroll wheel cycles what left-click fires
      if (!this.enabled || e.target.closest?.('.panel, .overlay, #shop')) return;
      const t = performance.now(); if (t - (this.wheelT || 0) < 150) return; this.wheelT = t;
      this.edges.add('swapR');
    }, { passive: true });
    addEventListener('mousemove', e => {
      if (!this.enabled || e.sourceCapabilities?.firesTouchEvents) return;
      if (document.pointerLockElement !== this.canvas && e.target.closest?.('button, #topBtns, .panel, input, select')) { this.edgeX = 0; return; } // aiming at a button: leave the view alone
      this.lookDX += e.movementX * 0.0022 * this.sens; this.lookDY += e.movementY * 0.0022 * this.sens;
      // not captured yet: the cursor stops at the screen edge, so holding it near the edge keeps turning
      this.edgeX = document.pointerLockElement === this.canvas ? 0 : e.clientX < innerWidth * 0.04 ? -1 : e.clientX > innerWidth * 0.96 ? 1 : 0;
    });
    document.addEventListener('mouseleave', () => { this.edgeX = 0; });
    document.addEventListener('pointerlockchange', () => { this.edgeX = 0; });
  }
  updateKeys() {
    if (this.joy.id !== null) return;
    const k = this.keys;
    this.move.x = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    this.move.y = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
  }
}
