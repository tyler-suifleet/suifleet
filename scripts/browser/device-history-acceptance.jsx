import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { UpdateHistory } from '../../dapp/src/components/updates/UpdateHistory';
import DevicesPage from '../../dapp/src/app/devices/page';
const devices=[{objectId:'0xda',name:'Alpha Pi',deviceAddress:'0xa',arch:'aarch64',ownerCapId:'0xca'}, {objectId:'0xdb',name:'Beta Pi',deviceAddress:'0xb',arch:'aarch64',ownerCapId:'0xcb'}];
const groups=[{objectId:'0x1ab',name:'Lab',deviceIds:['0xda','0xdb']},{objectId:'0xfeed',name:'Production',deviceIds:['0xdb']}];
const update=(id,version,status,time)=>({deploymentId:id,componentName:'test-app',version,timestampMs:time,targetDevices:['0xda'],resolvedDeviceIds:['0xda'],targetGroups:[],receiptsVerified:true,statuses:{'0xda':status},control:{revision:'0'},creator:'0xa',schemaVersion:'1'});
const updates=[update('0x11','1.0.1',2,1000),update('0x12','1.0.2',1,2000),{...update('0x13','1.0.2',1,3000),targetDevices:['0xdb'],resolvedDeviceIds:['0xdb'],statuses:{'0xdb':1}}];
const query=data=>({data,isLoading:false,error:null,refetch:async()=>{}});
export const useCurrentAccount=()=>({address:'0xa'});
// Read-only fixture: queries are provided below; any unmocked chain call is an error.
const client=new Proxy({}, {get:(_target,key)=>{throw Error(`Unexpected chain access in history fixture: ${String(key)}`);}});
export const useCurrentClient=()=>client;
export const useCurrentNetwork=()=> 'localnet';
export const useDAppKit=()=>({});
export const useDevices=()=>query(devices);
export const useGroups=()=>query(groups);
export const useDeployments=()=>query(updates);
export const useDesiredStates=()=>query({});
export const useTelemetryToken=()=>'';
export const setTelemetryToken=()=>{};
export const useFleetHealth=()=>query(Object.fromEntries(devices.map(d=>[d.objectId,{status:'healthy',reasons:[],lastSeenAgeMs:0,components:[{name:'test-app',version:'1.0.2',installed:true,supervised:false}]}])));
export const useFleetTransaction=()=>({isPending:false,mutate:()=>{throw Error('Read-only history test must not sign');}});
export const useDeploymentStorage=()=>query(null);
// Devices reads device gas through react-query; the fixture client refuses that read, so no balance warning shows.
createRoot(document.getElementById('root')).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}>{location.pathname==='/devices'?<DevicesPage/>:<UpdateHistory/>}</QueryClientProvider>);
