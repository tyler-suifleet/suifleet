// The funding planner: sliders plus typed numbers, up to 10,000 devices and 24 months, logs kept up to two years.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const { appRequire } = require('./frontend_test_utils.cjs');
const { build } = appRequire('esbuild'), { chromium } = appRequire('playwright');
(async () => {
  const root = path.resolve(__dirname, '..'), entry = path.join(__dirname, 'browser/funding-planner.jsx');
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'manifests/fixture.localnet.json')));
  manifest.network = 'testnet'; manifest.chain_identifier = '4c78adac';
  const result = await build({ entryPoints: [entry], bundle: true, write: false, platform: 'browser', jsx: 'automatic', nodePaths: [path.join(root, 'dapp/node_modules')], alias: { '@': path.join(root, 'dapp/src') },
    plugins: [{ name: 'planner-fixture', setup(b) { b.onResolve({ filter: /^@\/hooks\/useCostQuote$/ }, () => ({ path: entry })); } }],
    define: { 'process.env': '{}', 'process.env.NODE_ENV': '"production"', 'process.env.NEXT_PUBLIC_DEPLOYMENT_MANIFEST': JSON.stringify(JSON.stringify(manifest)) } });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || '/opt/google/chrome/chrome', headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } }), errors = [];
    page.setDefaultTimeout(5000); page.on('pageerror', e => errors.push(e.message));
    const cssPath = path.join(root, 'dapp/src/app/globals.css');
    const css = (await appRequire('postcss')([appRequire('@tailwindcss/postcss')({ base: path.join(root, 'dapp') })]).process(await fs.readFile(cssPath, 'utf8'), { from: cssPath })).css;
    await page.route('http://fleet.test/**', r => r.fulfill({ contentType: 'text/html', body: '<style>' + css + '</style><body class="p-4"><div id="root"></div></body>' }));
    await page.goto('http://fleet.test'); await page.addScriptTag({ content: result.outputFiles[0].text });
    await page.getByTestId('plan-sui').waitFor();
    const devices = page.getByRole('textbox', { name: 'Devices, typed' }), months = page.getByRole('textbox', { name: 'Months to cover, typed' });
    const total = () => page.getByTestId('plan-sui').innerText();
    assert.equal(await devices.inputValue(), '3', 'starts at the fleet size');
    const small = await total();
    await devices.fill('2500'); await devices.press('Enter');
    assert.equal(await devices.inputValue(), '2,500');
    assert.equal(await page.locator('#plan-devices').getAttribute('aria-valuetext'), '2,500 devices');
    assert.notEqual(await total(), small, 'the total follows the typed number');
    await devices.fill('50000'); await devices.blur();
    assert.equal(await devices.inputValue(), '10,000', 'typed values are capped at 10,000');
    await page.locator('#plan-devices').fill('0');
    assert.equal(await devices.inputValue(), '1', 'the slider reaches 1');
    await page.locator('#plan-devices').fill('1000');
    assert.equal(await devices.inputValue(), '10,000', 'and 10,000');
    await devices.fill('abc'); await devices.blur();
    assert.equal(await devices.inputValue(), '10,000', 'invalid text keeps the previous value');
    await months.fill('18'); await months.press('Enter');
    assert.match(await page.getByText(/Estimated cost for/).innerText(), /18 months/);
    const keep = page.locator('#plan-keep');
    await keep.fill('4');
    assert.equal(await keep.getAttribute('aria-valuetext'), '2 years');
    const twoYears = await page.evaluate(() => window.__estimates.at(-1).walDepositFrost.toString());
    await keep.fill('1');
    const oneMonth = await page.evaluate(() => window.__estimates.at(-1).walDepositFrost.toString());
    assert.ok(BigInt(twoYears) > BigInt(oneMonth) * 10n, 'two years of logs costs far more storage than one month');
    await keep.fill('4');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.setViewportSize({ width: 375, height: 667 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'no sideways scrolling on phones');
    assert.match(await page.locator('[data-testid=plan-sui] ~ span').last().innerText(), /^≈ \$[0-9]{1,3}(,[0-9]{3})*\.[0-9]{2}$/, 'dollar total has thousands separators');
    assert.deepEqual(errors, []);
    console.log('PASS: funding planner typed numbers and sliders (1–10,000 devices, up to 24 months), clamping, 2-year log retention priced, phone width');
  } finally { await browser.close(); }
})().catch(e => { console.error(e); process.exit(1); });
