import { chromium } from 'playwright';

// closeup.mjs <outDir> — parks the camera near each goober and screenshots it
const outDir = process.argv[2] ?? '.';

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
const logs = [];
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
await page.goto('http://localhost:5199', { waitUntil: 'load' });
await page.waitForTimeout(3000);

const n = await page.evaluate(() => window.__goo.goobers.length);
for (let i = 0; i < n; i++) {
  await page.evaluate((idx) => {
    const { camera, controls, goobers } = window.__goo;
    const g = goobers[idx];
    if (!g) return;
    const a = g.heading + 2.6; // three-quarter front view
    const d = 3.2 * g.scl;
    const lift = g.shadowLift ?? 0;
    controls.target.set(g.pos.x, g.pos.y + 0.75 * g.scl + lift * 0.6, g.pos.z);
    camera.position.set(
      g.pos.x + Math.sin(a) * d,
      g.pos.y + 1.3 * g.scl + lift * 0.6,
      g.pos.z + Math.cos(a) * d,
    );
  }, i);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${outDir}/close-${i}.png` });
}
console.log(logs.length ? logs.join('\n') : 'OK');
await browser.close();
