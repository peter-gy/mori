import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { Client } from "@marimo-team/client";
import type { NotebookClient, Result } from "@marimo-team/client";
import * as Host from "@mori/core/Host";
import * as Http from "@mori/core/Http";
import * as Protocol from "@mori/core/Protocol";
import { Context, Effect, Exit, Layer, Schema, Scope } from "effect";
import { ComposeHost, Engines, Format } from "../src/index.ts";

export function data<A, E>(reply: Result<A, E>): A {
  if (!reply.ok) {
    throw new Error(JSON.stringify(reply.problem));
  }

  return reply.data;
}

/** Waits until `check` holds, polling for up to ten seconds. */
export const until = async (
  check: () => boolean | Promise<boolean>,
  within = 10_000,
): Promise<void> => {
  for (let attempt = 0; attempt < within / 25; attempt++) {
    if (await check()) {
      return;
    }

    await NodeTimers.setTimeout(25);
  }

  throw new Error("Timed out");
};

/** A composite document file of cells named by their ids. */
export const document = (cells: Readonly<Record<string, string>>): string =>
  Format.encode({
    cells: Object.entries(cells).map(([id, code]) => ({
      id: Protocol.Schemas.CellId.make(id),
      code,
      name: id,
      config: { column: null, disabled: false, hide_code: false, expand_output: false },
    })),
  });

/** The records a notebook stream holds, kept current as events arrive. */
export interface State {
  readonly cells: Map<string, Protocol.Cell>;
  readonly executions: Map<string, Protocol.Execution>;
  readonly variables: Map<string, Protocol.Variable>;
  readonly outputs: Map<string, Protocol.Output>;
  readonly inputs: Map<string, Protocol.Input>;
  readonly runs: Map<string, Protocol.Run>;
  analysis: Protocol.Analysis | null;
  runtime: Protocol.Runtime | null;
  ready: boolean;
}

const decode = {
  cell: Schema.decodeUnknownSync(Schema.Struct({ cell: Protocol.Schemas.Cell })),
  execution: Schema.decodeUnknownSync(
    Schema.Struct({ execution: Protocol.Schemas.Execution }),
  ),
  variable: Schema.decodeUnknownSync(
    Schema.Struct({ variable: Protocol.Schemas.Variable }),
  ),
  output: Schema.decodeUnknownSync(Schema.Struct({ output: Protocol.Schemas.Output })),
  input: Schema.decodeUnknownSync(Schema.Struct({ input: Protocol.Schemas.Input })),
  run: Schema.decodeUnknownSync(Schema.Struct({ run: Protocol.Schemas.Run })),
  analysis: Schema.decodeUnknownSync(
    Schema.Struct({ analysis: Protocol.Schemas.Analysis }),
  ),
  runtime: Schema.decodeUnknownSync(
    Schema.Struct({ runtime: Protocol.Schemas.Runtime }),
  ),
  removed: Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String })),
};

/** Follows a notebook stream with the stock client, applying each record to a state. */
export function follow(notebook: NotebookClient) {
  const state: State = {
    cells: new Map(),
    executions: new Map(),
    variables: new Map(),
    outputs: new Map(),
    inputs: new Map(),
    runs: new Map(),
    analysis: null,
    runtime: null,
    ready: false,
  };
  const events = notebook.events();

  events.subscribe((event) => {
    const body: unknown = event.data;

    switch (event.event) {
      case "reset":
        state.cells.clear();
        state.executions.clear();
        state.variables.clear();
        state.outputs.clear();
        state.inputs.clear();
        state.runs.clear();
        state.analysis = null;
        state.runtime = null;
        state.ready = false;
        break;
      case "ready":
        state.ready = true;
        break;
      case "cell": {
        const { cell } = decode.cell(body);
        state.cells.set(cell.id, cell);
        break;
      }
      case "cell.removed":
        state.cells.delete(decode.removed(body).id);
        break;
      case "execution": {
        const { execution } = decode.execution(body);
        state.executions.set(execution.id, execution);
        break;
      }
      case "execution.removed": {
        const { id } = decode.removed(body);
        state.executions.delete(id);
        for (const items of [state.inputs, state.outputs, state.variables]) {
          for (const [key, item] of items) {
            if (item.execution_id === id) {
              items.delete(key);
            }
          }
        }
        break;
      }
      case "variable": {
        const { variable } = decode.variable(body);
        state.variables.set(variable.id, variable);
        break;
      }
      case "variable.removed":
        state.variables.delete(decode.removed(body).id);
        break;
      case "output": {
        const { output } = decode.output(body);
        state.outputs.set(output.id, output);
        break;
      }
      case "input": {
        const { input } = decode.input(body);
        state.inputs.set(input.id, input);
        break;
      }
      case "run": {
        const { run } = decode.run(body);
        state.runs.set(run.id, run);
        break;
      }
      case "run.removed":
        state.runs.delete(decode.removed(body).id);
        break;
      case "analysis":
        state.analysis = decode.analysis(body).analysis;
        break;
      case "runtime":
        state.runtime = decode.runtime(body).runtime;
        break;
      default:
        break;
    }
  });

  return { state, close: () => events.close() };
}

