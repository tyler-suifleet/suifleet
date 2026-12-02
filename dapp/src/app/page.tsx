"use client";

import { useDevices } from "@/hooks/useDevices";
import { useDeployments } from "@/hooks/useDeployments";
import { useGroups } from "@/hooks/useGroups";
import { useFleetHealth, useNow } from "@/hooks/useFleetHealth";
import { useFleetAlerts } from "@/hooks/useFleetAlerts";
import { deviceHref } from "@/lib/device-services";
import { ApprovalsNotice } from "@/components/ApprovalsNotice";
import Link from "next/link";
import { deviceHealthTile, deploymentTile } from "@/lib/dashboard-stats";
import { PageHeader, Section, StatusDot } from "@/components/ui";

export default function DashboardPage() {
  const { data: devices = [], isLoading: dl } = useDevices();
  const { data: deployments = [], isLoading: depl } = useDeployments();
  const { data: groups = [], isLoading: gl } = useGroups();
  const { data: health = {} } = useFleetHealth(devices.filter((d) => d.ownerCapId || d.managed).map((d) => d.objectId));
  const healthTile = deviceHealthTile(devices.map(d => d.objectId), health);
  const now = useNow(5_000);
  const admissionTile = deploymentTile(deployments, now);
  const alerts = useFleetAlerts();

  return (
    <div className="space-y-6 max-w-5xl">
      <PageHeader title="Dashboard" subtitle="Your fleet at a glance, from each device's latest report." />
      <ApprovalsNotice />
      {/* Stat cards */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 md:gap-4">
        <StatCard label={healthTile.label} value={dl ? "—" : healthTile.value} hint={dl ? undefined : healthTile.hint} href="/devices" />
        <StatCard label="Device groups" value={gl ? "—" : groups.length} href="/devices" />
        <StatCard label="Updates sent" value={depl ? "—" : deployments.length} href="/updates" />
        <StatCard label="Updates in progress" value={depl ? "—" : admissionTile.active} hint={depl ? undefined : admissionTile.hint} href="/updates" />
      </div>

      {/* Devices that need attention (SF-020), derived in this browser from verified reports and update
          results. Shown only when there is something to do; device health is in the cards above. */}
      {alerts.status === "ok" && alerts.items.length > 0 && (
        <section aria-label="Needs attention" className="rounded-xl border border-amber-200 bg-white p-5 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-900">Needs attention <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">{alerts.items.length}</span></h2>
          <ul className="mt-3 divide-y divide-slate-100 text-sm">
            {alerts.items.slice(0, 5).map((a) => (
              <li key={a.key} className="flex items-start gap-3 py-2.5">
                <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${a.severity === "critical" ? "bg-red-500" : "bg-amber-500"}`} />
                <div className="min-w-0">
                  <p><Link href={`${deviceHref("/devices/", a.deviceId)}#services`} className="font-medium text-slate-900 hover:underline">{a.deviceName}</Link><span className="text-slate-600"> — {a.message}</span></p>
                  <p className="mt-0.5 text-xs text-slate-500">{a.action}</p>
                </div>
              </li>
            ))}
          </ul>
          {alerts.items.length > 5 && <Link href="/devices" className="mt-2 inline-block text-xs font-medium text-blue-700 hover:underline">{alerts.items.length - 5} more on the Devices page</Link>}
        </section>
      )}

      {/* Recent updates */}
      <Section title="Recent updates" action={{ label: "View all", href: "/updates" }}>
        {depl ? (
          <TableSkeleton cols={4} rows={3} />
        ) : deployments.length === 0 ? (
          <Empty msg="No updates sent yet." cta={{ label: "Send an update", href: "/updates" }} />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs text-gray-500 uppercase">
                <Th>Name</Th>
                <Th>Version</Th>
                <Th>Targets</Th>
                <Th>Created</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {deployments.slice(0, 6).map((d) => (
                <tr key={d.deploymentId} className="hover:bg-gray-50">
                  <td className="py-3 pr-4 font-medium">{d.componentName}</td>
                  <td className="py-3 pr-4 text-gray-500">{d.version}</td>
                  <td className="py-3 pr-4 text-gray-500">{d.targetGroups.length + d.targetDevices.length}</td>
                  <td className="py-3 text-gray-400 text-xs">{new Date(d.timestampMs).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      {/* Device groups */}
      <Section title="Device groups" action={{ label: "Manage", href: "/devices" }}>
        {gl ? (
          <TableSkeleton cols={3} rows={2} />
        ) : groups.length === 0 ? (
          <Empty msg="No device groups yet." cta={{ label: "Create a group", href: "/devices" }} />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs text-gray-500 uppercase">
                <Th>Name</Th>
                <Th>Description</Th>
                <Th>Devices</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {groups.map((g) => (
                <tr key={g.objectId} className="hover:bg-gray-50">
                  <td className="py-3 pr-4 font-medium">{g.name}</td>
                  <td className="py-3 pr-4 text-gray-500 text-xs">{g.description || "—"}</td>
                  <td className="py-3 text-gray-500">{g.deviceIds.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      {/* Devices */}
      <Section title="Devices" action={{ label: "Manage", href: "/devices" }}>
        {dl ? (
          <TableSkeleton cols={3} rows={2} />
        ) : devices.length === 0 ? (
          <Empty msg="No devices registered." cta={{ label: "Register a device", href: "/devices" }} />
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs text-gray-500 uppercase">
                <Th>Name</Th>
                <Th>Type</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {devices.map((d) => (
                <tr key={d.objectId} className="hover:bg-gray-50">
                  <td className="py-3 pr-4 font-medium flex items-center gap-2">
                    <StatusDot health={health[d.objectId]} />
                    {d.name}
                  </td>
                  <td className="py-3 text-gray-500">{d.arch}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </div>
  );
}

function StatCard({ label, value, href, hint }: { label: string; value: number | string; href: string; hint?: string }) {
  return (
    <Link href={href} className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm hover:border-blue-300 hover:shadow-md transition-all block">
      <p className="text-xs text-gray-500 uppercase tracking-wide">{label}</p>
      <p className="text-3xl font-semibold tracking-tight mt-3 text-slate-900">{value}</p>
      {hint && <p className="mt-2 text-xs text-gray-500">{hint}</p>}
    </Link>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return <th className="py-2 pr-4 font-medium">{children}</th>;
}

function TableSkeleton({ cols, rows }: { cols: number; rows: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex gap-4">
          {Array.from({ length: cols }).map((_, j) => (
            <div key={j} className="h-4 bg-gray-100 rounded flex-1 animate-pulse" />
          ))}
        </div>
      ))}
    </div>
  );
}

function Empty({ msg, cta }: { msg: string; cta?: { label: string; href: string } }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 py-10 text-center text-sm text-slate-500">
      <p>{msg}</p>
      {cta && (
        <Link href={cta.href} className="mt-2 inline-block font-medium text-blue-700 hover:underline text-sm">
          {cta.label}
        </Link>
      )}
    </div>
  );
}
