import { utc } from '@/lib/device-services';
import { decisionMessage } from '@/lib/rollout-form';
import type { RolloutDecisionView } from '@/lib/rollout-progress';

export function DecisionAudit({ history, revision, names }: { history: { decisions: RolloutDecisionView[]; complete: boolean; missing: string[]; pruned: boolean }; revision: bigint; names?: Map<string, string> }) {
  return <>
    <ul>{history.decisions.map(d => <li key={d.revision.toString()} className="text-xs">
      #{d.revision.toString()} · {utc(d.atMs)} · {d.state} · cohort {(d.cohort + BigInt(1)).toString()} · {decisionMessage(d)}
      {d.admitted.map(id => <span key={id}> · {names?.get(id) ?? `Unnamed device ${id.slice(0, 8)}…`}</span>)}
    </li>)}</ul>
    <p className="text-xs">{history.complete ? `Decision history complete: revisions 1–${revision}.` : <>
      Some history could not be loaded: revisions {history.missing.join(', ')}. {history.pruned ? 'This connection no longer keeps older history.' : 'No saved record was found for them.'}
    </>} <a href="/settings/#connection-history">Why history can be incomplete</a></p>
  </>;
}
