import { chromium } from 'playwright';

const outDir = process.argv[2] ?? '.';
const waitMs = Number(process.argv[3] ?? 3500);

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 800 } });

const logs = [];
page.on('console', (m) => {
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`);
});
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

await page.goto('http://localhost:5199', { waitUntil: 'load' });
await page.waitForTimeout(waitMs);
await page.screenshot({ path: `${outDir}/shot-1.png` });
await page.waitForTimeout(2500);
await page.screenshot({ path: `${outDir}/shot-2.png` });
await page.waitForTimeout(2500);
await page.screenshot({ path: `${outDir}/shot-3.png` });

console.log(logs.length ? logs.join('\n') : 'NO_CONSOLE_ERRORS');
await browser.close();
