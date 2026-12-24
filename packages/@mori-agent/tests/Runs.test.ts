/** Which runs an agent's change counts as its own. */
import { expect, it } from "@effect/vitest";
import type { NotebookState } from "@mori/clients/Session";
import { Schemas } from "@mori/protocol/Schemas";
import { Schema } from "effect";
import * as Runs from "../src/Runs.ts";

const Run = Schema.decodeUnknownSync(Schema.toEncoded(Schemas.Run));
const Execution = Schema.decodeUnknownSync(Schema.toEncoded(Schemas.Execution));

type Origin = { readonly kind: "runtime" } | { readonly kind: "code"; code: string };

const state = (
  runs: ReadonlyArray<{
    readonly id: string;
    readonly key?: string;
    readonly origin: Origin;
    readonly cell: string;
  }>,
): Pick<NotebookState, "runs" | "requests" | "executions"> => ({
  runs: new Map(
    runs.map(({ id, origin }) => [
      id,
      Run({
        id,
        notebook_id: "n1",
        runtime_id: "rt1",
        origin,
        created_at: "2026-01-01T00:00:00Z",
        state: { status: "queued" },
      }),
    ]),
  ),
  requests: new Map(
    runs.flatMap(({ id, key }) => (key === undefined ? [] : [[id, key]])),
  ),
  executions: new Map(
    runs.map(({ id, cell }) => [
      `e-${id}`,
      Execution({
        id: `e-${id}`,
        run_id: id,
        runtime_id: "rt1",
        caused_by_id: null,
        cell_id: cell,
        code_fingerprint: "f1",
        created_at: "2026-01-01T00:00:00Z",
        state: { status: "queued" },
      }),
    ]),
  ),
});

it("counts its own runs and the runtime's reruns of the cells it reaches", () => {
  const runtime = { kind: "runtime" } as const;
  const code = { kind: "code", code: "1" } as const;
  const shown = state([
    { id: "earlier", origin: runtime, cell: "total" },
    { id: "mine", key: "agent-1", origin: code, cell: "other" },
    { id: "theirs", key: "person-1", origin: code, cell: "total" },
    { id: "rerun", origin: runtime, cell: "total" },
    { id: "elsewhere", origin: runtime, cell: "other" },
    { id: "unexplained", origin: code, cell: "total" },
  ]);
  expect(
    Runs.caused(shown, {
      before: new Set(["earlier"]),
      requestId: "agent-1",
      cells: new Set(["tax", "total"]),
    }).map((run) => run.id),
  ).toEqual(["mine", "rerun"]);
});

it("counts a rerun that was waiting as a commit arrived", () => {
  const origin = { kind: "runtime" } as const;
  const shown = state([{ id: "waiting", origin, cell: "total" }]);

  expect(
    Runs.caused(shown, {
      before: Runs.begun(shown),
      requestId: "agent-1",
      cells: new Set(["total"]),
    }).map((run) => run.id),
  ).toEqual(["waiting"]);
});
