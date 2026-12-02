"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { fetchOrganizationSecurity } from "@/lib/security-policy";
import { fetchRequests, secondPersonSupported } from "@/lib/second-person";

/**
 * A one-line reminder on the dashboard, shown only while security changes wait for
 * a second administrator. Reviewing and approving happens in Settings → Security.
 */
export function ApprovalsNotice() {
  const selection = useFleetSelection(), client = useCurrentClient(), fleet = selection.fleet;
  // Same query key as the Settings list, so both views share one read.
  const query = useQuery({ queryKey: ["second-person-pending", selection.identity, fleet?.customerId], enabled: !!fleet && secondPersonSupported(),
    queryFn: async () => ({ requests: await fetchRequests(client, fleet!.customerId), policy: await fetchOrganizationSecurity(client, fleet!.customerId) }), refetchInterval: 15000 });
  if (!fleet?.administrator || !secondPersonSupported()) return null;
  const now = BigInt(Date.now());
  const waiting = (query.data?.requests ?? []).filter(r => !("error" in r) && r.expires > now && r.generation === query.data?.policy?.generation).length;
  if (!waiting) return null;
  return <Link href="/settings/#security" className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 hover:bg-amber-100">
    <span><span className="font-semibold">{waiting} security {waiting === 1 ? "change is" : "changes are"} waiting for approval.</span> Another administrator needs to review {waiting === 1 ? "it" : "them"}.</span>
    <span className="shrink-0 font-medium">Review →</span>
  </Link>;
}
