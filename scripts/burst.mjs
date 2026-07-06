import { chromium } from 'playwright';

// burst.mjs <outDir> — rapid screenshot burst following the quad goober
const outDir = process.argv[2] ?? '.';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 960, height: 600 } });
await page.goto('http://localhost:5199', { waitUntil: 'load' });
await page.waitForTimeout(2500);

for (let i = 0; i < 8; i++) {
  await page.evaluate(() => {
    const { camera, controls, goobers } = window.__goo;
    const g = goobers.find((x) => x.spec.archetype === 'quad') ?? goobers[0];
    const a = g.heading + 2.2;
    const d = 3.4 * g.scl;
    controls.target.set(g.pos.x, g.pos.y + 0.6 * g.scl, g.pos.z);
    camera.position.set(g.pos.x + Math.sin(a) * d, g.pos.y + 1.4 * g.scl, g.pos.z + Math.cos(a) * d);
  });
  await page.screenshot({ path: `${outDir}/burst-${i}.png` });
  await page.waitForTimeout(350);
}
await browser.close();
console.log('DONE');
