"use client";

import { MovedPage } from "@/components/MovedPage";

/** Deploy software is now part of Updates; old links keep their query and hash. */
export default function FirmwareMoved() {
  return <MovedPage title="Deploy software" to="/updates/" label="Updates" />;
}
