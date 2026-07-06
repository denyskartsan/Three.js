import { chromium } from 'playwright';

// record.mjs <outDir> [seconds] — records a video of the scene
const outDir = process.argv[2] ?? '.';
const secs = Number(process.argv[3] ?? 8);

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const ctx = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  recordVideo: { dir: outDir, size: { width: 1280, height: 720 } },
});
const page = await ctx.newPage();
await page.goto('http://localhost:5199', { waitUntil: 'load' });
await page.waitForTimeout(secs * 1000);
await ctx.close();
const path = await page.video().path();
console.log('VIDEO:', path);
await browser.close();
