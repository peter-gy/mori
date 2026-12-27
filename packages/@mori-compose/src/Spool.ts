/**
 * The immutable blobs one composite host process moves between its engines.
 *
 * ```text
 * <instance>/spool/incoming/3f9c….part     a value on its way to its place
 * <instance>/spool/sha256/9f/9f3c….json    installed blobs, named by digest
 * ```
 *
 * The coordinator reads a value from the engine that holds it and {@link Spool.keep
 * keeps} it here, under the revision it read. Keeping a value decodes it under its
 * contract, reserves its bytes in the budget, writes them to a fresh file with an
 * exclusive, no-follow create, and renames that to the digest of the bytes. A bridge reads
 * a blob through `load`, which admits only handles staged for that notebook's attempt and
 * checks the bytes against the handle's digest. A blob that is missing or no longer
 * matches its digest leaves the spool. One the process could not open for want of a
 * resource stays.
 *
 * A Python process writes what it is asked for into a file that {@link Files.export} makes
 * for one value. That reserves room in the budget, and the program stops writing where the
 * room ends. {@link Export.receive} reads the file without following links, and requires a
 * regular file of this user that kept to its room.
 *
 * A blob lives while something pins it: the revision it was kept for, or an attempt that
 * staged it. Releasing its last pin removes it, so the spool holds only the values that
 * retained executions and running attempts can still read. The budget counts every
 * resident byte, installed blobs, leftover files, and the room reserved for programs
 * still to write, and a value that would pass it is refused, naming the budget.
 *
 * Everything that changes the files takes turns, so no blob is removed while another turn
 * verifies it, and a value is pinned for its owner before the next release can run. Turns
 * run in the order they were asked for, and each runs to its end once it starts, so a file
 * is written, installed and indexed, or deleted, before any other turn begins. A caller
 * that is interrupted leaves at once, whatever its turn waits for on the disk.
 * {@link Spool.cancel} makes the loads of one child leave, and a settlement or a release
 * leaves after a second. Its turn still runs. A file whose removal fails stays charged
 * against the budget, and every later turn tries to remove it again first.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers";
import * as Value from "@mori/core/Value";
import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import type { Scope } from "effect";
import { Deferred, Duration, Effect, Exit, Fiber, Predicate, Result } from "effect";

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

/** Where one program out of the composite's process writes one value. */
export interface Export {
  /** The empty file it writes into. */
  readonly path: string;
  /** The most bytes it may write. */
  readonly room: number;
  /** Why it may write no more of `name`. */
  readonly full: (name: string) => string;
  /** Reads what the program wrote, as JSON. */
  readonly receive: Effect.Effect<Value.Capture, Transfer.TransferError>;
}

/** Where an engine out of the composite's process reads and writes blobs. */
export interface Files {
  /**
   * Reserves room for one value, up to the transfer limit, or what the budget has left when
   * that is less. The room and whatever the program left go with the scope.
   */
  readonly export: Effect.Effect<Export, never, Scope.Scope>;
  /** The file of the installed blob a digest names. */
  readonly path: (digest: string) => string;
  /** The most bytes one JSON value may take. */
  readonly limit: number;
}

/** A value to keep, as an engine or a linked source gave it. */
export type Kept = Pick<Value.Capture, "encoding" | "chunks" | "capturedAt">;

