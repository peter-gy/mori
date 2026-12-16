import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { read, table } from "@mori/core/testing/ValueContract";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Cells from "@mori/core/Cells";
import { implementation, spec } from "../src/host.ts";
import { engine } from "../src/index.ts";
import { data, cellFile, open, result, until } from "@mori/core/testing/Served";
import type { State } from "@mori/core/testing/Served";

const notebookFile = cellFile("#");

describe("R reactive runs and value reads", () => {
  it("runs dependent cells on edit and skips unaffected cells", async () => {
    const s = await open(implementation, {
      "chain.R": notebookFile({
        rate: "rate <- 2",
        doubled: "doubled <- rate * 2",
        label: 'sprintf("%d and %d", rate, doubled)',
        other: "other <- 7",
      }),
    });

    try {
      const notebook = await s.notebook("chain.R");

      await notebook.start();
      await notebook.run("rate", "other");
      let state = await notebook.state();
      const otherExec = result(state, "other").execution?.id;

      expect(result(state, "label").output?.data).toContain("2 and 4");

      await notebook.replace("rate", "rate <- 5");
      await notebook.run("rate");
      state = await notebook.state();

      expect(result(state, "label").output?.data).toContain("5 and 10");
      expect(result(state, "other").execution?.id).toBe(otherExec);
    } finally {
      await s.close();
    }
  });

  it("serves JSON values and Arrow tables at published revisions", async () => {
    const s = await open(implementation, {
      "values.R": notebookFile({
        price: "price <- 17",
        rows: 'rows <- data.frame(x = c(7, 9), label = c("a", "b"))',
        fn: "fn <- function(z) z + 1",
      }),
    });

    try {
      const notebook = await s.notebook("values.R");

      await notebook.start();
      await notebook.run("price", "rows", "fn");
      const variables = (await notebook.state()).variables;
      const named = (name: string) => {
        const found = variables.find((item) => item.name === name);

        if (found === undefined) {
          throw new Error("Missing " + name);
        }

        return found;
      };

      const price = await read(s.url, s.token, notebook.id, named("price"));

      expect(price.status).toBe(200);
      expect(await price.json()).toBe(17);

      const rows = await read(s.url, s.token, notebook.id, named("rows"));

      expect(rows.headers.get("content-type")).toContain(
        "application/vnd.apache.arrow.stream",
      );
      expect((await table(rows)).getChild("x")?.toArray()).toEqual(
        new Float64Array([7, 9]),
      );

      const unreadable = await read(s.url, s.token, notebook.id, named("fn"));

      expect(unreadable.status).toBe(406);

      await notebook.run("price");
      expect((await read(s.url, s.token, notebook.id, named("price"))).status).toBe(
        412,
      );
    } finally {
      await s.close();
    }
  });
});

/** Whether a process with this id still runs. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const pidOf = (state: State) => Number(result(state, "pid").variables[0]?.preview);

describe("R worker lifecycle", () => {
  it("replaces the runtime when a cell holds off its interrupt", async () => {
    const marker = NodePath.join(
      await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-r-stuck-")),
      "entered",
    );
    const s = await open(implementation, {
      "stuck.R": notebookFile({
        base: "base <- 2",
        double: "double <- base * 2",
        stuck: `writeLines("in", ${JSON.stringify(marker)})\nsuspendInterrupts(repeat {})`,
      }),
    });

    try {
      const notebook = await s.notebook("stuck.R");

      await notebook.start();
      const first = await notebook.runtime();
      await notebook.run("base");
      const submitted = data(await notebook.client.run({ cells: [{ id: "stuck" }] }));

      // The marker shows the worker is inside the cell rather than queued for it.
      await until(() =>
        NodeFs.access(marker).then(
          () => true,
          () => false,
        ),
      );
      data(await notebook.client.interrupt());
      expect((await notebook.finish(submitted.id)).state).toMatchObject({
        outcome: { kind: "failed", message: expect.stringContaining("did not stop") },
      });
      await until(async () => {
        const runtime = await notebook.runtime();
        return runtime?.id !== first?.id && runtime?.state.status === "ready";
      });

      expect((await notebook.run("double")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(result(await notebook.state(), "double").variables[0]?.preview).toBe("4");
    } finally {
      await s.close();
    }
  });

  it("ends the worker process when the runtime restarts and when the host closes", async () => {
    const s = await open(implementation, {
      "pid.R": notebookFile({ pid: "pid <- Sys.getpid()" }),
    });
    let pids: Array<number> = [];

    try {
      const notebook = await s.notebook("pid.R");

      await notebook.start();
      await notebook.run("pid");
      pids = [pidOf(await notebook.state())];
      await notebook.restart();
      await notebook.run("pid");
      pids = [...pids, pidOf(await notebook.state())];

      expect(pids[1]).not.toBe(pids[0]);
      expect(pids.map(alive)).toEqual([false, true]);
    } finally {
      await s.close();
    }
    expect(pids.map(alive)).toEqual([false, false]);
  });

  it("attaches the packages a document's library() calls name when the worker starts", async () => {
    const s = await open(implementation, {
      "attach.R": notebookFile({
        setup: "library(dplyr, warn.conflicts = FALSE)",
        count: "count <- tibble(x = 1:3) |> summarise(n = n()) |> pull(n)",
      }),
    });

    try {
      const notebook = await s.notebook("attach.R");

      await notebook.start();
      expect((await notebook.run("count")).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
      expect(result(await notebook.state(), "count").variables[0]?.preview).toBe("3");
    } finally {
      await s.close();
    }
  });

  it("gives cell code an empty stdin, apart from the commands the worker reads", async () => {
    const s = await open(implementation, {
      "stdin.R": notebookFile({
        read: 'length(readLines(file("stdin")))',
        after: "after <- 1 + 1",
      }),
    });

    try {
      const notebook = await s.notebook("stdin.R");

      await notebook.start();
      await notebook.run("read", "after");
      const state = await notebook.state();

      expect(result(state, "read").output?.data).toBe("0");
      expect(result(state, "after").variables[0]?.preview).toBe("2");
    } finally {
      await s.close();
    }
  });

  it("ends the runtime with the reason when the worker dies", async () => {
    const s = await open(implementation, {
      "crash.R": notebookFile({ crash: "tools::pskill(Sys.getpid(), tools::SIGKILL)" }),
    });

    try {
      const notebook = await s.notebook("crash.R");

      await notebook.start();
      const run = await notebook.run("crash");
      const runtime = await notebook.runtime();

      const ended = { kind: "failed", message: "R worker exited (SIGKILL)" };

      expect(run.state).toMatchObject({ outcome: ended });
      expect(runtime?.state).toMatchObject({ status: "ended", outcome: ended });
    } finally {
      await s.close();
    }
  });
});

const cells: ReadonlyArray<Protocol.CellInput> = [
  { id: Protocol.Schemas.CellId.make("data"), code: "data <- list(n = 1)" },
];

EngineContract.suite(
  "R",
  Effect.succeed({
    make: Cells.backend(engine, spec, {
      onCellChange: "autorun",
      save: () => Effect.void,
    }),
    cells,
    touch: (backend, document) =>
      Effect.gen(function* () {
        const analyze = backend.analyze;

        if (analyze === undefined) {
          return;
        }
        yield* Effect.ignore(
          analyze(Document.make({ notebookId: document.notebookId, cells: [] })),
        );
        yield* Effect.ignore(analyze(document));
      }),
  }),
);
