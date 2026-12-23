/**
 * Publishes a host record so that clients on this machine can find the host.
 *
 * {@link publish} writes `<state>/marimo/hosts-v1/<uuid>.json` for the lifetime of a
 * scope, where `<state>` is `$XDG_STATE_HOME` or `~/.local/state`. The directory is
 * private to the user and the record is written atomically with mode `0600`, because
 * the record carries the token. Clients trust a record only while its process runs
 * with the start time the record names.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Discovery from "@mori/core/Discovery";
 *
 * const program = Effect.gen(function* () {
 *   const { path } = yield* Discovery.publish({
 *     url: "http://127.0.0.1:2718/api/marimo/v1",
 *     token,
 *   });
 *   yield* Effect.never; // the record is removed when the scope closes
 * }).pipe(Effect.scoped);
 * ```
 *
 * @module
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { Clock, Effect, Redacted, Schema } from "effect";
import { Schemas } from "./Protocol.ts";
import type * as Protocol from "./Protocol.ts";

/**
 * The marimo state directory that hosts publish records in and clients read them from:
 * `$XDG_STATE_HOME/marimo`, or `~/.local/state/marimo` when it is unset or blank.
 */
export const stateDir = (env: NodeJS.ProcessEnv = process.env): string => {
  const configured = env.XDG_STATE_HOME;

  return NodePath.join(
    configured?.trim()
      ? configured
      : NodePath.join(NodeOs.homedir(), ".local", "state"),
    "marimo",
  );
};

/** The record could not be written. */
export class DiscoveryError extends Schema.TaggedError<DiscoveryError>()(
  "@mori/core/DiscoveryError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  },
) {}

/** The record to publish. */
export interface Options {
  /** The API base URL on a loopback address, such as `http://127.0.0.1:2718/api/marimo/v1`. */
  readonly url: string;
  readonly token: Redacted.Redacted<string> | string;
  /** The program clients show for the host. Defaults to `mori`. */
  readonly name?: string | undefined;
  /** The marimo state directory. Defaults to {@link stateDir}. */
  readonly stateDir?: string | undefined;
}

const ps = (pid: number) =>
  new Promise<string>((resolve, reject) => {
    NodeChildProcess.execFile(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart="],
      { env: { ...process.env, LC_ALL: "C", TZ: "UTC" }, timeout: 1000 },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

/**
 * When this process started, as the operating system reports it.
 *
 * Clients compare the record's start time with `ps` to tell a live host from a
 * record a crashed one left behind, so the time comes from `ps` when it can. Without
 * `ps`, the time is derived from the process uptime.
 */
export const startedAt: Effect.Effect<Protocol.Timestamp> = Effect.gen(function* () {
  const parsed = yield* Effect.tryPromise(() => ps(process.pid)).pipe(
    Effect.map((stdout) => Date.parse(`${stdout.trim()} UTC`)),
    Effect.filterOrFail((time) => Number.isFinite(time)),
    Effect.option,
  );
  const time =
    parsed._tag === "Some"
      ? parsed.value
      : (yield* Clock.currentTimeMillis) - process.uptime() * 1000;
  return Schemas.Timestamp.make(new Date(time).toISOString());
});

const fail = (message: string) => (cause: unknown) =>
  new DiscoveryError({ message, cause });

/**
 * Writes the record for the lifetime of the current scope.
 *
 * Closing the scope removes the record, unless another process inherited the scope's
 * finalizer, as a forked child does, in which case its own process id does not match.
 */
export const publish = Effect.fnUntraced(function* (options: Options) {
  const record: Protocol.HostRecord = {
    version: 1,
    process: { pid: process.pid, started_at: yield* startedAt },
    name: options.name ?? "mori",
    url: options.url,
    token: Redacted.isRedacted(options.token)
      ? Redacted.value(options.token)
      : options.token,
  };

  const directory = NodePath.join(options.stateDir ?? stateDir(), "hosts-v1");
  const path = NodePath.join(directory, `${crypto.randomUUID()}.json`);

  return yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        await NodeFs.mkdir(directory, { recursive: true, mode: 0o700 });
        await NodeFs.chmod(directory, 0o700);
        const temporary = `${path}.tmp`;

        try {
          await NodeFs.writeFile(temporary, `${JSON.stringify(record, null, 2)}\n`, {
            flag: "wx",
            mode: 0o600,
          });
          await NodeFs.chmod(temporary, 0o600);
          await NodeFs.rename(temporary, path);
        } catch (error) {
          await NodeFs.rm(temporary, { force: true });
          throw error;
        }

        return { path, record };
      },
      catch: fail(`Could not write the host record ${path}`),
    }),
    () =>
      process.pid === record.process.pid
        ? Effect.promise(() => NodeFs.rm(path, { force: true }))
        : Effect.void,
  );
});
