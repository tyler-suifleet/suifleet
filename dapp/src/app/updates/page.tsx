"use client";
// Updates: send new software to devices (all at once or gradually), follow
// running rollouts and review every past update in one place. Replaces the
// former Deploy software, Rollouts and Deployments pages.
import { useEffect, useState } from "react";
import { PageHeader, ConnectionRequired } from "@/components/ui";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useDeployments } from "@/hooks/useDeployments";
import { NewUpdate } from "@/components/updates/NewUpdate";
import { ActiveRollouts } from "@/components/updates/ActiveRollouts";
import { UpdateHistory } from "@/components/updates/UpdateHistory";
import { useRolloutActions } from "@/components/updates/useRolloutActions";
import { primary, secondary } from "@/components/updates/styles";

const TITLE = "Updates", SUBTITLE = "Send new software to your devices, follow gradual rollouts and see how every update went.";

export default function UpdatesPage() {
  // Every update, rollout and result belongs to the signed-in fleet account.
  return useCurrentAccount() ? <Updates /> : <ConnectionRequired title={TITLE} description={SUBTITLE} />;
}

function Updates() {
  const deployments = useDeployments();
  const actions = useRolloutActions();
  const [composing, setComposing] = useState(false);
  const [linkedVersion, setLinkedVersion] = useState<string>();
  // Deep links: ?componentVersion= opens the flow with that library version;
  // ?rollout= opens that rollout's controls. ?device= and ?group= filter history.
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const version = query.get("componentVersion"), rollout = query.get("rollout");
    if (version) { setLinkedVersion(version); setComposing(true); }
    if (rollout) actions.select(rollout);
    // Only on arrival; later selection belongs to the customer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // First update: nothing to review yet, so open the flow straight away.
  const empty = deployments.isSuccess && deployments.data.length === 0;
  useEffect(() => { if (empty) setComposing(true); }, [empty]);
  const start = () => { setComposing(true); setTimeout(() => document.getElementById("new-update")?.scrollIntoView?.({ block: "start", behavior: "smooth" }), 0); };

  return <div className="max-w-5xl space-y-8">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <PageHeader title={TITLE} subtitle={SUBTITLE} />
      {composing ? <button className={secondary} onClick={() => setComposing(false)}>Close</button> : <button className={primary} onClick={start}>New update</button>}
    </div>

    {composing && <section id="new-update" aria-labelledby="new-update-title" className="space-y-3 scroll-mt-6">
      <h2 id="new-update-title" className="text-base font-semibold text-slate-900">New update</h2>
      <NewUpdate actions={actions} initialVersionId={linkedVersion} />
    </section>}

    {(actions.error || actions.message) && <div className="space-y-1">
      {actions.error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800 [overflow-wrap:anywhere]">{actions.error}</p>}
      {actions.message && <p role="status" className="rounded-lg border border-blue-100 bg-blue-50 px-3 py-2 text-sm text-slate-700 [overflow-wrap:anywhere]">{actions.message}</p>}
    </div>}

    <ActiveRollouts deployments={deployments.data ?? []} loading={deployments.isPending} loadError={deployments.error} actions={actions} />

    <UpdateHistory onNewUpdate={start} />
  </div>;
}
