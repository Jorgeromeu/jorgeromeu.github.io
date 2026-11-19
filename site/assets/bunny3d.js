// The 3D Stanford bunny at runtime: loads the committed asset (bunny-rig.bin: mesh + rig, made by
// tools/bunny/build_rig.py), poses it, and draws it with a tiny WebGL renderer (no libraries).
//
//   const rig = await loadRig("/assets/bunny-rig.bin");
//   const view = new BunnyView(canvas, rig);
//   view.draw(pose, { x, floor, unit });   // pose: see POSE; x/floor: canvas px of the feet; unit: px per bunny height
//
// Coordinates: +x is the nose, +y up, z sideways; the feet are at y = 0 and the bunny is 1 unit tall.
// The camera looks at its -z side, so with yaw 0 the nose points left on screen (like the old sprite).

// Pose parameters (angles in degrees). Animations set some of these; the rest stay at rest.
export const POSE = {
  squash: 1,       // <1 squashed (bulges sideways), >1 stretched; keeps volume
  plant: 1,        // 1 = the flat bottom stays on the floor; 0 in the air
  bend: 0,         // spine: + curls the front half down (crouch), - arches back
  head_pitch: 0,   // + looks up
  head_yaw: 0,     // + turns the head toward the viewer
  head_roll: 0,
  ears: 0,         // + swing back (~40 = laid back), - perk up and forward
  ear_flop: 0,     // the long ear only: + its outer half droops (a floppy tip: relaxed, playful)
  ear_spread: 0,   // + ears tilt apart sideways
  ear_lag: 0,      // the outer half of the ears curls (follow-through)
  hind: 0,         // + hind legs kick out backwards, - tuck under
  front: 0,        // + front paws reach forward/down, - tuck
  tail: 0,         // + flicks up
  yaw: 0,          // whole body about the vertical: 180 = facing right; 90 = facing the viewer
  pitch: 0,        // whole body in the screen plane; + = nose up (backflip direction)
  roll: 0,         // whole body about its long axis
  rootX: 0,        // offset in bunny units (+x = toward its nose at yaw 0), rootY: height above the floor
  rootY: 0,
};

// ------------------------------------------------------------------ asset
export async function loadRig(url) {
  const buf = await (await fetch(url)).arrayBuffer();
  if (new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== "BNY1") throw new Error("not a bunny rig");
  const hlen = new DataView(buf).getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hlen)));
  let off = 8 + hlen;
  const n = h.vertices, nf = h.faces;
  const q = new Int16Array(buf, off, n * 3); off += Math.ceil(n * 6 / 4) * 4;
  const faces = new Uint16Array(buf, off, nf * 3); off += Math.ceil(nf * 6 / 4) * 4;
  const w = {};
  for (const name of h.channels) {
    const c = new Uint8Array(buf, off, n); off += n;
    w[name] = Float32Array.from(c, (v) => v / 255);
  }
  const rest = Float32Array.from(q, (v) => (v / 32767) * h.posScale);
  return new Rig({ ...h, rest, faces: Uint16Array.from(faces), w });
}

const smooth = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const AX = { x: [1, 2], y: [2, 0], z: [0, 1] };
function rotAxis(V, k, w, pivot, axis, deg) {     // rotate vertex k about pivot around a coordinate axis by deg * w
  if (!w || !deg) return;
  const a = (deg * Math.PI / 180) * w, c = Math.cos(a), s = Math.sin(a);
  const [i, j] = AX[axis];
  const pi = V[3 * k + i] - pivot[i], pj = V[3 * k + j] - pivot[j];
  V[3 * k + i] = pivot[i] + c * pi - s * pj;
  V[3 * k + j] = pivot[j] + s * pi + c * pj;
}
function rot(axis, deg) {
  const a = deg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  if (axis === "x") return [[1, 0, 0], [0, c, -s], [0, s, c]];
  if (axis === "y") return [[c, 0, s], [0, 1, 0], [-s, 0, c]];
  return [[c, -s, 0], [s, c, 0], [0, 0, 1]];
}
const mul = (A, B) => A.map((r) => [0, 1, 2].map((j) => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));

