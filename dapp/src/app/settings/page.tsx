"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { StreamRetentionPanel } from "@/components/StreamRetention";
import { PageHeader } from "@/components/ui";
import { FleetReportingSetup } from "@/components/FleetReportingSetup";
import { OrganizationSecurity } from "@/components/OrganizationSecurity";
import { FleetSettingsPanel, StorageEndpoints } from "@/components/FleetSettings";
import { FleetName } from "@/components/FleetName";
import { TransferOwnership } from "@/components/TransferOwnership";

const SECTIONS = [
  { id: "reporting", title: "Device reporting", description: "Updates and health checks" },
  { id: "storage", title: "Data retention", description: "How long device data is kept" },
  { id: "security", title: "Security", description: "Organization access and protection" },
  { id: "advanced", title: "Advanced", description: "Ownership transfer, storage connections and history" },
] as const;
type SettingsSection = typeof SECTIONS[number]["id"];

export default function SettingsPage() {
  const [active, setActive] = useState<SettingsSection>("reporting");
  // Ownership transfer reads devices, groups and updates: load it only once Advanced is opened.
  const [advancedOpened, setAdvancedOpened] = useState(false);
  if (active === "advanced" && !advancedOpened) setAdvancedOpened(true);
  useEffect(() => {
    const showLinkedSection = () => {
      const hash = window.location.hash.slice(1);
      if (hash === "connection-history" || hash === "transfer-ownership") setActive("advanced");
      else if (SECTIONS.some(section => section.id === hash)) setActive(hash as SettingsSection);
    };
    showLinkedSection();
    window.addEventListener("hashchange", showLinkedSection);
    return () => window.removeEventListener("hashchange", showLinkedSection);
  }, []);
  return <div className="max-w-6xl space-y-6">
    <PageHeader title="Fleet settings" subtitle="Manage how your fleet checks in, stores data and stays protected." />
    <FleetName />
    <div className="grid items-start gap-6 lg:grid-cols-[220px_minmax(0,1fr)]">
      <nav aria-label="Settings sections" className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-2 shadow-sm lg:sticky lg:top-6 lg:grid-cols-1">
        {SECTIONS.map(section => <button key={section.id} type="button" aria-pressed={active === section.id}
          aria-controls={`settings-${section.id}`} onClick={() => setActive(section.id)}
          className={`rounded-xl px-3 py-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${active === section.id ? "bg-blue-50 text-blue-800 ring-1 ring-blue-100" : "text-slate-600 hover:bg-slate-50"}`}>
          <span className="block text-sm font-semibold">{section.title}</span>
          <span className={`mt-1 block text-xs leading-relaxed ${active === section.id ? "text-blue-700" : "text-slate-500"}`}>{section.description}</span>
        </button>)}
      </nav>
      <div className="min-w-0">
        {/* Keep panels mounted so navigating never discards an unsaved form. */}
        <section id="settings-reporting" aria-label="Device reporting settings" hidden={active !== "reporting"} className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h2 className="text-lg font-semibold tracking-tight text-slate-900">Device reporting</h2>
              <p className="mt-1 text-sm leading-relaxed text-slate-500">Set the rhythm for software checks and health reports.</p></div>
            <Link href="/billing/#funds" className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50">Device funds on Billing <span aria-hidden="true">↗</span></Link>
          </div>
          <FleetReportingSetup />
          <FleetSettingsPanel />
        </section>
        <section id="settings-storage" aria-label="Data retention settings" hidden={active !== "storage"} className="space-y-5">
          <div><h2 className="text-lg font-semibold tracking-tight text-slate-900">Data retention</h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-500">Set storage periods for different types of device data. Shared archive defaults are under Device reporting.</p></div>
          <StreamRetentionPanel />
        </section>
        <section id="settings-security" aria-label="Security settings" hidden={active !== "security"}>
          <OrganizationSecurity />
        </section>
        <section id="settings-advanced" aria-label="Advanced settings" hidden={active !== "advanced"} className="space-y-5">
          <div><h2 className="text-lg font-semibold tracking-tight text-slate-900">Advanced</h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-500">Ownership transfer and connection options for troubleshooting. Most fleets can use the defaults.</p></div>
          <section id="transfer-ownership" aria-label="Transfer fleet ownership">
            {advancedOpened && <TransferOwnership />}
          </section>
          <StorageEndpoints />
          <section id="connection-history" className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h3 className="text-sm font-semibold text-slate-900">Activity history</h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">Older activity may not be shown. Your current fleet settings and update decisions are still available.</p>
          </section>
        </section>
      </div>
    </div>
  </div>;
}
