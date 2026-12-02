"use client";
// The single "New update" flow: 1 Software, 2 Devices, 3 How to roll out,
// 4 Review. "All now" sends one library deployment (the former Deploy software
// page); "Gradually" creates a staged rollout (the former Rollouts page). The
// existing transaction builders and the unconfirmed-deploy guard are reused.
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { useGroups } from "@/hooks/useGroups";
import { useDevices } from "@/hooks/useDevices";
import { useUnconfirmedAction } from "@/hooks/usePendingRows";
import { fetchCatalogs, discoverVersions, fetchVersion, buildCatalogDeploymentTx, type ComponentVersion } from "@/lib/catalog";
import { libraryRecipe, policyInput } from "@/lib/rollout-form";
import type { RolloutInput } from "@/lib/rollout";
import { transactionStage } from "@/lib/tx-feedback";
import { ReleaseRecipeStorage } from "@/components/ReleaseStorageStatus";
import { DeploymentProgress, type DeploymentPhase } from "@/components/DeploymentProgress";
import { TransactionFeedback, useTransactionFeedback } from "@/components/TransactionFeedback";
import { RolloutBuilder } from "@/components/RolloutBuilder";
import { DirectUpload } from "./DirectUpload";
import type { RolloutActions } from "./useRolloutActions";
import { card, field, primary, secondary } from "./styles";