// ------------------------------------------------------------------ rig
export class Rig {
  constructor(d) {
    Object.assign(this, d);
    this.n = d.vertices;
    this.ears = d.ears.map((e) => ({ ...e, m: d.w[e.m], bend: d.w[e.bend], tip: d.w[e.tip] }));
    this.frontHalfRoot = this.ears.map((e) => smooth(-0.25, 0.30, e.root[0]));
    this.V = new Float64Array((this.n + this.ears.length) * 3);
    this.S = new Float64Array(this.V.length);
    this.adj = neighbours(this.n, d.faces);
  }

  // fills `out` (Float32Array, n*3) with the posed vertices
  pose(params, out = new Float32Array(this.n * 3)) {
    const q = { ...POSE, ...params };
    const n = this.n, ne = this.ears.length, V = this.V, W = this.w;
    V.set(this.rest);
    this.ears.forEach((e, i) => V.set(e.root, 3 * (n + i)));   // the ear roots ride along as extra points
    const { neck, hip, shoulder, tail, center } = this.pivots;

    // ears: rigid flaps swinging about a hinge at their root (same angle for both, so the pair keeps
    // its silhouette; the one lying back goes back less)
    this.ears.forEach((e) => {
      const lagPivot = [0, 1, 2].map((d) => e.root[d] + e.axis[d] * 0.18);
      const swing = q.ears * (q.ears > 0 ? e.back_gain : 1);
      const curl = q.ear_lag + (e === this.ears[1] ? q.ear_flop : 0);
      for (let k = 0; k < n; k++) {
        if (!e.m[k]) continue;
        rotAxis(V, k, e.tip[k], lagPivot, "z", curl);
        rotAxis(V, k, e.bend[k], e.root, "z", swing);
        rotAxis(V, k, e.bend[k], e.root, "x", e.spread * q.ear_spread);
      }
    });
    for (let k = 0; k < n + ne; k++) {
      const wh = k < n ? W.head[k] : 1;
      rotAxis(V, k, wh, neck, "z", q.head_pitch);
      rotAxis(V, k, wh, neck, "y", q.head_yaw);
      rotAxis(V, k, wh, neck, "x", q.head_roll);
      if (k < n) {
        rotAxis(V, k, W.hind[k], hip, "z", -q.hind);
        rotAxis(V, k, W.front[k], shoulder, "z", q.front);
        rotAxis(V, k, W.tail[k], tail, "z", -q.tail);
      }
      rotAxis(V, k, k < n ? W.front_half[k] : this.frontHalfRoot[k - n], center, "z", -q.bend);
    }
    // plant: the bottom goes back to its rest height and nothing sinks below the floor
    if (q.plant > 1e-6) {
      for (let k = 0; k < n; k++) {
        const gw = q.plant * W.ground[k];
        const y = V[3 * k + 1] * (1 - gw) + this.rest[3 * k + 1] * gw;
        V[3 * k + 1] = y + q.plant * Math.max(-y, 0);
      }
    }
    // squash & stretch about the feet, keeping volume; the ears just move with their root
    const s = q.squash;
    if (Math.abs(s - 1) > 1e-6) {
      const S = this.S;
      for (let k = 0; k < n + ne; k++) {
        const yy = Math.min(1.05, Math.max(0, V[3 * k + 1]));
        const b = 1 + (1 / Math.sqrt(s) - 1) * (0.6 + 0.8 * Math.sin(Math.PI * yy / 1.05));
        S[3 * k] = V[3 * k] * b; S[3 * k + 1] = V[3 * k + 1] * s; S[3 * k + 2] = V[3 * k + 2] * b;
      }
      this.ears.forEach((e, i) => {
        const r = 3 * (n + i);
        const sx = S[r] - V[r], sy = S[r + 1] - V[r + 1], sz = S[r + 2] - V[r + 2];
        for (let k = 0; k < n; k++) {
          const m = e.m[k];
          if (!m) continue;
          S[3 * k] = S[3 * k] * (1 - m) + (V[3 * k] + sx) * m;
          S[3 * k + 1] = S[3 * k + 1] * (1 - m) + (V[3 * k + 1] + sy) * m;
          S[3 * k + 2] = S[3 * k + 2] * (1 - m) + (V[3 * k + 2] + sz) * m;
        }
      });
      V.set(S);
    }
    // whole body
    const R = mul(mul(rot("y", q.yaw), rot("z", q.pitch)), rot("x", q.roll));
    for (let k = 0; k < n; k++) {
      const x = V[3 * k] - center[0], y = V[3 * k + 1] - center[1], z = V[3 * k + 2] - center[2];
      out[3 * k] = R[0][0] * x + R[0][1] * y + R[0][2] * z + center[0] + q.rootX;
      out[3 * k + 1] = R[1][0] * x + R[1][1] * y + R[1][2] * z + center[1] + q.rootY;
      out[3 * k + 2] = R[2][0] * x + R[2][1] * y + R[2][2] * z + center[2];
    }
    return out;
  }
}

