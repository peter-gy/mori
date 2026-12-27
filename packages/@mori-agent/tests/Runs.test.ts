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
    runs.flatMap(({ id, key }) => (key === undefined ? [] : [[key, id]])),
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

const runtime = { kind: "runtime" } as const;
const ids = (shown: ReturnType<typeof state>, change: Runs.Change) =>
  Runs.caused(shown, change).map((run) => run.id);

it("counts an edit's own runs and the reruns no request explains", () => {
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
    ids(shown, {
      requestId: "agent-1",
      edit: { before: new Set(["earlier"]), cells: new Set(["tax", "total"]) },
    }),
  ).toEqual(["mine", "rerun"]);
});

it("counts for a commit only the run that names it, also one that waited", () => {
  const shown = state([
    { id: "waiting", key: "person-1", origin: runtime, cell: "total" },
    { id: "rerun", origin: runtime, cell: "total" },
  ]);
  const joined = {
    ...shown,
    requests: new Map([...shown.requests, ["agent-1", "waiting"]]),
  };

  expect(ids(shown, { requestId: "agent-1" })).toEqual([]);
  expect(ids(joined, { requestId: "agent-1" })).toEqual(["waiting"]);
});
