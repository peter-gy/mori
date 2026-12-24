/**
 * The immutable blobs one composite host process moves between its engines.
 *
 * ```text
 * <instance>/spool/incoming/3f9c….part     temporary files export cells write
 * <instance>/spool/sha256/9f/9f3c….json    installed blobs, named by digest
 * ```
 *
 * An export cell captures a value through {@link Spool.engine}, whose `capture`
 * reserves the bytes in the budget, writes them to a fresh temporary file with an
 * exclusive, no-follow create, and answers the receipt the cell shows. An engine out
 * of the composite's process writes its own temporary files into a directory of the
 * child's, which {@link Spool.files} gives it. Staging an attempt of such a child
 * reserves room in the budget for the values its exports write and records the room
 * in `room.json` there, and each export stops writing where the room ends. The
 * coordinator then {@link Spool.adopt adopts} the receipt once: it opens the file without
 * following links, checks its owner, size, and SHA-256 against the receipt, decodes
 * it under the JSON contract, and installs it by digest. A bridge reads a blob through
 * `load`, which admits only handles staged for that notebook's attempt and checks the
 * bytes against the handle's digest. A blob that is missing or no longer matches its
 * digest leaves the spool, so the next capture of the same bytes installs a sound
 * copy. One the process could not open for want of a resource stays.
 *
 * A blob lives while something pins it: the revision its capture was filed under, or
 * an attempt that staged it. Releasing its last pin removes it, so the spool holds only
 * the values that retained executions and running attempts can still read. The budget
 * counts every resident byte, installed blobs, temporary files, and the room reserved
 * for exports still to write, and a capture that would pass it fails, naming the budget.
 *
 * Captures, loads, adoptions, stagings, releases, and settlements take turns, so no
 * blob is removed while an adoption verifies it, and an adoption pins the blob for its
 * owner before the next release can run. Turns run in the order they were asked for, and
 * each runs to its end once it starts, so a capture's file is written and charged, an
 * adoption's file installed and indexed, and a deletion finished, before any other turn
 * begins. A caller that is interrupted leaves at once, whatever its turn waits for on the
 * disk. {@link Spool.cancel} makes the captures and loads of one child leave, and a
 * settlement or a release leaves after a second. Its turn still runs. A file whose removal fails stays
 * charged against the budget, and every later turn tries to remove it again first.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers";
import type * as Protocol from "@mori/core/Protocol";
import * as Value from "@mori/core/Value";
import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import type { Scope } from "effect";
import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Predicate,
  Result,
  Schema,
} from "effect";

/** How large the spool may grow. */
export interface Options {
  /** The directory that holds `incoming/` and `sha256/`. */
  readonly directory: string;
  /** The most bytes all resident blobs and temporary files may take. Defaults to 2 GiB. */
  readonly budget?: number | undefined;
  /** The most bytes one value may take. Defaults to 16 MiB. */
  readonly limit?: number | undefined;
}

/** A blob the spool holds, named by the SHA-256 digest of its bytes. */
export interface Blob {
  readonly digest: string;
  readonly bytes: number;
  /** How bridge cells name it, `sha256-<digest>.json`. */
  readonly handle: string;
}

/** Where an engine out of the composite's process reads and writes blobs. */
export interface Files {
  /**
   * Opens the directory `notebookId`'s export cells write their temporary files into,
   * for the lifetime of the scope. The child's attempt settles by removing what is left
   * there, and the directory goes with the child.
   */
  readonly incoming: (notebookId: string) => Effect.Effect<string, never, Scope.Scope>;
  /** The file of the installed blob a digest names. */
  readonly path: (digest: string) => string;
}

