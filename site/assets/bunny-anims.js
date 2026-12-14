// Animations for the 3D bunny (bunny3d.js), built on the rig's pose parameters (POSE there).
//
// - CLIPS: authored moves as keyframes ([frame, value] pairs, smooth monotone cubic between them,
//   no overshoot) or functions of the frame. 30 fps. rootX/rootY are root motion, only for previews:
//   in the game the physics moves the bunny. Played in the bunny lab.
//   A clip can have knobs ({ v, min, max, label }): numbers its track functions read as `k`,
//   (f, k) => ...; the lab has a slider for each. Knobs of clips with a `game` field are also read by
//   the Animator, so the game moves the same way. The lab's slider settings live in `tweaks`.
// - Animator: the game's procedural animation. Every frame it turns the bunny's state (from
//   bunny2d.js: physics, mood, what it's doing) plus the cursor into a pose, with springs for
//   follow-through (ears, legs, turning around).

const G = 2400 / 30 ** 2 / 35;     // the site's gravity, in bunny heights per frame^2 (1 unit ~ 35 px)
const { sin, cos, abs, exp, max, min, PI, hypot, atan2 } = Math;
const clamp = (v, a, b) => max(a, min(b, v));
// soft limit: untouched in the middle, eases into lo / hi instead of hitting them
function soft(v, lo, hi) {
  const m = (lo + hi) / 2, h = (hi - lo) / 2, x = (v - m) / h, ax = abs(x);
  return m + h * (ax < 0.7 ? x : Math.sign(x) * (0.7 + 0.3 * Math.tanh((ax - 0.7) / 0.3)));
}
const deg = (r) => r * 180 / PI;

// ------------------------------------------------------------------ clip helpers
export const arc = (f0, f1, scale = 1) => (f) => (f <= f0 || f >= f1 ? 0 : 0.5 * G * scale * (f - f0) * (f1 - f));   // a jump under the site's gravity
export const planted = (f0, f1, ramp = 1) => (f) => (f <= f0 || f >= f1 ? 1 : max(0, 1 - min(f - f0, f1 - f) / ramp));
export const wobble = (amp, period, { phase = 0, start = 0, end = 1e9, decay = 0 } = {}) =>
  (f) => (f < start || f > end ? 0 : amp * exp(-decay * (f - start)) * sin(2 * PI * (f - start) / period + phase));
const plus = (keys, ...fs) => (f) => interp(keys, f) + fs.reduce((s, g) => s + g(f), 0);
const flash = (f, at, width) => exp(-(((f - at) / width) ** 2));

export function interp(keys, f) {   // monotone cubic (Fritsch-Carlson), flat outside the keys
  const n = keys.length, xs = keys.map((k) => k[0]), ys = keys.map((k) => k[1]);
  if (f <= xs[0]) return ys[0];
  if (f >= xs[n - 1]) return ys[n - 1];
  const d = xs.slice(0, -1).map((x, i) => (ys[i + 1] - ys[i]) / (xs[i + 1] - x));
  const m = [0, ...d.slice(1).map((di, i) => (d[i] * di <= 0 ? 0 : (d[i] + di) / 2)), 0];
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i];
    if (a * a + b * b > 9) { const t = 3 / hypot(a, b); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  let i = 0; while (i < n - 2 && xs[i + 1] <= f) i++;
  const h = xs[i + 1] - xs[i], t = (f - xs[i]) / h;
  return (2 * t ** 3 - 3 * t ** 2 + 1) * ys[i] + (t ** 3 - 2 * t ** 2 + t) * h * m[i]
    + (-2 * t ** 3 + 3 * t ** 2) * ys[i + 1] + (t ** 3 - t ** 2) * h * m[i + 1];
}
// Tweaks from the lab, on top of the authored clips: { clipName: { knobs: { k: v }, offsets: { param: delta } } }.
// Empty on the site. Mutate it in place (the lab and the playground share it via localStorage).
export const tweaks = {};
// knobs that aren't a clip's, but the Animator's own (tweaked in the lab's Reactions view)
export const SETTINGS = {
  neck: {
    note: "how far the head can turn before it looks broken: it eases into these limits",
    knobs: {
      yaw: { v: 40, min: 10, max: 60, label: "turn (±)" },
      up: { v: 22, min: 5, max: 40, label: "look up" },
      down: { v: 25, min: 5, max: 40, label: "look down" },
      roll: { v: 18, min: 5, max: 35, label: "tilt (±)" },
    },
  },
};
export const knobDefs = (name) => (CLIPS[name] ?? SETTINGS[name])?.knobs || {};
export function knobValues(name) {
  const knobs = knobDefs(name), t = tweaks[name]?.knobs || {};
  return Object.fromEntries(Object.entries(knobs).map(([k, d]) => [k, t[k] ?? d.v]));
}
const REST = { squash: 1, plant: 1 };
export function sampleClip(clip, f) {
  const k = knobValues(clip.name), p = {};
  for (const [key, tr] of Object.entries(clip.tracks)) p[key] = typeof tr === "function" ? tr(f, k) : interp(tr, f);
  for (const [key, d] of Object.entries(tweaks[clip.name]?.offsets || {})) p[key] = (p[key] ?? REST[key] ?? 0) + d;
  return p;
}

