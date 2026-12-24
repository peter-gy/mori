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
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { Cause, Clock, Duration, Effect, Redacted, Schema } from "effect";
import { Schemas } from "./Protocol.ts";
import * as Origins from "./internal/origins.ts";
import * as Processes from "./internal/processes.ts";
import * as Records from "./internal/records.ts";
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

/**
 * When this process started, as the operating system reports it.
 *
 * Clients compare the record's start time with `ps` to tell a live host from a
 * record a crashed one left behind, so the time comes from `ps` when it can. Without
 * `ps`, the time is derived from the process uptime.
 */
export const startedAt: Effect.Effect<Protocol.Timestamp> = Effect.gen(function* () {
  const parsed = yield* Effect.tryPromise(() => Processes.starts([process.pid])).pipe(
    Effect.map((starts) => starts.get(process.pid)),
    Effect.filterOrFail(
      (time): time is number => time !== undefined && Number.isFinite(time),
    ),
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

/** How often a host looks whether its record is still there. */
const interval = Duration.seconds(5);

/** How far the clock may move before the host asks again when its process started. */
const drift = 500;

/**
 * Removes the records of mori's hosts that crashed here, as the protocol allows.
 *
 * Only a process id that no process has says that the host is gone, and only for a record
 * written in this place, since `origins.ts` tells of hosts that share the directory and
 * not the processes. A start time does not count, because `ps` on Linux reports another
 * one after the clock was set. So a record whose process id is in use again stays until
 * that process ends too.
 */
async function prune(directory: string, own: string, origin: string) {
  for (const path of (await Records.list(directory)).values()) {
    if (path === own || Origins.inName(NodePath.basename(path)) !== origin) {
      continue;
    }
    const record = await Records.read(path);

    if (record !== undefined && Processes.has(record.process.pid) === "no") {
      await NodeFs.rm(path, { force: true });
    }
  }
}

/** Puts `text` at `path` whole, in a directory and a file of this user alone. */
async function write(path: string, text: string) {
  const directory = NodePath.dirname(path);
  await NodeFs.mkdir(directory, { recursive: true, mode: 0o700 });
  await NodeFs.chmod(directory, 0o700);
  const temporary = `${path}.tmp`;

  try {
    await NodeFs.rm(temporary, { force: true });
    await NodeFs.writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    await NodeFs.chmod(temporary, 0o600);
    await NodeFs.rename(temporary, path);
  } catch (error) {
    await NodeFs.rm(temporary, { force: true });
    throw error;
  }
}

/** Whether clients still find `text` in a record of this user alone at `path`. */
const stands = async (path: string, text: string) => {
  try {
    const stat = await NodeFs.lstat(path);

    return (
      stat.isFile() &&
      (stat.mode & 0o777) === 0o600 &&
      (await NodeFs.readFile(path, "utf8")) === text
    );
  } catch {
    return false;
  }
};

const textOf = (record: Protocol.HostRecord) => `${JSON.stringify(record, null, 2)}\n`;

/** How far the wall clock is from one that nobody sets. */
const offset = () => Date.now() - performance.now();

/**
 * Writes the record for the lifetime of the current scope, and removes in the background
 * what mori's hosts that crashed here left there.
 *
 * Another program can remove the record of a host that runs. marimo's hosts do when they
 * cannot see its process, as from a container, or when the clock was set. So the host
 * looks every few seconds and writes its record again when it is gone or changed, or when
 * its start time reads differently now.
 *
 * Closing the scope removes the record, unless another process inherited the scope's
 * finalizer, as a forked child does, in which case its own process id does not match.
 */
export const publish = Effect.fnUntraced(function* (options: Options) {
  const recorded = Effect.map(startedAt, (started_at): Protocol.HostRecord => ({
    version: 1,
    process: { pid: process.pid, started_at },
    name: options.name ?? "mori",
    url: options.url,
    token: Redacted.isRedacted(options.token)
      ? Redacted.value(options.token)
      : options.token,
  }));
  const directory = NodePath.join(options.stateDir ?? stateDir(), "hosts-v1");
  const origin = yield* Effect.promise(() => Origins.here());
  const path = NodePath.join(directory, Origins.fileName(origin));
  const owner = process.pid;
  let record = yield* recorded;

  yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () => write(path, textOf(record)),
      catch: fail(`Could not write the host record ${path}`),
    }),
    () =>
      process.pid === owner
        ? Effect.promise(() => NodeFs.rm(path, { force: true }))
        : Effect.void,
  );
  yield* Effect.tryPromise(() => prune(directory, path, origin)).pipe(
    Effect.catch((error) =>
      Effect.logDebug("mori.discovery.prune_failed", Cause.fail(error)),
    ),
    Effect.forkScoped,
  );

  let read = offset();
  const keep = Effect.gen(function* () {
    if (Math.abs(offset() - read) >= drift) {
      read = offset();
      record = yield* recorded;
    }
    if (!(yield* Effect.promise(() => stands(path, textOf(record))))) {
      yield* Effect.tryPromise(() => write(path, textOf(record)));
      yield* Effect.logWarning("mori.discovery.record_restored");
    }
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("mori.discovery.restore_failed", Cause.fail(error)),
    ),
    Effect.annotateLogs({ path }),
  );
  // A look that began ends before the scope removes the record, so none comes back after.
  yield* Effect.sleep(interval).pipe(
    Effect.andThen(Effect.uninterruptible(keep)),
    Effect.forever,
    Effect.forkScoped,
  );

  return { path, record };
});
