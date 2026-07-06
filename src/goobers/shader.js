import * as THREE from 'three';

// ---------------------------------------------------------------------------
// SDF blend-shell shader.
//
// Every goober is a pile of round-cone primitives (a capsule whose two ends
// can have different radii). Each primitive gets an instanced "shell" mesh —
// a canonical unit capsule. The vertex shader:
//   1. wraps the canonical capsule around its primitive (inflated a bit),
//   2. sphere-traces each vertex along the inward shell normal onto the
//      smooth-min surface of ALL primitives combined,
//   3. takes the normal from the SDF gradient and the color from
//      SDF-proximity blending.
// Where primitives overlap, both shells converge onto the same blended
// isosurface, so seams simply don't exist. Vertices that start buried inside
// another primitive tuck themselves slightly under the skin instead of
// popping out (kills z-shimmer without leaving holes).
//
// The outline pass reuses the same wrap but targets a positive iso-offset
// (a parallel surface of the SDF) drawn back-facing — a clean toon outline
// with no artifacts in concave joints.
//
// Everything is per-vertex: no raymarching per pixel, no skinning, one draw
// call per goober per pass. That's what keeps it mobile-friendly.
// ---------------------------------------------------------------------------

export const MAX_PRIMS = 28;

const COMMON = /* glsl */ `
  uniform vec4 uA[${MAX_PRIMS}];   // xyz = end A, w = radius at A
  uniform vec4 uB[${MAX_PRIMS}];   // xyz = end B, w = radius at B
  uniform vec4 uCol[${MAX_PRIMS}]; // rgb = albedo, w = blend radius (smin k)
  uniform int uCount;
  uniform float uInflate;

  // iq's exact round-cone SDF
  float sdRC(vec3 p, vec4 A, vec4 B) {
    vec3 a = A.xyz; vec3 b = B.xyz; float r1 = A.w; float r2 = B.w;
    vec3 ba = b - a;
    float l2 = dot(ba, ba);
    float rr = r1 - r2;
    float a2 = l2 - rr * rr;
    float il2 = 1.0 / max(l2, 1e-8);
    vec3 pa = p - a;
    float y = dot(pa, ba);
    float z = y - l2;
    vec3 xv = pa * l2 - ba * y;
    float x2 = dot(xv, xv);
    float y2 = y * y * l2;
    float z2 = z * z * l2;
    float k = sign(rr) * rr * rr * x2;
    if (sign(z) * a2 * z2 > k) return sqrt(x2 + z2) * il2 - r2;
    if (sign(y) * a2 * y2 < k) return sqrt(x2 + y2) * il2 - r1;
    return (sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
  }

  // smooth-min union of all primitives (per-primitive blend radius, so thin
  // parts like antennae can cap their blend and not dissolve into the body)
  float mapd(vec3 p) {
    float d = 1e5;
    for (int i = 0; i < ${MAX_PRIMS}; i++) {
      if (i >= uCount) break;
      float di = sdRC(p, uA[i], uB[i]);
      float k = uCol[i].w;
      float h = clamp(0.5 + 0.5 * (d - di) / k, 0.0, 1.0);
      d = mix(d, di, h) - k * h * (1.0 - h);
    }
    return d;
  }

  // same walk, but blending albedo by SDF proximity — free soft gradients
  // at every join
  vec3 mapcol(vec3 p) {
    float d = 1e5;
    vec3 c = uCol[0].rgb;
    for (int i = 0; i < ${MAX_PRIMS}; i++) {
      if (i >= uCount) break;
      float di = sdRC(p, uA[i], uB[i]);
      float k = uCol[i].w;
      float h = clamp(0.5 + 0.5 * (d - di) / k, 0.0, 1.0);
      c = mix(c, uCol[i].rgb, h);
      d = mix(d, di, h) - k * h * (1.0 - h);
    }
    return c;
  }
`;

