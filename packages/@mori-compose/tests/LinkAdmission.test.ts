/**
 * A link that ran before its source bound a name asks its notebook to run it again once
 * the source binds the name. The notebook can decline, and the link then asks again.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import type * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import { Protocol } from "@mori/core";
import { Effect, Exit, Scope } from "effect";
import { expect, it } from "vite-plus/test";
import { open as openJs, notebookFile, until } from "../../@mori-js/tests/host.ts";
import * as Links from "../src/Links.ts";
import { Sources } from "../src/Sources.ts";
import * as Spool from "../src/Spool.ts";

it("asks to run a waiting link again after the notebook declined the first request", async () => {
  const source = await openJs({
    "rates.js": notebookFile({ growth: "const growth = 2;" }),
  });
  const spoolDirectory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
  );
  const scope = Scope.makeUnsafe();
  try {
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
    // Each request the link makes, with whether the notebook admitted it.
    const requests: Array<boolean> = [];
    let admitting = false;
    const context: Backend.Context = {
      notebookId,
      document,
      currentDocument: () => document,
      report: () => Effect.void,
      schedule: () =>
        Effect.sync(() => {
          requests.push(admitting);
          return admitting ? Ids.run() : null;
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
          readers: () => [],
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
    // The source has not bound `growth`, so the link runs without it and waits.
    await Effect.runPromise(
      Effect.exit(links.run(cell, runtimeId, Ids.execution(), () => true)),
    );

    await sourceNotebook.run("growth");
    await until(async () => requests.length === 1);
    admitting = true;
    links.changed();
    await until(async () => requests.length === 2);
    links.changed();
    links.changed();
    await new Promise((resolve) => {
      setTimeout(resolve, 200);
    });

    expect(requests).toEqual([false, true]);
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await source.close();
    await NodeFs.rm(spoolDirectory, { recursive: true, force: true });
  }
}, 30_000);
