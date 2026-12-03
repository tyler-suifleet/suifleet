const assert = require('node:assert/strict'), fs = require('node:fs');
const {loader,appRequire} = require('./frontend_test_utils.cjs');
const manifest = JSON.parse(fs.readFileSync('manifests/fixture.localnet.json'));
process.env.NEXT_PUBLIC_DEPLOYMENT_MANIFEST = JSON.stringify(manifest);
const load = loader(), policy = load('lib/stream-retention.ts');
const {normalizeSuiAddress:id} = appRequire('@mysten/sui/utils');
const config={packageId:id('0x82'),streamRetentionOrigin:id('0x83'),fleetId:id('0xf1'),budgetId:id('0xb1'),storageId:id('0x51')};
for(const [kind,epochs] of [[0,1],[1,13],[2,53]]) policy.validateStreamRetention(kind,epochs);
for(const pair of [[3,3],[-1,3],[0,0],[0,54],[0,NaN],[0,1.5]]) assert.throws(()=>policy.validateStreamRetention(...pair));
const plan={epoch:5,anchors:[{anchor:{kind:0}},{anchor:{kind:1}}],loose:[id('0x123')],scanned:2,resume:{},truncated:false};
assert.equal(policy.streamExpiryPlan(plan,0).anchors.length,1);
assert.deepEqual(policy.streamExpiryPlan(plan,0).loose,[]);
assert.equal(plan.loose.length,1,'selection must not mutate source scan');
(async()=>{
 const reads=[];
 const client={async getDynamicField(req){reads.push(req);return {dynamicField:{value:{type:`${config.streamRetentionOrigin}::fleet_data::StreamRetention`,bcs:policy.StreamRetentionBcs.serialize({epochs:13}).toBytes()}}};}};
 assert.equal(await policy.readStreamRetention(client,config,1),13);
 assert.equal(reads[0].name.type,`${config.streamRetentionOrigin}::fleet_data::StreamRetentionKey`);
 await assert.rejects(policy.readStreamRetention({async getDynamicField(){throw Error('transport');}},config,0),/transport/);
 await assert.rejects(policy.readStreamRetention({async getDynamicField(){return {dynamicField:{value:{type:'0x1::bad::Record',bcs:new Uint8Array()}}};}},config,0),/Unexpected/);
 const tx=policy.setStreamRetentionTx(config,id('0xc1'),2,26).getData();
 assert.equal(tx.commands[0].MoveCall.function,'set_stream_retention');
 assert.equal(tx.commands[0].MoveCall.package,config.packageId);
 const extension=policy.extendStreamArchiveTx(config,{packageId:id('0x84'),walrus:{system:id('0x85')}},id('0xc1'),id('0xd1'),13).getData();
 assert.equal(extension.commands[0].MoveCall.function,'extend_stream_blob');
 assert.throws(()=>policy.extendStreamArchiveTx(config,{packageId:id('0x84'),walrus:{system:id('0x85')}},id('0xc1'),'bad',13));
 console.log('stream retention bounds, introduction origin, owner transaction and non-destructive selection PASS');
})().catch(e=>{console.error(e);process.exitCode=1;});

// Expired uploads stay listed: archiveEntryStatus marks each anchor live/expired from its
// storage record (later extensions count), a missing record is expired, and
// liveArchiveEntries keeps only live ones.
(async () => {
  const {bcs} = appRequire('@mysten/sui/bcs');
  const {FleetStorageBcs} = load('lib/fleet-budget.ts'), {RecordBcs} = load('lib/retention.ts');
  const origin = id('0x99'), device = id('0xd1'), blobs = [id('0xa0'), id('0xa1'), id('0xa2')];
  const quota = {period_ms:0n,encoded_bytes_per_period:0n,uploads_per_period:0n,max_blob_size:0n,write_fees_per_period:0n};
  const storage = FleetStorageBcs.serialize({id:config.storageId,version:1n,budget_id:config.budgetId,pool:null,wal:{value:0n},default_quota:quota,blob_count:0n,total_encoded_bytes:0n,total_write_fees:0n}).toBytes();
  const record = (n, end) => RecordBcs.serialize({device_id:device,blob_id:BigInt(n+1),size:BigInt(100*(n+1)),encoded_size:0n,end_epoch:end,uploaded_at_ms:0n}).toBytes();
  // Blob 0: extended past now (anchor said 4). Blob 1: ended at 601. Blob 2: record gone.
  const records = {[blobs[0]]: record(0, 700), [blobs[1]]: record(1, 601)};
  const client = {
    getObject: async () => ({object:{type:`${origin}::fleet_storage::FleetStorage`,owner:{$kind:'Shared'},content:storage}}),
    getDynamicField: async ({name}) => {
      const key = id(bcs.Address.parse(name.bcs));
      if (!records[key]) { const {ObjectError} = appRequire('@mysten/sui/client'); throw new ObjectError('notFound','missing',{reason:'notFound'}); }
      return {dynamicField:{value:{type:`${origin}::fleet_storage::BlobRecord`,bcs:records[key]}}};
    },
  };
  const entries = blobs.map((blob, n) => ({index:n, anchor:{blob_object_id:blob, blob_id:String(n+1), end_epoch:[4,601,590][n]}}));
  const status = await policy.archiveEntryStatus(client, config, device, entries, 601);
  assert.deepEqual(status.map(e => [e.index, e.expired, e.endEpoch, e.size]), [[0,false,700,'100'],[1,true,601,'200'],[2,true,590,undefined]]);
  assert.deepEqual((await policy.liveArchiveEntries(client, config, device, entries, 601)).map(e => [e.index, e.size]), [[0,'100']]);
  // Periods become dates from the current period's start and length.
  const {storageEndDate} = load('lib/data-list.ts'), day = 86_400_000, start = Date.UTC(2026, 11, 3);
  assert.equal(storageEndDate(601, {epoch:603, startMs:start, durationMs:day}).toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(storageEndDate(610, {epoch:603, startMs:start, durationMs:day}).toISOString(), '2026-12-10T00:00:00.000Z');
  assert.equal(storageEndDate(610, {epoch:603, durationMs:day}), undefined, 'no date without a known period start');
  console.log('expired uploads listed with end period and size; missing records expired; live filter unchanged; period dates PASS');
})().catch(e => { console.error(e); process.exit(1); });
