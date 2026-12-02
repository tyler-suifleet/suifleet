"use client";

import { MovedPage } from "@/components/MovedPage";

/** Plan capacity is shown on Billing. */
export default function EntitlementsMoved() {
  return <MovedPage title="Device capacity" to="/billing/" label="Billing" />;
}
