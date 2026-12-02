// Offline HTTPS routing fixture: no listening port, provider or wallet session.
const { chromium } = require('../../dapp/node_modules/playwright');
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const root = path.resolve(process.argv[2]);
  const browser = await chromium.launch({executablePath: process.env.CHROME_EXECUTABLE || '/opt/google/chrome/chrome', args: ['--no-sandbox']});
  try {
    const page = await browser.newPage();
    await page.addInitScript(() => {
      window.policyViolations = [];
      document.addEventListener('securitypolicyviolation', e => window.policyViolations.push([e.effectiveDirective, e.blockedURI]));
    });
    const headers = Object.fromEntries(fs.readFileSync(path.join(root, '_headers'), 'utf8').split('\n').filter(l => l.startsWith('  ')).map(l => {const i=l.indexOf(':'); return [l.slice(0,i).trim(),l.slice(i+1).trim()]}));
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin !== 'https://app.suifleet.io') return route.fulfill({status:200, headers:{'Access-Control-Allow-Origin':'*'}, body:'{}'});
      let name = decodeURIComponent(url.pathname);
      if (name.endsWith('/')) name += 'index.html';
      const file = path.resolve(root, '.' + name);
      if (!file.startsWith(root + '/') || !fs.existsSync(file)) return route.fulfill({status:404,body:'fixture missing'});
      const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.svg':'image/svg+xml'};
      await route.fulfill({body:fs.readFileSync(file),headers:{...headers,'Content-Type':types[path.extname(file)] || 'text/plain'}});
    });
    await page.goto('https://app.suifleet.io/', {waitUntil:'networkidle'});
    await page.getByRole('link', {name:'Get started',exact:true}).first().waitFor();
    // Compare the guide's entry points with the current real console export.
    // Signed-out navigation only: this establishes no wallet or transaction flow.
    const steps = JSON.parse(fs.readFileSync(path.join(__dirname, '../guide/steps.json'))).steps;
    for (const step of steps) {
      await page.goto('https://app.suifleet.io/' + step.console_route, {waitUntil:'networkidle'});
      await page.getByRole('navigation', {name:'Main', exact:true})
        .getByRole('link', {name:step.console_label, exact:true}).filter({visible:true}).waitFor();
      // Pages whose heading is the menu label itself (Software's page heading is "Software library").
      if (['capacity-plan', 'deploy-group', 'staged-rollout'].includes(step.id)) {
        await page.getByRole('heading', {name:step.console_label, exact:true}).waitFor();
      }
    }
    // Probe every explicit connect source through the browser's actual CSP.
    // Responses are offline fixtures; this establishes no provider availability.
    const policy = headers['Content-Security-Policy'];
    const connect = policy.split(';').find(p => p.trim().startsWith('connect-src ')).trim().split(/\s+/).slice(1).filter(p => p.startsWith('https://'));
    await page.evaluate(async endpoints => {
      await Promise.all(endpoints.map(url => fetch(url + '/csp-probe').catch(() => {})));
    }, connect);
    const violations = await page.evaluate(() => window.policyViolations);
    const scripts = violations.filter(([directive]) => directive.startsWith('script-src') || directive.startsWith('connect-src'));
    if (scripts.length) throw new Error(JSON.stringify(scripts));
    console.log('Offline console rendered with generated CSP; no script/connect policy violations. No wallet/provider acceptance.');
  } finally {await browser.close();}
})().catch(e => {console.error(e);process.exitCode=1;});
