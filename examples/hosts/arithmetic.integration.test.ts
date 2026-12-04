import * as NodeTimers from "node:timers/promises";
import { describe, expect, it } from "@effect/vitest";
import { Client } from "@marimo-team/client";
import type { NotebookClient, Result } from "@marimo-team/client";
import type * as Protocol from "@marimo-team/client/protocol";
import { serveHost } from "@mori/cli/Serve";
import * as Session from "@mori/clients/Session";
import { Effect, Exit, Scope } from "effect";
import { layer } from "./arithmetic.ts";

function data<A, E>(reply: Result<A, E>): A {
  if (!reply.ok) {
    throw new Error(JSON.stringify(reply.problem));
  }

  return reply.data;
}

const until = async (check: () => boolean, within = 10_000) => {
  for (let waited = 0; !check(); waited += 25) {
    if (waited > within) {
      throw new Error("Timed out");
    }

    await NodeTimers.setTimeout(25);
  }
};

/** Follows a notebook stream, keeping the latest record of each object by id. */
function follow(notebook: NotebookClient) {
  const state = {
    ready: false,
    runtime: null as Protocol.RuntimeOutput | null,
    analysis: null as Protocol.AnalysisOutput | null,
    executions: new Map<string, Protocol.ExecutionOutput>(),
    outputs: new Map<string, Protocol.OutputOutput>(),
    variables: new Map<string, Protocol.VariableOutput>(),
    runs: new Map<string, Protocol.RunOutput>(),
  };
  const events = notebook.events();

  events.subscribe((event) => {
    switch (event.event) {
      case "ready":
        state.ready = true;
        break;
      case "runtime":
        state.runtime = event.data.runtime;
        break;
      case "analysis":
        state.analysis = event.data.analysis;
        break;
      case "execution":
        state.executions.set(event.data.execution.id, event.data.execution);
        break;
      case "execution.removed":
        state.executions.delete(event.data.id);
        break;
      case "output":
        state.outputs.set(event.data.output.id, event.data.output);
        break;
      case "variable":
        state.variables.set(event.data.variable.id, event.data.variable);
        break;
      case "variable.removed":
        state.variables.delete(event.data.id);
        break;
      case "run":
        state.runs.set(event.data.run.id, event.data.run);
        break;
      default:
        break;
    }
  });

  /** The latest execution of a cell, and what it showed. */
  const latest = (cellId: string) => {
    const execution = [...state.executions.values()].findLast(
      (item) => item.cell_id === cellId,
    );
    const output = [...state.outputs.values()].find(
      (item) => item.execution_id === execution?.id,
    );

    return {
      runId: execution?.run_id,
      outcome: execution?.state.status === "completed" ? execution.state.outcome : null,
      output: output?.media?.data ?? null,
    };
  };

  /** Submits a run of `cells` and waits for it to complete. */
  const run = async (...cells: Array<string>) => {
    const { id } = data(
      await notebook.run({ cells: cells.map((cell) => ({ id: cell })) }),
    );
    await until(() => state.runs.get(id)?.state.status === "completed");

    return id;
  };

  return { state, latest, run, close: () => events.close() };
}

/** Serves the arithmetic host on a free port and opens its notebook with the stock client. */
async function open() {
  const scope = Scope.makeUnsafe();
  const served = await Effect.runPromise(
    serveHost({ host: layer, port: 0, discovery: false }).pipe(Scope.provide(scope)),
  );
  const client = new Client(served.api, { token: served.token });
  let notebookId: string | undefined;

  for await (const event of client.events({ kinds: ["notebook"] })) {
    if (event.event === "notebook" && event.data.notebook.name === "Order") {
      notebookId = event.data.notebook.id;
    }

    if (event.event === "ready") {
      break;
    }
  }

  if (notebookId === undefined) {
    throw new Error("The host listed no Order notebook");
  }

  const notebook = client.notebook(notebookId);
  const stream = follow(notebook);

  await until(() => stream.state.ready);
  data(await notebook.start());
  await until(() => stream.state.runtime?.state.status === "ready");

  const close = async () => {
    stream.close();
    await Effect.runPromise(Scope.close(scope, Exit.void));
  };

  return { notebook, stream, close };
}

