"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { NETWORK } from "@/lib/constants";
import { estimate, formatToken, MIST_PER_SUI, type Estimate } from "@/lib/network-costs";
import { retentionEpochs } from "@/lib/fleet-settings-cost";
import Link from "next/link";
import { CardFunding, DEFAULT_ESTIMATE, DepositForm } from "@/components/FleetBudget";
import { onrampProvider } from "@/lib/onramp";
import { useCostQuote } from "@/hooks/useCostQuote";
import { displaySui } from "@/lib/onboarding";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1f6fd1]";
/** Console accent; #1f6fd1 is its darker shade wherever text sits on or in it (WCAG AA). */
const ACCENT = "#4DA2FF";
const MIB = 1024 * 1024;
const THUMB = "[&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:bg-[#1f6fd1] [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:h-5 [&::-moz-range-thumb]:w-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-white [&::-moz-range-thumb]:bg-[#1f6fd1] disabled:[&::-webkit-slider-thumb]:bg-slate-400 disabled:[&::-moz-range-thumb]:bg-slate-400";
/** Walrus will not store a file further ahead than this many storage periods. */
const MAX_STORAGE_EPOCHS = 53;

type Choice = { label: string; value: number };
export const HEALTH_CHOICES: Choice[] = [{ label: "Off", value: 0 }, { label: "Daily", value: 31 }, { label: "Hourly", value: 731 }];
export const LOG_CHOICES: Choice[] = [{ label: "Off", value: 0 }, { label: "Weekly", value: 5 }, { label: "Daily", value: 31 }];
export const KEEP_CHOICES: Choice[] = [{ label: "1 week", value: 7 }, { label: "1 month", value: 30 }, { label: "3 months", value: 90 }, { label: "1 year", value: 365 }, { label: "2 years", value: 730 }];
/** The planner covers fleets up to this size; larger fleets get a quote. */
export const MAX_PLAN_DEVICES = 10_000;
export const MAX_PLAN_MONTHS = 24;

/** Round up to 0.0001 so the figure shown and the amount deposited are the same number. */
const STEP = MIST_PER_SUI / BigInt(10_000);
const roundUp = (value: bigint) => (value + STEP - BigInt(1)) / STEP * STEP;
const wal = (frost: bigint) => displaySui(roundUp(frost)).replace(/ SUI$/, " WAL");
export const usd = (value: number) => value < 0.01 && value > 0 ? "< $0.01" : `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * The whole funding block: planner, the deposit prefilled with its estimate, an
 * optional card purchase and one link to the full funds page. Get Started and
 * Billing render this same component.
 */
export function FundingSection({ defaultDevices, onEstimate }: { defaultDevices: number; onEstimate?: (estimate: Estimate | undefined) => void }) {
  const [plan, setPlan] = useState<Estimate>();
  const update = useCallback((value: Estimate | undefined) => { setPlan(value); onEstimate?.(value); }, [onEstimate]);
  return <div className="space-y-5 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
    <FundingPlanner defaultDevices={defaultDevices} onEstimate={update} />
    <DepositForm compact suggestedMist={plan?.suiDepositMist} />
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-slate-100 pt-4 text-sm">
      {onrampProvider().provider ? <details className="text-slate-700">
        <summary className={`cursor-pointer select-none font-medium text-[#1f6fd1] ${FOCUS}`}>Buy SUI by card</summary>
        <div className="mt-2"><CardFunding asset="SUI" amount={plan ? formatToken(plan.suiDepositMist) : "1"} /></div>
      </details> : <span />}
      <Link className={`font-medium text-[#1f6fd1] underline-offset-2 hover:underline ${FOCUS}`} href="/billing/#funds">Manage funds and spending limits on Billing</Link>
    </div>
  </div>;
}

export interface Plan { devices: number; months: number; health: number; logs: number; keep: number }

