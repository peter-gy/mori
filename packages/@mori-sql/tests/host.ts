import { setTimeout as delay } from "node:timers/promises";
import * as Fs from "node:fs/promises";
import * as Os from "node:os";
import * as Path from "node:path";
import * as NodeHttp from "node:http";
import { Client } from "@marimo-team/client";
import type { NotebookClient, Result } from "@marimo-team/client";
import { Host, Http, Protocol } from "@mori/core";
import { Effect, Exit, Layer, Scope, Schema } from "effect";
import { expect } from "vite-plus/test";
import { Workspace } from "../src/host.ts";
import { createEcommerceDuckDb, createResearchGraphSqlite } from "./fixtures.ts";

export function data<A, E>(reply: Result<A, E>) {
  if (!reply.ok) {
    throw new Error(JSON.stringify(reply.problem));
  }

  return reply.data;
}

export async function snapshot(nb: NotebookClient) {
  const cells: Array<Protocol.Cell> = [],
    variables: Array<Protocol.Variable> = [],
    executions: Array<Protocol.Execution> = [],
    outputs: Array<Protocol.Output> = [];

  let analysis: Protocol.Analysis | undefined;

  const stream = nb.events({
    kinds: ["cell", "analysis", "variable", "execution", "output"],
  });

  try {
    for await (const ev of stream) {
      switch (ev.event) {
        case "cell":
          cells.push(Schema.decodeUnknownSync(Protocol.Schemas.Cell)(ev.data.cell));
          break;
        case "analysis":
          analysis = Schema.decodeUnknownSync(
            Schema.Struct({ analysis: Protocol.Schemas.Analysis }),
          )(ev.data).analysis;
          break;
        case "variable":
          variables.push(
            Schema.decodeUnknownSync(Protocol.Schemas.Variable)(ev.data.variable),
          );
          break;
        case "execution":
          executions.push(
            Schema.decodeUnknownSync(Protocol.Schemas.Execution)(ev.data.execution),
          );
          break;
        case "output":
          outputs.push(
            Schema.decodeUnknownSync(Protocol.Schemas.Output)(ev.data.output),
          );
          break;
        case "ready":
          return { cells, analysis, variables, executions, outputs };
        case "cell.removed": {
          throw new Error('Not implemented yet: "cell.removed" case');
        }
        case "execution.removed": {
          throw new Error('Not implemented yet: "execution.removed" case');
        }
        case "reset": {
          throw new Error('Not implemented yet: "reset" case');
        }
        case "variable.removed": {
          throw new Error('Not implemented yet: "variable.removed" case');
        }
      }
    }
  } finally {
    stream.close();
  }

  throw new Error("Notebook stream closed before ready");
}

export async function setup(
  engine: "duckdb" | "sqlite",
  options: Workspace.Options = {},
) {
  const dir = await Fs.mkdtemp(Path.join(Os.tmpdir(), "mori-sql-test-"));

  const path = Path.join(
    dir,
    engine === "duckdb" ? "ecommerce_analytics.duckdb" : "research_graph.sqlite",
  );

  const scope = Scope.makeUnsafe();
  let close: (() => Promise<void>) | undefined;

  try {
    await (engine === "duckdb" ? createEcommerceDuckDb : createResearchGraphSqlite)(
      path,
    );

    const sql = await Effect.runPromise(
      Workspace.make({ directory: dir, pollIntervalMs: 0, ...options }).pipe(
        Scope.provide(scope),
      ),
    );

    const app = Http.toWebHandler(Layer.succeed(Host.Service, sql.host), {
      token: "local-sql",
    });

    const server = NodeHttp.createServer(Http.nodeListener(app));
    await new Promise<void>((r) => {
      server.listen(0, "127.0.0.1", r);
    });
    close = async () => {
      server.closeAllConnections();
      await new Promise((r) => {
        server.close(r);
      });
      await app.dispose();
    };

    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Expected a TCP listener");
    }
    const client = new Client("http://127.0.0.1:" + address.port + Protocol.basePath, {
      token: "local-sql",
    });

    let id = "";

    for await (const ev of client.events()) {
      if (ev.event === "notebook") {
        id = ev.data.notebook.id;
      }

      if (ev.event === "ready") {
        break;
      }
    }

    const notebook = client.notebook(id);
    const handle = await Effect.runPromise(sql.host.notebook(id));
    const start = data(await notebook.start());
    await Effect.runPromise(handle.awaitRuntime(start.id));

    const finish = async (runId: string) =>
      await Effect.runPromise(handle.awaitRun(runId));

    const run = async (...ids: Array<string>) => {
      const submitted = data(await notebook.run({ cells: ids.map((id) => ({ id })) }));

      return (await finish(submitted.id))?.state;
    };

    const add = async (id: string, code: string) =>
      data(await notebook.edit([{ kind: "create_cell", cell: { id, code } }]));

    return {
      sql,
      url: "http://127.0.0.1:" + address.port + Protocol.basePath,
      path,
      client,
      notebook,
      handle,
      add,
      run,
      finish,
      async close() {
        try {
          await close?.();
        } finally {
          await Effect.runPromise(Scope.close(scope, Exit.void));
          await Fs.rm(dir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    await close?.();
    await Effect.runPromise(Scope.close(scope, Exit.void));
    await Fs.rm(dir, { recursive: true, force: true });
    throw error;
  }
}

export async function interrupted(
  s: Awaited<ReturnType<typeof setup>>,
  query: string,
  mode: "cancel" | "interrupt",
) {
  await s.add("slow", query);
  const running = Promise.withResolvers<void>();
  const stream = s.notebook.events({ kinds: ["execution"] });
  stream.subscribe((ev) => {
    if (
      ev.event === "execution" &&
      ev.data.execution.cell_id === "slow" &&
      ev.data.execution.state.status === "running"
    ) {
      running.resolve();
    }
  }, running.reject);

  try {
    const submitted = data(await s.notebook.run({ cells: [{ id: "slow" }] }));
    await running.promise;
    // A cell reports that it runs before its statement does, and only a running statement
    // costs a SQLite session its process.
    await delay(50);

    if (mode === "cancel") {
      data(await s.notebook.cancel({ runId: submitted.id }));
    } else {
      data(await s.notebook.interrupt());
    }
    expect((await s.finish(submitted.id))?.state).toMatchObject({
      status: "completed",
      outcome: { kind: "cancelled" },
    });
    await s.add("recovered", "SELECT 42");
    expect(await s.run("recovered")).toMatchObject({ outcome: { kind: "succeeded" } });
  } finally {
    stream.close();
  }
}
