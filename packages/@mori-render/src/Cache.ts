/**
 * Keeps renders by the key that digests everything a picture depends on, in memory and
 * in mori's cache on disk, so the same picture is drawn once.
 *
 * {@link Interface.lookup} answers from memory, then joins the computation in flight
 * for the same key, then reads the disk, and computes only when all three miss. A
 * computation that fails is forgotten, so the next lookup tries again. A key changes
 * whenever an output, the layout, the theme or the renderer does, so a kept picture is
 * never stale. Memory keeps the most recently used pictures within a budget, and the
 * disk, shared by every `mori agent` call on the machine, is trimmed by last use.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Schema,
  Semaphore,
} from "effect";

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

/** What the cache keeps now: keys in memory, least recently used first, and in flight. */
export interface Status {
  readonly memory: ReadonlyArray<string>;
  readonly flight: ReadonlyArray<string>;
}

export interface Interface {
  readonly status: Effect.Effect<Status>;
  /**
   * The picture kept under `key`, or the one `compute` draws, which is kept. `cached`
   * says whether it was kept already.
   */
  readonly lookup: <E, R>(
    key: string,
    compute: Effect.Effect<Picture, E, R>,
  ) => Effect.Effect<{ readonly picture: Picture; readonly cached: boolean }, E, R>;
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

/** Builds the cache. */
export const make = Effect.fnUntraced(function* (options: Options = {}) {
  const entries = options.entries ?? 64;
  const bytes = options.bytes ?? 64 * 1024 * 1024;
  const directory = options.directory;
  const diskEntries = options.diskEntries ?? 2000;
  const diskBytes = options.diskBytes ?? 200 * 1024 * 1024;
  const lock = yield* Semaphore.make(1);
  const clock = yield* Clock.Clock;
  // Pictures by key, least recently used first.
  const memory = new Map<string, Picture>();
  const flight = new Map<string, Deferred.Deferred<Picture, unknown>>();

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

  /** The picture kept on disk under `key`, marked as used now, or undefined. */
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
          await NodeFs.mkdir(directory, { recursive: true });
          const temporary = `${paths.data}.${process.pid}.tmp`;
          await NodeFs.writeFile(temporary, picture.data);
          await NodeFs.rename(temporary, paths.data);
          await NodeFs.writeFile(
            paths.metadata,
            JSON.stringify({ metadata: picture.metadata, mimeType: picture.mimeType }),
          );
          await NodeFs.utimes(paths.metadata, used, used);
          await trim(directory);
        } catch {
          // A disk that can't keep a picture leaves it in memory.
        }
      });
    });

  /** Removes the least recently used pictures past the disk's budget. */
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
        [...byKey].flatMap(([key, group]) => {
          const metaName = `${key}.json`;
          if (!group.includes(metaName)) {
            return [];
          }
          return [
            (async () => {
              try {
                const stats = await Promise.all(
                  group.map((other) => NodeFs.stat(NodePath.join(folder, other))),
                );
                const metaIndex = group.indexOf(metaName);
                const used = stats[metaIndex]?.mtimeMs ?? 0;
                return {
                  key,
                  group,
                  used,
                  size: stats.reduce((total, stat) => total + stat.size, 0),
                };
              } catch {
                return undefined;
              }
            })(),
          ];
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

  type Found =
    | { readonly _tag: "Kept"; readonly picture: Picture }
    | { readonly _tag: "Join"; readonly deferred: Deferred.Deferred<Picture, unknown> }
    | {
        readonly _tag: "Compute";
        readonly deferred: Deferred.Deferred<Picture, unknown>;
      };

  const lookup = <E, R>(
    key: string,
    compute: Effect.Effect<Picture, E, R>,
  ): Effect.Effect<{ readonly picture: Picture; readonly cached: boolean }, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        // lookup(): memory, then the flight, then the disk, then a new computation.
        const found: Found = yield* restore(
          lock.withPermits(1)(
            Effect.gen(function* () {
              const kept = memory.get(key);
              if (kept !== undefined) {
                remember(key, kept);
                return { _tag: "Kept", picture: kept } as const;
              }
              const going = flight.get(key);
              if (going !== undefined) {
                return { _tag: "Join", deferred: going } as const;
              }
              const stored = yield* read(key);
              if (stored !== undefined) {
                remember(key, stored);
                return { _tag: "Kept", picture: stored } as const;
              }
              const deferred = yield* Deferred.make<Picture, unknown>();
              flight.set(key, deferred);
              return { _tag: "Compute", deferred } as const;
            }),
          ),
        );
        if (found._tag === "Kept") {
          return { picture: found.picture, cached: true };
        }
        if (found._tag === "Join") {
          // SAFETY: the computation in flight for this key is the one a lookup with the
          // same key started, whose error type every lookup of the key shares.
          // @ts-expect-error The flight map erases the computation's error type.
          const joined: Effect.Effect<Picture, E> = Deferred.await(found.deferred);
          return { picture: yield* restore(joined), cached: true };
        }
        const exit = yield* Effect.exit(restore(compute));
        // computed() and failed(): store and hand over, or forget, uninterruptibly
        // under the lock so an interrupted caller never leaves `key` stranded in flight.
        yield* lock.withPermits(1)(
          Effect.gen(function* () {
            flight.delete(key);
            if (Exit.isSuccess(exit)) {
              remember(key, exit.value);
            }
            yield* Deferred.done(found.deferred, exit);
          }),
        );
        if (Exit.isSuccess(exit)) {
          // Persist outside the lock so disk writes and trims do not block memory hits.
          yield* write(key, exit.value);
        }
        const picture: Picture = yield* exit;
        return { picture, cached: false };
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
