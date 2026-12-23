import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import type * as Backend from "../src/Backend.ts";
import * as Cells from "../src/Cells.ts";
import * as Document from "../src/Document.ts";
import type * as Engine from "../src/Engine.ts";
import * as Ids from "../src/Ids.ts";
import { Schemas } from "../src/Protocol.ts";

const engine: Engine.Engine = {
  kind: "quiet",
  name: "Quiet",
  description: "Cells that do nothing",
  language: "plaintext",
  logos: [],
  extensions: ["quiet"],
  guides: { host: { title: "Quiet", body: "" }, cells: "" },
  load: () => Promise.reject(new Error("The test holds the backend itself")),
};

const nothing: Cells.Done = { result: { status: "cancelled" }, updated: [] };

const session: Cells.Session<Cells.Cell> = {
  run: () => Effect.succeed(nothing),
  load: () => Effect.succeed(nothing),
  export: () => Effect.succeed(nothing),
  assign: () => Effect.void,
  forget: () => Effect.void,
  read: () => Effect.succeed(null),
};

/** A backend whose launches the test takes part in, with what it reported. */
const setup = Effect.fnUntraced(function* (
  launched: (context: Cells.Launch<Cells.Cell>) => void = () => undefined,
) {
  const reports: Array<Backend.Event> = [];
  const launches: Array<Cells.Launch<Cells.Cell>> = [];
  const notebookId = Schemas.NotebookId.make("n1");
  const backend = yield* Cells.backend(
    engine,
    {
      comment: "#",
      parse: () => ({ defs: [], reads: [], error: null, form: null }),
      launch: (context) =>
        Effect.sync(() => {
          launches.push(context);
          launched(context);

          return session;
        }),
      forms: { accepts: () => false, load: () => "", export: () => "" },
    },
    { onCellChange: "autorun" },
  )({
    notebookId,
    document: Document.make({ notebookId, cells: [] }),
    report: (event) =>
      Effect.sync(() => {
        reports.push(event);
      }),
  });
  const start = Effect.gen(function* () {
    const id = Ids.runtime();

    yield* backend.start(id, undefined);
    yield* Effect.repeat(Effect.yieldNow, { times: 20 });

    return id;
  });

  return { reports, launches, start };
});

it.live("lets nothing a lost session says reach the runtime that replaced it", () =>
  Effect.gen(function* () {
    const { reports, launches, start } = yield* setup();
    const first = yield* start;

    launches[0]?.reset("lost");
    // The session's process ends as well, before and after the replacement starts.
    launches[0]?.exit("late");
    const second = yield* start;

    launches[0]?.exit("later");
    launches[0]?.reset("latest");
    yield* Effect.repeat(Effect.yieldNow, { times: 20 });
    expect(
      reports.map((event) => [event._tag, "runtimeId" in event ? event.runtimeId : ""]),
    ).toEqual([
      ["Running", first],
      ["Reset", first],
      ["Running", second],
    ]);
  }).pipe(Effect.scoped),
);

it.live("reports a session that ended as it launched as exited alone", () =>
  Effect.gen(function* () {
    const { reports, start } = yield* setup((context) => context.exit("gone"));

    yield* start;
    expect(reports.map((event) => event._tag)).toEqual(["Exited"]);
  }).pipe(Effect.scoped),
);
