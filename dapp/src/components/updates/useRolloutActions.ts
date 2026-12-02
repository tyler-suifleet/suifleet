"use client";
// Gradual-rollout transactions shared by the New update flow and the Active
// rollouts cards. Moved from the former Rollouts page without changing the
// transaction builders or how confirmed decisions are read.
import { useEffect, useRef, useState } from "react";
import { useCurrentClient } from "@mysten/dapp-kit-react";
import { useQueryClient } from "@tanstack/react-query";
import { normalizeStructTag, normalizeSuiAddress } from "@mysten/sui/utils";
import type { Transaction } from "@mysten/sui/transactions";
import { useCurrentAccount } from "@/hooks/useCurrentAccount";
import { useFleetSelection } from "@/hooks/useFleetSelection";
import { useFleetTransaction } from "@/hooks/useFleetTransaction";
import { buildRolloutTx, rolloutAnnouncements, type RolloutInput } from "@/lib/rollout";
import { decisionMessage } from "@/lib/rollout-form";
import { deployment_manager_DeploymentCreatedBcs, deployment_manager_RolloutDecisionBcs } from "@/lib/fleet-protocol";
import { moveType } from "@/lib/deployment-manifest";

export type RolloutActions = ReturnType<typeof useRolloutActions>;

export function useRolloutActions() {
  const { fleet } = useFleetSelection();
  const client = useCurrentClient(); const account = useCurrentAccount();
  const cache = useQueryClient(); const submitting = useRef(false);
  const { mutateAsync, isPending } = useFleetTransaction();
  const [message, setMessage] = useState(""); const [created, setCreated] = useState("");
  const [selected, setSelectedId] = useState("");
  const [candidates, setCandidates] = useState<string[]>([]);
  const [error, setError] = useState(""); const [preparing, setPreparing] = useState(false);
  useEffect(() => { setSelectedId(""); setCandidates([]); setMessage(""); setCreated(""); setError(""); }, [account?.address, fleet?.id]);
  const select = (id: string) => { setSelectedId(id); setCandidates([]); };

  async function submit(build: () => Transaction | Promise<Transaction>, creating = false, target = selected) {
    if (submitting.current) throw Error("A transaction is already pending");
    submitting.current = true;
    setError(""); setPreparing(true);
    let confirmed = "";
    try {
      setMessage(""); const result = await mutateAsync({ transaction: await build() });
      confirmed = result.digest;
      const decisions = result.events.filter(e => normalizeStructTag(e.eventType) === normalizeStructTag(moveType("deployment_manager::RolloutDecision"))).map(e => deployment_manager_RolloutDecisionBcs.parse(e.bcs));
      const d = decisions.find(d => creating || normalizeSuiAddress(d.deployment_id) === normalizeSuiAddress(target));
      setMessage(d ? decisionMessage({ revision: BigInt(d.revision), cohort: BigInt(d.cohort), state: (["Active", "Paused", "Aborted", "Complete"] as const)[d.state], reason: d.reason, atMs: BigInt(d.at_ms), admitted: d.admitted }, candidates.length) : "Confirmed. Decision details unavailable; check the refreshed rollout before retrying.");
      if (creating) {
        const event = result.events.find(e => normalizeStructTag(e.eventType) === normalizeStructTag(moveType("deployment_manager::DeploymentCreated")));
        if (event || d) { const id = event ? deployment_manager_DeploymentCreatedBcs.parse(event.bcs).deployment_id : d!.deployment_id; setSelectedId(id); setCreated(id); }
      }
      setCandidates([]);
      await cache.invalidateQueries({ queryKey: ["deployments"] });
      await cache.invalidateQueries({ queryKey: ["rollout-overview"] });
      await cache.invalidateQueries({ queryKey: ["rollout"] });
    }
    catch (e) {
      if (confirmed) setMessage(`Confirmed, but the display could not refresh: ${e instanceof Error ? e.message : String(e)}. Check this rollout before creating another.`);
      else { setError(e instanceof Error ? e.message : String(e)); if (creating) throw e; }
    }
    finally { setPreparing(false); submitting.current = false; }
  }

  /** Creates the rollout record; no device starts until a batch is started. */
  const create = (input: RolloutInput) => submit(async () => buildRolloutTx(input, fleet ? undefined : await rolloutAnnouncements(client, account!.address, input.cohorts.flat()), fleet), true);

  return { selected, select, candidates, setCandidates, message, created, error, pending: isPending || preparing, submit, create, fleet };
}
