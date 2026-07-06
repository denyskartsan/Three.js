import * as THREE from 'three';
import { MAX_PRIMS } from './shader.js';

// Canonical unit capsule: radius 1, spine from y=0 to y=1, hemispherical
// caps overshooting to y=-1 and y=2. The vertex shader re-fits it around
// each primitive, so ONE geometry (instanced) serves every shell of every
// goober. `aInst` tells a vertex which primitive it belongs to.

const RADIAL = 14;
const HEIGHT_ROWS = 6;
const CAP_ROWS = 5;

function buildRows() {
  const rows = [];
  for (let i = 0; i <= CAP_ROWS; i++) {
    const a = -Math.PI / 2 + (i / CAP_ROWS) * (Math.PI / 2);
    rows.push({ y: Math.sin(a), r: Math.cos(a) });
  }
  for (let j = 1; j <= HEIGHT_ROWS; j++) rows.push({ y: j / HEIGHT_ROWS, r: 1 });
  for (let i = 1; i <= CAP_ROWS; i++) {
    const a = (i / CAP_ROWS) * (Math.PI / 2);
    rows.push({ y: 1 + Math.sin(a), r: Math.cos(a) });
  }
  return rows;
}

let cached = null;

function canonicalCapsule() {
  if (cached) return cached;
  const rows = buildRows();
  const pos = [];
  const idx = [];
  for (const row of rows) {
    for (let s = 0; s < RADIAL; s++) {
      const a = (s / RADIAL) * Math.PI * 2;
      pos.push(Math.cos(a) * row.r, row.y, Math.sin(a) * row.r);
    }
  }
  for (let r = 0; r < rows.length - 1; r++) {
    for (let s = 0; s < RADIAL; s++) {
      const s1 = (s + 1) % RADIAL;
      const a = r * RADIAL + s;
      const b = r * RADIAL + s1;
      const c = (r + 1) * RADIAL + s;
      const d = (r + 1) * RADIAL + s1;
      idx.push(a, c, b, b, c, d);
    }
  }
  cached = {
    position: new Float32Array(pos),
    index: rows.length * RADIAL > 65000 ? new Uint32Array(idx) : new Uint16Array(idx),
    inst: new Float32Array(Array.from({ length: MAX_PRIMS }, (_, i) => i)),
  };
  return cached;
}

// Fresh (cheap) geometry per goober so instanceCount and disposal stay
// independent. Attribute arrays are shared; buffers are tiny anyway.
export function makeShellGeometry(primCount) {
  const src = canonicalCapsule();
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(src.position, 3));
  g.setAttribute('aInst', new THREE.InstancedBufferAttribute(src.inst, 1));
  g.setIndex(new THREE.BufferAttribute(src.index, 1));
  g.instanceCount = primCount;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 4.5);
  return g;
}