/** The spool of one composite host process. */
export interface Spool {
  /** What engine hosts receive as their `spool` option. */
  readonly engine: Transfer.Spool;
  /** What an engine out of the composite's process uses. */
  readonly files: Files;
  /**
   * Installs a value read for `name` and pins it for `owner`.
   *
   * Equal bytes share one blob, and an installed copy that no longer matches its digest is
   * replaced.
   */
  readonly keep: (
    owner: string,
    name: string,
    value: Kept,
  ) => Effect.Effect<Blob, Transfer.TransferError>;
  readonly read: (
    digest: string,
    accept?: string,
  ) => Effect.Effect<Value.ReadResult, Transfer.TransferError>;
  /** The blob a digest names, while the spool holds it. */
  readonly blob: (digest: string) => Blob | undefined;
  /** Lets `notebookId` load these blobs, pinning them for it until {@link Spool.settle}. */
  readonly stage: (
    notebookId: string,
    digests: Iterable<string>,
  ) => Effect.Effect<void>;
  /** Ends an attempt of `notebookId`, which unstages its blobs. */
  readonly settle: (notebookId: string) => Effect.Effect<void>;
  /**
   * Fails the loads `notebookId` waits for, and those it asks for until it is staged
   * again, so a cancelled attempt ends while the disk does not answer.
   */
  readonly cancel: (notebookId: string) => Effect.Effect<void>;
  /** Releases every pin `owner` holds, removing each blob it leaves unpinned. */
  readonly release: (owner: string, keep?: ReadonlySet<string>) => Effect.Effect<void>;
  /** Every resident byte, for tests and diagnostics. */
  readonly resident: () => number;
}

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

/**
 * Reads a file without following a link, requiring a regular file this user owns whose
 * size `fits`.
 */
