// Opens the demo (node test/demo.ts) as an iPhone and logs in, for trying a change the way it is used. Nothing here is real and nothing leaves this computer.
// import { open } from './look.mjs'; const { page, shot, done } = await open({ dark: true, slow: 700, size: 'iPhone 14' });
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const URL = 'http://localhost:8787/upload';
export async function open({ dark = false, slow = 400, size = 'iPhone 14', out = '/tmp' } = {}) {
  const browser = await chromium.launch();
  const context = await browser.newContext({ ...devices[size], deviceScaleFactor: 2, colorScheme: dark ? 'dark' : 'light', serviceWorkers: 'block' });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/upload/api/**', async r => { await new Promise(x => setTimeout(x, slow)); r.continue().catch(() => {}); }); // A phone, not a cable
  await page.goto(URL);
  await page.fill('[name=username]', 'diez'); await page.fill('[name=password]', 'local-test-password');
  await page.click('#login button'); await page.waitForSelector('#app:not([hidden])'); await page.waitForTimeout(1500);
  return { page, errors, shot: name => page.screenshot({ path: `${out}/${name}.png` }), done: () => browser.close() };
}
