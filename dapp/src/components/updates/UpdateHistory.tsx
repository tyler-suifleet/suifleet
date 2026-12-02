"use client";
// Every update sent from this account, newest first, with its result and the
// schedule, device-result and cleanup controls of the former Deployments page.
import { useEffect, useState } from "react";
import Link from "next/link";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { buildDeploymentControlTx, buildRecurringWindowTx, recurringSupported, type DeploymentControl } from "@/lib/deployment-control";
import type { WeeklySlot } from "@/lib/recurring-window";
import { ControlEditor } from "@/components/DeploymentControlEditor";
import { useDevices } from "@/hooks/useDevices";
import { useGroups } from "@/hooks/useGroups";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { DeviceUpdateHistory } from "@/components/DeviceUpdateHistory";
import { DeploymentReclaimPanel } from "@/components/StorageReclaim";
import type { DeploymentEvent, DeviceObject, DeviceGroup } from "@/lib/sui";
import { useDeployments } from "@/hooks/useDeployments";
import { ReleaseRecipeStorage, CatalogDeploymentStorage } from "@/components/ReleaseStorageStatus";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { buildDeleteDeploymentStepTx } from "@/lib/sui";
import { STATUS_LABELS, STATUS_COLORS } from "@/lib/constants";
import { STATUS } from "@/lib/protocol-version";
import { TransactionFeedback, useTransactionFeedback } from "@/components/TransactionFeedback";
import { badge, card, danger, tone } from "./styles";

