"use client";

import { MovedPage } from "@/components/MovedPage";

/** Access policies now live in the Software library. */
export default function AccessMoved() {
  return <MovedPage title="Access policies" to="/components/" hash="#access" label="Software library → Who can open private releases" />;
}
