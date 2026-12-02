"use client";

import { useFleetSelection } from "@/hooks/useFleetSelection";

import { useState } from "react";
import { buildDeploymentControlTx, buildRecurringWindowTx, recurringSupported, type DeploymentControl } from "@/lib/deployment-control";
import type { WeeklySlot } from "@/lib/recurring-window";
import { ControlEditor } from "@/components/DeploymentControlEditor";
import { useDevices } from "@/hooks/useDevices";
import { useGroups } from "@/hooks/useGroups";
import { DeviceUpdateHistory } from "@/components/DeviceUpdateHistory";
import { DeploymentReclaimPanel } from "@/components/StorageReclaim";
import type { DeviceObject, DeviceGroup } from "@/lib/sui";
import { useDeployments } from "@/hooks/useDeployments";
import { ReleaseRecipeStorage, CatalogDeploymentStorage } from '@/components/ReleaseStorageStatus';
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { buildDeleteDeploymentStepTx } from "@/lib/sui";
import { STATUS_LABELS, STATUS_COLORS } from "@/lib/constants";
import { PageHeader } from "@/components/ui";
import Link from "next/link";
import { TransactionFeedback, useTransactionFeedback } from "@/components/TransactionFeedback";

export default function DeploymentsPage() {
  const { fleet } = useFleetSelection();
  const { data: deployments = [], isLoading, error, refetch } = useDeployments();
  const devices = useDevices(), groups = useGroups();
  const [view, setView] = useState<"devices" | "deployments">("devices");
  const account = useCurrentAccount();
  const client = useCurrentClient();
  const { mutate: signAndExecute, mutateAsync, isPending } = useFleetTransaction();
  const [deleting, setDeleting] = useState<{ label: string; step: number } | null>(null);
  const failure = useTransactionFeedback();

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex items-center justify-between">
        <PageHeader title="Deployments" subtitle="Device update history, outcomes and deployment controls" />
        <Link href="/rollouts" className="text-sm text-blue-600">Staged rollouts</Link>
        <Link
          href="/firmware"
          className="bg-[#4DA2FF] hover:bg-[#2e8ed4] text-white text-sm px-4 py-2 rounded"
        >
          Deploy component
        </Link>
      </div>

      <nav aria-label="Deployment views" className="flex gap-2">
        <button aria-pressed={view === "devices"} onClick={() => setView("devices")} className="rounded border px-3 py-2 text-sm">By device</button>
        <button aria-pressed={view === "deployments"} onClick={() => setView("deployments")} className="rounded border px-3 py-2 text-sm">All deployments</button>
      </nav>
      {view === "devices" && <>
        {groups.error && <p role="alert">Group membership unavailable: {groups.error.message}</p>}
        <DeviceUpdateHistory deployments={deployments} devices={devices.data ?? []} groups={groups.error ? undefined : groups.data}
          loading={isLoading || devices.isLoading || groups.isLoading} error={error?.message ?? devices.error?.message} />
      </>}
      {view === "deployments" && <>
      {deployments.length > 0 && <DeploymentReclaimPanel deployments={deployments} />}
      {error && <p role="alert" className="text-sm text-red-600">Failed to load deployments: {error.message}</p>}
      <TransactionFeedback feedback={failure.feedback} onDismiss={failure.clear} />
      {deleting && <p role="status" className="text-sm">Deleting {deleting.label}: step {deleting.step}. Approve each step in your wallet; finished receipts are cleaned up before the record is removed and its deposit returned.</p>}
      <div className="bg-white border border-gray-200 rounded">
        {isLoading ? (
          <div className="p-8 text-center text-sm text-gray-400">Loading…</div>
        ) : deployments.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm text-gray-500">No deployments found.</p>
            <Link href="/firmware" className="mt-2 inline-block text-xs text-[#4DA2FF] hover:underline">
              Create your first deployment
            </Link>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs text-gray-500 bg-gray-50">
                <Th>Component</Th>
                <Th>Version</Th>
                <Th>Targets</Th>
                <Th>Created</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {deployments.map((d) => (
                <DeploymentRow
                  key={d.deploymentId}
                  d={d}
                  devices={devices.data ?? []}
                  groups={groups.data ?? []}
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
                    if (!confirm(`Delete deployment "${d.componentName} ${d.version}"? Cleanup can take several wallet approvals. This cannot be undone.`)) return;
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
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
      </>}
    </div>
  );
}

function DeploymentRow({
  d,
  devices,
  groups,
  canDelete,
  isPending,
  onDelete,
  onControl,
  onRecurring,
}: {
  d: ReturnType<typeof useDeployments>["data"] extends (infer T)[] | undefined ? T : never;
  devices: DeviceObject[];
  groups: DeviceGroup[];
  canDelete: boolean;
  isPending: boolean;
  onDelete: () => void;
  onControl: (control: DeploymentControl) => void;
  onRecurring: (recurring: { timezone: string; slots: WeeklySlot[] } | null) => void;
}) {
  return (
    <>
      <tr className="hover:bg-gray-50 align-top">
        <td className="py-3 px-4 font-medium">{d.componentName}</td>
        <td className="py-3 pr-4 text-gray-500">{d.version}</td>
        <td className="py-3 pr-4">
          <div className="space-y-1">
            {d.targetGroups.map((id) => (
              <div key={id} className="flex items-center gap-2">
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-blue-100 text-blue-700">group</span>
                <a href={`/deployments?group=${encodeURIComponent(id)}`} className="text-xs text-blue-700 underline">{groups.find(group => group.objectId === id)?.name ?? "Unavailable group"}</a>
              </div>
            ))}
            {d.targetDevices.map((id) => (
              <div key={id} className="flex items-center gap-2">
                <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-purple-100 text-purple-700">device</span>
                <Link href={`/devices?device=${encodeURIComponent(id)}`} className="text-xs text-blue-700 underline">{devices.find(device => device.objectId === id)?.name ?? "Unavailable device"}</Link>
              </div>
            ))}
          </div>
        </td>
        <td className="py-3 pr-4 text-xs text-gray-400">
          {new Date(d.timestampMs).toLocaleString()}
        </td>
        <td className="py-3">
          {canDelete && (
            <button
              disabled={isPending}
              onClick={onDelete}
              className="text-xs text-red-500 hover:text-red-700 disabled:opacity-40"
            >
              {d.receiptCleanup ? "Continue deletion" : "Delete"}
            </button>
          )}
        </td>
      </tr>
      <tr className="bg-gray-50 border-b border-gray-200">
        <td colSpan={5} className="px-4 pb-3">
          <ControlEditor key={`${d.deploymentId}/${d.control.revision}`} control={d.control} recurring={d.recurring}
            recurringSupported={recurringSupported()} canEdit={canDelete} pending={isPending} onSave={onControl} onRecurring={onRecurring} />
          <div className="text-xs text-gray-400 space-x-4">
            {d.receiptsVerified ? d.resolvedDeviceIds.map((id) => (
              <span key={id} className={`inline-flex px-2 py-1 rounded ${STATUS_COLORS[d.statuses[id] ?? 0]}`} title={id}>
                {devices.find(device => device.objectId === id)?.name ?? "Unavailable device"}: {STATUS_LABELS[d.statuses[id] ?? 0]}
              </span>
            )) : (
              <span
                className="inline-flex px-2 py-1 rounded bg-gray-200 text-gray-700"
                title="No receipts from the current contracts. Older contract versions let any address write legacy statuses, or accepted reports from since-revoked device keys, so none are shown. A device report through the current contracts discards them and adds a verified receipt; redeploy if you need one now."
              >
                Unverified: no signed device receipts yet
              </span>
            )}
            {d.recipeBlobId && <span>Recipe: <span className="font-mono text-gray-500">{d.recipeBlobId}</span></span>}
            {d.schemaVersion === "2" ? <CatalogDeploymentStorage deploymentId={d.deploymentId} /> : d.recipeBlobId ? <ReleaseRecipeStorage recipeBlobId={d.recipeBlobId} deploymentId={d.deploymentId} /> : <span>No recipe blob</span>}
            {d.artifactSha256 && <span>SHA256: <span className="font-mono text-gray-500">{d.artifactSha256.slice(0, 16)}…</span></span>}
          </div>
          <details className="mt-2 text-xs text-gray-500"><summary className="cursor-pointer text-blue-700">Technical details</summary><p>Update ID: <span className="font-mono break-all">{d.deploymentId}</span></p></details>
        </td>
      </tr>
    </>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="py-2 px-4 font-medium">{children}</th>;
}
