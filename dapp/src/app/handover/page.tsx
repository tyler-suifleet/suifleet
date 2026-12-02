"use client";

import { MovedPage } from "@/components/MovedPage";

/** Fleet handover now lives in Settings → Advanced. */
export default function HandoverMoved() {
  return <MovedPage title="Administration" to="/settings/" hash="#advanced" label="Settings → Advanced → Transfer fleet ownership" />;
}