type Mode = "now" | "gradual";
const plural = (n: number, word: string, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** Splits devices, in order, into at most `count` nearly equal batches. */
export function splitBatches(members: string[], count: number): string[][] {
  const n = Math.max(1, Math.min(Math.floor(count) || 1, members.length));
  const size = Math.ceil(members.length / n);
  return Array.from({ length: n }, (_, i) => members.slice(i * size, (i + 1) * size)).filter(b => b.length);
}

export function NewUpdate({ actions, initialVersionId }: { actions: RolloutActions; initialVersionId?: string }) {
  const account = useCurrentAccount();
  const client = useCurrentClient();
  const { fleet } = useFleetSelection();
  const { data: groups = [] } = useGroups();
  const { data: devices = [] } = useDevices();
  const { mutateAsync: signAndExecute, isPending: txPending } = useFleetTransaction();
  const failure = useTransactionFeedback();
  // An unconfirmed deployment stays guarded until the customer has checked it (shared with the direct upload).
  const deployIntent = useUnconfirmedAction("deploy");
  const deploymentInFlight = useRef(false);

  const [source, setSource] = useState<"library" | "file">("library");
  const library = useQuery({ queryKey: ["rollout-library", account?.address], enabled: !!account,
    queryFn: async () => (await Promise.all((await fetchCatalogs(client, account!.address)).map(c => discoverVersions(client, c.objectId)))).flat() });
  const [linked, setLinked] = useState<ComponentVersion | null>(null);
  const [linkError, setLinkError] = useState("");
  useEffect(() => {
    if (initialVersionId) fetchVersion(client, initialVersionId).then(v => { setLinked(v); setVersionId(v.objectId); }).catch(e => setLinkError(String(e)));
  }, [client, initialVersionId]);
  const versions = [...(linked ? [linked] : []), ...(library.data ?? []).filter(v => v.objectId !== linked?.objectId)];
  const [versionId, setVersionId] = useState("");
  const version = versions.find(v => v.objectId === versionId) ?? null;

  const [selectedGroups, setSelectedGroups] = useState<Set<string>>(new Set());
  const [selectedDevices, setSelectedDevices] = useState<Set<string>>(new Set());
  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => { const next = new Set(set); next.has(id) ? next.delete(id) : next.add(id); setter(next); };
  const targetCount = selectedGroups.size + selectedDevices.size;

  const [mode, setMode] = useState<Mode>("now");
  // Desired state: the groups' current version, reaching devices that join later. Groups only.
  const [desired, setDesired] = useState(true);
  const [initiallyPaused, setInitiallyPaused] = useState(false);
  const [platform, setPlatform] = useState(0);
  const [batches, setBatches] = useState(3);
  const [waitMinutes, setWaitMinutes] = useState(5);
  const [failPercent, setFailPercent] = useState(10);

  const desiredTargets = desired && selectedDevices.size === 0 && selectedGroups.size > 0;
  // A rollout lists its devices when it is created; later group changes do not change it.
  const members = [...new Map([...groups.filter(g => selectedGroups.has(g.objectId)).flatMap(g => g.deviceIds), ...selectedDevices]
    .map(id => [normalizeSuiAddress(id), id])).values()];
  const plan = splitBatches(members, batches);
  const names = new Map(devices.map(d => [normalizeSuiAddress(d.objectId), d.name]));

  const [deployPhase, setDeployPhase] = useState<DeploymentPhase | null>(null);
  const [startedAt, setStartedAt] = useState(0);
  const [done, setDone] = useState<{ kind: Mode; digest?: string } | null>(null);
  const [rolloutError, setRolloutError] = useState("");
  const [creating, setCreating] = useState(false);
  const deployUnconfirmed = !!deployIntent.row && deployPhase === null;
  const busy = deployPhase !== null || txPending || creating || actions.pending;

  function rolloutInput(): RolloutInput {
    const cohorts = plan, widest = Math.max(1, ...cohorts.map(c => c.length));
    // Each batch may start all at once: up to the widest batch in flight, per minute.
    return policyInput({ ...libraryRecipe(version!, platform), cohorts, concurrency: widest, rateCount: widest, rateWindowMs: 60000,
      bakeMs: 0, minimumSamples: 1, failureBps: 0, offlineTimeoutMs: 0 }, { rate: [1, "minutes"], bake: [waitMinutes, "minutes"], stall: [1, "hours"] }, failPercent);
  }
  let reviewError = "";
  if (mode === "gradual" && version && members.length) { try { rolloutInput(); } catch (e) { reviewError = e instanceof Error ? e.message : String(e); } }
  const ready = !!account && !!version && targetCount > 0 && !reviewError && (mode === "now" || members.length > 0);

  async function deployNow() {
    if (deploymentInFlight.current || deployIntent.row || !version || targetCount === 0) return;
    deploymentInFlight.current = true;
    failure.clear(); setStartedAt(Date.now()); setDeployPhase("preparing");
    let guarded = false;
    const label = `catalog version ${version.objectId}`;
    try {
      const transaction = buildCatalogDeploymentTx(version.objectId, [...selectedGroups], [...selectedDevices], initiallyPaused, fleet, desiredTargets);
      const result = await signAndExecute({ transaction, onProgress: (phase) => { setDeployPhase(phase); if (phase === "wallet") deployIntent.mark(label); } });
      deployIntent.clear();
      guarded = true;
      setDone({ kind: "now", digest: result.digest });
    } catch (error) {
      failure.report(error, "The update");
      if (transactionStage(error) === "uncertain") { guarded = true; deployIntent.mark(label); }
      else deployIntent.clear();
    } finally {
      // A successful or unconfirmed operation stays guarded until "Start another update" or the customer checks.
      if (!guarded) deploymentInFlight.current = false;
      setDeployPhase(null);
    }
  }
  async function createRollout() {
    setRolloutError(""); setCreating(true);
    try { await actions.create(rolloutInput()); setDone({ kind: "gradual" }); }
    catch (e) { setRolloutError(e instanceof Error ? e.message : String(e)); }
    finally { setCreating(false); }
  }
  function reset() {
    deploymentInFlight.current = false; setDone(null); setVersionId(""); setLinked(null);
    setSelectedGroups(new Set()); setSelectedDevices(new Set()); setMode("now"); setInitiallyPaused(false); setDesired(true);
  }

  if (!account) return <div className={`${card} p-6`}>
    <p role="status" className="text-sm text-slate-600">Sign in with the wallet control in the top bar to send updates.</p>
  </div>;

  if (source === "file") return <div className={`${card} p-5`}><DirectUpload onBack={() => setSource("library")} /></div>;

  if (done) return <div className={`${card} p-8 text-center space-y-3`}>
    <div aria-hidden="true" className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-green-100 text-green-600">✓</div>
    <p className="font-semibold text-slate-900">{done.kind === "now" ? "Update sent" : "Rollout created"}</p>
    <p className="text-sm text-slate-600">{done.kind === "now"
      ? "Devices show the update as installed only after they report back."
      : "No device has started yet. Start the first batch from Active rollouts below."}</p>
    {done.digest && <details className="text-xs text-slate-500"><summary className="cursor-pointer">Details for support</summary><p className="break-all font-mono">{done.digest}</p></details>}
    <div className="flex flex-wrap justify-center gap-3 pt-2">
      <a href={done.kind === "now" ? "#update-history" : "#active-rollouts-title"} className={secondary}>{done.kind === "now" ? "See it in Update history" : "Go to Active rollouts"}</a>
      <button onClick={reset} className={secondary}>Start another update</button>
    </div>
  </div>;

  // The review step keeps its own button states so the unconfirmed-deploy recovery stays usable.
  const step = (n: number, title: string, enabled: boolean, children: React.ReactNode, hint?: string, free = false, extra?: React.ReactNode) =>
    <li className={`relative flex gap-4 pb-6 last:pb-0 ${enabled ? "" : "opacity-50"}`}>
      <span aria-hidden="true" className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold ${enabled ? "bg-[#4DA2FF] text-white" : "bg-slate-200 text-slate-500"}`}>{n}</span>
      <section aria-label={title} className="min-w-0 flex-1 space-y-3">
        <div><h3 className="text-sm font-semibold text-slate-900">{title}</h3>{hint && <p className="text-xs text-slate-500">{hint}</p>}</div>
        <fieldset disabled={!free && (!enabled || busy || deployUnconfirmed)} className="min-w-0 space-y-3">{children}</fieldset>
        {extra}
      </section>
    </li>;
  const choice = (value: Mode, title: string, text: string) =>
    <label className={`flex cursor-pointer gap-3 rounded-lg border p-3 text-sm ${mode === value ? "border-[#4DA2FF] bg-blue-50/50 ring-1 ring-[#4DA2FF]" : "border-slate-200 hover:bg-slate-50"}`}>
      <input type="radio" name="rollout-mode" className="mt-0.5" checked={mode === value} onChange={() => setMode(value)} />
      <span><span className="block font-medium text-slate-900">{title}</span><span className="block text-xs text-slate-600">{text}</span></span>
    </label>;
  const list = "max-h-64 overflow-auto rounded-lg border border-slate-200 divide-y divide-slate-100";

  return <div className={`${card} p-5 [overflow-wrap:anywhere]`}>
    <ol className="space-y-0">
      {step(1, "Software", true, <>
        <label className="block text-sm text-slate-700">Software version
          <select className={field} value={versionId} onChange={e => { setVersionId(e.target.value); setPlatform(0); }}>
            <option value="">Choose from your software library…</option>
            {versions.map(v => <option key={v.objectId} value={v.objectId}>{v.name} {v.version}</option>)}
          </select>
        </label>
        {library.isLoading && <p role="status" className="text-xs text-slate-500">Loading your software library…</p>}
        {library.error && <p role="alert" className="text-xs text-red-700">Library unavailable: {library.error.message}</p>}
        {linkError && <p role="alert" className="text-xs text-red-700">{linkError}</p>}
        {library.data && library.data.length === 0 && !linked && <p className="text-sm text-slate-600">Your software library is empty. Publish a version first.</p>}
        {version && <div role="region" aria-label="Published version review" className="rounded-lg bg-slate-50 p-3 text-sm space-y-1">
          <p>{version.name} {version.version} · published version. Each device gets the build for its platform.</p>
          <ul className="text-xs text-slate-600">{version.manifests.map((m, i) => <li key={i}>{m.os}/{m.arch}<ReleaseRecipeStorage recipeBlobId={m.recipeBlobId} recipeSha256={m.recipeSha256} /></li>)}</ul>
        </div>}
      </>, undefined, false, <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <Link href="/components" className="font-medium text-blue-700 hover:underline">Publish a new version</Link>
        <button type="button" disabled={busy} onClick={() => setSource("file")} className="text-slate-600 hover:text-slate-900 hover:underline">Advanced: upload a file directly</button>
      </div>)}
      {step(2, "Devices", !!version, <>
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Device groups</p>
          {groups.length === 0 ? <p className="text-sm text-slate-500">No groups yet. <Link href="/devices" className="text-blue-700 hover:underline">Create one.</Link></p>
            : <div className={list}>{groups.map(g => <label key={g.objectId} className="flex items-center gap-3 px-3 py-2 text-sm hover:bg-slate-50">
              <input type="checkbox" checked={selectedGroups.has(g.objectId)} onChange={() => toggle(selectedGroups, setSelectedGroups, g.objectId)} />
              <span className="min-w-0 flex-1"><span className="font-medium">{g.name}</span> <span className="text-xs text-slate-500">{plural(g.deviceIds.length, "device")}</span></span>
            </label>)}</div>}
        </div>
        <div>
          <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">Individual devices</p>
          {devices.length === 0 ? <p className="text-sm text-slate-500">No devices registered.</p>
            : <div className={list}>{devices.map(d => <label key={d.objectId} className="flex items-center gap-3 px-3 py-2 text-sm hover:bg-slate-50">
              <input type="checkbox" checked={selectedDevices.has(d.objectId)} onChange={() => toggle(selectedDevices, setSelectedDevices, d.objectId)} />
              <span className="min-w-0 flex-1"><span className="font-medium">{d.name}</span> <span className="text-xs text-slate-500">{d.arch}</span></span>
            </label>)}</div>}
        </div>
      </>, "Choose groups, individual devices, or both.")}
      {step(3, "How to roll out", !!version && targetCount > 0, <>
        <div className="grid gap-2 sm:grid-cols-2">
          {choice("now", "Update all now", "Every selected device gets the update as soon as it checks in.")}
          {choice("gradual", "Roll out gradually", "Update a few devices first, then the rest in batches once they are healthy.")}
        </div>
        {mode === "now" ? <div className="space-y-2 text-sm">
          {selectedGroups.size > 0 && <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={desired} onChange={() => setDesired(!desired)} />
            <span>Keep these groups on this version<span className="block text-xs text-slate-500">Devices added to a group later get it too, and offline devices skip versions it replaces.{selectedDevices.size > 0 ? " Applies only when no individual devices are selected." : ""}</span></span>
          </label>}
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-0.5" checked={initiallyPaused} onChange={e => setInitiallyPaused(e.target.checked)} />
            <span>Start paused<span className="block text-xs text-slate-500">Set a schedule or maintenance window in Update history, then resume.</span></span>
          </label>
        </div> : <div className="space-y-3 text-sm">
          {version && version.manifests.length > 1 && <label className="block text-slate-700">Device platform
            <select className={field} value={platform} onChange={e => setPlatform(Number(e.target.value))}>{version.manifests.map((m, i) => <option key={i} value={i}>{m.os}/{m.arch}</option>)}</select>
            <span className="block text-xs text-slate-500">A gradual rollout sends one platform build. Choose devices that can run it.</span>
          </label>}
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-slate-700">Number of batches<input type="number" min={1} max={Math.max(1, members.length)} className={field} value={batches} onChange={e => setBatches(Number(e.target.value))} /></label>
            <label className="block text-slate-700">Wait between batches (minutes)<input type="number" min={0} className={field} value={waitMinutes} onChange={e => setWaitMinutes(Number(e.target.value))} /></label>
            <label className="block text-slate-700">Stop if this % fail<input type="number" min={0.01} max={100} step={0.01} className={field} value={failPercent} onChange={e => setFailPercent(Number(e.target.value))} /></label>
          </div>
          <p className="text-xs text-slate-500">{plural(members.length, "device")} in {plural(plan.length, "batch", "batches")}. Devices added to these groups later are not included.</p>
        </div>}
      </>)}
      {step(4, "Review", ready || deployUnconfirmed, <>
        {version && targetCount > 0 ? <dl className="grid gap-x-4 gap-y-1 rounded-lg bg-slate-50 p-3 text-sm sm:grid-cols-[8rem_1fr]">
          <dt className="text-slate-500">Software</dt><dd>{version.name} {version.version}{mode === "gradual" && version.manifests[platform] ? ` (${version.manifests[platform].os}/${version.manifests[platform].arch})` : ""}</dd>
          <dt className="text-slate-500">Devices</dt><dd>{[...groups.filter(g => selectedGroups.has(g.objectId)).map(g => `Group ${g.name}`), ...devices.filter(d => selectedDevices.has(d.objectId)).map(d => d.name)].join(", ")}</dd>
          <dt className="text-slate-500">How</dt><dd>{mode === "now" ? `All at once${initiallyPaused ? ", starting paused" : ""}` : `In ${plural(plan.length, "batch", "batches")}, waiting ${waitMinutes} min between batches; stops if ${failPercent}% fail`}</dd>
          {mode === "gradual" && plan.map((b, i) => <div key={i} className="contents"><dt className="text-slate-500">Batch {i + 1}</dt><dd>{b.map(id => names.get(normalizeSuiAddress(id)) ?? "Unnamed device").join(", ")}</dd></div>)}
        </dl> : <p className="text-sm text-slate-500">Choose software and devices to review the update.</p>}
        {reviewError && <p role="alert" className="text-sm text-red-700">{reviewError}</p>}
        {rolloutError && <p role="alert" className="text-sm text-red-700">{rolloutError}</p>}
        <TransactionFeedback feedback={failure.feedback} onDismiss={deployUnconfirmed ? undefined : failure.clear} />
        {deployUnconfirmed && <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>Deploying {deployIntent.row!.label} was submitted but never confirmed. Deploying again is paused so the same update is not created twice. Check <a href="#update-history" className="underline">Update history</a> and your wallet activity first.</p>
          <button type="button" className="mt-2 underline" onClick={() => { deploymentInFlight.current = false; deployIntent.clear(); failure.clear(); }}>I checked: it is not listed, allow deploying again</button>
        </div>}
        <button className={primary} disabled={!ready || busy || deployUnconfirmed} onClick={() => void (mode === "now" ? deployNow() : createRollout())}>
          {busy ? "Waiting for your wallet…" : mode === "now" ? `Approve and update ${plural(targetCount, "target")}` : "Approve and create rollout"}
        </button>
        {mode === "gradual" && <p className="text-xs text-slate-500">Creating a rollout does not update any device. You start each batch from Active rollouts.</p>}
      </>, undefined, true)}
    </ol>
    {mode === "gradual" && <div className="mt-6 border-t border-slate-100 pt-4">
      <RolloutBuilder key={`${account.address}/${fleet?.id ?? ""}`} busy={actions.pending} create={actions.create} />
    </div>}
    {deployPhase && <DeploymentProgress phase={deployPhase} progress={null} startedAt={startedAt} catalog />}
  </div>;
}
