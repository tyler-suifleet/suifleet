"use client";
import { ReportingReadiness } from './ReportingReadiness';
import { useEffect, useRef, useState } from 'react';
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { useFleetDataConfig } from '@/hooks/useFleetDataConfig';
import { useFleetSelection } from '@/hooks/useFleetSelection';
import { fetchCustomerFleets } from '@/lib/customer-fleets';
import { selectedDataAuthority } from '@/lib/data-authority';
import { fetchBudgets, fetchManagedBudget } from '@/lib/fleet-budget';
import { normalizeSuiAddress } from '@mysten/sui/utils';
import { useFleetTransaction } from '@/hooks/useFleetTransaction';
import { readStreamPolicies, setStreamRetentionTx } from '@/lib/stream-retention';
import { epochDays } from '@/lib/fleet-settings-cost';
import { NETWORK } from '@/lib/constants';

export function StreamRetentionPanel() {
  const DATA_CONFIG = useFleetDataConfig(), selection = useFleetSelection();
  const client = useCurrentClient(), account = useCurrentAccount();
  const { mutateAsync: execute, isPending } = useFleetTransaction();
  const [values, setValues] = useState<(number | undefined)[]>([]), [kind, setKind] = useState(0), [epochs, setEpochs] = useState(3);
  const [cap, setCap] = useState<string>(), [message, setMessage] = useState(''), [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState(false);
  const generation = useRef(0);
  useEffect(() => {
    const current = ++generation.current; setCap(undefined); setValues([]); setLoaded(false); setMessage('');
    if (!DATA_CONFIG?.streamRetentionOrigin || !account) return;
    const config = DATA_CONFIG;
    void Promise.all([readStreamPolicies(client, config), (async () => {
      if (!selection.supported) return fetchBudgets(client, account.address);
      const authority = selectedDataAuthority(await fetchCustomerFleets(client, account.address), selection.fleet, config.budgetId);
      return authority.kind === 'customer' ? [await fetchManagedBudget(client, config.budgetId)] : [];
    })()]).then(([policies, budgets]) => {
      if (current !== generation.current) return;
      setValues(policies); setLoaded(true); setCap(budgets.find(b => normalizeSuiAddress(b.id) === config.budgetId)?.capId);
    }).catch(() => { if (current === generation.current) setMessage('Retention policy unavailable.'); });
    return () => { generation.current++; };
  }, [client, account?.address, DATA_CONFIG, selection.identity]); // eslint-disable-line react-hooks/exhaustive-deps
  async function save() {
    if (!DATA_CONFIG || !cap) return;
    const current = generation.current;
    try {
      await execute({ transaction: setStreamRetentionTx(DATA_CONFIG, cap, kind, epochs) });
      const policies = await readStreamPolicies(client, DATA_CONFIG);
      if (current === generation.current) { setValues(policies); setMessage('Saved. New uploads use this; existing ones keep their current end date.'); }
    } catch { if (current === generation.current) setMessage('Not saved: the approval was declined or the change could not be made. Try again.'); }
  }
  const day = epochDays(NETWORK);
  /** Choices in plain durations, as whole storage periods of at most 53. */
  const choices = [7, 14, 30, 90, 180, 365, 730].map(days => ({ days, epochs: Math.ceil(days / day) }))
    .filter((c, i, all) => c.epochs <= 53 && all.findIndex(o => o.epochs === c.epochs) === i);
  const label = (epochs: number) => { const days = epochs * day; return days % 365 === 0 ? `${days / 365} year${days === 365 ? '' : 's'}` : days % 30 === 0 && days >= 30 ? `${days / 30} month${days === 30 ? '' : 's'}` : days % 7 === 0 ? `${days / 7} week${days === 7 ? '' : 's'}` : `${days} day${days === 1 ? '' : 's'}`; };
  const names = ['Scheduled logs', 'Requested logs', 'Logs sent by device'];
  return <section aria-label="How long uploads are kept" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
    <h2 className="text-sm font-semibold text-slate-900">How long uploads are kept</h2>
    {!DATA_CONFIG?.streamRetentionOrigin ? !DATA_CONFIG ? <ReportingReadiness /> : <p className="mt-1 text-sm text-slate-600">This fleet uses one storage period for all uploads, set under Device reporting.</p> : <>
      <p className="mt-1 text-sm text-slate-600">Applies to new uploads. Keeping data longer costs more storage. Uploads are deleted automatically when their time is up.</p>
      <div className="mt-4 divide-y divide-slate-100 rounded-lg border border-slate-200">
        {names.map((name, i) => <div key={name} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
          <span className="font-medium text-slate-800">{name}</span>
          <span className="flex items-center gap-2">
            <span className="text-slate-500">{loaded ? values[i] === undefined ? 'Fleet default' : label(values[i]!) : '…'}</span>
            {kind === i && editing
              ? <><select aria-label={`Keep ${name.toLowerCase()} for`} className="rounded border border-slate-300 px-2 py-1" value={epochs} onChange={e => setEpochs(Number(e.target.value))}>
                  {(choices.some(c => c.epochs === epochs) ? choices : [...choices, { days: epochs * day, epochs }].sort((a, b) => a.epochs - b.epochs)).map(c => <option key={c.epochs} value={c.epochs}>{label(c.epochs)}</option>)}
                </select>
                <button className="rounded bg-slate-900 px-3 py-1 text-white disabled:opacity-50" disabled={!loaded || !cap || isPending} onClick={() => void save().then(() => setEditing(false))}>Save</button>
                <button className="px-2 py-1 text-slate-500" onClick={() => setEditing(false)}>Cancel</button></>
              : <button className="rounded border border-slate-300 px-3 py-1 text-slate-700 disabled:opacity-50" disabled={!loaded || !cap || isPending} onClick={() => { setKind(i); setEpochs(values[i] ?? choices[0].epochs); setEditing(true); }}>Change</button>}
          </span>
        </div>)}
      </div>
      {loaded && !cap && <p className="mt-2 text-xs text-slate-500">Only the fleet owner can change these.</p>}
    </>}{message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </section>;
}
