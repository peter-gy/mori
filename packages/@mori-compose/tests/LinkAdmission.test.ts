/**
 * The runs a link asks its notebook for: its own cell once its source binds a name the
 * link waits for, and the cells that read a name once the link holds a new sample. The
 * notebook can decline a request or admit a run that a client cancels before it gets
 * there, and the link keeps asking for what it still lacks.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import { Protocol } from "@mori/core";
import { Deferred, Effect, Exit, Scope } from "effect";
import { afterEach, expect, it } from "vite-plus/test";
import { open as openJs, notebookFile, until } from "../../@mori-js/tests/host.ts";
import * as Links from "../src/Links.ts";
import { Sources } from "../src/Sources.ts";
import * as Spool from "../src/Spool.ts";

/** A request the link made, and the run the notebook admitted for it, if any. */
interface Request {
  readonly cells: ReadonlyArray<string>;
  readonly run: Protocol.RunId | null;
}

const closing: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closing.splice(0).reverse()) {
    await close();
  }
});

/**
 * A composite notebook with the link cell `rate = growth` against a JS source whose
 * cell `growth` binds the name, and cells that read `rate` when `readers` names them.
 * The notebook admits a request while `admitting` is set, and a test completes an
 * admitted run with `complete`.
 */
async function linked(readers: ReadonlyArray<string> = []) {
  const source = await openJs({
    "rates.js": notebookFile({ growth: "const growth = 2;" }),
  });
  closing.push(() => source.close());
  const spoolDirectory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
  );
  closing.push(() => NodeFs.rm(spoolDirectory, { recursive: true, force: true }));
  const scope = Scope.makeUnsafe();
  closing.push(() => Effect.runPromise(Scope.close(scope, Exit.void)));

  const sourceNotebook = await source.notebook("rates.js");
  await sourceNotebook.start();
  const path = NodePath.join(source.project?.root ?? source.root, "rates.js");
  const notebookId = Protocol.Schemas.NotebookId.make("composite");
  const runtimeId = Ids.runtime();
  const document = Document.make({
    notebookId,
    cells: [
      {
        id: Protocol.Schemas.CellId.make("link"),
        code: "%%link " + path + "\nrate = growth",
        name: "link",
        config: {},
      },
    ],
  });
  const requests: Array<Request> = [];
  const runs = new Map<string, Deferred.Deferred<void>>();
  const state = { admitting: false };
  const context: Backend.Context = {
    notebookId,
    document,
    currentDocument: () => document,
    report: () => Effect.void,
    schedule: (_runtime, _etag, cells) =>
      Effect.sync(() => {
        const run = state.admitting ? Ids.run() : null;
        requests.push({ cells, run });
        if (run !== null) {
          runs.set(run, Deferred.makeUnsafe());
        }
        return run;
      }),
    awaitRun: (runId) =>
      Effect.suspend(() => {
        const run = runs.get(runId);
        return run === undefined ? Effect.void : Deferred.await(run);
      }),
  };
  const links = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* Links.make({
        sources: new Sources(NodePath.dirname(path), [
          {
            name: "source",
            engine: "js",
            url: source.url,
            token: "js",
            paths: [path],
            operations: ["mori.value.read"],
          },
        ]),
        spool: yield* Spool.make({ directory: spoolDirectory }),
        context,
        document: () => document,
        runtime: () => runtimeId,
        publish: Effect.void,
        revisions: new Map(),
        capture: () => {},
        referenced: () => false,
        discard: () => {},
        readers: () => readers.map((reader) => Protocol.Schemas.CellId.make(reader)),
        downstream: () => new Set(),
        instance: "composite",
        notebook: notebookId,
        depth: 4,
        autorun: true,
      });
    }).pipe(Scope.provide(scope)),
  );
  const cell = document.cells.get(Protocol.Schemas.CellId.make("link"));
  if (cell === undefined) {
    throw new Error("The document has no link cell");
  }

  return {
    source: sourceNotebook,
    links,
    requests,
    admit: (admitting: boolean) => {
      state.admitting = admitting;
    },
    /** Runs the link cell, as an execution of the composite notebook does. */
    runLink: () =>
      Effect.runPromise(
        Effect.exit(links.run(cell, runtimeId, Ids.execution(), () => true)),
      ),
    /** Completes an admitted run, as when a client cancels it before it reaches the link. */
    complete: (run: Protocol.RunId | null) => {
      const deferred = run === null ? undefined : runs.get(run);
      if (deferred !== undefined) {
        Deferred.doneUnsafe(deferred, Exit.void);
      }
    },
  };
}

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 200);
  });

it("asks to run a waiting link again after the notebook declined the first request", async () => {
  const link = await linked();
  // The source has not bound `growth`, so the link runs without it and waits.
  await link.runLink();

  await link.source.run("growth");
  await until(async () => link.requests.length > 0);
  link.admit(true);
  link.links.changed();
  await until(async () => link.requests.some((request) => request.run !== null));
  link.links.changed();
  link.links.changed();
  await settle();

  // Every request asks for the link, and the one the notebook admitted is the last.
  expect(link.requests.every((request) => request.cells.join() === "link")).toBe(true);
  expect(link.requests.findIndex((request) => request.run !== null)).toBe(
    link.requests.length - 1,
  );
}, 30_000);

it("asks again for a newer source revision after its admitted run was cancelled", async () => {
  const link = await linked();
  link.admit(true);
  await link.runLink();

  await link.source.run("growth");
  await until(async () => link.requests.length === 1);
  link.complete(link.requests[0]?.run ?? null);
  await settle();
  // The cancelled run does not make the link ask again for the same revision.
  expect(link.requests).toHaveLength(1);

  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");
  await until(async () => link.requests.length === 2);
  expect(link.requests.map((request) => request.cells)).toEqual([["link"], ["link"]]);
}, 30_000);

it("asks again to run the cells that read a new sample after the notebook declined", async () => {
  const link = await linked(["reader"]);
  await link.source.run("growth");
  await link.runLink();

  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");
  await until(async () => link.requests.length > 0);
  link.admit(true);
  link.links.changed();
  await until(async () => link.requests.some((request) => request.run !== null));
  link.links.changed();
  await settle();

  // Every request asks for the reader, and the one the notebook admitted is the last.
  expect(link.requests.every((request) => request.cells.join() === "reader")).toBe(
    true,
  );
  expect(link.requests.findIndex((request) => request.run !== null)).toBe(
    link.requests.length - 1,
  );
}, 30_000);