/** The spool of one composite host process. */
export interface Spool {
  /** What engine hosts receive as their `spool` option. */
  readonly engine: Transfer.Spool;
  /** What an engine out of the composite's process uses. */
  readonly files: Files;
  /** Reserves space for one scratch export and releases its directory when the sample ends. */
  readonly sampleDirectory: Effect.Effect<
    { readonly notebookId: string; readonly incoming: string },
    never,
    Scope.Scope
  >;
  /**
   * Verifies the receipt an export cell of `notebookId` showed for `name`, installs
   * its blob, and pins it for `owner`.
   *
   * A receipt names a temporary file the export wrote, which adoption consumes, so
   * each receipt is adopted once. An installed copy of the same digest that no longer
   * matches it is replaced.
   */
  readonly read: (
    digest: string,
    accept?: string,
  ) => Effect.Effect<Value.ReadResult, Transfer.TransferError>;
  readonly adopt: (
    notebookId: string,
    name: string,
    media: Protocol.Media,
    owner: string,
  ) => Effect.Effect<Blob, Transfer.TransferError>;
  /** The blob a digest names, while the spool holds it. */
  readonly blob: (digest: string) => Blob | undefined;
  /**
   * Lets `notebookId` load these blobs, pinning them for it until {@link Spool.settle}.
   *
   * For a child out of the composite's process, it also reserves room for the values
   * `exports` export cells write, each up to the transfer limit, or what the budget has
   * left when that is less. The room is written to `room.json` in the child's incoming
   * directory, as `{"bytes": room, "budget": budget}`, and adopting a capture moves its
   * bytes out of the room.
   */
  readonly stage: (
    notebookId: string,
    digests: Iterable<string>,
    exports?: number,
  ) => Effect.Effect<void>;
  /**
   * Ends an attempt of `notebookId`: unstages its blobs, removes the temporary files its
   * exports wrote that were not adopted, and frees the room left of its reservation.
   */
  readonly settle: (notebookId: string) => Effect.Effect<void>;
  /**
   * Fails the captures and loads `notebookId` waits for, and those it asks for until it
   * is staged again, so a cancelled attempt ends while the disk does not answer.
   */
  readonly cancel: (notebookId: string) => Effect.Effect<void>;
  /** Releases every pin `owner` holds, removing each blob it leaves unpinned. */
  readonly release: (owner: string, keep?: ReadonlySet<string>) => Effect.Effect<void>;
  /** Every resident byte, for tests and diagnostics. */
  readonly resident: () => number;
}

/** The receipt an export cell shows, which names the bytes it wrote. */
const Receipt = Schema.Struct({
  mori: Schema.Literal("receipt"),
  version: Schema.Literal(1),
  name: Schema.String,
  encoding: Schema.Literals(["json", "arrow"]),
  file: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}\.part$/)),
  bytes: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});

const decodeReceipt = Schema.decodeUnknownResult(Schema.fromJsonString(Receipt));

const handlePattern = /^sha256-([0-9a-f]{64})\.(?:json|arrow)$/;

/** How long a caller waits for its cleanup, which a disk that hangs would hold up. */
const patience = Duration.seconds(1);

const refused = (message: string) => new Transfer.TransferError({ message });

const describe = (cause: unknown) =>
  Predicate.isError(cause) ? cause.message : String(cause);

const { O_RDONLY, O_WRONLY, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK } =
  NodeFs.constants;

/**
 * Whether a read failed for want of a resource, such as a free file descriptor, which
 * says nothing about the file. A later read may well succeed.
 */
const passing = (cause: unknown) =>
  Predicate.hasProperty(cause, "code") &&
  ["EMFILE", "ENFILE", "ENOMEM", "EAGAIN", "EINTR", "EBUSY"].includes(
    String(cause.code),
  );

/** Reads a file without following a link, requiring a regular file this user owns. */
async function readOwned(path: string, bytes: number): Promise<Array<Buffer>> {
  // Opening a named pipe would wait for a writer, so it opens at once and is refused.
  const handle = await NodeFs.open(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);

  try {
    const stat = await handle.stat();

    if (!stat.isFile()) {
      throw new Error("The file is not a regular file");
    }

    if (process.getuid !== undefined && stat.uid !== process.getuid()) {
      throw new Error("The file belongs to another user");
    }

    if (stat.size !== bytes) {
      throw new Error(`The file holds ${stat.size} bytes, not ${bytes}`);
    }

    const chunks: Array<Buffer> = [];
    let offset = 0;
    while (offset < bytes) {
      const chunk = Buffer.allocUnsafe(Math.min(bytes - offset, 65_536));
      const read = await handle.read(chunk, 0, chunk.byteLength, offset);
      if (read.bytesRead === 0) {
        throw new Error("The capture ended before its declared length");
      }
      chunks.push(chunk.subarray(0, read.bytesRead));
      offset += read.bytesRead;
    }
    return chunks;
  } finally {
    await handle.close();
  }
}

