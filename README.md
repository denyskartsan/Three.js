# GOOBERS

Seamless blend-shell critters — primitive shapes fused into one smooth body by
an SDF vertex shader, with fully procedural animation. Three.js, no assets,
no skinning, no raymarching.

```bash
npm install
npm run dev
```

Drag to orbit · click the ground to spawn a goober · click a goober to reroll
it · press **R** to reroll everyone.

## The technique: SDF blend-shell

Every character is a pile of **round-cone primitives** (capsules whose ends
can have different radii) — a body, a head, leg segments, ears, tails. Each
primitive gets an instanced "shell": one shared canonical capsule mesh
(`src/goobers/geometry.js`), re-fitted around its primitive in the vertex
shader.

The magic is in `src/goobers/shader.js`:

1. **Wrap** — the canonical capsule is fitted around its primitive, inflated
   past the maximum smooth-min bulge.
2. **Snap** — every vertex sphere-traces along the inward shell normal onto
   the **smooth-min surface of all primitives combined**. Where shapes
   overlap, both shells converge onto the same blended isosurface, so seams
   simply cease to exist.
3. **Normals from the SDF gradient** — lighting flows continuously across
   joins.
4. **Colors blend by SDF proximity** — soft gradients at every join, free.
5. **Outlines** project onto a positive iso-offset surface of the same SDF
   (drawn back-facing) — no inverted-hull artifacts in concave joints.
6. **Buried geometry tucks itself under the skin** — vertices that start
   inside another primitive march to a shallow inset surface instead of
   popping out. The tuck depth adapts to the primitive's own radius so thin
   parts (antennae, legs) never chase a surface that doesn't exist.
7. **Thin parts cap their blend radius** (per-primitive smin `k`) so they
   don't dissolve into the body.

It's ordinary mesh rendering — one draw call per goober per pass, cost is
per-vertex, not per-pixel. That's what makes it mobile-friendly.

## Procedural animation, no clips

`src/goobers/goober.js` + `src/goobers/rig.js`:

- **Walkers (2 / 4 / 6 legs)** — one phase-driven reactive stepping system:
  feet are world-locked in stance, swing to predicted landings with an arc,
  analytic 2-bone IK bends the knees (forward for bipeds, back for
  quadrupeds, up-and-out for insects). Alternate / trot / tripod gaits are
  just per-leg phase offsets in the spec.
- **Hoppers** — a squash-and-stretch state machine: rest → aim → windup
  (anticipation squash) → ballistic hop (stretch by velocity) → landing
  splat.
- **Flyers** — hover with sinusoidal bob, seek targets with pendulum banking
  (the bag hangs against acceleration), propeller spin.
- **Tails, ears, antennae** are physics ropes whose segments are SDF
  primitives too — they stay seamlessly fused while they flop.
- Blob shadows, footstep dust, landing puffs, breathing, blinking,
  look-around, spawn pop — the juice layer.

## A character is ~15 lines of JSON

`src/goobers/spec.js` generates specs like:

```json
{
  "archetype": "quad",
  "size": 1.1,
  "palette": { "body": [0.94, 0.45, 0.38], "limb": "…", "accent": "…" },
  "body": { "len": 0.68, "r": 0.2, "rump": 1.15, "hipY": 0.47 },
  "head": { "r": 0.16, "neck": 0.22, "snout": { "len": 0.18, "r": 0.07 } },
  "legs": { "r1": 0.05, "r2": 0.04, "foot": 0.06, "spread": 0.15 },
  "ears": { "style": "fox", "len": 0.18, "r": 0.05 },
  "tail": { "segs": 3, "len": 0.45, "r": 0.06, "brush": true },
  "gait": { "stride": 0.65, "stepH": 0.15, "phases": [0, 0.5, 0.5, 0] }
}
```

Anything that can emit a spec — including an LLM — can mint endless new
critters that always come out seamless and hand-sculpted-looking.

## Dev scripts

Headless-Chrome helpers (need `npm run dev` on port 5199):

- `node scripts/screenshot.mjs <outDir>` — wide shots + console errors
- `node scripts/closeup.mjs <outDir>` — camera parked at each goober
- `node scripts/validate.mjs <outDir>` — FPS probe + interaction smoke test
- `node scripts/burst.mjs <outDir>` — rapid frames of the walking quad
- `node scripts/record.mjs <outDir> [secs]` — webm recording
