/** What the agent keeps and writes on this machine's disk. */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as Observed from "@mori/core/testing/Observed";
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
    const nowhere = NodePath.join(path, "none.parquet");
    const lost = yield* Effect.flip(
      files.write(nowhere, new Uint8Array(1), { overwrite: false }),
    );
    expect(lost.problem.detail).toContain(`'${nowhere}'`);
    yield* write("third", true);
    expect(yield* read).toBe("third");
  }).pipe(Effect.scoped, Effect.provide(Local.files)),
);

it.effect("leaves the file as it was when an export fails half way", () =>
  Effect.gen(function* () {
    const folder = yield* directory;
    const path = NodePath.join(folder, "orders.parquet");
    yield* Effect.promise(() => NodeFs.writeFile(path, "first"));
    // A process that may write files of 1 KiB at most runs out while it writes this one.
    const script = `
      import * as Observed from "@mori/core/testing/Observed";
import { Effect } from "effect";
      import * as Files from "./src/Files.ts";
      import * as Local from "@mori/agent/Local";
      process.on("SIGXFSZ", () => {});
      const write = Effect.flatMap(Files.Service, (files) =>
        files.write(${JSON.stringify(path)}, new Uint8Array(1_000_000), { overwrite: true }));
      const { outcome } = await Effect.runPromise(Effect.flip(write).pipe(Effect.provide(Local.files)));
      process.stdout.write(outcome);
    `;
    const outcome = yield* Effect.promise(
      () =>
        new Promise<string>((resolve) => {
          NodeChild.execFile(
            "sh",
            ["-c", 'ulimit -f 2; exec bun -e "$0"', script],
            { cwd: NodePath.join(import.meta.dirname, "..") },
            (error, stdout, stderr) => resolve(error === null ? stdout : stderr),
          );
        }),
    );

    expect(outcome).toBe("refused");
    expect(yield* Effect.promise(() => NodeFs.readFile(path, "utf8"))).toBe("first");
    expect(yield* Effect.promise(() => NodeFs.readdir(folder))).toEqual([
      "orders.parquet",
    ]);
  }).pipe(Effect.scoped),
);

it.effect("answers where a relative path leads", () =>
  Effect.gen(function* () {
    const path = NodePath.join(yield* directory, "orders.parquet");
    const files = yield* Files.Service;
    const written = yield* files.write(
      NodePath.relative(process.cwd(), path),
      new Uint8Array(1),
      { overwrite: false },
    );
    expect(written).toBe(path);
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

it.live("keeps what processes that write at once read", () =>
  Effect.gen(function* () {
    const path = NodePath.join(yield* directory, "reads", "agent.json");
    const script = (cell: number) => `
      import * as Observed from "@mori/core/testing/Observed";
import { Effect } from "effect";
      import * as Local from "@mori/agent/Local";
      import * as Reads from "@mori/agent/Reads";
      const record = Effect.flatMap(Reads.Service, (reads) =>
        Effect.forEach(Array.from({ length: 40 }, (_, index) => index), (index) =>
          reads.update("sql", (read) => ({
            ...read,
            cells: { ...read.cells, ["c${cell}-" + index]: "e1" },
          }))));
      await Effect.runPromise(record.pipe(Effect.provide(Local.reads(${JSON.stringify(path)}))));
    `;
    yield* Effect.promise(() =>
      Promise.all(
        [1, 2, 3].map(
          (cell) =>
            new Promise<void>((resolve, reject) => {
              NodeChild.execFile(
                "bun",
                ["-e", script(cell)],
                { cwd: NodePath.join(import.meta.dirname, "..") },
                (error) => (error === null ? resolve() : reject(error)),
              );
            }),
        ),
      ),
    );

    const reads = yield* Reads.Service.pipe(Effect.provide(Local.reads(path)));
    expect(Object.keys((yield* reads.get("sql")).cells)).toHaveLength(120);
  }).pipe(Effect.scoped),
);

it.effect("goes on when it cannot record a read, and says why an edit is refused", () =>
  Effect.gen(function* () {
    const folder = yield* directory;
    yield* Effect.promise(() => NodeFs.writeFile(NodePath.join(folder, "file"), ""));
    const path = NodePath.join(folder, "file", "agent.json");
    const reads = yield* Reads.Service.pipe(Effect.provide(Local.reads(path)));

    yield* reads.update("sql", saw("since"));
    yield* reads.see(["guide"]);
    yield* reads.forget("sql");

    expect(yield* reads.unkept).toContain(path);
  }).pipe(Effect.scoped),
);

it.effect("logs a reads file that does not read, and starts again", () => {
  const observed = Observed.make();
  return Effect.gen(function* () {
    const path = NodePath.join(yield* directory, "agent.json");
    yield* Effect.promise(() => NodeFs.writeFile(`${path}.1`, "{ half"));
    const reads = yield* Reads.Service.pipe(Effect.provide(Local.reads(path)));

    expect((yield* reads.get("sql")).cells).toEqual({});
    expect(observed.logged("mori.agent.reads_unreadable")).toHaveLength(1);
    yield* reads.update("sql", saw("since"));
    expect((yield* reads.get("sql")).cells).toEqual({ since: "e1" });
  }).pipe(Effect.scoped, observed.provide);
});
