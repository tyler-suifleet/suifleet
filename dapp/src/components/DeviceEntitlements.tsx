"use client";
import { useState, useRef, useEffect } from "react";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useQuery } from "@tanstack/react-query";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { MANIFEST } from "@/lib/deployment-manifest";
import { normalizeId } from "@/lib/deployment-manifest";
import { readCustomerEntitlement, registryAdministrator, buildGrantDeviceLimitTx } from "@/lib/customer-entitlements";

export function DeviceEntitlements() {
  const account = useCurrentAccount(), client = useCurrentClient();
  const { fleet, refresh } = useFleetSelection();
  const mutation = useFleetTransaction();
  const [customerId, setCustomerId] = useState("");
  const [limit, setLimit] = useState("3");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const latestAccount = useRef(account?.address); latestAccount.current = account?.address;
  useEffect(() => () => { latestAccount.current = undefined; }, []);
  const [message, setMessage] = useState("");
  const admin = useQuery({ queryKey: ["entitlement-admin", account?.address], enabled: !!account, queryFn: () => registryAdministrator(client) });
  const subscriptionSupport = !!MANIFEST?.type_origins["subscription::Account"] && !!MANIFEST?.subscription_coins;
  const isAdmin = !!account && admin.data === normalizeId(account.address);
  async function grant(event: React.FormEvent) {
    event.preventDefault(); if (inFlight.current) return; inFlight.current = true; setBusy(true); setMessage("");
    try {
      if (!account || await registryAdministrator(client) !== normalizeId(account.address)) throw Error("Only the registry administrator can grant device entitlements");
      const id = normalizeId(customerId);
      const current = await readCustomerEntitlement(client, id);
      const tx = buildGrantDeviceLimitTx(id, limit, current);
      if (latestAccount.current !== account.address) throw Error("Account changed");
      await mutation.mutateAsync({ transaction: tx });
      refresh(); setMessage(`Device limit saved for ${current.name}: ${limit}.`);
    } catch { setMessage("Device limit was not confirmed. Check the customer ID, registry administrator, active count and network, then refresh before retrying."); } finally { inFlight.current = false; setBusy(false); }
  }
  // Operator-only: customers see plan capacity on Billing; nothing renders for them.
  if (!isAdmin) return null;
  return <section aria-labelledby="operator-limit" className="rounded-xl border border-amber-200 bg-amber-50/40 p-5 text-sm shadow-sm">
    <h2 id="operator-limit" className="font-semibold text-slate-900">Operator: set a customer&apos;s device limit</h2>
    <p className="mt-1 text-slate-600">Visible only to the service operator. Changes the limit without changing the customer&apos;s data allowance or plan period{subscriptionSupport ? "" : " (plan checkout is not enabled here)"}.</p>
    <form onSubmit={grant} className="mt-3 flex flex-wrap items-end gap-3">
      <label className="block">Organization ID<input className="mt-1 block w-80 max-w-full rounded border border-slate-300 p-2" required value={customerId} onChange={e => setCustomerId(e.target.value)} placeholder={fleet?.customerId} /></label>
      <label className="block">Device limit<input className="mt-1 block w-28 rounded border border-slate-300 p-2" required inputMode="numeric" value={limit} onChange={e => setLimit(e.target.value)} /></label>
      <button disabled={busy} className="rounded bg-slate-900 px-4 py-2 text-white disabled:opacity-50" type="submit">{busy ? "Saving…" : "Save limit"}</button>
    </form>
    {message && <p role="status" className="mt-2">{message}</p>}
  </section>;
}
