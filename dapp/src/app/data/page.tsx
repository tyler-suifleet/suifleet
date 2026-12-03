"use client";
// One list of everything the selected fleet's devices uploaded: logs,
// diagnostics, crash reports and files. Items stay encrypted until opened;
// opening verifies the device signature and decrypts under a five-minute
// signed Seal session, and every plaintext is discarded with that session.
import { Fragment, useEffect, useRef, useState } from 'react';
import { useCurrentClient, useDAppKit } from "@mysten/dapp-kit-react";
import { SessionKey } from '@mysten/seal';
import { normalizeSuiAddress as id } from '@mysten/sui/utils';
import { Transaction } from '@mysten/sui/transactions';
import { ReportingReadiness } from "@/components/ReportingReadiness";
import { DataUsage } from "@/components/DataUsage";
import { PageHeader } from '@/components/ui';
import { BTN_PLAIN, BTN_ROW, BTN_SECONDARY } from '@/components/buttons';
import { ArchiveView, archiveText } from '@/components/ArchiveSearch';
import { ShadowDocuments } from '@/components/ShadowDocuments';
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { useFleetDataConfig } from "@/hooks/useFleetDataConfig";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useDevices } from '@/hooks/useDevices';
import { useFleetTransaction } from '@/hooks/useFleetTransaction';
import { useFleetDataAdapter } from '@/hooks/useFleetDataAdapter';
import { archiveEntryStatus, liveArchiveEntries } from "@/lib/stream-retention";
import { fetchManagedBudget, fetchBudgets } from "@/lib/fleet-budget";
import { linkedDevice } from '@/lib/device-services';
import { readDeviceData, readFleetData, listFleetDeviceIds } from '@/lib/fleet-data';
import { archiveDecryptor, fetchVerifiedArchive, readAnchorEntries, parseCompactHead, verifyLogFile, type Archive } from '@/lib/fleet-bulk';
import { requireManifest, verifyDeployment } from '@/lib/deployment-manifest';
import { SEAL_SETTINGS } from '@/lib/seal';
import { WALRUS_AGGREGATOR } from '@/lib/constants';
import { type LogQuery } from '@/lib/archive-search';
import { shadowDocumentsView } from '@/lib/shadow-documents';
import { textPreview, downloadName, exportBytes, type DataRow } from '@/lib/data-browser';
import { DEFAULT_SORT, KIND_LABEL, typeLabel, archiveId, formatBytes, nextSort, pendingDiagnostics, sortUploads, uploadComplete, uploadList, uploadName, storageEndDate, type ArchiveEntry, type EpochClock, type SortKey, type SortOrder, type UploadItem, type UploadKind } from '@/lib/data-list';

const noQuery:LogQuery={text:'',source:'',caseSensitive:false};
/** Devices whose recent archives are listed without choosing a device. */
const LISTED_DEVICES=25;
const card='rounded-xl border border-slate-200 bg-white p-4 shadow-sm';
const button=`${BTN_SECONDARY} px-3 py-1.5`;

