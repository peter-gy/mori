/**
 * Runs `marimo edit` from a marimo checkout as a host for `mori demo`.
 *
 * marimo's own server is the reference host of the protocol. It publishes a discovery
 * record like `mori serve` does, so the web app reaches it the same way and its Python
 * notebooks sit next to the SQL and JavaScript hosts.
 *
 * @module
 */
import * as NodeChild from "node:child_process";
import * as NodeNet from "node:net";
import { discoverHosts } from "@marimo-team/client/node";
import type * as Gateway from "@mori/gateway/Gateway";
import { Effect, Schedule, Schema } from "effect";

/** marimo did not start. */
class MarimoError extends Schema.TaggedError<MarimoError>()("MarimoError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/** How to run marimo. */
export interface Options {
  /** A marimo checkout at the revision whose protocol mori vendors. */
  readonly checkout: string;
  /** The directory of notebooks to serve. */
  readonly notebooks: string;
}

const freePort = Effect.tryPromise({
  try: () =>
    new Promise<number>((resolve, reject) => {
      const server = NodeNet.createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() => {
          if (address === null || typeof address === "string") {
            reject(new Error("No TCP address"));
          } else {
            resolve(address.port);
          }
        });
      });
    }),
  catch: (cause) => new MarimoError({ message: "Could not find a free port", cause }),
});

const findRecord = (port: number) =>
  Effect.tryPromise({
    try: async () => {
      for await (const record of discoverHosts()) {
        if (new URL(record.url).port === String(port)) {
          return record;
        }
      }

      throw new Error(`No discovery record for port ${port} yet`);
    },
    catch: (cause) =>
      new MarimoError({ message: "marimo did not publish its record", cause }),
  });

/**
 * Starts `marimo edit` on `options.notebooks` and returns it as a managed host.
 *
 * The process stops when the scope closes.
 */
export const serve = Effect.fnUntraced(function* (options: Options) {
  const port = yield* freePort;
  const { child, ended } = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const child = NodeChild.spawn(
        "uv",
        [
          "run",
          "--project",
          options.checkout,
          "marimo",
          "edit",
          options.notebooks,
          "--headless",
          "--port",
          String(port),
        ],
        { stdio: ["ignore", "ignore", "pipe"] },
      );
      // Listen from the start, so an exit before the scope closes is not missed.
      const ended = new Promise<void>((resolve) => {
        child.once("close", () => resolve());
        child.once("error", () => resolve());
      });

      return { child, ended };
    }),
    ({ child, ended }) =>
      Effect.promise(() => {
        child.kill("SIGTERM");

        return ended;
      }).pipe(
        Effect.timeout("10 seconds"),
        Effect.catch(() =>
          Effect.promise(() => {
            child.kill("SIGKILL");

            return ended;
          }),
        ),
      ),
  );
  let exited = false;
  void ended.then(() => {
    exited = true;
  });
  let errors = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    errors = (errors + chunk.toString()).slice(-4000);
  });
  const record = yield* findRecord(port).pipe(
    Effect.retry(Schedule.spaced("250 millis").pipe(Schedule.while(() => !exited))),
    Effect.timeout("60 seconds"),
    Effect.mapError(
      (cause) =>
        new MarimoError({
          message: `marimo edit did not start${errors ? `:\n${errors}` : ""}`,
          cause,
        }),
    ),
  );
  const host: Gateway.ManagedHost = {
    id: "python",
    name: "marimo",
    url: record.url,
    token: record.token,
    engine: "python",
    description: "marimo's reference host running Python notebooks",
  };

  return host;
});