/** The estimator inputs for a plan; every field the planner does not show keeps the Budgets page default. */
/** Storage periods follow the network whose Walrus prices are used (two weeks on Mainnet, one day on Testnet). */
export function planInput(plan: Plan, pricedNetwork: string = NETWORK) {
  const uploads = LOG_CHOICES[plan.logs].value;
  return {
    ...DEFAULT_ESTIMATE,
    devices: plan.devices,
    months: plan.months,
    healthSummariesPerDeviceMonth: HEALTH_CHOICES[plan.health].value,
    dataUploadsPerDeviceMonth: uploads,
    dataBytesPerDeviceMonth: uploads * MIB,
    serverlessData: !!DEFAULT_ESTIMATE.serverlessData && uploads > 0,
    storageEpochs: Math.min(MAX_STORAGE_EPOCHS, retentionEpochs(KEEP_CHOICES[plan.keep].value, pricedNetwork)),
    // Logs kept longer than Walrus's single purchase are renewed; storage is priced for the whole period.
    dataRetentionEpochs: retentionEpochs(KEEP_CHOICES[plan.keep].value, pricedNetwork),
  };
}

/**
 * A few plain choices with defaults, and one estimated total. The Budgets page
 * keeps the full estimator and its cost breakdown; both use the same estimate().
 */
export function FundingPlanner({ defaultDevices, onEstimate }: { defaultDevices: number; onEstimate?: (estimate: Estimate | undefined) => void }) {
  const { quote } = useCostQuote();
  // Devices follows the fleet's size until the customer moves the slider.
  const [devices, setDevices] = useState<number>();
  const [months, setMonths] = useState(3);
  const [health, setHealth] = useState(1);
  const [logs, setLogs] = useState(1);
  const [keep, setKeep] = useState(1);
  const plan: Plan = { devices: devices ?? Math.min(MAX_PLAN_DEVICES, Math.max(1, defaultDevices)), months, health, logs, keep };
  const result = useMemo(() => {
    try {
      const value = estimate(planInput({ devices: plan.devices, months, health, logs, keep }, pricingNetwork(quote)), quote);
      return { estimate: { ...value, suiDepositMist: roundUp(value.suiDepositMist), walDepositFrost: roundUp(value.walDepositFrost) } };
    } catch (error) { return { error: (error as Error).message }; }
  }, [plan.devices, months, health, logs, keep, quote]);
  useEffect(() => { onEstimate?.(result.estimate); }, [result, onEstimate]);
  const shown = result.estimate;
  return <div className="space-y-5">
    <div>
      <h3 className="text-lg font-semibold text-slate-900">Plan your device costs</h3>
      <p className="text-sm text-slate-500">Move the sliders or type a number; the total updates as you go.</p>
    </div>
    <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
      <NumberSlider id="plan-devices" label="Devices" unit={plan.devices === 1 ? "device" : "devices"} max={MAX_PLAN_DEVICES} value={plan.devices} onChange={setDevices} log />
      <NumberSlider id="plan-months" label="Months to cover" unit={months === 1 ? "month" : "months"} max={MAX_PLAN_MONTHS} value={months} onChange={setMonths} />
      <Slider id="plan-health" label="Health reports" min={0} max={2} value={health} text={HEALTH_CHOICES[health].label} onChange={setHealth} ticks={HEALTH_CHOICES} />
      <Slider id="plan-logs" label="Log uploads" min={0} max={2} value={logs} text={LOG_CHOICES[logs].label} onChange={setLogs} ticks={LOG_CHOICES} />
      <Slider id="plan-keep" label="Keep logs for" min={0} max={KEEP_CHOICES.length - 1} value={keep} text={logs === 0 ? "Not needed" : KEEP_CHOICES[keep].label} onChange={setKeep} ticks={KEEP_CHOICES} disabled={logs === 0} />
    </div>
    {result.error && <p role="alert" className="text-sm text-red-800">{result.error}</p>}
    {shown && <div className="rounded-xl border border-[#4DA2FF]/40 bg-gradient-to-br from-blue-50 to-white p-4 sm:p-5" aria-live="polite">
      <p className="text-sm font-medium text-slate-600">Estimated cost for {months} {months === 1 ? "month" : "months"}</p>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-slate-900">
        <span className="text-3xl font-semibold tracking-tight" data-testid="plan-sui">{displaySui(shown.suiDepositMist)}</span>
        <span className="text-slate-500">+</span>
        <span className="text-xl font-semibold" data-testid="plan-wal">{wal(shown.walDepositFrost)}</span>
        <span className="rounded-full bg-white px-2.5 py-0.5 text-sm font-medium text-slate-700 ring-1 ring-slate-200">≈ {usd(shown.usd.total)}</span>
      </p>
      <p className="mt-2 text-sm text-slate-600">SUI covers device activity; WAL covers file and log storage. Your wallet shows the exact amount before you approve.</p>
    </div>}
  </div>;
}