// ------------------------------------------------------------------ clips
export const CLIPS = {
  idle: {
    note: "breathing, an ear twitch, a little look around", loop: true, frames: 90,
    knobs: { breath: { v: 0.012, min: 0, max: 0.04, step: 0.001, label: "breathing" } },
    tracks: {
      squash: (f, k) => 1 + k.breath * sin(2 * PI * f / 45),
      ears: (f) => 4 * flash(f, 30, 3) - 2 * flash(f, 36, 3),
      ear_lag: (f) => 8 * flash(f, 31, 2.5),
      head_yaw: [[0, 0], [50, 0], [58, 18], [75, 18], [85, 0], [90, 0]],
      head_pitch: [[0, 0], [50, 0], [58, 4], [75, 4], [85, 0], [90, 0]],
    },
  },
  idle_playful: {
    note: "playful and waiting for you: ears up, a slow head tilt, now and then an ear twitch, a little double bounce and a tail flick",
    frames: 90, loop: true, game: "standing around while playful",
    knobs: {
      ears: { v: -14, min: -40, max: 20, label: "ears (− perk up)" },
      tilt: { v: 5, min: 0, max: 20, label: "head tilt" },
      bounce: { v: 0.015, min: 0, max: 0.06, step: 0.002, label: "bounce" },
      tail: { v: 10, min: 0, max: 30, label: "tail flick" },
    },
    tracks: {
      head_roll: (f, k) => k.tilt * sin(2 * PI * f / 90),
      ears: (f, k) => k.ears + 1.5 * sin(2 * PI * f / 45),
      ear_spread: (f) => 5 * flash(f, 12, 2) - 4 * flash(f, 64, 2),     // the odd ear twitch
      ear_lag: (f) => 2 * cos(2 * PI * f / 45),
      squash: (f, k) => 1 + k.bounce * (flash(f, 32, 3) + flash(f, 40, 3)),   // one little double bounce
      head_pitch: () => 4,
      tail: (f, k) => k.tail * (flash(f, 52, 2) + flash(f, 58, 2)),            // and a tail flick
    },
  },
  hop: {
    note: "hop (about as high as a flee hop): anticipation, push off with the hind legs, tuck, reach, land, ears follow through",
    frames: 24,
    knobs: { height: { v: 1, min: 0.3, max: 2, step: 0.05, label: "height" } },
    tracks: {
      rootY: (f, k) => arc(5, 13, k.height)(f), rootX: [[0, 0], [5, 0], [13, 0.7], [24, 0.7]], plant: planted(5, 13),
      squash: [[0, 1], [4, 0.86], [6, 1.08], [9, 1.02], [12, 1.0], [13, 0.84], [16, 1.03], [19, 0.99], [24, 1]],
      bend: [[0, 0], [4, 8], [6, -10], [9, 0], [12, 6], [13, 10], [17, 0], [24, 0]],
      hind: [[0, 0], [4, -8], [6, 35], [8, 10], [11, -10], [13, -5], [16, 0], [24, 0]],
      front: [[0, 0], [5, 0], [7, -15], [9, 5], [12, 25], [13, 15], [16, 0], [24, 0]],
      ears: [[0, 0], [4, -6], [6, 28], [9, 18], [12, 5], [13, -8], [16, -24], [20, 6], [24, 0]],
      ear_lag: [[0, 0], [6, 10], [8, 18], [12, 0], [14, -20], [18, 8], [21, -3], [24, 0]],
      head_pitch: [[0, 0], [4, -5], [6, 8], [10, 0], [12, -6], [15, -6], [20, 0], [24, 0]],
      tail: [[0, 0], [5, 0], [6, 25], [11, 8], [14, 0], [24, 0]],
    },
  },
  turn: {
    note: "turn around with a little hop (yaw 0 -> 180; with the mirror trick it never shows its other side)",
    frames: 16,
    tracks: {
      yaw: [[0, 0], [2, 0], [13, 180], [15, 180]],
      rootY: arc(2, 13, 0.4), plant: planted(2, 13),
      squash: [[0, 0.92], [2, 1.04], [8, 1.02], [13, 1.0], [15, 0.94]],
      ears: (f) => 14 * sin(PI * clamp((f - 2) / 11, 0, 1)),
      hind: (f) => -12 * sin(PI * clamp((f - 2) / 11, 0, 1)),
    },
  },
  big_jump: {
    note: "charge up (deep quivering crouch), launch high, stretch, then tuck and land hard",
    frames: 60,
    tracks: {
      rootY: arc(22, 50), rootX: [[0, 0], [22, 0], [50, 0.6], [60, 0.6]], plant: planted(22, 50),
      squash: plus([[0, 1], [18, 0.79], [21, 0.77], [23, 1.15], [28, 1.1], [36, 1.0], [46, 0.98], [50, 0.77], [53, 1.06], [56, 0.97], [60, 1]],
        wobble(0.012, 2, { start: 8, end: 21 })),
      bend: [[0, 0], [18, 14], [21, 14], [23, -18], [30, -8], [38, 4], [46, 8], [50, 14], [54, 0], [60, 0]],
      hind: [[0, 0], [18, -14], [21, -14], [23, 36], [30, 24], [38, 0], [46, -15], [50, -6], [54, 0], [60, 0]],
      front: [[0, 0], [20, -5], [24, -25], [34, -10], [44, 20], [49, 28], [51, 12], [55, 0], [60, 0]],
      ears: [[0, 0], [18, 22], [21, 26], [24, 40], [34, 30], [42, 8], [48, -6], [51, -32], [55, 12], [58, -4], [60, 0]],
      ear_lag: [[0, 0], [22, 0], [25, 20], [30, 12], [44, -8], [51, -26], [54, 14], [57, -5], [60, 0]],
      head_pitch: [[0, 0], [6, 14], [18, 4], [22, 2], [25, 14], [36, 6], [46, -8], [51, -10], [56, 0], [60, 0]],
      tail: [[0, 0], [22, 0], [24, 30], [40, 10], [50, 0], [60, 0]],
    },
  },
  backflip: {
    note: "binky: back flip with the body tucked",
    frames: 26,
    tracks: {
      rootY: arc(5, 20), rootX: [[0, 0], [5, 0], [20, -0.3], [26, -0.3]], plant: planted(5, 20),
      pitch: [[0, 0], [5, 0], [7, 20], [12, 180], [17, 335], [19, 360], [26, 360]],
      squash: [[0, 1], [4, 0.82], [6, 1.1], [8, 0.95], [17, 0.95], [20, 0.8], [22, 1.04], [26, 1]],
      hind: [[0, 0], [4, -10], [6, 34], [8, -18], [16, -18], [19, 0], [26, 0]],
      front: [[0, 0], [6, 0], [8, -30], [16, -30], [18, 15], [21, 5], [26, 0]],
      bend: [[0, 0], [4, 6], [6, -12], [8, 16], [16, 16], [19, 4], [21, 8], [26, 0]],
      ears: [[0, 0], [6, 10], [8, 35], [14, 30], [18, 15], [20, -25], [23, 8], [26, 0]],
    },
  },
  twist: {
    note: "binky: twist in mid-air (body one way, head the other) and kick out the hind legs",
    frames: 24,
    tracks: {
      rootY: arc(4, 17), plant: planted(4, 17),
      yaw: [[0, 0], [4, 0], [8, 40], [11, -10], [14, 25], [17, 0], [24, 0]],
      roll: [[0, 0], [4, 0], [7, -20], [10, 15], [13, -10], [17, 0], [24, 0]],
      head_yaw: [[0, 0], [4, 0], [8, -30], [11, 25], [14, -15], [17, 0], [24, 0]],
      hind: [[0, 0], [3, -8], [5, 26], [7, 36], [9, -8], [12, 32], [15, 0], [24, 0]],
      squash: [[0, 1], [3, 0.85], [5, 1.1], [9, 1.0], [16, 1.0], [17, 0.85], [19, 1.03], [24, 1]],
      ears: [[0, 0], [5, 25], [8, -10], [11, 30], [14, -5], [16, 10], [18, -20], [24, 0]],
      ear_spread: [[0, 0], [6, 20], [10, -10], [14, 20], [17, 0], [24, 0]],
    },
  },
  land_hard: {
    note: "hits the floor fast: big squash, ears slap forward and spring back",
    frames: 24,
    tracks: {
      squash: [[0, 1.06], [2, 0.76], [5, 1.06], [8, 0.96], [11, 1.01], [24, 1]],
      bend: [[0, -4], [2, 16], [6, -2], [10, 2], [24, 0]],
      front: [[0, 25], [2, 15], [6, 0], [24, 0]],
      hind: [[0, -15], [2, -5], [6, 0], [24, 0]],
      ears: wobble(-34, 8, { phase: PI / 2, decay: 0.15 }),
      ear_lag: wobble(-20, 8, { phase: PI / 2 + 0.6, decay: 0.15 }),
      head_pitch: [[0, 0], [2, -12], [6, 3], [10, 0], [24, 0]],
    },
  },
  cower: {
    note: "scared: low, ears pinned back, head tucked, shivering; feet flat",
    frames: 40, loop: true, game: "terrified, huddled in its corner",
    knobs: {
      ears: { v: 50, min: 20, max: 60, label: "ears back" },
      low: { v: 0.9, min: 0.78, max: 1, step: 0.01, label: "squash (low)" },
      shiver: { v: 1, min: 0, max: 3, step: 0.1, label: "shiver" },
    },
    tracks: {
      squash: (f, k) => k.low + 0.01 * k.shiver * sin(f * 2.6),
      bend: (f, k) => 6 + 0.8 * k.shiver * sin(f * 3.1),
      ears: (f, k) => k.ears + 2 * sin(f * 2.2),
      ear_spread: () => -6,
      head_pitch: () => -6,
      roll: (f, k) => 0.8 * k.shiver * sin(f * 3.7),
    },
  },
  sleep: {
    note: "loaf: settled low, ears laid back, slow breathing; feet flat",
    frames: 90, loop: true, game: "asleep",
    knobs: {
      ears: { v: 35, min: 0, max: 60, label: "ears back" },
      breath: { v: 0.015, min: 0, max: 0.04, step: 0.001, label: "breathing" },
    },
    tracks: {
      squash: (f, k) => 0.93 + k.breath * sin(2 * PI * f / 90),
      bend: (f) => 5 + sin(2 * PI * f / 90),
      ears: (f, k) => k.ears,
      head_pitch: (f) => -8 - sin(2 * PI * f / 90),
    },
  },
  nibble: {
    note: "eating: head dips and chews",
    frames: 30, loop: true, game: "eating a carrot",
    knobs: { chew: { v: 5, min: 0, max: 12, step: 0.5, label: "chew" } },
    tracks: {
      head_pitch: (f, k) => -18 + k.chew * sin(2 * PI * f / 7.5),
      bend: () => 8,
      ears: (f) => 6 + 3 * sin(2 * PI * f / 7.5 + 1),
      squash: () => 0.97,
    },
  },
  dangle: {
    note: "held: hangs a little stretched and sways, with a small kick now and then",
    frames: 40, loop: true,
    tracks: {
      plant: () => 0, rootY: () => 1.2,
      squash: () => 1.05, bend: () => -4, front: () => 5, head_pitch: () => 3,
      pitch: (f) => 3 * sin(2 * PI * f / 40),
      hind: (f) => 6 + 8 * max(0, sin(2 * PI * f / 20)) ** 3,
      ears: (f) => -6 + 3 * sin(2 * PI * f / 40 + 1),
    },
  },
  dangle_afraid: {
    note: "held while scared: curled up tight, ears pinned back, trembling, bursts of frantic kicking",
    frames: 48, loop: true, game: "held while scared",
    knobs: {
      ears: { v: 52, min: 20, max: 60, label: "ears back" },
      kick: { v: 16, min: 0, max: 30, label: "kicking" },
      tremble: { v: 1.2, min: 0, max: 4, step: 0.1, label: "tremble" },
    },
    tracks: {
      plant: () => 0, rootY: () => 1.2,
      squash: () => 0.96, bend: () => 8, ears: (f, k) => k.ears, ear_spread: () => -4,
      head_pitch: () => -8, front: () => -8, tail: () => -10,
      hind: (f, k) => -6 + ((f >= 6 && f < 18) || (f >= 30 && f < 36) ? k.kick * abs(sin(PI * f / 3)) : 0),
      pitch: (f, k) => k.tremble * sin(f * 2.9) + ((f >= 6 && f < 18) || (f >= 30 && f < 36) ? k.kick / 4 * sin(PI * f / 3) : 0),
      roll: (f, k) => k.tremble / 1.2 * sin(f * 3.7),
    },
  },
  dangle_playful: {
    note: "held while happy: hangs loose and stretched, swings, looks around, ears up and flopping with the swing",
    frames: 48, loop: true, game: "held while friendly or playful",
    knobs: {
      ears: { v: -18, min: -40, max: 20, label: "ears (− perk up)" },
      swing: { v: 5, min: 0, max: 20, label: "swing" },
    },
    tracks: {
      plant: () => 0, rootY: () => 1.2,
      squash: () => 1.07, bend: () => -6, ears: (f, k) => k.ears, head_pitch: () => 4,
      pitch: (f, k) => k.swing * sin(2 * PI * f / 48),
      ear_lag: (f) => -6 * cos(2 * PI * f / 48),
      head_yaw: (f) => 8 * sin(2 * PI * f / 48 + 1.2),
      hind: (f) => 8 + 4 * sin(2 * PI * f / 32),
      front: (f) => 6 + 2 * sin(2 * PI * f / 32 + 2),
      yaw: (f) => 4 * sin(2 * PI * f / 48),
      tail: (f) => 8 * flash(f, 30, 2),
    },
  },
  sprint: {
    note: "gallop cycle for sprinting: stretch and gather with the whole body, legs only a little",
    frames: 12, loop: true, game: "sprinting (ears)",
    knobs: {
      ears: { v: 36, min: 0, max: 60, label: "ears back" },
      bob: { v: 0.12, min: 0, max: 0.3, step: 0.01, label: "bob" },
    },
    tracks: {
      plant: () => 0,
      rootY: (f, k) => k.bob * sin(PI * (f % 12) / 12),
      squash: (f) => 1 + 0.05 * cos(2 * PI * f / 12),
      bend: (f) => -6 * cos(2 * PI * f / 12) + 2,
      hind: (f) => 12 * cos(2 * PI * f / 12),
      front: (f) => 10 * cos(2 * PI * f / 12 + PI),
      ears: (f, k) => k.ears + 4 * sin(2 * PI * f / 12),
      pitch: (f) => -5 + 3 * sin(2 * PI * f / 12),
    },
  },
};