export function normals(pos, faces, out = new Float32Array(pos.length)) {
  out.fill(0);
  for (let f = 0; f < faces.length; f += 3) {
    const a = 3 * faces[f], b = 3 * faces[f + 1], c = 3 * faces[f + 2];
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;   // area weighted
    for (const i of [a, b, c]) { out[i] += nx; out[i + 1] += ny; out[i + 2] += nz; }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i], out[i + 1], out[i + 2]) || 1;
    out[i] /= l; out[i + 1] /= l; out[i + 2] /= l;
  }
  return out;
}

// Vertex neighbours (from the triangles), as CSR: the neighbours of k are idx[start[k] .. start[k+1]).
function neighbours(n, faces) {
  const sets = Array.from({ length: n }, () => new Set());
  for (let f = 0; f < faces.length; f += 3) {
    const a = faces[f], b = faces[f + 1], c = faces[f + 2];
    sets[a].add(b).add(c); sets[b].add(a).add(c); sets[c].add(a).add(b);
  }
  const start = new Uint32Array(n + 1);
  for (let k = 0; k < n; k++) start[k + 1] = start[k] + sets[k].size;
  const idx = new Uint32Array(start[n]);
  sets.forEach((s, k) => idx.set([...s], start[k]));
  return { start, idx };
}
// Blurs the normals over the surface (each pass: average with the neighbours). The scan is lumpy and,
// with the bunny ~35 px tall, has several triangles per pixel: raw normals shade it blotchy and
// shimmer as it moves. Smoothed normals give soft shading like the old sprite; the outline stays exact.
export function smoothNormals(nor, adj, passes = 2, tmp = new Float32Array(nor.length)) {
  const { start, idx } = adj, n = start.length - 1;
  for (let p = 0; p < passes; p++) {
    for (let k = 0; k < n; k++) {
      let x = nor[3 * k], y = nor[3 * k + 1], z = nor[3 * k + 2];
      for (let e = start[k]; e < start[k + 1]; e++) { const j = 3 * idx[e]; x += nor[j]; y += nor[j + 1]; z += nor[j + 2]; }
      const l = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
      tmp[3 * k] = x * l; tmp[3 * k + 1] = y * l; tmp[3 * k + 2] = z * l;
    }
    nor.set(tmp);
  }
  return nor;
}

// Turning around: `turn` goes 0 (facing left) .. 180 (facing right). With the mirror trick the bunny
// only ever rotates up to facing the viewer (90) and the second half is drawn mirrored, so we always
// see the same side of it (like the sprite) and the light never ends up on its other side.
export function facingYaw(turn, mirrorTrick = true) {
  if (!mirrorTrick || turn <= 90) return { yaw: turn, mirror: false };
  return { yaw: 180 - turn, mirror: true };
}

