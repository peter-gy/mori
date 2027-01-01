/**
 * Follows, edits and runs documents from anywhere that has `fetch`.
 *
 * It answers promises, so a program can load it as a bundle with an `effect` of its own.
 *
 * @module
 */
import { Effect } from "effect";
import * as Client from "mori/clients/Client";
import * as Edit from "mori/clients/Edit";
import * as Freshness from "mori/clients/Freshness";
import * as Session from "mori/clients/Session";
import type { MediaOutput } from "mori/protocol/Schemas";

/** What a cell shows. */
export interface Shown {
  readonly status: Freshness.Freshness["status"];
  readonly media: MediaOutput | null;
}

/** Follows a document until its session closes. */
export const follow = async (connection: Session.Connection, id: string) => {
  const session = new Session.NotebookSession(Session.connect(connection).notebook(id));
  await session.ready;
  return session;
};

/** Replaces the code of a cell that nobody changed since the session read it. */
export const edit = async (
  session: Session.NotebookSession,
  id: string,
  code: string,
) => {
  const change = { kind: "replace_cell", cell: { id, code } } as const;
  await Effect.runPromise(Edit.apply(session, [change]));
};

/** Runs a cell as the session shows it, and answers the id of the run. */
export const run = async (session: Session.NotebookSession, id: string) => {
  await Effect.runPromise(Session.readyRuntime(session));
  const cells = Session.revisions(session.state, [id]);
  const accepted = await Effect.runPromise(
    Client.answer((signal) => session.client.run({ cells, signal })),
  );
  return accepted.id;
};

/** What a cell shows now, and whether that is still current. */
export const show = ({ state }: Session.NotebookSession, id: string): Shown => {
  const cell = Freshness.compute(state).get(id);
  if (cell === undefined || cell.status === "unexecuted") {
    return { status: "unexecuted", media: null };
  }
  const { output } = Session.results(state, cell.executionId);
  return { status: cell.status, media: output?.media ?? null };
};
