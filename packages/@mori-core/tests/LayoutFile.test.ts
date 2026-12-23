/** Canvas files as their readers and writers find them on a real file system. */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { assert, beforeEach, describe, it } from "@effect/vitest";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Result } from "effect";
import { afterEach } from "vite-plus/test";
import * as LayoutFile from "../src/LayoutFile.ts";

let directory: string;
let project: string;
let file: string;

beforeEach(async () => {
  directory = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-layout-"));
  project = NodePath.join(directory, "project");
  file = NodePath.join(project, "layouts", "budget.canvas.json");
  await NodeFs.mkdir(project);
});

afterEach(async () => {
  await NodeFs.rm(directory, { recursive: true, force: true });
});

const arranged = (arrangement: Canvas.Arrangement): Canvas.Canvas => ({
  ...Canvas.empty,
  arrangement,
});

const store = (text: string) =>
  Effect.promise(async () => {
    await NodeFs.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFs.writeFile(file, text);
  });

const stored = Effect.promise(() => NodeFs.readFile(file, "utf8"));

const write = (base: string, arrangement: Canvas.Arrangement) =>
  LayoutFile.write(project, "budget.py", base, arranged(arrangement));

describe("LayoutFile", () => {
  it.effect("reads a missing file as an empty canvas and creates it on a write", () =>
    Effect.gen(function* () {
      const none = yield* LayoutFile.read(project, "budget.py");
      assert.deepStrictEqual(none, { path: file, canvas: Canvas.empty, etag: "none" });

      const written = yield* LayoutFile.write(
        project,
        "budget.py",
        "none",
        arranged("across"),
      );
      assert.deepStrictEqual(yield* LayoutFile.read(project, "budget.py"), written);
      assert.strictEqual(written.canvas.arrangement, "across");
    }),
  );

  it.effect(
    "lands one of two writes from the same revision, and the file holds it",
    () =>
      Effect.gen(function* () {
        for (let round = 0; round < 20; round++) {
          const { etag } = yield* LayoutFile.read(project, "budget.py");
          const outcomes = yield* Effect.all(
            (["across", "down"] as const).map((arrangement) =>
              Effect.result(
                LayoutFile.write(project, "budget.py", etag, arranged(arrangement)),
              ),
            ),
            { concurrency: "unbounded" },
          );
          const landed = outcomes.filter(Result.isSuccess);
          const refused = outcomes.filter(Result.isFailure);

          assert.strictEqual(landed.length, 1);
          assert.deepStrictEqual(
            refused.map(({ failure }) => failure._tag),
            ["@mori/core/LayoutStale"],
          );
          assert.deepStrictEqual(
            yield* LayoutFile.read(project, "budget.py"),
            landed[0]?.success,
          );
        }
      }),
  );

  it.effect("gives a canvas that returned to an earlier state a new etag", () =>
    Effect.gen(function* () {
      const first = yield* write("none", "across");
      const second = yield* write(first.etag, "down");
      const third = yield* write(second.etag, "across");

      assert.deepStrictEqual(third.canvas, first.canvas);
      assert.notStrictEqual(third.etag, first.etag);
    }),
  );

  for (const [name, text] of [
    [
      "a newer version",
      '{"version":2,"arrangement":"down","positions":{},"frames":[]}',
    ],
    [
      "a key it does not know",
      '{"version":1,"arrangement":"down","positions":{},"frames":[],"notes":["mine"]}',
    ],
    ["half a file", '{"version":1,'],
  ] as const) {
    it.effect(`names a file with ${name} and leaves it alone`, () =>
      Effect.gen(function* () {
        yield* store(text);
        for (const attempt of [
          LayoutFile.read(project, "budget.py"),
          LayoutFile.write(project, "budget.py", "none", arranged("across")),
          LayoutFile.edit(project, "budget.py", () => arranged("across")),
        ]) {
          const error = yield* Effect.flip(attempt);
          assert.strictEqual(error._tag, "@mori/core/LayoutUnreadable");
          assert.include(error.message, file);
        }
        assert.strictEqual(yield* stored, text);
      }),
    );
  }

  it.effect("stays inside the project and never follows a link out of it", () =>
    Effect.gen(function* () {
      const outside = NodePath.join(directory, "outside");
      yield* Effect.promise(async () => {
        await NodeFs.mkdir(outside);
        await NodeFs.symlink(outside, NodePath.join(project, "layouts"));
      });
      const linked = yield* Effect.flip(
        LayoutFile.write(project, "budget.py", "none", arranged("across")),
      );
      assert.strictEqual(linked._tag, "@mori/core/LayoutUnreadable");
      assert.deepStrictEqual(yield* Effect.promise(() => NodeFs.readdir(outside)), []);

      const escaping = yield* Effect.flip(LayoutFile.read(project, "../budget.py"));
      assert.strictEqual(escaping._tag, "@mori/core/LayoutUnreadable");
    }),
  );
});
