"use client";

import { useState } from "react";
import { controlReason, type DeploymentControl } from "@/lib/deployment-control";
import { RecurringEditor } from "./RecurringWindowEditor";
import type { RecurringWindow, WeeklySlot } from "@/lib/recurring-window";

/** Pause, cancel and schedule/notice editor for one deployment. */
export function ControlEditor({ control, recurring = null, recurringSupported = false, canEdit, pending, onSave, onRecurring }: {
  control: DeploymentControl; recurring?: RecurringWindow | null; recurringSupported?: boolean; canEdit: boolean; pending: boolean;
  onSave: (c: DeploymentControl) => void; onRecurring?: (r: { timezone: string; slots: WeeklySlot[] } | null) => void;
}) {
  const [draft, setDraft] = useState(control);
  const [editing, setEditing] = useState(false);
  const send = (c: DeploymentControl) => {
    try { onSave(c); } catch (error) { alert(error instanceof Error ? error.message : String(error)); }
  };
  const dateFields = [["not_before_ms", "Not before"], ["expires_ms", "Expires"], ["window_start_ms", "Window start"], ["window_end_ms", "Window end"]] as const;
  return <div className="py-3 text-xs space-y-2 text-gray-700">
    <p role="status">{controlReason(control, Date.now(), recurring)}</p>
    <p>Pausing or cancelling stops devices that haven't started yet. Devices already updating finish; nothing is rolled back.</p>
    {(control.not_before_ms !== "0" || control.expires_ms !== "0" || control.window_start_ms !== "0" || control.notice_ms !== "0") && <p>Schedule: {[
      control.not_before_ms !== "0" && `starts ${displayTime(control.not_before_ms)}`,
      control.expires_ms !== "0" && `ends ${displayTime(control.expires_ms)}`,
      control.window_start_ms !== "0" && `daily window ${displayTime(control.window_start_ms)} – ${displayTime(control.window_end_ms)}`,
      control.notice_ms !== "0" && `${Number(control.notice_ms) / 60000} min notice`].filter(Boolean).join(" · ")}</p>}
    {canEdit && control.state !== 2 && <div className="flex gap-3">
      <button className="rounded border border-slate-300 px-2 py-1" disabled={pending} onClick={() => send({ ...control, state: control.state === 1 ? 0 : 1 })}>{control.state === 1 ? "Resume" : "Pause"}</button>
      <button disabled={pending} onClick={() => { if (confirm("Cancel this update for devices that haven't started? Devices already updating will finish.")) send({ ...control, state: 2 }); }}>Cancel update</button>
      <button className="rounded border border-slate-300 px-2 py-1" disabled={pending} onClick={() => setEditing(!editing)}>Edit schedule</button>
    </div>}
    {editing && <form className="flex flex-wrap gap-3" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
      {dateFields.map(([field, label]) => <label key={field}>{label} (UTC)
        <input className="block border p-1" type="datetime-local" step="1" placeholder="2026-11-01T02:00:00" title="Leave empty for no limit"
          value={draft[field] === "0" || Number.isNaN(new Date(Number(draft[field])).getTime()) ? "" : new Date(Number(draft[field])).toISOString().slice(0, 19)}
          onChange={(e) => setDraft({ ...draft, [field]: e.target.value ? String(Date.parse(`${e.target.value}Z`)) : "0" })} />
      </label>)}
      <label>Advance notice (seconds, 0–604800)<input className="block border p-1" type="number" min="0" max="604800" step="1" value={Number(draft.notice_ms) / 1000}
        onChange={(e) => setDraft({ ...draft, notice_ms: String(Number(e.target.value) * 1000) })} /></label>
      <button disabled={pending} type="submit">Save schedule</button>
    </form>}
    <RecurringEditor control={control} recurring={recurring} supported={recurringSupported}
      canEdit={canEdit && control.state !== 2 && !!onRecurring} pending={pending} onSave={(r) => onRecurring?.(r)} />
  </div>;
}
function displayTime(value: string) {
  if (value === "0") return "unset";
  const time = new Date(Number(value));
  return Number.isNaN(time.getTime()) ? "unknown" : time.toLocaleString();
}
