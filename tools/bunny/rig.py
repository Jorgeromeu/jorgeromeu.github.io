# Authoring side of the bunny rig: cleans the Stanford scan and paints the rig's vertex weights
# (no skeleton: smooth weights by region: ears, head, hind legs, front paws, tail, the flat bottom)
# and finds the pivots. build_rig.py writes the result to site/assets/bunny-rig.bin; posing happens
# at runtime in site/assets/bunny3d.js.
#
# Coordinates (after load()): +x forward (nose), +y up, z sideways; the feet touch y = 0, the body
# is ~1 unit tall and centred on x = 0. The camera looks at the bunny's -z side, so the nose points left
# on screen (like the old sprite). Angles are in degrees.
#
# Pure numpy, so it runs both in Blender's bundled Python and in a normal one.
import os
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
PLY = os.path.join(HERE, "mesh", "bunny", "reconstruction", "bun_zipper_res2.ply")



def load_scan(path=PLY):
    """The raw scan, cleaned: stray vertices dropped and surface bumps smoothed away."""
    with open(path) as f:
        lines = f.read().split("\n")
    h = lines.index("end_header")
    nv = int(next(l for l in lines if l.startswith("element vertex")).split()[-1])
    nf = int(next(l for l in lines if l.startswith("element face")).split()[-1])
    V = np.array([[float(t) for t in l.split()[:3]] for l in lines[h + 1:h + 1 + nv]])
    F = np.array([[int(t) for t in l.split()[1:4]] for l in lines[h + 1 + nv:h + 1 + nv + nf]])
    used = np.unique(F)                                # the scan has a few stray vertices no face uses
    remap = np.full(len(V), -1); remap[used] = np.arange(len(used))
    V, F = V[used], remap[F]
    return taubin(V, F), F


def normalise(V):
    """Nose to +x, feet on y = 0, 1 unit tall, centred on x = z = 0."""
    V = V * [-1, 1, -1]                                # turn 180 deg about y: nose -> +x
    lo, hi = V.min(0), V.max(0)
    c = np.array([(lo[0] + hi[0]) / 2, lo[1], (lo[2] + hi[2]) / 2])
    return (V - c) / (hi[1] - lo[1])


def taubin(V, F, iters=25, lam=0.5, mu=-0.53):
    """Taubin smoothing: removes small surface detail without shrinking the shape. Open boundary
    vertices (the holes in the scan's flat bottom) stay put."""
    E = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]])
    key = np.sort(E, 1)
    _, idx, cnt = np.unique(key[:, 0] * len(V) + key[:, 1], return_inverse=True, return_counts=True)
    boundary = np.zeros(len(V), bool)
    boundary[key[cnt[idx] == 1].ravel()] = True
    E = np.concatenate([E, E[:, ::-1]])
    deg = np.bincount(E[:, 0], minlength=len(V))[:, None].clip(1)
    V = V.copy()
    for i in range(iters):
        for f in (lam, mu):
            avg = np.zeros_like(V); np.add.at(avg, E[:, 0], V[E[:, 1]])
            d = avg / deg - V
            d[boundary] = 0
            V += f * d
    return V


def smooth(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0, 1)
    return t * t * (3 - 2 * t)


def unit(v):
    v = np.asarray(v, float); return v / np.linalg.norm(v)


