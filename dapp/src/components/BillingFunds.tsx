"use client";
import { useState } from "react";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { BudgetManager, StoragePanel } from "@/components/FleetBudget";
import { FundingSection } from "@/components/FundingPlanner";
import type { Estimate } from "@/lib/network-costs";

/** Billing → Funds: the money devices spend (activity and storage), next to the plan. */
export function BillingFunds() {
  const account = useCurrentAccount(), { fleet } = useFleetSelection();
  const [estimate, setEstimate] = useState<Estimate | undefined>();
  const active = fleet ? Number(fleet.activeDevices) : 0;
  return <section id="funds" aria-labelledby="funds-heading" className="scroll-mt-6 space-y-4">
    <div>
      <h2 id="funds-heading" className="text-lg font-semibold text-slate-900">Funds for your devices</h2>
      <p className="mt-1 text-sm text-slate-600">Your plan covers how many devices you can have. These funds pay for what they do: reports and updates, plus storage for files and logs.</p>
    </div>
    {!account ? <p className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600 shadow-sm">Connect your account to see and add funds.</p> : <>
      <FundingSection defaultDevices={active > 0 ? active : 10} onEstimate={setEstimate} />
      <div id="storage-funding" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="text-sm font-semibold text-slate-900">Storage funds</h3>
        <p className="mt-1 text-sm text-slate-600">Pays for software files and device logs. The planner above suggests an amount.</p>
        <div className="mt-3"><StoragePanel suggestedWalFrost={estimate?.walDepositFrost} /></div>
      </div>
      <details className="group rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <summary className="cursor-pointer text-sm font-semibold text-slate-900">Spending limits and per-device balances</summary>
        <p className="my-3 text-sm text-slate-600">Pause spending, change limits or take back unused funds. Money already sent to a device stays with that device.</p>
        <BudgetManager />
      </details>
    </>}
  </section>;
}