/** The latest execution of a cell, and what it bound and showed. */
export function latest(state: State, cellId: string) {
  const execution = [...state.executions.values()].findLast(
    (item) => item.cell_id === cellId,
  );
  const id = execution?.id;

  return {
    execution,
    outcome:
      execution?.state.status === "completed" ? execution.state.outcome : undefined,
    dependsOn:
      execution?.state.status === "completed" ? execution.state.depends_on : undefined,
    variables: [...state.variables.values()].filter((item) => item.execution_id === id),
    output:
      [...state.outputs.values()].find((item) => item.execution_id === id)?.media ??
      null,
  };
}

/**
 * The spec's freshness verdict for each cell's latest execution, from the stream's
 * public records alone, sharing no code with mori's own reducers.
 */
export function freshness(state: State): Map<string, string> {
  const variables = new Map(
    [...state.variables.values()].map((item) => [item.name, item]),
  );
  const executions = new Map<string, Protocol.Execution>(
    [...state.executions.values()].map((item) => [item.id, item]),
  );
  const memo = new Map<string, string>();

  const verdict = (execution: Protocol.Execution): string => {
    const known = memo.get(execution.id);

    if (known !== undefined) {
      return known;
    }

    memo.set(execution.id, "current");

    if (execution.state.status !== "completed") {
      return "pending";
    }

    let reason = "current";
    const dependencies = Object.entries(execution.state.depends_on);

    for (const [name, revision] of dependencies) {
      const variable = variables.get(name);

      if (
        (revision === null && variable !== undefined) ||
        (revision !== null &&
          (variable === undefined ||
            variable.revision.execution_id !== revision.execution_id))
      ) {
        reason = "replaced";
        break;
      }
    }

    if (reason === "current") {
      for (const [name, revision] of dependencies) {
        const variable = variables.get(name);

        if (
          revision !== null &&
          variable !== undefined &&
          variable.revision.update > revision.update
        ) {
          reason = "updated";
          break;
        }
      }
    }

    const cell =
      execution.cell_id === null ? undefined : state.cells.get(execution.cell_id);

    if (
      reason === "current" &&
      cell !== undefined &&
      cell.code_fingerprint !== execution.code_fingerprint
    ) {
      reason = "edited";
    }

    if (reason === "current") {
      for (const [name] of dependencies) {
        const binder = executions.get(variables.get(name)?.execution_id ?? "");
        const inner = binder === undefined ? "current" : verdict(binder);

        if (inner !== "current") {
          reason = inner;
          break;
        }
      }
    }

    memo.set(execution.id, reason);

    return reason;
  };

  const result = new Map<string, string>();

  for (const cell of state.cells.keys()) {
    const execution = latest(state, cell).execution;

    if (execution !== undefined) {
      result.set(cell, verdict(execution));
    }
  }

  return result;
}

export interface Opened {
  readonly root: string;
  readonly client: Client;
  readonly host: Host.Interface;
  readonly notebooks: ReadonlyArray<Protocol.NotebookRecord>;
  /** The notebook stored at `path` when the host opened. */
  readonly notebook: (path: string) => Promise<Driver>;
  readonly close: () => Promise<void>;
}

interface Driver {
  readonly id: string;
  readonly client: NotebookClient;
  readonly start: () => Promise<Protocol.Runtime>;
  /** Restarts the runtime and waits until the replacement is ready. */
  readonly restart: () => Promise<Protocol.Runtime>;
  /** Waits for a run the client submitted, returning it completed. */
  readonly finish: (runId: string) => Promise<Protocol.Run>;
  /** Runs cells by id with their current etags, and waits for the run. */
  readonly run: (...ids: Array<string>) => Promise<Protocol.Run>;
  readonly replace: (id: string, code: string) => Promise<Protocol.EditResponse>;
}

