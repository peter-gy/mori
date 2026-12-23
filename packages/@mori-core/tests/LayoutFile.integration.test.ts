/**
 * Edits of one canvas file from processes that share only the file, as the gateway and
 * `mori agent` do.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as LayoutFile from "../src/LayoutFile.ts";

const run = NodeUtil.promisify(NodeChildProcess.execFile);
const worker = NodePath.join(import.meta.dirname, "LayoutFile.worker.ts");

it.live("keeps every edit that three processes make at once", () =>
  Effect.gen(function* () {
    const project = yield* Effect.acquireRelease(
      Effect.promise(() =>
        NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-layout-")),
      ),
      (path) => Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
    );
    const writers = ["a", "b", "c"];
    const printed = yield* Effect.promise(() =>
      Promise.all(
        writers.map((writer) =>
          run("bun", [worker, project, "budget.py", writer, "25"]),
        ),
      ),
    );
    assert.deepStrictEqual(
      printed.map(({ stdout }) => stdout),
      ["25", "25", "25"],
    );

    const { canvas } = yield* LayoutFile.read(project, "budget.py");
    assert.deepStrictEqual(
      Object.keys(canvas.positions).sort(),
      writers
        .flatMap((writer) => Array.from({ length: 25 }, (_, at) => `${writer}-${at}`))
        .sort(),
    );
    assert.deepStrictEqual(
      yield* Effect.promise(() => NodeFs.readdir(NodePath.join(project, "layouts"))),
      ["budget.canvas.json"],
    );
  }).pipe(Effect.scoped),
);
