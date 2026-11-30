// Input: one state object filled from keyboard + mouse or touch.
//
//   action      keyboard / mouse        touch
//   move        W A S D                 the joystick, bottom left (only a touch that starts on it)
//   look        mouse                   any other drag
//   interact    E                       hand button
//   aim         right mouse: hold, or   aim button (toggle)
//               click once (toggle); Q
//   throw       left mouse or Space     throw button
//               (while aiming)
// (a click-to-aim toggle and keys, so a touchpad, which cannot hold one button and click another, can aim and throw)
//   run         Shift                   the stick pushed further out than 80 % (gradually: see poll)
//   (walking is the default speed; a stick partly out walks slower)
//   restart     R
//
// poll() returns { mx, my (-1..1, my = forward), lookX, lookY (radians this frame), sprint, run (0..1, touch),
// walk, aim, interact, throw, restart (true on the frame they were pressed), device }.
export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.look = { x: 0, y: 0 };
    this.btn = { aim: false };
    this.aimLatch = false; // aiming switched on by a quick right click or Q (stays on until the next one, or a throw)
    this.press = { interact: false, throw: false, restart: false };
    this.device = matchMedia('(pointer: coarse)').matches ? 'touch' : 'kbm';
    this.locked = false;
    this.sens = 0.0023;
    this.touch = { move: null, look: null, mx: 0, my: 0, sx: 0, sy: 0, aim: false };
    this.script = null; // autopilot: overrides everything when set (see main.js ?demo)

    addEventListener('keydown', (e) => {
      if (e.repeat || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) return;
      this.keys.add(e.code); this.device = 'kbm';
      if (e.code === 'KeyE' || e.code === 'KeyF') this.press.interact = true;
      if (e.code === 'KeyR') this.press.restart = true;
      if (e.code === 'KeyQ') this.aimLatch = !this.aimLatch;
      if (e.code === 'Space' && (this.btn.aim || this.aimLatch)) this.press.throw = true;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'AltLeft'].includes(e.code)) e.preventDefault();
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => { this.keys.clear(); this.btn.aim = false; this.aimLatch = false; });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('mousedown', (e) => {
      this.device = 'kbm';
      if (e.button === 2) { this.btn.aim = true; this.aimDown = performance.now(); this.wasLatched = this.aimLatch; }
      if (e.button === 0) { if (this.btn.aim || this.aimLatch) this.press.throw = true; else if (!this.locked) canvas.requestPointerLock?.(); this.drag = true; }
    });
    // right button: held longer than 0.25 s it aims while held (as before); a quick click switches aiming on, and off
    addEventListener('mouseup', (e) => {
      if (e.button === 2) { this.btn.aim = false; this.aimLatch = performance.now() - (this.aimDown ?? 0) < 250 ? !this.wasLatched : false; }
      if (e.button === 0) this.drag = false;
    });
    addEventListener('mousemove', (e) => {
      if (this.locked || this.drag) { this.look.x += e.movementX * this.sens; this.look.y += e.movementY * this.sens; }
    });
    document.addEventListener('pointerlockchange', () => { this.locked = document.pointerLockElement === canvas; });

    // touch: the joystick is fixed at the bottom left (stickBase). Only a touch that STARTS on it moves the
    // character (it is pushed from its centre); every other drag, anywhere on the screen, turns the camera.
    const T = this.touch;
    const push = (t) => {
      const b = this.stickBase(), dx = (t.clientX - b.x) / b.r, dy = (t.clientY - b.y) / b.r, l = Math.hypot(dx, dy), k = l > 1 ? 1 / l : 1;
      T.mx = dx * k; T.my = -dy * k;
      this.onStick?.(b.x, b.y, T.mx, T.my);
    };
    canvas.addEventListener('touchstart', (e) => {
      this.device = 'touch';
      for (const t of e.changedTouches) {
        const b = this.stickBase();
        if (!T.move && Math.hypot(t.clientX - b.x, t.clientY - b.y) < b.r * 1.35) { T.move = { id: t.identifier }; push(t); }
        else if (!T.look) T.look = { id: t.identifier, x: t.clientX, y: t.clientY };
      }
      e.preventDefault();
    }, { passive: false });
    canvas.addEventListener('touchmove', (e) => {
      for (const t of e.changedTouches) {
        if (T.move && t.identifier === T.move.id) push(t);
        else if (T.look && t.identifier === T.look.id) {
          this.look.x += (t.clientX - T.look.x) * 0.006; this.look.y += (t.clientY - T.look.y) * 0.006;
          T.look.x = t.clientX; T.look.y = t.clientY;
        }
      }
      e.preventDefault();
    }, { passive: false });
    const end = (e) => {
      for (const t of e.changedTouches) {
        if (T.move && t.identifier === T.move.id) { T.move = null; T.mx = T.my = 0; this.onStick?.(0, 0, 0, 0, true); }
        if (T.look && t.identifier === T.look.id) T.look = null;
      }
    };
    canvas.addEventListener('touchend', end);
    canvas.addEventListener('touchcancel', end);
  }

  // where the joystick is: its centre (px) and how far the knob can go (r), at the bottom left above the safe area.
  // (a touch within 1.35 r of the centre takes hold of it)
  stickBase() { return { x: 96, y: innerHeight - 104, r: 60 }; }

  poll(dt) {
    const out = { mx: 0, my: 0, lookX: this.look.x, lookY: this.look.y, sprint: false, run: 0, walk: false, aim: this.btn.aim || this.aimLatch || this.touch.aim,
      interact: this.press.interact, throw: this.press.throw, restart: this.press.restart, device: this.device };
    this.look.x = this.look.y = 0;
    this.press.interact = this.press.throw = this.press.restart = false;
    if (this.script) return Object.assign(out, { device: this.device }, { mx: 0, my: 0, lookX: 0, lookY: 0, aim: false, interact: false, throw: false }, this.script(dt));
    const k = this.keys;
    out.mx = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    out.my = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    out.sprint = k.has('ShiftLeft') || k.has('ShiftRight');
    // touch stick: smoothed (a thumb's flick is not a jump in speed or direction), and it does not SWITCH to
    // running: up to 80 % out is walking speed, the rest blends up to running (out.run, 0..1)
    const T = this.touch;
    if (T.move) {
      const k = Math.min(1, dt * 9);
      T.sx += (T.mx - T.sx) * k; T.sy += (T.my - T.sy) * k;
      const sl = Math.hypot(T.sx, T.sy), w = Math.min(1, sl / 0.8);
      if (sl > 1e-4) { out.mx = (T.sx / sl) * w; out.my = (T.sy / sl) * w; }
      out.run = Math.max(0, Math.min(1, (sl - 0.82) / 0.18));
    } else T.sx = T.sy = 0;
    const l = Math.hypot(out.mx, out.my);
    if (l > 1) { out.mx /= l; out.my /= l; }
    return out;
  }
}
