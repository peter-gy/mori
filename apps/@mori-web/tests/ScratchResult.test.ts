import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { it } from "@effect/vitest";
import * as Snapshot from "@mori/view/Snapshot";
import { Effect } from "effect";
import {
  ScratchResult,
  scratchObservation,
} from "../src/views/database/ScratchResult.ts";

const target = { host: "sql", notebook: "authors" };
const request = { kind: "accepted", run: "preview" } as const;

const scratchRun = (
  id: string,
  outcome: "succeeded" | "failed",
  message: string | null,
): Snapshot.Run => ({
  id,
  origin: "code",
  cells: [],
  status: "completed",
  outcome,
  message,
  createdAt: 1000,
  startedAt: 1000,
  completedAt: 1004,
  executions: [id + "-scratch"],
  segments: [],
  requests: [],
});

const scratchExecution = (
  run: string,
  scratch: NonNullable<Snapshot.Execution["scratch"]>,
  outcome: "succeeded" | "failed",
): Snapshot.Execution => ({
  id: run + "-scratch",
  cell: null,
  run,
  engine: "sql",
  reads: [],
  status: "completed",
  outcome,
  createdAt: 1000,
  startedAt: 1000,
  completedAt: 1004,
  scratch,
});

const preview = {
  run: scratchRun("preview", "succeeded", null),
  execution: scratchExecution(
    "preview",
    { output: { mimetype: "text/plain", data: "Vienna 21" }, error: null },
    "succeeded",
  ),
};
const refused = "Persistent changes require a read-write workspace.";
const ddl = {
  run: scratchRun("ddl", "failed", refused),
  execution: scratchExecution("ddl", { output: null, error: null }, "failed"),
};

/** The live notebook with the scratch runs the host still retains. */
const live = (retained: ReadonlyArray<typeof preview>): Snapshot.Snapshot => ({
  ...Snapshot.empty,
  phase: "live",
  connection: "connected",
  operations: ["runtime.cancel"],
  runs: retained.map(({ run }) => run),
  executions: retained.map(({ execution }) => execution),
});

const props = (snapshot: Snapshot.Snapshot) => ({
  target,
  request,
  observation: scratchObservation(snapshot, request),
  connected: true,
  operations: ["runtime.cancel"],
  label: "Preview · up to 100 rows",
  after: null,
});

const cancel = HtmlLocator.role("button", { name: "Cancel" });

it.effect(
  "keeps a completed preview completed after a later scratch statement fails",
  () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(ScratchResult, props(live([preview])));
      scene
        .expect(Locator.text("Vienna 21"))
        .toExist()
        .expect(cancel)
        .toBeAbsent()
        .props(props(live([preview, ddl])))
        .expect(Locator.text("Vienna 21"))
        .toExist()
        .expect(cancel)
        .toBeAbsent()
        .expect(Locator.text(refused))
        .toBeAbsent();
    }),
);

it.effect("reports a preview the host no longer retains without offering Cancel", () =>
  Effect.gen(function* () {
    const scene = yield* HtmlScene.make(ScratchResult, props(live([preview])));
    scene
      .props(props(live([ddl])))
      .loaded("run", live([ddl]))
      .expect(Locator.text("Result is no longer available."))
      .toExist()
      .expect(cancel)
      .toBeAbsent()
      .expect(Locator.text("Running"))
      .toBeAbsent()
      .expect(HtmlLocator.role("button", { name: "Dismiss" }))
      .toExist();
  }),
);
