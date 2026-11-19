# Builds the bunny asset: site/assets/bunny-rig.bin (mesh + rig), which is committed.
# Run it only when changing the rig (it needs Blender on the PATH, for the decimation):
#   python3 tools/bunny/build_rig.py
# then look at it in the lab (Rig tab) and commit the .bin.
#
# Steps: Stanford scan (bun_zipper_res2, downloaded on first run) -> drop stray vertices -> smooth away
# the scan's surface bumps -> decimate -> normalise (nose +x, feet on y = 0, 1 unit tall) -> weights
# and pivots (rig.py) -> quantised binary.
#
# File format (little endian): "BNY1", uint32 header length, header JSON (utf-8, padded to 4 bytes),
# then the buffers the header lists: positions int16 xyz (value / 32767 * posScale), faces uint16,
# and one uint8 weight channel per name in header.channels (n bytes each, 0..255 -> 0..1).
import io, json, os, struct, subprocess, sys, tarfile, tempfile, urllib.request
import numpy as np
import rig

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "..", "site", "assets", "bunny-rig.bin")
RATIO = 0.42            # decimation: ~16k -> ~7k triangles (plenty at 35 px, still smooth in the lab)
POS_SCALE = 1.1


def fetch():
    if os.path.exists(rig.PLY): return
    print("downloading the Stanford bunny...")
    data = urllib.request.urlopen("http://graphics.stanford.edu/pub/3Dscanrep/bunny.tar.gz").read()
    with tarfile.open(fileobj=io.BytesIO(data)) as t:
        t.extractall(os.path.join(HERE, "mesh"), members=[m for m in t.getmembers() if m.name.startswith("bunny/reconstruction/")])


def decimate(V, F):
    with tempfile.TemporaryDirectory() as d:
        src, dst = os.path.join(d, "in.npz"), os.path.join(d, "out.npz")
        np.savez(src, V=V, F=F)
        subprocess.run(["blender", "-b", "-P", os.path.join(HERE, "decimate_blender.py"), "--", src, dst, str(RATIO)],
                       check=True, stdout=subprocess.DEVNULL)
        r = np.load(dst)
        return r["V"], r["F"]


def main():
    fetch()
    V, F = rig.load_scan()
    V, F = decimate(V, F)
    V = rig.normalise(V)
    R = rig.Rig(V, F)
    far, near = R.ears
    channels = {
        "head": R.w_head, "ear": R.m_ear, "front_half": R.w_front_half, "hind": R.w_hind,
        "front": R.w_front, "tail": R.w_tail, "ground": R.w_ground,
        "ear0_m": far["m"], "ear0_bend": far["bend"], "ear0_tip": far["tip"],
        "ear1_m": near["m"], "ear1_bend": near["bend"], "ear1_tip": near["tip"],
    }
    vec = lambda v: [round(float(t), 5) for t in v]
    header = dict(
        version=1, vertices=len(V), faces=len(F), posScale=POS_SCALE, channels=list(channels),
        pivots=dict(neck=vec(R.NECK), hip=vec(R.HIP), shoulder=vec(R.SHOULDER), tail=vec(R.TAIL_BASE), center=vec(R.CENTER)),
        ears=[dict(root=vec(e["root"]), axis=vec(e["axis"]), back_gain=e["back_gain"], spread=e["spread"],
                   m=f"ear{i}_m", bend=f"ear{i}_bend", tip=f"ear{i}_tip") for i, e in enumerate(R.ears)],
        source="Stanford bunny (bun_zipper_res2), smoothed and decimated; built by tools/bunny/build_rig.py",
    )
    hj = json.dumps(header, separators=(",", ":")).encode()
    hj += b" " * (-len(hj) % 4)
    pos = np.round(V / POS_SCALE * 32767).clip(-32767, 32767).astype("<i2").tobytes()
    pos += b"\0" * (-len(pos) % 4)
    faces = F.astype("<u2").tobytes()
    faces += b"\0" * (-len(faces) % 4)
    weights = b"".join(np.round(np.clip(w, 0, 1) * 255).astype(np.uint8).tobytes() for w in channels.values())
    blob = b"BNY1" + struct.pack("<I", len(hj)) + hj + pos + faces + weights
    with open(OUT, "wb") as f: f.write(blob)
    print(f"{os.path.relpath(OUT)}: {len(V)} vertices, {len(F)} triangles, {len(blob) / 1024:.0f} KB; "
          f"ear vertices: {int((far['m'] > 0.5).sum())} + {int((near['m'] > 0.5).sum())}")


if __name__ == "__main__":
    sys.exit(main())
