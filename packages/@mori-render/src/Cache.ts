/**
 * Keeps renders by the key that digests everything a picture depends on, in memory and
 * in mori's cache on disk, so the same picture is drawn once.
 *
 * {@link Interface.lookup} answers from memory, then joins the computation in flight
 * for the same key, and otherwise starts one, which reads the disk before it draws. A
 * computation runs for the lookups that wait on it: one that leaves changes nothing for
 * the others, and the last one to leave stops it. A computation that fails, or that asks
 * not to be kept, is forgotten, so the next lookup tries again. A key changes whenever an
 * output, the layout, the theme or the renderer does, so a kept picture is never stale.
 * Memory keeps the most recently used pictures within a budget, and the disk, shared by
 * every `mori agent` call on the machine, is trimmed by last use.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { Clock, Context, Deferred, Effect, Exit, Fiber, Layer, Schema } from "effect";
import type { Scope } from "effect";

/** mori's cache directory: `$XDG_CACHE_HOME/mori`, or `~/.cache/mori`. */
export const root = () =>
  NodePath.join(
    process.env.XDG_CACHE_HOME || NodePath.join(NodeOs.homedir(), ".cache"),
    "mori",
  );

/** The directory render files are written to. */
export const renders = () => NodePath.join(root(), "renders");

/** The file extension of a render's MIME type. */
export const extension = (mimeType: string) =>
  ({
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/svg+xml": "svg",
    "text/html": "html",
  })[mimeType] ?? "bin";

/** A kept picture: its metadata, as JSON, and its bytes. */
export interface Picture {
  readonly metadata: Schema.Json;
  readonly mimeType: string;
  readonly data: Uint8Array;
}

/** A computed picture and whether it may answer later lookups of its key. */
export interface Drawing {
  readonly picture: Picture;
  readonly keep: boolean;
}

/** What a lookup answers: a picture, and whether an earlier lookup already asked for it. */
export interface Answer {
  readonly picture: Picture;
  readonly cached: boolean;
}

/** A computation under way and the lookups that wait for its answer. */
interface Flight {
  readonly answer: Deferred.Deferred<Answer, unknown>;
  waiters: number;
  fiber: Fiber.Fiber<unknown, unknown> | undefined;
}

/** What the cache keeps now: keys in memory, least recently used first, and in flight. */
export interface Status {
  readonly memory: ReadonlyArray<string>;
  readonly flight: ReadonlyArray<string>;
}

export interface Interface {
  readonly status: Effect.Effect<Status>;
  /**
   * The picture kept under `key`, or the one `compute` draws. Interrupting the last
   * lookup that waits for a computation interrupts the computation.
   */
  readonly lookup: <E, R>(
    key: string,
    compute: Effect.Effect<Drawing, E, R>,
  ) => Effect.Effect<Answer, E, R>;
}

export class Service extends Context.Service<Service, Interface>()(
  "@mori/render/Cache",
) {}

/** How much the cache keeps. */
export interface Options {
  /** Pictures kept in memory. Defaults to 64. */
  readonly entries?: number | undefined;
  /** Bytes kept in memory. Defaults to 64 MiB. */
  readonly bytes?: number | undefined;
  /** The directory pictures are kept in on disk, or none to keep them in memory only. */
  readonly directory?: string | undefined;
  /** Pictures kept on disk. Defaults to 2000. */
  readonly diskEntries?: number | undefined;
  /** Bytes kept on disk. Defaults to 200 MiB. */
  readonly diskBytes?: number | undefined;
}

const Stored = Schema.fromJsonString(
  Schema.Struct({ metadata: Schema.Json, mimeType: Schema.String }),
);
const decodeStored = Schema.decodeUnknownOption(Stored);

/** Replaces the file at `path` in one step, so no reader sees half of it. */
export const replace = async (path: string, bytes: Uint8Array): Promise<void> => {
  await NodeFs.mkdir(NodePath.dirname(path), { recursive: true });
  const temporary = `${path}.${NodeCrypto.randomUUID()}.tmp`;
  await NodeFs.writeFile(temporary, bytes);
  await NodeFs.rename(temporary, path);
};

