# Bunny rig

The 3D bunny on the site is the real Stanford bunny mesh, posed live in the browser.

- `site/assets/bunny-rig.bin`: **the asset** (committed): the cleaned, decimated mesh plus its rig:
  vertex weights per region (head, each ear, spine, hind legs, front paws, tail, flat bottom), the
  ear hinges and the pivots. About 100 KB (65 KB gzipped).
- `site/assets/bunny3d.js`: loads the asset, poses it (`POSE` lists the parameters) and draws it
  with a small WebGL renderer.
- `site/assets/bunny-anims.js`: the animations: authored clips (keyframes) and the `Animator`, which
  turns the game's state and the cursor into a pose every frame.
- `site/bunny-lab/`: dev pages: the clips, the rig (weights and pose sliders) and a playground with
  the site's bunny in 3D. `npm run dev`, then open `/bunny-lab/`.

This folder only builds the asset. Run it when changing the rig, check the result in the lab's Rig
tab, and commit `bunny-rig.bin`:

```sh
npm run bunny:rig       # python3 tools/bunny/build_rig.py
```

- `build_rig.py`: Stanford scan -> drop stray vertices -> smooth away surface bumps -> decimate
  (Blender, via `decimate_blender.py`) -> normalise -> weights and pivots -> binary file.
- `rig.py`: the weight painting: ears are found as the thin flaps on the head (a surface facing the
  other way lies just behind them, unlike the skull), split in two, each with a hinge and direction.

Needs Python 3 with numpy and Blender on the PATH (tested with 2.82). The scan is downloaded from
the Stanford 3D Scanning Repository on the first run (into `mesh/`, not committed).
