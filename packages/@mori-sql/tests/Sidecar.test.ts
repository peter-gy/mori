/**
 * Saving a SQL notebook's sidecar while another program writes it. The file system is
 * real. A barrier lets the other program write just before the save exchanges its file
 * with the sidecar.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { afterEach, assert, beforeEach, describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Document from "@mori/core/Document";
import { Protocol } from "@mori/core";
import { Effect, Fiber } from "effect";
import type * as Names from "../../@mori-core/src/internal/names.ts";
import * as Sidecar from "../src/internal/sidecar.ts";

const exchanging = vi.hoisted(() => ({ work: null as (() => Promise<void>) | null }));

vi.mock("../../@mori-core/src/internal/names.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Names>();

  return {
    ...actual,
    exchange: async (a: string, b: string) => {
      const work = exchanging.work;
      exchanging.work = null;
      await work?.();

      return actual.exchange(a, b);
    },
  };
});

let dir: string;

beforeEach(async () => {
  dir = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-sidecar-"));
  exchanging.work = null;
});

afterEach(async () => {
  exchanging.work = null;
  await NodeFs.rm(dir, { recursive: true, force: true });
});

const cell = (code: string): Protocol.CellInput => ({
  id: Protocol.Schemas.CellId.make("a"),
  code,
  name: "a",
  config: {},
});

const document = (code: string) =>
  Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("n1"),
    cells: [cell(code)],
  });

describe("a sidecar save", () => {
  it.effect(
    "asks for a decision and keeps their write when it lands before the exchange",
    () =>
      Effect.gen(function* () {
        const file = NodePath.join(dir, "db.sqlite.mori.json");
        const sidecar = yield* Sidecar.open(file, [cell("SELECT 1")]);
        yield* sidecar.save(document("SELECT 2"), {});
        exchanging.work = () => NodeFs.writeFile(file, "theirs");

        const problem = yield* Effect.flip(sidecar.save(document("SELECT 3"), {}));

        expect(problem).toBeInstanceOf(Protocol.Problems.DecisionRequiredProblem);
        expect(yield* Effect.promise(() => NodeFs.readFile(file, "utf8"))).toBe(
          "theirs",
        );
      }),
  );

  it.effect("asks again until the document took the reloaded cells", () =>
    Effect.gen(function* () {
      const file = NodePath.join(dir, "db.sqlite.mori.json");
      const sidecar = yield* Sidecar.open(file, [cell("SELECT 1")]);
      const theirs = yield* Sidecar.open(file, [cell("SELECT 1")]);
      yield* theirs.save(document("SELECT 2"), {});
      const reload = Effect.gen(function* () {
        const saved = yield* sidecar.save(document("SELECT 3"), { sidecar: "reload" });
        assert(saved?.kind === "reloaded");
        expect(saved.cells.map(({ code }) => code)).toEqual(["SELECT 2"]);
        return saved;
      });

      // The document changed meanwhile and kept its own cells.
      yield* reload;
      const problem = yield* Effect.flip(sidecar.save(document("SELECT 4"), {}));
      expect(problem).toBeInstanceOf(Protocol.Problems.DecisionRequiredProblem);

      yield* (yield* reload).adopted;
      yield* sidecar.save(document("SELECT 5"), {});
      expect(yield* Effect.promise(() => NodeFs.readFile(file, "utf8"))).toContain(
        "SELECT 5",
      );
    }),
  );

  it.effect("saves over the version the user was asked about, and no later one", () =>
    Effect.gen(function* () {
      const file = NodePath.join(dir, "db.sqlite.mori.json");
      const content = Effect.promise(() => NodeFs.readFile(file, "utf8"));
      const sidecar = yield* Sidecar.open(file, [cell("SELECT 1")]);
      yield* sidecar.save(document("SELECT 2"), {});
      const overwrite = Effect.gen(function* () {
        const problem = yield* Effect.flip(sidecar.save(document("SELECT 3"), {}));
        assert(problem._tag === "DecisionRequiredProblem");
        return { sidecar: problem.decisions[0]?.options.at(-1)?.id ?? "" };
      });

      yield* Effect.promise(() => NodeFs.writeFile(file, "theirs"));
      const first = yield* overwrite;
      yield* Effect.promise(() => NodeFs.writeFile(file, "theirs again"));

      expect(
        yield* Effect.flip(sidecar.save(document("SELECT 3"), first)),
      ).toMatchObject({
        detail: expect.stringMatching(/^The document's sidecar changed again at /),
      });
      expect(yield* content).toBe("theirs again");

      yield* sidecar.save(document("SELECT 3"), yield* overwrite);
      expect(yield* content).toContain("SELECT 3");

      yield* Effect.promise(() => NodeFs.writeFile(file, "theirs once more"));
      yield* sidecar.save(document("SELECT 4"), { sidecar: "overwrite-any" });
      expect(yield* content).toContain("SELECT 4");
    }),
  );

  it.effect("asks nothing after a client left while its save was written", () =>
    Effect.gen(function* () {
      const file = NodePath.join(dir, "shop.duckdb.mori.json");
      const sidecar = yield* Sidecar.open(file, [cell("SELECT 1")]);
      yield* sidecar.save(document("SELECT 2"), {});
      const reached = Promise.withResolvers<void>();
      const go = Promise.withResolvers<void>();
      exchanging.work = () => {
        reached.resolve();
        return go.promise;
      };
      const saving = yield* Effect.forkChild(sidecar.save(document("SELECT 3"), {}));
      yield* Effect.promise(() => reached.promise);
      const leaving = yield* Effect.forkChild(Fiber.interrupt(saving));
      yield* Effect.yieldNow;
      go.resolve();
      yield* Fiber.join(leaving);
      // The abandoned save may still be writing.
      yield* Effect.promise(() => NodeTimers.setTimeout(50));

      expect(
        yield* Effect.result(sidecar.save(document("SELECT 4"), {})),
      ).toMatchObject({
        _tag: "Success",
      });
    }),
  );
});
