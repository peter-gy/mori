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
import { Effect, Exit, Layer, Redacted, Schema, Scope } from "effect";
import * as ExampleApi from "../src/ExampleApi.ts";
import { HurlHost } from "../src/index.ts";

export function data<A, E>(reply: Result<A, E>): A {
  if (!reply.ok) {
    throw new Error(JSON.stringify(reply.problem));
  }

  return reply.data;
}

/** Waits until `check` holds, polling for up to five seconds. */
export const until = async (check: () => Promise<boolean>): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await check()) {
      return;
    }

    await NodeTimers.setTimeout(25);
  }

  throw new Error("Timed out");
};

/** The records a notebook stream's snapshot holds. */
export interface State {
  readonly cells: Array<Protocol.Cell>;
  readonly analysis: Protocol.Analysis | undefined;
  readonly variables: Array<Protocol.Variable>;
  readonly executions: Array<Protocol.Execution>;
  readonly outputs: Array<Protocol.Output>;
  readonly consoles: Array<Protocol.Console>;
}

const AnalysisMessage = Schema.Struct({ analysis: Protocol.Schemas.Analysis });

async function snapshot(notebook: NotebookClient): Promise<State> {
  const state: State = {
    cells: [],
    analysis: undefined,
    variables: [],
    executions: [],
    outputs: [],
    consoles: [],
  };
  let analysis: Protocol.Analysis | undefined;
  const stream = notebook.events({
    kinds: ["cell", "analysis", "variable", "execution", "output", "console"],
  });

  try {
    for await (const event of stream) {
      switch (event.event) {
        case "cell":
          state.cells.push(
            Schema.decodeUnknownSync(Protocol.Schemas.Cell)(event.data.cell),
          );
          break;
        case "analysis":
          analysis = Schema.decodeUnknownSync(AnalysisMessage)(event.data).analysis;
          break;
        case "variable":
          state.variables.push(
            Schema.decodeUnknownSync(Protocol.Schemas.Variable)(event.data.variable),
          );
          break;
        case "execution":
          state.executions.push(
            Schema.decodeUnknownSync(Protocol.Schemas.Execution)(event.data.execution),
          );
          break;
        case "output":
          state.outputs.push(
            Schema.decodeUnknownSync(Protocol.Schemas.Output)(event.data.output),
          );
          break;
        case "console":
          state.consoles.push(
            Schema.decodeUnknownSync(Protocol.Schemas.Console)(event.data.console),
          );
          break;
        case "ready":
          return { ...state, analysis };
        default:
          break;
      }
    }
  } finally {
    stream.close();
  }

  throw new Error("The notebook stream closed before ready");
}

/** The latest execution of a cell, with its output, console text, and variables. */
export function result(state: State, cellId: string) {
  const execution = state.executions.find((item) => item.cell_id === cellId);
  const id = execution?.id;

  return {
    execution,
    outcome:
      execution?.state.status === "completed" ? execution.state.outcome : undefined,
    output: state.outputs.find((item) => item.execution_id === id)?.media ?? null,
    console: state.consoles
      .filter((item) => item.execution_id === id)
      .map((item) => (item.content.kind === "text" ? item.content.text : ""))
      .join(""),
    variables: state.variables.filter((item) => item.execution_id === id),
  };
}

export interface Opened {
  /** The example API's origin, which cells read as `{{api}}`. */
  readonly api: string;
  /** The password cells read as the secret `{{api_password}}`. */
  readonly password: string;
  readonly url: string;
  readonly root: string;
  readonly client: Client;
  readonly host: Host.Interface;
  readonly project: Protocol.Project | undefined;
  readonly notebooks: ReadonlyArray<Protocol.NotebookRecord>;
  /** The notebook stored at `path` when the host opened. */
  readonly notebook: (path: string) => Promise<Notebook>;
  readonly close: () => Promise<void>;
}

interface Notebook {
  readonly id: string;
  readonly client: NotebookClient;
  readonly start: () => Promise<void>;
  /** Restarts the runtime and waits until the replacement is ready. */
  readonly restart: () => Promise<void>;
  readonly runtime: () => Promise<Protocol.Runtime | null>;
  /** Runs cells and waits for the run to complete. */
  readonly run: (...ids: Array<string>) => Promise<Protocol.Run>;
  /** Runs scratch code and waits for the run to complete. */
  readonly execute: (code: string) => Promise<Protocol.Run>;
  /** Waits for a run the client submitted. */
  readonly finish: (runId: string) => Promise<Protocol.Run>;
  readonly add: (id: string, code: string) => Promise<void>;
  /** Replaces a cell's code, keeping the name test files give it, which is its id. */
  readonly replace: (id: string, code: string) => Promise<void>;
  readonly state: () => Promise<State>;
}

