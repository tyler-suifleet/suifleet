"use client";

import { deviceCapacityMessage } from "@/lib/customer-entitlements";
import { useCallback, useEffect, useState, useId } from "react";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { useQuery } from "@tanstack/react-query";
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { buildIndexGroupTx, existingInboxes, inboxSupported, LISTING_BATCH, unlistedMembers } from "@/lib/fleet-inbox";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { useDevices } from "@/hooks/useDevices";
import { useGroups } from "@/hooks/useGroups";
import { useDeployments } from "@/hooks/useDeployments";
import { useDesiredStates } from "@/hooks/useDesiredStates";
import { useFleetHealth } from "@/hooks/useFleetHealth";
import { usePendingRows, useUnconfirmedAction } from "@/hooks/usePendingRows";
import { eventIds } from "@/lib/pending-rows";
import { moveType } from "@/lib/deployment-manifest";
import { GroupCreatedBcs } from "@/lib/move-bcs";
import { lastSeenLabel, type DeviceHealth } from "@/lib/telemetry";
import { buildDesiredRevisionTx, desiredConflicts } from "@/lib/desired-state";
import {
  buildRegisterDeviceTx, buildActivateDeviceTx, buildDeregisterDeviceTx,
  buildCreateGroupTx, buildAddDeviceToGroupTx, buildRemoveDeviceFromGroupTx, buildDeleteGroupTx,
  type DeviceGroup, type DeviceObject,
} from "@/lib/sui";
import Link from "next/link";
import { buildDeregisterManagedDeviceTx } from "@/lib/customer-fleets";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { useFleetDataConfig } from "@/hooks/useFleetDataConfig";
import { TelemetrySettings } from "@/components/DeviceHealth";
import { DeviceUpdateHistory } from "@/components/DeviceUpdateHistory";
import { BulkGroupMembership } from "@/components/BulkGroupMembership";
import { AddDevices } from "@/components/AddDevices";
import { DeviceServices } from "@/components/DeviceServices";
import { deviceHref } from "@/lib/device-services";
import { filterDevices, resolveDeviceList, type ListResolution } from "@/lib/group-batch";
import { PageHeader, StatusDot } from "@/components/ui";
import { DeviceClientHelp } from "@/components/DeviceClientHelp";
import type { DeviceRef } from "@/lib/sui";
import { TransactionFeedback, useTransactionFeedback } from "@/components/TransactionFeedback";
import { transactionStage } from "@/lib/tx-feedback";

type Tab = "devices" | "groups";
/** What the address bar selects: the list, one device (?device=ID) or the Add devices flow (?add=1). */
type View = { add: boolean; device: string | null };

const card = "rounded-xl border border-slate-200 bg-white shadow-sm";
const primaryButton = "inline-flex items-center justify-center rounded-lg bg-[#4DA2FF] px-4 py-2 text-sm font-medium text-white hover:bg-[#2e8ed4] disabled:opacity-50";
const secondaryButton = "inline-flex items-center justify-center rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50";
const toolbarLink = "text-xs font-medium text-slate-600 hover:text-slate-900 hover:underline disabled:opacity-40 disabled:no-underline";

