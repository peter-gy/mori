import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { cellFile, data, open, result, until } from "@mori/core/testing/Served";
import type { Notebook, State } from "@mori/core/testing/Served";
import { expect, it } from "@effect/vitest";
import { implementation } from "../src/host.ts";
import * as Engine from "../src/internal/engine.ts";

/** Opens a document of `cells`, starts its runtime, and closes the host afterwards. */
async function started(
  cells: Readonly<Record<string, string>>,
  body: (notebook: Notebook) => Promise<void>,
) {
  const s = await open(implementation, { "cells.R": cellFile("#")(cells) });

  try {
    const notebook = await s.notebook("cells.R");

    await notebook.start();
    await body(notebook);
  } finally {
    await s.close();
  }
}

/** Submits `cell`, interrupts it once `ready` holds, and answers how its run ended. */
async function interrupted(
  notebook: Notebook,
  cell: string,
  ready: () => Promise<boolean>,
) {
  const submitted = data(await notebook.client.run({ cells: [{ id: cell }] }));

  await until(ready);
  data(await notebook.client.interrupt());

  return (await notebook.finish(submitted.id)).state;
}

const exists = (path: string) =>
  NodeFs.access(path).then(
    () => true,
    () => false,
  );

/** Whether a process whose command line holds `text` runs. */
const runs = (text: string) =>
  NodeChildProcess.spawnSync("pgrep", ["-f", text]).status === 0;

/** The text a cell bound, whose preview quotes it. */
const text = (state: State, cell: string) =>
  (result(state, cell).variables[0]?.preview ?? "").slice(1, -1);

/** A `sleep` no other test starts, by its duration, which ends on its own in a minute. */
const nap = () => `sleep ${(50 + Math.random() * 10).toFixed(9)}`;

it("never cancels the run after the one a late interrupt was meant for", async () => {
  const engine = await Engine.spawn(
    { console: () => undefined, reset: () => undefined, exit: () => undefined },
    [],
  );
  let serial = 0;
  const run = () =>
    engine.run({
      kind: "run",
      executionId: `ex-${++serial}`,
      run: serial,
      source: "x <- 1",
      inputs: [],
      outputs: ["x"],
      track: [],
    });

  try {
    const begun = performance.now();

    for (let index = 0; index < 10; index++) {
      await run();
    }
    const usual = (performance.now() - begun) / 10;
    const after: Array<string> = [];

    // Interrupts spread over the time a run takes, some of which come as it answers.
    for (let index = 0; index < 80; index++) {
      const first = run();

      await NodeTimers.setTimeout((usual * 1.2 * index) / 80);
      engine.interrupt();
      await first;
      after.push((await run()).result.status);
    }
    expect(new Set(after)).toEqual(new Set(["succeeded"]));
  } finally {
    await engine.stop();
  }
});

it.each([
  ["system()", (command: string) => `status <- system("${command}")`],
  // R is hardly ever outside `system()` here, where it could take the signal.
  ["repeated system()", (command: string) => `repeat status <- system("${command}")`],
  [
    "repeated system2()",
    (command: string) =>
      `repeat status <- system2("sleep", "${command.replace("sleep ", "")}")`,
  ],
  [
    "repeated close()",
    (command: string) => `repeat status <- close(pipe("${command}", "r"))`,
  ],
  [
    "repeated pipe()",
    (command: string) => `repeat status <- readLines(pipe("${command}"))`,
  ],
  ["pipe()", (command: string) => `status <- readLines(pipe("${command}"))`],
])(
  "interrupts a cell that waits for a %s command, ends the command, and keeps the namespace",
  async (_kind, wait) => {
    const sleep = nap();

    await started(
      {
        kept: "kept <- 41",
        wait: wait(sleep),
        next: 'kept + length(system("echo", intern = TRUE))',
      },
      async (notebook) => {
        await notebook.run("kept");
        const runtime = (await notebook.runtime())?.id;
        const ended = await interrupted(notebook, "wait", async () => runs(sleep));

        expect(ended).toMatchObject({ outcome: { kind: "cancelled" } });
        expect(runs(sleep)).toBe(false);
        await notebook.run("next");
        const state = await notebook.state();

        expect((await notebook.runtime())?.id).toBe(runtime);
        expect(state.variables.map(({ name }) => name)).toEqual(["kept"]);
        expect(result(state, "next").output?.data).toBe("42");
      },
    );
  },
);

