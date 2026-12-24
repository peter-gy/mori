/**
 * The real spool against its model: whatever two notebooks that capture equal bytes do,
 * and in whatever order, the disk holds the blob exactly while one of them pins it.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "@effect/vitest";
import type * as Protocol from "@mori/core/Protocol";
import { Arbitrary, Effect, Schema } from "effect";
import * as Spool from "../src/Spool.ts";

/** A copy of the model with fresh state, since a spec keeps its state in its module. */
const fresh = () => {
  vi.resetModules();

  return import("../specs/SpoolPins.tla.ts");
};

/** The steps one command takes. A result needs three in a row, so one command has them. */
const steps = {
  publishes: ["begins", "captures", "adopts"],
  begins: ["begins"],
  captures: ["captures"],
  settles: ["settles"],
  forgets: ["forgets"],
  deletes: ["deletes"],
} as const;

const command = Arbitrary.schema(
  Schema.Struct({
    name: Schema.Literals([
      "publishes",
      "begins",
      "captures",
      "settles",
      "forgets",
      "deletes",
    ]),
    notebook: Schema.Literals(["n1", "n2"]),
  }),
);

/** The installed blobs and the temporary captures under a spool's directory. */
const files = async (directory: string) => {
  const names = await NodeFs.readdir(directory, { recursive: true });

  return {
    blobs: names.filter((name) => name.endsWith(".json")).length,
    temporary: names.filter((name) => name.endsWith(".part")).length,
  };
};

it.effect.prop(
  "holds a blob while a notebook pins it, for every sequence of commands",
  { commands: Arbitrary.array(command, { minLength: 6, maxLength: 20 }) },
  ({ commands }) =>
    Effect.gen(function* () {
      const directory = yield* Effect.acquireRelease(
        Effect.promise(() =>
          NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-pins-")),
        ),
        (path) =>
          Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
      );
      const model = yield* Effect.promise(fresh);
      const spool = yield* Spool.make({ directory });
      const receipts = new Map<string, Protocol.Media>();
      let digest = "";

      const taken = commands.flatMap(({ name, notebook }) =>
        steps[name].map((step) => ({ step, notebook })),
      );

      for (const { step, notebook } of taken) {
        const before = model.observe();
        model[step](notebook);
        const after = model.observe();

        // The model refuses what the coordinator would not ask for at this point.
        if (JSON.stringify(before) === JSON.stringify(after)) {
          continue;
        }
        const owner = `revision:${notebook}`;

        switch (step) {
          case "begins":
            yield* spool.stage(
              notebook,
              before.results.includes(notebook) ? [digest] : [],
            );
            break;
          case "captures":
            receipts.set(
              notebook,
              yield* spool.engine.capture({
                notebookId: notebook,
                name: "x",
                json: "500",
              }),
            );
            break;
          case "adopts": {
            const media = receipts.get(notebook) ?? { mimetype: "", data: "" };
            digest = (yield* spool.adopt(notebook, "x", media, owner)).digest;
            break;
          }
          case "settles":
            yield* spool.settle(notebook);
            break;
          case "forgets":
            yield* spool.release(owner);
            break;
          case "deletes":
            model.closes(notebook);
            model.closes(notebook);
            yield* spool.settle(notebook);
            yield* spool.release(owner);
            break;
        }

        const { onDisk, stages, temporary } = model.observe();
        expect(yield* Effect.promise(() => files(directory))).toEqual({
          blobs: onDisk ? 1 : 0,
          temporary: temporary.length,
        });
        expect(spool.resident()).toBe((onDisk ? 3 : 0) + temporary.length * 3);

        // Whoever staged the blob can load it.
        for (const reader of stages) {
          expect(
            yield* spool.engine.load({
              notebookId: reader,
              handle: `sha256-${digest}.json`,
            }),
          ).toBe("500");
        }
      }

      return true;
    }).pipe(Effect.scoped),
  { timeout: 30_000, arbitrary: { runs: 200, seed: 7 } },
);
