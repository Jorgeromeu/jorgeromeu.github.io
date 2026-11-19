// The Stanford bunny lives on the floor (bottom) of every page.
//
// Body:  simple physics (gravity, bounces, friction, window edges). You can grab it
//        (it dangles and jiggles), then drop or throw it.
// Brain: a hidden "trust" value, saved in localStorage so it remembers you.
//        Rough handling makes it scared, carrots (press K) make it friendly.
//          scared   -> hides in a corner and keeps still. Only a mouse that comes close-ish
//                      matters: it starts to shiver (harder the closer you get), and if you
//                      get too close it bolts for the other corner (leaping past you if cornered)
//          neutral  -> hops away when you get close
//          friendly -> lets you near, comes to sit next to a still cursor,
//                      purrs when you stroke it with the cursor
//          playful  -> (high trust + energy) plays with the cursor: follows it,
//                      pounces on it, leapfrogs over it, enjoys gentle tosses, fetches thrown
//                      carrots, does binkies (twisting happy leaps) and the occasional zoomies
//        A friendly bunny also nudges a cursor that sits still next to it.
//        Only *rough* handling costs trust, and the more it trusts you the more it tolerates.
//        Play uses energy; a tired bunny wants rest (and throwing it then is rough).
//        It also falls asleep when left alone, and eats carrots you drop.
//
// Interactions are counted as GoatCounter events (bunny-grab, bunny-carrot, ...), at most once
// each per page view, so the dashboard shows how many visits did each thing.
// On localhost nothing is counted, and ?debug opens a debug panel (see the bottom of this file).
//
// The sprite (assets/bunny.png) is a pre-rendered clay render of the real mesh; dark mode darkens it in CSS.
(() => {
  const dev = location.protocol === "file:" || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  const tracked = new Set();
  function track(name, title) {
    if (dev || tracked.has(name)) return;
    tracked.add(name);
    try { window.goatcounter?.count?.({ path: name, title, event: true }); } catch {}
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const W = 35;                              // sprite width in px
  const G = 2400;                            // gravity, px/s^2
  const BOUNCE = 0.3;                        // vertical restitution on landing
  const WALL = 0.5;                          // restitution off the window edges
  const FRICTION = 10;                       // ground friction (1/s)
  const SLEEP_AFTER = 25000;                 // ms alone before it dozes off
  const MAX_JUMP = 420;                      // highest it can jump (px above the floor)
  const WONT_TRY = 550;                      // cursor higher than this: it doesn't even try

  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const touch = matchMedia("(pointer: coarse)").matches;

  // ------------------------------------------------------------------ elements
  const hare = document.createElement("div");
  hare.className = "hare";
  hare.style.width = W + "px";
  hare.innerHTML = `
    <div class="hare-shadow"></div>
    <div class="hare-zzz" aria-hidden="true">z</div>
    <div class="hare-hint" aria-hidden="true"></div>
    <div class="hare-body">
      <div class="hare-sprite"><img src="/assets/bunny.png" alt="" draggable="false"></div>
    </div>`;
  document.body.append(hare);
  const body = hare.querySelector(".hare-body"), shadow = hare.querySelector(".hare-shadow");
  const zzz = hare.querySelector(".hare-zzz"), hint = hare.querySelector(".hare-hint");

  // ------------------------------------------------------------------ memory
  let saved = null, mind = { trust: 0, hinted: false };
  try { saved = JSON.parse(sessionStorage.getItem("bunny")); } catch {}
  try { Object.assign(mind, JSON.parse(localStorage.getItem("bunny-mind")) || {}); } catch {}
  const remember = () => { try { localStorage.setItem("bunny-mind", JSON.stringify(mind)); } catch {} };
  function trust(delta) {
    mind.trust = clamp(mind.trust + delta, -1, 1);
    remember();
  }
  const mood = () => (mind.trust < -0.35 ? "scared" : mind.trust > 0.35 ? "friendly" : "neutral");
  const terrified = () => mind.trust < -0.75;                      // past this it's barely catchable
  const tolerance = () => 1 + Math.max(0, mind.trust) * 0.4;      // how much rough play it puts up with
  let energy = 1, lastPlay = 0;                                     // play tires it out, rest refills
  const tired = () => energy < 0.2;
  const playful = () => mind.trust > 0.6 && energy > 0.25;
  function tire(a) { energy = Math.max(0, energy - a); lastPlay = performance.now(); }
  setInterval(() => { if (performance.now() - lastPlay > 3000) energy = Math.min(1, energy + 0.05); }, 1000);

  // ------------------------------------------------------------------ body state
  const width = () => document.documentElement.clientWidth;
  const lo = () => 8, hi = () => width() - W - 8;
  const clampX = (v) => clamp(v, lo(), hi());
  const floor = () => hare.getBoundingClientRect().bottom;   // the page floor, in viewport px
  // moving `dir` (+1 right, -1 left) would run it into the window edge
  // (within a hop of it: hopping that way would just bump into the wall)
  const cornered = (dir) => (dir > 0 && x > hi() - 120) || (dir < 0 && x < lo() + 120);
  // horizontal speed for a jump of take-off speed `up`, cut down so it lands inside the window
  // (it never jumps into a wall: near one, the jump just gets shorter)
  function fitVx(v, up) {
    const T = (2 * up) / G;
    return v > 0 ? Math.min(v, Math.max(0, (hi() - x) / T)) : Math.max(v, Math.min(0, (lo() - x) / T));
  }
  let x = saved?.x ?? width() * 0.75;        // left edge, px
  let y = 0;                                 // height offset, <= 0 means above the floor
  let vx = 0, vy = 0;                        // px/s (vy > 0 is downward)
  let facing = saved?.facing ?? -1;          // sprite faces left
  let squash = 1;
  let held = false, swing = 0, swingV = 0;   // dangling angle (rad) while held
  let running = false, lastT = 0, cooldownUntil = 0, scurry = 0, comeBack = false;
  let playCooldown = 0, crouching = false;
  let spin = 0, spinV = 0, tumbling = false;   // rotation (rad) while flying after a throw
  let sprintTarget = null;                    // x it is sprinting to (null = not sprinting)
  let hideSide = 0;                          // scared: -1 = hides in the left corner, +1 = right corner
  let tuck = 0;                              // hiding: how hard it's shrinking into the corner (0..1)
  let binkyT = 0, binkyDur = 0, binkyKind = "back";   // binky: an excited leap (flip, twist, double hop)
  let zoomies = 0, zoomed = false;            // zoomies: laps left
  let fetches = 0, fetchTo = 0, nudgeAt = 0;
  const SPRINT_MAX = 950, SPRINT_ACCEL = 2800;  // px/s, px/s^2
  // A panicked bolt instead builds speed push-off by push-off: each stride adds a kick, so the
  // bounds get visibly longer over the first second (top speed, kick per stride in px/s).
  const panicRun = () => (terrified() ? [1400, 220] : mood() === "scared" ? [1150, 180] : null);
  let asleep = false, lastBother = performance.now();
  const save = () => { try { sessionStorage.setItem("bunny", JSON.stringify({ x, facing })); } catch {} };
  const onGround = () => y >= 0 && vy === 0;
  const midX = () => x + W / 2;

  let lean = 0;                               // sprinting: leans forward (head down) the faster it goes
  function render() {
    hare.style.transform = `translateX(${x + tuck * 10 * hideSide}px)`;   // tucked: back pressed into the corner
    const stretch = !held && y < 0 ? 1 + Math.min(0.08, Math.abs(vy) / 9000) : 1;
    body.classList.toggle("held", held);
    body.style.transform = held
      ? `translateY(${y}px) scaleX(${-facing}) rotate(${swing * -facing}rad)`
      : `translateY(${y}px) scaleX(${-facing}) rotate(${spin * -facing + lean}rad) scaleY(${squash * stretch})`;
    body.classList.toggle("tumbling", tumbling || binkyT > 0);
    if (carrot?.carried) {                   // carrying a carrot in its mouth
      const mx = facing < 0 ? x - 9 : x + W - 9;
      carrot.x = mx;
      carrot.el.style.transform = `translate(${mx}px, ${y - 7}px) rotate(${facing < 0 ? 25 : -65}deg)`;
    }
    const k = 1 / (1 + Math.abs(y) / 12);    // shadow shrinks/fades with height
    shadow.style.transform = `translateX(-50%) scale(${k})`;
    shadow.style.opacity = 0.2 + 0.8 * k;
  }

  // ------------------------------------------------------------------ physics
  function tick(now) {
    const dt = Math.max(0, Math.min(0.033, (now - lastT) / 1000));   // rAF time can precede lastT
    lastT = now;

    if (held) {
      // dangling: an underdamped spring pulled by the hand's sideways motion,
      // plus a little constant wiggle (Google Maps pegman style). Scared bunnies flail more.
      const target = clamp(-hand.vx / 1400, -0.7, 0.7);
      const flail = terrified() ? 0.05 : mood() === "scared" || tired() ? 0.012 : mood() === "friendly" ? 0.001 : 0.004;
      swingV += ((target - swing) * 160 - swingV * 7) * dt;
      swing += swingV * dt + Math.sin(now / 90) * flail;
      hand.vx *= Math.exp(-6 * dt);
    } else {
      if (y < 0 || vy !== 0) {                                // in the air
        vy += G * dt;
        y += vy * dt;
        if (binkyT) {                                         // binky: flip or twist, eased
          const pr = Math.min(1, Math.max(0, (now - binkyT) / binkyDur));
          const e = 0.5 - 0.5 * Math.cos(Math.PI * pr);
          spin = binkyKind === "back" ? e * 2 * Math.PI
               : binkyKind === "front" ? -e * 2 * Math.PI
               : Math.sin(pr * Math.PI) * 0.9;                // twist
        }
        if (tumbling) {
          spin += spinV * dt;                                 // frantic spinning...
          const upright = Math.round(spin / (2 * Math.PI)) * 2 * Math.PI;
          // ...but it rights itself in the last ~0.15 s before hitting the floor, so it lands on its feet
          const timeLeft = vy > 0 ? -y / vy : Infinity;
          const closeness = Math.max(0, 1 - timeLeft / 0.15);
          spin += (upright - spin) * Math.min(1, Math.sqrt(closeness) * dt * 45);
        }
        if (y >= 0) {                                         // touch down
          y = 0;
          binkyT = 0;
          spin = Math.round(spin / (2 * Math.PI)) * 2 * Math.PI;   // upright on contact
          squash = 1 - Math.min(0.3, vy / 3500);
          if (tumbling) {                                     // thrown: proper bounces
            vy = vy > 160 ? -vy * 0.5 : 0;
            spinV *= vy < -450 ? 0.6 * (Math.random() < 0.5 ? -1 : 1) : 0;   // small bounces: no more spinning
          } else vy = vy > 250 ? -vy * BOUNCE : 0;            // hop: small bounce if it landed hard
          if (sprintTarget !== null && !tumbling) { if (!jink() && !hurdle()) stride(); }   // sprinting: push off again (or dodge the cursor)
          else vx *= 0.75;
        }
      } else {
        vx *= Math.exp(-FRICTION * dt);                       // slide to a stop
      }
      if (sprintTarget !== null && !tumbling) sprintStep(dt);
      // body pitch: leans into a sprint, and in the air it follows its arc (nose up on take-off,
      // nose down coming in to land); only for hops that actually travel sideways
      const airborne = y < 0 || vy !== 0;
      const pitch = airborne ? clamp(-vy / 1600, -0.3, 0.3) * Math.min(1, Math.abs(vx) / 300) : 0;
      const runLean = sprintTarget !== null ? -Math.min(0.12, Math.abs(vx) / 8000) : 0;
      lean += (runLean + pitch - lean) * Math.min(1, dt * (airborne ? 22 : 10));
      x += vx * dt;
      if (x < lo() || x > hi()) {                             // bounce off the window edge
        x = x < lo() ? lo() : hi();
        if (Math.abs(vx) > Math.min(1400, 900 * tolerance())) trust(-0.04);   // slammed into the wall
        vx = -vx * WALL;
        if (tumbling) spinV = -spinV * 0.8 + vx / 60;
        if (Math.abs(vx) > 1) facing = Math.sign(vx);
      }
      squash += (1 - squash) * Math.min(1, dt * 14);
    }
    render();

    const settled = !held && onGround() && Math.abs(vx) < 4 && Math.abs(1 - squash) < 0.01;
    if (!settled) return requestAnimationFrame(tick);
    running = false; vx = 0; squash = 1; spin = 0; spinV = 0; tumbling = false; render(); save();
    if (comeBack) { comeBack = false; happy(); }                                 // "again!"
    else if (scurry > 0) { scurry--; cooldownUntil = 0; fleeFrom(cursor.x, true); }   // after a drop: run off
  }
  function wake() { if (!running) { running = true; lastT = performance.now(); requestAnimationFrame(tick); } }

  function hop(vxNew, up) {
    if (still || held || !onGround()) return;
    if (Math.abs(vxNew) > 1) facing = Math.sign(vxNew);         // still faces where it meant to go
    vxNew = fitVx(vxNew, up);
    if (tuck) setTuck(0);                                     // uncoils as it jumps
    vx = vxNew; vy = -up; y = -0.01; squash = 0.85;
    if (Math.abs(vxNew) > 1) facing = Math.sign(vxNew);
    wake();
  }
  // Sprinting is a run of bounds. Like a real rabbit, speed only changes when its feet are on the
  // ground: each landing loses a little, each push-off adds some back. In the air it's just ballistic.
  // (A calm sprint also gets a gentle in-air boost so it reaches top speed quickly.)
  let sprintStopping = false;                 // shortening its bounds to pull up at the target
  function sprintStep(dt) {
    if (panicRun() || sprintStopping) return;
    const dir = Math.sign(sprintTarget - x) || facing;
    vx += clamp(dir * SPRINT_MAX - vx, -SPRINT_ACCEL * dt, SPRINT_ACCEL * dt);
    if (Math.abs(vx) > 30) facing = Math.sign(vx);
  }
  // Bound height shrinks with speed (slow: tall bouncy hops, flat out: low skimming bounds),
  // so the arc stays in proportion to how far each bound carries it.
  const boundUp = (speed) => Math.sqrt(2 * G * clamp(14 - speed * 0.007, 4, 14)) * (0.9 + Math.random() * 0.2);
  function stride() {
    const dir = Math.sign(sprintTarget - x) || facing, d = Math.abs(sprintTarget - x);
    let speed = Math.sign(vx) === dir ? Math.abs(vx) : 0;
    const panic = panicRun();
    // Pulling up: calm, each bound covers ~40% of what's left, so the bounds visibly get shorter
    // and slower over the last few; panicking, it keeps going flat out (see below). Either way it
    // ends by planting its feet and skidding the last bit.
    if (d < (panic ? 70 : 50)) return speed < 250 ? lastHop(dir, d) : plant(dir, d, speed);
    if (panic) {                                // landing costs a bit, the push-off kicks it back up to top speed
      const [max, kick] = panic;
      speed = Math.min(max * (0.93 + Math.random() * 0.07), speed * 0.94 + kick * (0.8 + Math.random() * 0.4));
    } else speed *= 0.96;
    let up = boundUp(speed);
    // a calm run eases in over a few bounds; a panicked one goes flat out until the very last
    // bound (just short enough not to hit the wall), then slams on the brakes
    const [frac, stopAt] = panic ? [0.85, 1] : [0.4, 0.4];
    sprintStopping = speed * (2 * up / G) > d * stopAt;
    if (sprintStopping) {                       // slower bounds are taller (longer in the air), so refine once
      const s0 = speed;
      speed = Math.min(s0, (d * frac) / (2 * up / G));
      up = boundUp(speed);
      speed = Math.min(s0, (d * frac) / (2 * up / G));
    }
    vx = dir * speed; vy = -up; y = -0.01; facing = dir;
    squash = 1 - Math.min(0.14, 0.06 + speed / 12000);   // gathers itself on each push-off
  }
  // Last landing of a run: brakes hard with its feet planted, sits back a little and skids the rest.
  function plant(dir, d, speed) {
    sprintTarget = null; sprintStopping = false;
    vx = dir * Math.min(speed, d * FRICTION);    // friction slides it ~vx/FRICTION px: ends near the target
    vy = 0; y = 0;
    squash = 0.8; lean = 0.18;                    // rear drops, nose comes up
    facing = dir;
  }
  // Starting a run that's barely a run (it's already almost there): one small hop to the spot.
  function lastHop(dir, d) {
    sprintTarget = null; sprintStopping = false;
    const up = 150;
    vx = fitVx(dir * d * 0.8 / ((2 * up) / G), up); vy = -up; y = -0.01; facing = dir; squash = 0.88;
  }
  // Panicking toward its corner but you're waiting there: it gives up on that corner, jinks
  // (a sharp turn on the spot, like a hare dodging) and bolts for the other one instead.
  function jink() {
    if (!panicRun() || !cursor.t || floor() - cursor.y > 120) return false;
    const dir = Math.sign(sprintTarget - x) || facing;
    if (Math.abs(sprintTarget - (dir > 0 ? hi() : lo())) > 4) return false;   // only when running to a wall
    const end = dir > 0 ? hi() + W : lo();                         // the wall it's running at
    const ahead = dir > 0 ? cursor.x - (x + W) : x - cursor.x;
    if (ahead < -6 || ahead > 380 || Math.abs(end - cursor.x) > 130) return false;   // the corner isn't blocked
    hideSide = -dir;
    sprintTarget = -dir > 0 ? hi() : lo(); sprintStopping = false;
    vx = 0; facing = -dir;                                          // plants and pushes off the other way
    stride();
    squash = 0.78;
    return true;
  }
  // Escaping in a panic and you put the cursor in its way to catch it: it hurdles right over it
  // without breaking stride. The jump is sized so it's still above the cursor when it gets there.
  function hurdle() {
    if (!panicRun() || sprintStopping || !cursor.t) return false;
    const dir = Math.sign(sprintTarget - x) || facing;
    const above = floor() - cursor.y;                               // cursor height over the floor
    const ahead = dir > 0 ? cursor.x - (x + W) : x - cursor.x;      // gap from its nose to the cursor
    if (above > 90 || ahead < -6 || ahead > 300) return false;     // not in the way (high, behind or far)
    const v = Math.max(Math.abs(vx), 750);
    const t = Math.max(0.08, (Math.abs(cursor.x - midX())) / v);   // time until it's over the cursor
    const need = Math.max(0, above) + 22;                           // feet clear the cursor with some room
    const up = Math.min(800, Math.max(G * t, need / t + (G * t) / 2));
    vx = fitVx(dir * v, up); vy = -up; y = -0.01; squash = 0.8; facing = dir;
    track("bunny-hurdle", "Bunny: jumped over the cursor");
    return true;
  }
  function sprintTo(tx) {
    sprintTarget = clampX(tx); sprintStopping = false;
    if (onGround()) { stride(); wake(); }
  }

  // a small hop that covers about `dist` px
  const hopToward = (dist) => hop(Math.sign(dist) * Math.min(260, 60 + Math.abs(dist) * 2.2), 200);
  // hop toward the cursor, stopping `gap` px short of it (at most `max` px per hop)
  const hopNextTo = (dist, gap, max = 90) => hopToward(clamp(dist - Math.sign(dist) * gap, -max, max));
  // a jump that lands `dist` px away (ballistic: flight time = 2 * up / G)
  const leapBy = (dist, up) => hop(dist / ((2 * up) / G), up);

  // ------------------------------------------------------------------ moves in several steps
  // A move that plays out over time (crouch, then leap, then wiggle...) schedules its later steps
  // with after(). interrupt() cancels all of them at once (when you grab it, let go of it, or it
  // gets a fright), so a stale step never fires into whatever the bunny is doing by then.
  // Use after() for every step of a move; plain setTimeout only for cosmetics (a CSS class, a bubble).
  const pending = new Set();
  function after(ms, fn) {
    const id = setTimeout(() => { pending.delete(id); fn(); }, ms);
    pending.add(id);
  }
  function interrupt() {
    for (const id of pending) clearTimeout(id);
    pending.clear();
    crouching = false;                         // a cancelled crouch (or jump wind-up) stands back up
  }

  // ------------------------------------------------------------------ play moves
  let wiggleAt = -1e4;                         // when it last wiggled (the 3D view animates it from this)
  function wiggle() {
    wiggleAt = performance.now();
    body.classList.remove("wiggle"); void body.offsetWidth; body.classList.add("wiggle");
    setTimeout(() => body.classList.remove("wiggle"), 600);
  }
  function crouch(depth, ms, then) {         // squat down to `depth` for `ms`, then get up (and do `then`)
    crouching = true; squash = depth; render();
    after(ms, () => { crouching = false; squash = 1; render(); then?.(); });
  }
  function happy() {                         // little bounce, then hop back toward you
    hop(0, 220);
    after(380, () => {
      wiggle();
      const d = cursor.x - midX();
      if (cursor.t && Math.abs(d) > 50) hopNextTo(d, 30);
    });
  }
  // A binky is an excited happy-rabbit leap. Each one is a random variant:
  // a backflip, a frontflip, a mid-air twist, or a double hop.
  function binky() {
    if (!onGround() || held) return;
    track("bunny-binky", "Bunny: did a happy binky");
    const r = Math.random();
    binkyKind = r < 0.3 ? "back" : r < 0.6 ? "front" : r < 0.8 ? "twist" : "double";
    const f = facing;
    if (binkyKind === "double") {              // two quick excited hops in place
      hop(0, 330);
      after((2 * 330 / G) * 1000 + 60, () => { hop(0, 400); after(300, wiggle); });
      return;
    }
    const up = binkyKind === "twist" ? 450 : 580;
    hop((binkyKind === "front" ? f : -f) * 45, up);   // drifts a little with the flip
    facing = f;                                // keep facing forward while flipping
    binkyT = performance.now(); binkyDur = (2 * up / G) * 1000;
  }
  // Leap up at a cursor that's above the floor and try to catch it at the top of the jump.
  // Higher jumps need a longer, deeper crouch first ("charging up").
  function jumpAt(dx, hTarget) {
    const h = Math.min(hTarget, MAX_JUMP);     // it can only jump so high
    const short = hTarget > MAX_JUMP + 20;     // ...so it may fall short
    const up = Math.sqrt(2 * G * h);           // speed needed to peak at height h
    const tPeak = up / G;
    facing = Math.sign(dx) || facing;
    const charge = 220 + h * 1.2;              // ms of crouching: ~0.25 s small jump .. ~1 s big one
    const deepest = 0.82 - 0.2 * Math.min(1, h / 600);
    crouching = true;
    const c0 = performance.now();
    (function windUp(now) {                     // sink lower and lower, with a little quiver
      if (!crouching) return;
      const k = Math.min(1, (now - c0) / charge);
      squash = 1 - (1 - deepest) * k + Math.sin(now / 25) * 0.012 * k;
      render();
      if (k < 1) requestAnimationFrame(windUp);
    })(c0);
    after(charge, () => {
      crouching = false; squash = 1;
      hop(dx / tPeak, up);
      after(tPeak * 1000, () => {                // at the top: did it get it?
        const [bx, by] = center();
        if (Math.hypot(cursor.x - bx, cursor.y - by) < 34) { trust(0.01); after(tPeak * 1000 + 80, wiggle); }
        else if (short) after(tPeak * 1000 + 120, sulk);   // didn't make it
      });
    });
  }
  function sulk(tries = 0) {                 // fell short: a little disappointed slump
    if (held) return;
    if (!onGround() || running) { if (tries < 20) after(80, () => sulk(tries + 1)); return; }   // wait until it's down
    crouch(0.86, 900);
  }
  function nudge(dist) {                     // bump into a cursor that's been sitting still
    const dir = Math.sign(dist) || -facing;
    facing = dir;
    hop(dir * 110, 95);
    after(260, wiggle);
  }
  function plop() {                          // after zoomies: flop down, out of breath
    tire(0.3);
    crouch(0.72, 1600);
  }
  function pounce(dist) {                    // crouch... then jump onto the cursor
    facing = Math.sign(dist) || facing;
    const up = 440;
    crouch(0.72, 300, () => { leapBy(dist, up); after((2 * up / G) * 1000 + 120, wiggle); });
  }

  // ------------------------------------------------------------------ sleeping
  function setAsleep(v) {
    asleep = v;
    zzz.classList.toggle("on", v);
  }
  function bother() {                        // something happened near the bunny
    lastBother = performance.now();
    if (asleep) setAsleep(false);
  }

  // ------------------------------------------------------------------ fleeing
  const cursor = { x: -1e4, y: -1e4, t: 0, speed: 0 };
  const center = () => { const r = body.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
  let pressure = 0, lastPush = 0;            // how much you've been crowding it lately (decays over ~4 s)
  function fleeFrom(cx, force = false) {
    const now = performance.now();
    if (held || (!force && now < cooldownUntil) || !onGround()) return;
    interrupt();                                                      // a fright cancels whatever it was up to
    const [bx] = center();
    let dir = cx < bx ? 1 : -1;
    const stuck = cornered(dir);
    if (stuck && mood() === "scared") {
      // cornered and terrified: big leap over/past the cursor, then run for the other corner
      hideSide = -dir;
      const spring = 1 + tuck;                                         // the more wound up, the bigger the leap
      leapBy(-dir * (220 + Math.random() * 80) * (0.8 + 0.35 * spring), 360 + 70 * tuck);   // long and low, not up in the air
      sprintTarget = -dir > 0 ? hi() : lo();                           // ...and keep running
      cooldownUntil = now + 500;
      trust(-0.006);
      return;
    }
    if (stuck) dir = -dir;                                            // dodge past
    play.flees++; maybeHint();
    if (mood() === "scared") {
      hideSide = dir;                                                  // ...and hide in the corner away from you
      hop(dir * (220 + Math.random() * 110) * 1.35, (220 + Math.random() * 80) * Math.sqrt(1.35));
      cooldownUntil = now + 60;
      trust(-0.006);                                                   // being chased is a bit stressful
      return;
    }
    // Not scared: you just startled it. One hop out of reach, then it settles and keeps an eye on
    // you (watchCursor turns it round). Keep crowding it and it puts a bit more room between you
    // (two hops), but it never makes a run for it.
    pressure = pressure * Math.exp(-(now - lastPush) / 4000) + 1; lastPush = now;
    const twice = !force && pressure > 2.5;
    const away = () => hop(dir * (240 + Math.random() * 90), 220 + Math.random() * 50);
    away();
    if (twice) (function again(tries = 0) {                            // second hop as soon as it lands
      if (held || tries > 8) return;
      if (!onGround()) return after(70, () => again(tries + 1));
      const [bx2, by2] = center();
      if (Math.hypot(cursor.x - bx2, cursor.y - by2) < 200) away();    // ...if you're still that close
    })();
    cooldownUntil = now + (twice ? 1600 : 900);
    if (pressure > 2) trust(-0.006);                                   // only being hounded is stressful
  }
  addEventListener("pointermove", (e) => {
    const now = performance.now();
    const stroke = cursor.t ? Math.abs(e.clientX - cursor.x) : 0;
    if (cursor.t) {
      const dt = Math.max(1, now - cursor.t);
      cursor.speed = 0.6 * cursor.speed + 0.4 * Math.hypot(e.clientX - cursor.x, e.clientY - cursor.y) / dt;
    }
    Object.assign(cursor, { x: e.clientX, y: e.clientY, t: now });
    if (held) return;
    const [bx, by] = center();
    const d = Math.hypot(e.clientX - bx, e.clientY - by);
    if (d < 200) bother();
    const m = mood();
    if (petting(e, stroke, now)) return;     // a trusting bunny lets you pet it instead of running
    // how fast the cursor is closing in on the bunny (px/ms, positive = approaching)
    approachV = 0.5 * approachV + 0.5 * (isFinite(lastD) ? (lastD - d) / Math.max(1, now - lastDT) : 0);
    lastD = d; lastDT = now;
    if (m === "scared") {
      // only bolts when it thinks you're about to catch it: very close, or coming at it fast
      // tucked in its corner it holds its nerve much longer (freeze first, run at the last moment)
      const threat = tuck > 0
        ? d < boltDist() || (d < brinkDist() && approachV > 1.4)
        : d < (terrified() ? 150 : 90) || (d < (terrified() ? 320 : 220) && approachV > 0.7);
      if (threat && !eating) fleeFrom(e.clientX);
    } else {
      // friendly bunnies only bolt if you rush at them
      const radius = m === "friendly" ? (cursor.speed > 2.5 ? 60 : 0) : 95;
      if (d < radius && !eating) fleeFrom(e.clientX);
    }
    fear(d);
  }, { capture: true });

  // ------------------------------------------------------------------ fear
  // A scared bunny hides in a corner and keeps still. The mouse only matters once it comes
  // close-ish (within WARY px): then it shivers, harder the closer you get, and if you get too
  // close it bolts (see the pointermove handler). Far away it ignores the mouse, so its mood
  // never takes over the page.
  let lastD = Infinity, lastDT = 0, approachV = 0;
  const wary = () => (terrified() ? 440 : 320);
  const nearness = (d) => clamp(1 - d / wary(), 0, 1);   // 0 = out of range .. 1 = right on it
  // Hiding in its corner it's a spring being loaded. As soon as you come within `wary` it starts
  // shrinking into the corner, crouching flatter and pressing its back into the wall (fast at first,
  // so you see it react right away). Inside the brink it's nearly fully pressed and the longer you
  // hold there the more it winds up (charge), trembling harder. Then, within `boltDist` or if you
  // lunge at it, it lets go: the more wound up, the more explosive the leap past you.
  const boltDist = () => (terrified() ? 80 : 60);
  const brinkDist = () => boltDist() + 90;
  let charge = 0, chargeT = 0;
  function setTuck(t) {
    if (Math.abs(t - tuck) < 0.005 && (t === 0) === (tuck === 0)) return;
    tuck = t; body.style.setProperty("--tuck", t.toFixed(3)); render();
  }
  let cowering = false, shiverAmp = 0;         // what fear() shows: on the sprite via CSS, and in bunny.state
  function fear(d = Infinity) {
    const scared = mood() === "scared" && !held && cursor.t;
    if (!scared) { body.classList.remove("shiver", "cower"); cowering = false; shiverAmp = 0; setTuck(0); return; }
    if (hideSide === 0) hideSide = midX() < width() / 2 ? -1 : 1;   // the nearest corner
    cowering = terrified();
    body.classList.toggle("cower", cowering);
    const inCorner = onGround() && sprintTarget === null && Math.abs((hideSide < 0 ? lo() : hi()) - x) < 6;
    const now = performance.now(), dt = Math.min(0.5, (now - chargeT) / 1000); chargeT = now;
    const brink = inCorner && d < brinkDist();
    charge = clamp(charge + (brink ? dt / 1.8 : -dt * 1.5), 0, 1);                 // ~2 s to wind fully up
    const t = inCorner ? clamp((wary() - d) / (wary() - brinkDist()), 0, 1) : 0;
    setTuck(inCorner ? 0.7 * (1 - (1 - t) * (1 - t)) + 0.3 * charge : 0);        // ease-out: reacts early
    const k = Math.max(nearness(d), tuck);
    body.classList.toggle("shiver", k > 0);
    shiverAmp = k ? 0.4 + (terrified() ? 2.4 : 1.6) * k + 1.4 * charge : 0;
    if (!k) return;
    body.style.setProperty("--shiver-amp", `${shiverAmp.toFixed(2)}px`);
    body.style.setProperty("--shiver-speed", `${(0.16 - 0.11 * k - 0.02 * charge).toFixed(3)}s`);
  }

  // ------------------------------------------------------------------ petting
  // When it trusts you enough, stroking it (moving the cursor back and forth over it) makes it purr.
  const PET_TRUST = 0.35;                  // as soon as it's friendly
  const pet = { amount: 0, last: 0, purring: false, lastPrr: 0 };
  function petting(e, stroke, now) {
    if (mind.trust < PET_TRUST || !onGround() || eating) return false;
    const r = body.getBoundingClientRect();
    const over = e.clientX > r.left - 4 && e.clientX < r.right + 4 && e.clientY > r.top - 4 && e.clientY < r.bottom + 4;
    if (!over) return false;
    pet.amount = pet.amount * Math.exp(-(now - pet.last) / 700) + stroke;
    pet.last = now;
    if (pet.amount > 25 && !pet.purring) { pet.purring = true; body.classList.add("purr"); purr(); track("bunny-pet", "Bunny: petted until it purred"); }
    return true;
  }
  function purr() {
    if (!pet.purring) return;
    if (performance.now() - pet.last > 800) {                  // you stopped petting
      pet.purring = false; pet.amount = 0; body.classList.remove("purr");
      return;
    }
    const bubble = document.createElement("div");
    bubble.className = "hare-prr";
    bubble.textContent = Math.random() < 0.25 ? "♥" : "prr";
    bubble.style.left = `${20 + Math.random() * 40}%`;
    hare.append(bubble);
    setTimeout(() => bubble.remove(), 1400);
    trust(0.01);
    setTimeout(purr, 650);
  }

  // ------------------------------------------------------------------ grabbing
  const hand = { x: 0, y: 0, t: 0, vx: 0, vy: 0, ox: 0, oy: 0 };
  let grabTimes = [];
  body.addEventListener("pointerdown", (e) => {
    if (still) return;
    e.preventDefault();
    interrupt();                                                     // whatever it was doing, it's over
    if (terrified() && !onGround() && Math.random() < 0.9) return;   // can't even get a hold of it mid-air
    if (terrified() && onGround() && Math.random() < 0.9) {         // squirms out of your grasp
      const [bx] = center();
      const dir = e.clientX < bx ? 1 : -1;
      leapBy((cornered(dir) ? -dir : dir) * (240 + Math.random() * 80), 380);
      trust(-0.01);
      return;
    }
    body.setPointerCapture(e.pointerId);
    held = true; scurry = 0; eating = false; sprintTarget = null; zoomies = 0; bother();
    if (carrot?.carried) { carrot.carried = carrot.stash = false; fall(carrot, 0, -100); }
    body.classList.remove("shiver"); shiverAmp = 0;
    const r = body.getBoundingClientRect();
    hand.ox = e.clientX - x;                 // keep the spot you grabbed it by
    hand.oy = e.clientY - r.top;
    Object.assign(hand, { x: e.clientX, y: e.clientY, t: performance.now(), vx: 0, vy: 0 });
    vx = vy = 0; swing = 0; swingV = 0;
    follow(e);
    wake();
    if (terrified()) after(350 + Math.random() * 250, () => {        // wriggles free
      hand.vx = (Math.random() < 0.5 ? -1 : 1) * 500; hand.vy = -500; hand.t = performance.now();
      release();
    });
    play.grabs++; maybeHint();
    track("bunny-grab", "Bunny: picked up");
    grabTimes = grabTimes.filter((t) => performance.now() - t < 8000).concat(performance.now());
    if (grabTimes.length >= 4 && !playful()) trust(-0.04);           // grabbing it over and over
    else if (tired()) trust(-0.02);
  });
  // shared by the bunny and the carrot: where the pointer is and how fast it's moving (smoothed)
  function moveHand(h, e) {
    const now = performance.now(), dt = Math.max(1, now - h.t) / 1000;
    h.vx = 0.5 * h.vx + 0.5 * (e.clientX - h.x) / dt;
    h.vy = 0.5 * h.vy + 0.5 * (e.clientY - h.y) / dt;
    Object.assign(h, { x: e.clientX, y: e.clientY, t: now });
  }
  function letGo(h) {                        // the hand's velocity on release; if it had stopped, a plain drop
    if (performance.now() - h.t > 80) h.vx = h.vy = 0;
  }
  function follow(e) {
    moveHand(hand, e);
    x = clampX(e.clientX - hand.ox);
    y = Math.min(0, e.clientY - hand.oy + body.offsetHeight - floor());   // body bottom follows the hand
    if (Math.abs(hand.vx) > 30) facing = Math.sign(hand.vx);
  }
  body.addEventListener("pointermove", (e) => { if (held) follow(e); });
  function release() {
    if (!held) return;
    held = false;
    interrupt();
    letGo(hand);                             // keep the hand's velocity (capped) -> drop or throw
    vx = clamp(hand.vx, -1600, 1600);
    vy = clamp(hand.vy, -1400, 1400);
    if (y >= 0 && vy >= 0) vy = 0;
    // in the air it tumbles: the harder the throw, the faster it spins
    const fling = Math.hypot(vx, vy);
    tumbling = y < -2 || vy < 0;
    spin = 0;
    spinV = tumbling ? (Math.sign(vx) || (Math.random() < 0.5 ? -1 : 1)) * (fling > 200 ? 4 + fling / 90 : 0) : 0;
    // Only rough handling costs trust; what counts as rough depends on how much it trusts you.
    const speed = Math.hypot(vx, vy), height = -y, tol = tolerance();
    // (throws are capped at ~1600 px/s, so keep the speed limit below that)
    const rough = speed > Math.min(1450, 1050 * tol) || height > 320 * tol || (tired() && (speed > 400 || height > 120));
    const toss = speed > 250 || height > 50;
    comeBack = false;
    if (toss) track("bunny-throw", "Bunny: thrown");
    if (rough) { trust(-0.12); scurry = mood() === "scared" ? 3 : 2; }
    else if (playful() && toss) { trust(0.02); tire(0.12); scurry = 0; comeBack = true; }   // "wheee"
    else scurry = mood() === "scared" ? 3 : mood() === "friendly" ? 0 : toss ? 1 : 0;
    wake();
  }
  body.addEventListener("pointerup", release);
  body.addEventListener("pointercancel", release);

  // ------------------------------------------------------------------ hint (shown once, ever)
  const play = { grabs: 0, flees: 0 };
  function maybeHint() {
    if (mind.hinted || (play.grabs < 2 && play.flees < 6)) return;
    mind.hinted = true; remember();
    showHint(touch ? "tap the floor to drop a carrot" : "press K to drop a carrot");
  }
  function showHint(text) {
    hint.textContent = text;
    hint.classList.add("on");
    clearTimeout(showHint.t);
    showHint.t = setTimeout(() => hint.classList.remove("on"), 6000);
  }

  // ------------------------------------------------------------------ carrots
  let carrot = null, eating = false;
  const CARROT_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true">
    <path d="M14 7 C17 3 19 2 21 1 M14.5 7.5 C17 6 20 6 22.5 6.5 M13.8 7.2 C14 4 13 2 12 0.5" stroke="#8fa77a" stroke-width="1.7" fill="none" stroke-linecap="round"/>
    <path d="M15.5 8.5 C13 6 9 7 6.5 11 L2.2 19.8 C1.8 20.8 2.9 21.9 3.9 21.4 L12.7 16.9 C16.6 14.6 18 11 15.5 8.5 Z" fill="url(#cg)"/>
    <path d="M7 14 L9.5 15 M9.5 11.5 L12 12.5 M5 17.5 L7 18.3" stroke="rgba(0,0,0,0.12)" stroke-width="0.9" stroke-linecap="round"/>
    <defs><linearGradient id="cg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e8a76b"/><stop offset="1" stop-color="#c97a43"/></linearGradient></defs>
  </svg>`;
  const clampCarrot = (v) => clamp(v, 8, width() - 26);
  function dropCarrot(cx, cy) {
    if (carrot || still) return;
    const el = document.createElement("div");
    el.className = "carrot";
    el.innerHTML = CARROT_SVG;
    document.body.append(el);
    carrot = { el, x: clampCarrot(cx - 9), y: Math.min(0, cy - floor()), vy: 0, bites: 0, landed: false, held: false, carried: false, thrown: false };
    fetches = 0;
    grabbable(carrot);
    track("bunny-carrot", "Bunny: carrot dropped");
    fall(carrot);
  }
  function fall(c, vx0 = 0, vy0 = 0) {
    c.vx = vx0; c.vy = vy0; c.landed = false; c.t = performance.now();
    let rot = 0;
    (function step(now) {
      if (carrot !== c || c.held || c.carried) return;
      const dt = Math.max(0, Math.min(0.033, (now - c.t) / 1000)); c.t = now;
      if (c.y < 0 || c.vy !== 0) {
        c.vy += G * dt; c.y += c.vy * dt;
        rot += c.vx * dt * 1.5;                                        // it spins a bit when thrown
        if (c.y >= 0) { c.y = 0; c.vy = c.vy > 200 ? -c.vy * 0.25 : 0; rot = 0; }
      } else c.vx *= Math.exp(-6 * dt);                               // slides to a stop
      c.x += c.vx * dt;
      if (c.x !== clampCarrot(c.x)) { c.x = clampCarrot(c.x); c.vx = -c.vx * 0.4; }
      c.el.style.transform = `translate(${c.x}px, ${c.y}px) rotate(${rot}deg)`;
      if (c.y < 0 || c.vy !== 0 || Math.abs(c.vx) > 5) requestAnimationFrame(step);
      else { c.landed = true; c.vx = 0; c.el.style.transform = `translate(${c.x}px, 0)`; bother(); }
    })(c.t);
  }
  // you can pick a carrot up and put it somewhere else (snatching it mid-meal is a bit mean)
  function grabbable(c) {
    const h = { x: 0, y: 0, t: 0, vx: 0, vy: 0, ox: 0, oy: 0 };
    c.el.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      c.el.setPointerCapture(e.pointerId);
      if (eating) { eating = false; trust(-0.02); }
      c.held = true; c.landed = false; c.carried = c.stash = false;
      c.el.classList.add("held");
      const r = c.el.getBoundingClientRect();
      Object.assign(h, { x: e.clientX, y: e.clientY, t: performance.now(), vx: 0, vy: 0, ox: e.clientX - r.left, oy: e.clientY - r.top });
    });
    c.el.addEventListener("pointermove", (e) => {
      if (!c.held) return;
      moveHand(h, e);
      c.x = clampCarrot(e.clientX - h.ox);
      c.y = Math.min(0, e.clientY - h.oy + c.el.offsetHeight - floor());
      c.el.style.transform = `translate(${c.x}px, ${c.y}px) rotate(-15deg)`;
    });
    const drop = () => {
      if (!c.held) return;
      c.held = false; c.el.classList.remove("held");
      letGo(h);
      const vx0 = clamp(h.vx, -1400, 1400), vy0 = clamp(h.vy, -1200, 1200);
      c.thrown = Math.hypot(vx0, vy0) > 350;                           // a throw -> a playful bunny fetches it
      fetchTo = h.x;
      fall(c, vx0, vy0);
    };
    c.el.addEventListener("pointerup", drop);
    c.el.addEventListener("pointercancel", drop);
  }
  addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() !== "k" || e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^(input|textarea|select)$/i.test(e.target.tagName) || e.target.isContentEditable) return;
    const cx = cursor.t ? cursor.x : midX() + (Math.random() < 0.5 ? -120 : 120);
    dropCarrot(cx, cursor.t ? cursor.y : 0);
  });
  if (touch) addEventListener("pointerdown", (e) => {
    if (!mind.hinted || body.contains(e.target)) return;
    if (floor() - e.clientY < 90 && !e.target.closest("a, button")) dropCarrot(e.clientX, e.clientY - 120);
  });

  function eatStep() {
    const c = carrot;
    if (!c || held || c.held || !eating) { eating = false; return; }
    c.bites++;
    hop(0, 90);                                        // nibble
    c.el.style.setProperty("--bitten", 1 - c.bites * 0.3);
    if (c.bites < 3) return after(650, eatStep);
    c.el.remove(); carrot = null; eating = false; fetches = 0;
    trust(0.15);
    after(400, binky);                                 // happy binky
  }

  // ------------------------------------------------------------------ brain
  // Runs a few times a second and decides what to do next.
  // Keeps an eye on the cursor: when it comes up from behind (further round than the neck turns)
  // and stays there a moment, turn around with a little hop to face it. Scared bunnies react faster
  // and from further away. Returns whether it's watching the cursor at all.
  let behindSince = 0;
  function watchCursor(now, bx) {
    const scared = mood() === "scared", dx = cursor.x - bx;
    const watching = cursor.t && now - cursor.t < 5000 && Math.abs(dx) < (scared ? 380 : 260) && floor() - cursor.y < 320;
    if (!watching || Math.sign(dx) === facing || Math.abs(dx) < 25) { behindSince = 0; return !!watching; }
    behindSince ||= now;
    if (now - behindSince >= (scared ? 250 : 600)) { behindSince = 0; facing = -facing; hop(0, scared ? 150 : 110); render(); }
    return true;
  }

  function think() {
    if (still || held || !onGround() || eating || crouching || tumbling) return;
    if (running && mood() !== "scared") return;                      // scared bunnies don't wait to stop sliding
    const now = performance.now(), m = mood();
    const [bx] = center();
    const above = floor() - cursor.y;                                  // how high the cursor is over the floor
    const cursorNear = Math.abs(cursor.x - bx) < 300 && above < 220;

    // 1) food (or fetch, if it's playful and you threw the carrot)
    if (carrot?.stash) {                                               // scared: take it home to its corner
      if (hideSide === 0) hideSide = midX() < width() / 2 ? -1 : 1;
      const target = hideSide < 0 ? lo() : hi();
      if (Math.abs(target - x) > 6) { if (sprintTarget === null) sprintTo(target); else sprintTarget = target; return; }
      if (facing === hideSide) { hop(0, 150); facing = -hideSide; render(); return; }   // turn round, back to the wall
      const c = carrot;                                                // put it down in front and eat it here
      c.carried = false; c.stash = false; c.landed = true; c.thrown = false; c.y = 0; c.vy = 0;
      c.x = clampCarrot(facing < 0 ? x - 12 : x + W - 6);
      c.el.style.transform = `translate(${c.x}px, 0)`;
      eating = true; eatStep(); track("bunny-eat", "Bunny: ate a carrot");
      return;
    }
    if (carrot?.carried) {                                             // bring it back to you
      const side = fetchTo > midX() ? -1 : 1;
      const target = clampX(fetchTo - W / 2 + side * 28);
      if (Math.abs(target - x) > 12) { if (sprintTarget === null) sprintTo(target); return; }
      facing = -side; render();
      carrot.carried = false; carrot.thrown = false; carrot.offeredAt = now;   // drop it at your feet
      fall(carrot, -side * 60, -160);
      fetches++; trust(0.02); tire(0.06);
      after(450, binky);
      return;
    }
    if (carrot?.landed) {
      if (m === "scared" && Math.abs(cursor.x - (carrot.x + 9)) < 160 && now - cursor.t < 3000) return;   // too risky
      bother();
      const fetchIt = playful() && carrot.thrown && fetches < 3;
      if (!carrot.thrown && carrot.offeredAt && now - carrot.offeredAt < 7000) return;   // "throw it again!"
      const dist = carrot.x + 9 - midX();
      if (Math.abs(dist) < 18) {
        facing = Math.sign(dist) || facing;
        if (m === "scared") { carrot.carried = carrot.stash = true; carrot.landed = false; render(); return; }   // grab it and run
        if (fetchIt) { carrot.carried = true; carrot.landed = false; render(); return; }   // pick it up
        render();
        eating = true; eatStep(); track("bunny-eat", "Bunny: ate a carrot");
      } else if (fetchIt || m === "scared") { if (sprintTarget === null) sprintTo(carrot.x + 9 - W / 2); }   // dash for it
      else hopToward(clamp(dist, -90, 90));
      return;
    }

    // 2) sleep when left alone
    if (!asleep && m !== "scared" && now - lastBother > (tired() ? 6000 : SLEEP_AFTER)) return setAsleep(true);
    if (asleep) return;

    // 3) scared: run to the hiding corner and huddle there with its back to the wall, watching you
    if (m === "scared" && cursor.t) {
      fear(Math.hypot(cursor.x - bx, cursor.y - center()[1]));
      const target = hideSide < 0 ? lo() : hi();
      const dist = target - x;
      if (Math.abs(dist) > 30) {                                       // far off: run there
        if (sprintTarget === null) sprintTo(target); else sprintTarget = target;
        return;
      }
      if (Math.abs(dist) > 3) {                                        // tuck right into the corner:
        const out = facing !== hideSide;
        leapBy(dist, out ? 90 : 120);                                  // a last hop in, or (already facing out)
        if (out) { facing = -hideSide; render(); }                     // a little scoot backwards
        return;
      }
      if (facing === hideSide) {                                       // just got here: turn round to face out
        hop(0, 150); facing = -hideSide; render();
        return;
      }
      // then it freezes: the closer you come the more it tucks in (see fear()), until you're
      // close enough that it bolts (the pointermove handler -> fleeFrom: a leap past you)
      return;
    }

    if (zoomies === 0) watchCursor(now, bx);                          // turn to face you if you come up from behind

    // 4) zoomies: laps back and forth at full sprint, then flop down
    if (zoomies > 0) {
      zoomies--;
      tire(0.05);
      return sprintTo(zoomies === 0 ? width() / 2 - W / 2 : x < width() / 2 ? hi() : lo());
    }
    if (zoomed) { zoomed = false; return plop(); }
    if (playful() && energy > 0.6 && now - cursor.t > 2500 && Math.random() < 0.012) {
      zoomies = 3 + Math.floor(Math.random() * 2); zoomed = true; track("bunny-zoomies", "Bunny: got the zoomies");
      return;
    }

    // 5) playful: play with the cursor when it's down near the floor
    if (playful() && cursor.t && now > playCooldown) {
      const dist = cursor.x - midX();
      const low = above < 160;
      const restingFor = now - cursor.t;
      if (low && restingFor > 4000 && Math.abs(dist) <= 60 && now > nudgeAt) {
        nudgeAt = now + 1800;                                          // nudge it: "play with me"
        return nudge(dist);
      }
      if (low && restingFor < 300 && cursor.speed < 1.5 && Math.abs(dist) > 60 && Math.abs(dist) < 350) {
        tire(0.01);                                                    // follow it along the floor
        return hopNextTo(dist, 30);
      }
      // cursor up in the air (not too high): leap up and try to catch it
      const h = above - 17;
      if (!low && restingFor > 600 && restingFor < 5000 && Math.abs(dist) < 300) {
        if (h > WONT_TRY) {                                          // way out of reach: just look up at it
          facing = Math.sign(dist) || facing; render();
        } else {
          const hj = Math.min(h, MAX_JUMP);
          playCooldown = now + 2200 + hj * 3 + (h > MAX_JUMP ? 2500 : 0);   // big (or failed) jumps need more rest
          tire(0.05 + hj / 4000);
          return jumpAt(dist, h);
        }
      }
      if (low && restingFor > 700 && restingFor < 5000 && Math.abs(dist) > 50 && Math.abs(dist) < 260) {
        playCooldown = now + 2500; tire(0.08);                         // pounce on it
        return pounce(dist);
      }
      if (low && restingFor > 1500 && Math.abs(dist) <= 50 && Math.random() < 0.15) {
        playCooldown = now + 3000; tire(0.06);                         // leapfrog over it
        const side = Math.sign(dist) || -facing;
        return leapBy(dist + side * 50, 460);
      }
      if (Math.random() < 0.015) { playCooldown = now + 2000; return binky(); }   // just happy
    }

    // 6) friendly: come and sit next to a cursor that's resting near the floor, then nudge it
    if (m === "friendly" && cursor.t && now - cursor.t > 1200 && cursorNear) {
      const dist = cursor.x - midX();
      if (Math.abs(dist) > 45) return hopNextTo(dist, 35, 80);
      const low = above < 120;
      if (low && now - cursor.t > 4000 && now > nudgeAt) { nudgeAt = now + 2200; return nudge(dist); }
      facing = Math.sign(dist) || facing; render();                     // look at it
      return;
    }

    // 7) idle: the occasional hop
    if (Math.random() < 0.025) {
      if (Math.random() < 0.5) hop(0, 180);
      else hop((Math.random() < 0.5 ? -1 : 1) * (60 + Math.random() * 60), 220);
    }
  }
  setInterval(think, 300);

  // slowly forgives you when left alone
  setInterval(() => { if (performance.now() - lastBother > 20000 && mind.trust < 0.2) trust(0.02); }, 30000);

  // ------------------------------------------------------------------ state, for other views
  // A read-only snapshot of everything the bunny is and does, for anything that draws it some other
  // way (the 3D view poses its mesh from this every frame) and for the console: bunny.state.
  // Positions are viewport px: `left` is where the body is drawn, `floor` the bottom of the page.
  window.bunny = {
    get state() {
      return {
        x, y, vx, vy, left: x + tuck * 10 * hideSide, floor: floor(), facing, squash, spin, lean, swing,
        mood: mood(), trust: mind.trust, energy, terrified: terrified(), playful: playful(), tired: tired(),
        held, running, asleep, eating, crouching, tumbling, sprintTarget, hideSide, onGround: onGround(),
        binky: binkyT ? binkyKind : null, purring: pet.purring, wiggleAt,
        cower: cowering, shiverAmp, tuck, charge,
        carrot: carrot && { x: carrot.x, landed: carrot.landed, thrown: carrot.thrown, carried: carrot.carried },
      };
    },
  };

  // ------------------------------------------------------------------ debug panel
  // Local dev only: open any page with ?debug (stays on while you browse in that tab; ?debug=0 turns it off).
  const q = new URLSearchParams(location.search).get("debug");
  let debugOn = false;
  try {
    if (dev && q !== null) sessionStorage.setItem("bunny-debug", q === "0" ? "" : "1");
    debugOn = dev && !!sessionStorage.getItem("bunny-debug");
  } catch {}
  if (debugOn) {
    const panel = document.createElement("div");
    panel.className = "bunny-debug";
    panel.innerHTML = `
      <b>bunny</b> <span data-k="mood"></span>
      <label>trust <input data-k="trust" type="range" min="-1" max="1" step="0.01"> <output data-k="tv"></output></label>
      <label>energy <input data-k="energy" type="range" min="0" max="1" step="0.01"> <output data-k="ev"></output></label>
      <div><button data-a="terrified">terrified</button><button data-a="scared">scared</button><button data-a="neutral">neutral</button><button data-a="friendly">friendly</button><button data-a="playful">playful</button></div>
      <div><button data-a="carrot">carrot</button><button data-a="binky">binky</button><button data-a="zoomies">zoomies</button></div>
      <div><button data-a="sleep">sleep</button><button data-a="reset">reset</button></div>`;
    document.body.append(panel);
    const $ = (k) => panel.querySelector(`[data-k="${k}"]`);
    const setTrust = (t) => { mind.trust = t; remember(); fear(); };
    $("trust").addEventListener("input", (e) => setTrust(+e.target.value));
    $("energy").addEventListener("input", (e) => { energy = +e.target.value; });
    panel.addEventListener("click", (e) => {
      const a = e.target.dataset?.a;
      if (a === "terrified") setTrust(-0.95);
      if (a === "scared") setTrust(-0.55);
      if (a === "neutral") setTrust(0);
      if (a === "friendly") setTrust(0.45);
      if (a === "playful") { setTrust(0.85); energy = 1; }
      if (a === "carrot") dropCarrot(midX() + (Math.random() < 0.5 ? -200 : 200), floor() - 300);
      if (a === "sleep") setAsleep(true);
      if (a === "binky") binky();
      if (a === "zoomies") { zoomies = 4; zoomed = true; }
      if (a === "reset") { mind.trust = 0; mind.hinted = false; energy = 1; remember(); }
    });
    setInterval(() => {
      const label = terrified() ? "terrified" : mood() === "friendly" && playful() ? "playful" : mood();
      $("mood").textContent = `${label}${tired() ? ", tired" : ""}${asleep ? ", asleep" : ""}`;
      if (document.activeElement !== $("trust")) $("trust").value = mind.trust;
      if (document.activeElement !== $("energy")) $("energy").value = energy;
      $("tv").textContent = mind.trust.toFixed(2);
      $("ev").textContent = energy.toFixed(2);
    }, 200);
  }

  addEventListener("resize", () => {
    x = clampX(x); render();
    if (carrot && !carrot.carried) { carrot.x = clampCarrot(carrot.x); carrot.el.style.transform = `translate(${carrot.x}px, ${carrot.y}px)`; }
  });
  x = clampX(x);
  render();
})();