/** Static export: the view lives in the query string and survives reloads and the back button. */
function useView() {
  const [view, setView] = useState<View>({ add: false, device: null });
  useEffect(() => {
    const read = () => { const query = new URLSearchParams(window.location.search); setView({ add: query.get("add") === "1", device: query.get("device") }); };
    read(); window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);
  const go = useCallback((next: Partial<View>) => {
    const query = new URLSearchParams();
    if (next.add) query.set("add", "1");
    if (next.device) query.set("device", next.device);
    const search = query.toString();
    window.history.pushState(null, "", `${window.location.pathname}${search ? `?${search}` : ""}`);
    setView({ add: !!next.add, device: next.device ?? null });
    window.scrollTo?.({ top: 0 });
  }, []);
  return { view, go };
}

export default function DevicesPage() {
  const [tab, setTab] = useState<Tab>("devices");
  const { view, go } = useView();
  if (view.add) return (
    <div className="space-y-4 max-w-5xl min-w-0">
      <PageHeader title="Devices" subtitle="Add devices to your fleet" />
      <AddDevices onDone={() => go({})} />
    </div>
  );
  return (
    <div className="space-y-4 max-w-5xl min-w-0">
      <PageHeader title="Devices" subtitle="See every device, its health and software, and organize devices into groups." />
      <nav aria-label="Devices sections" className="flex gap-0 border-b border-slate-200">
        {(["devices", "groups"] as Tab[]).map((t) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => setTab(t)}
            className={`px-4 py-2 text-sm border-b-2 -mb-px transition-colors ${
              tab === t ? "border-[#4DA2FF] text-[#2e6fb0] font-medium" : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            {t === "groups" ? "Device groups" : "Devices"}
          </button>
        ))}
      </nav>
      {tab === "devices" ? <DevicesTab view={view} go={go} /> : <GroupsTab />}
    </div>
  );
}

// ── Devices tab ───────────────────────────────────────────────────────────────

const groupNames = (groups: DeviceGroup[] | undefined, deviceId: string) => groups?.filter(group => group.deviceIds.includes(deviceId)).map(group => group.name);
const softwareSummary = (health?: DeviceHealth) => health?.components.length ? health.components.map(c => `${c.name} ${c.version}`).join(", ") : "Not reported";

function DevicesTab({ view, go }: { view: View; go: (next: Partial<View>) => void }) {
  const client = useCurrentClient();
  const { fleet } = useFleetSelection();
  const dataConfig = useFleetDataConfig();
  const account = useCurrentAccount();
  const { data: devices = [], isLoading, isSuccess, refetch } = useDevices();
  const { mutate: signAndExecute, isPending } = useFleetTransaction();
  const failure = useTransactionFeedback();
  // Keyed by device address: registration knows it before the object ID exists.
  const pending = usePendingRows("devices", isSuccess ? devices.map((d) => d.deviceAddress) : undefined, refetch);
  const adding = pending.blocking.filter((row) => row.kind === "create");
  // A registration not listed yet blocks another: the contract does not reject a second device for the same address.
  const registering = isPending || adding.length > 0;
  const removing = new Set(pending.blocking.filter((row) => row.kind === "delete").map((row) => normalizeSuiAddress(row.id)));
  const removalUnconfirmed = new Set(pending.blocking.filter((row) => row.kind === "delete" && row.unconfirmed).map((row) => normalizeSuiAddress(row.id)));
  const [showModal, setShowModal] = useState(false);
  const groups = useGroups(), deployments = useDeployments();
  // Bulk group membership (SF-171): select by filter, search or a pasted list.
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState<ListResolution | null>(null);
  const [bulk, setBulk] = useState(false);
  const shown = filterDevices(devices, query, groups.data ?? []);
  const toggle = (ids: string[], on: boolean) => setSelected((current) => {
    const next = new Set(current);
    for (const id of ids) if (on) next.add(id); else next.delete(id);
    return next;
  });
  // Selection never includes devices that left the fleet.
  const selectedIds = devices.filter((d) => selected.has(d.objectId)).map((d) => d.objectId);
  const { data: health = {} } = useFleetHealth(devices.filter((d) => (d.ownerCapId || d.managed)).map((d) => d.objectId));
  const open = devices.find((device) => device.objectId === view.device);

  function handleRegister(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const name = fd.get("name") as string, deviceAddress = fd.get("deviceAddress") as string;
    if (registering) return;
    failure.clear();
    const unlisted = [...pending.waiting, ...pending.stale].find((row) => row.kind === "create" && normalizeSuiAddress(row.id) === normalizeSuiAddress(deviceAddress));
    if (unlisted) { alert(`“${unlisted.label}” is already registered with this address but is not listed yet. Refresh the page in a minute before registering it again.`); return; }
    const tx = buildRegisterDeviceTx(
      name,
      deviceAddress,
      fd.get("arch") as string,
      account!.address, fleet,
    );
    // The contract accepts a second device for the same address, so an
    // unconfirmed registration blocks another until it is listed or checked.
    // It is saved before the wallet can submit, so a reload keeps the guard.
    const unconfirmed = { id: deviceAddress, label: name, kind: "create" as const, unconfirmed: true };
    signAndExecute(
      { transaction: tx, onProgress: (phase) => { if (phase === "wallet") pending.add([unconfirmed]); } },
      {
        onSuccess: () => { setShowModal(false); pending.add([{ id: deviceAddress, label: name, kind: "create" }]); },
        onError: (err) => {
          failure.report(err, "Device registration");
          if (transactionStage(err) === "uncertain") { setShowModal(false); pending.add([unconfirmed]); }
          else pending.dismiss(deviceAddress);
        },
      }
    );
  }

  function activate(d: DeviceObject) {
    failure.clear();
    signAndExecute(
      { transaction: buildActivateDeviceTx(d.objectId, account!.address) },
      {
        onSuccess: () => setTimeout(() => refetch(), 3000),
        onError: (err) => failure.report(err, `Activating “${d.name}”`),
      }
    );
  }

  async function remove(d: DeviceObject) {
    if (!confirm(`Remove "${d.name}"? This cannot be undone.`)) return;
    failure.clear();
    let transaction;
    try { transaction = fleet ? await buildDeregisterManagedDeviceTx(client, fleet, d.objectId) : buildDeregisterDeviceTx(d); }
    catch (err) { failure.report(err, `Removing “${d.name}”`); return; }
    const unconfirmed = { id: d.deviceAddress, label: d.name, kind: "delete" as const, unconfirmed: true };
    signAndExecute(
      { transaction, onProgress: (phase) => { if (phase === "wallet") pending.add([unconfirmed]); } },
      {
        onSuccess: () => { pending.add([{ id: d.deviceAddress, label: d.name, kind: "delete" }]); go({}); },
        onError: (err) => {
          failure.report(err, `Removing “${d.name}”`);
          if (transactionStage(err) === "uncertain") pending.add([unconfirmed]);
          else pending.dismiss(d.deviceAddress);
        },
      }
    );
  }

  if (!account) return <p className={`${card} p-6 text-sm text-slate-600`}>Connect your wallet to manage devices.</p>;

  const removalState = (d: DeviceObject) => removing.has(normalizeSuiAddress(d.deviceAddress))
    ? removalUnconfirmed.has(normalizeSuiAddress(d.deviceAddress)) ? (isPending ? "Waiting for the wallet…" : "Removal submitted · not confirmed yet…") : "Removed · updating the list…"
    : undefined;

  if (open) return <>
    <TransactionFeedback feedback={failure.feedback} onDismiss={failure.clear} />
    <DeviceDetail device={open} health={health[open.objectId]} groups={groups.error ? undefined : groups.data} devices={devices}
      deployments={deployments} busy={isPending} removal={removalState(open)}
      onBack={() => go({})} onActivate={() => activate(open)} onRemove={() => void remove(open)} />
  </>;

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1"><TelemetrySettings configured={!!dataConfig} /></div>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <button onClick={() => setShowModal(true)} disabled={registering} className={toolbarLink}>Register by address</button>
          <button onClick={() => go({ add: true })} className={primaryButton}>Add devices</button>
        </div>
      </div>

      {fleet && <p role="status" className="text-sm text-slate-600">{fleet.activeDevices >= fleet.deviceLimit ? deviceCapacityMessage(fleet.activeDevices, fleet.deviceLimit) : `Your plan covers ${fleet.deviceLimit} devices; ${fleet.activeDevices} in use.`} <Link href="/billing" className="underline">Billing</Link></p>}
      {!showModal && <TransactionFeedback feedback={failure.feedback} onDismiss={failure.clear} />}
      {view.device && !isLoading && !open && <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">This device is unavailable in your fleet. Its history may still be visible on Deployments.</p>}
      {pending.stale.map((row) => (
        <p key={row.id} role="status" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-4 py-2">
          {row.unconfirmed ? (row.kind === "create" ? `The registration of “${row.label}” was submitted but never confirmed, and it is not listed.` : `The removal of “${row.label}” was submitted but never confirmed, and it is still listed.`)
            : row.kind === "create" ? `“${row.label}” was registered but is not listed yet.` : `“${row.label}” was removed but is still listed.`} {row.unconfirmed ? "Check your wallet activity and refresh before repeating this action." : "Refresh the page in a minute before repeating this action."}{" "}
          <button className="underline" onClick={() => pending.dismiss(row.id)}>Dismiss</button>
        </p>
      ))}
      <section className={`${card} min-w-0`} aria-label="Device list">
        {devices.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 px-3 py-2 text-sm">
            <input type="search" aria-label="Filter devices" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder="Find by name, serial, platform or group" className="min-w-0 flex-1 basis-56 rounded border border-slate-300 px-2 py-1" />
            <button onClick={() => toggle(shown.map((d) => d.objectId), true)} className={toolbarLink}>Select {shown.length} shown</button>
            <button onClick={() => setSelected(new Set())} disabled={!selectedIds.length} className={toolbarLink}>Clear selection</button>
            <button onClick={() => setPasting(!pasting)} className={toolbarLink}>Paste a list</button>
            <span className="text-xs text-slate-500">{selectedIds.length} selected</span>
            <button onClick={() => setBulk(true)} disabled={!selectedIds.length || !groups.data}
              className="ml-auto rounded border border-[#4DA2FF] px-3 py-1 text-sm text-[#2e6fb0] hover:bg-blue-50 disabled:opacity-40">Change groups…</button>
          </div>
        )}
        {pasting && (
          <form className="space-y-2 border-b border-slate-200 px-3 py-3 text-sm" onSubmit={(e) => {
            e.preventDefault();
            const result = resolveDeviceList(new FormData(e.currentTarget).get("list") as string, devices);
            setPasted(result); toggle(result.matched.map((d) => d.objectId), true);
          }}>
            <textarea name="list" aria-label="Serials or names" rows={4} placeholder="One serial or name per line"
              className="w-full rounded border border-slate-300 px-3 py-2 font-mono text-xs" />
            <button type="submit" className="text-xs font-medium text-[#2e6fb0] hover:underline">Select listed devices</button>
            {pasted && (
              <p role="status" className="text-xs text-slate-600">
                Selected {pasted.matched.length} listed device(s).
                {pasted.unmatched.length > 0 && <> Not found: {pasted.unmatched.join(", ")}.</>}
                {pasted.ambiguous.length > 0 && <> Matches several devices, not selected: {pasted.ambiguous.join(", ")}.</>}
              </p>
            )}
          </form>
        )}
        {isLoading ? (
          <div className="p-8 text-center text-sm text-slate-400">Loading…</div>
        ) : devices.length === 0 && adding.length === 0 ? (
          <div className="p-12 text-center">
            <p className="text-sm text-slate-500">No devices yet.</p>
            <button onClick={() => go({ add: true })} className="mt-2 text-sm font-medium text-[#2e6fb0] hover:underline">Add your first devices</button>
          </div>
        ) : (
          <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200 bg-slate-50">
              <tr className="text-left text-xs text-slate-500">
                <th className="w-8 py-2 pl-3"><input type="checkbox" aria-label="Select all shown"
                  checked={shown.length > 0 && shown.every((d) => selected.has(d.objectId))}
                  onChange={(e) => toggle(shown.map((d) => d.objectId), e.target.checked)} /></th>
                <th className="px-3 py-2 font-medium">Device</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="hidden px-3 py-2 font-medium md:table-cell">Software</th>
                <th className="hidden px-3 py-2 font-medium sm:table-cell">Last seen</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {adding.map((row) => (
                <tr key={row.id} className="bg-blue-50/50" aria-busy="true">
                  <td className="py-2 pl-3" />
                  <td className="px-3 py-2 font-medium text-slate-900">{row.label}</td>
                  <td colSpan={3} className="px-3 py-2 text-xs text-slate-600" role="status">{row.unconfirmed ? (isPending ? "Waiting for the wallet…" : "Submitted · not confirmed yet…") : "Registered · adding to the list…"}</td>
                </tr>
              ))}
              {devices.length > 0 && shown.length === 0 && <tr><td colSpan={5} className="p-6 text-center text-sm text-slate-400">No devices match the filter.</td></tr>}
              {shown.map((d) => {
                const reporting = !!(d.ownerCapId || d.managed), state = removalState(d), names = groupNames(groups.error ? undefined : groups.data, d.objectId);
                return <tr key={d.objectId} className="hover:bg-slate-50" aria-busy={!!state || undefined}>
                  <td className="py-2 pl-3 align-top"><input type="checkbox" className="mt-1" aria-label={`Select ${d.name}`} checked={selected.has(d.objectId)}
                    onChange={(e) => toggle([d.objectId], e.target.checked)} /></td>
                  <td className="min-w-0 px-3 py-2 align-top [overflow-wrap:anywhere]">
                    <a href={`/devices?device=${encodeURIComponent(d.objectId)}`} onClick={event => {
                      if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                      event.preventDefault(); go({ device: d.objectId });
                    }} className="font-medium text-slate-900 hover:text-[#2e6fb0] hover:underline" title={d.chainName !== d.name ? `Registered as ${d.chainName}` : undefined}>{d.name}</a>
                    <p className="mt-0.5 text-xs text-slate-500">{[d.serial && `Serial ${d.serial}`, d.arch, names === undefined ? "Groups unavailable" : names.length ? names.join(", ") : "No group"].filter(Boolean).join(" · ")}</p>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 align-top text-xs">
                    {state ? <span role="status" className="text-slate-600">{state}</span>
                      : reporting ? <StatusPill health={health[d.objectId]} />
                      : <span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-amber-700 ring-1 ring-amber-200" title="Registered before device identities: its reports are rejected until you activate it.">Not activated</span>}
                  </td>
                  <td className="hidden max-w-[16rem] px-3 py-2 align-top text-xs text-slate-600 md:table-cell [overflow-wrap:anywhere]">{reporting ? softwareSummary(health[d.objectId]) : "—"}</td>
                  <td className="hidden whitespace-nowrap px-3 py-2 align-top text-xs text-slate-500 sm:table-cell">{reporting ? lastSeenLabel(health[d.objectId]) : "—"}</td>
                </tr>;
              })}
            </tbody>
          </table>
          </div>
        )}
      </section>

      {bulk && groups.data && (
        <BulkGroupMembership devices={devices} groups={groups.data} selected={selectedIds} fleet={fleet}
          reloadGroups={() => groups.refetch()}
          onClose={() => { setBulk(false); void groups.refetch(); }} />
      )}

      {showModal && (
        <Modal title="Register core device by address" onClose={() => setShowModal(false)}>
          <form onSubmit={handleRegister} className="space-y-4">
            <p className="text-xs text-gray-500">
              Advanced. To add devices without copying addresses, use <button type="button" onClick={() => { setShowModal(false); go({ add: true }); }} className="text-[#2e6fb0] hover:underline">Add devices</button>:
              reserve names and serials, and each device enrolls with its own key.
            </p>
            <DeviceClientHelp variant="address" />
            <FormField label="Device name" name="name" placeholder="rpi-001" required />
            <FormField label="Device SUI address" name="deviceAddress" placeholder="0x…" required />
            <div>
              <label htmlFor="register-arch" className="block text-sm font-medium text-gray-700 mb-1">Architecture</label>
              <select id="register-arch" name="arch" required className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#4DA2FF]">
                <option value="aarch64">aarch64 (ARM 64-bit)</option>
                <option value="armv7">armv7 (ARM 32-bit)</option>
                <option value="x86_64">x86_64</option>
                <option value="x86">x86 (32-bit i686)</option>
                <option value="riscv64">riscv64</option>
              </select>
            </div>
            <TransactionFeedback feedback={failure.feedback} />
            <ModalButtons isPending={registering || !!fleet && fleet.activeDevices >= fleet.deviceLimit} label="Register" onCancel={() => setShowModal(false)} />
          </form>
        </Modal>
      )}
    </>
  );
}

const PILL: Record<DeviceHealth["status"], string> = {
  healthy: "bg-green-50 text-green-700 ring-green-200",
  degraded: "bg-amber-50 text-amber-800 ring-amber-200",
  offline: "bg-red-50 text-red-700 ring-red-200",
  unverified: "bg-red-50 text-red-700 ring-red-200",
  unreported: "bg-slate-50 text-slate-600 ring-slate-200",
  unavailable: "bg-slate-50 text-slate-500 ring-slate-200",
};
const STATUS_LABEL: Record<DeviceHealth["status"], string> = {
  healthy: "Healthy", degraded: "Degraded", offline: "Offline", unverified: "Unverified", unreported: "Unreported", unavailable: "Health unavailable",
};

/** Device health as a pill (same labels as HealthBadge). */
function StatusPill({ health }: { health?: DeviceHealth }) {
  return <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${health ? PILL[health.status] : PILL.unreported}`} title={health?.reasons.join("\n")}>
    <StatusDot health={health} />{health ? STATUS_LABEL[health.status] : "Health not reported"}
  </span>;
}

// ── Device details ────────────────────────────────────────────────────────────

const DETAIL_TABS = [
  { id: "overview", label: "Overview" },
  { id: "updates", label: "Updates" },
  { id: "services", label: "Services" },
  { id: "data", label: "Data" },
  { id: "settings", label: "Settings" },
] as const;
type DetailTab = typeof DETAIL_TABS[number]["id"];

function DeviceDetail({ device: d, health, groups, devices, deployments, busy, removal, onBack, onActivate, onRemove }: {
  device: DeviceObject; health?: DeviceHealth; groups?: DeviceGroup[]; devices: DeviceObject[];
  deployments: ReturnType<typeof useDeployments>; busy: boolean; removal?: string;
  onBack: () => void; onActivate: () => void; onRemove: () => void;
}) {
  const [tab, setTab] = useState<DetailTab>("overview");
  // Links such as /devices?device=ID#services open a section directly.
  useEffect(() => {
    const fromHash = () => { const id = window.location.hash.slice(1); if (DETAIL_TABS.some(t => t.id === id)) setTab(id as DetailTab); };
    fromHash(); window.addEventListener("hashchange", fromHash);
    return () => window.removeEventListener("hashchange", fromHash);
  }, []);
  const reporting = !!(d.ownerCapId || d.managed);
  const names = groupNames(groups, d.objectId);
  return <div className="space-y-4 min-w-0 [overflow-wrap:anywhere]" data-testid="health-details">
    <button onClick={onBack} className="text-sm font-medium text-slate-600 hover:text-slate-900"><span aria-hidden="true">← </span>All devices</button>
    <section className={`${card} p-5`}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-2">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-semibold tracking-tight text-slate-900">{d.name}</h2>
            {removal ? <span role="status" className="text-xs text-slate-600">{removal}</span>
              : reporting ? <StatusPill health={health} />
              : <span className="inline-flex rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700 ring-1 ring-amber-200">Not activated</span>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5" aria-label="Groups">
            {names === undefined ? <span className="text-xs text-slate-500">Groups unavailable</span>
              : names.length === 0 ? <span className="text-xs text-slate-500">No group</span>
              : names.map(name => <span key={name} className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">{name}</span>)}
          </div>
          <p className="text-sm text-slate-500">{reporting ? `Last seen ${lastSeenLabel(health)}` : "Not reporting until activated"} · {d.arch}{d.serial ? ` · Serial ${d.serial}` : ""}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          {!reporting && <button disabled={busy} onClick={onActivate} className={primaryButton}>Activate</button>}
          <Link href="/updates" className={reporting ? primaryButton : secondaryButton}>Deploy software</Link>
        </div>
      </div>
    </section>

    <div role="tablist" aria-label="Device sections" className="flex overflow-x-auto border-b border-slate-200">
      {DETAIL_TABS.map(t => <button key={t.id} role="tab" aria-selected={tab === t.id} aria-controls={`device-${t.id}`} onClick={() => setTab(t.id)}
        className={`shrink-0 whitespace-nowrap border-b-2 px-2.5 py-2 text-sm transition-colors sm:px-3 ${tab === t.id ? "border-[#4DA2FF] font-medium text-[#2e6fb0]" : "border-transparent text-slate-500 hover:text-slate-800"}`}>{t.label}</button>)}
    </div>

    <div id={`device-${tab}`} role="tabpanel" aria-label={DETAIL_TABS.find(t => t.id === tab)!.label} className="space-y-4">
      {tab === "overview" && <Overview device={d} health={health} reporting={reporting} />}
      {tab === "updates" && <section className={`${card} space-y-3 p-5`}>
        <h3 className="text-sm font-semibold text-slate-900">Update history</h3>
        <DeviceUpdateHistory deviceId={d.objectId} devices={devices} groups={groups}
          deployments={deployments.data ?? []} loading={deployments.isLoading} error={deployments.error?.message} />
        <Link href={`/updates?device=${encodeURIComponent(d.objectId)}`} className="inline-block text-sm font-medium text-[#2e6fb0] hover:underline">View all updates for {d.name}</Link>
      </section>}
      {tab === "services" && <DeviceServices device={d.objectId} health={health} />}
      {tab === "data" && <section className={`${card} p-5`}>
        <h3 className="text-sm font-semibold text-slate-900">Logs and diagnostics</h3>
        <p className="mt-2 text-sm text-slate-600">Logs, diagnostics, crash reports and files this device uploaded. They are encrypted; opening one checks the device’s signature and decrypts it in your browser.</p>
        <Link href={deviceHref("/data/", d.objectId)} className={`${secondaryButton} mt-4`}>Logs and diagnostics</Link>
      </section>}
      {tab === "settings" && <>
        <section className={`${card} p-5`}>
          <h3 className="text-sm font-semibold text-slate-900">Groups</h3>
          <p className="mt-2 text-sm text-slate-600">To change this device’s groups, select it in the device list and choose Change groups, or manage a group under Device groups.</p>
        </section>
        <section className="rounded-xl border border-red-200 bg-white p-5 shadow-sm">
          <h3 className="text-sm font-semibold text-red-800">Remove device</h3>
          <p className="mt-2 text-sm text-slate-600">The device stops receiving updates from this fleet and is no longer listed. This cannot be undone; to use it again, add it again.</p>
          <button disabled={busy || !!removal} onClick={onRemove} className="mt-4 inline-flex items-center rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">Remove device</button>
        </section>
        <details className={`${card} p-5 text-sm`}>
          <summary className="cursor-pointer font-medium text-slate-700">Details for support</summary>
          <dl className="mt-3 grid gap-x-4 gap-y-2 sm:grid-cols-[max-content_minmax(0,1fr)]">
            <dt className="text-slate-500">Registered name</dt><dd>{d.chainName || d.name}</dd>
            <dt className="text-slate-500">Device ID</dt><dd className="break-all font-mono text-xs">{d.objectId}</dd>
            <dt className="text-slate-500">Device address</dt><dd className="break-all font-mono text-xs">{d.deviceAddress}</dd>
          </dl>
        </details>
      </>}
    </div>
  </div>;
}

function Overview({ device: d, health, reporting }: { device: DeviceObject; health?: DeviceHealth; reporting: boolean }) {
  return <>
    {!reporting && <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">This device was registered before device identities. Its reports are rejected until you activate it.</p>}
    {health && health.reasons.length > 0 && <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
      <h3 className="font-semibold">Needs attention</h3>
      <ul className="mt-1 list-disc pl-5">{health.reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul>
    </section>}
    <section className={`${card} p-5`}>
      <h3 className="text-sm font-semibold text-slate-900">Installed software</h3>
      {!reporting ? <p className="mt-2 text-sm text-slate-500">Not reported.</p>
        : !health ? <p className="mt-2 text-sm text-slate-500">Loading health…</p>
        : health.components.length === 0 ? <p className="mt-2 text-sm text-slate-500">No installed software reported yet.</p>
        : <ul className="mt-2 divide-y divide-slate-100 text-sm">{health.components.map(c => <li key={c.name} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
            <span><span className="font-medium text-slate-900">{c.name}</span> <span className="text-slate-600">{c.version}</span></span>
            <span className="text-xs text-slate-500">{[c.installed ? "Installed" : "Not confirmed", c.supervised ? `Running state: ${c.phase ?? "not started"}` : "Runs once", c.restarts !== undefined && c.restarts !== null ? `${c.restarts} restarts` : undefined, c.last_exit ? `last exit ${c.last_exit}` : undefined].filter(Boolean).join(" · ")}</span>
          </li>)}</ul>}
      {health?.lastSeenMs !== undefined && <p className="mt-3 text-xs text-slate-500">Last report {new Date(health.lastSeenMs).toLocaleString()}{health.daemonVersion ? `, device client ${health.daemonVersion}` : ""}. Reports are checked against the registered device identity.</p>}
    </section>
    <DeviceGasNotice address={d.deviceAddress} />
  </>;
}

// ── Groups tab ────────────────────────────────────────────────────────────────

function GroupsTab() {
  const { fleet } = useFleetSelection();
  const account = useCurrentAccount();
  const client = useCurrentClient();
  const { data: groups = [], isLoading, isSuccess, refetch } = useGroups();
  const { data: devices = [] } = useDevices();
  const { mutate: signAndExecute, isPending } = useFleetTransaction();
  const pending = usePendingRows("groups", isSuccess ? groups.map((g) => g.objectId) : undefined, refetch);
  const failure = useTransactionFeedback();
  // A group creation with an unknown outcome has no ID to watch; creating
  // another could duplicate it, so wait for the customer to check first.
  // Saved before the wallet can submit, so reloads and tab switches keep it.
  const creation = useUnconfirmedAction("group-create");
  const creationUnconfirmed = !!creation.row && !isPending;
  const dismissFailure = failure.clear;
  const deleting = new Set(pending.blocking.filter((row) => row.kind === "delete").map((row) => row.id));
  const creating = pending.waiting.some((row) => row.kind === "create");
  const [showCreate, setShowCreate] = useState(false);
  const [managingGroup, setManagingGroup] = useState<string | null>(null);
  const { data: desired = {}, refetch: refetchDesired } = useDesiredStates(groups.map((g) => g.objectId));
  const { data: deployments = [] } = useDeployments();
  const conflicts = desiredConflicts(groups, desired);
  const managedGroup = groups.find((g) => g.objectId === managingGroup);
  // Operated members whose inbox does not list the managed group yet: the
  // index migration lists them in batches until none remain.
  const operatedMembers = managedGroup ? devices.filter((d) => d.ownerCapId && managedGroup.deviceIds.includes(d.objectId))
    .map((d) => ({ deviceId: d.objectId, ownerCapId: d.ownerCapId! })) : [];
  const { data: unlisted = [], refetch: refetchUnlisted } = useQuery({
    queryKey: ["unlisted-members", managedGroup?.objectId, operatedMembers.map((m) => m.deviceId)],
    queryFn: () => unlistedMembers(client, managedGroup!.objectId, operatedMembers),
    enabled: inboxSupported() && !!managedGroup && operatedMembers.length > 0,
  });
  const label = (deploymentId: string) => {
    const deployment = deployments.find((d) => d.deploymentId === deploymentId);
    return deployment ? `v${deployment.version}` : `${deploymentId.slice(0, 10)}… (deleted or not yours)`;
  };

  function handleStopDesiring(groupId: string, component: string) {
    if (!confirm(`Stop desiring "${component}" in this group? Devices retire it from management; it is not uninstalled.`)) return;
    signAndExecute(
      { transaction: buildDesiredRevisionTx([groupId], undefined, [component], fleet) },
      {
        onSuccess: () => { setTimeout(() => refetchDesired(), 3000); },
        onError: (err) => failure.report(err, `Stopping “${component}”`),
      }
    );
  }

  function handleCreateGroup(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const name = fd.get("name") as string;
    if (creation.row) return;
    signAndExecute(
      { transaction: buildCreateGroupTx(name, fd.get("description") as string, fleet), onProgress: (phase) => { if (phase === "wallet") creation.mark(name); } },
      {
        onSuccess: (result) => {
          creation.clear();
          setShowCreate(false);
          const ids = eventIds(result.events, moveType("device_group::GroupCreated"), (bytes) => GroupCreatedBcs.parse(bytes).group_id);
          if (ids.length) pending.add(ids.map((id) => ({ id, label: name, kind: "create" as const })));
          else void refetch();
        },
        onError: (err) => {
          failure.report(err, "Group creation");
          if (transactionStage(err) === "uncertain") { setShowCreate(false); creation.mark(name); }
          else creation.clear();
        },
      }
    );
  }

  /** Whether each device's inbox exists, when this deployment has inboxes. */
  async function inboxes(deviceIds: string[]) {
    return !fleet && inboxSupported() ? await existingInboxes(client, deviceIds) : undefined;
  }

  async function handleAddDevice(groupId: string, device: DeviceRef) {
    let known;
    failure.clear();
    try { known = await inboxes([device.objectId]); } catch (err) { failure.report(err, "Adding the device to the group"); return; }
    signAndExecute(
      { transaction: buildAddDeviceToGroupTx(groupId, device, known?.has(device.objectId), fleet) },
      {
        onSuccess: () => { setTimeout(() => refetch(), 3000); },
        onError: (err) => failure.report(err, "Adding the device to the group"),
      }
    );
  }

  async function handleRemoveDevice(groupId: string, deviceId: string) {
    let known;
    failure.clear();
    try { known = await inboxes([deviceId]); } catch (err) { failure.report(err, "Removing the device from the group"); return; }
    signAndExecute(
      { transaction: buildRemoveDeviceFromGroupTx(groupId, deviceId, known?.has(deviceId), fleet) },
      {
        onSuccess: () => { setTimeout(() => refetch(), 3000); },
        onError: (err) => failure.report(err, "Removing the device from the group"),
      }
    );
  }

  /**
   * One batch of the member-index migration: moves unindexed members into
   * the index and lists the group in operated members' inboxes that do not
   * list it yet (read fresh, so repeated batches progress over every member).
   */
  async function handleIndex(groupId: string, unindexed: number) {
    let pending;
    failure.clear();
    try { pending = await unlistedMembers(client, groupId, operatedMembers); } catch (err) { failure.report(err, "Listing group members"); return; }
    if (unindexed === 0 && pending.length === 0) { void refetchUnlisted(); return; }
    signAndExecute(
      { transaction: buildIndexGroupTx(groupId, pending.slice(0, LISTING_BATCH), unindexed > 0) },
      {
        onSuccess: () => { setTimeout(() => { void refetch(); void refetchUnlisted(); }, 3000); },
        onError: (err) => failure.report(err, "Listing group members"),
      }
    );
  }

  if (!account) return <p className="text-sm text-gray-500">Connect your wallet.</p>;

  return (
    <>
      <div className="flex justify-end">
        <button onClick={() => { dismissFailure(); setShowCreate(true); }} disabled={isPending || creating || !!creation.row} className="bg-[#4DA2FF] hover:bg-[#2e8ed4] text-white text-sm px-4 py-2 rounded disabled:opacity-50">
          {creating ? "Adding group…" : "Create group"}
        </button>
      </div>
      {pending.stale.map((row) => (
        <p key={row.id} role="status" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-4 py-2">
          {row.unconfirmed ? `Deleting group “${row.label}” was submitted but never confirmed, and it is still listed. Check your wallet activity and refresh before repeating this action.`
            : <>{row.kind === "create" ? `Group “${row.label}” was created but is not listed yet.` : `Group “${row.label}” was deleted but is still listed.`} Refresh the page in a minute before repeating this action.</>}{" "}
          <button className="underline" onClick={() => pending.dismiss(row.id)}>Dismiss</button>
        </p>
      ))}
      {!showCreate && !managedGroup && <TransactionFeedback feedback={failure.feedback} onDismiss={dismissFailure} />}
      {creationUnconfirmed && <p role="status" className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-4 py-2">
        Creating group “{creation.row!.label}” was submitted but never confirmed. Creating another group is paused so it is not created twice: check your wallet activity and refresh the list first.{" "}
        <button className="underline" onClick={() => { creation.clear(); failure.clear(); }}>I checked: it is not listed, allow creating a group</button>
      </p>}

      {conflicts.length > 0 && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded px-4 py-3 space-y-1">
          <p className="font-medium">Groups disagree on desired components. Affected devices keep what they have installed until the groups agree:</p>
          {conflicts.map((c) => (
            <p key={`${c.deviceId}-${c.component}`} className="text-xs">
              {devices.find((d) => d.objectId === c.deviceId)?.name ?? c.deviceId.slice(0, 14) + "…"}: {c.component} —{" "}
              {Object.entries(c.choices).map(([group, deployment]) =>
                `${groups.find((g) => g.objectId === group)?.name ?? group.slice(0, 10)} wants ${label(deployment)}`).join("; ")}
            </p>
          ))}
        </div>
      )}

      <div className="rounded-xl border border-slate-200 bg-white shadow-sm overflow-x-auto">
        {isLoading ? (
          <div className="p-8 text-center text-sm text-gray-400">Loading…</div>
        ) : groups.length === 0 && !creating ? (
          <div className="p-12 text-center">
            <p className="text-sm text-gray-500">No device groups yet.</p>
            <button onClick={() => setShowCreate(true)} disabled={!!creation.row} className="mt-2 text-xs text-[#4DA2FF] hover:underline disabled:opacity-50">Create your first group</button>
          </div>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs text-gray-500 bg-gray-50">
                {["Group name", "Description", "Devices", "Desired state", "Actions"].map((h) => (
                  <th key={h} className={`py-2 px-4 font-medium ${h === "Description" || h === "Desired state" ? "hidden sm:table-cell" : ""}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {pending.waiting.filter((row) => row.kind === "create").map((row) => (
                <tr key={row.id} className="bg-blue-50/50" aria-busy="true">
                  <td className="py-3 px-4 font-medium">{row.label}</td>
                  <td colSpan={4} className="py-3 pr-4 text-xs text-gray-600" role="status">Created · adding to the list…</td>
                </tr>
              ))}
              {groups.map((g) => (
                <tr key={g.objectId} className="hover:bg-gray-50" aria-busy={deleting.has(g.objectId) || undefined}>
                  <td className="py-3 px-4 font-medium">{g.name}</td>
                  <td className="hidden py-3 pr-4 text-gray-500 text-xs sm:table-cell">{g.description || "—"}</td>
                  <td className="py-3 pr-4 text-gray-500">{g.deviceIds.length}</td>
                  <td className="hidden py-3 pr-4 text-gray-500 text-xs sm:table-cell">
                    {desired[g.objectId]
                      ? `revision ${desired[g.objectId].revision} · ${Object.keys(desired[g.objectId].components).length} component(s)`
                      : "—"}
                  </td>
                  <td className="py-3 flex items-center gap-3">
                    {deleting.has(g.objectId) ? <span role="status" className="text-xs text-gray-600">{pending.blocking.some((row) => row.id === g.objectId && row.unconfirmed) ? (isPending ? "Waiting for the wallet…" : "Deletion submitted · not confirmed yet…") : "Deleted · removing from the list…"}</span> : <>
                    <button onClick={() => setManagingGroup(g.objectId)} className="text-xs text-[#4DA2FF] hover:underline">
                      Manage
                    </button>
                    <button
                      disabled={isPending}
                      onClick={() => {
                        if (!confirm(`Delete group "${g.name}"? This cannot be undone.`)) return;
                        const unconfirmed = { id: g.objectId, label: g.name, kind: "delete" as const, unconfirmed: true };
                        signAndExecute(
                          { transaction: buildDeleteGroupTx(g.objectId, fleet), onProgress: (phase) => { if (phase === "wallet") pending.add([unconfirmed]); } },
                          {
                            onSuccess: () => pending.add([{ id: g.objectId, label: g.name, kind: "delete" }]),
                            onError: (err) => {
                              failure.report(err, `Deleting group “${g.name}”`);
                              if (transactionStage(err) === "uncertain") pending.add([unconfirmed]);
                              else pending.dismiss(g.objectId);
                            },
                          }
                        );
                      }}
                      className="text-xs text-red-500 hover:text-red-700 disabled:opacity-40"
                    >
                      Delete
                    </button>
                    </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {showCreate && (
        <Modal title="Create device group" onClose={() => setShowCreate(false)}>
          <form onSubmit={handleCreateGroup} className="space-y-4">
            <FormField label="Group name" name="name" placeholder="production-pi4s" required />
            <FormField label="Description" name="description" placeholder="Optional" />
            <TransactionFeedback feedback={failure.feedback} />
            <ModalButtons isPending={isPending} label="Create" onCancel={() => setShowCreate(false)} />
          </form>
        </Modal>
      )}

      {managedGroup && (
        <Modal title={`Manage — ${managedGroup.name}`} onClose={() => setManagingGroup(null)}>
          <div className="space-y-4">
            <TransactionFeedback feedback={failure.feedback} onDismiss={dismissFailure} />
            <div>
              <p className="text-xs font-medium text-gray-500 uppercase mb-2">
                Desired state{desired[managedGroup.objectId] ? ` (revision ${desired[managedGroup.objectId].revision})` : ""}
              </p>
              {!desired[managedGroup.objectId] || Object.keys(desired[managedGroup.objectId].components).length === 0 ? (
                <p className="text-sm text-gray-400">None. Deploy firmware with &ldquo;desired version&rdquo; selected to set one.</p>
              ) : (
                <div className="space-y-1">
                  {Object.entries(desired[managedGroup.objectId].components).map(([component, deployment]) => (
                    <div key={component} className="flex items-center justify-between py-1.5 px-3 bg-gray-50 rounded text-sm">
                      <span>{component} <span className="text-xs text-gray-500">{label(deployment)}</span></span>
                      <button
                        disabled={isPending}
                        onClick={() => handleStopDesiring(managedGroup.objectId, component)}
                        className="text-xs text-red-500 hover:text-red-700 disabled:opacity-40"
                      >
                        Stop desiring
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {!fleet && inboxSupported() && (managedGroup.unindexed > 0 || unlisted.length > 0) && (
              <div className="text-sm bg-gray-50 border border-gray-200 rounded px-3 py-2 space-y-1">
                {managedGroup.unindexed > 0 && (
                  <p>{managedGroup.unindexed} member(s) are not yet in the group&apos;s member index. Indexing removes the
                    group&apos;s size limit and lets devices find it without event history, but older daemons and tools
                    then no longer see indexed members.</p>
                )}
                {unlisted.length > 0 && (
                  <p>{unlisted.length} device(s) you operate do not list this group in their inbox yet, so they need event
                    history to find it. Each batch lists up to {LISTING_BATCH}.</p>
                )}
                <button disabled={isPending} onClick={() => void handleIndex(managedGroup.objectId, managedGroup.unindexed)}
                  className="text-xs text-[#4DA2FF] hover:underline disabled:opacity-40">
                  {managedGroup.unindexed > 0 ? "Index members" : "List group in inboxes"}
                </button>
              </div>
            )}

            <div>
              <p className="text-xs font-medium text-gray-500 uppercase mb-2">Members</p>
              {managedGroup.deviceIds.length === 0 ? (
                <p className="text-sm text-gray-400">No devices in this group.</p>
              ) : (
                <div className="space-y-1">
                  {managedGroup.deviceIds.map((id) => {
                    const dev = devices.find((d) => d.objectId === id);
                    return (
                      <div key={id} className="flex items-center justify-between py-1.5 px-3 bg-gray-50 rounded text-sm">
                        <span>{dev?.name ?? id.slice(0, 14) + "…"}</span>
                        <button
                          disabled={isPending}
                          onClick={() => handleRemoveDevice(managedGroup.objectId, id)}
                          className="text-xs text-red-500 hover:text-red-700 disabled:opacity-40"
                        >
                          Remove
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <p className="text-xs font-medium text-gray-500 uppercase mb-2">Add device</p>
              <p className="text-xs text-gray-500 mb-2">To change many devices at once, select them on the Devices tab and choose Change groups.</p>
              {devices.filter((d) => !managedGroup.deviceIds.includes(d.objectId)).length === 0 ? (
                <p className="text-sm text-gray-400">All devices are already in this group.</p>
              ) : (
                <div className="space-y-1">
                  {devices
                    .filter((d) => !managedGroup.deviceIds.includes(d.objectId))
                    .map((d) => (
                      <div key={d.objectId} className="flex items-center justify-between py-1.5 px-3 border border-gray-200 rounded text-sm">
                        <span>{d.name} <span className="text-xs text-gray-400">{d.arch}</span></span>
                        <button
                          disabled={isPending}
                          onClick={() => handleAddDevice(managedGroup.objectId, d)}
                          className="text-xs text-[#4DA2FF] hover:underline disabled:opacity-40"
                        >
                          Add
                        </button>
                      </div>
                    ))}
                </div>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

// ── Shared UI helpers ─────────────────────────────────────────────────────────

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-white rounded-lg shadow-xl w-full max-w-md p-6" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-semibold">{title}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-xl leading-none">&times;</button>
        </div>
        {children}
      </div>
    </div>
  );
}

function FormField({ label, name, placeholder, required }: { label: string; name: string; placeholder?: string; required?: boolean }) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-gray-700 mb-1">{label}</label>
      <input id={id} name={name} placeholder={placeholder} required={required}
        className="w-full border border-gray-300 rounded px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#4DA2FF]" />
    </div>
  );
}

function ModalButtons({ isPending, label, onCancel }: { isPending: boolean; label: string; onCancel: () => void }) {
  return (
    <div className="flex gap-2 pt-2">
      <button type="submit" disabled={isPending} className="bg-[#4DA2FF] hover:bg-[#2e8ed4] text-white px-4 py-2 rounded text-sm disabled:opacity-50">
        {isPending ? `${label}…` : label}
      </button>
      <button type="button" onClick={onCancel} className="px-4 py-2 text-sm text-gray-600 hover:text-gray-900">Cancel</button>
    </div>
  );
}

/** A device pays its own report gas; with too little SUI it silently stops reporting. */
const LOW_DEVICE_GAS_MIST = BigInt(5_000_000);
function DeviceGasNotice({ address }: { address: string }) {
  const client = useCurrentClient();
  const balance = useQuery({ queryKey: ["device-gas", address], refetchInterval: 60_000,
    queryFn: async () => BigInt((await client.getBalance({ owner: address })).balance.balance) });
  if (balance.data === undefined || balance.data >= LOW_DEVICE_GAS_MIST) return null;
  return <p role="alert" className="text-sm text-amber-800">This device is almost out of funds for sending its reports and update results ({(Number(balance.data) / 1e9).toFixed(4)} SUI left).
    Add funds for it in <Link href="/billing/#funds" className="underline">Billing → Funds</Link>.</p>;
}
