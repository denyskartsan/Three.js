import * as THREE from 'three';

// ---------------------------------------------------------------------------
// A goober is a small JSON spec — proportions, palette, decorations — and the
// rig turns it into fused SDF primitives. Anything (including an LLM) that
// can emit ~15 lines of JSON can mint a new critter and it will always come
// out seamless and hand-sculpted-looking.
// ---------------------------------------------------------------------------

export const ARCHETYPES = ['biped', 'quad', 'hexa', 'hopper', 'flyer'];

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const frac = (x) => x - Math.floor(x);

function hsl(h, s, l) {
  // raw HSL: our shaders output color as authored, no colorspace conversion
  const c = new THREE.Color().setHSL(frac(h), Math.min(1, Math.max(0, s)), Math.min(1, Math.max(0, l)), THREE.LinearSRGBColorSpace);
  return [c.r, c.g, c.b];
}

function makePalette(rng, hueOverride) {
  // soft-saturated storybook pastels, like the reference: coral, tangerine,
  // sky, bubblegum, grape...
  const h = hueOverride ?? rng();
  const s = 0.52 + rng() * 0.24;
  const l = 0.58 + rng() * 0.12;
  const accentShift = [0.42, 0.5, -0.38, 0.12][Math.floor(rng() * 4)];
  return {
    body: hsl(h, s, l),
    belly: hsl(h + 0.02, s * 0.55, l * 1.18),
    limb: hsl(h + (rng() - 0.5) * 0.06, s * 0.92, l * 0.78),
    accent: hsl(h + accentShift, 0.5 + rng() * 0.25, 0.42 + rng() * 0.2),
    dark: hsl(h + 0.02, 0.45, 0.24),
  };
}

const rr = (rng, a, b) => a + rng() * (b - a);
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const chance = (rng, p) => rng() < p;

