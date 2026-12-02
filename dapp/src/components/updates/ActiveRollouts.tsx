"use client";
// Running gradual rollouts: one card per rollout with its progress and the
// controls to start the next batch, pause, resume or stop it. The detail panel
// keeps the members and decision log of the former Rollouts page.
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { normalizeSuiAddress } from "@mysten/sui/utils";
import { DecisionAudit } from "@/components/DecisionAudit";
import { shortAddress } from "@/lib/onboarding";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useDevices } from "@/hooks/useDevices";
import { useFleetDataConfig } from "@/hooks/useFleetDataConfig";
import { readRollout, buildAdvanceRolloutTx, buildRolloutControlTx, type Rollout } from "@/lib/rollout";
import { bpsLabel, fetchRolloutDecisions, rolloutProgress, type RolloutProgress } from "@/lib/rollout-progress";
import { utc } from "@/lib/device-services";
import { fetchFleetDevices, type DeploymentEvent } from "@/lib/sui";
import type { RolloutActions } from "./useRolloutActions";
import { badge, card, danger, field, primary, secondary, tone } from "./styles";

/** Progress or the reason it cannot be shown; an inconsistent record is never partially displayed. */
function progressOf(rollout: Rollout): RolloutProgress | string {
  try { return rolloutProgress(rollout, Date.now()); } catch (e) { return e instanceof Error ? e.message : String(e); }
}

const STATE = {
  Active: { label: "Running", tone: tone.blue },
  Paused: { label: "Paused", tone: tone.amber },
  Aborted: { label: "Stopped", tone: tone.red },
  Complete: { label: "Finished", tone: tone.green },
} as const;
const STAGE = { done: "Done", current: "Current", pending: "Pending" } as const;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Rollout records of this account; renders nothing when there are none. */
export function ActiveRollouts({ deployments, loading, loadError, actions }: {
  deployments: DeploymentEvent[]; loading: boolean; loadError?: Error | null; actions: RolloutActions;
}) {
  const client = useCurrentClient();
  const rollouts = deployments.filter(d => d.schemaVersion === "3");
  const ids = rollouts.map(d => d.deploymentId);
  const { data, error } = useQuery({ queryKey: ["rollout-overview", ...ids], enabled: ids.length > 0, refetchInterval: 60_000,
    queryFn: () => Promise.all(ids.map(async id => { try { return { rollout: await readRollout(client, id), progress: undefined as RolloutProgress | string | undefined }; }
      catch (e) { return { rollout: undefined, progress: `Rollout record unavailable: ${e instanceof Error ? e.message : String(e)}` }; } }))
      .then(rows => rows.map(r => r.rollout ? { rollout: r.rollout, progress: progressOf(r.rollout) } : r)) });
  // Never report "none" before the list has loaded: a slow read is not an empty list.
  if (loadError && !ids.length) return <p role="alert" className="text-sm text-red-700">Rollouts unavailable: {loadError.message}</p>;
  if (loading || !ids.length) return null;
  const finished = (i: number) => { const p = data?.[i]?.progress; return typeof p === "object" && (p.state === "Complete" || p.aborted); };
  const order = rollouts.map((_, i) => i).sort((a, b) => Number(finished(a)) - Number(finished(b)));
  return <section aria-labelledby="active-rollouts-title" className="space-y-3">
    <div>
      <h2 id="active-rollouts-title" className="text-base font-semibold text-slate-900">Active rollouts</h2>
      <p className="text-sm text-slate-600">Each rollout updates devices in batches. Start each next batch after the previous one looks healthy. Pausing or stopping keeps new devices from starting; updates already started may still finish.</p>
    </div>
    {error && <p role="alert" className="text-sm text-red-700">Rollout records unavailable: {error.message}</p>}
    <div className="grid gap-3" data-testid="rollout-overview">
      {order.map(i => <RolloutCard key={rollouts[i].deploymentId} d={rollouts[i]} progress={data?.[i]?.progress} actions={actions} />)}
    </div>
    {actions.selected && <RolloutPanel key={actions.selected} id={actions.selected} actions={actions} />}
  </section>;
}