class Rig:
    # landmarks in the normalised rest pose (read off orthographic projections of the mesh)
    NECK = np.array([0.14, 0.55, 0.0])
    HIP = np.array([-0.18, 0.36, 0.0])
    SHOULDER = np.array([0.24, 0.36, 0.0])
    TAIL_BASE = np.array([-0.42, 0.25, 0.0])
    CENTER = np.array([-0.03, 0.45, 0.0])   # flips and turns rotate about this

    def __init__(self, V, F):
        self.V, self.F = V, F
        x, y, z = self.V.T
        self.ears = self.find_ears()
        self.m_ear = np.maximum(*[e["m"] for e in self.ears])
        self.w_head = np.maximum(smooth(0.08, 0.22, x) * smooth(0.40, 0.55, y), self.m_ear)
        self.w_front_half = smooth(-0.25, 0.30, x)
        for e in self.ears:                              # ears bend with the spine as one piece
            fh = smooth(-0.25, 0.30, e["root"][0])
            self.w_front_half = self.w_front_half * (1 - e["m"]) + fh * e["m"]
        self.w_hind = smooth(0.34, 0.08, y) * smooth(0.12, -0.08, x)
        self.w_front = smooth(0.30, 0.10, y) * smooth(0.12, 0.25, x)
        self.w_tail = smooth(-0.36, -0.46, x) * smooth(0.40, 0.30, y)
        self.w_ground = smooth(0.12, 0.03, y)            # the flat bottom: kept on the floor by `plant`

    def find_ears(self):
        """The ears are the thin flaps on top of the head: a vertex belongs to an ear when a surface
        facing the other way lies just behind it (the skull is much thicker). They are split in two;
        each ear gets a root, a direction (PCA), a membership weight m (moves rigidly with the head)
        and a bend weight that grows from 0 at its root, so ears bend instead of shearing the skull."""
        V, F = self.V, self.F
        N = np.zeros_like(V)
        fn = np.cross(V[F[:, 1]] - V[F[:, 0]], V[F[:, 2]] - V[F[:, 0]])
        for i in range(3): np.add.at(N, F[:, i], fn)
        N /= np.linalg.norm(N, axis=1, keepdims=True) + 1e-12
        up = np.where(V[:, 1] > 0.6)[0]
        P, Nu = V[up], N[up]
        D = np.linalg.norm(P[:, None] - P[None], axis=2)
        facing = (Nu @ Nu.T) < -0.3
        behind = ((P[None] - P[:, None]) * Nu[:, None]).sum(2) < 0
        D[~(facing & behind)] = 9
        Dmin = np.full(len(V), 9.0); Dmin[up] = D.min(1)
        thin = smooth(0.11, 0.06, Dmin)
        E = np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]); E = np.concatenate([E, E[:, ::-1]])
        deg = np.bincount(E[:, 0], minlength=len(V)).clip(1)
        # the rims of the ears have no surface behind them; grow the selection over them (but never
        # into thick parts like the skull)
        sel = thin > 0.5
        rim_ok = (Dmin > 5) | (Dmin < 0.16)
        for _ in range(4):
            grow = np.zeros(len(V), bool); grow[E[sel[E[:, 1]], 0]] = True
            sel |= grow & rim_ok & (V[:, 1] > 0.7)
        thin = np.maximum(thin, sel.astype(float))
        for _ in range(3):                                # soften the edge of the selection
            avg = np.zeros(len(V)); np.add.at(avg, E[:, 0], thin[E[:, 1]])
            thin = 0.5 * thin + 0.5 * avg / deg
        # two ears: 2-means on the core of the selection
        core = np.where(thin > 0.5)[0]
        Q = V[core]
        c = np.array([Q[Q[:, 2].argmax()], Q[Q[:, 0].argmin()]])
        for _ in range(20):
            lab = np.argmin(((Q[:, None] - c[None]) ** 2).sum(-1), 1)
            c = np.array([Q[lab == k].mean(0) for k in range(2)])
        ears = []
        for k in range(2):
            C = Q[lab == k]; mu = C.mean(0)
            ax = np.linalg.svd(C - mu)[2][0]
            if ax[1] < 0: ax = -ax
            t0 = np.percentile((C - mu) @ ax, 3)
            ears.append(dict(root=mu + ax * t0, axis=ax))
        ears.sort(key=lambda e: -e["root"][2])            # far ear (upright, away from the camera) first
        # each vertex belongs to the ear whose axis line is nearest
        dist = []
        for e in ears:
            Pv = V - e["root"]; t = Pv @ e["axis"]
            dist.append(np.linalg.norm(Pv - np.outer(t, e["axis"]), axis=1))
        nearest = np.argmin(dist, 0)
        # ears swing in the side view, each about its own hinge, by the same angle, so the pair keeps the
        # scan's silhouette (one upright, one leaning back). The back one already lies low, so it goes
        # back less (or it would sink into the body).
        for k, e in enumerate(ears):
            t = (V - e["root"]) @ e["axis"]
            e["m"] = thin * (nearest == k) * smooth(-0.04, 0.0, t)
            e["root"] = e["root"] - e["axis"] * 0.03     # hinge just inside the skull
            # nearly rigid: only a short hinge at the base, so the ear swings instead of stretching
            e["bend"] = e["m"] * smooth(0.0, 0.08, t)
            e["tip"] = e["m"] * smooth(0.18, 0.36, t)    # ear_lag: a gentle curl of the outer half
            e["back_gain"] = (1.0, 0.4)[k]
            e["spread"] = (1, -1)[k]
        return ears
