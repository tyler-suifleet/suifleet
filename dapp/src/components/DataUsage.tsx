"use client";
import { formatStorageQueryError } from "@/lib/storage-errors";
import { useCurrentClient } from '@mysten/dapp-kit-react';
import { useQuery } from '@tanstack/react-query';
import { useFleetStorage } from '@/hooks/useFleetStorage';
import { useWalrusState } from './FleetBudget';
import { readDataMeter, scheduleQueryKey } from '@/lib/data-metering';
import { useFleetDataConfig } from '@/hooks/useFleetDataConfig';
import { useFleetSelection } from '@/hooks/useFleetSelection';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import { NETWORK } from '@/lib/constants';

import { formatBytes } from '@/lib/data-list';
export function DataUsage() {
  const client = useCurrentClient();
  const DATA_CONFIG = useFleetDataConfig();
  const selection = useFleetSelection();
  const { storage, budget, config, reason } = useFleetStorage();
  const schedule = useWalrusState(config);
  const matchesFleet = !DATA_CONFIG || (!!budget && !!storage && normalizeSuiAddress(budget.id) === DATA_CONFIG.budgetId && normalizeSuiAddress(storage.id) === DATA_CONFIG.storageId);
  const usage = useQuery({
    queryKey: ['data-meter', NETWORK, selection.identity, storage?.id, budget?.id, config?.storageOrigin ?? config?.packageId, scheduleQueryKey(schedule.data)],
    enabled: matchesFleet && !!storage && !!budget && !!config && !!schedule.data,
    refetchInterval: 60000,
    queryFn: () => {
      const toMs = Date.now(), date = new Date(toMs);
      const fromMs = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
      return readDataMeter(client, storage!.id, budget!.id, config!.storageOrigin ?? config!.packageId, { ...schedule.data!, fromMs, toMs });
    },
  });
  const result = matchesFleet ? usage.data : undefined;
  // One line for the Data page footer; planning and prices live in Fleet settings.
  const error = usage.error ?? schedule.error;
  if (error) return <span role="alert">{formatStorageQueryError(error, "Storage usage")}</span>;
  if (budget && storage && !matchesFleet) return <span>Storage usage unavailable: this account's storage does not match this fleet.</span>;
  if (!result) return null;
  return <span title="Uploaded includes the storage network's redundancy. This is usage, not a bill.">
    This month: {formatBytes(result.writtenEncodedBytes)} uploaded · {formatBytes(result.storedBytes)} stored · <a className="underline" href="/settings/">Plan and costs</a>
  </span>;
}
