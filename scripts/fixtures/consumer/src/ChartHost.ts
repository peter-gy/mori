/**
 * Serves two chart documents on a port of this machine: `draft`, which clients edit and
 * run, and `published`, which they only read.
 *
 * @module
 */
import * as NodeHttp from "node:http";
import { Effect, Layer } from "effect";
import * as Host from "mori/core/Host";
import * as Http from "mori/core/Http";
import { basePath, Schemas } from "mori/core/Protocol";
import type * as Records from "mori/core/Records";
import * as ChartBackend from "./ChartBackend.ts";
import type * as Sandbox from "./Sandbox.ts";

export interface Options {
  readonly sandbox: Sandbox.Sandbox;
  readonly token: string;
  /** Receives every event of `draft`, for an application that keeps a history. */
  readonly record: (written: Records.Written) => void;
}

/** What a client may do to `draft`. Whoever may run it may also interrupt and cancel. */
export const operations = [
  "notebook.edit",
  "runtime.run",
  "runtime.interrupt",
  "runtime.cancel",
];

/** Serves the documents until the scope closes. */
export const serve = Effect.fnUntraced(function* (options: Options) {
  const host = yield* Host.make({ operations });
  const backend = ChartBackend.make(options.sandbox);
  const projectId = Schemas.ProjectId.make("charts");
  yield* host.addProject(
    {
      id: projectId,
      name: "Charts",
      root: null,
      status: "indexed",
      message: null,
      operations: [],
    },
    { backend },
  );
  const register = (id: string, permitted: ReadonlyArray<string>) =>
    host.registerNotebook({
      projectId,
      id: Schemas.NotebookId.make(id),
      name: id,
      operations: permitted,
      cells: ChartBackend.cells({ query: "a 1\nb 2", chart: "bar" }),
      backend,
    });
  const draft = yield* register("draft", operations);
  yield* register("published", []);
  yield* host.follow(draft.id, options.record);
  // Clients may not start a runtime, so the application does.
  yield* draft.start(null);

  const web = Http.toWebHandler(Layer.succeed(Host.Service, host), {
    token: options.token,
    context: yield* Effect.context<never>(),
  });
  yield* Effect.addFinalizer(() => Effect.promise(web.dispose));
  const server = yield* Effect.acquireRelease(
    Effect.callback<NodeHttp.Server>((resume) => {
      const listening = NodeHttp.createServer(Http.nodeListener(web));
      listening.listen(0, "127.0.0.1", () => resume(Effect.succeed(listening)));
    }),
    (listening) =>
      Effect.callback<void>((resume) => {
        listening.close(() => resume(Effect.void));
        listening.closeAllConnections();
      }),
  );
  const address = server.address();
  if (address === null || typeof address === "string") {
    return yield* Effect.die(new Error("The server has no port"));
  }
  return {
    draft,
    url: `http://127.0.0.1:${address.port}${basePath}`,
    /** Breaks every connection, as a network that goes away does. */
    disconnect: Effect.sync(() => server.closeAllConnections()),
  };
});