/** Whose Walrus prices the quote carries: live prices are the connected network's, the fallback is Mainnet's. */
const pricingNetwork = (quote?: Estimate["quote"]) => quote && /\(live\)$/.test(quote.walrusSource) ? quote.network : "mainnet";

/** Slider position for a value; device counts use a logarithmic track so 1 to 10,000 stays usable. */
const STEPS = 1000;
const toPosition = (value: number, max: number, log?: boolean) => log ? Math.round(Math.log10(value) / Math.log10(max) * STEPS) : value;
function fromPosition(position: number, max: number, log?: boolean) {
  if (!log) return position;
  const raw = 10 ** (position / STEPS * Math.log10(max));
  // Round to two significant figures so the slider lands on tidy numbers (1, 2 … 95, 100, 110 … 9,500, 10,000).
  const unit = raw < 100 ? 1 : 10 ** (Math.floor(Math.log10(raw)) - 1);
  return Math.min(max, Math.max(1, Math.round(raw / unit) * unit));
}

/** A whole-number slider with a typed box beside it; typing is clamped to 1…max when the box loses focus. */
function NumberSlider({ id, label, unit, max, value, onChange, log }: {
  id: string; label: string; unit: string; max: number; value: number; onChange: (value: number) => void; log?: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  const commit = (text: string) => {
    const n = Math.round(Number(text.replace(/[,\s]/g, "")));
    if (Number.isFinite(n) && n > 0) onChange(Math.min(max, n));
    setDraft(undefined);
  };
  const position = toPosition(value, max, log), top = log ? STEPS : max;
  const low = log ? 0 : 1, fill = top > low ? (position - low) / (top - low) * 100 : 0;
  return <div>
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={id} className="text-sm font-medium text-slate-700">{label}</label>
      <span className="flex items-center gap-1.5 text-sm text-slate-600">
        <input aria-label={`${label}, typed`} inputMode="numeric" className={`w-24 rounded-lg border border-slate-300 px-2 py-0.5 text-right font-semibold text-slate-900 ${FOCUS}`}
          value={draft ?? value.toLocaleString("en-US")} onChange={(event) => setDraft(event.target.value)}
          onBlur={(event) => commit(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") commit((event.target as HTMLInputElement).value); }} />
        {unit}
      </span>
    </div>
    <input id={id} type="range" min={low} max={top} step={1} value={position} aria-valuetext={`${value.toLocaleString("en-US")} ${unit}`}
      onChange={(event) => onChange(fromPosition(Number(event.target.value), max, log))}
      style={{ background: `linear-gradient(to right, ${ACCENT} ${fill}%, #e2e8f0 ${fill}%)` }}
      className={`mt-3 block h-2 w-full cursor-pointer appearance-none rounded-full ${THUMB} ${FOCUS}`} />
    <div aria-hidden className="mt-1.5 flex justify-between text-xs text-slate-500"><span>1</span><span>{max.toLocaleString("en-US")}</span></div>
  </div>;
}

function Slider({ id, label, min, max, value, text, onChange, ticks, disabled }: {
  id: string; label: string; min: number; max: number; value: number; text: string; onChange: (value: number) => void; ticks?: Choice[]; disabled?: boolean;
}) {
  const fill = max > min ? (value - min) / (max - min) * 100 : 0;
  return <div>
    <div className="flex items-center justify-between gap-2">
      <label htmlFor={id} className="text-sm font-medium text-slate-700">{label}</label>
      <output htmlFor={id} className={`rounded-full px-2.5 py-0.5 text-sm font-semibold ${disabled ? "bg-slate-100 text-slate-600" : "bg-blue-50 text-[#185bb0]"}`}>{text}</output>
    </div>
    <input id={id} type="range" min={min} max={max} step={1} value={value} disabled={disabled} aria-valuetext={text}
      onChange={(event) => onChange(Number(event.target.value))}
      style={{ background: disabled ? "#e2e8f0" : `linear-gradient(to right, ${ACCENT} ${fill}%, #e2e8f0 ${fill}%)` }}
      className={`mt-3 block h-2 w-full cursor-pointer appearance-none rounded-full disabled:cursor-not-allowed ${THUMB} ${FOCUS}`} />
    {ticks && <div aria-hidden className="mt-1.5 flex justify-between text-xs text-slate-500">{ticks.map((tick) => <span key={tick.label}>{tick.label}</span>)}</div>}
  </div>;
}
