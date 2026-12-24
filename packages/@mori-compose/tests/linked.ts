/**
 * A composite notebook's link cell driven through `Links` against a JS source notebook,
 * with a notebook context the test controls.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import { Protocol } from "@mori/core";
import { Clock, Deferred, Duration, Effect, Exit, Scope, identity } from "effect";
import { onTestFinished } from "vite-plus/test";
import { implementation as js } from "@mori/js/host";
import { cellFile, open as serve } from "@mori/core/testing/Served";
import * as Links from "../src/Links.ts";
import * as Results from "../src/Results.ts";
import { Sources } from "../src/Sources.ts";
import * as Spool from "../src/Spool.ts";

const notebookFile = cellFile("//");

/** A request the link made, and the run the notebook admitted for it, if any. */
interface Request {
  readonly cells: ReadonlyArray<string>;
  /** The source execution behind each name the link held as it asked, by source name. */
  readonly held: Readonly<Record<string, string | undefined>>;
  readonly run: Protocol.RunId | null;
}

/**
 * A composite notebook whose link cell binds `names` from a JS source with the cells
 * `source`, by default the cell `growth`, which binds `growth`. The link binds
 * `rate = growth` unless `names` says otherwise, and `readers` names the cells that read
 * its names. `catalog` builds the sources the link resolves in. The notebook admits a
 * request while `admit(true)` is in effect, and a test completes an admitted run with
 * `complete`. Everything it opens closes, newest first, when the calling test ends.
 */
export async function linked(
  options: {
    readonly names?: string;
    readonly readers?: ReadonlyArray<string>;
    readonly source?: Readonly<Record<string, string>>;
    /** Times what the link waits for. Defaults to the system clock. */
    readonly clock?: Clock.Clock;
    readonly catalog?: (...args: ConstructorParameters<typeof Sources>) => Sources;
  } = {},
) {
  const readers = options.readers ?? [];
  const catalog = options.catalog ?? ((...args) => new Sources(...args));
  const closing: Array<() => Promise<void>> = [];
  onTestFinished(async () => {
    for (const close of closing.splice(0).reverse()) {
      await close();
    }
  });
  const source = await serve(js, {
    "rates.js": notebookFile(options.source ?? { growth: "const growth = 2;" }),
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
        code: "%%link " + path + "\n" + (options.names ?? "rate = growth"),
        name: "link",
        config: {},
      },
    ],
  });
  const requests: Array<Request> = [];
  const runs = new Map<string, Deferred.Deferred<void>>();
  const state = { admitting: false, breaking: false };
  const context: Pick<Backend.Context, "notebookId" | "schedule"> = {
    notebookId,
    schedule: (_runtime, _version, cells) =>
      Effect.sync(() => {
        if (state.breaking) {
          state.breaking = false;
          throw new Error("The test broke the request");
        }
        const run = state.admitting ? Ids.run() : null;
        const names = Object.values(links.state(document).link?.names ?? {});
        requests.push({
          cells,
          held: Object.fromEntries(
            names.map((name) => [
              name.source,
              name.samples.at(-1)?.source_revision.execution_id,
            ]),
          ),
          run,
        });
        if (run === null) {
          return null;
        }
        const completion = Deferred.makeUnsafe<void>();
        runs.set(run, completion);
        return { runId: run, completed: Deferred.await(completion) };
      }),
  };
  const spool = await Effect.runPromise(
    Spool.make({ directory: spoolDirectory }).pipe(Scope.provide(scope)),
  );
  const results = Results.make({
    report: () => Effect.void,
    release: spool.release,
  });
  results.begin(runtimeId);
  const links = await Effect.runPromise(
    Effect.gen(function* () {
      return yield* Links.make({
        sources: catalog(NodePath.dirname(path), [
          {
            name: "source",
            engine: "js",
            url: source.url,
            token: source.token,
            paths: [path],
            operations: ["mori.value.read"],
          },
        ]),
        spool,
        context,
        document: () => document,
        runtime: () => runtimeId,
        publish: Effect.void,
        results,
        staged: () => false,
        readers: () => readers.map((reader) => Protocol.Schemas.CellId.make(reader)),
        downstream: () => new Set(),
        instance: "composite",
        depth: 4,
        patience: Duration.seconds(30),
        autorun: true,
      });
    }).pipe(
      Scope.provide(scope),
      options.clock === undefined
        ? identity
        : Effect.provideService(Clock.Clock, options.clock),
    ),
  );
  const cell = document.cells.get(Protocol.Schemas.CellId.make("link"));
  if (cell === undefined) {
    throw new Error("The document has no link cell");
  }

  return {
    source: sourceNotebook,
    links,
    /** What the notebook publishes about the link cell. */
    state: () => links.state(document).link,
    spool,
    requests,
    admit: (admitting: boolean) => {
      state.admitting = admitting;
    },
    /** Breaks the next request with a defect. */
    breakNext: () => {
      state.breaking = true;
    },
    /** Runs the link cell, as an execution of the composite notebook does. */
    runLink: () =>
      Effect.runPromise(
        results.plan({ id: Ids.run(), document }, [cell.id], null).pipe(
          Effect.flatMap(([execution]) =>
            execution === undefined
              ? Effect.die(new Error("The link cell was not planned"))
              : links.run(cell, runtimeId, execution),
          ),
          Effect.exit,
        ),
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
