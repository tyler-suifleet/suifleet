import Link from "next/link";

export function ReportingHelp() {
  return <details className="rounded border bg-white p-4 text-sm space-y-3">
    <summary className="cursor-pointer font-semibold">Help: reporting status and device logs</summary>
    <p>To turn on reporting, go to <Link className="text-blue-700 underline" href="/settings/#reporting">Fleet settings → Device reporting</Link>, enable the device and copy its reporting settings to it.</p>
    <p>Devices need funds to send reports. Logs are optional and need extra device setup plus storage funds in <Link className="text-blue-700 underline" href="/budget/">Device and storage budgets</Link>. Changing an upload interval alone does not turn logs on.</p>
    <p>Unreported means no verified sample has arrived yet; check the device, its connection and its funds. Unavailable means the app could not read or verify reporting; check your connection and try again.</p>
    <a className="inline-block text-blue-700 underline" href="https://github.com/tyler-suifleet/suifleet/blob/main/docs/SERVERLESS_FLEET_DATA.md#native-deployment" target="_blank" rel="noreferrer">Integrator guide: device log collection and encrypted archive setup</a>
  </details>;
}