for (const [n, c] of Object.entries(CLIPS)) c.name = n;

// ------------------------------------------------------------------ the game's animator
const spring = (x, k, d) => ({
  x, v: 0, k, d,
  step(target, dt) { this.v += ((target - this.x) * this.k - this.v * this.d) * dt; this.x += this.v * dt; return this.x; },
});

export class Animator {
  constructor() {
    this.ears = spring(0, 200, 17);       // follow-through: they trail on take-off and flop on landing
    this.turn = spring(0, 260, 30);       // 0 facing left .. 180 facing right
    this.kick = spring(0, 300, 20);
    this.look = { pitch: spring(0, 60, 14), yaw: spring(0, 60, 14), roll: spring(0, 40, 12) };
    this.flop = spring(0, 120, 16);
  }

  // st: bunny2d state (window.bunny.state: physics, mood, what it's doing, cower / shiverAmp / wiggleAt);
  // env: { t (s, performance.now() / 1000), dt (s), head: [x, y] screen px of the head,
  // cursor: { x, y, speed (px/ms), still (ms), seen } }
  // returns { pose, turn } (turn: 0..180, see facingYaw in bunny3d.js)
  update(st, env) {
    const { t, dt, cursor } = env;
    const air = !st.held && (st.y < -0.5 || st.vy !== 0);
    const p = { plant: air || st.held ? 0 : 1 };
    let earT = { scared: 26, neutral: 0, friendly: -8 }[st.mood] ?? 0;
    const kp = knobValues("idle_playful");
    if (st.playful) earT = kp.ears;
    let lookPitch = 0, lookYaw = 0;          // where the head wants to point (from the cursor)

    // the cursor, as seen from the bunny's head
    const dx = cursor.x - env.head[0], dy = env.head[1] - cursor.y;     // dy > 0: above
    const dist = hypot(dx, dy);
    const ahead = dx * st.facing > 0;                                   // in front of its nose?
    const near = dist < 320 && cursor.seen;

    if (st.held) {                           // dangling: how depends on how it feels about you
      if (st.terrified || st.mood === "scared") {
        const k = knobValues("dangle_afraid");
        Object.assign(p, { squash: 0.96, bend: 8, head_pitch: -8, front: -8, tail: -10, ear_spread: -4,
          hind: -6 + k.kick * 0.9 * abs(sin(t * 9)), roll: k.tremble * sin(t * 40) });
        earT = k.ears;
      } else if (st.playful || st.mood === "friendly") {
        Object.assign(p, { squash: 1.07, bend: -6, head_pitch: 4, hind: 8 + 4 * sin(t * 6), front: 6 });
        lookYaw = 8 * sin(t * 1.3);
        earT = knobValues("dangle_playful").ears;
      } else Object.assign(p, { squash: 1.05, bend: -4, hind: 6 + 6 * max(0, sin(t * 4)) ** 3, front: 5 });
      p.pitch = deg(st.swing);
    } else if (st.asleep) {
      const k = knobValues("sleep");
      Object.assign(p, { squash: 0.93 + k.breath * sin(t * 2 * PI / 3), bend: 5, head_pitch: -8 });
      earT = k.ears;
    } else {
      p.squash = st.squash * (air ? 1 + min(0.08, abs(st.vy) / 9000) : 1);
      if (!air && !st.running) p.squash += 0.012 * sin(t * 2 * PI / 1.6);   // breathing
      if (!air && st.squash < 1) p.bend = min(15, (1 - st.squash) * 60);     // crouching / landing
      p.pitch = deg(st.spin) + deg(st.lean) * -st.facing;
      if (st.crouching && st.squash < 0.97 && near && dy > 20) {
        // charging a jump at the cursor: hind legs coil, ears go back, eyes on the target, it quivers
        const k = clamp((1 - st.squash) / 0.25, 0, 1);
        p.hind = -16 * k; p.front = -6 * k; p.tail = 10 * k;
        p.bend = 6 * k; p.roll = 1.5 * k * sin(t * 50);
        earT = 22 * k;
        lookPitch = clamp(deg(atan2(dy, abs(dx) + 20)), 0, 30);
      } else if (air) {                      // kick off with the hind legs, reach with the front paws when falling
        earT += st.vy < 0 ? 26 : -10;
        p.hind = st.vy < -120 ? clamp(-st.vy / 14, 0, 30) : -8;
        p.front = st.vy > 0 ? clamp(st.vy / 40, 0, 20) : -10;
        if (near && st.vy < 0 && dy > 0) lookPitch = clamp(deg(atan2(dy, abs(dx) + 20)), 0, 25);   // eyes on the cursor it leaps at
      }
      if (st.sprintTarget !== null) earT = knobValues("sprint").ears;
      if (st.binky === "twist") {            // a real twist instead of a flat rotation
        p.twist = deg(st.spin) * 0.9; p.roll = -deg(st.spin) * 0.3; lookYaw = -deg(st.spin) * 0.6; p.pitch = 0;
      }
      if (st.cower) {
        const k = knobValues("cower");
        Object.assign(p, { squash: k.low + 0.01 * k.shiver * sin(t * 30), bend: 6, head_pitch: -6, ear_spread: -6 });
        earT = k.ears;
      }
      if (st.shiverAmp > 0) p.roll = (p.roll || 0) + st.shiverAmp * 1.5 * sin(t * 60);
      if (st.eating) { p.head_pitch = -18 + knobValues("nibble").chew * sin(t * 25); p.bend = 8; }
      if (st.purring) { p.squash += 0.006 * sin(t * 70); p.head_pitch = 5; earT = -6; }

      // reacting to the cursor while on the ground
      const grounded = !air && !st.eating && !st.crouching;
      const watch = st.terrified ? 420 : 320;                           // how far off a scared bunny keeps tabs on it
      if (grounded && st.mood === "scared" && cursor.seen && dist < watch) {
        const k = 1 - dist / watch;
        earT = max(earT, 30 + 12 * k);                                  // ears flatten the closer it gets
        // never takes its eyes off you: the head tracks the cursor, kept low and tense, with a nervous
        // tremor; behind it (huddled facing the wall) it peeks back over its shoulder
        lookPitch = dy > 0 ? clamp(deg(atan2(dy, abs(dx) + 40)) * 0.4, 0, 14) : -3;
        if (!ahead) lookYaw = 45 * clamp(1.2 - abs(dx) / 300, 0.3, 1);
        lookYaw += (st.terrified ? 3 : 1.5) * k * sin(t * 37);
        lookPitch += (st.terrified ? 1.5 : 0.8) * k * sin(t * 29);
      } else if (grounded && near && !st.cower) {
        // look at it: up if it's above, over the shoulder (toward the viewer) if it's behind
        if (dy > 0) lookPitch = clamp(deg(atan2(dy, abs(dx) + 40)) * 0.45, 0, 18);
        if (!ahead && abs(dx) < 220) lookYaw = 40 * (1 - abs(dx) / 220);
        // curious: ears perk toward a slow cursor; a fast one makes them twitch back
        if (cursor.speed > 2) earT += 10; else earT -= 8 * (1 - dist / 320);
        // a friendly bunny sniffs a cursor that's resting close to its nose
        if (st.mood === "friendly" && ahead && dist < 90 && cursor.still > 400) {
          lookPitch += 2 * sin(t * 28); p.squash += 0.004 * sin(t * 28);
        }
      }
    }
    const w = t - (st.wiggleAt ?? -1e4) / 1000;                         // seconds since it last wiggled
    if (w < 0.5) { lookYaw += 14 * sin(w * 25) * (1 - w / 0.5); earT -= 6; }

    // ---- how it feels about you, in its posture (no face: it's the Stanford bunny)
    const focused = st.crouching || (air && near && st.playful);        // all business while aiming a jump
    const scared = st.terrified || st.mood === "scared";
    let tilt = 0, flop = 0;
    if (!air && !st.held && !st.asleep && !scared && !focused && !st.eating) {
      if (st.playful) {
        // playful: the idle_playful clip (tilt, ear twitches, a little bounce, tail flick), on top of the rest
        const c = sampleClip(CLIPS.idle_playful, (t * 30) % CLIPS.idle_playful.frames);
        tilt = c.head_roll;
        p.squash += c.squash - 1;
        p.tail = (p.tail || 0) + c.tail;
        p.ear_spread = c.ear_spread;
      } else if (st.mood === "friendly") {
        // friendly: relaxed and settled, ears eased back, slower, deeper breathing, a slight tilt
        p.squash -= 0.025; p.bend = (p.bend || 0) + 2;
        earT += 8; flop = 15;
        tilt = near ? 5 : 2;
      } else if (st.mood === "neutral") {
        // neutral: upright and alert
        p.squash += 0.015; p.bend = (p.bend || 0) - 3;
      }
    }
    if (st.held && (st.playful || st.mood === "friendly")) flop = 30;
    if (st.binky || st.purring) flop = 35;
    p.ear_flop = this.flop.step(flop, dt);
    p.head_roll = (p.head_roll || 0) + this.look.roll.step(tilt, dt);

    p.head_pitch = (p.head_pitch || 0) + this.look.pitch.step(lookPitch, dt);
    p.head_yaw = (p.head_yaw || 0) + this.look.yaw.step(lookYaw, dt);
    const neck = knobValues("neck");                                   // however it got there, the neck has limits
    p.head_yaw = soft(p.head_yaw, -neck.yaw, neck.yaw);
    p.head_pitch = soft(p.head_pitch, -neck.down, neck.up);
    p.head_roll = soft(p.head_roll, -neck.roll, neck.roll);
    p.ears = this.ears.step(earT, dt);
    p.ear_lag = clamp(-this.ears.v * 0.03, -12, 12);
    p.hind = this.kick.step(p.hind || 0, dt);
    const turn = this.turn.step(st.facing < 0 ? 0 : 180, dt);
    p.yaw = p.twist || 0; delete p.twist;
    return { pose: p, turn };
  }
}
