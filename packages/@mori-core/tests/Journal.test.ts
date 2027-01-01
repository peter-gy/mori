/** What an application's record of a notebook holds. */
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import type * as Protocol from "../src/Protocol.ts";
import * as Records from "../src/Records.ts";
import { cell, setup } from "./fixtures.ts";

const edit = (code: string): Protocol.Change => ({
  kind: "replace_cell",
  base_etag: "*",
  cell: cell("a", code),
});

const codes = (stored: ReadonlyArray<Records.Written>) =>
  stored.flatMap((written) => Records.recordOf("cell", written)?.code ?? []);

it.live("holds every change from the moment it began, in order", () =>
  Effect.gen(function* () {
    const { host, notebook } = yield* setup({ cells: [cell("a", "0")] });
    const scope = yield* Scope.make();
    const stored: Array<Records.Written> = [];
    const release = yield* Deferred.make<void>();

    yield* notebook.edit([edit("before")], null);
    yield* host
      .journal(notebook.id, (written) =>
        Effect.andThen(
          Deferred.await(release),
          Effect.sync(() => stored.push(written)),
        ),
      )
      .pipe(Scope.provide(scope));
    for (const code of ["1", "2", "3"]) {
      yield* notebook.edit([edit(code)], null);
    }
    const closed = yield* Scope.close(scope, Exit.void).pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* notebook.edit([edit("after")], null);

    expect(stored).toEqual([]);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(closed);
    expect(codes(stored)).toEqual(["1", "2", "3"]);
  }),
);

it.live("ends with the error of a change it could not store", () =>
  Effect.gen(function* () {
    const { host, notebook } = yield* setup({ cells: [cell("a", "0")] });
    let tries = 0;
    const storing = yield* host.journal(notebook.id, () => {
      tries++;
      return Effect.fail("The disk is full" as const);
    });
    yield* notebook.edit([edit("1")], null);

    expect(yield* Effect.flip(Fiber.join(storing))).toBe("The disk is full");
    yield* notebook.edit([edit("2")], null);
    yield* Effect.yieldNow;
    expect(tries).toBe(1);
  }),
);
