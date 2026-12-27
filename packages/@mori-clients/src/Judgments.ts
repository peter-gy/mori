/**
 * What a client concludes about each cell of a notebook from what its host published.
 *
 * {@link of} derives everything at once for one state of a session, which the agent's
 * tools, the auditor and links read. The web app's snapshots derive the same judgments
 * with the functions behind it, and reuse what did not change.
 *
 * @example
 * ```ts
 * import * as Judgments from "@mori/clients/Judgments";
 *
 * const { freshness, needs } = Judgments.of(session.state);
 *
 * freshness.get("total"); // { status: "outdated", reason: "edited", ... }
 * needs.stale; // ["price", "total"]
 * ```
 *
 * @module
 */
import * as Freshness from "./Freshness.ts";
import * as Graph from "./Graph.ts";
import * as Session from "./Session.ts";
import * as Stale from "./Stale.ts";

/** Reads each cell's syntax, freshness and residency, and which cells need a run. */
export function of(state: Session.NotebookState) {
  const freshness = Freshness.compute(state);
  const residency = Freshness.residency(state);
  const descriptions = Session.describe(state);
  const ordered = Session.cells(state);
  const analyzed = Session.analysis(state);
  const graph = Graph.build(
    ordered.map((cell) => cell.id),
    analyzed,
  );
  const needs = Stale.of(ordered, {
    freshness,
    residency,
    descriptions,
    nodes:
      analyzed === null ? null : new Map(graph.nodes.map((node) => [node.id, node])),
    latest: Freshness.cellExecutions(state.executions).current,
  });

  return { freshness, residency, descriptions, needs };
}
