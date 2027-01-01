/**
 * Edits, runs and reads chart documents from anywhere that has `fetch`.
 *
 * It knows the host by its URL and token alone, and imports none of its modules.
 *
 * @module
 */
import { Effect } from "effect";
import * as Client from "mori/clients/Client";
import * as Edit from "mori/clients/Edit";
import * as Freshness from "mori/clients/Freshness";
import * as Session from "mori/clients/Session";
import type { MediaOutput } from "mori/protocol/Schemas";
import * as Chart from "./Chart.ts";

export interface Connection {
  readonly url: string;
  readonly token: string;
  /** Sends each request. Defaults to `globalThis.fetch`. */
  readonly fetch?: typeof fetch;
}

/** What a document's chart cell shows. */
export interface Shown {
  /** `unexecuted`, `queued`, `running`, `current`, or `outdated`. */
  readonly status: string;
  readonly media: MediaOutput | null;
  /** Why the latest run drew no chart. */
  readonly error: string | null;
}

const connect = (connection: Connection, id: string) =>
  Session.connect({
    ...connection,
    attachment: { kind: "app", name: "charts" },
  }).notebook(id);

/** Follows a document until its session closes. */
export const follow = async (connection: Connection, id: string) => {
  const session = new Session.NotebookSession(connect(connection, id));
  try {
    await session.ready;
    return session;
  } catch (error) {
    session.close();
    throw error;
  }
};

/** Replaces the code of a cell that nobody changed since the session read it. */
export async function write(
  session: Session.NotebookSession,
  name: Chart.Cell,
  code: string,
): Promise<void> {
  await Effect.runPromise(
    Edit.apply(session, [
      { kind: "replace_cell", cell: { id: Chart.cells[name], code } },
    ]),
  );
}

/**
 * Queues a run of cells as the session shows them, by default of all, and answers its id.
 *
 * The run names each cell with the etag the session read. The host refuses it when one of
 * them has changed since.
 */
export async function run(
  session: Session.NotebookSession,
  names: ReadonlyArray<Chart.Cell> = ["query", "chart"],
): Promise<string> {
  await Effect.runPromise(Session.readyRuntime(session, { start: false }));
  const ids = names.map((name) => Chart.cells[name]);
  const { id } = await Effect.runPromise(
    Client.answer((signal) =>
      session.client.run({ cells: Session.revisions(session.state, ids), signal }),
    ),
  );
  return id;
}

/** What the document's chart shows now. */
export function show(state: Session.NotebookState): Shown {
  const freshness = Freshness.compute(state).get(Chart.cells.chart);
  const { completed } = Freshness.cellExecutions(state.executions);
  const chart = completed.get(Chart.cells.chart);
  const errors = [...completed.values()].flatMap((execution) =>
    execution.state.status === "completed" && execution.state.outcome.kind === "failed"
      ? [execution.state.outcome.error.message]
      : [],
  );
  return {
    status: freshness?.status ?? "unexecuted",
    media:
      chart === undefined
        ? null
        : (Session.results(state, chart.id).output?.media ?? null),
    error: errors[0] ?? null,
  };
}
