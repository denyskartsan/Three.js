import * as THREE from 'three';
import { makeGooberMaterials, MAX_PRIMS } from './shader.js';
import { makeShellGeometry } from './geometry.js';
import { Spring1, Rope, LegSystem } from './rig.js';

const UP = new THREE.Vector3(0, 1, 0);
const T = Array.from({ length: 10 }, () => new THREE.Vector3());
const Q1 = new THREE.Quaternion();
const Q2 = new THREE.Quaternion();
const E1 = new THREE.Euler();

let eyeWhiteGeo = null;
let eyeWhiteMat = null;

function eyeAssets() {
  if (!eyeWhiteGeo) {
    eyeWhiteGeo = new THREE.SphereGeometry(1, 14, 10);
    eyeWhiteMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  }
  return { geo: eyeWhiteGeo, mat: eyeWhiteMat };
}

// ---------------------------------------------------------------------------
// A Goober: one spec → one fused blend-shell critter with a fully procedural
// brain and body. All primitives are emitted fresh every frame in root-local
// space (origin under the critter, +Z forward); the shader does the rest.
// ---------------------------------------------------------------------------

export class Goober {
  constructor(spec, world) {
    this.spec = spec;
    this.world = world;
    this.size = spec.size;

    this.root = new THREE.Group();
    this.pos = this.root.position;
    this.heading = 0;
    this.rootQuat = new THREE.Quaternion();
    this.rootQuatInv = new THREE.Quaternion();
    this.vel = new THREE.Vector3();
    this.speed = 0;
    this.scl = this.size * 0.01;
    this.t = 0;
    this.phase = Math.random() * 100;

    // --- render objects -----------------------------------------------------
    const mats = makeGooberMaterials(world.globals, 0.021);
    this.materials = mats;
    this.prims = mats.prims;
    this.prims.uInflate.value = spec.k * 0.35 + 0.055;
    this.geometry = makeShellGeometry(MAX_PRIMS);
    this.bodyMesh = new THREE.Mesh(this.geometry, mats.body);
    this.outlineMesh = new THREE.Mesh(this.geometry, mats.outline);
    this.root.add(this.bodyMesh, this.outlineMesh);

    // blob shadow
    this.shadowMat = new THREE.MeshBasicMaterial({
      map: world.blobTexture, transparent: true, depthWrite: false, opacity: 0.3,
    });
    this.shadow = new THREE.Mesh(world.blobGeo, this.shadowMat);
    this.shadow.rotation.x = -Math.PI / 2;
    this.shadow.position.y = 0.02;
    this.shadow.renderOrder = 1;
    this.root.add(this.shadow);

    // eyes
    const ea = eyeAssets();
    this.pupilMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(...spec.palette.dark),
    });
    this.eyeGroups = [0, 1].map(() => {
      const g = new THREE.Group();
      const white = new THREE.Mesh(ea.geo, ea.mat);
      white.scale.set(1, 1, 0.72);
      const pupil = new THREE.Mesh(ea.geo, this.pupilMat);
      pupil.scale.setScalar(spec.eyes.pupil);
      pupil.position.z = 1 - spec.eyes.pupil * 0.35;
      g.add(white, pupil);
      this.root.add(g);
      return g;
    });

    // --- state ---------------------------------------------------------------
    this.pop = new Spring1(0.01);
    this.popTarget = 1;
    this.dead = false;
    this.dip = new Spring1(0);
    this.lookYaw = new Spring1(0);
    this.lookPitch = new Spring1(0);
    this.lookTarget = { yaw: 0, pitch: 0, timer: 0 };
    this.blink = { timer: 1 + Math.random() * 3, phase: -1 };
    this.headFrame = { pos: new THREE.Vector3(0, 1, 0), quat: new THREE.Quaternion(), r: 0.2 };
    this.shadowLift = 0;
    this.bodyFrame = { pos: new THREE.Vector3(), quat: new THREE.Quaternion() };

    // AI
    this.state = 'idle';
    this.stateTimer = 0.5 + Math.random() * 2;
    this.target = new THREE.Vector3();

    // archetype rigs
    const s = spec;
    if (s.archetype === 'quad' || s.archetype === 'biped' || s.archetype === 'hexa') {
      this.legSys = new LegSystem(this.buildLegs(), {
        stride: s.gait.stride,
        stepH: s.gait.stepH,
        onStep: (leg, strength) => {
          this.dip.v -= 0.55 * strength;
          if (this.speed / this.size > 0.35) {
            world.dust.burst(leg.planted, 1, { size: 0.042 * this.size, up: 0.25 });
          }
        },
      });
    }
    if (s.archetype === 'hopper') {
      this.squash = new Spring1(1);
      this.hopState = 'rest';
      this.hopTimer = 0.5;
      this.airY = 0;
      this.vy = 0;
    }
    if (s.archetype === 'flyer') {
      this.flyVel = new THREE.Vector3();
      this.tilt = new Spring1(0); // pitch spring
      this.tiltR = new Spring1(0); // roll spring
      this.spin = Math.random() * 10;
    }

    // decoration ropes
    this.ropes = {};
    if (s.ears) {
      const n = s.ears.style === 'bunny' ? 2 : 1;
      const seg = s.ears.len / n;
      this.ropes.earL = new Rope(n, seg, { stiff: 130, damp: 10, gravity: s.ears.style === 'droop' ? 5 : 1.2 });
      this.ropes.earR = new Rope(n, seg, { stiff: 130, damp: 10, gravity: s.ears.style === 'droop' ? 5 : 1.2 });
    }
    if (s.tail) {
      this.ropes.tail = new Rope(s.tail.segs, s.tail.len / s.tail.segs, { stiff: 55, damp: 6.5, gravity: 2.5 });
    }
    if (s.antennae) {
      this.ropes.antL = new Rope(1, s.antennae.len, { stiff: 150, damp: 9, gravity: 0.6 });
      this.ropes.antR = new Rope(1, s.antennae.len, { stiff: 150, damp: 9, gravity: 0.6 });
    }
    if (s.archetype === 'flyer') {
      this.ropes.armL = new Rope(1, s.arms.len, { stiff: 70, damp: 7, gravity: 4 });
      this.ropes.armR = new Rope(1, s.arms.len, { stiff: 70, damp: 7, gravity: 4 });
    }
    this.restDirs = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    this._earAnchor = new THREE.Vector3();
  }

  // ------------------------------------------------------------------------
  buildLegs() {
    const s = this.spec;
    const legs = [];
    if (s.archetype === 'quad') {
      const b = s.body;
      const zf = b.len / 2 - b.r * 0.1;
      const defs = [
        [-s.legs.spread, zf, 0], [s.legs.spread, zf, 1],
        [-s.legs.spread, -zf, 2], [s.legs.spread, -zf, 3],
      ];
      for (const [x, z, i] of defs) {
        const l = (b.hipY + b.r * 0.2) * 0.62;
        legs.push({
          hip: new THREE.Vector3(x, -b.r * 0.3, z),
          home: new THREE.Vector3(x < 0 ? -s.legs.stance : s.legs.stance, 0, z),
          phase: s.gait.phases[i],
          pole: new THREE.Vector3(x * 2, 0.15, z > 0 ? 0.9 : -0.9).normalize(),
          l1: l, l2: l,
        });
      }
    } else if (s.archetype === 'biped') {
      const b = s.body;
      for (let i = 0; i < 2; i++) {
        const x = (i === 0 ? -1 : 1) * s.legs.spread;
        const l = b.hipY * 0.62;
        legs.push({
          hip: new THREE.Vector3(x, -b.r * 0.55, 0),
          home: new THREE.Vector3(x * 1.25, 0, 0.02),
          phase: s.gait.phases[i],
          pole: new THREE.Vector3(x, 0.1, 1).normalize(),
          l1: l, l2: l,
        });
      }
    } else if (s.archetype === 'hexa') {
      const b = s.body;
      const zs = [b.len * 0.34, 0, -b.len * 0.34];
      let i = 0;
      for (const z of zs) {
        for (const sx of [-1, 1]) {
          legs.push({
            hip: new THREE.Vector3(sx * b.r * 0.7, 0, z),
            home: new THREE.Vector3(sx * (b.r * 0.7 + s.legs.l1 * 0.75), 0, z * 1.55),
            phase: s.gait.phases[i],
            pole: new THREE.Vector3(sx, 0.95, z * 0.3).normalize(),
            l1: s.legs.l1, l2: s.legs.l2,
          });
          i++;
        }
      }
    }
    return legs;
  }

  place(x, z, heading = Math.random() * Math.PI * 2) {
    this.pos.set(x, this.world.groundY(x, z), z);
    this.heading = heading;
    this.target.set(x, 0, z);
  }

  dismiss() {
    this.popTarget = 0;
  }

  // --- space helpers (root-local, unscaled ↔ world) -------------------------
  localToWorld(v, out) {
    return out.copy(v).multiplyScalar(this.scl).applyQuaternion(this.rootQuat).add(this.pos);
  }
  worldToLocal(v, out) {
    return out.copy(v).sub(this.pos).applyQuaternion(this.rootQuatInv).divideScalar(this.scl);
  }
  groundAt(x, z) {
    return this.world.groundY(x, z);
  }

  // --- primitive emission ----------------------------------------------------
  begin() {
    this.cursor = 0;
  }
  prim(ax, ay, az, r1, bx, by, bz, r2, col, k) {
    if (this.cursor >= MAX_PRIMS) return;
    const i = this.cursor++;
    this.prims.uA.value[i].set(ax, ay, az, r1);
    this.prims.uB.value[i].set(bx, by, bz, r2);
    this.prims.uCol.value[i].set(col[0], col[1], col[2], Math.max(k, 0.02));
  }
  primV(a, r1, b, r2, col, k) {
    this.prim(a.x, a.y, a.z, r1, b.x, b.y, b.z, r2, col, k);
  }
  primS(c, r, col, k) {
    this.prim(c.x, c.y, c.z, r, c.x, c.y + 0.002, c.z, r, col, k);
  }
  flush() {
    this.prims.uCount.value = this.cursor;
    this.geometry.instanceCount = this.cursor;
    this.prims.uGroundY.value = this.pos.y;
  }

  // ==========================================================================
  update(dt, t) {
    this.t = t;
    const tp = t + this.phase;

    // spawn / dismiss pop
    this.pop.update(this.popTarget, 140, 9.5, dt);
    if (this.popTarget === 0 && this.pop.p < 0.02) {
      this.dead = true;
      return;
    }
    this.scl = this.size * Math.max(this.pop.p, 0.01);
    this.root.scale.setScalar(this.scl);

    this.rootQuat.setFromAxisAngle(UP, this.heading);
    this.rootQuatInv.copy(this.rootQuat).invert();
    this.dip.update(0, 160, 11, dt);

    this.begin();
    switch (this.spec.archetype) {
      case 'quad': this.aiWalk(dt); this.poseQuad(dt, tp); break;
      case 'biped': this.aiWalk(dt); this.poseBiped(dt, tp); break;
      case 'hexa': this.aiWalk(dt); this.poseHexa(dt, tp); break;
      case 'hopper': this.poseHopper(dt, tp); break;
      case 'flyer': this.poseFlyer(dt, tp); break;
    }
    this.flush();

    this.updateEyes(dt, tp);

    // blob shadow reacts to how far the belly is off the ground
    const lift = this.shadowLift;
    this.shadowMat.opacity = 0.42 / (1 + lift * 1.6);
    const ss = 1 + lift * 0.22;
    this.shadow.scale.set(ss, ss, ss);
  }

  // --- shared walking brain --------------------------------------------------
  aiWalk(dt) {
    const s = this.spec;
    if (this.state === 'idle') {
      this.stateTimer -= dt;
      this.speed = Math.max(this.speed - dt * 2.5, 0);
      if (this.stateTimer <= 0) {
        this.pickTarget();
        this.state = 'walk';
      }
    } else {
      const to = T[0].set(this.target.x - this.pos.x, 0, this.target.z - this.pos.z);
      const dist = to.length();
      if (dist < 0.35) {
        this.state = 'idle';
        this.stateTimer = 1.2 + Math.random() * 3.5;
      } else {
        const desired = Math.atan2(to.x, to.z);
        let err = desired - this.heading;
        err = Math.atan2(Math.sin(err), Math.cos(err));
        const turn = Math.min(Math.abs(err), 2.6 * dt) * Math.sign(err);
        this.heading += turn;
        const slow = THREE.MathUtils.clamp(1.3 - Math.abs(err) * 1.1, 0.15, 1);
        const targetSpeed = s.speed * this.size * slow;
        this.speed = THREE.MathUtils.damp(this.speed, targetSpeed, 4, dt);
      }
    }
    const fwd = T[1].set(Math.sin(this.heading), 0, Math.cos(this.heading));
    this.vel.copy(fwd).multiplyScalar(this.speed);
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;
    this.pos.y = this.world.groundY(this.pos.x, this.pos.z);
  }

  pickTarget() {
    const a = Math.random() * Math.PI * 2;
    const r = 9.2 * Math.sqrt(Math.random());
    this.target.set(Math.sin(a) * r, 0, Math.cos(a) * r);
  }

  // --- posers ---------------------------------------------------------------

  poseQuad(dt, tp) {
    const s = this.spec;
    const b = s.body;
    const p = s.palette;
    const speedN = this.speed / this.size;
    const breath = 1 + 0.02 * Math.sin(tp * 2.3);

    const bf = this.bodyFrame;
    const bodyY = b.hipY + b.r * 0.35;
    const roll = Math.sin((this.legSys.phase % 1) * Math.PI * 2) * 0.05 * Math.min(speedN, 1);
    const pitch = 0.02 * Math.sin((this.legSys.phase % 1) * Math.PI * 4) * Math.min(speedN, 1);
    bf.pos.set(0, bodyY + this.legSys.swingLift() * 0.035 + this.dip.p * 0.05, 0);
    bf.quat.setFromEuler(E1.set(pitch, 0, roll));

    // body: rump → chest
    const rear = T[2].set(0, 0, -b.len / 2).applyQuaternion(bf.quat).add(bf.pos);
    const chest = T[3].set(0, 0.02, b.len / 2).applyQuaternion(bf.quat).add(bf.pos);
    this.primV(rear, b.r * b.rump * breath, chest, b.r * breath, p.body, s.k);

    // head + snout
    const hq = this.headQuatFrom(bf.quat);
    const headPos = T[4].set(0, b.r * 0.8 + s.head.neck, b.len / 2 + s.head.neck * 0.75)
      .applyQuaternion(bf.quat).add(bf.pos);
    headPos.x += this.lookYaw.p * 0.12;
    this.primS(headPos, s.head.r, p.body, s.k * 0.9);
    if (s.head.snout) {
      const sa = T[5].set(0, -s.head.r * 0.25, s.head.r * 0.55).applyQuaternion(hq).add(headPos);
      const sb = T[6].set(0, -s.head.r * 0.38, s.head.r * 0.7 + s.head.snout.len).applyQuaternion(hq).add(headPos);
      this.primV(sa, s.head.snout.r, sb, s.head.snout.r * 0.78, p.limb, s.kThin * 1.4);
    }
    this.setHead(headPos, hq, s.head.r);

    // ears (physics ropes)
    this.poseEars(headPos, hq, dt);

    // tail rope: wags when walking
    if (s.tail) {
      const anchor = T[5].set(0, b.r * 0.4, -b.len / 2 - b.r * 0.35).applyQuaternion(bf.quat).add(bf.pos);
      this.localToWorld(anchor, T[6]);
      const wag = Math.sin(tp * 8) * (0.15 + 0.45 * Math.min(speedN, 1));
      for (let i = 0; i < s.tail.segs; i++) {
        this.restDirs[i].set(wag, 0.12 + i * 0.3, -1).normalize()
          .applyQuaternion(this.rootQuat);
      }
      this.ropes.tail.update(dt, T[6], this.restDirs);
      this.emitRope(this.ropes.tail, T[6],
        s.tail.brush
          ? [s.tail.r * 0.55, s.tail.r * 0.9, s.tail.r * 0.55, s.tail.r * 0.18]
          : [s.tail.r * 0.8, s.tail.r * 0.55, s.tail.r * 0.32, s.tail.r * 0.2],
        [p.body, p.body, p.accent], s.kThin * 1.5);
    }

    // back spikes
    if (s.spikes) {
      for (let i = 0; i < s.spikes.n; i++) {
        const z = b.len * (0.25 - 0.4 * (i / (s.spikes.n - 1 || 1)));
        const a = T[5].set(0, b.r * 0.9, z).applyQuaternion(bf.quat).add(bf.pos);
        const bb = T[6].set(0, b.r * 0.9 + s.spikes.r * 2.6, z - 0.04).applyQuaternion(bf.quat).add(bf.pos);
        this.primV(a, s.spikes.r, bb, s.spikes.r * 0.25, p.accent, s.kThin);
      }
    }

    this.poseLegs(dt, bf, p, s.legs.r1, s.legs.r2, s.legs.foot, p.limb, true);
    this.shadowLift = 0;
  }

  poseBiped(dt, tp) {
    const s = this.spec;
    const b = s.body;
    const p = s.palette;
    const speedN = Math.min(this.speed / this.size, 1);
    const breath = 1 + 0.022 * Math.sin(tp * 2.1);
    const gp = this.legSys.phase % 1;

    const bf = this.bodyFrame;
    const waddleYaw = Math.sin(gp * Math.PI * 2) * 0.09 * speedN;
    const roll = Math.sin(gp * Math.PI * 2) * 0.06 * speedN;
    const bob = Math.abs(Math.sin(gp * Math.PI * 2)) * 0.04 * speedN;
    bf.pos.set(0, b.hipY * 1.12 + bob + this.dip.p * 0.05, 0);
    bf.quat.setFromEuler(E1.set(speedN * 0.06, waddleYaw, roll));

    // pear body (head fused into it)
    const base = T[2].set(0, 0, 0).applyQuaternion(bf.quat).add(bf.pos);
    const top = T[3].set(0, b.h, 0).applyQuaternion(bf.quat).add(bf.pos);
    this.primV(base, b.r * breath, top, b.r * b.top * breath, p.body, s.k);

    // arms swing opposite the legs
    for (let i = 0; i < 2; i++) {
      const sx = i === 0 ? -1 : 1;
      const swing = Math.sin(gp * Math.PI * 2 + (i === 0 ? 0 : Math.PI)) * 0.55 * speedN + Math.sin(tp * 2.4 + i) * 0.045;
      const sh = T[4].set(sx * b.r * 0.92, b.h * 0.6, 0).applyQuaternion(bf.quat).add(bf.pos);
      const hand = T[5].set(
        sx * (b.r * 0.92 + s.arms.len * 0.35),
        b.h * 0.6 - s.arms.len * Math.cos(swing) * 0.9,
        s.arms.len * Math.sin(swing),
      ).applyQuaternion(bf.quat).add(bf.pos);
      this.primV(sh, s.arms.r, hand, s.arms.r * 0.8, p.body, s.kThin * 1.6);
      this.primS(hand, s.arms.mitt, p.limb, s.kThin * 1.4);
    }

    // antennae with ball tips
    const hq = this.headQuatFrom(bf.quat);
    const headPos = T[4].set(0, b.h * 0.82, 0).applyQuaternion(bf.quat).add(bf.pos);
    this.setHead(headPos, hq, THREE.MathUtils.lerp(b.r, b.r * b.top, 0.82) * 1.02);
    if (s.antennae) {
      const roots = [this.ropes.antL, this.ropes.antR];
      for (let i = 0; i < 2; i++) {
        const sx = i === 0 ? -1 : 1;
        const a = T[5].set(sx * b.r * b.top * s.antennae.spread, b.h * 0.98, 0).applyQuaternion(bf.quat).add(bf.pos);
        this.localToWorld(a, T[6]);
        this.restDirs[0].set(sx * 0.35, 1, -0.08).normalize().applyQuaternion(this.rootQuat);
        roots[i].update(dt, T[6], this.restDirs);
        const tip = this.worldToLocal(roots[i].nodes[0].p, T[7]);
        this.primV(a, s.antennae.r, tip, s.antennae.r * 0.8, p.limb, s.kThin);
        this.primS(tip, s.antennae.ball, p.accent, s.kThin);
      }
    }
    if (s.ears) this.poseEars(headPos, hq, dt);

    this.poseLegs(dt, bf, p, s.legs.r1, s.legs.r2, s.legs.foot, s.boots ? p.accent : p.limb, false);
    this.shadowLift = 0;
  }

  poseHexa(dt, tp) {
    const s = this.spec;
    const b = s.body;
    const p = s.palette;
    const speedN = Math.min(this.speed / this.size, 1);
    const breath = 1 + 0.02 * Math.sin(tp * 2.6);
    const gp = this.legSys.phase % 1;

    const bf = this.bodyFrame;
    bf.pos.set(0, b.hipY + this.dip.p * 0.04, 0);
    bf.quat.setFromEuler(E1.set(
      0.03 * Math.sin(gp * Math.PI * 4) * speedN,
      0.04 * Math.sin(gp * Math.PI * 2) * speedN,
      0.03 * Math.sin(gp * Math.PI * 2 + 1) * speedN,
    ));

    const rear = T[2].set(0, 0, -b.len / 2).applyQuaternion(bf.quat).add(bf.pos);
    const front = T[3].set(0, 0.03, (b.len / 2) * b.nose).applyQuaternion(bf.quat).add(bf.pos);
    this.primV(rear, b.r * breath, front, b.r * 0.72 * breath, p.body, s.k);

    // horn spike(s)
    for (let i = 0; i < s.horn.n; i++) {
      const z = b.len * (0.22 - i * 0.3);
      const a = T[4].set(0, b.r * 0.85, z).applyQuaternion(bf.quat).add(bf.pos);
      const tipv = T[5].set(0, b.r * 0.85 + s.horn.len * (1 - i * 0.3), z + s.horn.tilt * s.horn.len)
        .applyQuaternion(bf.quat).add(bf.pos);
      this.primV(a, s.horn.r, tipv, s.horn.r * 0.22, p.accent, s.kThin);
    }

    const hq = this.headQuatFrom(bf.quat);
    const headPos = T[4].set(0, b.r * 0.2, (b.len / 2) * b.nose * 0.75).applyQuaternion(bf.quat).add(bf.pos);
    this.setHead(headPos, hq, b.r * 0.78);

    // six skittering legs, knees up-and-out like an insect
    this.legSys.update(dt, this, bf);
    for (const leg of this.legSys.legs) {
      const hipL = this.worldToLocal(leg.hipW, T[5]);
      const kneeL = this.worldToLocal(leg.knee, T[6]);
      const footL = this.worldToLocal(leg.foot, T[7]);
      this.primV(hipL, s.legs.r1, kneeL, s.legs.r1 * 0.8, p.limb, s.kThin * 1.6);
      footL.y += s.legs.r2 * 0.5;
      this.primV(kneeL, s.legs.r1 * 0.8, footL, s.legs.r2, p.limb, s.kThin);
    }
    this.shadowLift = 0;
  }

  poseHopper(dt, tp) {
    const s = this.spec;
    const b = s.body;
    const p = s.palette;
    const g = 12 * this.size;

    // --- hop state machine ---
    this.hopTimer -= dt;
    const to = T[0].set(this.target.x - this.pos.x, 0, this.target.z - this.pos.z);
    const dist = to.length();

    if (this.hopState === 'rest') {
      this.squash.update(1, 120, 11, dt);
      if (this.hopTimer <= 0) {
        if (this.state === 'idle') {
          this.state = 'walk';
          this.pickTarget();
        }
        if (dist < 0.3) {
          this.state = 'idle';
          this.hopTimer = 1.2 + Math.random() * 3;
        } else {
          const desired = Math.atan2(to.x, to.z);
          let err = desired - this.heading;
          err = Math.atan2(Math.sin(err), Math.cos(err));
          if (Math.abs(err) > 0.25) {
            this.heading += Math.min(Math.abs(err), 4.5 * dt) * Math.sign(err);
          } else {
            this.hopState = 'windup';
            this.hopTimer = s.hop.windup;
          }
        }
      }
    } else if (this.hopState === 'windup') {
      this.squash.update(0.72, 260, 16, dt);
      if (this.hopTimer <= 0) {
        const h = s.hop.h * this.size * (0.85 + Math.random() * 0.3);
        this.vy = Math.sqrt(2 * g * h);
        const airTime = (2 * this.vy) / g;
        const d = Math.min(s.hop.dist * this.size, dist);
        this.vel.set(Math.sin(this.heading), 0, Math.cos(this.heading)).multiplyScalar(d / airTime);
        this.hopState = 'air';
        this.squash.v += 6;
        this.world.dust.burst(this.pos, 2, { size: 0.04 * this.size, up: 0.2 });
      }
    } else if (this.hopState === 'air') {
      this.airY += this.vy * dt;
      this.vy -= g * dt;
      this.pos.x += this.vel.x * dt;
      this.pos.z += this.vel.z * dt;
      this.pos.y = this.world.groundY(this.pos.x, this.pos.z);
      const stretch = 1 + THREE.MathUtils.clamp(this.vy * 0.055, -0.16, 0.22);
      this.squash.p = THREE.MathUtils.damp(this.squash.p, stretch, 12, dt);
      if (this.airY <= 0 && this.vy < 0) {
        this.airY = 0;
        this.hopState = 'rest';
        this.hopTimer = 0.12 + Math.random() * 0.3;
        this.squash.p = 0.98;
        this.squash.v = -3.2;
        this.dip.v -= 1;
        this.world.dust.burst(this.pos, 4, { size: 0.055 * this.size, up: 0.45 });
      }
    }
    this.speed = this.hopState === 'air' ? this.vel.length() : 0;

    // --- body ---
    const sq = THREE.MathUtils.clamp(this.squash.p, 0.55, 1.35);
    const rw = 1 + (1 - sq) * 0.55; // width compensation, roughly volume-keeping
    const yOff = this.airY / this.scl;
    const hspd = Math.hypot(this.vel.x, this.vel.z) / this.size;
    const pitch = this.hopState === 'air'
      ? THREE.MathUtils.clamp(hspd * 0.16 - this.vy * 0.04, -0.3, 0.38)
      : (sq - 1) * -0.35;

    const bf = this.bodyFrame;
    bf.pos.set(0, yOff, 0);
    bf.quat.setFromEuler(E1.set(pitch, 0, 0));

    const base = T[2].set(0, b.r * 0.82 * sq, 0).applyQuaternion(bf.quat).add(bf.pos);
    const top = T[3].set(0, (b.r * 0.82 + b.h) * sq, 0.02).applyQuaternion(bf.quat).add(bf.pos);
    this.primV(base, b.r * rw, top, b.r * b.top * rw, p.body, s.k);

    if (s.horn) {
      const a = T[4].set(0, (b.r * 0.82 + b.h) * sq + b.r * b.top * 0.4, -0.05).applyQuaternion(bf.quat).add(bf.pos);
      const tip = T[5].set(0, (b.r * 0.82 + b.h) * sq + b.r * b.top * 0.4 + s.horn.len, -0.05 + s.horn.tilt * s.horn.len)
        .applyQuaternion(bf.quat).add(bf.pos);
      this.primV(a, s.horn.r, tip, s.horn.r * 0.25, p.accent, s.kThin);
    }

    const hq = this.headQuatFrom(bf.quat);
    const headPos = T[4].set(0, (b.r * 0.82 + b.h * 0.68) * sq, 0).applyQuaternion(bf.quat).add(bf.pos);
    this.setHead(headPos, hq, b.r * 0.8);
    if (s.ears) {
      this._earAnchor.set(0, (b.r * 0.82 + b.h) * sq, 0).applyQuaternion(bf.quat).add(bf.pos);
      this.poseEars(this._earAnchor, hq, dt);
    }
    if (s.tail) {
      const anchor = T[5].set(0, b.r * 0.7 * sq, -b.r * 0.85).applyQuaternion(bf.quat).add(bf.pos);
      this.localToWorld(anchor, T[6]);
      for (let i = 0; i < s.tail.segs; i++) {
        this.restDirs[i].set(0, 0.5 + i * 0.5, -1).normalize().applyQuaternion(this.rootQuat);
      }
      this.ropes.tail.update(dt, T[6], this.restDirs);
      this.emitRope(this.ropes.tail, T[6], [s.tail.r, s.tail.r * 0.6, s.tail.r * 0.3], [p.body, p.body], s.kThin * 1.5);
    }
    this.shadowLift = this.airY;
  }

  poseFlyer(dt, tp) {
    const s = this.spec;
    const b = s.body;
    const p = s.palette;

    // --- hover brain: smooth seek with banking ---
    if (this.state === 'idle') {
      this.stateTimer -= dt;
      if (this.stateTimer <= 0) {
        this.pickTarget();
        this.state = 'walk';
      }
    }
    const to = T[0].set(this.target.x - this.pos.x, 0, this.target.z - this.pos.z);
    const dist = to.length();
    if (this.state === 'walk' && dist < 0.5) {
      this.state = 'idle';
      this.stateTimer = 1.5 + Math.random() * 3;
    }
    const desired = T[1].set(0, 0, 0);
    if (this.state === 'walk') {
      desired.copy(to).normalize().multiplyScalar(Math.min(s.speed * this.size, dist * 1.4));
    }
    const ax = (desired.x - this.flyVel.x) * 2.2;
    const az = (desired.z - this.flyVel.z) * 2.2;
    this.flyVel.x += ax * dt;
    this.flyVel.z += az * dt;
    this.pos.x += this.flyVel.x * dt;
    this.pos.z += this.flyVel.z * dt;
    this.pos.y = this.world.groundY(this.pos.x, this.pos.z);
    this.vel.copy(this.flyVel);
    this.speed = this.flyVel.length();

    if (this.speed > 0.25) {
      const want = Math.atan2(this.flyVel.x, this.flyVel.z);
      let err = want - this.heading;
      err = Math.atan2(Math.sin(err), Math.cos(err));
      this.heading += Math.min(Math.abs(err), 2.2 * dt) * Math.sign(err);
    }

    // pendulum tilt: the bag hangs and swings against acceleration
    const la = T[2].set(ax, 0, az).applyQuaternion(this.rootQuatInv);
    this.tilt.update(THREE.MathUtils.clamp(la.z * 0.16, -0.3, 0.3), 40, 6, dt);
    this.tiltR.update(THREE.MathUtils.clamp(-la.x * 0.16, -0.3, 0.3), 40, 6, dt);

    const hover = b.hover + Math.sin(tp * 1.8) * 0.06 + Math.sin(tp * 4.3) * 0.018;
    const bf = this.bodyFrame;
    bf.pos.set(0, hover, 0);
    bf.quat.setFromEuler(E1.set(this.tilt.p, 0, this.tiltR.p));

    // hanging teardrop bag: narrow at the top, plump at the bottom
    const breath = 1 + 0.025 * Math.sin(tp * 2.4);
    const top = T[3].set(0, b.h, 0).applyQuaternion(bf.quat).add(bf.pos);
    const bot = T[4].set(0, 0, 0).applyQuaternion(bf.quat).add(bf.pos);
    this.primV(top, b.r * b.top * breath, bot, b.r * breath, p.body, s.k);

    // propeller on a stalk
    this.spin += dt * (22 + this.speed * 9);
    const hub = T[5].set(0, b.h + b.r * b.top * 0.55 + s.prop.stalk, 0).applyQuaternion(bf.quat).add(bf.pos);
    const stalkBase = T[6].set(0, b.h + b.r * b.top * 0.3, 0).applyQuaternion(bf.quat).add(bf.pos);
    this.primV(stalkBase, 0.035, hub, 0.035, p.limb, s.kThin);
    this.primS(hub, s.prop.r * 0.9, p.accent, s.kThin * 1.3);
    for (let i = 0; i < s.prop.blades; i++) {
      const a = this.spin + (i * Math.PI * 2) / s.prop.blades;
      const dir = T[7].set(Math.cos(a), 0.12, Math.sin(a)).normalize().applyQuaternion(bf.quat);
      const ba = T[8].copy(hub).addScaledVector(dir, s.prop.r * 0.5);
      const bb = T[9].copy(hub).addScaledVector(dir, s.prop.len);
      this.primV(ba, s.prop.r * 0.72, bb, s.prop.r * 0.4, p.accent, s.kThin);
    }

    // dangling nub arms (ropes)
    const roots = [this.ropes.armL, this.ropes.armR];
    for (let i = 0; i < 2; i++) {
      const sx = i === 0 ? -1 : 1;
      const sh = T[6].set(sx * b.r * 1.02, b.h * 0.38, 0).applyQuaternion(bf.quat).add(bf.pos);
      this.localToWorld(sh, T[7]);
      this.restDirs[0].set(sx * 0.85, -1, -0.05).normalize().applyQuaternion(this.rootQuat);
      roots[i].update(dt, T[7], this.restDirs);
      const hand = this.worldToLocal(roots[i].nodes[0].p, T[8]);
      this.primV(sh, s.arms.r, hand, s.arms.r * 0.85, p.body, s.kThin * 1.5);
      this.primS(hand, s.arms.mitt, p.limb, s.kThin * 1.3);
    }
    // little dangling feet
    if (s.feet) {
      for (const sx of [-1, 1]) {
        const f = T[6].set(sx * b.r * 0.4, -b.r * 0.18 - 0.03, 0.06).applyQuaternion(bf.quat).add(bf.pos);
        this.primS(f, 0.075, p.limb, s.kThin * 1.6);
      }
    }

    const hq = this.headQuatFrom(bf.quat);
    const headPos = T[6].set(0, b.h * 0.45, 0).applyQuaternion(bf.quat).add(bf.pos);
    this.setHead(headPos, hq, THREE.MathUtils.lerp(b.r, b.r * b.top, 0.4) * 1.02);
    this.shadowLift = hover * this.scl;
  }

  // --- shared pieces ----------------------------------------------------------

  poseLegs(dt, bf, p, r1, r2, footR, footCol, quadFeet) {
    const s = this.spec;
    this.legSys.update(dt, this, bf);
    for (const leg of this.legSys.legs) {
      const hipL = this.worldToLocal(leg.hipW, T[5]);
      const kneeL = this.worldToLocal(leg.knee, T[6]);
      const footL = this.worldToLocal(leg.foot, T[7]);
      this.primV(hipL, r1 * 1.08, kneeL, r1 * 0.85, p.body, s.k * 0.6);
      const ankle = T[8].copy(footL);
      ankle.y += footR * 0.75;
      this.primV(kneeL, r1 * 0.8, ankle, r2, p.limb, s.kThin * 1.3);
      // blobby boot, pointing forward
      this.prim(
        footL.x, footL.y + footR * 0.62, footL.z - footR * 0.55, footR,
        footL.x, footL.y + footR * 0.5, footL.z + footR * 0.95, footR * 0.72,
        footCol, s.kThin * 1.2,
      );
    }
  }

  poseEars(headPos, hq, dt) {
    const s = this.spec;
    const p = this.spec.palette;
    const e = s.ears;
    const ropes = [this.ropes.earL, this.ropes.earR];
    for (let i = 0; i < 2; i++) {
      const sx = i === 0 ? -1 : 1;
      const anchor = T[8].set(sx * this.headFrame.r * 0.55, this.headFrame.r * 0.72, -0.02)
        .applyQuaternion(hq).add(headPos);
      this.localToWorld(anchor, T[9]);
      const n = ropes[i].nodes.length;
      for (let j = 0; j < n; j++) {
        const droop = e.style === 'droop' ? -0.85 : 1;
        this.restDirs[j].set(sx * (e.style === 'droop' ? 0.9 : 0.32), droop * (1 - j * 0.25), -0.08)
          .normalize().applyQuaternion(hq).applyQuaternion(this.rootQuat);
      }
      ropes[i].update(dt, T[9], this.restDirs);
      let prev = anchor;
      for (let j = 0; j < n; j++) {
        const node = this.worldToLocal(ropes[i].nodes[j].p, T[7]);
        const rA = e.r * (1 - (j / n) * 0.4);
        const rB = j === n - 1 ? e.r * (e.style === 'fox' ? 0.22 : 0.5) : e.r * (1 - ((j + 1) / n) * 0.4);
        this.primV(prev, rA, node, rB, p.body, s.kThin * 1.3);
        prev = T[6].copy(node);
      }
    }
  }

  emitRope(rope, anchorWorldTmp, radii, colors, k) {
    // NOTE: anchorWorldTmp was already used to update the rope; re-derive local
    const anchorL = this.worldToLocal(anchorWorldTmp, T[7]);
    let prev = T[6].copy(anchorL);
    for (let i = 0; i < rope.nodes.length; i++) {
      const node = this.worldToLocal(rope.nodes[i].p, T[8]);
      this.primV(prev, radii[i], node, radii[i + 1] ?? radii[i] * 0.5, colors[Math.min(i, colors.length - 1)], k);
      prev.copy(node);
    }
  }

  headQuatFrom(bodyQuat) {
    Q1.setFromEuler(E1.set(-this.lookPitch.p, this.lookYaw.p, 0));
    return Q2.copy(bodyQuat).multiply(Q1);
  }

  setHead(pos, quat, r) {
    this.headFrame.pos.copy(pos);
    this.headFrame.quat.copy(quat);
    this.headFrame.r = r;
  }

  // --- eyes: placed on the wrapped head surface, blinking, looking around ----
  updateEyes(dt, tp) {
    const s = this.spec;

    // look-around impulses when idle; track ahead when moving
    this.lookTarget.timer -= dt;
    if (this.lookTarget.timer <= 0) {
      if (this.state === 'idle' || this.hopState === 'rest') {
        this.lookTarget.yaw = (Math.random() - 0.5) * 0.9;
        this.lookTarget.pitch = (Math.random() - 0.5) * 0.35;
        this.lookTarget.timer = 1 + Math.random() * 2.5;
      } else {
        this.lookTarget.yaw = (Math.random() - 0.5) * 0.2;
        this.lookTarget.pitch = 0;
        this.lookTarget.timer = 0.8 + Math.random() * 1.5;
      }
    }
    this.lookYaw.update(this.lookTarget.yaw, 55, 9, dt);
    this.lookPitch.update(this.lookTarget.pitch, 55, 9, dt);

    // blink
    this.blink.timer -= dt;
    let lid = 1;
    if (this.blink.timer <= 0) {
      this.blink.phase = 0;
      this.blink.timer = 1.6 + Math.random() * 4 + (Math.random() < 0.2 ? -1.3 : 0);
    }
    if (this.blink.phase >= 0) {
      this.blink.phase += dt / 0.13;
      if (this.blink.phase >= 1) this.blink.phase = -1;
      else lid = 1 - Math.sin(this.blink.phase * Math.PI) * 0.92;
    }

    const hf = this.headFrame;
    const e = s.eyes;
    for (let i = 0; i < 2; i++) {
      const sx = i === 0 ? -1 : 1;
      const dir = T[0].set(sx * Math.sin(e.sep), e.up, Math.cos(e.sep)).normalize();
      const wpos = T[1].copy(dir).multiplyScalar(hf.r * 0.9).applyQuaternion(hf.quat).add(hf.pos);
      const g = this.eyeGroups[i];
      g.position.copy(wpos);
      Q1.setFromUnitVectors(T[2].set(0, 0, 1), dir);
      g.quaternion.copy(hf.quat).multiply(Q1);
      g.scale.set(e.r, e.r * lid, e.r);
    }
  }

  dispose() {
    this.geometry.dispose();
    this.materials.body.dispose();
    this.materials.outline.dispose();
    this.shadowMat.dispose();
    this.pupilMat.dispose();
  }
}
