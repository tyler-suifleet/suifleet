// Real component + transaction builder. Controlled async chain/wallet fixtures
// exercise authority, malformed input and a late response after account change.
const assert = require('node:assert/strict');
const {loader,appRequire} = require('./frontend_test_utils.cjs');
const {normalizeSuiAddress:id} = appRequire('@mysten/sui/utils');
const config={packageId:id('0x82'),streamRetentionOrigin:id('0x83'),fleetId:id('0xf1'),budgetId:id('0xb1'),storageId:id('0x84')};
const actual=loader()('lib/stream-retention.ts');
let slots=[],cursor=0,effects=[],account={address:id('0xa1')},policies=[3,13,26],signed=[],pendingResolve;
let selection={supported:false,identity:'legacy'},admin=true;
const client={};
const react={
 useState(initial){const i=cursor++;if(!slots[i])slots[i]={value:initial};return [slots[i].value,v=>{slots[i].value=typeof v==='function'?v(slots[i].value):v;}];},
 useRef(initial){const i=cursor++;if(!slots[i])slots[i]={current:initial};return slots[i];},
 useEffect(fn,deps){const i=cursor++;const prev=slots[i];if(!prev || deps.some((d,j)=>d!==prev.deps[j])){effects.push(()=>{prev?.cleanup?.();slots[i]={deps,cleanup:fn()};});}},
};
const dependencies={react,
 "@/hooks/useCurrentAccount":{useCurrentAccount:()=>account},
 '@mysten/dapp-kit-react':{useCurrentClient:()=>client,useCurrentAccount:()=>account},
 '@/lib/customer-fleets':{fetchCustomerFleets:async()=>[{...selection.fleet,administrator:admin}]},
 '@/lib/data-authority':{selectedDataAuthority:loader()('lib/data-authority.ts').selectedDataAuthority},
 '@/hooks/useFleetDataConfig':{useFleetDataConfig:()=>config},
 // The panel resolves archive storage separately from the reporting config.
 '@/hooks/useFleetStorage':{useFleetStorage:()=>({storage:{id:config.storageId},config:{packageId:id('0x85')}})},
 '@/hooks/useFleetSelection':{useFleetSelection:()=>selection},
 '@/lib/fleet-budget':{fetchManagedBudget:async()=>({id:config.budgetId,capId:id('0xc2')}),fetchBudgets:async()=>account.address===id('0xa1')?[{id:config.budgetId,capId:id('0xc1')}]:[]},
 '@/lib/stream-retention':{...actual,readStreamPolicies:async()=>policies},
 '@/hooks/useFleetTransaction':{useFleetTransaction:()=>({isPending:false,mutateAsync:({transaction})=>{signed.push(transaction);return new Promise(resolve=>{pendingResolve=resolve;});}})},
};
const {StreamRetentionPanel}=loader(dependencies)('components/StreamRetention.tsx');
function render(){cursor=0;effects=[];const tree=StreamRetentionPanel();effects.forEach(f=>f());return tree;}
function nodes(tree){if(Array.isArray(tree))return tree.flatMap(nodes);if(!tree||typeof tree!=='object')return [];return [tree,...nodes(tree.props?.children)];}
const text=t=>typeof t==='string'||typeof t==='number'?String(t):Array.isArray(t)?t.map(text).join(''):t?.props?text(t.props.children):'';
const button=t=>nodes(t).find(n=>n.type==='button');
const flush=()=>new Promise(r=>setImmediate(r));
(async()=>{
 const btn=(t,name)=>nodes(t).find(n=>n.type==='button'&&text(n)===name);
 const sel=t=>nodes(t).find(n=>n.type==='select');
 const edit=async()=>{let t=render();const c=btn(t,'Change');assert(c,'Change button');c.props.onClick();await flush();return render();};
 render();await flush();let tree=render();assert.equal(btn(tree,'Change').props.disabled,false);
 assert.match(text(tree),/Scheduled logs.*3 days/);assert.match(text(tree),/Logs sent by device.*26 days/);
 assert.equal(nodes(tree).filter(n=>n.type==='details').length,0,'no technical disclosure');assert(!text(tree).includes('object ID'),'no raw object IDs');
 assert.match(text(tree),/Keeping data longer costs more storage/);
 tree=await edit();assert(sel(tree),'duration picker');assert(nodes(sel(tree)).some(n=>n.type==='option'&&text(n)==='1 week'));
 sel(tree).props.onChange({target:{value:'54'}});tree=render();await btn(tree,'Save').props.onClick();await flush();assert.equal(signed.length,0,'invalid horizon never reaches wallet');
 tree=await edit();sel(tree).props.onChange({target:{value:'26'}});tree=render();btn(tree,'Save').props.onClick();await flush();assert.equal(signed.length,1);
 const tx=signed[0].getData();assert.equal(tx.commands[0].MoveCall.function,'set_stream_retention');
 account={address:id('0xa2')};render();await flush();tree=render();assert.equal(btn(tree,'Change').props.disabled,true,'support/non-owner cannot change');assert.match(text(tree),/Only the fleet owner/);
 pendingResolve({digest:'fixture'});await flush();tree=render();assert(!text(tree).includes('Saved.'),'old-account response must not publish success');
 selection={supported:true,identity:'managed-1',fleet:{id:id('0xf9'),customerId:id('0xc9'),budgetId:config.budgetId}};
 render();await flush();tree=render();assert.equal(btn(tree,'Change').props.disabled,false,'fresh managed administrator can change using custodied cap');
 tree=await edit();btn(tree,'Save').props.onClick();await flush();assert.equal(signed.length,2);
 assert(signed[1].getData().inputs.some(i=>i.UnresolvedObject?.objectId===id('0xc2')),'builder uses managed budget cap for transaction wrapper');
 admin=false;selection={...selection,identity:'managed-read-only'};render();await flush();tree=render();assert(nodes(tree).filter(n=>n.type==='button'&&(text(n)==='Change'||text(n)==='Save')).every(b=>b.props.disabled),'managed read-only credential cannot save');
 pendingResolve({digest:'fixture'});await flush();assert(!text(render()).includes('Saved.'),'late managed authority response discarded');
 console.log('stream policy panel: owner edit, non-owner refusal, horizon validation and account-change response isolation PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});
