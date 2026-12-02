"use client";

import { useSyncExternalStore } from "react";
import { historySnapshot, subscribeHistory } from "@/lib/event-history";

/** Quiet note when older activity could not be read. */
export function HistoryStatus() {
  const message = useSyncExternalStore(subscribeHistory, historySnapshot, () => "");
  return <HistoryStatusView message={message} />;
}

/** Presentation is separate so disclosure behavior can be checked without network or wallet fixtures.
 * Customers see one plain sentence, and only when records may really be missing:
 * internal cache/storage notes (nothing lost in this tab) are not shown. */
export function HistoryStatusView({ message }: { message: string }) {
  if (!/pruned|incomplete|unavailable before/i.test(message)) return null;
  return <footer className="mt-10 border-t border-slate-200 pt-3 text-xs text-slate-500" data-history={message}>
    Older activity may not be shown. Your devices, settings and current updates are not affected.
  </footer>;
}