/** Builds the cache. Closing the scope stops the computations under way. */
export const make = Effect.fnUntraced(function* (
  options: Options = {},
): Effect.fn.Return<Interface, never, Scope.Scope> {
  const entries = options.entries ?? 64;
  const bytes = options.bytes ?? 64 * 1024 * 1024;
  const directory = options.directory;
  const diskEntries = options.diskEntries ?? 2000;
  const diskBytes = options.diskBytes ?? 200 * 1024 * 1024;
  const scope = yield* Effect.scope;
  const clock = yield* Clock.Clock;
  // Pictures by key, least recently used first.
  const memory = new Map<string, Picture>();
  const flight = new Map<string, Flight>();

  // Use times on disk, one millisecond apart, so the most recent use is always last.
  let last = 0;
  const now = () =>
    Effect.map(clock.currentTimeMillis, (millis) => {
      last = Math.max(millis, last + 1);
      return new Date(last);
    });

  const remember = (key: string, picture: Picture) => {
    memory.delete(key);
    memory.set(key, picture);
    let total = 0;
    for (const kept of memory.values()) {
      total += kept.data.length;
    }
    for (const [oldest, kept] of memory) {
      if (memory.size <= entries && total <= bytes) {
        break;
      }
      memory.delete(oldest);
      total -= kept.data.length;
    }
  };

  const files = (key: string, mimeType: string) =>
    directory === undefined
      ? undefined
      : {
          metadata: NodePath.join(directory, `${key}.json`),
          data: NodePath.join(directory, `${key}.${extension(mimeType)}`),
        };

  /**
   * The picture kept on disk under `key`, marked as used now, or undefined for one the
   * disk lacks or cannot read, which is drawn again.
   */
  const read = (key: string) =>
    Effect.gen(function* () {
      if (directory === undefined) {
        return undefined;
      }
      const used = yield* now();
      return yield* Effect.promise(async (): Promise<Picture | undefined> => {
        try {
          const stored = decodeStored(
            await NodeFs.readFile(NodePath.join(directory, `${key}.json`), "utf8"),
          );
          if (stored._tag === "None") {
            return undefined;
          }
          const paths = files(key, stored.value.mimeType);
          if (paths === undefined) {
            return undefined;
          }
          const data = new Uint8Array(await NodeFs.readFile(paths.data));
          await NodeFs.utimes(paths.metadata, used, used);
          return { ...stored.value, data };
        } catch {
          return undefined;
        }
      });
    });

  /** Keeps `picture` on disk, then trims the disk to its budget by last use. */
  const write = (key: string, picture: Picture) =>
    Effect.gen(function* () {
      const paths = files(key, picture.mimeType);
      if (directory === undefined || paths === undefined) {
        return;
      }
      const used = yield* now();
      yield* Effect.promise(async () => {
        try {
          await replace(paths.data, picture.data);
          await replace(
            paths.metadata,
            new TextEncoder().encode(
              JSON.stringify({
                metadata: picture.metadata,
                mimeType: picture.mimeType,
              }),
            ),
          );
          await NodeFs.utimes(paths.metadata, used, used);
          await trim(directory);
        } catch {
          // A disk that can't keep a picture leaves it in memory.
        }
      });
    });

  /**
   * Removes the least recently used pictures past the disk's budget. The newest file of a
   * key dates its last use, so files without metadata, such as a partial picture
   * `mori agent` wrote for its caller, expire as well.
   */
  const trim = async (folder: string) => {
    const names = await NodeFs.readdir(folder);
    const byKey = new Map<string, Array<string>>();
    for (const name of names) {
      const dot = name.indexOf(".");
      if (dot <= 0) {
        continue;
      }
      const key = name.slice(0, dot);
      const list = byKey.get(key);
      if (list === undefined) {
        byKey.set(key, [name]);
      } else {
        list.push(name);
      }
    }
    const kept = (
      await Promise.all(
        [...byKey.values()].map(async (group) => {
          try {
            const stats = await Promise.all(
              group.map((name) => NodeFs.stat(NodePath.join(folder, name))),
            );
            return {
              group,
              used: Math.max(...stats.map((stat) => stat.mtimeMs)),
              size: stats.reduce((total, stat) => total + stat.size, 0),
            };
          } catch {
            // Another process trimmed it first.
            return undefined;
          }
        }),
      )
    ).filter((entry) => entry !== undefined);
    kept.sort((a, b) => b.used - a.used);
    let total = 0;
    for (const [index, entry] of kept.entries()) {
      total += entry.size;
      if (index >= diskEntries || total > diskBytes) {
        await Promise.all(
          entry.group.map((name) =>
            NodeFs.rm(NodePath.join(folder, name), { force: true }),
          ),
        );
      }
    }
  };

  /**
   * Answers `key` from the disk or by drawing it, for every lookup that waits on
   * `flight`. Landing takes one step, so a lookup finds the picture either in flight or
   * in memory.
   */
  const produce = <E, R>(
    key: string,
    going: Flight,
    compute: Effect.Effect<Drawing, E, R>,
  ): Effect.Effect<Answer, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          restore(
            Effect.gen(function* () {
              const stored = yield* read(key);
              return stored === undefined
                ? { ...(yield* compute), cached: false }
                : { picture: stored, keep: true, cached: true };
            }),
          ),
        );
        if (flight.get(key) === going) {
          flight.delete(key);
        }
        if (Exit.isSuccess(exit) && exit.value.keep) {
          remember(key, exit.value.picture);
        }
        const { picture, keep, cached } = yield* exit;
        if (keep && !cached) {
          yield* write(key, picture);
        }
        return { picture, cached };
      }),
    );

  /** One lookup stops waiting. The last one to leave stops the computation. */
  const leave = (key: string, going: Flight) =>
    Effect.suspend(() => {
      going.waiters -= 1;
      if (going.waiters > 0 || flight.get(key) !== going) {
        return Effect.void;
      }
      flight.delete(key);
      return going.fiber === undefined ? Effect.void : Fiber.interrupt(going.fiber);
    });

  const lookup = <E, R>(
    key: string,
    compute: Effect.Effect<Drawing, E, R>,
  ): Effect.Effect<Answer, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const kept = memory.get(key);
        if (kept !== undefined) {
          remember(key, kept);
          return { picture: kept, cached: true };
        }
        const found = flight.get(key);
        const going: Flight = found ?? {
          answer: Deferred.makeUnsafe(),
          waiters: 0,
          fiber: undefined,
        };
        going.waiters += 1;
        if (found === undefined) {
          flight.set(key, going);
          const fiber = yield* Effect.forkIn(produce(key, going, compute), scope);
          fiber.addObserver((exit) => Deferred.doneUnsafe(going.answer, exit));
          going.fiber = fiber;
        }
        // SAFETY: every lookup of a key passes the computation of the same picture, so
        // they all share the error type of the lookup that started it.
        // @ts-expect-error The flight map erases the computation's error type.
        const answer: Effect.Effect<Answer, E> = Deferred.await(going.answer);
        const { picture, cached } = yield* Effect.ensuring(
          restore(answer),
          leave(key, going),
        );
        return { picture, cached: cached || found !== undefined };
      }),
    );

  const status = Effect.sync(() => ({
    memory: [...memory.keys()],
    flight: [...flight.keys()],
  }));

  return Service.of({ lookup, status });
});

/** Keeps pictures in memory only. */
export const layerMemory: Layer.Layer<Service> = Layer.effect(Service, make());

/** Keeps pictures in memory and in mori's cache on disk. */
export const layerDisk: Layer.Layer<Service> = Layer.effect(
  Service,
  Effect.suspend(() => make({ directory: renders() })),
);
