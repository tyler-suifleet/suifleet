"use client";

// Per-device services and alert drill-down (SF-084), read only through the
// SF-082 verified chain path. See lib/device-services.ts for the rules.
// Shown in each device's details on the Devices page (formerly /services).
import Link from "next/link";
import { useFleetDataConfig } from "@/hooks/useFleetDataConfig";
import { useFleetAlerts } from "@/hooks/useFleetAlerts";
import { deviceAlerts, deviceHref, deviceServicesView, utc, type ServicesView, type Unavailable } from "@/lib/device-services";
import type { DeviceHealth, ShadowSyncHealth } from "@/lib/telemetry";

const card = "rounded-xl border border-slate-200 bg-white p-4 shadow-sm min-w-0";

/** Optional application services on one device: configuration sync, data buffers, messaging and recent alerts. */
export function DeviceServices({ device, health }: { device: string; health?: DeviceHealth }) {
  const dataConfig = useFleetDataConfig();
  if (!dataConfig) return <section className={card}>
    <h3 className="text-sm font-semibold text-slate-900">Device reporting needs setup</h3>
    <p className="mt-2 text-sm text-slate-600">This fleet is not connected to the reporting service used for device services. A device can be online without appearing here. Ask your administrator to configure reporting and update the device client if needed.</p>
  </section>;
  return <ConfiguredServices device={device} health={health} />;
}

function ConfiguredServices({ device, health }: { device: string; health?: DeviceHealth }) {
  const alerts = deviceAlerts(useFleetAlerts(), device);
  const view = deviceServicesView(health);
  return <div className="space-y-3 text-sm [overflow-wrap:anywhere]" data-testid="device-services">
    <p className="text-slate-600">A read-only view of the optional services your device applications use, from the device’s latest signed report.</p>
    {view.state === "unavailable" ? <div className={card}><Missing what="Service health" value={view} /></div> : <Services view={view} device={device} />}
    <section className={card}>
      <h3 className="text-sm font-semibold text-slate-900">Recent alerts</h3>
      <div className="mt-2">
        {alerts.state === "unavailable" ? <Missing what="Alerts" value={alerts} />
          : alerts.items.length === 0 ? <p className="text-slate-600">No active alerts for this device.</p>
          : <ul className="divide-y divide-slate-100" data-testid="device-alerts">{alerts.items.map((a) => <li key={a.key} className="py-2">
              <span className={`mr-2 rounded px-1.5 py-0.5 text-xs font-medium ${a.severity === "critical" ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-700"}`}>{a.severity}</span>
              <span className="font-medium">{a.kind}</span> — {a.message}
              <p className="text-xs text-slate-500">{a.action}{a.sinceMs !== undefined ? ` · since ${utc(a.sinceMs)}` : ""}{a.component ? ` · component ${a.component}` : ""}
                {a.deploymentId && <> · <Link className="text-blue-700 hover:underline" href="/updates">related update</Link></>}</p>
            </li>)}</ul>}
      </div>
    </section>
  </div>;
}

function Missing({ what, value }: { what: string; value: Unavailable }) {
  return <p role="status" className="text-sm text-slate-600"><span className="font-medium">{what} unavailable.</span> {value.reason}</p>;
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className={card}><h3 className="text-sm font-semibold text-slate-900">{title}</h3><div className="mt-2">{children}</div></section>;
}

