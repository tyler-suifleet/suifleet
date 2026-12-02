"use client";

import { MovedPage } from "@/components/MovedPage";

/** Rollouts is now part of Updates; old links keep their query and hash. */
export default function RolloutsMoved() {
  return <MovedPage title="Rollouts" to="/updates/" label="Updates" />;
}