/** Options for {@link open}. */
export interface OpenOptions extends Partial<
  Pick<
    ComposeHost.Options,
    "engines" | "python" | "onCellChange" | "grants" | "linkDepth" | "linkTimeout"
  >
> {
  readonly state?: string;
  /** Serves this directory, which outlives the host, instead of a fresh one. */
  readonly root?: string;
  /** The loggers and tracer the host reports to. Defaults to Effect's own. */
  readonly observers?: Context.Context<never>;
}

/** Serves `files` from a fresh root through the HTTP API, for the stock client. */
export async function open(
  files: Readonly<Record<string, string>>,
  options: OpenOptions = {},
): Promise<Opened> {
  const root =
    options.root ??
    (await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-compose-test-")));
  const state = options.state ?? NodePath.join(root, ".state");
  const scope = Scope.makeUnsafe();
  let stopServer: (() => Promise<void>) | null = null;

  const close = async () => {
    try {
      await stopServer?.();
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      if (options.root === undefined) {
        await NodeFs.rm(root, { recursive: true, force: true });
      }
    }
  };

  try {
    for (const [path, text] of Object.entries(files)) {
      await NodeFs.mkdir(NodePath.dirname(NodePath.join(root, path)), {
        recursive: true,
      });
      await NodeFs.writeFile(NodePath.join(root, path), text);
    }

    const host = await Effect.runPromise(
      ComposeHost.make({
        root,
        engines: options.engines ?? [Engines.sql, Engines.js],
        python: options.python,
        onCellChange: options.onCellChange,
        state,
        grants: options.grants,
        linkDepth: options.linkDepth,
        linkTimeout: options.linkTimeout,
      }).pipe(
        Scope.provide(scope),
        Effect.provideContext(options.observers ?? Context.empty()),
      ),
    );
    const app = Http.toWebHandler(Layer.succeed(Host.Service, host), {
      token: "compose",
      context: options.observers,
    });
    const server = NodeHttp.createServer(Http.nodeListener(app));

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    stopServer = async () => {
      server.closeAllConnections();
      await new Promise((resolve) => {
        server.close(resolve);
      });
      await app.dispose();
    };
    const address = server.address();

    if (address === null || typeof address === "string") {
      throw new Error("The server has no port");
    }

    const client = new Client(`http://127.0.0.1:${address.port}${Protocol.basePath}`, {
      token: "compose",
    });
    const records: Array<Protocol.NotebookRecord> = [];

    for await (const event of client.events()) {
      if (event.event === "notebook") {
        records.push(
          Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(event.data.notebook),
        );
      }

      if (event.event === "ready") {
        break;
      }
    }

    const notebook = async (path: string): Promise<Driver> => {
      const record = records.find((item) => item.path === path);

      if (record === undefined) {
        throw new Error("No notebook at " + path);
      }

      const handle = await Effect.runPromise(host.notebook(record.id));
      const stock = client.notebook(Protocol.Schemas.NotebookId.make(record.id));

      const finish = async (runId: string) => {
        const run = await Effect.runPromise(handle.awaitRun(runId));

        if (run === undefined) {
          throw new Error("Run " + runId + " is gone");
        }

        return run;
      };

      const ready = async <E>(reply: Result<{ readonly id: string }, E>) => {
        const runtime = data(reply);

        await Effect.runPromise(handle.awaitRuntime(runtime.id));

        return Schema.decodeUnknownSync(Protocol.Schemas.Runtime)(runtime);
      };

      return {
        id: record.id,
        client: stock,
        start: async () => ready(await stock.start()),
        restart: async () => ready(await stock.restart()),
        finish,
        run: async (...ids) => {
          const current = await Effect.runPromise(handle.document);
          const cells = ids.map((id) => ({
            id,
            etag: current.cells.get(id)?.etag ?? "",
          }));

          return finish(data(await stock.run({ cells })).id);
        },
        replace: async (id, code) => {
          const current = await Effect.runPromise(handle.document);
          const etag = current.cells.get(id)?.etag ?? "*";

          return Schema.decodeUnknownSync(Protocol.Schemas.EditResponse)(
            data(
              await stock.edit([
                { kind: "replace_cell", base_etag: etag, cell: { id, name: id, code } },
              ]),
            ),
          );
        },
      };
    };

    return { root, client, host, notebooks: records, notebook, close };
  } catch (error) {
    await close();
    throw error;
  }
}