export function UpdateHistory({ onNewUpdate }: { onNewUpdate?: () => void }) {
  const { fleet } = useFleetSelection();
  const { data: deployments = [], isLoading, error, refetch } = useDeployments();
  const devices = useDevices(), groups = useGroups();
  const [view, setView] = useState<"devices" | "deployments">("deployments");
  // A link to one device's or group's history opens the per-device view.
  useEffect(() => { const q = new URLSearchParams(window.location.search); if (q.get("device") || q.get("group")) setView("devices"); }, []);
  const account = useCurrentAccount();
  const client = useCurrentClient();
  const { mutate: signAndExecute, mutateAsync, isPending } = useFleetTransaction();
  const [deleting, setDeleting] = useState<{ label: string; step: number } | null>(null);
  const [open, setOpen] = useState("");
  const failure = useTransactionFeedback();
  const tab = (active: boolean) => `rounded-md px-3 py-1.5 text-sm font-medium ${active ? "bg-white text-slate-900 shadow-sm" : "text-slate-600 hover:text-slate-900"}`;

  return <section id="update-history" aria-labelledby="update-history-title" className="space-y-3 scroll-mt-6">
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 id="update-history-title" className="text-base font-semibold text-slate-900">Update history</h2>
        <p className="text-sm text-slate-600">Results appear after each device reports back.</p>
      </div>
      <nav aria-label="Update history views" className="inline-flex rounded-lg bg-slate-100 p-1">
        <button aria-pressed={view === "deployments"} onClick={() => setView("deployments")} className={tab(view === "deployments")}>All updates</button>
        <button aria-pressed={view === "devices"} onClick={() => setView("devices")} className={tab(view === "devices")}>By device</button>
      </nav>
    </div>
    {view === "devices" && <div className={`${card} p-4`}>
      {groups.error && <p role="alert">Group membership unavailable: {groups.error.message}</p>}
      <DeviceUpdateHistory deployments={deployments} devices={devices.data ?? []} groups={groups.error ? undefined : groups.data}
        loading={isLoading || devices.isLoading || groups.isLoading} error={error?.message ?? devices.error?.message} />
    </div>}
    {view === "deployments" && <>
      {error && <p role="alert" className="text-sm text-red-600">Failed to load updates: {error.message}</p>}
      <TransactionFeedback feedback={failure.feedback} onDismiss={failure.clear} />
      {deleting && <p role="status" className="text-sm">Deleting {deleting.label}: step {deleting.step}. Approve each step in your wallet. The deposit is returned when the record is removed.</p>}
      <div className={`${card} overflow-hidden`}>
        {isLoading ? <div className="p-8 text-center text-sm text-slate-400">Loading…</div>
          : deployments.length === 0 ? <div className="p-10 text-center">
            <p className="text-sm text-slate-500">No updates yet.</p>
            {onNewUpdate && <button onClick={onNewUpdate} className="mt-2 text-sm font-medium text-blue-700 hover:underline">Send your first update</button>}
          </div>
          : <div className="text-sm" data-testid="update-history">
            <div aria-hidden="true" className={`${ROW} border-b border-slate-200 bg-slate-50 py-2 text-xs font-medium text-slate-500`}>
              <span>Software</span><span className="hidden sm:block">Target</span><span className="hidden md:block">Started</span><span>Result</span><span />
            </div>
            <ul className="divide-y divide-slate-100">
              {deployments.map(d => <DeploymentRow key={d.deploymentId} d={d} devices={devices.data ?? []} groups={groups.data ?? []}
                open={open === d.deploymentId} toggle={() => setOpen(open === d.deploymentId ? "" : d.deploymentId)}
                canDelete={fleet ? fleet.administrator && fleet.id === d.creator : account?.address === d.creator}
                isPending={isPending}
                onControl={(control) => { failure.clear(); signAndExecute(
                  { transaction: buildDeploymentControlTx(d.deploymentId, control, fleet) },
                  { onSuccess: () => refetch(), onError: (err) => failure.report(err, `Changing “${d.componentName} ${d.version}”`) }
                ); }}
                onRecurring={(recurring) => { failure.clear(); signAndExecute(
                  { transaction: buildRecurringWindowTx(d.deploymentId, recurring, fleet) },
                  { onSuccess: () => refetch(), onError: (err) => failure.report(err, `Changing the update window of “${d.componentName} ${d.version}”`) }
                ); }}
                onDelete={async () => {
                  const label = `“${d.componentName} ${d.version}”`;
                  if (!confirm(`Delete the update "${d.componentName} ${d.version}"? Cleanup can take several wallet approvals. This cannot be undone.`)) return;
                  const action = `Deleting ${label}`;
                  failure.clear();
                  const exists = () => client.getObject({ objectId: d.deploymentId }).then(() => true, () => false);
                  try {
                    // Receipt cleanup runs in bounded steps; continue until the record itself is gone.
                    for (let step = 1; step <= 40 && await exists(); step++) {
                      setDeleting({ label, step });
                      await mutateAsync({ transaction: await buildDeleteDeploymentStepTx(client, d.deploymentId, d.schemaVersion, fleet) });
                      await new Promise(resolve => setTimeout(resolve, 1500));
                    }
                    if (await exists()) throw new Error("Deletion is not finished; choose Delete again to continue");
                  } catch (error) { failure.report(error, action); }
                  finally { setDeleting(null); setTimeout(() => refetch(), 3000); }
                }}
              />)}
            </ul>
          </div>}
      </div>
      {deployments.length > 0 && <DeploymentReclaimPanel deployments={deployments} />}
    </>}
  </section>;
}

// Software and result always; target from small tablets, start time from laptops.
const ROW = "grid items-start gap-3 px-4 grid-cols-[minmax(0,1fr)_auto_2rem] sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto_2rem] md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_11rem_8rem_2rem]";

/** One plain result for the whole update, from verified device receipts only. */
function result(d: DeploymentEvent): { label: string; tone: string } {
  if (d.control?.state === 2) return { label: "Cancelled", tone: tone.slate };
  if (!d.receiptsVerified || d.resolvedDeviceIds.length === 0) return { label: d.control?.state === 1 ? "Paused" : "Waiting", tone: d.control?.state === 1 ? tone.amber : tone.slate };
  const statuses = d.resolvedDeviceIds.map(id => d.statuses[id] ?? 0);
  const failed = statuses.filter(s => s === STATUS.failed).length, applied = statuses.filter(s => s === STATUS.applied).length;
  if (failed) return { label: `${failed} failed`, tone: tone.red };
  if (applied === statuses.length) return { label: "Updated", tone: tone.green };
  if (d.control?.state === 1) return { label: "Paused", tone: tone.amber };
  return { label: `${applied} of ${statuses.length} updated`, tone: tone.amber };
}

