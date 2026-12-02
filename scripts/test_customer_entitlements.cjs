const assert = require("node:assert/strict"), fs = require("node:fs");
const {loader, manifestClient, appRequire} = require("./frontend_test_utils.cjs");
const m = JSON.parse(fs.readFileSync("manifests/fixture.localnet.json"));
for (const type of JSON.parse(fs.readFileSync("interfaces/fleet-v1.json")).optional_type_origins.customer) m.type_origins[type] = m.call_package_id;
process.env.NEXT_PUBLIC_DEPLOYMENT_MANIFEST=JSON.stringify(m);
const load=loader(), e=load("lib/customer-entitlements.ts"), wire=load("lib/fleet-protocol.ts"), sui=load("lib/sui.ts");
const {normalizeSuiAddress:id}=appRequire("@mysten/sui/utils");
const C=id("0xc"),F=id("0xf"),A=id("0xa");
let current={id:C,version:"1",registry_id:m.shared_objects.registry.id,name:"Customer",credentials:{contents:[{key:A,value:true}]},administrators:"1",fleets:[F],default_fleet:F,active_devices:"0",device_limit:"0",allowance:"25",used:"10",period:"7",charge_type:[]};
const client=manifestClient(m), original=client.getObject.bind(client);
client.getObject=async input=> input.objectId===C ? {object:{type:`${m.call_package_id}::customer::Customer`,content:wire.customer_CustomerBcs.serialize(current).toBytes()}} : original(input);
const fleet={customerId:C,id:F,budgetId:id("0xb")};
const register=()=>sui.buildRegisterDeviceTx("Pi",id("0xd"),"aarch64",A,fleet);
(async()=>{
 assert.match(e.deviceCapacityMessage(0n,0n),/Your plan covers 0 devices/);
 const guidance = subscription => loader({"./constants": {PACKAGE_ID:m.call_package_id, REGISTRY_ID:m.shared_objects.registry.id}, "./deployment-manifest": {MANIFEST: subscription, moveType: () => {}, normalizeId: id, verifyDeployment: async () => {}}})("lib/customer-entitlements.ts").deviceCapacityMessage(0n,0n);
 for (const manifest of [null, {type_origins:{},subscription_coins:{}}, {type_origins:{"subscription::Account":"0x1"}}]) {
  assert.match(guidance(manifest), /Contact support to raise your device limit/);
  assert.doesNotMatch(guidance(manifest), /Plans and billing|Device entitlements|Administration/);
 }
 assert.match(guidance({type_origins:{"subscription::Account":"0x1"},subscription_coins:{}}), /Upgrade your plan on Billing/);
 assert.match(e.registrationFailure("MoveAbort customer 2"), /upgrade it on Billing/);
 await assert.rejects(()=>e.checkDeviceCapacity(client,register()),/Your plan covers 0 devices and all are in use/);
 current.device_limit="1"; await e.checkDeviceCapacity(client,register());
 current.active_devices="1"; await assert.rejects(()=>e.checkDeviceCapacity(client,register()),/Your plan covers 1 devices/);
 const tx=e.buildGrantDeviceLimitTx(C,"2",current),data=tx.getData(),args=data.commands[0].MoveCall.arguments;
 assert.equal(data.commands[0].MoveCall.function,"set_entitlement");
 const {bcs}=appRequire("@mysten/sui/bcs");
 const value=i=>bcs.u64().parse(Buffer.from(data.inputs[args[i].Input].Pure.bytes,"base64"));
 assert.deepEqual([value(2),value(3),value(4)],["2","25","7"]);
 for(const invalid of ["-1","1.5","18446744073709551616","", "0"]) assert.throws(()=>e.buildGrantDeviceLimitTx(C,invalid,current));
 current.device_limit="2"; await e.checkDeviceCapacity(client,register());
 const batch=register(); batch.moveCall({target:`${m.call_package_id}::customer::register_device`,arguments:[batch.object(C)]});
 await assert.rejects(()=>e.checkDeviceCapacity(client,batch),/Your plan covers/);
 for (const version of ["1", "197", "199", "201"]) {
  current.version=version; current.active_devices="0"; current.device_limit="1";
  assert.equal((await e.readCustomerEntitlement(client,C)).version,version);
  await e.checkDeviceCapacity(client,register());
  assert.equal(e.buildGrantDeviceLimitTx(C,"2",await e.readCustomerEntitlement(client,C)).getData().commands[0].MoveCall.function,"set_entitlement");
  current.active_devices="1";
  await assert.rejects(()=>e.checkDeviceCapacity(client,register()),/Your plan covers 1 devices and all are in use/);
 }
 current.version="196";
 await assert.rejects(()=>e.readCustomerEntitlement(client,C),/security migration required/);
 await assert.rejects(()=>e.checkDeviceCapacity(client,register()),/security migration required/);
 current.version="198";
 await assert.rejects(()=>e.readCustomerEntitlement(client,C),/requires a newer console/);
 current.version="197";
 current.registry_id=id("0xdead"); await assert.rejects(()=>e.readCustomerEntitlement(client,C),/does not belong/);
 assert.ok(!e.registrationFailure("MoveAbort customer 2").includes("MoveAbort"));
 assert.equal(e.registrationFailure("User rejected the request"),"User rejected the request");
 console.log("PASS: zero, boundary, raised grant, preserved allowance/period, invalid and below-count limits, multi-registration, v1/v197/v199 reads/grants/capacity, v196 migration, unknown version rejection, registry binding, sanitized abort");
})().catch(e=>{console.error(e);process.exitCode=1});
