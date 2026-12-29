/**
 * Serves an engine's documents from a fresh directory over HTTP and drives them through
 * the stock `@marimo-team/client`, as every client of a host does.
 *
 * {@link open} writes the files, builds the engine's host, listens on a free loopback
 * port, and reads the project's notebooks. Each {@link Notebook} starts, runs, and
 * edits one of them through the client and waits on the host's run and runtime
 * waiters, so a test asserts on what a client reads afterwards.
 *
 * ```ts
 * import * as Served from "@mori/core/testing/Served";
 * import { implementation } from "../src/host.ts";
 *
 * const file = Served.cellFile("--");
 * const s = await Served.open(implementation, { "a.lua": file({ n: "n = 1" }) });
 * try {
 *   const notebook = await s.notebook("a.lua");
 *   await notebook.start();
 *   await notebook.run("n");
 *   expect(Served.result(await notebook.state(), "n").outcome?.kind).toBe("succeeded");
 * } finally {
 *   await s.close();
 * }
 * ```
 *
 * Tests of other workspace packages import it as `@mori/core/testing/Served`.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeHttp from "node:http";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { Client } from "@marimo-team/client";
import type { NotebookClient, Result } from "@marimo-team/client";
import type * as Bindings from "@mori/protocol/Bindings";
import * as Relations from "@mori/protocol/Relations";
import * as Results from "@mori/protocol/Results";
import type * as Trials from "@mori/protocol/Trials";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import type * as Engine from "../src/Engine.ts";
import * as Host from "../src/Host.ts";
import * as Http from "../src/Http.ts";
import * as Protocol from "../src/Protocol.ts";

/** The data of a successful reply, or a thrown error carrying its problem. */
export function data<A, E>(reply: Result<A, E>): A {
  if (!reply.ok) {
    throw new Error(JSON.stringify(reply.problem));
  }

  return reply.data;
}

/** Waits until `check` holds, polling every 25 ms for up to `within` milliseconds. */
export const until = async (
  check: () => boolean | Promise<boolean>,
  within = 5000,
): Promise<void> => {
  for (let attempt = 0; attempt < within / 25; attempt++) {
    if (await check()) {
      return;
    }

    await NodeTimers.setTimeout(25);
  }

  throw new Error("Timed out");
};

/**
 * A document file of the given cells, each under a `<comment> @cell <id>` line and
 * named by its id, as `CellFile` engines store them.
 */
export const cellFile =
  (comment: string) =>
  (cells: Readonly<Record<string, string>>): string =>
    Object.entries(cells)
      .map(([name, code]) => comment + " @cell " + name + "\n" + code + "\n")
      .join("\n");

/**
 * Whether the program an engine needs is installed. With `MORI_REQUIRE_<PROGRAM>=1`, as in
 * CI, a missing program throws, so the tests that need it cannot be skipped unnoticed.
 */
export function installed({ requires }: Engine.Implementation): boolean {
  if (requires === undefined || requires.find() !== undefined) {
    return true;
  }
  if (process.env[`MORI_REQUIRE_${requires.program.toUpperCase()}`] === "1") {
    throw new Error(requires.hint);
  }

  return false;
}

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
  const described = Results.detach(
    state.outputs.find((item) => item.execution_id === id)?.media ?? null,
  );
  const shown = Relations.detach(described.media);

  return {
    execution,
    outcome:
      execution?.state.status === "completed" ? execution.state.outcome : undefined,
    /** What the output shows, without the table its media describes. */
    output: shown.media,
    /** The table the output describes, if it describes one. */
    relation: shown.descriptor,
    /** The parts of the output as data, and the inputs that lead to it. */
    results: described.results,
    /** The console's text, with the data of any media it printed. */
    console: state.consoles
      .filter((item) => item.execution_id === id)
      .map((item) =>
        item.content.kind === "text" ? item.content.text : item.content.media.data,
      )
      .join(""),
    variables: state.variables.filter((item) => item.execution_id === id),
  };
}

/** A host served on loopback, with the notebooks its project held when it opened. */
export interface Opened {
  readonly url: string;
  /** The bearer token the host accepts, which no other text in a test holds. */
  readonly token: string;
  readonly root: string;
  readonly client: Client;
  readonly host: Host.Interface;
  readonly project: Protocol.Project | undefined;
  readonly notebooks: ReadonlyArray<Protocol.NotebookRecord>;
  /** The notebook stored at `path` when the host opened. */
  readonly notebook: (path: string) => Promise<Notebook>;
  /** Stops the listener, closes the host's scope, and removes the root. */
  readonly close: () => Promise<void>;
}

/** One notebook, driven through the stock client. */
export interface Notebook {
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
  /** Tries `code` in a cell as a client does while someone types it. */
  readonly press: (id: string, code: string) => Promise<Trials.Tried>;
  /** Tries `code` in a cell, and waits for the run of code that fits. */
  readonly type: (id: string, code: string) => Promise<Trials.Tried>;
  /** Asks which input makes a cell show `target`, its first number unless `place` says. */
  readonly solve: (
    cell: string,
    target: number,
    question?: Partial<Pick<Results.Solve, "place" | "input" | "within" | "time_ms">>,
  ) => Promise<Results.Solved>;
  /** Moves a live value as a client does, and waits for the cells that read it. */
  readonly commit: (binding: string, value: Schema.Json) => Promise<void>;
  /** The live values of the runtime. */
  readonly bindings: () => Promise<ReadonlyArray<Bindings.Binding>>;
  readonly state: () => Promise<State>;
}