describe("the arithmetic host", () => {
  it("publishes each cell's parents from the names it reads", async () => {
    const { stream, close } = await open();

    try {
      await until(() => stream.state.analysis !== null);
      expect(stream.state.analysis?.cells).toEqual({
        price: { defs: ["price"], refs: [], parents: [], diagnostics: [] },
        tax: { defs: ["tax"], refs: ["price"], parents: ["price"], diagnostics: [] },
        total: {
          defs: ["total"],
          refs: ["price", "tax"],
          parents: ["price", "tax"],
          diagnostics: [],
        },
      });
    } finally {
      await close();
    }
  }, 30_000);

  it("reruns the cells that read an edited cell when it runs", async () => {
    const { notebook, stream, close } = await open();

    try {
      const first = await stream.run("price");

      expect(["price", "tax", "total"].map(stream.latest)).toEqual([
        { runId: first, outcome: { kind: "succeeded" }, output: "120" },
        { runId: first, outcome: { kind: "succeeded" }, output: "30" },
        { runId: first, outcome: { kind: "succeeded" }, output: "150" },
      ]);

      data(
        await notebook.edit([
          {
            kind: "replace_cell",
            base_etag: "*",
            cell: { id: "price", code: "price = 200" },
          },
        ]),
      );
      const second = await stream.run("price");

      expect(["price", "tax", "total"].map(stream.latest)).toEqual([
        { runId: second, outcome: { kind: "succeeded" }, output: "200" },
        { runId: second, outcome: { kind: "succeeded" }, output: "50" },
        { runId: second, outcome: { kind: "succeeded" }, output: "250" },
      ]);
      expect(
        [...stream.state.variables.values()].map((item) => [item.name, item.preview]),
      ).toEqual([
        ["price", "200"],
        ["tax", "50"],
        ["total", "250"],
      ]);
    } finally {
      await close();
    }
  }, 30_000);

  it("fails a created cell that reads an undefined name", async () => {
    const { notebook, stream, close } = await open();

    try {
      data(
        await notebook.edit([
          {
            kind: "create_cell",
            cell: { id: "discount", code: "discount = total * rate" },
          },
        ]),
      );
      await stream.run("price", "discount");

      expect(stream.latest("total").output).toBe("150");
      expect(stream.latest("discount")).toMatchObject({
        outcome: { kind: "failed", error: { message: "rate is not defined" } },
        output: null,
      });
    } finally {
      await close();
    }
  }, 30_000);
});

it("declares each cell that sets a number as a parameter", async () => {
  const scope = Scope.makeUnsafe();
  try {
    const served = await Effect.runPromise(
      serveHost({ host: layer, port: 0, discovery: false }).pipe(Scope.provide(scope)),
    );
    const client = Session.connect({ url: served.api, token: served.token });
    const host = new Session.HostSession(client);
    try {
      const [record] = (await host.ready).notebooks.values();
      if (!record) {
        throw new Error("The order is missing from the catalog");
      }
      const session = new Session.NotebookSession(client.notebook(record.id));
      try {
        const { syntax, cells } = await session.waitFor(
          (state) => state.syntax !== null,
        );
        const described = [...cells.values()].map((cell) => ({
          code: cell.code,
          parameters: syntax?.cells[cell.id]?.parameters.map(({ name, literal }) => ({
            name,
            literal,
          })),
        }));

        expect(syntax?.language).toBe("plaintext");
        expect(described).toContainEqual({
          code: "price = 120",
          parameters: [
            { name: "price", literal: { kind: "number", value: 120, integer: true } },
          ],
        });
        expect(described).toContainEqual({
          code: "tax = price * 0.25",
          parameters: [],
        });
      } finally {
        session.close();
      }
    } finally {
      host.close();
    }
  } finally {
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
});