function RolloutCard({ d, progress: p, actions }: { d: DeploymentEvent; progress: RolloutProgress | string | undefined; actions: RolloutActions }) {
  const account = useCurrentAccount();
  const open = actions.selected === d.deploymentId;
  const control = (state: number, reason: string) => void actions.submit(() => buildRolloutControlTx(d.deploymentId, state, [], reason, actions.fleet), false, d.deploymentId).catch(() => undefined);
  const settled = typeof p === "object" ? p.samples : 0, failed = typeof p === "object" ? p.failures : 0;
  const total = typeof p === "object" ? p.members.length : 0;
  const started = typeof p === "object" ? p.stages.reduce((n, s) => n + s.granted, 0) : 0;
  const pct = (n: number) => total ? `${(n / total) * 100}%` : "0%";
  return <article className={`${card} p-4 space-y-3 ${open ? "ring-2 ring-[#4DA2FF]" : ""}`}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <button className="text-left font-semibold text-slate-900 hover:text-blue-700 hover:underline [overflow-wrap:anywhere]" onClick={() => actions.select(open ? "" : d.deploymentId)}>{d.componentName} {d.version}</button>
        <p className="text-xs text-slate-500">Created {new Date(d.timestampMs).toLocaleString()}</p>
      </div>
      {typeof p === "object" && <span className={`${badge} ${STATE[p.state].tone}`}>{STATE[p.state].label}</span>}
    </div>
    {p === undefined ? <p role="status" className="text-sm text-slate-500">Loading progress…</p>
      : typeof p === "string" ? <p role="status" className="text-sm text-amber-800">Progress unavailable: {p}</p>
      : <>
        <div aria-hidden="true" className="flex h-2 overflow-hidden rounded-full bg-slate-100">
          <div className="bg-green-500" style={{ width: pct(settled - failed) }} />
          <div className="bg-red-500" style={{ width: pct(failed) }} />
          <div className="bg-blue-300" style={{ width: pct(started - settled) }} />
        </div>
        <p className="text-sm text-slate-700">
          Batch {p.currentCohort + 1} of {p.stages.length} · {started} of {plural(total, "device")} started · {settled - failed} succeeded · {failed} failed
        </p>
        <p className={`text-xs ${p.thresholdReached ? "font-medium text-red-700" : "text-slate-500"}`}>
          Stops automatically when {bpsLabel(p.policy.failureBps)} of at least {plural(Number(p.policy.minimumSamples), "device")} fail{p.thresholdReached ? " · limit reached" : ""}
        </p>
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={!account || actions.pending || p.state !== "Active"} onClick={() => { actions.select(d.deploymentId); setTimeout(() => document.getElementById("rollout-panel")?.scrollIntoView?.({ block: "start", behavior: "smooth" }), 50); }}>Start next batch</button>
          {p.state === "Paused"
            ? <button className={secondary} disabled={!account || actions.pending} onClick={() => control(0, "resumed from the console")}>Resume</button>
            : <button className={secondary} disabled={!account || actions.pending || p.state !== "Active"} onClick={() => control(1, "paused from the console")}>Pause</button>}
          <button className={danger} disabled={!account || actions.pending || p.aborted || p.state === "Complete"} onClick={() => { if (confirm(`Stop the rollout of ${d.componentName} ${d.version} permanently? Devices that have not started will not get this update.`)) control(2, "stopped from the console"); }}>Abort</button>
        </div>
      </>}
  </article>;
}

function RolloutPanel({ id, actions }: { id: string; actions: RolloutActions }) {
  const client = useCurrentClient(); const account = useCurrentAccount();
  const devices = useDevices(); const dataConfig = useFleetDataConfig();
  const panel = useRef<HTMLDivElement>(null);
  const { data: rollout, error: readError } = useQuery({ queryKey: ["rollout", account?.address, id], queryFn: () => readRollout(client, id), refetchInterval: 60_000 });
  const missingMembers = rollout?.members.filter(m => !devices.data?.some(d => normalizeSuiAddress(d.objectId) === normalizeSuiAddress(m))) ?? [];
  const memberDevices = useQuery({ queryKey: ["rollout-member-names", account?.address, ...missingMembers], enabled: missingMembers.length > 0, queryFn: () => fetchFleetDevices(client, missingMembers) });
  const names = new Map([...(devices.data ?? []), ...(memberDevices.data ?? [])].map(d => [normalizeSuiAddress(d.objectId), d.name]));
  useEffect(() => { panel.current?.focus?.({ preventScroll: true }); }, []);
  const { candidates, setCandidates, pending } = actions;
  const reason = useRef<HTMLInputElement>(null), skip = useRef<HTMLInputElement>(null);
  const waiting = rollout ? rollout.members.filter((_, i) => rollout.cohorts[i] === rollout.cohort && rollout.admitted_at[i] === "0" && !rollout.skipped[i]) : [];
  return <div id="rollout-panel" ref={panel} tabIndex={-1} className={`${card} p-5 space-y-4 outline-none`}>
    {readError && <p role="alert" className="text-sm text-red-700">{readError.message}</p>}
    {memberDevices.error && <p role="status" className="text-sm">Some device names are unavailable: {memberDevices.error.message}</p>}
    {!rollout ? !readError && <p role="status" className="text-sm text-slate-500">Loading rollout…</p> : <>
      <RolloutDetail id={id} rollout={rollout} names={names} />
      <fieldset disabled={pending} className="space-y-2">
        <legend className="text-sm font-semibold text-slate-900">Select waiting devices to admit in the current cohort</legend>
        {waiting.length === 0 ? <p className="text-sm text-slate-500">No devices are waiting in this batch.</p>
          : <div className="grid gap-1 sm:grid-cols-2">{waiting.map(m => <label className="flex items-center gap-2 text-sm" key={m}><input type="checkbox" checked={candidates.includes(m)} onChange={e => setCandidates(e.target.checked ? [...candidates, m] : candidates.filter(v => v !== m))} />{names.get(normalizeSuiAddress(m)) ?? `Unnamed device ${shortAddress(m)}`}</label>)}</div>}
      </fieldset>
      <p className="text-sm text-slate-600">Choose online devices to start now, or leave all unchecked to only check health. Offline devices you leave out can be skipped below.</p>
      <button className={primary} disabled={pending || !account || rollout.state !== 0} onClick={() => void actions.submit(() => buildAdvanceRolloutTx(client, id, account!.address, candidates, actions.fleet ? { fleet: actions.fleet, config: dataConfig } : undefined))}>Check device health and continue</button>
      <div className="grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
        <label className="block text-sm text-slate-700">Audit reason<input ref={reason} className={field} /></label>
        <label className="block text-sm text-slate-700">Skip never-admitted offline IDs (optional)<input ref={skip} className={field} /></label>
      </div>
      <div className="flex flex-wrap gap-2">
        {([[0, "Resume / apply skips"], [1, "Pause"], [2, "Abort permanently"]] as const).map(([state, label]) => <button className={state === 2 ? danger : secondary} key={state} disabled={pending || !account || rollout.state >= 2} onClick={() => void actions.submit(() => buildRolloutControlTx(id, state, (skip.current?.value ?? "").split(/[\s,]+/).filter(Boolean), reason.current?.value ?? "", actions.fleet))}>{label}</button>)}
      </div>
    </>}
  </div>;
}

