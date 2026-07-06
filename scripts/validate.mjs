import { chromium } from 'playwright';

// validate.mjs <outDir> — FPS probe, interaction smoke test, stress test
const outDir = process.argv[2] ?? '.';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });
const errors = [];
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error') errors.push(`[console] ${m.text()}`); });

await page.goto('http://localhost:5199', { waitUntil: 'load' });
await page.waitForTimeout(2500);

async function fps(ms = 2500) {
  return page.evaluate(async (dur) => {
    let frames = 0;
    const t0 = performance.now();
    await new Promise((res) => {
      const tick = () => {
        frames++;
        if (performance.now() - t0 < dur) requestAnimationFrame(tick);
        else res();
      };
      requestAnimationFrame(tick);
    });
    return Math.round((frames / (performance.now() - t0)) * 1000);
  }, ms);
}

const count = () => page.evaluate(() => window.__goo.goobers.filter((g) => g.popTarget > 0).length);

console.log('fps(5 goobers):', await fps());
console.log('count:', await count());

// click empty ground (bottom-center of screen) → should spawn
await page.mouse.click(720, 640);
await page.waitForTimeout(800);
console.log('count after ground click:', await count());

// click on a goober → reroll (dismiss + spawn)
const pt = await page.evaluate(() => {
  const { camera, goobers, THREE } = window.__goo;
  const g = goobers.find((x) => x.popTarget > 0);
  const v = new THREE.Vector3(g.pos.x, g.pos.y + 0.7 * g.scl, g.pos.z).project(camera);
  return { x: ((v.x + 1) / 2) * window.innerWidth, y: ((1 - v.y) / 2) * window.innerHeight };
});
await page.mouse.click(pt.x, pt.y);
await page.waitForTimeout(1200);
console.log('count after goober click (reroll):', await count());

// R = reroll everyone
await page.keyboard.press('r');
await page.waitForTimeout(1500);
console.log('count after R:', await count());

// stress: fill to 10 goobers
await page.evaluate(() => {
  const { spawn } = window.__goo;
  for (let i = 0; i < 5; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 2 + Math.random() * 6;
    spawn(undefined, Math.sin(a) * r, Math.cos(a) * r);
  }
});
await page.waitForTimeout(2000);
console.log('count after stress spawn:', await count());
console.log('fps(10 goobers):', await fps());

await page.screenshot({ path: `${outDir}/validate.png` });
console.log(errors.length ? errors.join('\n') : 'NO_ERRORS');
await browser.close();