it("leaves no temporary files or commands of a runtime behind", async () => {
  const sleep = nap();
  let directory = "";

  await started(
    {
      directory: "directory <- tempdir()",
      background: `system("${sleep}", wait = FALSE)`,
    },
    async (notebook) => {
      await notebook.run("directory", "background");
      directory = text(await notebook.state(), "directory");
      expect(await exists(directory)).toBe(true);
      await until(() => runs(sleep));
    },
  );
  expect(await exists(directory)).toBe(false);
  expect(runs(sleep)).toBe(false);
});

it("stops a runtime whose worker never becomes ready", async () => {
  const directory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-r-slow-"),
  );
  const path = process.env.PATH;
  const sleep = nap();

  await NodeFs.writeFile(
    NodePath.join(directory, "Rscript"),
    `#!/bin/sh\n${sleep} &\nwait\n`,
    { mode: 0o755 },
  );
  process.env.PATH = directory + NodePath.delimiter + (path ?? "");
  const s = await open(implementation, { "cells.R": cellFile("#")({ one: "1" }) });

  try {
    const notebook = await s.notebook("cells.R");

    data(await notebook.client.start());
    await until(() => runs(sleep));
    data(await notebook.client.stop());
    await until(async () => (await notebook.runtime())?.state.status === "ended");
    expect(runs(sleep)).toBe(false);
  } finally {
    process.env.PATH = path;
    await s.close();
    await NodeFs.rm(directory, { recursive: true });
  }
});

it("keeps its connection to the host when a cell closes every connection", async () => {
  await started({ close: "closeAllConnections()", next: "1 + 1" }, async (notebook) => {
    await notebook.run("close", "next");
    expect(result(await notebook.state(), "next").output?.data).toBe("2");
  });
});

it("fails a cell whose value cannot be shown and keeps the runtime", async () => {
  await started(
    {
      broken:
        'registerS3method("print", "broken", function(x, ...) stop("no print"))\nstructure(list(1), class = "broken")',
      nul: 'nchar("a\u0000b")',
      next: "1 + 1",
    },
    async (notebook) => {
      await notebook.run("broken", "nul", "next");
      const state = await notebook.state();

      expect(result(state, "broken").outcome).toMatchObject({
        kind: "failed",
        error: { message: "no print" },
      });
      expect(result(state, "nul").outcome).toMatchObject({ kind: "failed" });
      expect(result(state, "next").output?.data).toBe("2");
    },
  );
});

it("keeps the namespace when an interrupt comes while a large table is encoded", async () => {
  let resets = 0;
  const engine = await Engine.spawn(
    {
      console: () => undefined,
      reset: () => {
        resets += 1;
      },
      exit: () => undefined,
    },
    [],
  );
  let serial = 0;
  const run = (source: string, inputs: Array<string>, outputs: Array<string>) =>
    engine.run({
      kind: "run",
      executionId: `ex-${++serial}`,
      run: serial,
      source,
      inputs,
      outputs,
      track: [],
    });

  try {
    await run("kept <- 41", [], ["kept"]);
    // Reading the rows takes R a fraction of a second, and encoding a column of lists,
    // which it does value by value, several.
    const shown = run(
      "d <- data.frame(a = seq_len(1e6))\nd$b <- as.list(d$a)\nd",
      [],
      [],
    );

    await NodeTimers.setTimeout(1500);
    engine.interrupt();
    expect((await shown).result.status).toBe("cancelled");
    expect(resets).toBe(0);
    expect((await run("kept + 1", ["kept"], [])).result).toMatchObject({
      output: { data: "42" },
    });
  } finally {
    await engine.stop();
  }
});