export default function FleetDataPage() {
  const DATA_CONFIG = useFleetDataConfig();
  const selection = useFleetSelection();
  const client=useCurrentClient(), wallet=useDAppKit(), account=useCurrentAccount();
  const {data:devices=[]}=useDevices(); const {mutateAsync:execute,isPending}=useFleetTransaction();
  // Filters
  const [device,setDevice]=useState(''),[kind,setKind]=useState<''|UploadKind>(''),[search,setSearch]=useState('');
  // Archives (logs, diagnostics, crash)
  const [clock,setClock]=useState<EpochClock>(),[entries,setEntries]=useState<ArchiveEntry[]>([]),[counts,setCounts]=useState<Record<string,number>>({});
  const [loading,setLoading]=useState(false),[loaded,setLoaded]=useState(false);
  const [archive,setArchive]=useState<Archive>(),[opened,setOpened]=useState<ArchiveEntry>();
  const [message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const [fleetDevices,setFleetDevices]=useState<string[]>([]),[cursor,setCursor]=useState<string|null>(null),[more,setMore]=useState(false);
  const [role,setRole]=useState<'owner'|'support'|'none'|'unknown'>('unknown');
  const [query,setQuery]=useState<LogQuery>(noQuery),[requested,setRequested]=useState<{device:string;atMs:number}[]>([]);
  // Files (generic device data)
  const [fileRows,setFileRows]=useState<DataRow[]>([]),[fileMore,setFileMore]=useState(false),[fileBusy,setFileBusy]=useState(false),[fileNote,setFileNote]=useState('');
  const [openedFile,setOpenedFile]=useState<{item:UploadItem;bytes:Uint8Array;complete:boolean;log?:Archive}>();
  const [reader,setReader]=useState(''),[wholeDevice,setWholeDevice]=useState(false),[exportUrl,setExportUrl]=useState(''),[exportToken,setExportToken]=useState('');
  const session=useRef<SessionKey | undefined>(undefined), generation=useRef(0);
  // Sharing permission is checked after the list loads so it does not delay it.
  const files=useFleetDataAdapter(loaded);
  const filePlain=useRef<Uint8Array|undefined>(undefined), fileAbort=useRef<AbortController|undefined>(undefined), fileGeneration=useRef(0);

  // Archive authority depends on the selected fleet, which loads after the account.
  const fleetKey=`${selection.fleet?.id}:${selection.fleet?.administrator}:${selection.fleet?.budgetId}`;
  const nameOf=(d:string)=>devices.find(x=>id(x.objectId)===id(d))?.name ?? `Device …${d.slice(-6)}`;
  function discardFile(){fileAbort.current?.abort();filePlain.current?.fill(0);filePlain.current=undefined;setOpenedFile(undefined);}
  function close(){setArchive(undefined);setOpened(undefined);setQuery(noQuery);}
  // Discard the session with every plaintext derived from it, including a
  // search query that may hold copied log text. A pending read decrypted
  // under the discarded session no longer matches session.current.
  function expire(){session.current=undefined;close();setMessage('Your secure viewing session expired. Open the archive again to continue.');}
  useEffect(()=>{const linked=linkedDevice(new URLSearchParams(window.location.search).get('device'));if(linked)setDevice(id(linked));},[]);
  useEffect(()=>{generation.current++;session.current=undefined;close();setEntries([]);setCounts({});setLoaded(false);setMessage('');setBusy(false);setRequested([]);},[account?.address,client,DATA_CONFIG,selection.identity]); // eslint-disable-line react-hooks/exhaustive-deps
  // The signed session belongs to one account.
  useEffect(()=>{setRole('unknown');},[account?.address,client,DATA_CONFIG,selection.identity]);
  // Plaintext lives only as long as the signed five-minute Seal session.
  useEffect(()=>{
    const timer=setInterval(()=>{if(session.current?.isExpired())expire();},5_000);
    return ()=>clearInterval(timer);
  },[]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{
    let live=true;
    if(DATA_CONFIG && account)void authority().then(a=>{if(live)setRole(a.kind);}).catch(()=>{if(live)setRole('none');});
    return()=>{live=false;};
  },[account?.address,client,DATA_CONFIG,selection.identity,fleetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>{
    let live=true;setFleetDevices([]);setCursor(null);setMore(false);
    if(DATA_CONFIG && account)void listFleetDeviceIds(client,DATA_CONFIG).then(page=>{if(live){setFleetDevices(page.devices);setCursor(page.cursor);setMore(page.hasNextPage);if(!page.devices.length)setLoaded(true);}}).catch(()=>{if(live){setMessage('Fleet index unavailable.');setLoaded(true);}});
    return()=>{live=false;};
  },[account?.address,client,DATA_CONFIG,selection.identity]);
  async function loadMore(){
    if(!DATA_CONFIG)return;const current=generation.current;
    try{const page=await listFleetDeviceIds(client,DATA_CONFIG,cursor);if(current===generation.current){setFleetDevices(old=>[...new Set([...old,...page.devices])]);setCursor(page.cursor);setMore(page.hasNextPage);}}
    catch{setMessage('Fleet index page unavailable.');}
  }
  async function authority() {
    if(!account || !DATA_CONFIG) throw Error('Connect a wallet to this fleet');
    const fleet=await readFleetData(client,DATA_CONFIG);
    const budgetId=DATA_CONFIG.budgetId;
    if (selection.fleet?.administrator && id(selection.fleet.budgetId) === id(budgetId)) {
      const owned = await fetchManagedBudget(client, budgetId);
      return { kind: 'owner' as const, ownerCapId: owned.capId, managed: { customerId: selection.fleet.customerId, fleetId: selection.fleet.id } };
    }
    const owned=(await fetchBudgets(client,account.address)).find(b=>id(b.id)===budgetId);
    if(owned) return {kind:'owner' as const,ownerCapId:owned.capId};
    if(!fleet.support.some(a=>id(a)===id(account.address))) throw Error('This account has no archive read permission');
    return {kind:'support' as const};
  }
  // Recent archives (the newest 32 per device) of the chosen device, or of the first listed devices.
  const targets=device?[device]:fleetDevices.slice(0,LISTED_DEVICES);
  async function refresh() {
    // The index is public; the role check above gates showing it, so it is not repeated per refresh.
    if(!DATA_CONFIG || !account || !targets.length || (role!=='owner' && role!=='support'))return;
    const current=generation.current;setLoading(true);
    try {
      const {walrus,TESTNET_WALRUS_PACKAGE_CONFIG}=await import('@mysten/walrus');
      const storage=client.$extend(walrus({packageConfig:TESTNET_WALRUS_PACKAGE_CONFIG})).walrus;
      const epoch=(await storage.systemState()).committee.epoch;
      // Period length and start turn paid-through periods into dates; optional.
      storage.stakingState().then(st=>{const done=st.epoch_state.$kind==='EpochChangeDone'?Number(st.epoch_state.EpochChangeDone):undefined;
        if(current===generation.current)setClock({epoch,durationMs:Number(st.epoch_duration),startMs:Number.isFinite(done)?done:undefined});}).catch(()=>{});
      const found:ArchiveEntry[]=[],count:Record<string,number>={};let failed=0;
      for(let i=0;i<targets.length;i+=5) await Promise.all(targets.slice(i,i+5).map(async d=>{
        try{
          const writer=await readDeviceData(client,DATA_CONFIG,d);
          const n=Number(writer?.anchor_count ?? 0);
          if(!Number.isSafeInteger(n)) throw Error('Archive index exceeds browser limits');
          count[d]=n;if(!n)return;
          const {entries:page}=await readAnchorEntries(client,DATA_CONFIG,d,Math.max(0,n-32),32);
          for(const e of await archiveEntryStatus(client,DATA_CONFIG,d,page,epoch))found.push({device:d,...e});
        }catch{failed++;}
      }));
      if(current===generation.current){setEntries(found);setCounts(count);setMessage(failed?`Uploads from ${failed} device${failed===1?'':'s'} could not be read right now.`:'');}
    } catch {if(current===generation.current){close();setEntries([]);setCounts({});setMessage('Archive index unavailable.');}}
    finally{if(current===generation.current){setLoading(false);setLoaded(true);}}
  }
  const targetKey=targets.join(',');
  useEffect(()=>{void refresh();const timer=setInterval(()=>void refresh(),60_000);return ()=>clearInterval(timer);},[targetKey,role,account?.address,client,DATA_CONFIG,selection.identity]);
  useEffect(()=>{if(role==='none')setLoaded(true);},[role]); // eslint-disable-line react-hooks/exhaustive-deps
  async function open(entry:ArchiveEntry) {
    if(!DATA_CONFIG || !SEAL_SETTINGS || !account)return;
    const current=generation.current;setBusy(true);close();discardFile();setMessage('');
    const id=archiveId(entry),stage=(text:string)=>{if(current===generation.current)setProgress({id,text});};
    stage('Checking network…');
    let allowed: Awaited<ReturnType<typeof authority>> | undefined;
    try {
      const manifest=requireManifest();await verifyDeployment(client);
      const connected=wallet.stores.$connection.get().account;
      if(connected?.address!==account.address || !connected.chains.includes(`sui:${manifest.network}`) || wallet.stores.$currentNetwork.get()!==manifest.network) throw Error('Wallet network/account mismatch');
      allowed=await authority();
      if(!session.current || session.current.isExpired()) {
        const key=await SessionKey.create({address:account.address,packageId:DATA_CONFIG.typeOrigin,ttlMin:5,suiClient:client});
        stage('Approve in your wallet…');
        const signed=await wallet.signPersonalMessage({message:key.getPersonalMessage(),account:connected,network:manifest.network});
        await key.setPersonalMessageSignature(signed.signature);
        if(current!==generation.current || (wallet.stores.$connection.get().account?.address!==account.address || wallet.stores.$currentNetwork.get()!==manifest.network)) throw Error('Account or network changed');
        session.current=key;
      }
      // Plaintext is published only under the same unexpired session that decrypted it.
      const reading=session.current;
      const decrypt=await archiveDecryptor(client,DATA_CONFIG,SEAL_SETTINGS,reading,allowed);
      const {walrus,TESTNET_WALRUS_PACKAGE_CONFIG}=await import('@mysten/walrus');
      const storage=client.$extend(walrus({packageConfig:TESTNET_WALRUS_PACKAGE_CONFIG})).walrus;
      stage('Downloading, decrypting and verifying…');
      const result=await fetchVerifiedArchive(client,storage,DATA_CONFIG,entry.device,entry.index,WALRUS_AGGREGATOR,decrypt);
      await authority();
      if(current!==generation.current)return;
      if(session.current!==reading || reading.isExpired()) {if(session.current===reading)expire();return;}
      if(wallet.stores.$connection.get().account?.address===account.address && wallet.stores.$currentNetwork.get()===manifest.network) {
        setArchive(result);setOpened(entry);
        if([3,4].includes(result.schema) && result.previous_head?.length){
          const previous=parseCompactHead(new Uint8Array(result.previous_head));
          const previousIndex=Number(previous.index);
          if(Number.isSafeInteger(previousIndex)) {
            const epoch=(await storage.systemState()).committee.epoch;
            const live=await liveArchiveEntries(client,DATA_CONFIG,entry.device,[{index:previousIndex,anchor:previous.anchor}],epoch);
            if(current===generation.current && session.current===reading && !reading.isExpired())setEntries(old=>old.some(e=>e.device===entry.device&&e.index===previousIndex)?old:[...old,...live.map(e=>({device:entry.device,...e}))]);
          }
        }
      }
    } catch {if(current===generation.current){setMessage('Could not open this item: the wallet approval was declined, it has expired, or it could not be downloaded or verified. Try again.');}}
    finally{if(current===generation.current){setBusy(false);setProgress(undefined);}}
  }
  async function diagnostics() {
    if(!DATA_CONFIG || !device)return;setMessage('');
    try {
      const allowed=await authority(), writer=await readDeviceData(client,DATA_CONFIG,device);
      if(!writer)throw Error('Device is not enrolled');
      const tx=new Transaction();
      if(allowed.kind==='owner') {
        tx.moveCall({target:`${DATA_CONFIG.packageId}::fleet_data::request_diagnostics`,arguments:[
          tx.object(DATA_CONFIG.fleetId),tx.object(writer.id),tx.object(DATA_CONFIG.budgetId),tx.object(allowed.ownerCapId),tx.object('0x6'),
        ]});
      } else {
        tx.moveCall({target:`${DATA_CONFIG.packageId}::fleet_data::request_diagnostics_support`,arguments:[
          tx.object(DATA_CONFIG.fleetId),tx.object(writer.id),tx.object('0x6'),
        ]});
      }
      await execute({transaction:tx, support: allowed.kind === 'support' ? { config: DATA_CONFIG, deviceId: device } : undefined});
      setRequested(old=>[...old.filter(r=>r.device!==device),{device,atMs:Date.now()}]);
      setMessage('Logs requested. They appear in this list once the device uploads them, usually within minutes while it is online.');
    } catch {setMessage('Diagnostic request unavailable or refused.');}
  }

  // Files: one bounded metadata read per page; a few pages load automatically.
  useEffect(()=>{fileGeneration.current++;discardFile();setFileRows([]);setFileMore(false);setFileNote('');setFileBusy(false);
    return()=>{fileGeneration.current++;fileAbort.current?.abort();filePlain.current?.fill(0);};
  },[files.scope]); // eslint-disable-line react-hooks/exhaustive-deps
  // Start listing files once logs/diagnostics have loaded: all reads share one paced budget.
  const filesStarted=useRef('');
  useEffect(()=>{
    if(!files.configured || !account || !loaded || filesStarted.current===files.scope)return;
    filesStarted.current=files.scope;void loadFiles(6);
  },[files.scope,loaded]); // eslint-disable-line react-hooks/exhaustive-deps
  async function loadFiles(pages:number){
    const current=fileGeneration.current;setFileBusy(true);setFileNote('');
    let got=0,more=true;
    try{
      for(let i=0;i<pages&&more&&got<20;i++){
        const page=await files.adapter.page();if(current!==fileGeneration.current)return;
        more=page.more;got+=page.rows.length;
        if(page.rows.length)setFileRows(old=>{const seen=new Set(old.map(r=>`${r.device}/${r.batch}/${r.item}`));return [...old,...page.rows.filter(r=>!seen.has(`${r.device}/${r.batch}/${r.item}`))].slice(0,512);});
      }
      if(current===fileGeneration.current)setFileMore(more);
    }catch(e){if(current===fileGeneration.current){setFileMore(false);setFileNote(`Some device files could not be listed: ${e instanceof Error?e.message:'unavailable'}.`);}}
    finally{if(current===fileGeneration.current)setFileBusy(false);}
  }
  async function openFile(item:UploadItem){
    if(!item.file)return;close();discardFile();setMessage('');
    const current=fileGeneration.current,abort=new AbortController();fileAbort.current=abort;setBusy(true);
    const stage=(text:string)=>{if(current===fileGeneration.current&&!abort.signal.aborted)setProgress({id:item.id,text});};
    stage('Checking network…');
    try{
      const whole=item.file.value.chunks>1&&uploadComplete(item);
      const bytes=whole?await files.adapter.upload(item.parts!,abort.signal,stage):await files.adapter.open(item.file,abort.signal,stage);
      if(current!==fileGeneration.current||abort.signal.aborted){bytes.fill(0);return;}
      const complete=whole||item.file.value.chunks===1;
      // Device log, diagnostics and crash files open in the log viewer after their own signature check.
      let log:Archive|undefined;
      if(item.kind!=='file'&&complete&&DATA_CONFIG){stage('Checking the device signature…');log=await verifyLogFile(bytes,DATA_CONFIG,item.device,item.file.value.stream);}
      if(current!==fileGeneration.current||abort.signal.aborted){bytes.fill(0);return;}
      filePlain.current=bytes;setOpenedFile({item,bytes,complete,log});
    }catch(e){if(current===fileGeneration.current&&!abort.signal.aborted)setMessage(`File unavailable: ${e instanceof Error?e.message:'verification failed'}.`);}
    finally{if(current===fileGeneration.current){setBusy(false);setProgress(undefined);}}
  }
  function save(bytes:BlobPart,name:string){const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([bytes],{type:'application/octet-stream'}));link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);}
  /** pi-lab-diag_diagnostics_2026-12-01_19-50.log, from what the record already holds. */
  function archiveName(entry:ArchiveEntry){
    const at=new Date(Number(entry.anchor.at_ms)),pad=(n:number)=>String(n).padStart(2,'0');
    const stamp=Number.isFinite(at.getTime())?`${at.getFullYear()}-${pad(at.getMonth()+1)}-${pad(at.getDate())}_${pad(at.getHours())}-${pad(at.getMinutes())}`:`${entry.index}`;
    return `${nameOf(entry.device).replace(/[^a-zA-Z0-9._-]+/g,'-')}_${['logs','diagnostics','crash'][Number(entry.anchor.kind)]??'logs'}_${stamp}.log`;
  }
  function downloadFile(){if(!openedFile?.item.file)return;const blob=new Blob([Uint8Array.from(openedFile.bytes)],{type:'application/octet-stream'}),link=document.createElement('a');
    link.href=URL.createObjectURL(blob);link.download=downloadName(openedFile.item.file)+(openedFile.complete&&openedFile.item.file.value.chunks>1?'-complete':'');link.click();setTimeout(()=>URL.revokeObjectURL(link.href),1000);}
  async function shareFile(allowed:boolean){
    const row=openedFile?.item.file;if(!row)return;
    try{await files.adapter.grant(row.device,wholeDevice?undefined:row.value.stream,reader,allowed);setMessage(allowed?'Read access granted.':'Read access revoked. Anything already opened by that account stays with them.');}
    catch(e){setMessage(e instanceof Error?e.message:'Sharing refused');}
  }
  async function exportFile(){
    const row=openedFile?.item.file;if(!row||!openedFile)return;
    try{await exportBytes(exportUrl,`${row.device}-${row.batch}-${row.item}-${downloadName(row)}`,openedFile.bytes,row.value.content_type,exportToken,new AbortController().signal);setMessage('Exported the verified file to your storage.');}
    catch(e){setMessage(e instanceof Error?e.message:'Export failed');}
  }

  const canRead=role==='owner'||role==='support';
  const [sort,setSort]=useState<SortOrder>(DEFAULT_SORT);
  const items=sortUploads(uploadList(canRead?entries:[],fileRows,{device,kind,search},nameOf),sort,nameOf);
  const waiting=pendingDiagnostics(requested,entries,fileRows).filter(r=>!device||r.device===device);
  const deviceOptions=[...new Set([...fleetDevices,...(device?[device]:[])])];
  const latest=device?entries.filter(e=>e.device===device&&!e.expired).sort((a,b)=>b.index-a.index)[0]:undefined;
  const filtered=!!(device||kind||search.trim());
  const [info,setInfo]=useState<string>(),[progress,setProgress]=useState<{id:string;text:string}>();
  const preview=openedFile?.item.file?textPreview(openedFile.bytes,openedFile.item.file.value.content_type):undefined;

  const th='px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-slate-500';
  const td='px-3 py-1.5 align-middle';
  const linkButton=`${BTN_PLAIN} text-[#185bb0] hover:underline disabled:text-slate-400 disabled:no-underline`;
  const hide=(onClick:()=>void)=><button className={button} aria-label="Hide" title="Hide (the decrypted copy is discarded)" onClick={onClick}>Hide</button>;
  const when=(ms:number)=>ms?new Date(ms).toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'}):'—';
  const ends=(entry:ArchiveEntry)=>{const d=entry.endEpoch===undefined?undefined:storageEndDate(entry.endEpoch,clock);return d?d.toLocaleDateString(undefined,{dateStyle:'medium'}):undefined;};
  return <div className="space-y-3">
    <PageHeader title="Data" subtitle="Logs and files your devices uploaded. Items are encrypted; opening one verifies the device's signature and decrypts it in this browser." />
    {!DATA_CONFIG ? <ReportingReadiness /> : !account ? <p className={card}>Connect a wallet to see this fleet&apos;s uploads.</p> : <>
      <section className="rounded-xl border border-slate-200 bg-white shadow-sm" aria-label="Uploads">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 px-3 py-2 text-sm" aria-label="Upload filters">
          <input aria-label="Filter uploads" placeholder="Find uploads by device, type or file name" className="min-w-[14rem] flex-1 rounded border border-slate-300 px-2 py-1" maxLength={256} value={search} onChange={e=>setSearch(e.target.value)} />
          <select aria-label="Device" className="rounded border border-slate-300 px-2 py-1" value={device} onChange={e=>setDevice(e.target.value)}><option value="">All devices</option>{deviceOptions.map(d=><option key={d} value={d}>{nameOf(d)}</option>)}</select>
          {more && <button className={button} onClick={()=>void loadMore()}>Load more devices</button>}
          <select aria-label="Type" className="rounded border border-slate-300 px-2 py-1" value={kind} onChange={e=>setKind(e.target.value as ''|UploadKind)}><option value="">All uploads</option><option value="logs">Scheduled logs</option><option value="diagnostics">Requested logs</option><option value="crash">Logs sent by device</option><option value="file">Files</option></select>
          <button className={button} title={device?undefined:'Choose a device first'} disabled={!device || isPending || !canRead} onClick={()=>void diagnostics()}>Request logs</button>
          {device && latest && canRead && <button className={button} disabled={busy || !SEAL_SETTINGS} onClick={()=>void open(latest)}>Open current shadow documents</button>}
        </div>
        {message && <p role="status" className="border-b border-slate-100 px-3 py-2 text-sm">{message}</p>}
        {!SEAL_SETTINGS && <p className="border-b border-slate-100 px-3 py-2 text-sm">An administrator needs to set up the encryption service before you can open private archives.</p>}
        <table className="w-full text-sm">
          <thead className="border-b border-slate-200 bg-slate-50"><tr>{(([["name","Name"],["type","Type"],["device","Device"],["uploaded","Uploaded"],["size","Size"]]) as [SortKey,string][]).map(([key,label])=>{const active=sort.key===key;return <th key={key} className={`${th} ${key==="size"?"text-right":""}`} aria-sort={active?(sort.dir==="asc"?"ascending":"descending"):"none"}><button type="button" className={`${BTN_PLAIN} group gap-1 text-xs font-medium uppercase tracking-wide ${active?"text-slate-900":"text-slate-500 hover:text-slate-800"}`} onClick={()=>setSort(nextSort(sort,key))}>{label}<svg aria-hidden viewBox="0 0 20 20" fill="currentColor" className={`h-3.5 w-3.5 transition ${active?"":"opacity-0 group-hover:opacity-40"} ${active&&sort.dir==="asc"?"rotate-180":""}`}><path fillRule="evenodd" d="M5.23 7.21a.75.75 0 011.06.02L10 11.17l3.71-3.94a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z" clipRule="evenodd" /></svg></button></th>;})}<th className={th}><span className="sr-only">Actions</span></th></tr></thead>
          <tbody className="divide-y divide-slate-100">
            {waiting.map(r=><tr key={`waiting-${r.device}`} className="text-slate-500"><td className={td}><em>Requested {new Date(r.atMs).toLocaleTimeString()}</em></td><td className={td}>Logs <Reason kind="diagnostics" /></td><td className={td}>{nameOf(r.device)}</td><td className={td} colSpan={3}>Waiting for the device to upload…</td></tr>)}
            {items.map(item=><Fragment key={item.id}>
              <tr className={item.archive?.expired?'text-slate-500':'hover:bg-slate-50'}>
                <td className={`${td} max-w-[18rem] truncate font-medium ${item.archive?.expired?'text-slate-500':'text-slate-900'}`} title={item.file?item.file.value.key:undefined}>{uploadName(item)}{item.file&&item.file.value.chunks>1&&!uploadComplete(item)&&<span className="ml-1 text-xs font-normal text-slate-500">({item.parts!.length}/{item.file.value.chunks} parts)</span>}</td>
                <td className={td}>{typeLabel(item.kind)}{item.kind!=='file'&&<> <Reason kind={item.kind} /></>}</td>
                <td className={`${td} max-w-[12rem] truncate`} title={item.device}>{nameOf(item.device)}</td>
                <td className={`${td} whitespace-nowrap text-slate-600`}>{when(item.atMs)}</td>
                <td className={`${td} whitespace-nowrap text-right text-slate-600`}>{item.file?formatBytes(item.file.value.total_size):item.archive?.size?formatBytes(item.archive.size):'—'}</td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  {item.archive?.expired
                    ? <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600" title={`Storage ended${ends(item.archive)?` ${ends(item.archive)}`:''}. Its data is no longer kept, so it can't be opened.`}>Expired{ends(item.archive)?` ${ends(item.archive)}`:''}</span>
                    : progress?.id===item.id
                    ? <span role="status" className="inline-flex items-center gap-1.5 text-slate-600"><span aria-hidden className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-slate-300 border-t-sky-600" />{progress.text}</span>
                    : <button className={BTN_ROW} aria-label={`Open ${item.kind==='file'?'file':`${KIND_LABEL[item.kind].toLowerCase()} logs`} from ${nameOf(item.device)}, ${when(item.atMs)}`} disabled={busy || !SEAL_SETTINGS} onClick={()=>void (item.archive?open(item.archive):openFile(item))}>Open</button>}
                  <button className={`${BTN_PLAIN} ml-2 h-8 w-8 rounded-full text-slate-400 hover:bg-slate-100 hover:text-slate-700`} aria-label="Storage details" aria-expanded={info===item.id} onClick={()=>setInfo(info===item.id?undefined:item.id)}><svg aria-hidden viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor"><path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-7-4a1 1 0 11-2 0 1 1 0 012 0zM9 9a1 1 0 000 2v3a1 1 0 001 1h1a1 1 0 100-2v-3a1 1 0 00-1-1H9z" clipRule="evenodd" /></svg></button>
                </td>
              </tr>
              {info===item.id && <tr className="bg-slate-50 text-xs text-slate-600"><td className={td} colSpan={6}>
                {item.archive
                  ? item.archive.expired
                    ? <>Storage ended{ends(item.archive)?` on ${ends(item.archive)}`:''}. The upload stays listed, but its data is no longer kept and it can&apos;t be opened. To keep future logs longer, change log retention in Settings.</>
                    : <>Stored{ends(item.archive)?` until about ${ends(item.archive)}`:''}{item.archive.endEpoch!==undefined?` (storage period ${item.archive.endEpoch})`:''}. Availability is checked again when opened.</>
                  : <>Stream {item.file!.value.stream} · {item.file!.value.content_type} · upload {item.file!.value.upload} · {item.file!.value.chunks} part{item.file!.value.chunks===1?'':'s'}. Metadata, sizes and the plaintext SHA-256 are public.</>}
                <span className="ml-1 break-all">Device {item.device}.</span>
              </td></tr>}
              {item.archive && opened && archiveId(opened)===item.id && archive && <tr><td colSpan={6} className="bg-slate-50 px-3 py-3"><div className="space-y-3">
                <ShadowDocuments view={shadowDocumentsView(archive,opened.index,counts[opened.device] ?? 0)} index={opened.index} />
                <ArchiveView archive={archive} index={opened.index} query={query} setQuery={setQuery} close={close}
                  actions={<span className="ml-auto flex gap-2"><button className={button} onClick={()=>save(archiveText(archive),archiveName(opened))}>Download</button>{hide(close)}</span>} />
              </div></td></tr>}
              {openedFile?.log && openedFile.item.id===item.id && <tr><td colSpan={6} className="bg-slate-50 px-3 py-3"><div className="space-y-3">
                {openedFile.log.shadows && <ShadowDocuments view={shadowDocumentsView(openedFile.log,0,0)} index={0} />}
                <ArchiveView archive={openedFile.log} query={query} setQuery={setQuery} close={discardFile}
                  actions={<span className="ml-auto flex gap-2"><button className={button} onClick={downloadFile}>Download</button>{hide(discardFile)}</span>} />
              </div></td></tr>}
              {openedFile && !openedFile.log && openedFile.item.id===item.id && <tr><td colSpan={6} className="bg-slate-50 px-3 py-3"><div className="space-y-2" aria-label="Verified data">
                <p>Verified {openedFile.complete?'file':'part'} · {formatBytes(openedFile.bytes.length)} · {openedFile.item.file!.value.content_type}</p>
                {preview!==undefined?<pre className="max-h-96 overflow-auto whitespace-pre-wrap" data-testid="data-preview">{preview}</pre>:<p>No preview for this file type or size. Download it instead.</p>}
                <div className="flex gap-2"><button className={button} onClick={downloadFile}>Download</button>{hide(discardFile)}</div>
                <details><summary className="cursor-pointer">Share or export</summary><div className="mt-2 space-y-3">
                  {files.owner && <fieldset className="space-y-1"><legend className="font-medium">Share with another account</legend>
                    <label>Account address <input className="ml-1 rounded border px-2 py-1" value={reader} maxLength={66} onChange={e=>setReader(e.target.value)} /></label>
                    <label className="ml-3"><input type="checkbox" checked={wholeDevice} onChange={e=>setWholeDevice(e.target.checked)} /> Everything from this device</label>
                    <p className="text-xs">{wholeDevice?'Access to all of this device’s files':`Access to the “${openedFile.item.file!.value.stream}” stream`}. Revoking can&apos;t recall anything already opened.</p>
                    <button className={button} onClick={()=>void shareFile(true)}>Grant access</button> <button className={button} onClick={()=>void shareFile(false)}>Revoke access</button>
                  </fieldset>}
                  <fieldset className="space-y-1"><legend className="font-medium">Export to your storage</legend>
                    <p className="text-xs">Sends the verified file with an HTTPS PUT to a presigned S3-compatible or HTTP URL (CORS must allow this site). Credentials stay in this tab&apos;s memory only.</p>
                    <label>Upload URL <input type="password" autoComplete="off" className="ml-1 rounded border px-2 py-1" value={exportUrl} onChange={e=>setExportUrl(e.target.value)} /></label>
                    <label className="ml-3">Bearer token (optional) <input type="password" autoComplete="off" className="ml-1 rounded border px-2 py-1" value={exportToken} onChange={e=>setExportToken(e.target.value)} /></label>
                    <button className={button} disabled={!exportUrl} onClick={()=>void exportFile()}>Export</button>
                  </fieldset>
                </div></details>
              </div></td></tr>}
            </Fragment>)}
          </tbody>
        </table>
        {(loading || fileBusy) && !items.length && <p role="status" className="px-3 py-3 text-sm text-slate-600">Loading uploads…</p>}
        {!items.length && !waiting.length && loaded && (filtered || (!loading && !fileBusy)) && <p className="px-3 py-3 text-sm text-slate-600">
          {filtered ? 'No uploads match these filters.' : role==='none' ? 'No files shared with this account yet.' : <>No uploads yet. Turn on device logs in <a className="underline" href="/settings/#reporting">Settings → Device reporting</a>, or use Request diagnostics to ask a device for one now.</>}
        </p>}
        <div className="flex flex-wrap items-center gap-3 border-t border-slate-200 px-3 py-2 text-xs text-slate-500">
          <span>{items.length} item{items.length===1?'':'s'}</span>
          {fileMore && <button className={linkButton} disabled={fileBusy} onClick={()=>void loadFiles(4)}>{fileBusy?'Loading older files…':'Load older files'}</button>}
          {fileNote && <span>{fileNote}</span>}
          {!device && fleetDevices.length>LISTED_DEVICES && <span>Logs are listed for the first {LISTED_DEVICES} devices; choose a device to see any other.</span>}
          <span className="ml-auto"><DataUsage /></span>
        </div>
      </section>
      <p data-testid="archive-role" className="text-xs text-slate-500">{role==='owner'?'This account manages the device operating budget and can open its private archives.':role==='support'?'This account is a granted support account and may decrypt archives.':role==='none'?'This account is not authorized to decrypt fleet archives. Log search and diagnostic bundles are unavailable.':'Checking archive read permission…'}</p>
    </>}
  </div>;
}

/** Why a log upload was sent: on schedule, because someone asked, or by the device on its own. */
function Reason({ kind }: { kind: UploadKind }) {
  const tone = kind === 'crash' ? 'bg-amber-50 text-amber-800 ring-amber-200' : kind === 'diagnostics' ? 'bg-blue-50 text-[#185bb0] ring-blue-200' : 'bg-slate-100 text-slate-600 ring-slate-200';
  const title = kind === 'crash' ? 'The device sent these on its own, for example because an app it runs kept restarting.' : kind === 'diagnostics' ? 'Sent because someone selected Request logs.' : 'Sent on the regular schedule.';
  return <span title={title} className={`ml-1 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${tone}`}>{KIND_LABEL[kind]}</span>;
}
