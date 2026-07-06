import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createWorld } from './world.js';
import { Goober } from './goobers/goober.js';
import { generateSpec, ARCHETYPES } from './goobers/spec.js';

const app = document.getElementById('app');

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
app.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 700);
camera.position.set(0, 3.4, 13);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(0, 0.8, 0);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.maxPolarAngle = 1.52;
controls.minPolarAngle = 0.25;
controls.minDistance = 4;
controls.maxDistance = 32;
controls.enablePan = false;

const world = createWorld(scene);

// --- goober management -------------------------------------------------------

const goobers = [];
let seed = (Math.random() * 1e9) | 0;
const MAX_GOOBERS = 10;

function spawn(archetype, x, z, heading, hue) {
  if (goobers.filter((g) => g.popTarget > 0).length >= MAX_GOOBERS) {
    goobers.find((g) => g.popTarget > 0)?.dismiss();
  }
  seed = (seed + 0x9e3779b9 + ((Math.random() * 0xffff) | 0)) >>> 0;
  const spec = generateSpec(seed, archetype, hue);
  const g = new Goober(spec, world);
  g.place(x, z, heading);
  scene.add(g.root);
  goobers.push(g);
  world.dust.burst(g.pos, 5, { size: 0.09 * g.size, up: 0.5 });
  return g;
}

function reroll(g) {
  g.dismiss();
  spawn(g.spec.archetype, g.pos.x, g.pos.z, g.heading);
}

// opening cast — one of each, colored and arranged like the reference shot
spawn('flyer', -1.8, -1.6, undefined, 0.56); // sky blue
spawn('quad', -3.6, 0.4, 1.9, 0.015); // coral red
spawn('biped', -1.7, 1.6, 0.4, 0.06); // tangerine
spawn('hopper', 2.4, 0.4, -0.6, 0.93); // bubblegum
spawn('hexa', 3.2, 2.8, -1.2, 0.72); // grape

// --- interactions -------------------------------------------------------------

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const sphere = new THREE.Sphere();
const hit = new THREE.Vector3();
let downAt = null;

renderer.domElement.addEventListener('pointerdown', (e) => {
  downAt = { x: e.clientX, y: e.clientY };
});

renderer.domElement.addEventListener('pointerup', (e) => {
  if (!downAt) return;
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  downAt = null;
  if (moved > 6) return; // it was a drag

  ndc.set((e.clientX / window.innerWidth) * 2 - 1, -(e.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);

  // goobers first (manual sphere test — the shells live on the GPU)
  let best = null;
  let bestD = Infinity;
  for (const g of goobers) {
    if (g.popTarget === 0) continue;
    sphere.center.copy(g.pos);
    sphere.center.y += 0.85 * g.scl + g.shadowLift * 0.5;
    sphere.radius = 1.05 * g.scl;
    if (raycaster.ray.intersectSphere(sphere, hit)) {
      const d = hit.distanceTo(camera.position);
      if (d < bestD) {
        bestD = d;
        best = g;
      }
    }
  }
  if (best) {
    reroll(best);
    return;
  }

  const hits = raycaster.intersectObject(world.ground);
  if (hits.length) {
    const p = hits[0].point;
    if (Math.hypot(p.x, p.z) < 11) {
      spawn(undefined, p.x, p.z);
    }
  }
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'r' || e.key === 'R') {
    for (const g of [...goobers]) {
      if (g.popTarget > 0) reroll(g);
    }
  }
});

// --- gentle separation so goobers don't merge into one mega-goober ------------

function separate() {
  for (let i = 0; i < goobers.length; i++) {
    for (let j = i + 1; j < goobers.length; j++) {
      const a = goobers[i];
      const b = goobers[j];
      const dx = b.pos.x - a.pos.x;
      const dz = b.pos.z - a.pos.z;
      const d = Math.hypot(dx, dz);
      const minD = (a.scl + b.scl) * 1.05;
      if (d > 1e-4 && d < minD) {
        const push = ((minD - d) / d) * 0.6;
        a.pos.x -= dx * push;
        a.pos.z -= dz * push;
        b.pos.x += dx * push;
        b.pos.z += dz * push;
      }
    }
  }
}

// --- loop ----------------------------------------------------------------------

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// handy for debugging / driving screenshots
window.__goo = { camera, controls, goobers, spawn, THREE };

const clock = new THREE.Clock();
let t = 0;

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 1 / 20);
  t += dt;

  controls.update();
  world.update(dt, camera);

  for (let i = goobers.length - 1; i >= 0; i--) {
    const g = goobers[i];
    g.update(dt, t);
    if (g.dead) {
      scene.remove(g.root);
      g.dispose();
      goobers.splice(i, 1);
    }
  }
  separate();

  renderer.render(scene, camera);
});
