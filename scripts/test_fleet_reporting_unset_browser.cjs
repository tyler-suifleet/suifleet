// Regression: a fleet without reporting must resolve to "not set up", not a query error.
const assert=require('node:assert/strict'),path=require('node:path');
const {appRequire}=require('./frontend_test_utils.cjs');
const {build}=appRequire('esbuild'),{chromium}=appRequire('playwright');
(async()=>{
 const fixture=path.resolve(__dirname,'browser/reporting-unset-fixture.jsx');
 const hook=path.resolve(__dirname,'../dapp/src/hooks/useFleetDataConfig.ts');
 const aliases=Object.fromEntries(['@/hooks/useFleetSelection','@/lib/fleet-reporting','@/lib/fleet-data','@mysten/dapp-kit-react'].map(name=>[name,fixture]));
 aliases['@/hooks/useFleetDataConfig']=hook;
 const {outputFiles}=await build({entryPoints:[fixture],bundle:true,platform:'browser',write:false,jsx:'automatic',banner:{js:'var process = { env: {} };'},nodePaths:[path.resolve(__dirname,'../dapp/node_modules')],alias:aliases,plugins:[{name:'fixture-selection',setup(b){b.onResolve({filter:/\/useFleetSelection$/},()=>({path:fixture}))}}],define:{'process.env.NODE_ENV':'"development"'}});
 const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||'/opt/google/chrome/chrome',headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://reporting.invalid/**',r=>r.fulfill({contentType:'text/html',body:'<div id="root"></div><script src="https://bundle.invalid/app.js"></script>'}));
  await page.route('https://bundle.invalid/app.js',r=>r.fulfill({contentType:'text/javascript',body:outputFiles[0].text}));
  await page.goto('https://reporting.invalid/');
  const status=page.getByRole('status');
  await status.filter({hasNotText:'pending'}).waitFor();
  assert.equal(await status.innerText(),'success data=null config=undefined');
  assert.deepEqual(errors,[]);
  console.log('PASS: a fleet without reporting resolves to "not set up" (null), not a readiness error');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});