// ------------------------------------------------------------------ renderer
// Flat, soft clay: mostly even sky light plus a faint key from above, like the old sprite.
const VS = `
attribute vec3 aPos; attribute vec3 aNor;
uniform vec2 uSize; uniform vec3 uPlace; uniform float uTilt; uniform float uMirror;
varying vec3 vN;
void main() {
  float c = cos(uTilt), s = sin(uTilt);                  // seen a touch from above
  vec3 p = vec3(aPos.x, c * aPos.y - s * aPos.z, s * aPos.y + c * aPos.z);
  vN = vec3(aNor.x, c * aNor.y - s * aNor.z, s * aNor.y + c * aNor.z);
  vec2 px = vec2(uPlace.x - uMirror * p.x * uPlace.z, uPlace.y - p.y * uPlace.z);   // camera on -z: +x is screen left
  vN.x *= uMirror;                                       // mirrored: so is the shading, the light stays put
  gl_Position = vec4(px.x / uSize.x * 2.0 - 1.0, 1.0 - px.y / uSize.y * 2.0, p.z * 0.25, 1.0);
}`;
const FS = `
precision mediump float;
uniform vec3 uColor;
varying vec3 vN;
void main() {
  vec3 n = normalize(vN);
  if (n.z > 0.0) n = -n;                                  // two-sided: inside of the open bottom
  float sky = 0.5 + 0.5 * n.y;
  float key = max(dot(n, normalize(vec3(-0.25, 0.8, -0.55))), 0.0);
  gl_FragColor = vec4(uColor * (0.78 + 0.14 * sky + 0.16 * key), 1.0);
}`;

export class BunnyView {
  // smooth: passes of smoothNormals (0 = the raw scan's normals)
  constructor(canvas, rig, { color = [0.64, 0.62, 0.585], tilt = -6, smooth = 4 } = {}) {
    this.canvas = canvas; this.rig = rig; this.color = color; this.tilt = tilt * Math.PI / 180; this.smooth = smooth;
    const gl = this.gl = canvas.getContext("webgl", { alpha: true, antialias: true, premultipliedAlpha: true });
    if (!gl) throw new Error("no WebGL");
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const prog = this.prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    this.u = Object.fromEntries(["uSize", "uPlace", "uTilt", "uColor", "uMirror"].map((k) => [k, gl.getUniformLocation(prog, k)]));
    this.pos = new Float32Array(rig.n * 3); this.nor = new Float32Array(rig.n * 3); this.tmp = new Float32Array(rig.n * 3);
    this.bPos = gl.createBuffer(); this.bNor = gl.createBuffer();
    this.bIdx = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bIdx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, rig.faces, gl.STATIC_DRAW);
    gl.enable(gl.DEPTH_TEST);
  }

  // draws the bunny in `pose` with its feet at canvas px (x, floor), `unit` px per bunny height;
  // mirror: draw it flipped left-right (see facingYaw)
  draw(pose, { x, floor, unit, mirror = false, clear = true }) {
    const { gl, canvas, rig } = this;
    const dpr = devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    if (clear) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); }
    rig.pose(pose, this.pos);
    normals(this.pos, rig.faces, this.nor);
    if (this.smooth) smoothNormals(this.nor, rig.adj, this.smooth, this.tmp);
    gl.useProgram(this.prog);
    for (const [buf, data, name] of [[this.bPos, this.pos, "aPos"], [this.bNor, this.nor, "aNor"]]) {
      const loc = gl.getAttribLocation(this.prog, name);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 3, gl.FLOAT, false, 0, 0);
    }
    gl.uniform2f(this.u.uSize, w, h);
    gl.uniform3f(this.u.uPlace, x, floor, unit);
    gl.uniform1f(this.u.uTilt, this.tilt);
    gl.uniform1f(this.u.uMirror, mirror ? -1 : 1);
    gl.uniform3fv(this.u.uColor, this.color);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.bIdx);
    gl.drawElements(gl.TRIANGLES, rig.faces.length, gl.UNSIGNED_SHORT, 0);
  }
}