const VERTEX = /* glsl */ `
  attribute float aInst;
  uniform float uIso; // 0 for the body pass, +outlineWidth for the outline pass

  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vWorld;
  varying vec3 vObj;

  ${COMMON}

  void main() {
    int pi = int(aInst + 0.5);
    vec4 A = uA[pi];
    vec4 B = uB[pi];

    // wrap the canonical capsule (radius 1, spine y:0..1, spherical caps)
    // around the current primitive, inflated past the max blend bulge
    vec3 ba = B.xyz - A.xyz;
    float len = length(ba);
    vec3 t = len > 1e-5 ? ba / len : vec3(0.0, 1.0, 0.0);
    vec3 ref = abs(t.y) > 0.99 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 n1 = normalize(cross(t, ref));
    vec3 n2 = cross(n1, t);

    float h = clamp(position.y, 0.0, 1.0);
    float over = position.y - h; // cap overshoot, in [-1, 1]
    float rr = mix(A.w, B.w, h) + uInflate;
    vec3 radial = n1 * position.x + n2 * position.z;
    vec3 p = A.xyz + t * (h * len) + (radial + t * over) * rr;
    vec3 shellN = normalize(radial + t * over + vec3(1e-5));

    // Buried start (another primitive swallowed this region): tuck just
    // under the true skin instead of popping out. The tuck depth adapts to
    // the primitive's own radius, so thin parts never chase an inset
    // surface that doesn't exist (which would diverge into spikes), and
    // transition triangles stay within a couple of centimeters of the skin.
    float d0 = mapd(p);
    float tuck = min(min(A.w, B.w) * 0.5, 0.02);
    float iso = d0 < -0.022 ? -tuck : uIso;

    // sphere-trace along the inward shell normal onto the target surface
    vec3 dir = -shellN;
    for (int i = 0; i < MARCH_STEPS; i++) {
      float d = mapd(p) - iso;
      p += dir * d * (d < 0.0 ? 0.72 : 1.0);
    }

    // normal from the SDF gradient → lighting flows continuously across joins
    vec2 e = vec2(1.0, -1.0) * 0.0045;
    vec3 g = normalize(
      e.xyy * mapd(p + e.xyy) + e.yyx * mapd(p + e.yyx) +
      e.yxy * mapd(p + e.yxy) + e.xxx * mapd(p + e.xxx));

    vColor = mapcol(p);
    vObj = p;
    vNormal = normalize(mat3(modelMatrix) * g);
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vWorld = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FRAG_BODY = /* glsl */ `
  precision highp float;
  varying vec3 vNormal;
  varying vec3 vColor;
  varying vec3 vWorld;
  varying vec3 vObj;

  uniform vec3 uLightDir;
  uniform vec3 uCamPos;
  uniform vec3 uFogColor;
  uniform vec2 uFogRange;
  uniform float uGroundY;

  float hash(vec3 p) {
    p = fract(p * 0.3183099 + 0.1);
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float vnoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x),
          mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x),
          mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }

  void main() {
    vec3 n = normalize(vNormal);
    vec3 v = normalize(uCamPos - vWorld);
    float ndl = dot(n, uLightDir);

    vec3 col = vColor;

    // watercolor paper: fine grain + broad splotches that shift saturation
    float grain = vnoise(vObj * 9.0) * 0.6 + vnoise(vObj * 22.0) * 0.4;
    col *= 0.955 + 0.09 * grain;
    float splotch = vnoise(vObj * 2.6 + 7.0);
    col = mix(col, col * vec3(0.90, 0.88, 0.97), smoothstep(0.45, 0.85, splotch) * 0.45);

    // soft two-band toon ramp with a cool shadow and a warm top band
    float lit = smoothstep(0.02, 0.30, ndl);
    float hi = smoothstep(0.55, 0.75, ndl);
    vec3 ramp = mix(vec3(0.60, 0.63, 0.80), vec3(1.02, 1.0, 0.96), lit);
    ramp += vec3(0.13, 0.11, 0.07) * hi;
    vec3 c = col * ramp;

    // hemisphere bounce: green from the grass below, blue from the sky
    c += col * mix(vec3(0.10, 0.13, 0.05), vec3(0.05, 0.08, 0.11), n.y * 0.5 + 0.5);

    // small toon sheen
    vec3 r = reflect(-uLightDir, n);
    c += vec3(1.0, 0.97, 0.9) * smoothstep(0.66, 0.72, dot(r, v)) * 0.10;

    // warm rim on the lit side
    float fres = 1.0 - max(dot(n, v), 0.0);
    c += vec3(1.0, 0.92, 0.75) * pow(fres, 3.0) * clamp(ndl * 0.5 + 0.5, 0.0, 1.0) * 0.16;

    // painted silhouette: darken + saturate toward the edge
    float ink = smoothstep(0.52, 0.94, fres);
    c = mix(c, c * c * 1.3 + col * vec3(0.06, 0.03, 0.09), ink * 0.65);

    // fake contact occlusion near the ground
    c *= mix(0.80, 1.0, clamp((vWorld.y - uGroundY) * 1.8, 0.0, 1.0));

    // distance fog to the pale horizon
    float fog = smoothstep(uFogRange.x, uFogRange.y, length(vWorld - uCamPos));
    c = mix(c, uFogColor, fog);

    gl_FragColor = vec4(c, 1.0);
  }