/**
 * Serves `files` from a fresh root through the HTTP API, for the stock client, beside
 * a fresh example API whose origin cells read as `{{api}}` and whose password they
 * read as the secret `{{api_password}}`. `options` may take the API's origin, to
 * allow it.
 */
export async function open(
  files: Readonly<Record<string, string>>,
  options:
    | Omit<HurlHost.Options, "root">
    | ((api: string) => Omit<HurlHost.Options, "root">) = {},
): Promise<Opened> {
  const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-hurl-test-"));
  const scope = Scope.makeUnsafe();
  let stopServer: (() => Promise<void>) | null = null;

  const close = async () => {
    try {
      await stopServer?.();
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await NodeFs.rm(root, { recursive: true, force: true });
    }
  };

  try {
    for (const [path, text] of Object.entries(files)) {
      await NodeFs.mkdir(NodePath.dirname(NodePath.join(root, path)), {
        recursive: true,
      });
      await NodeFs.writeFile(NodePath.join(root, path), text);
    }

    const api = await Effect.runPromise(ExampleApi.serve().pipe(Scope.provide(scope)));
    const host = await Effect.runPromise(
      HurlHost.make({
        root,
        variables: { api: api.url },
        secrets: { api_password: Redacted.make(api.password) },
        ...(typeof options === "function" ? options(api.url) : options),
      }).pipe(Scope.provide(scope)),
    );
    const app = Http.toWebHandler(Layer.succeed(Host.Service, host), { token: "hurl" });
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

    const { port } = address;
    const client = new Client(`http://127.0.0.1:${port}${Protocol.basePath}`, {
      token: "hurl",
    });
    const records: Array<Protocol.NotebookRecord> = [];
    let project: Protocol.Project | undefined;

    for await (const event of client.events()) {
      if (event.event === "project") {
        project = Schema.decodeUnknownSync(Protocol.Schemas.Project)(
          event.data.project,
        );
      }

      if (event.event === "notebook") {
        records.push(
          Schema.decodeUnknownSync(Protocol.Schemas.Notebook)(event.data.notebook),
        );
      }

      if (event.event === "ready") {
        break;
      }
    }

    const notebook = async (path: string): Promise<Notebook> => {
      const record = records.find((item) => item.path === path);

      if (record === undefined) {
        throw new Error("No notebook at " + path);
      }

      return attach(client, host, record.id);
    };

    return {
      api: api.url,
      password: api.password,
      root,
      url: `http://127.0.0.1:${port}${Protocol.basePath}`,
      client,
      host,
      project,
      notebooks: records,
      notebook,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Drives one notebook through the stock client and its handle's run waiters. */
async function attach(
  client: Client,
  host: Host.Interface,
  id: string,
): Promise<Notebook> {
  const notebook = client.notebook(Protocol.Schemas.NotebookId.make(id));
  const handle = await Effect.runPromise(host.notebook(id));

  const finish = async (runId: string) => {
    const run = await Effect.runPromise(handle.awaitRun(runId));

    if (run === undefined) {
      throw new Error("Run " + runId + " is gone");
    }

    return run;
  };

  return {
    id,
    client: notebook,
    start: async () => {
      const runtime = data(await notebook.start());

      await Effect.runPromise(handle.awaitRuntime(runtime.id));
    },
    restart: async () => {
      const runtime = data(await notebook.restart());

      await Effect.runPromise(handle.awaitRuntime(runtime.id));
    },
    runtime: () => Effect.runPromise(handle.runtime),
    run: async (...ids) =>
      finish(data(await notebook.run({ cells: ids.map((cell) => ({ id: cell })) })).id),
    execute: async (code) => finish(data(await notebook.execute({ code })).id),
    finish,
    add: async (cell, code) => {
      data(await notebook.edit([{ kind: "create_cell", cell: { id: cell, code } }]));
    },
    replace: async (cell, code) => {
      data(
        await notebook.edit([
          {
            kind: "replace_cell",
            base_etag: "*",
            cell: { id: cell, name: cell, code },
          },
        ]),
      );
    },
    state: () => snapshot(notebook),
  };
}

/** A notebook file of anonymous-free cells, named by their ids. */
export const notebookFile = (cells: Readonly<Record<string, string>>): string =>
  Object.entries(cells)
    .map(([name, code]) => "# @cell " + name + "\n" + code + "\n")
    .join("\n");
