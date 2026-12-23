/** What the agent keeps and writes on this machine's disk. */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Files from "../src/Files.ts";
import * as Local from "../src/Local.ts";
import * as Reads from "../src/Reads.ts";

const directory = Effect.acquireRelease(
  Effect.promise(() => NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-local-"))),
  (path) => Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
);

/** Records that the agent read `cell`. */
const saw = (cell: string) => (read: Reads.Read) => ({
  ...read,
  cells: { ...read.cells, [cell]: "e1" },
});

it.effect("replaces a file only when told to", () =>
  Effect.gen(function* () {
    const path = NodePath.join(yield* directory, "orders.parquet");
    const files = yield* Files.Service;
    const write = (text: string, overwrite: boolean) =>
      files.write(path, new TextEncoder().encode(text), { overwrite });
    const read = Effect.promise(() => NodeFs.readFile(path, "utf8"));

    yield* write("first", false);
    const refused = yield* Effect.flip(write("second", false));
    expect(refused.next).toContain("overwrite");
    expect(yield* read).toBe("first");
    yield* write("third", true);
    expect(yield* read).toBe("third");
  }).pipe(Effect.scoped, Effect.provide(Local.files)),
);

it.effect("keeps what calls that run side by side read", () =>
  Effect.gen(function* () {
    const path = NodePath.join(yield* directory, "reads", "agent.json");
    // Each `mori agent` call builds the service on the same file, as these two do.
    const one = yield* Reads.Service.pipe(Effect.provide(Local.reads(path)));
    const other = yield* Reads.Service.pipe(Effect.provide(Local.reads(path)));
    yield* one.update("sql", saw("since"));
    yield* other.update("js", saw("growth"));
    yield* one.update("sql", saw("monthly"));
    yield* other.see(["guide"]);

    expect((yield* other.get("sql")).cells).toEqual({ since: "e1", monthly: "e1" });
    expect((yield* one.get("js")).cells).toEqual({ growth: "e1" });
    expect([...(yield* one.seen)]).toEqual(["guide"]);
  }).pipe(Effect.scoped),
);
