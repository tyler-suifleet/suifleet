// Phones get an "Open in Slush" universal link; computers, signed-in users and wallet-app browsers do not.
const path = require('node:path'), assert = require('node:assert/strict');
const { appRequire } = require('./frontend_test_utils.cjs');
const { build } = appRequire('esbuild'), { chromium, devices } = appRequire('playwright');
(async () => {
  const root = path.resolve(__dirname, '..'), entry = path.join(__dirname, 'browser/open-in-wallet.jsx');
  const result = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', jsx: 'automatic', nodePaths: [path.join(root, 'dapp/node_modules')], alias: { '@': path.join(root, 'dapp/src') },
    plugins: [{ name: 'account', setup(b) { b.onResolve({ filter: /^@\/hooks\/useCurrentAccount$/ }, () => ({ path: entry })); } }],
    define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"' } });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  const PAGE = 'https://app.fixture.test/devices/?device=0xabc#overview';
  async function render(context, init) {
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    if (init) await page.addInitScript(init);
    await page.route('https://app.fixture.test/**', r => r.fulfill({ contentType: 'text/html', body: '<body><div id="root"></div></body>' }));
    await page.goto(PAGE); await page.addScriptTag({ content: result.outputFiles[0].text }); await page.waitForTimeout(300);
    assert.deepEqual(errors, []);
    return page;
  }
  try {
    const phone = await browser.newContext({ ...devices['iPhone 13'] });
    let page = await render(phone);
    const link = page.getByRole('link', { name: 'Open in Slush' });
    assert.equal(await link.getAttribute('href'), 'https://my.slush.app/browse/' + PAGE, 'documented universal link to this exact page');
    // Inside a wallet app's browser the wallet injects itself (Wallet Standard window event): no link.
    page = await render(phone, () => window.addEventListener('wallet-standard:app-ready', e => e.detail.register({ name: 'Slush', version: '1.0.0', chains: [], features: {}, accounts: [] })));
    assert.equal(await page.getByRole('link', { name: 'Open in Slush' }).count(), 0);
    page = await render(phone, () => { window.__account = { address: '0x1' }; });
    assert.equal(await page.getByRole('link', { name: 'Open in Slush' }).count(), 0, 'hidden once signed in');
    const android = await browser.newContext({ ...devices['Pixel 7'] });
    assert.equal(await (await render(android)).getByRole('link', { name: 'Open in Slush' }).count(), 1);
    const desktop = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    assert.equal(await (await render(desktop)).getByRole('link', { name: 'Open in Slush' }).count(), 0, 'computers use extensions or the Slush web wallet');
    console.log('PASS: Open in Slush shows on iPhone/Android with the exact-page universal link, hidden on desktop, when signed in, and inside a wallet app browser');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
