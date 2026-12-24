/** The reads file while calls run side by side and some of them die half way. */
import * as NodeChild from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Local from "../src/Local.ts";
import * as Reads from "../src/Reads.ts";

const directory = Effect.acquireRelease(
  Effect.promise(() => NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-reads-"))),
  (path) => Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
);

const writes = 60;

/** Records `writes` cells one by one, as that many calls of one agent do. */
const script = (path: string, writer: number) => `
  import { Effect } from "effect";
  import * as Local from "./src/Local.ts";
  import * as Reads from "./src/Reads.ts";
  await Effect.runPromise(
    Effect.flatMap(Reads.Service, (reads) =>
      Effect.forEach(Array.from({ length: ${writes} }, (_, index) => index), (index) =>
        reads.update("sql", (read) => ({
          ...read,
          cells: { ...read.cells, ["c${writer}-" + index]: "e1" },
        })),
      ),
    ).pipe(Effect.provide(Local.reads(${JSON.stringify(path)}))),
  );
`;

const start = (path: string, writer: number) => {
  const child = NodeChild.spawn("bun", ["-e", script(path, writer)], {
    cwd: NodePath.join(import.meta.dirname, ".."),
    stdio: "ignore",
  });
  const ended = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });
  return { child, ended };
};

it.live("keeps what every call read when others are killed while they write", () =>
  Effect.gen(function* () {
    const path = NodePath.join(yield* directory, "agent.json");
    yield* Effect.promise(async () => {
      const kept = [1, 2, 3, 4, 5, 6].map((writer) => start(path, writer));
      let going = true;
      const killing = Promise.all(
        [90, 91, 92].map(async (writer) => {
          while (going) {
            const { child, ended } = start(path, writer);
            await new Promise((resolve) => {
              setTimeout(resolve, 150 + Math.random() * 200);
            });
            child.kill("SIGKILL");
            await ended;
          }
        }),
      );
      await Promise.all(kept.map(({ ended }) => ended));
      going = false;
      await killing;
    });

    const reads = yield* Reads.Service.pipe(Effect.provide(Local.reads(path)));
    const cells = Object.keys((yield* reads.get("sql")).cells);
    expect(cells.filter((cell) => /^c[1-6]-/.test(cell))).toHaveLength(6 * writes);
  }).pipe(Effect.scoped),
);
