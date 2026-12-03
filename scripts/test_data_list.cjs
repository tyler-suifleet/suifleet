// Unified Data page list: archives and file chunks merged, filtered and sorted.
const assert=require('node:assert/strict');
const {loader}=require('./frontend_test_utils.cjs');
const L=loader()('lib/data-list.ts');
const enc=s=>Array.from(new TextEncoder().encode(s));
const file=(device,upload,chunk,chunks,atMs,extra={})=>({device,batch:String(atMs),item:chunk,atMs:String(atMs),value:{stream:'camera',key:'capture.bin',content_type:'application/octet-stream',metadata:enc('{"site":"west"}'),upload,chunk,chunks,total_size:'2048',size:'1024',...extra}});
const archive=(device,index,kind,atMs)=>({device,index,anchor:{kind,at_ms:String(atMs),end_epoch:9}});
const names={'0xa':'pi-lab-diag','0xb':'sensor-07'},name=d=>names[d]??d;
const archives=[archive('0xa',0,0,1000),archive('0xa',1,1,3000),archive('0xb',0,2,2000)];
const files=[file('0xb','u1',1,2,2500),file('0xb','u1',0,2,2400),file('0xa','u2',0,1,500)];
const none={device:'',kind:'',search:''};
const all=L.uploadList(archives,files,none,name);
assert.deepEqual(all.map(i=>[i.device,i.kind,i.atMs]),[['0xa','diagnostics',3000],['0xb','file',2500],['0xb','crash',2000],['0xa','logs',1000],['0xa','file',500]],'newest first, one row per upload');
const multi=all.find(i=>i.kind==='file'&&i.device==='0xb');
assert.equal(multi.file.value.chunk,0,'an upload is represented by its first chunk');
assert.equal(multi.parts.length,2);assert.equal(L.uploadComplete(multi),true);
assert.equal(L.uploadComplete(L.uploadList([],[files[0]],none,name)[0]),false,'a missing chunk is reported incomplete');
assert.deepEqual(L.uploadList(archives,files,{...none,device:'0xa'},name).map(i=>i.kind),['diagnostics','logs','file']);
assert.deepEqual(L.uploadList(archives,files,{...none,kind:'crash'},name).map(i=>i.device),['0xb']);
assert.equal(L.uploadList(archives,files,{...none,search:'PI-LAB'},name).length,3,'device names are searchable, case-insensitively');
assert.equal(L.uploadList(archives,files,{...none,search:'west'},name).length,2,'public file metadata is searchable');
assert.equal(L.uploadList(archives,files,{...none,search:'requested'},name).length,1,'the reason label is searchable');
assert.equal(L.uploadList(archives,files,{...none,search:'sent by device'},name).length,1);
assert.equal(L.uploadList(archives,[file('0xa','u3',0,1,1,{metadata:[255,254]})],{...none,search:'zzz'},name).length,0,'binary metadata never throws');
assert.equal(L.formatBytes(512),'512 B');assert.equal(L.formatBytes(2048),'2.0 KB');assert.equal(L.formatBytes(66_034_000),'63 MB');assert.equal(L.formatBytes('x'),'');
// A diagnostics request waits until that device anchors a diagnostics archive.
const pending=[{device:'0xa',atMs:2000_000},{device:'0xb',atMs:1000}];
assert.deepEqual(L.pendingDiagnostics(pending,[archive('0xa',2,1,1000),archive('0xb',1,0,5000)]).map(p=>p.device),['0xa','0xb'],'older or non-diagnostics archives do not answer');
assert.deepEqual(L.pendingDiagnostics(pending,[archive('0xb',1,1,5000)]).map(p=>p.device),['0xa']);
// Device log files (reserved stream + vendor content type) list as their kind, with real names and sizes.
const logFile=(stream,ct,atMs)=>file('0xa','l'+atMs,0,1,atMs,{stream,key:`${stream}_x.json`,content_type:ct,total_size:'2048'});
const typed=L.uploadList([],[logFile('logs','application/vnd.suifleet.logs+json',10),logFile('diagnostics','application/vnd.suifleet.diagnostics+json',20),logFile('crash','application/json',30)],none,name);
assert.deepEqual(typed.map(i=>i.kind),['file','diagnostics','logs'],'only matching stream and content type become log kinds');
assert.deepEqual(L.pendingDiagnostics([{device:'0xa',atMs:15}],[],[logFile('diagnostics','application/vnd.suifleet.diagnostics+json',20)]),[],'a diagnostics file answers a request');
assert.equal(L.pendingDiagnostics([{device:'0xa',atMs:15}],[],[logFile('logs','application/vnd.suifleet.logs+json',20)]).length,1);
// Sorting by any column; clicking twice reverses; unknown sizes stay last.
{
  const sized=[{...archive('0xa',0,0,1000),size:'5000'},{...archive('0xb',0,2,2000)},{...archive('0xa',1,1,3000),size:'100'}];
  const rows=L.uploadList(sized,[file('0xb','u9',0,1,1500,{key:'zeta.bin',total_size:'9000'})],none,name);
  const by=(key,dir)=>L.sortUploads(rows,{key,dir},name).map(i=>i.kind==='file'?L.uploadName(i):i.kind);
  assert.deepEqual(by('uploaded','desc'),['diagnostics','crash','zeta.bin','logs']);
  assert.deepEqual(by('uploaded','asc'),['logs','zeta.bin','crash','diagnostics']);
  assert.deepEqual(by('size','desc'),['zeta.bin','logs','diagnostics','crash'],'largest first; unknown size last');
  assert.deepEqual(by('size','asc'),['diagnostics','logs','zeta.bin','crash'],'unknown size stays last either way');
  assert.deepEqual(L.sortUploads(rows,{key:'name',dir:'asc'},name).map(i=>L.uploadName(i)),['Logs #0','Logs #0','Logs #1','zeta.bin']);
  assert.equal(L.typeLabel('crash'),'Logs');assert.equal(L.typeLabel('file'),'File');assert.equal(L.KIND_LABEL.crash,'Sent by device');
  assert.deepEqual(L.sortUploads(rows,{key:'device',dir:'asc'},name).map(i=>name(i.device)),['pi-lab-diag','pi-lab-diag','sensor-07','sensor-07']);
  assert.deepEqual(L.sortUploads(rows,{key:'type',dir:'desc'},name).map(i=>i.kind),['crash','logs','diagnostics','file']);
  assert.deepEqual(L.nextSort(L.DEFAULT_SORT,'uploaded'),{key:'uploaded',dir:'asc'},'second click reverses');
  assert.deepEqual(L.nextSort(L.DEFAULT_SORT,'name'),{key:'name',dir:'asc'});
  assert.deepEqual(L.nextSort(L.DEFAULT_SORT,'size'),{key:'size',dir:'desc'});
}
console.log('PASS: unified data list merges archives and multi-chunk uploads, filters by device/type/text, sorts newest first and tracks pending diagnostics');