`;

const FRAG_OUTLINE = /* glsl */ `
  precision highp float;
  varying vec3 vColor;
  varying vec3 vWorld;
  uniform vec3 uCamPos;
  uniform vec3 uFogColor;
  uniform vec2 uFogRange;

  void main() {
    vec3 c = vColor * vColor * vec3(0.62, 0.5, 0.72) + vec3(0.02, 0.01, 0.04);
    float fog = smoothstep(uFogRange.x, uFogRange.y, length(vWorld - uCamPos));
    c = mix(c, uFogColor, fog);
    gl_FragColor = vec4(c, 1.0);
  }
`;

// Builds the body + outline material pair for one goober. They share the same
// uniform value objects, so the animator writes primitive data exactly once.
export function makeGooberMaterials(globals, outlineWidth) {
  const prims = {
    uA: { value: Array.from({ length: MAX_PRIMS }, () => new THREE.Vector4(0, 0, 0, 0.01)) },
    uB: { value: Array.from({ length: MAX_PRIMS }, () => new THREE.Vector4(0, 0.01, 0, 0.01)) },
    uCol: { value: Array.from({ length: MAX_PRIMS }, () => new THREE.Vector4(1, 0, 1, 0.1)) },
    uCount: { value: 0 },
    uInflate: { value: 0.1 },
    uGroundY: { value: 0 },
  };

  const shared = {
    ...prims,
    uLightDir: globals.uLightDir,
    uCamPos: globals.uCamPos,
    uFogColor: globals.uFogColor,
    uFogRange: globals.uFogRange,
  };

  const body = new THREE.ShaderMaterial({
    uniforms: { ...shared, uIso: { value: 0 } },
    vertexShader: VERTEX,
    fragmentShader: FRAG_BODY,
    defines: { MARCH_STEPS: 9 },
    side: THREE.FrontSide,
  });

  const outline = new THREE.ShaderMaterial({
    uniforms: { ...shared, uIso: { value: outlineWidth } },
    vertexShader: VERTEX,
    fragmentShader: FRAG_OUTLINE,
    defines: { MARCH_STEPS: 6 },
    side: THREE.BackSide,
    // push the outline slightly away in depth: sliver triangles from the
    // buried-vertex transition hide behind the body skin instead of
    // streaking across it
    polygonOffset: true,
    polygonOffsetFactor: 4,
    polygonOffsetUnits: 12,
  });

  return { body, outline, prims };
}
