"use client";
import type { useReleasePeriod } from '@/hooks/useReleasePeriod';
import { storageRemaining } from '@/lib/release-storage';
import { formatToken } from '@/lib/network-costs';
export function ReleasePeriod({ period, disabled, fleetPaid = false }: { period: ReturnType<typeof useReleasePeriod>; disabled?: boolean; fleetPaid?: boolean }) {
  const endEpoch = period.schedule && period.epochs > 0 ? Math.max(period.schedule.epoch + period.epochs, fleetPaid ? period.fleet.storage?.endEpoch ?? 0 : 0) : undefined;
  const remaining = storageRemaining(endEpoch,period.schedule);
  return <div className="rounded border p-3 text-sm space-y-2">
    <label>Storage period (days) <input aria-label="Storage period (days)" className="border rounded p-1 w-24" type="number" min="0.01" step="any" value={period.days} disabled={disabled} onChange={e => period.setDays(Number(e.target.value))} /></label>
    {remaining && <p>{remaining}. This is an estimate; the exact end date can shift.</p>}
    <p>{period.price !== undefined ? `Estimated storage cost: ${formatToken(period.price)} WAL.` : 'Choose files to see the storage cost.'} Network fees are extra. {fleetPaid ? 'Your fleet’s prepaid storage is used first; anything extra comes from fleet funds.' : 'A free public upload service currently pays for storage. It is not guaranteed to stay available.'}</p>
    {period.error && <p role="alert">Storage quote unavailable: {period.error}</p>}
    <button type="button" className="rounded border px-3 py-2" disabled={disabled || period.refreshing} onClick={() => void period.refresh()}>{period.refreshing ? 'Refreshing storage quote…' : 'Refresh storage quote'}</button>
    {period.refreshing && <p role="status">Checking the storage period, settings and price. Your selected files stay in place; no upload or payment is started.</p>}
  </div>;
}