/**
 * Runs `cell` of the one document `files` holds, whose value is a table, and answers the table's descriptor with the
 * greatest row by the first column, as a client that sorts the table reads it.
 */
export async function greatest(
  engine: Pick<Engine.Implementation, "host">,
  files: Readonly<Record<string, string>>,
  cell: string,
) {
  const s = await open(engine, files);

  try {
    const notebook = await s.notebook(Object.keys(files)[0] ?? "");

    await notebook.start();
    await notebook.run(cell);
    const { execution, relation } = result(await notebook.state(), cell);

    if (execution === undefined || relation === undefined) {
      throw new Error(`Cell ${cell} shows no table`);
    }
    const page = await Effect.runPromise(
      s.host.queryRelation(
        Protocol.Schemas.NotebookId.make(notebook.id),
        execution.id,
        relation.revision,
        {
          kind: "page",
          offset: 0,
          limit: 1,
          sort: [{ column: 0, direction: "desc" }],
        },
      ),
    );

    return {
      relation: { columns: relation.columns, rows: relation.rows },
      row: page.kind === "page" ? page.rows[0] : undefined,
    };
  } finally {
    await s.close();
  }
}

/** Serves `host` on a free loopback port to `token`, answering its API's URL and a stop. */
async function listen(host: Host.Interface, token: string) {
  const app = Http.toWebHandler(Layer.succeed(Host.Service, host), { token });
  const server = NodeHttp.createServer(Http.nodeListener(app));

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const stop = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
    await app.dispose();
  };

  if (address === null || typeof address === "string") {
    await stop();
    throw new Error("The server has no port");
  }
  return { url: `http://127.0.0.1:${address.port}${Protocol.basePath}`, stop };
}

/**
 * Serves `files` from a fresh root with `engine`'s host, for the stock client.
 *
 * `files` maps paths under the root to their text, or writes the root itself.
 */
export async function open(
  engine: Pick<Engine.Implementation, "host">,
  files: Readonly<Record<string, string>> | ((root: string) => Promise<string | void>),
  options: Omit<Engine.Options, "root"> = {},
): Promise<Opened> {
  const root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-test-"));
  const token = "token-" + NodeCrypto.randomUUID();
  const scope = Scope.makeUnsafe();
  let stop: (() => Promise<void>) | undefined;

  const close = async () => {
    try {
      await stop?.();
    } finally {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await NodeFs.rm(root, { recursive: true, force: true });
    }
  };

  try {
    if (typeof files === "function") {
      await files(root);
    } else {
      for (const [path, text] of Object.entries(files)) {
        await NodeFs.mkdir(NodePath.dirname(NodePath.join(root, path)), {
          recursive: true,
        });
        await NodeFs.writeFile(NodePath.join(root, path), text);
      }
    }

    const host = await Effect.runPromise(
      Host.build(engine.host({ root, ...options })).pipe(Scope.provide(scope)),
    );
    const served = await listen(host, token);

    stop = served.stop;
    const client = new Client(served.url, { token });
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
      root,
      url: served.url,
      token,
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
export async function attach(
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

  const press = async (cell: string, code: string) => {
    const { cells } = await Effect.runPromise(handle.document);

    return Effect.runPromise(
      host.tryCell({
        key: null,
        notebookId: Protocol.Schemas.NotebookId.make(id),
        body: {
          id: Protocol.Schemas.CellId.make(cell),
          base_etag: cells.get(cell)?.etag ?? Protocol.Schemas.Etag.make("gone"),
          code,
        },
      }),
    );
  };

  const bindings = () => Effect.runPromise(handle.bindings);

  return {
    id,
    client: notebook,
    press,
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
    type: async (cell, code) => {
      const tried = await press(cell, code);

      if (tried.kind === "accepted" && tried.run_id !== null) {
        await finish(tried.run_id);
      }

      return tried;
    },
    bindings,
    solve: async (cell, target, question = {}) => {
      const { cells } = await Effect.runPromise(handle.document);

      return Effect.runPromise(
        host.solve(Protocol.Schemas.NotebookId.make(id), {
          cell_id: Protocol.Schemas.CellId.make(cell),
          etag: cells.get(cell)?.etag ?? Protocol.Schemas.Etag.make("gone"),
          target,
          ...question,
        }),
      );
    },
    commit: async (binding, value) => {
      const held = (await bindings()).find((item) => item.id === binding);

      if (held === undefined) {
        throw new Error("No binding " + binding);
      }
      const before = new Set(
        (await snapshot(notebook)).executions.map((item) => item.run_id),
      );

      await Effect.runPromise(
        host.commitBinding({
          key: null,
          notebookId: Protocol.Schemas.NotebookId.make(id),
          body: {
            id: binding,
            runtime_id: held.runtime_id,
            revision: held.revision,
            value,
          },
        }),
      );
      await until(async () =>
        (await snapshot(notebook)).executions.some((item) => !before.has(item.run_id)),
      );
      for (const { run_id: run } of (await snapshot(notebook)).executions) {
        if (run !== null && !before.has(run)) {
          await finish(run);
        }
      }
    },
    state: () => snapshot(notebook),
  };
}
