"use client";
import { useEffect, useRef, useState } from "react";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { buildRenameFleetTx, checkedName } from "@/lib/customer-fleets";

/** Rename the selected fleet (customer::rename_fleet). Organization names are fixed on chain. */
export function FleetName() {
  const selection = useFleetSelection(), fleet = selection.fleet;
  const { mutateAsync, isPending } = useFleetTransaction();
  const [name, setName] = useState(fleet?.name ?? ""), [message, setMessage] = useState(""), [waiting, setWaiting] = useState("");
  const inFlight = useRef(false);
  useEffect(() => { setName(fleet?.name ?? ""); }, [fleet?.id, fleet?.name]);
  // The fleet list can lag the confirmed rename by a few seconds; refresh until it shows the new name.
  useEffect(() => {
    if (!waiting) return;
    if (fleet?.name === waiting) { setWaiting(""); return; }
    const timer = setTimeout(() => selection.refresh(), 3000);
    return () => clearTimeout(timer);
  }, [waiting, fleet?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!fleet || !fleet.administrator) return null;
  async function save() {
    if (!fleet || inFlight.current) return;
    let next: string;
    try { next = checkedName(name, "fleet"); } catch (e) { setMessage(e instanceof Error ? e.message : String(e)); return; }
    if (next === fleet.name) { setMessage("This is already the fleet's name."); return; }
    inFlight.current = true; setMessage("");
    try {
      const result = await mutateAsync({ transaction: buildRenameFleetTx(fleet, next) });
      setMessage(`Fleet renamed to “${next}” (${result.digest}).`); setWaiting(next); selection.refresh();
    } catch (e) {
      setMessage(`${e instanceof Error ? e.message : String(e)}. If you rejected the approval, the name is unchanged.`);
    } finally { inFlight.current = false; }
  }
  return <section aria-label="Fleet name" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
    <h2 className="text-sm font-semibold text-slate-900">Fleet name</h2>
    <p className="mt-1 text-sm text-slate-600">Shown in the fleet menu as {fleet.customerName} / {fleet.name}. Everyone with access to this organization sees the new name. The organization name ({fleet.customerName}) cannot be changed.</p>
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label className="text-sm">Fleet name <input className="ml-2 rounded border px-2 py-1" value={name} onChange={e => setName(e.target.value)} required maxLength={80} /></label>
      <button className="rounded border px-3 py-1 text-sm" disabled={isPending || name.trim() === fleet.name}>Rename fleet</button>
    </form>
    {isPending && <p role="status" className="mt-2 text-sm">Waiting for wallet approval and network confirmation…</p>}
    {waiting && !isPending && <p role="status" className="mt-2 text-sm">Updating the fleet menu…</p>}
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </section>;
}
