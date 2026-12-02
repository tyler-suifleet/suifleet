"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { fetchOrganizationSecurity, SECURITY_ACTIONS, SECURITY_FACTORS } from "@/lib/security-policy";
import { decisionTx, executePolicyTx, fetchRequests, policyValues, secondPersonSupported } from "@/lib/second-person";

export function SecondPersonApprovals() {
  const selection = useFleetSelection(), client = useCurrentClient(), account = useCurrentAccount(), mutation = useFleetTransaction();
  const fleet = selection.fleet;
  const [error, setError] = useState("");
  const query = useQuery({ queryKey: ["second-person-pending", selection.identity, fleet?.customerId], enabled: !!fleet && secondPersonSupported(), queryFn: async () => ({ requests: await fetchRequests(client, fleet!.customerId), policy: await fetchOrganizationSecurity(client, fleet!.customerId) }), refetchInterval: 15000 });
  if (!fleet || !secondPersonSupported()) return null;
  async function act(work: () => Promise<Parameters<typeof mutation.mutateAsync>[0]["transaction"]> | Parameters<typeof mutation.mutateAsync>[0]["transaction"]) {
    try { setError(""); await mutation.mutateAsync({ transaction: await work() }); await query.refetch(); } catch (e) { setError(e instanceof Error ? e.message : "Approval failed"); }
  }
  return <section className="space-y-3 rounded border p-4" aria-label="Pending approvals"><h2>Pending approvals</h2>
    <p>Check each request before you approve it. A different administrator must approve, and only the person who asked can apply the change. Rejecting removes a request.</p>
    {query.isPending && <p>Reading requests…</p>}{query.error && <p role="alert">{query.error.message}</p>}
    {query.data?.requests.length === 0 && <p>No pending requests.</p>}
    {query.data?.requests.map(request => {
      if ("error" in request) return <article key={request.id} className="rounded border p-3 break-all" role="alert">A request could not be loaded: {request.error}. Refresh to try again.</article>;
      const mine = !!account && normalizeSuiAddress(account.address) === normalizeSuiAddress(request.proposer);
      const stale = request.generation !== query.data.policy?.generation;
      const expired = request.expires <= BigInt(Date.now());
      const delay = request.operation === "configure_security_delays" && request.arguments.length === 3;
      const enrollment = request.operation === "configure_second_person" && request.arguments.length === 2;
      let values: number[] | undefined;
      try { values = policyValues(request); } catch { /* Still show the raw request; never execute an unsupported schema. */ }
      return <article key={request.id} className="rounded border p-3 space-y-2 break-all"><h3>{request.operation}</h3>
        <p>Requested by {request.proposer}. Expires {new Date(Number(request.expires)).toLocaleString()}. {stale ? "Out of date: request it again." : expired ? "Expired." : request.approved ? "Approved by another administrator." : "Waiting for another administrator."}</p>
        {enrollment && <p>Turn on second-person approval for this organization. Any other administrator can approve. Nothing else changes until you save your protection choices.</p>}
        {values && <ul>{values.map((value, i) => <li key={i}>{SECURITY_ACTIONS[i]}: {value === 0 ? "Off" : SECURITY_FACTORS.filter(f => (value & f.bit) !== 0).map(f => f.name).join(" + ")}</li>)}</ul>}
        {!values && !enrollment && !delay && <p>This request can’t be shown in plain terms. Only approve it if you know what it is.</p>}
        {fleet.administrator && <div className="flex flex-wrap gap-3">
          {!mine && <><button disabled={mutation.isPending || expired || stale || request.approved} onClick={() => act(() => decisionTx(fleet.customerId, request.id, "approve"))}>Approve exact action</button><button disabled={mutation.isPending} onClick={() => act(() => decisionTx(fleet.customerId, request.id, "reject"))}>Reject</button></>}
          <button disabled={mutation.isPending} onClick={() => act(() => decisionTx(fleet.customerId, request.id, "cancel"))}>Cancel request</button>
          {mine && (values || enrollment || delay) && <button disabled={mutation.isPending || expired || stale || !request.approved} onClick={() => act(() => executePolicyTx(client, fleet.customerId, request))}>Execute approved change</button>}
          {mine && !values && !enrollment && !delay && <p>Apply this change from the tool that started it. This page can only apply security setting changes.</p>}
        </div>}
      </article>;
    })}
    {error && <p role="alert">{error}</p>}
  </section>;
}
