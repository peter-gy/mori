/**
 * A session that lived through lost connections shows what a new one does: a notebook
 * is edited, run and restarted while the network breaks at any point, against a host
 * that remembers few or many removals.
 */
import { describe, expect, it } from "@effect/vitest";
import { Arbitrary, Effect, Schema } from "effect";
import * as Session from "../src/Session.ts";
import { notebookId, serve, token } from "./fixtures.ts";
import type { Served } from "./fixtures.ts";

const Command = Schema.Literals([
  "edit",
  "create",
  "delete",
  "move",
  "configure",
  "run",
  "scratch",
  "restart",
  "stop",
  "drop",
  "pause",
]);
type Command = typeof Command.Type;

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const byId = <Item>(items: ReadonlyMap<string, Item>) =>
  Object.fromEntries([...items].sort(([a], [b]) => (a < b ? -1 : 1)));

/** Everything a state shows, without what belongs to one connection. */
const visible = (state: Session.NotebookState) => {
  return {
    phase: state.phase,
    notebook: state.notebook,
    document: state.document,
    analysis: Session.analysis(state),
    cells: byId(state.cells),
    runtime: state.runtime,
    runs: byId(state.runs),
    executions: byId(state.executions),
    outputs: byId(state.outputs),
    consoles: byId(state.consoles),
    variables: byId(state.variables),
    inputs: byId(state.inputs),
  };
};

/** Whether nothing the host works on is left. */
const idle = (state: Session.NotebookState) =>
  state.phase === "live" &&
  state.runtime?.state.status !== "starting" &&
  state.runtime?.state.status !== "stopping" &&
  [...state.runs.values()].every((run) => run.state.status === "completed");

const attach = async (served: Served) => {
  const session = new Session.NotebookSession(
    Session.connect({ url: served.url, token }).notebook(notebookId),
  );
  await session.ready;
  return session;
};

/** Sends one command as a client that reads the document as it is. */
const send = async (served: Served, editor: Session.NotebookSession, step: Command) => {
  const { client } = editor;
  const cells = Session.cells(editor.state);
  const cell = cells.at(-1);
  const base_etag = "*";
  switch (step) {
    case "edit":
      return (
        cell &&
        client.edit([
          {
            kind: "replace_cell",
            base_etag,
            cell: { id: cell.id, code: `let y${cell.version} = 1\nuse x` },
          },
        ])
      );
    case "create":
      return client.edit([
        {
          kind: "create_cell",
          cell: { id: `c${editor.state.document?.version}`, code: "use x" },
        },
      ]);
    case "delete":
      return (
        cell &&
        cells.length > 1 &&
        client.edit([{ kind: "delete_cell", id: cell.id, base_etag }])
      );
    case "move":
      return client.edit([
        { kind: "set_order", base_etag, order: cells.map(({ id }) => id).reverse() },
      ]);
    case "configure":
      return client.configure({
        base_etag,
        set: { width: editor.state.document?.version ?? 0 },
      });
    case "run":
      return client.run({ cells: cells.map(({ id }) => ({ id })) });
    case "scratch":
      return client.execute({ code: "show hi" });
    case "restart":
      return client.restart();
    case "stop":
      return client.stop();
    case "drop":
      return served.drop();
    case "pause":
      return pause(5);
  }
};

describe("a session over a network that breaks", () => {
  it.effect.prop(
    "shows what a new session shows once everything is quiet",
    {
      steps: Arbitrary.array(Arbitrary.schema(Command), { maxLength: 12 }),
      history: Arbitrary.schema(Schema.Literals([0, 2, 1000])),
    },
    ({ steps, history }) =>
      Effect.promise(async () => {
        const served = await serve(
          [
            ["a", "let x = 1"],
            ["b", "use x\nshow hi"],
          ],
          { host: { history } },
        );
        const open: Array<Session.NotebookSession> = [];
        try {
          const session = await attach(served);
          open.push(session);
          const editor = await attach(served);
          open.push(editor);
          await editor.client.start();
          for (const step of steps) {
            // A request whose connection breaks is not what this test is about.
            await Promise.race([
              Promise.resolve(send(served, editor, step)).catch(() => {}),
              pause(50),
            ]);
          }
          await session.waitFor(idle, 20_000);
          await pause(100);
          await session.waitFor(idle, 20_000);
          const fresh = await attach(served);
          open.push(fresh);
          await pause(50);
          expect(visible(session.state)).toEqual(visible(fresh.state));
        } finally {
          for (const session of open) {
            session.close();
          }
          await served.close();
        }
        return true;
      }),
    { timeout: 240_000, arbitrary: { runs: 40, seed: 7 } },
  );
});