function RolloutDetail({ id, rollout, names }: { id: string; rollout: Rollout; names: Map<string, string> }) {
  const client = useCurrentClient();
  const p = progressOf(rollout);
  const revision = typeof p === "string" ? undefined : p.revision;
  const { data: history, error } = useQuery({ queryKey: ["rollout-decisions", id, revision?.toString()], enabled: revision !== undefined,
    queryFn: () => fetchRolloutDecisions(client, id, revision!) });
  if (typeof p === "string") return <p role="alert" className="text-sm text-red-700">Rollout record cannot be shown: {p}</p>;
  const latest = history?.decisions[0];
  return <div className="space-y-3 text-sm text-slate-700" data-testid="rollout-detail">
    <h3 className="font-semibold text-slate-900">Batches</h3>
    {p.aborted && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-red-800">Aborted permanently{latest && latest.state === "Aborted" ? `: ${latest.reason}` : ""}. No more devices can start.</p>}
    <p>Results: {p.samples} settled, {p.failures} failed{p.samples ? ` (${bpsLabel(BigInt(p.failures) * BigInt(10000) / BigInt(p.samples))})` : ""}{p.thresholdReached ? "; failure threshold reached" : ""}.{p.bake ? ` Waiting before batch ${p.currentCohort + 2}: ${Math.ceil(Number(p.bake.remainingMs) / 60000)} min left.` : ""}</p>
    <div className="overflow-x-auto rounded-lg border border-slate-200">
      <table className="w-full text-left text-xs" data-testid="rollout-stages"><thead className="bg-slate-50 text-slate-500"><tr>{["Batch", "Stage", "Devices", "Started", "In progress", "Updated", "Failed", "Skipped", "Waiting"].map(h => <th key={h} className="px-2 py-2 font-medium">{h}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">{p.stages.map(s => <tr key={s.cohort}>{[s.cohort + 1, STAGE[s.status], s.members, s.granted, s.inflight, s.applied, s.failed, s.skipped, s.waiting].map((v, i) => <td key={i} className="px-2 py-2">{v}</td>)}</tr>)}</tbody></table>
    </div>
    <details><summary className="cursor-pointer text-slate-600">Members</summary><ul className="mt-2 space-y-1">{p.members.map(m => <li className="text-xs [overflow-wrap:anywhere]" key={m.device}>Batch {m.cohort + 1} · {names.get(m.device) ?? `Unnamed device ${shortAddress(m.device)}`} · {{ waiting: "Waiting", granted: "Started; waiting for result", applied: "Updated", failed: "Failed", skipped: "Skipped" }[m.status]}{m.grantedAtMs !== null ? ` · granted ${utc(m.grantedAtMs)}` : ""}</li>)}</ul></details>
    <details><summary className="cursor-pointer text-slate-600">Decision log</summary>
      {error ? <p role="status">Decision history unavailable: {error.message}</p> : !history ? <p>Loading…</p> : <DecisionAudit history={history} revision={revision!} names={names} />}
    </details>
    <details className="text-xs text-slate-500"><summary className="cursor-pointer">Details for support</summary>
      <p className="mt-1 [overflow-wrap:anywhere]">Rollout {id}. Concurrency {p.policy.concurrency.toString()}; rate {p.policy.rateCount.toString()}/{p.policy.rateWindowMs.toString()}ms; bake {p.policy.bakeMs.toString()}ms; minimum sample {p.policy.minimumSamples.toString()}; abort at {bpsLabel(p.policy.failureBps)} failures; stall pause after {p.policy.offlineTimeoutMs.toString()}ms.</p>
    </details>
  </div>;
}