function DeploymentRow({ d, devices, groups, canDelete, isPending, open, toggle, onDelete, onControl, onRecurring }: {
  d: DeploymentEvent; devices: DeviceObject[]; groups: DeviceGroup[]; canDelete: boolean; isPending: boolean;
  open: boolean; toggle: () => void;
  onDelete: () => void; onControl: (control: DeploymentControl) => void;
  onRecurring: (recurring: { timezone: string; slots: WeeklySlot[] } | null) => void;
}) {
  const r = result(d);
  const groupName = (id: string) => groups.find(group => group.objectId === id)?.name ?? "Unavailable group";
  const deviceName = (id: string) => devices.find(device => device.objectId === id)?.name ?? "Unavailable device";
  const target = [...d.targetGroups.map(id => `Group ${groupName(id)}`), ...d.targetDevices.map(deviceName)];
  const targetLabel = target.length <= 2 ? target.join(", ") || "No targets" : `${target.slice(0, 2).join(", ")} +${target.length - 2} more`;
  const started = new Date(d.timestampMs).toLocaleString();
  return <li>
    <div className={`${ROW} py-3 hover:bg-slate-50`}>
      <div className="min-w-0">
        <p className="font-medium text-slate-900 [overflow-wrap:anywhere]">{d.componentName} <span className="font-normal text-slate-500">{d.version}</span></p>
        <p className="text-xs text-slate-500 sm:hidden [overflow-wrap:anywhere]">{targetLabel}</p>
        <p className="text-xs text-slate-400 md:hidden">{started}</p>
      </div>
      <p className="hidden min-w-0 text-slate-600 sm:block [overflow-wrap:anywhere]">{targetLabel}</p>
      <p className="hidden text-xs text-slate-500 md:block">{started}</p>
      <span><span className={`${badge} ${r.tone}`}>{r.label}</span></span>
      <button aria-expanded={open} aria-label={`Actions for ${d.componentName} ${d.version}`} onClick={toggle}
        className="-my-1 flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900">
        <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="currentColor"><circle cx="3" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="13" cy="8" r="1.5" /></svg>
      </button>
    </div>
    {open && <div className="space-y-4 bg-slate-50/70 px-4 pb-4 pt-2 [overflow-wrap:anywhere]">
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Sent to</p>
          <div className="flex flex-wrap gap-2 text-xs">
            {d.targetGroups.map(id => <a key={id} href={`/updates?group=${encodeURIComponent(id)}`} className="rounded-full bg-blue-50 px-2 py-0.5 text-blue-700 underline">Group {groupName(id)}</a>)}
            {d.targetDevices.map(id => <Link key={id} href={`/devices?device=${encodeURIComponent(id)}`} className="rounded-full bg-purple-50 px-2 py-0.5 text-purple-700 underline">{deviceName(id)}</Link>)}
          </div>
        </div>
        <div className="space-y-1">
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Device results</p>
          <div className="flex flex-wrap gap-2 text-xs">
            {d.receiptsVerified ? d.resolvedDeviceIds.map(id => <span key={id} className={`inline-flex rounded px-2 py-1 ${STATUS_COLORS[d.statuses[id] ?? 0]}`}>{deviceName(id)}: {STATUS_LABELS[d.statuses[id] ?? 0]}</span>)
              : <span className="inline-flex rounded bg-slate-200 px-2 py-1 text-slate-700">No verified device results yet. Results appear after a device reports.</span>}
          </div>
        </div>
        <ControlEditor key={`${d.deploymentId}/${d.control.revision}`} control={d.control} recurring={d.recurring}
          recurringSupported={recurringSupported()} canEdit={canDelete} pending={isPending} onSave={onControl} onRecurring={onRecurring} />
        <div className="text-xs text-slate-500">
          {d.schemaVersion === "2" ? <CatalogDeploymentStorage deploymentId={d.deploymentId} /> : d.recipeBlobId ? <ReleaseRecipeStorage recipeBlobId={d.recipeBlobId} deploymentId={d.deploymentId} /> : <span>No install instructions</span>}
        </div>
        {canDelete && <button disabled={isPending} onClick={onDelete} className={danger}>{d.receiptCleanup ? "Continue deletion" : "Delete this update"}</button>}
    </div>}
  </li>;
}
