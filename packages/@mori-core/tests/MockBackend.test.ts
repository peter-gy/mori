import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Backend from "../src/Backend.ts";
import * as Document from "../src/Document.ts";
import * as Ids from "../src/Ids.ts";
import { cell, cellId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

it.effect("reports a mock run cancelled when interrupted before its first turn", () =>
  Effect.gen(function* () {
    const notebookId = Ids.notebook();
    const document = Document.make({ notebookId, cells: [cell("a", "let x = 1")] });
    const reports: Array<Backend.Event> = [];
    const backend = yield* MockBackend.make().backend({
      notebookId,
      document,
      report: (event) => {
        reports.push(event);
        return Effect.void;
      },
    });
    const runId = Ids.run();

    yield* backend.start(Ids.runtime(), undefined);
    yield* backend.runCells({ runId, document, cellIds: [cellId("a")] });
    yield* backend.interrupt;

    expect(reports.filter((event) => event._tag === "RunDone")).toEqual([
      Backend.Event.RunDone({ runId, outcome: "cancelled" }),
    ]);
  }),
);
