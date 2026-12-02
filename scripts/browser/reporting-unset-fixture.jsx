// Real useFleetReporting/useFleetDataConfig with a fleet that has no reporting configuration.
import React from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useFleetReporting, useFleetDataConfig } from "@/hooks/useFleetDataConfig";

export function useCurrentClient() { return {}; }
export function useFleetSelection() { return { fleet: { budgetId: "0x1", administrator: true }, identity: "fixture", supported: true }; }
export async function resolveFleetReporting() { return undefined; }
export const DATA_CONFIG = undefined;

function Probe() {
  const query = useFleetReporting(), config = useFleetDataConfig();
  return <p role="status">{query.isPending ? "pending" : query.isError ? `error: ${query.error?.message}` : `success data=${JSON.stringify(query.data)} config=${String(config)}`}</p>;
}
if (typeof document !== "undefined") {
  createRoot(document.getElementById("root")).render(<QueryClientProvider client={new QueryClient()}><Probe /></QueryClientProvider>);
}
