"use client";

import { MovedPage } from "@/components/MovedPage";

/** Deployments is now part of Updates; old links keep their query and hash. */
export default function DeploymentsMoved() {
  return <MovedPage title="Deployments" to="/updates/" label="Updates" />;
}