async function readOwned(
  path: string,
  fits: (bytes: number) => boolean,
): Promise<Array<Buffer>> {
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

    const bytes = stat.size;

    if (!fits(bytes)) {
      throw new Error(`The file holds ${bytes} bytes, which is not what it should`);
    }

    const chunks: Array<Buffer> = [];
    let offset = 0;
    while (offset < bytes) {
      const chunk = Buffer.allocUnsafe(Math.min(bytes - offset, 65_536));
      const read = await handle.read(chunk, 0, chunk.byteLength, offset);
      if (read.bytesRead === 0) {
        throw new Error("The file ended before its length");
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
      /** The table as JSON records, once an engine that takes no tables loaded it. */
      records?: { readonly json: string; readonly bytes: number };
    }
  >();
  const staged = new Map<string, ReadonlySet<string>>();
  /** Files a removal could not delete, by path, with the bytes they still take. */
  const leftovers = new Map<string, number>();
  /** The room reserved for each program still to write, by its file. */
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

  /** Whether the installed file of a digest still holds its bytes. */
  const sound = (digest: string, bytes: number) =>
    Effect.promise(() =>
      readOwned(pathOf(digest), (size) => size === bytes).then(
        (data) => sha256(data) === digest,
        () => false,
      ),
    );

  /** Writes a value into a fresh file and moves that to its digest's place. */
  const install = (name: string, path: string, value: Kept, bytes: number) => {
    const file = NodePath.join(
      incoming,
      NodeCrypto.randomBytes(16).toString("hex") + ".part",
    );

    return Effect.tryPromise({
      try: async () => {
        const handle = await NodeFs.open(
          file,
          O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
          0o600,
        );

        try {
          for (const chunk of value.chunks) {
            await handle.writeFile(chunk);
          }
        } finally {
          await handle.close();
        }
        await NodeFs.mkdir(NodePath.dirname(path), { recursive: true, mode: 0o700 });
        await NodeFs.rename(file, path);
      },
      catch: (cause) => refused(`Could not keep ${name}: ${describe(cause)}`),
      // A write that stops leaves a partial file.
    }).pipe(Effect.tapError(() => remove(file, bytes)));
  };

  const keep: Spool["keep"] = (owner, name, value) =>
    serial(
      Effect.gen(function* () {
        const { encoding, chunks, capturedAt } = value;
        const bytes = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
        const ceiling = encoding === "json" ? limit : Value.arrowLimit;

        if (bytes > ceiling) {
          return yield* refused(
            `${name} is ${bytes} bytes, over the ${ceiling}-byte transfer limit`,
          );
        }
        if (encoding === "arrow") {
          yield* Effect.try({
            try: () => Table.validate(chunks),
            catch: (cause) => refused(describe(cause)),
          });
        } else if (
          Result.isFailure(Transfer.decode(Buffer.concat(chunks).toString("utf8")))
        ) {
          return yield* refused(`The bytes read for ${name} are not transferable JSON`);
        }
        const digest = sha256(chunks);
        const held = blobs.get(digest);

        if (held === undefined) {
          yield* reserve(bytes);
        }
        if (held === undefined || !(yield* sound(digest, held.bytes))) {
          const path = pathOf(digest, encoding);

          yield* install(name, path, value, bytes);
          leftovers.delete(path);
        }
        if (held === undefined) {
          blobs.set(digest, { bytes, encoding, capturedAt, pins: new Set([owner]) });
        } else {
          held.pins.add(owner);
        }

        return { digest, bytes, handle: `sha256-${digest}.${encoding}` };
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
        try: () => readOwned(pathOf(digest), (size) => size === held.bytes),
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
        blob.records = { json, bytes };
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

  /** Makes the empty file of one export and answers the room it has. */
  const opening = (path: string) =>
    serial(
      Effect.gen(function* () {
        const room = Math.max(0, Math.min(limit, budget - resident()));

        // A program that finds no file writes nothing, and says so.
        yield* Effect.promise(() =>
          NodeFs.writeFile(path, "", { flag: "wx", mode: 0o600 }).catch(() => {}),
        );
        reservations.set(path, room);

        return room;
      }),
    );

  /** Deletes the file of an export. One that stays keeps its bytes in the budget. */
  const closing = (path: string) =>
    cleaning(
      Effect.gen(function* () {
        const bytes = yield* Effect.promise(() =>
          NodeFs.lstat(path).then(
            ({ size }) => size,
            () => 0,
          ),
        );

        yield* remove(path, bytes);
        reservations.delete(path);
      }),
    );

  const spool: Spool = {
    engine: {
      load: (request) => cancellable(request.notebookId, load(request)),
      loadTable: (request) => cancellable(request.notebookId, loadTable(request)),
    },
    files: {
      export: Effect.gen(function* () {
        const path = NodePath.join(incoming, `${NodeCrypto.randomUUID()}.part`);

        // The file is the scope's before it exists, so a caller can leave while the disk
        // makes it.
        yield* Effect.addFinalizer(() => closing(path));
        const room = yield* opening(path);

        return {
          path,
          room,
          full: (name) =>
            room === limit
              ? `${name} is over the ${limit}-byte transfer limit`
              : `The spool's ${budget}-byte budget has room for ${room} more bytes, and ${name} takes more`,
          receive: Effect.tryPromise({
            try: async () => ({
              encoding: "json" as const,
              chunks: await readOwned(path, (bytes) => bytes <= room),
              mode: "sample" as const,
              capturedAt: new Date().toISOString(),
            }),
            catch: (cause) =>
              refused(`What the program wrote is unreadable: ${describe(cause)}`),
          }),
        };
      }),
      path: pathOf,
      limit,
    },
    keep,
    read: (digest, accept) =>
      serial(
        Effect.suspend(() => {
          const held = blobs.get(digest);
          return held && !Value.accepts(accept, held.encoding)
            ? Effect.succeed({ encoding: held.encoding, mode: "snapshot" as const })
            : read(digest);
        }),
      ),
    blob: blobOf,
    cancel: (notebookId) =>
      Effect.sync(() => {
        const cancelled = cancellations.get(notebookId) ?? Deferred.makeUnsafe<void>();

        cancellations.set(notebookId, cancelled);
        Deferred.doneUnsafe(cancelled, Exit.void);
      }),
    stage: (notebookId, digests) =>
      Effect.suspend(() => {
        cancellations.delete(notebookId);

        return serial(
          Effect.suspend(() => {
            const owner = `stage:${notebookId}`;
            const set = new Set(digests);

            staged.set(notebookId, set);

            for (const digest of set) {
              blobs.get(digest)?.pins.add(owner);
            }

            return unpin(owner, set);
          }),
        );
      }),
    settle: (notebookId) =>
      cleaning(
        Effect.suspend(() => {
          staged.delete(notebookId);
          cancellations.delete(notebookId);

          return unpin(`stage:${notebookId}`);
        }),
      ),
    release: (owner, keep) => cleaning(unpin(owner, keep)),
    resident,
  };

  return spool;
});