const sha256 = (chunks: ReadonlyArray<Uint8Array>) => {
  const hash = NodeCrypto.createHash("sha256");
  for (const chunk of chunks) {
    hash.update(chunk);
  }
  return hash.digest("hex");
};

/** Opens the spool under `options.directory`, creating its directories. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const budget = options.budget ?? 2 * 1024 ** 3;
  const limit = options.limit ?? 16 * 1024 ** 2;
  const incoming = NodePath.join(options.directory, "incoming");
  const installed = NodePath.join(options.directory, "sha256");

  yield* Effect.promise(async () => {
    await NodeFs.mkdir(incoming, { recursive: true, mode: 0o700 });
    await NodeFs.mkdir(installed, { recursive: true, mode: 0o700 });
  });

  /** Installed blobs, with the owners that pin them. */
  const blobs = new Map<
    string,
    {
      readonly bytes: number;
      readonly encoding: Value.Capture["encoding"];
      readonly capturedAt: string;
      readonly pins: Set<string>;
      records?: {
        readonly policy: "records-v2";
        readonly json: string;
        readonly bytes: number;
      };
    }
  >();
  /** Temporary files not yet adopted, with the notebook whose export wrote them. */
  const temporary = new Map<
    string,
    {
      readonly notebookId: string;
      readonly encoding: Value.Capture["encoding"];
      readonly bytes: number;
      readonly capturedAt: string;
    }
  >();
  const staged = new Map<string, ReadonlySet<string>>();
  /** The directory each child of an engine out of the process writes its captures into. */
  const external = new Map<string, string>();
  /** Files a removal could not delete, by path, with the bytes they still take. */
  const leftovers = new Map<string, number>();
  /** The room reserved for the exports of each child out of the process, by notebook. */
  const reservations = new Map<string, number>();

  /** Whether a turn that deletes the leftovers is due, and the wait before the next one. */
  const sweep = { due: false, wait: 1000 };
  /**
   * Takes a turn for the leftovers after a wait that doubles up to 30 seconds, since
   * nothing else may use the spool again. The timer keeps no process running.
   */
  const sweepLater = () => {
    if (sweep.due) {
      return;
    }
    sweep.due = true;
    NodeTimers.setTimeout(() => {
      sweep.due = false;
      Effect.runFork(cleaning(Effect.void));
    }, sweep.wait).unref();
    sweep.wait = Math.min(sweep.wait * 2, 30_000);
  };

  /** Deletes a file, or keeps it charged as a leftover when the deletion fails. */
  const remove = (path: string, bytes: number) =>
    Effect.promise(() =>
      NodeFs.rm(path, { force: true }).then(
        () => {
          leftovers.delete(path);

          if (leftovers.size === 0) {
            sweep.wait = 1000;
          }
        },
        () => {
          leftovers.set(path, bytes);
          sweepLater();
        },
      ),
    );

  /** Done once the turn asked for last has ended. */
  let last = Deferred.makeUnsafe<void>();
  Deferred.doneUnsafe(last, Exit.void);
  /**
   * Runs `effect` when the turns asked for before have ended, after trying again to
   * delete their leftovers, as they stand once the turn begins.
   *
   * A turn that began runs to its end on a fiber of its own, so every file it creates,
   * writes, renames, or deletes is done, and accounted for, before the next turn begins.
   * An interrupted caller leaves at once. A turn it left before it began is skipped,
   * unless it cleans up, which has to happen all the same.
   */
  const serial = <A, E>(effect: Effect.Effect<A, E>, cleans = false) =>
    Effect.suspend(() => {
      const before = last;
      const ended = Deferred.makeUnsafe<void>();
      let left = false;

      last = ended;

      const turn = Deferred.await(before).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            left && !cleans
              ? Effect.interrupt
              : Effect.forEach([...leftovers], ([path, bytes]) => remove(path, bytes), {
                  discard: true,
                }),
          ),
        ),
        Effect.andThen(effect),
        Effect.ensuring(Effect.sync(() => Deferred.doneUnsafe(ended, Exit.void))),
      );

      return Effect.forkDetach(turn, {
        startImmediately: true,
        uninterruptible: true,
      }).pipe(
        Effect.flatMap(Fiber.join),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            left = true;
          }),
        ),
      );
    });

  /** A turn that cleans up, which its caller awaits for a second at most. */
  const cleaning = (effect: Effect.Effect<void>) =>
    serial(effect, true).pipe(Effect.timeoutOption(patience), Effect.asVoid);

  /** What cancels the transfers of each child, done once its attempt was cancelled. */
  const cancellations = new Map<string, Deferred.Deferred<void>>();

  /** Runs a transfer of `notebookId`, or fails once its attempt is cancelled. */
  const cancellable = <A>(
    notebookId: string,
    transfer: Effect.Effect<A, Transfer.TransferError>,
  ) =>
    Effect.suspend(() => {
      const cancelled = cancellations.get(notebookId) ?? Deferred.makeUnsafe<void>();

      cancellations.set(notebookId, cancelled);

      return Effect.raceFirst(
        transfer,
        Effect.andThen(
          Deferred.await(cancelled),
          Effect.fail(refused("The transfer was cancelled")),
        ),
      );
    });

  const pathOf = (digest: string, encoding = blobs.get(digest)?.encoding ?? "json") =>
    NodePath.join(installed, digest.slice(0, 2), digest + "." + encoding);

  const blobOf = (digest: string): Blob | undefined => {
    const held = blobs.get(digest);

    return held === undefined
      ? undefined
      : { digest, bytes: held.bytes, handle: `sha256-${digest}.${held.encoding}` };
  };

  const resident = () => {
    let total = 0;

    for (const { bytes, records } of blobs.values()) {
      total += bytes + (records?.bytes ?? 0);
    }

    for (const { bytes } of temporary.values()) {
      total += bytes;
    }

    for (const bytes of leftovers.values()) {
      total += bytes;
    }

    for (const bytes of reservations.values()) {
      total += bytes;
    }

    return total;
  };

  /** Removes a blob whose file is missing or damaged, pins and all. */
  const drop = (digest: string) =>
    Effect.suspend(() => {
      const bytes = blobs.get(digest)?.bytes ?? 0;
      const path = pathOf(digest);

      blobs.delete(digest);

      return remove(path, bytes);
    });

  /** Fails naming the budget unless `bytes` more fit. */
  const reserve = (bytes: number) =>
    resident() + bytes > budget
      ? Effect.fail(
          refused(
            `The spool's ${budget}-byte budget has no room for ${bytes} more bytes`,
          ),
        )
      : Effect.void;

  /** Releases `owner`'s pins on every blob but those in `keep`, removing unpinned ones. */
  const unpin = (owner: string, keep: ReadonlySet<string> = new Set()) =>
    Effect.gen(function* () {
      for (const [digest, held] of blobs) {
        if (keep.has(digest) || !held.pins.delete(owner) || held.pins.size > 0) {
          continue;
        }

        blobs.delete(digest);
        yield* remove(pathOf(digest, held.encoding), held.bytes);
      }
    });

  const capture = (
    notebookId: string,
    name: string,
    encoding: Value.Capture["encoding"],
    chunks: ReadonlyArray<Uint8Array>,
  ) =>
    serial(
      Effect.gen(function* () {
        const bytes = chunks.reduce((n, chunk) => n + chunk.byteLength, 0);
        const ceiling = encoding === "json" ? limit : Value.arrowLimit;
        if (bytes > ceiling) {
          return yield* refused(
            `${name} is ${bytes} bytes, over the ${ceiling}-byte transfer limit`,
          );
        }
        yield* reserve(bytes);
        const hash = NodeCrypto.createHash("sha256");
        const file = NodeCrypto.randomBytes(16).toString("hex") + ".part";
        temporary.set(file, {
          notebookId,
          bytes,
          encoding,
          capturedAt: new Date().toISOString(),
        });

        // A write that stops leaves a partial file, which goes with its reservation.
        yield* Effect.tryPromise({
          try: async () => {
            const handle = await NodeFs.open(
              NodePath.join(incoming, file),
              O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
              0o600,
            );

            try {
              for (const chunk of chunks) {
                await handle.writeFile(chunk);
                hash.update(chunk);
              }
            } finally {
              await handle.close();
            }
          },
          catch: (cause) => refused(`Could not capture ${name}: ${describe(cause)}`),
        }).pipe(
          Effect.tapError(() =>
            Effect.suspend(() => {
              temporary.delete(file);

              return remove(NodePath.join(incoming, file), bytes);
            }),
          ),
        );

        return {
          mimetype: "application/json",
          data: JSON.stringify({
            mori: "receipt",
            version: 1,
            name,
            encoding,
            file,
            bytes,
            sha256: hash.digest("hex"),
          }),
        };
      }),
    );

  const read = (digest: string) =>
    Effect.gen(function* () {
      const held = blobs.get(digest);

      if (held === undefined) {
        return yield* refused(`The spool no longer holds ${digest}`);
      }

      let lost = false;
      const data = yield* Effect.tryPromise({
        try: () => readOwned(pathOf(digest), held.bytes),
        catch: (cause) => {
          lost = !passing(cause);

          return refused(`Could not read ${digest}: ${describe(cause)}`);
        },
      }).pipe(Effect.tapError(() => (lost ? drop(digest) : Effect.void)));

      if (sha256(data) !== digest) {
        yield* drop(digest);

        return yield* refused(`The bytes of ${digest} do not match its digest`);
      }

      return {
        encoding: held.encoding,
        chunks: data,
        mode: "snapshot" as const,
        capturedAt: held.capturedAt,
      };
    });

  const stagedBlob = ({ notebookId, handle }: { notebookId: string; handle: string }) =>
    Effect.gen(function* () {
      const digest = handlePattern.exec(handle)?.[1];

      if (digest === undefined) {
        return yield* refused(`${handle} is not a blob handle`);
      }

      if (staged.get(notebookId)?.has(digest) !== true) {
        return yield* refused(`${handle} is not staged for this document`);
      }

      const held = yield* read(digest);
      if (handle !== `sha256-${digest}.${held.encoding}`) {
        return yield* refused("The handle has the wrong encoding");
      }
      return held;
    });
  const load: Transfer.Spool["load"] = (request) =>
    serial(
      Effect.gen(function* () {
        const held = yield* stagedBlob(request);
        if (held.encoding === "json") {
          return Buffer.concat(held.chunks).toString("utf8");
        }
        const digest = handlePattern.exec(request.handle)?.[1] ?? "";
        const blob = blobs.get(digest);
        if (!blob) {
          return yield* refused("The staged blob is no longer available");
        }
        if (blob.records) {
          return blob.records.json;
        }
        const json = yield* Effect.try({
          try: () =>
            Table.toRecords(
              held.chunks,
              Math.min(Value.arrowLimit, budget - resident()),
            ),
          catch: (cause) => refused(describe(cause)),
        });
        const bytes = Buffer.byteLength(json);
        yield* reserve(bytes);
        blob.records = { policy: "records-v2", json, bytes };
        return json;
      }),
    );
  const loadTable: NonNullable<Transfer.Spool["loadTable"]> = (request) =>
    serial(
      Effect.gen(function* () {
        const held = yield* stagedBlob(request);
        if (held.encoding !== "arrow") {
          return yield* refused("Expected an Arrow table");
        }
        return yield* Effect.try({
          try: () =>
            Table.sqlRelation(
              held.chunks,
              Math.min(Value.arrowLimit, budget - resident()),
              request.dialect,
            ),
          catch: (cause) => refused(describe(cause)),
        });
      }),
    );

  const adopt: Spool["adopt"] = (notebookId, name, media, owner) =>
    serial(
      Effect.gen(function* () {
        if (media.mimetype !== "application/json") {
          return yield* refused(`The export of ${name} showed no receipt`);
        }

        const decoded = decodeReceipt(media.data);

        if (Result.isFailure(decoded)) {
          return yield* refused(`The export of ${name} showed an invalid receipt`);
        }

        const receipt = decoded.success;

        if (receipt.name !== name) {
          return yield* refused(
            `The export of ${name} showed a receipt for ${receipt.name}`,
          );
        }

        const own = external.get(notebookId);
        const sourceFile = temporary.get(receipt.file);
        if (
          own === undefined &&
          (sourceFile?.notebookId !== notebookId ||
            sourceFile.encoding !== receipt.encoding ||
            sourceFile.bytes !== receipt.bytes)
        ) {
          return yield* refused(
            `The receipt for ${name} names a file this export did not write`,
          );
        }

        const source =
          own === undefined
            ? NodePath.join(incoming, receipt.file)
            : NodePath.join(own, receipt.file);
        const room = reservations.get(notebookId) ?? 0;

        // The export's room was reserved before it wrote, so a file larger than the room
        // is one it wrote past its bound.
        if (own !== undefined && receipt.bytes > room) {
          return yield* refused(
            `The capture of ${name} took ${receipt.bytes} bytes, more than the ${room} the spool's ${budget}-byte budget reserved for it`,
          );
        }
        const data = yield* Effect.tryPromise({
          try: () => readOwned(source, receipt.bytes),
          catch: (cause) =>
            refused(`The capture of ${name} is unreadable: ${describe(cause)}`),
        });
        const digest = sha256(data);

        if (digest !== receipt.sha256) {
          return yield* refused(
            `The bytes captured for ${name} differ from its receipt`,
          );
        }

        if (
          receipt.encoding === "json" &&
          Result.isFailure(Transfer.decode(Buffer.concat(data).toString("utf8")))
        ) {
          return yield* refused(
            `The bytes captured for ${name} are not transferable JSON`,
          );
        }

        if (receipt.encoding === "arrow") {
          yield* Effect.try({
            try: () => Table.validate(data),
            catch: (cause) => refused(describe(cause)),
          });
        }
        const installed = blobs.get(digest);
        const sound =
          installed !== undefined &&
          (yield* Effect.promise(() =>
            readOwned(pathOf(digest, receipt.encoding), installed.bytes).then(
              (bytes) => sha256(bytes) === digest,
              () => false,
            ),
          ));

        // The bytes leave the room as they leave with the source or become the blob's.
        const spent = () => {
          if (own !== undefined) {
            reservations.set(notebookId, room - receipt.bytes);
          }
        };

        if (sound) {
          temporary.delete(receipt.file);
          spent();
          yield* remove(source, receipt.bytes);
        } else {
          yield* Effect.tryPromise({
            try: async () => {
              await NodeFs.mkdir(NodePath.dirname(pathOf(digest, receipt.encoding)), {
                recursive: true,
                mode: 0o700,
              });
              await NodeFs.rename(source, pathOf(digest, receipt.encoding));
            },
            catch: (cause) =>
              refused(`Could not install ${name}'s capture: ${describe(cause)}`),
          });
          temporary.delete(receipt.file);
          spent();
          leftovers.delete(pathOf(digest, receipt.encoding));
        }

        if (installed === undefined) {
          blobs.set(digest, {
            bytes: receipt.bytes,
            encoding: receipt.encoding,
            capturedAt: sourceFile?.capturedAt ?? new Date().toISOString(),
            pins: new Set([owner]),
          });
        } else {
          installed.pins.add(owner);
        }

        return {
          digest,
          bytes: receipt.bytes,
          handle: `sha256-${digest}.${receipt.encoding}`,
        };
      }),
    );

  const staging = (notebookId: string, digests: Iterable<string>, exports: number) =>
    serial(
      Effect.gen(function* () {
        const owner = `stage:${notebookId}`;
        const set = new Set(digests);

        staged.set(notebookId, set);

        for (const digest of set) {
          blobs.get(digest)?.pins.add(owner);
        }

        yield* unpin(owner, set);

        const own = external.get(notebookId);

        reservations.delete(notebookId);

        if (own === undefined || exports === 0) {
          return;
        }

        const room = Math.max(0, Math.min(exports * limit, budget - resident()));
        // An export that finds no room file has no room, so a failed write reserves none.
        const written = yield* Effect.promise(() =>
          NodeFs.writeFile(
            NodePath.join(own, "room.json"),
            JSON.stringify({ bytes: room, budget }),
            { mode: 0o600 },
          ).then(
            () => true,
            () => false,
          ),
        );

        if (written) {
          reservations.set(notebookId, room);
        }
      }),
    );

  const spool: Spool = {
    engine: {
      limit,
      capture: ({ notebookId, name, json }) =>
        cancellable(notebookId, capture(notebookId, name, "json", [Buffer.from(json)])),
      captureTable: ({ notebookId, name, chunks }) =>
        cancellable(notebookId, capture(notebookId, name, "arrow", chunks)),
      load: (request) => cancellable(request.notebookId, load(request)),
      loadTable: (request) => cancellable(request.notebookId, loadTable(request)),
    },
    read: (digest, accept) =>
      serial(
        Effect.suspend(() => {
          const held = blobs.get(digest);
          return held && !Value.accepts(accept, held.encoding)
            ? Effect.succeed({ encoding: held.encoding, mode: "snapshot" as const })
            : read(digest);
        }),
      ),
    files: {
      incoming: (notebookId) =>
        Effect.acquireRelease(
          serial(
            Effect.gen(function* () {
              const directory = NodePath.join(
                incoming,
                `x-${Buffer.from(notebookId, "utf8").toString("hex")}`,
              );
              yield* Effect.promise(() =>
                NodeFs.mkdir(directory, { recursive: true, mode: 0o700 }),
              );
              external.set(notebookId, directory);
              return directory;
            }),
          ),
          (directory) =>
            Effect.andThen(
              spool.settle(notebookId),
              cleaning(
                Effect.promise(async () => {
                  external.delete(notebookId);
                  // A directory that stays goes with the instance directory.
                  await NodeFs.rm(directory, { recursive: true, force: true }).catch(
                    () => {},
                  );
                }),
              ),
            ),
        ),
      path: pathOf,
    },
    sampleDirectory: Effect.gen(function* () {
      const notebookId = "sampler-" + NodeCrypto.randomUUID();
      const directory = yield* spool.files.incoming(notebookId);
      yield* spool.stage(notebookId, [], 1);
      return { notebookId, incoming: directory };
    }),
    adopt,
    blob: blobOf,
    cancel: (notebookId) =>
      Effect.sync(() => {
        const cancelled = cancellations.get(notebookId) ?? Deferred.makeUnsafe<void>();

        cancellations.set(notebookId, cancelled);
        Deferred.doneUnsafe(cancelled, Exit.void);
      }),
    stage: (notebookId, digests, exports = 0) =>
      Effect.suspend(() => {
        cancellations.delete(notebookId);

        return staging(notebookId, digests, exports);
      }),
    settle: (notebookId) =>
      cleaning(
        Effect.gen(function* () {
          staged.delete(notebookId);
          cancellations.delete(notebookId);
          yield* unpin(`stage:${notebookId}`);

          for (const [file, owner] of temporary) {
            if (owner.notebookId === notebookId) {
              temporary.delete(file);
              yield* remove(NodePath.join(incoming, file), owner.bytes);
            }
          }

          // What an engine out of the process left in its directory was never adopted,
          // such as a partial file of an export that stopped mid-write.
          const own = external.get(notebookId);

          if (own !== undefined) {
            const left = yield* Effect.promise(() =>
              NodeFs.readdir(own).catch(() => [] as Array<string>),
            );

            // A file that stays on disk keeps its bytes in the budget.
            for (const file of left) {
              const path = NodePath.join(own, file);
              const bytes = yield* Effect.promise(() =>
                NodeFs.lstat(path).then(
                  (stat) => stat.size,
                  () => 0,
                ),
              );

              yield* remove(path, bytes);
            }
          }

          reservations.delete(notebookId);
        }),
      ),
    release: (owner, keep) => cleaning(unpin(owner, keep)),
    resident,
  };

  return spool;
});