function Services({ view, device }: { view: ServicesView; device: string }) {
  const { messaging, bridge, streams, shadows } = view;
  const off = <p className="text-slate-500">Not enabled on this device.</p>;
  const more = (omitted: number) => omitted > 0 && <p className="text-xs text-slate-500">{omitted} more not listed (snapshot size limit).</p>;
  return <>
    <p className="text-xs text-slate-500">Signed report observed {utc(view.observedMs)}, recorded {utc(view.receivedMs)}.</p>
    <Block title="Configuration sync">
      {shadows.state === "disabled" ? off : <div className="space-y-2" data-testid="shadows">
        <p>{shadows.shadows} shadows; {shadows.notificationsRefused} delta notifications refused ({shadows.notificationsRefusedRecent} since the previous report).</p>
        <p className="text-slate-600" data-testid="shadow-documents-link">{shadows.documents.reason} <Link className="text-blue-700 hover:underline" href={deviceHref("/data/", device)}>Open shadow documents</Link></p>
        {shadows.sync.length > 0 && <div className="overflow-x-auto"><table className="text-left text-xs"><thead className="text-slate-500"><tr><th className="pr-4 font-medium">Synchronized shadow</th><th className="pr-4 font-medium">Conflicts (recent)</th><th className="pr-4 font-medium">Consecutive failures</th><th className="pr-4 font-medium">Last success</th><th className="font-medium">Last error</th></tr></thead>
          <tbody>{shadowRows(shadows.sync)}</tbody></table></div>}
        {more(shadows.omitted)}
      </div>}
    </Block>
    <Block title="Data buffers">
      {streams.state === "disabled" ? off : <div className="space-y-2" data-testid="streams">
        {streams.streams.length === 0 && <p>No streams.</p>}
        {streams.streams.map((s) => <div key={s.name} className="border-b border-slate-100 pb-2 last:border-0">
          <p className="font-medium">{s.name}</p>
          <p>{s.bytes} of {s.max_size} bytes ({s.fill_percent}%), {s.messages} messages, {s.overwrite ? "overwrites oldest when full" : "refuses appends when full"}; {s.rejected} appends rejected ({s.rejected_recent} recent).</p>
          {s.positions.state === "unavailable" ? <p className="text-slate-600">Oldest/newest sequence: unavailable. {s.positions.reason}</p>
            : <p data-testid="stream-positions">{s.positions.oldest === null ? "No messages retained." : `Oldest sequence ${s.positions.oldest}, newest ${s.positions.newest}.`}</p>}
          {s.exportState.state === "no-export" ? <p>No export configured.</p> : <p>
            Export checkpoint: {s.exportState.checkpoint.state === "unavailable" ? "unavailable (services version 1)" : s.exportState.checkpoint.checkpoint === null ? "nothing exported yet" : `sequence ${s.exportState.checkpoint.checkpoint}`};
            {" "}{s.exportState.health.lag} messages behind; {s.exportState.health.batches} batches exported; {s.exportState.health.lost} lost before export ({s.exportState.health.lost_recent} recent);
            {" "}{s.exportState.health.failures} failures, {s.exportState.health.consecutive_failures} consecutive; last success {utc(s.exportState.health.last_success_ms)}{s.exportState.health.last_error ? `; last error ${s.exportState.health.last_error}` : ""}.</p>}
        </div>)}
        {more(streams.omitted)}
      </div>}
    </Block>
    <Block title="App messaging and network bridge">
      <div className="space-y-2" data-testid="messaging">
        {messaging.state === "disabled" ? <p className="text-slate-500">Pub/sub not enabled.</p> : <>
          <p>Pub/sub: {messaging.subscriptions} subscriptions, {messaging.queued} queued, {messaging.refused} refused, {messaging.dropped} dropped.</p>
          {messaging.queues.map((q) => <p key={q.principal} className="ml-4">{q.principal}: {q.queued} queued ({q.fill_percent}% full{q.full_since_ms !== null ? ` since ${utc(q.full_since_ms)}` : ""}); {q.refused_recent} refused and {q.dropped_recent} dropped since the previous report.</p>)}
          {more(messaging.omitted)}
        </>}
        {bridge.state === "disabled" ? <p className="text-slate-500">MQTT bridge not enabled.</p>
          : <p>MQTT bridge: {bridge.connected ? "connected" : "disconnected"} since {utc(bridge.since_ms)}; {bridge.connects} connects, {bridge.refused} refused ({bridge.refused_recent} recent), {bridge.rejected} rejected ({bridge.rejected_recent} recent){bridge.last_error ? `; last error ${bridge.last_error}` : ""}.</p>}
      </div>
    </Block>
  </>;
}

function shadowRows(sync: ShadowSyncHealth[]) {
  return sync.map((s) => <tr key={s.name}><td className="pr-4 font-mono">{s.name}</td><td className="pr-4">{s.conflicts} ({s.conflicts_recent})</td>
    <td className="pr-4">{s.consecutive_failures}</td><td className="pr-4">{utc(s.last_success_ms)}</td><td>{s.last_error ?? "none"}</td></tr>);
}
