"use client";
import { normalizeSuiAddress as id } from '@mysten/sui/utils';
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useFleetDataAdapter } from '@/hooks/useFleetDataAdapter';
import { useGroups } from '@/hooks/useGroups';
import { DataBrowser } from './DataBrowser';

export function FleetDataBrowser(){
  const account=useCurrentAccount();
  const {adapter,owner,scope,devices,configured}=useFleetDataAdapter();
  const {data:groups=[],isError:groupError}=useGroups();
  if(!configured)return null;
  return <>{groupError&&<p role="status">Group details unavailable; group filters require current wallet-visible group reads.</p>}
    <DataBrowser key={scope} adapter={adapter} devices={devices.map(d=>({id:id(d.objectId),name:d.name}))} groups={groupError?[]:groups} owner={owner} connected={!!account} scope={scope} />
  </>;
}
