/** Persists notebook edits beside the source database. @module */
import * as Fs from "node:fs/promises";
import * as Document from "@mori/core/Document";
import * as Files from "@mori/core/Files";
import * as FileStore from "@mori/core/FileStore";
import type * as Backend from "@mori/core/Backend";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Predicate, Schema, Semaphore } from "effect";
import { attempt } from "./driver.ts";

export const overlay = Schema.Struct({
  version: Schema.Literal(1),
  cells: Schema.Array(Protocol.Schemas.CellInput),
  order: Schema.Array(Protocol.Schemas.CellId),
  removed: Schema.Array(Protocol.Schemas.CellId),
  appConfig: Schema.Record(Schema.String, Schema.Json),
});

/** Another program wrote the sidecar since this host last read or wrote it. */
const changed = (found: Omit<FileStore.Found, "name">) => {
  const { detail, overwrite } = FileStore.question({ ...found, name: "sidecar" });

  return new Protocol.Problems.DecisionRequiredProblem({
    detail,
    decisions: [
      {
        id: "sidecar",
        prompt: "Resolve the sidecar change",
        options: [{ id: "reload", label: "Reload saved cells" }, ...overwrite],
      },
    ],
  });
};

export const open = Effect.fnUntraced(function* (
  file: string,
  seed: ReadonlyArray<Protocol.CellInput>,
) {
  const base = Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("seed"),
    cells: seed,
  });

  const read = async () =>
    Fs.readFile(file, "utf8").catch((error: unknown) => {
      if (Predicate.hasProperty(error, "code") && error.code === "ENOENT") {
        return null;
      }
      throw error;
    });

  const ask = Effect.fnUntraced(function* (
    found: string | null,
    decision: string | undefined,
    copies: ReadonlyArray<string> = [],
  ) {
    const at = yield* Effect.promise(() => Files.changedAt(file));

    return yield* changed({ found, at, copies, decision });
  });

  function decode(raw: string | null) {
    if (raw === null) {
      return { cells: seed, appConfig: {} };
    }
    const saved = Schema.decodeUnknownSync(overlay)(JSON.parse(raw));
    const cells = new Map(seed.map((c) => [c.id, c]));

    for (const id of saved.removed) {
      cells.delete(id);
    }

    for (const c of saved.cells) {
      cells.set(c.id, c);
    }
    const ids = new Set([...saved.order, ...cells.keys()]);

    return {
      cells: [...ids].flatMap((id) => cells.get(id) ?? []),
      appConfig: saved.appConfig,
    };
  }

  let previous = yield* attempt(read);
  const initial = yield* attempt(async () => decode(previous));
  const lock = yield* Semaphore.make(1);

  const save: NonNullable<Backend.Backend["save"]> = Effect.fnUntraced(
    function* (document, decisions) {
      const current = yield* attempt(read);

      if (current !== previous) {
        if (decisions.sidecar === "reload") {
          const content = yield* attempt(async () => decode(current));

          return {
            kind: "reloaded" as const,
            ...content,
            adopted: Effect.sync(() => {
              previous = current;
            }),
          };
        }

        if (
          decisions.sidecar !== Files.overwriting(current) &&
          decisions.sidecar !== Files.overwritingAny
        ) {
          return yield* ask(current, decisions.sidecar);
        }
      }

      const raw =
        JSON.stringify(
          {
            version: 1,
            cells: document.cells
              .values()
              .filter((c) => base.cells.get(c.id)?.etag !== c.etag)
              .map(Document.cellInput)
              .toArray(),
            order: [...document.cells.keys()],
            removed: [...base.cells.keys()].filter((id) => !document.cells.has(id)),
            appConfig: document.appConfig,
          },
          null,
          2,
        ) + "\n";

      const saved = yield* attempt(() =>
        decisions.sidecar === Files.overwritingAny
          ? Files.overwriteAt(file, raw)
          : Files.replaceAt(file, raw, current),
      );

      if (saved.kind === "conflict") {
        return yield* ask(yield* attempt(read), decisions.sidecar, saved.copies);
      }
      previous = raw;
    },
    // A write that finishes after its client left has to be known to the next save.
    Effect.uninterruptible,
    lock.withPermits(1),
  );

  return { ...initial, save };
});