export function generateSpec(seed, archetype, hue) {
  const rng = mulberry32(seed);
  // warm up: consecutive integer seeds correlate on their first few draws
  for (let i = 0; i < 4; i++) rng();
  if (!archetype) archetype = pick(rng, ARCHETYPES);
  const p = makePalette(rng, hue);

  const spec = {
    seed,
    archetype,
    size: rr(rng, 0.85, 1.25),
    palette: p,
    k: rr(rng, 0.09, 0.14), // body blend radius
    kThin: 0.045, // capped blend for skinny parts so they don't dissolve
    eyes: { r: rr(rng, 0.05, 0.075), sep: rr(rng, 0.38, 0.62), up: rr(rng, 0.1, 0.3), pupil: rr(rng, 0.45, 0.6) },
    speed: 1,
  };

  switch (archetype) {
    case 'quad': {
      spec.body = { len: rr(rng, 0.58, 0.78), r: rr(rng, 0.17, 0.23), rump: rr(rng, 1.0, 1.25), hipY: rr(rng, 0.42, 0.52) };
      spec.head = { r: rr(rng, 0.14, 0.18), neck: rr(rng, 0.18, 0.28), snout: chance(rng, 0.8) ? { len: rr(rng, 0.14, 0.24), r: rr(rng, 0.06, 0.085) } : null };
      spec.legs = { r1: rr(rng, 0.045, 0.06), r2: rr(rng, 0.035, 0.05), foot: rr(rng, 0.05, 0.07), spread: rr(rng, 0.13, 0.17), stance: rr(rng, 0.17, 0.22) };
      spec.ears = { style: pick(rng, ['fox', 'fox', 'bunny', 'droop']), len: rr(rng, 0.13, 0.22), r: rr(rng, 0.042, 0.058) };
      spec.tail = { segs: 3, len: rr(rng, 0.36, 0.55), r: rr(rng, 0.05, 0.075), brush: chance(rng, 0.7) };
      spec.gait = { stride: rr(rng, 0.55, 0.75), stepH: rr(rng, 0.12, 0.18), phases: [0, 0.5, 0.5, 0] };
      spec.speed = rr(rng, 0.9, 1.4);
      spec.spikes = chance(rng, 0.25) ? { n: 2 + Math.floor(rng() * 2), r: rr(rng, 0.05, 0.08) } : null;
      break;
    }
    case 'biped': {
      spec.body = { r: rr(rng, 0.24, 0.3), h: rr(rng, 0.42, 0.58), top: rr(rng, 0.6, 0.78), hipY: rr(rng, 0.3, 0.4) };
      spec.legs = { r1: rr(rng, 0.05, 0.065), r2: rr(rng, 0.045, 0.055), foot: rr(rng, 0.075, 0.1), spread: rr(rng, 0.11, 0.15) };
      spec.arms = { len: rr(rng, 0.22, 0.32), r: rr(rng, 0.045, 0.06), mitt: rr(rng, 0.06, 0.08) };
      spec.antennae = chance(rng, 0.85) ? { n: 2, len: rr(rng, 0.18, 0.3), r: 0.028, ball: rr(rng, 0.045, 0.07), spread: rr(rng, 0.25, 0.5) } : null;
      spec.ears = chance(rng, 0.3) ? { style: 'bunny', len: rr(rng, 0.2, 0.3), r: rr(rng, 0.05, 0.065) } : null;
      spec.boots = chance(rng, 0.75);
      spec.gait = { stride: rr(rng, 0.4, 0.55), stepH: rr(rng, 0.09, 0.14), phases: [0, 0.5] };
      spec.speed = rr(rng, 0.55, 0.95);
      break;
    }
    case 'hexa': {
      spec.body = { len: rr(rng, 0.42, 0.6), r: rr(rng, 0.24, 0.3), hipY: rr(rng, 0.3, 0.38), nose: rr(rng, 0.75, 1.0) };
      spec.legs = { r1: rr(rng, 0.032, 0.045), r2: rr(rng, 0.024, 0.034), l1: rr(rng, 0.3, 0.38), l2: rr(rng, 0.32, 0.42) };
      spec.horn = { len: rr(rng, 0.24, 0.4), r: rr(rng, 0.05, 0.075), tilt: rr(rng, -0.3, 0.35), n: chance(rng, 0.3) ? 2 : 1 };
      // tripod gait: LF+RM+LR move together, then RF+LM+RR
      spec.gait = { stride: rr(rng, 0.34, 0.46), stepH: rr(rng, 0.1, 0.16), phases: [0, 0.5, 0.5, 0, 0, 0.5] };
      spec.speed = rr(rng, 1.0, 1.6);
      break;
    }
    case 'hopper': {
      spec.body = { r: rr(rng, 0.3, 0.38), h: rr(rng, 0.5, 0.68), top: rr(rng, 0.45, 0.62) };
      spec.horn = chance(rng, 0.75) ? { len: rr(rng, 0.14, 0.26), r: rr(rng, 0.05, 0.08), tilt: rr(rng, -0.5, -0.1) } : null;
      spec.ears = chance(rng, 0.5) ? { style: pick(rng, ['bunny', 'droop']), len: rr(rng, 0.2, 0.34), r: rr(rng, 0.05, 0.07) } : null;
      spec.tail = chance(rng, 0.5) ? { segs: 2, len: rr(rng, 0.2, 0.3), r: rr(rng, 0.06, 0.09), brush: false } : null;
      spec.hop = { h: rr(rng, 0.45, 0.7), dist: rr(rng, 0.9, 1.4), windup: rr(rng, 0.1, 0.14) };
      spec.speed = rr(rng, 0.8, 1.2);
      break;
    }
    case 'flyer': {
      spec.body = { r: rr(rng, 0.24, 0.3), h: rr(rng, 0.34, 0.48), top: rr(rng, 0.4, 0.55), hover: rr(rng, 1.05, 1.45) };
      spec.prop = { blades: chance(rng, 0.5) ? 3 : 2, len: rr(rng, 0.2, 0.28), r: rr(rng, 0.05, 0.07), stalk: rr(rng, 0.1, 0.16) };
      spec.arms = { len: rr(rng, 0.16, 0.24), r: rr(rng, 0.04, 0.055), mitt: rr(rng, 0.05, 0.07) };
      spec.feet = chance(rng, 0.6);
      spec.speed = rr(rng, 1.2, 1.8);
      break;
    }
  }
  return spec;
}
