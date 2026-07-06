import * as THREE from 'three';

// ---------------------------------------------------------------------------
// The tiny pastel planet: gradient sky dome, a huge sphere for gently curved
// ground with watercolor blotches, shared lighting/fog globals and a pooled
// dust-puff system for footsteps and hops.
// ---------------------------------------------------------------------------

const GROUND_R = 150;

const NOISE = /* glsl */ `
  float hash2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
  }
  float vnoise2(vec2 x) {
    vec2 i = floor(x);
    vec2 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash2(i), hash2(i + vec2(1, 0)), f.x),
               mix(hash2(i + vec2(0, 1)), hash2(i + vec2(1, 1)), f.x), f.y);
  }
`;

function makeSky(globals) {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uLightDir: globals.uLightDir },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vDir;
      uniform vec3 uLightDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, -0.05, 1.0);
        vec3 top = vec3(0.53, 0.76, 0.92);
        vec3 horizon = vec3(0.80, 0.90, 0.95);
        vec3 c = mix(horizon, top, pow(clamp(h * 1.6, 0.0, 1.0), 0.75));
        c += vec3(0.10, 0.08, 0.05) * pow(max(dot(d, uLightDir), 0.0), 12.0);
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(320, 32, 16), mat);
  sky.frustumCulled = false;
  return sky;
}

function makeGround(globals) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uCamPos: globals.uCamPos,
      uFogColor: globals.uFogColor,
      uFogRange: globals.uFogRange,
      uLightDir: globals.uLightDir,
    },
    vertexShader: /* glsl */ `
      varying vec3 vW;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vW;
      uniform vec3 uCamPos;
      uniform vec3 uFogColor;
      uniform vec2 uFogRange;
      ${NOISE}
      void main() {
        float r = length(vW.xz);
        // pale storybook green, a touch warmer near the middle of the stage
        vec3 c = mix(vec3(0.845, 0.925, 0.72), vec3(0.78, 0.885, 0.74), smoothstep(3.0, 55.0, r));
        // soft darker blotches, like watercolor pooling
        float b1 = vnoise2(vW.xz * 0.16 + 13.0);
        c = mix(c, c * vec3(0.90, 0.94, 0.86), smoothstep(0.52, 0.8, b1) * 0.55);
        float b2 = vnoise2(vW.xz * 0.55 + 4.0);
        c = mix(c, c * vec3(0.945, 0.97, 0.93), smoothstep(0.55, 0.85, b2) * 0.5);
        // fine paper grain
        c *= 0.985 + 0.028 * vnoise2(vW.xz * 5.0);
        float fog = smoothstep(uFogRange.x, uFogRange.y, distance(vW, uCamPos));
        c = mix(c, uFogColor, fog);
        gl_FragColor = vec4(c, 1.0);
      }
    `,
  });
  const geo = new THREE.SphereGeometry(GROUND_R, 128, 64);
  const ground = new THREE.Mesh(geo, mat);
  ground.position.y = -GROUND_R;
  return ground;
}

function makeBlobTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
  g.addColorStop(0, 'rgba(38, 60, 44, 0.85)');
  g.addColorStop(0.55, 'rgba(38, 60, 44, 0.45)');
  g.addColorStop(1, 'rgba(38, 60, 44, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// pooled dust puffs: little opaque blobs that swell and shrink — no alpha
// sorting, no transparency cost
class Dust {
  constructor(scene) {
    this.N = 56;
    this.mesh = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      this.N,
    );
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.parts = Array.from({ length: this.N }, () => ({
      life: 1e9, ttl: 1, pos: new THREE.Vector3(), vel: new THREE.Vector3(), size: 0.1,
    }));
    this.cursor = 0;
    this.dummy = new THREE.Object3D();
    this.color = new THREE.Color();
    scene.add(this.mesh);
    for (let i = 0; i < this.N; i++) {
      this.mesh.setColorAt(i, this.color.setRGB(0.93, 0.95, 0.85));
    }
  }

  burst(pos, count, { size = 0.08, up = 0.3 } = {}) {
    for (let i = 0; i < count; i++) {
      const p = this.parts[this.cursor];
      this.cursor = (this.cursor + 1) % this.N;
      p.life = 0;
      p.ttl = 0.45 + Math.random() * 0.3;
      p.pos.copy(pos);
      p.pos.y += 0.02;
      const a = Math.random() * Math.PI * 2;
      const r = 0.3 + Math.random() * 0.7;
      p.vel.set(Math.sin(a) * r, up * (0.6 + Math.random() * 0.8), Math.cos(a) * r)
        .multiplyScalar(0.9);
      p.size = size * (0.7 + Math.random() * 0.7);
      const tint = 0.84 + Math.random() * 0.08;
      this.mesh.setColorAt((this.cursor + this.N - 1) % this.N, this.color.setRGB(tint, tint + 0.05, tint - 0.05));
    }
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  update(dt) {
    const d = this.dummy;
    for (let i = 0; i < this.N; i++) {
      const p = this.parts[i];
      p.life += dt;
      const u = p.life / p.ttl;
      if (u >= 1) {
        d.position.set(0, -100, 0);
        d.scale.setScalar(0.0001);
      } else {
        p.vel.multiplyScalar(Math.exp(-2.5 * dt));
        p.vel.y += 0.35 * dt;
        p.pos.addScaledVector(p.vel, dt);
        d.position.copy(p.pos);
        d.scale.setScalar(p.size * Math.pow(Math.sin(u * Math.PI), 0.65) * (0.8 + u * 1.0));
      }
      d.updateMatrix();
      this.mesh.setMatrixAt(i, d.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

export function createWorld(scene) {
  const globals = {
    uLightDir: { value: new THREE.Vector3(0.5, 0.85, 0.4).normalize() },
    uCamPos: { value: new THREE.Vector3() },
    uFogColor: { value: new THREE.Color(0.80, 0.90, 0.93) },
    uFogRange: { value: new THREE.Vector2(40, 190) },
  };

  scene.add(makeSky(globals));
  const ground = makeGround(globals);
  scene.add(ground);

  const dust = new Dust(scene);

  return {
    globals,
    ground,
    dust,
    blobTexture: makeBlobTexture(),
    blobGeo: new THREE.PlaneGeometry(1.7, 1.7),
    groundY(x, z) {
      return Math.sqrt(Math.max(GROUND_R * GROUND_R - x * x - z * z, 0)) - GROUND_R;
    },
    update(dt, camera) {
      globals.uCamPos.value.copy(camera.position);
      dust.update(dt);
    },
  };
}
