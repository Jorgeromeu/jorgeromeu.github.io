# Helper for build_rig.py: decimates a mesh with Blender's "collapse" decimate modifier.
#   blender -b -P decimate_blender.py -- in.npz out.npz ratio
import sys
import bpy
import numpy as np

src, dst, ratio = sys.argv[sys.argv.index("--") + 1:]
d = np.load(src)
bpy.ops.wm.read_factory_settings(use_empty=True)
me = bpy.data.meshes.new("m")
me.from_pydata(d["V"].tolist(), [], d["F"].tolist())
ob = bpy.data.objects.new("m", me)
bpy.context.scene.collection.objects.link(ob)
bpy.context.view_layer.objects.active = ob
mod = ob.modifiers.new("dec", "DECIMATE")
mod.decimate_type = "COLLAPSE"
mod.ratio = float(ratio)
mod.use_collapse_triangulate = True
bpy.ops.object.modifier_apply(modifier="dec")
me = ob.data
V = np.zeros(len(me.vertices) * 3); me.vertices.foreach_get("co", V)
F = np.zeros(len(me.polygons) * 3, dtype=np.int64); me.polygons.foreach_get("vertices", F)
np.savez(dst, V=V.reshape(-1, 3), F=F.reshape(-1, 3))
