"use client";

import { MovedPage } from "@/components/MovedPage";

/** Device and storage funds now live in Billing. */
export default function BudgetMoved() {
  return <MovedPage title="Device and storage budgets" to="/billing/" hash="#funds" label="Billing → Funds for your devices" />;
}
