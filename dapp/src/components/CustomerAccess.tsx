"use client";
import { InfoCard } from "@/components/ui";
import { useRef, useState } from "react";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { useDevices } from "@/hooks/useDevices";
import { buildCredentialTx, buildReassignDeviceTx } from "@/lib/customer-fleets";
import type { Transaction } from "@mysten/sui/transactions";
import { TransactionFeedback, useTransactionFeedback } from "@/components/TransactionFeedback";
export function CustomerAccess() {
  const selection = useFleetSelection(), client = useCurrentClient(), mutation = useFleetTransaction();
  const { data: devices = [] } = useDevices();
  const [wallet, setWallet] = useState(""), [admin, setAdmin] = useState(false), [message, setMessage] = useState("");
  const failure = useTransactionFeedback();
  // Guards a second click before the pending state renders.
  const busy = useRef(false);
  const [device, setDevice] = useState(""), [destination, setDestination] = useState("");
  const fleet = selection.fleet;
  if (!fleet) return null;
  async function submit(build: () => Transaction | Promise<Transaction>, action: string) {
    if (busy.current) return;
    busy.current = true;
    try { failure.clear(); setMessage(""); await mutation.mutateAsync({ transaction: await build() }); selection.refresh(); setMessage("Change confirmed."); }
    catch (e) { failure.report(e, action); }
    finally { busy.current = false; }
  }
  return <div className="space-y-5 min-w-0"><div><h2 className="text-lg font-semibold tracking-tight text-slate-900">Transfer fleet ownership</h2><p className="mt-1 text-sm leading-relaxed text-slate-500">Choose who can manage your organization and move devices between its fleets.</p></div>
    <InfoCard title="Account access applies across this organization"><p>{fleet.customerName} keeps the same identity, fleets, device allowance and upload usage when accounts change. Administrators can manage all its fleets. Read-only accounts can view devices.</p></InfoCard>
    {fleet.administrator && <>
      <form className="grid gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm" onSubmit={e => { e.preventDefault(); void submit(() => buildCredentialTx(fleet.customerId, wallet, true, admin), "Granting account access"); }}>
        <label>Account address <input required className="border p-2" value={wallet} onChange={e => setWallet(e.target.value)} placeholder="0x…"/></label>
        <label><input type="checkbox" checked={admin} onChange={e => setAdmin(e.target.checked)}/> Administrator</label><button disabled={mutation.isPending}>Grant account access</button>
      </form>
      <section><h3 className="font-semibold">Accounts with access</h3><ul>{fleet.credentials.map(c => <li key={c.wallet} className="break-all">{c.wallet} · {c.administrator ? "Administrator" : "Read-only"} <button className="underline" disabled={mutation.isPending} onClick={() => { if (confirm(`Revoke ${c.administrator ? "administrator" : "read-only"} access for ${c.wallet}? That account immediately loses access to every fleet in ${fleet.customerName}.`)) void submit(() => buildCredentialTx(fleet.customerId, c.wallet, false, false), "Revoking account access"); }}>Revoke</button></li>)}</ul><p>Add and check a new administrator before you remove the old one. The last administrator can’t be removed.</p></section>
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm"><h3 className="font-semibold">Move a device to another fleet</h3><p>Remove the device from its groups and access policies first. Its unused funds go back to this fleet’s device budget, so add funds in the new fleet before it runs low. Its history is kept. Changing the fleet menu does not move a device.</p>
        <form onSubmit={e => { e.preventDefault(); const target = selection.fleets.find(f => f.id === destination); const name = devices.find(d => d.objectId === device)?.name ?? "this device"; if (target && device && confirm(`Move ${name} from ${fleet.name} to ${target.name}? Unused activity funds return to the ${fleet.name} device operating budget.`)) void submit(() => buildReassignDeviceTx(client, fleet, target, device), "Moving the device"); }}>
          <label>Device <select required value={device} onChange={e => setDevice(e.target.value)}><option value="">Choose device</option>{devices.map(d => <option key={d.objectId} value={d.objectId}>{d.name}</option>)}</select></label>
          <label>Destination fleet <select required value={destination} onChange={e => setDestination(e.target.value)}><option value="">Choose destination</option>{selection.fleets.filter(f => f.customerId === fleet.customerId && f.id !== fleet.id).map((f, i) => <option key={f.id} value={f.id}>{f.name} ({i + 1})</option>)}</select></label><button disabled={mutation.isPending}>Move device</button>
        </form>
      </section>
    </>}
    {!fleet.administrator && <p>Ask an administrator to change account access or move devices.</p>}
    <TransactionFeedback feedback={failure.feedback} onDismiss={failure.clear} />{message && <p role="status" className="break-all">{message}</p>}
  </div>;
}
