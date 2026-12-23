import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as CellsContract from "@mori/core/testing/CellsContract";
import * as EngineContract from "@mori/core/testing/EngineContract";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Cells from "@mori/core/Cells";
import { implementation, spec } from "../src/host.ts";
import { engine } from "../src/index.ts";
import { data, cellFile, open, result, until } from "@mori/core/testing/Served";
import { read } from "@mori/core/testing/ValueContract";
import type { State } from "@mori/core/testing/Served";

const notebookFile = cellFile("#");

CellsContract.suite("R", {
  implementation,
  extension: "R",
  comment: "#",
  chain: {
    rate: "rate <- 2",
    rerate: "rate <- 5",
    doubled: "doubled <- rate * 2",
    tripled: "tripled <- rate * 3",
    label: 'sprintf("%d and %d", rate, doubled)',
    other: "other <- 7",
  },
  values: {
    price: "price <- 17",
    rows: 'rows <- data.frame(x = c(7, 9), label = c("a", "b"))',
    fn: "fn <- function(z) z + 1",
  },
  live: {
    gravity: "gravity <- mori$live(9.8, min = 0, max = 20, step = 0.1)",
    fall: "fall <- gravity * 2",
    label: 'sprintf("Fall: %.1f", fall)',
    fixed: "gravity <- 7",
  },
  console: {
    flood: 'while (TRUE) print("tick")',
    once: 'cat("before\\n")\n"after"',
  },
});

it("keeps an R list of named lists as JSON even when it looks like rows", async () => {
  const host = await open(implementation, {
    "lists.R": notebookFile({ items: "items <- list(list(x = 7), list(x = 9))" }),
  });
  try {
    const notebook = await host.notebook("lists.R");
    await notebook.start();
    await notebook.run("items");
    const [items] = (await notebook.state()).variables;
    const reply = await read(
      host.url,
      host.token,
      notebook.id,
      items,
      "application/json",
    );

    expect(reply.status).toBe(200);
    expect(await reply.json()).toEqual([{ x: 7 }, { x: 9 }]);
  } finally {
    await host.close();
  }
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

const make = Cells.backend(engine, spec, {
  onCellChange: "autorun",
  save: () => Effect.void,
});

EngineContract.runs("R", Effect.succeed({ make, cells }));

EngineContract.suite(
  "R",
  Effect.succeed({
    make,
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
