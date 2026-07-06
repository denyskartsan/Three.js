import * as THREE from 'three';

const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();

// ---------------------------------------------------------------------------
// damped springs — the currency of juice
// ---------------------------------------------------------------------------

export class Spring1 {
  constructor(value = 0) {
    this.p = value;
    this.v = 0;
  }
  update(target, stiff, damp, dt) {
    this.v += (target - this.p) * stiff * dt;
    this.v *= Math.exp(-damp * dt);
    this.p += this.v * dt;
    return this.p;
  }
}

export class Spring3 {
  constructor() {
    this.p = new THREE.Vector3();
    this.v = new THREE.Vector3();
  }
  set(t) {
    this.p.copy(t);
    this.v.set(0, 0, 0);
    return this;
  }
  update(target, stiff, damp, dt) {
    this.v.addScaledVector(_v0.copy(target).sub(this.p), stiff * dt);
    this.v.multiplyScalar(Math.exp(-damp * dt));
    this.p.addScaledVector(this.v, dt);
    return this.p;
  }
}

// ---------------------------------------------------------------------------
// physics rope: tails, ears, antennae. Nodes chase their rest pose through a
// spring, sag under gravity, then get pinned back to segment length. The
// segments become SDF primitives, so the rope stays seamlessly fused to the
// body while it flops.
// ---------------------------------------------------------------------------

export class Rope {
  constructor(count, segLen, opts = {}) {
    this.nodes = Array.from({ length: count }, () => ({
      p: new THREE.Vector3(),
      v: new THREE.Vector3(),
    }));
    this.segLen = segLen;
    this.stiff = opts.stiff ?? 60;
    this.damp = opts.damp ?? 7;
    this.gravity = opts.gravity ?? 2.5;
    this.primed = false;
  }

  // base: world anchor. restDirs: array of world-space unit vectors, one per
  // segment, describing the undisturbed pose.
  update(dt, base, restDirs) {
    let prev = base;
    for (let i = 0; i < this.nodes.length; i++) {
      const n = this.nodes[i];
      const target = _v1.copy(prev).addScaledVector(restDirs[i], this.segLen);
      if (!this.primed) n.p.copy(target);
      n.v.addScaledVector(_v2.copy(target).sub(n.p), this.stiff * dt);
      n.v.y -= this.gravity * dt;
      n.v.multiplyScalar(Math.exp(-this.damp * dt));
      n.p.addScaledVector(n.v, dt);
      // re-pin to segment length so the rope never stretches
      _v3.copy(n.p).sub(prev);
      const l = _v3.length() || 1e-5;
      n.p.copy(prev).addScaledVector(_v3, this.segLen / l);
      prev = n.p;
    }
    this.primed = true;
  }
}

// ---------------------------------------------------------------------------
// analytic 2-bone IK
// ---------------------------------------------------------------------------

export function solveTwoBone(hip, foot, l1, l2, pole, outKnee, outFoot) {
  const d = _v0.copy(foot).sub(hip);
  let dl = d.length();
  const maxL = (l1 + l2) * 0.999;
  const minL = Math.abs(l1 - l2) * 1.01 + 1e-4;
  dl = Math.min(Math.max(dl, minL), maxL);
  d.normalize();
  outFoot.copy(hip).addScaledVector(d, dl);
  const a = (l1 * l1 - l2 * l2 + dl * dl) / (2 * dl);
  const h = Math.sqrt(Math.max(l1 * l1 - a * a, 0));
  const proj = _v1.copy(pole).addScaledVector(d, -pole.dot(d));
  if (proj.lengthSq() < 1e-8) proj.set(d.y, d.z, d.x).addScaledVector(d, -d.dot(proj));
  proj.normalize();
  outKnee.copy(hip).addScaledVector(d, a).addScaledVector(proj, h);
}

// ---------------------------------------------------------------------------
// phase-driven reactive stepping — one system for 2, 4 or 6 legs.
// Feet are world-locked while in stance; during their slice of the gait
// cycle they swing to a predicted landing spot with a vertical arc.
// ---------------------------------------------------------------------------

export class LegSystem {
  // legs: [{ hip: V3 local, home: V3 local, phase: 0..1, pole: V3 local, l1, l2 }]
  constructor(legs, opts = {}) {
    this.legs = legs.map((l) => ({
      ...l,
      planted: new THREE.Vector3(),
      lifted: new THREE.Vector3(),
      foot: new THREE.Vector3(),
      knee: new THREE.Vector3(),
      hipW: new THREE.Vector3(),
      swinging: false,
      u: 0,
      primed: false,
    }));
    this.phase = Math.random();
    this.stride = opts.stride ?? 0.6;
    this.swingFrac = opts.swingFrac ?? 0.42;
    this.stepH = opts.stepH ?? 0.16;
    this.maxRate = opts.maxRate ?? 3.2;
    this.onStep = opts.onStep ?? null;
  }

  // goober provides: localToWorld(v,out), speed (world u/s), vel (world V3),
  // groundAt(x,z), size
  update(dt, g, bodyFrame) {
    const speedN = g.speed / g.size;
    let rate = speedN / this.stride;

    // settle steps: standing but a foot is far from home (e.g. after turning)
    let settle = 0;
    for (const leg of this.legs) {
      const home = g.localToWorld(_v0.copy(leg.home), _v1);
      const err = _v2.copy(leg.planted).sub(home).length();
      if (err > 0.22 * g.size) settle = Math.max(settle, 1.4);
    }
    rate = Math.min(Math.max(rate, settle), this.maxRate);
    this.phase += dt * rate;

    const period = rate > 1e-4 ? 1 / rate : 1e5;
    const lead = Math.min(period * (1 - this.swingFrac) * 0.55, 0.35);

    for (const leg of this.legs) {
      const home = g.localToWorld(_v0.copy(leg.home), _v1);
      if (!leg.primed) {
        leg.planted.copy(home);
        leg.primed = true;
      }
      const cyc = ((this.phase - leg.phase) % 1 + 1) % 1;
      if (cyc < this.swingFrac && rate > 0.01) {
        if (!leg.swinging) {
          leg.swinging = true;
          leg.lifted.copy(leg.planted);
        }
        leg.u = cyc / this.swingFrac;
        const target = _v2.copy(home).addScaledVector(g.vel, lead);
        target.y = g.groundAt(target.x, target.z);
        const s = leg.u * leg.u * (3 - 2 * leg.u);
        leg.planted.lerpVectors(leg.lifted, target, s);
        leg.planted.y += Math.sin(leg.u * Math.PI) * this.stepH * g.size * Math.min(1, 0.35 + speedN);
      } else if (leg.swinging) {
        leg.swinging = false;
        if (this.onStep) this.onStep(leg, Math.min(1, 0.3 + speedN * 0.6));
      }
      leg.foot.copy(leg.planted);

      // IK in world space
      g.localToWorld(_v0.copy(leg.hip).applyQuaternion(bodyFrame.quat).add(bodyFrame.pos), leg.hipW);
      const poleW = _v3.copy(leg.pole).applyQuaternion(bodyFrame.quat).applyQuaternion(g.rootQuat).normalize();
      solveTwoBone(leg.hipW, leg.foot, leg.l1 * g.size, leg.l2 * g.size, poleW, leg.knee, leg.foot);
    }
  }

  // 0..1: how much lift is happening right now (for body bob)
  swingLift() {
    let s = 0;
    for (const leg of this.legs) if (leg.swinging) s = Math.max(s, Math.sin(leg.u * Math.PI));
    return s;
  }
}
