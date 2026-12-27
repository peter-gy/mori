/**
 * The current records of one stream, and the events that bring a reader up to date.
 *
 * The catalog stream and every notebook stream each have a store of their own. A store
 * keeps the latest record of each object with the event that wrote it, and the last
 * removals and custom events, up to a bound. A snapshot, a resume, and the live events
 * all come from it, so a reader that resumes sees what a new reader sees.
 *
 * Every write takes effect in one synchronous step, and so does opening a stream. A
 * change that takes several writes holds a lock its readers also open under.
 *
 * @example
 * ```ts
 * import { Effect, Stream } from "effect";
 * import * as Records from "@mori/core/Records";
 *
 * const program = Effect.gen(function* () {
 *   const catalog = yield* Records.make();
 *   catalog.put("project", project);
 *   const events = Stream.unwrap(catalog.open()); // project, ready, then live events
 *   const body = Records.sse(events); // id, event, and data lines, with `: ping`
 * });
 * ```
 *
 * @module
 */
import {
  Array as Arr,
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Exit,
  Queue,
  Stream,
} from "effect";
import type { Scope } from "effect";
import type * as Bindings from "@mori/protocol/Bindings";
import type * as Guide from "@mori/protocol/Guide";
import type * as Syntax from "@mori/protocol/Syntax";
import type * as Protocol from "./Protocol.ts";

/** The record each kind of object has. */
export interface Kinds {
  readonly host: Protocol.HostObject;
  readonly "mori.guide": Guide.Guide;
  readonly project: Protocol.Project;
  readonly notebook: Protocol.NotebookRecord;
  readonly cell: Protocol.Cell;
  readonly document: Protocol.Document;
  readonly analysis: Protocol.Analysis;
  readonly "mori.syntax": Syntax.Syntax;
  readonly "mori.composite": Protocol.Composite;
  readonly runtime: Protocol.Runtime;
  readonly attachment: Protocol.Attachment;
  readonly "mori.links": Protocol.Links;
  readonly "mori.binding": Bindings.Binding;
  readonly run: Protocol.Run;
  readonly execution: Protocol.Execution;
  readonly output: Protocol.Output;
  readonly console: Protocol.Console;
  readonly variable: Protocol.Variable;
  readonly input: Protocol.Input;
  readonly "mori.segment": Protocol.Segment;
}

/** A kind of object that has a record. */
export type Kind = keyof Kinds;

/** A kind whose objects can be removed. */
export type Removable = {
  [K in Kind]: `${K}.removed` extends Protocol.EventName ? K : never;
}[Kind];

interface Definition<A> {
  readonly id: (record: A) => string;
  /**
   * The object that owns this one, whose removal removes this one too. An object keeps
   * its owner for life.
   */
  readonly owner?: (record: A) => string | null;
}

type Definitions = { readonly [K in Kind]: Definition<Kinds[K]> };

const key = (kind: Kind, id: string) => `${kind}:${id}`;
const byId = (record: { readonly id: string }) => record.id;
const byNotebook = (record: { readonly notebook_id: string }) => record.notebook_id;
const inNotebook = (record: { readonly notebook_id: string }) =>
  key("notebook", record.notebook_id);
const inExecution = (record: { readonly execution_id: string }) =>
  key("execution", record.execution_id);

/** Every kind in the order a snapshot sends them, with a kind after those that own it. */
const definitions: Definitions = {
  host: { id: () => "" },
  "mori.guide": { id: byId },
  project: { id: byId },
  notebook: { id: byId },
  cell: { id: byId, owner: inNotebook },
  document: { id: byNotebook, owner: inNotebook },
  analysis: { id: byNotebook, owner: inNotebook },
  "mori.syntax": { id: byNotebook, owner: inNotebook },
  "mori.composite": { id: byId, owner: ({ id }) => key("notebook", id) },
  runtime: { id: byId, owner: inNotebook },
  attachment: { id: byId, owner: inNotebook },
  "mori.links": { id: byNotebook, owner: inNotebook },
  "mori.binding": { id: byId, owner: ({ runtime_id }) => key("runtime", runtime_id) },
  run: { id: byId, owner: inNotebook },
  execution: {
    id: byId,
    owner: ({ run_id }) => (run_id === null ? null : key("run", run_id)),
  },
  output: { id: byId, owner: inExecution },
  console: { id: byId, owner: inExecution },
  variable: { id: byId, owner: inExecution },
  input: { id: byId, owner: inExecution },
  "mori.segment": { id: byId, owner: ({ run_id }) => key("run", run_id) },
};

const ranks = new Map(Object.keys(definitions).map((kind, rank) => [kind, rank]));

/** One event as a stream sends it. */
export interface Entry {
  /** The event name, such as `cell`, `cell.removed`, `custom`, `ready`, or `reset`. */
  readonly event: Protocol.EventName;
  /** The cursor. Absent on snapshot and reset events. */
  readonly id?: string | undefined;
  /** The event's data as it is sent. Live and replayed events carry `time`. */
  readonly data: Readonly<Record<string, Protocol.Json>>;
}

/** What a write did. */
export type Change =
  | { readonly _tag: "Put"; readonly kind: Kind; readonly record: Kinds[Kind] }
  | { readonly _tag: "Removed"; readonly kind: Removable; readonly id: string }
  | { readonly _tag: "Custom"; readonly kind: "custom" };

/** The event of a write, with the change it made. */
export interface Written extends Entry {
  readonly id: string;
  readonly change: Change;
  /** The run the object belongs to, for the `run_id` filter. */
  readonly runId: string | null;
  /** The key of the request that caused the write. */
  readonly requestId: string | null;
}

/** Which events a stream sends. */
export interface Filter {
  /** The kinds to send. A kind also selects its removals. Defaults to every kind. */
  readonly kinds?: ReadonlySet<string> | undefined;
  /**
   * Sends only one run, its executions, and their items. No custom event belongs to a
   * run. Defaults to every run and what belongs to none.
   */
  readonly runId?: string | undefined;
}

/** How a stream opens. */
export interface OpenOptions extends Filter {
  /** The client's last cursor, when resuming. */
  readonly cursor?: string | undefined;
}

/** The records of one stream. */
export interface Records {
  /** Writes a record, which replaces the one its object had. */
  readonly put: <K extends Kind>(
    kind: K,
    record: Kinds[K],
    requestId?: string | null,
  ) => void;
  /**
   * Removes an object's record and every record it owns, which readers learn from the
   * one event. An object without a record is left alone, and nothing is sent.
   */
  readonly remove: (kind: Removable, id: string, requestId?: string | null) => void;
  /** Sends a custom event, which no snapshot carries. */
  readonly emit: (
    custom: { readonly type: string; readonly data: Protocol.Json },
    requestId?: string | null,
  ) => void;
  /** The current record of an object. */
  readonly get: <K extends Kind>(kind: K, id: string) => Kinds[K] | undefined;
  /** The current records of a kind, in the order their objects were first written. */
  readonly all: <K extends Kind>(kind: K) => ReadonlyArray<Kinds[K]>;
  /** The write behind each current record, an owner before what it owns. */
  readonly current: () => ReadonlyArray<Written>;
  /**
   * Opens a stream: the snapshot or what the reader missed, `ready`, then live events.
   *
   * With a cursor of this store, the reader is sent the current records, removals, and
   * custom events written after it, in order, with their original ids, times, and
   * request ids. A record written twice since then is sent once. A cursor from another
   * store, or older than a removal or custom event this store no longer keeps, sends
   * `reset` and a snapshot.
   *
   * A snapshot is every record, an owner before what it owns, and names a request only
   * while the run it caused is unfinished.
   *
   * A reader that falls behind keeps its stream. Once it took the events it holds, it is
   * sent what it missed as a resume is, each record once, or `reset` and a snapshot, and
   * another `ready`. So a burst of writes costs a slow client no more than what is current
   * when it gets there. The stream ends after {@link Records.end}.
   */
  readonly open: (
    options?: OpenOptions,
  ) => Effect.Effect<Stream.Stream<Entry>, never, Scope.Scope>;
  /**
   * Hands every later write to `deliver`, inside the write, until the scope closes.
   *
   * A follower sees each event at once, in order, with no queue that could fall behind,
   * so `deliver` must only record the event. A follower that throws is detached and
   * logged.
   */
  readonly follow: (
    deliver: (written: Written) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
  /** Ends every stream once its reader took what it holds, and any opened later. */
  readonly end: () => void;
}

/** How a store is configured. */
export interface Options {
  /** How many removals and custom events a resume can replay. Defaults to 1000. */
  readonly history?: number | undefined;
  /** How many undelivered events a reader may hold before it catches up. Defaults to 1000. */
  readonly backlog?: number | undefined;
}

/** What a stream sends its reader. */
interface Reader {
  readonly filter: Filter;
  /** The position before the first write it was not handed, or null while it keeps up. */
  behind: number | null;
}

/** A write and its place in the stream. */
interface Placed {
  readonly position: number;
  readonly written: Written;
}

/** The record a write put, when it is of `kind`. */
export const recordOf = <K extends Kind>(
  kind: K,
  { change }: Written,
): Kinds[K] | undefined => {
  if (change._tag !== "Put" || change.kind !== kind) {
    return undefined;
  }

  // SAFETY: `put` takes a kind with a record of that kind, so equal kinds mean the
  // record is a Kinds[K].
  // @ts-expect-error The change erases which kind its record is of.
  return change.record;
};

const selects = ({ kinds, runId }: Filter, written: Written) =>
  (kinds === undefined || kinds.has(written.change.kind)) &&
  (runId === undefined || written.runId === runId);

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Makes an empty store.
 *
 * Cursors are `<epoch>-<position>`. The epoch is random, so a cursor of another stream,
 * or from before a restart, resets instead of resuming in the wrong place.
 */
export const make = Effect.fnUntraced(function* (options: Options = {}) {
  const history = Math.max(0, options.history ?? 1000);
  const backlog = Math.max(1, options.backlog ?? 1000);
  const clock = yield* Clock.Clock;
  const epoch = hex(crypto.getRandomValues(new Uint8Array(4)));
  const cursorAt = (position: number) => `${epoch}-${position}`;
  let last = 0;
  let ended = false;

  /** The last write of each current record, by object, in the order they first came. */
  const held = new Map<string, Placed>();
  /** What each object owns. */
  const owned = new Map<string, Set<string>>();
  /** The owner of each object that has one. */
  const owners = new Map<string, string>();
  /** The last removals and custom events, oldest first. */
  const passed: Array<Placed> = [];
  /** The newest position no longer in `passed`, before which no cursor resumes. */
  let floor = 0;

  /** Each reader with what it selects. */
  const readers = new Map<Queue.Queue<Entry, Cause.Done>, Reader>();
  /** Each follower with what fails when it throws. */
  const followers = new Map<(written: Written) => void, Deferred.Deferred<void>>();

  /** Stamps a write and sends its event to followers and readers. */
  const write = (
    event: Protocol.EventName,
    body: Entry["data"],
    about: Pick<Written, "change" | "runId" | "requestId">,
  ): Placed => {
    last += 1;
    const time = new Date(clock.currentTimeMillisUnsafe()).toISOString();
    const written: Written = {
      ...about,
      event,
      id: cursorAt(last),
      data:
        about.requestId === null
          ? { ...body, time }
          : { ...body, request_id: about.requestId, time },
    };

    for (const [deliver, thrown] of followers) {
      // A follower that throws loses its place, and the others and the readers still
      // receive the event.
      try {
        deliver(written);
      } catch (error) {
        followers.delete(deliver);
        Deferred.doneUnsafe(thrown, Exit.die(error));
      }
    }

    for (const [queue, reader] of readers) {
      if (reader.behind !== null || !selects(reader.filter, written)) {
        continue;
      }
      if (Queue.sizeUnsafe(queue) >= backlog) {
        reader.behind = last - 1;
      } else {
        Queue.offerUnsafe(queue, written);
      }
    }

    return { position: last, written };
  };

  /** Keeps a write that no record holds, dropping the oldest past the bound. */
  const keep = (placed: Placed) => {
    passed.push(placed);

    if (passed.length > history) {
      floor = passed.shift()?.position ?? floor;
    }
  };

  const drop = (object: string) => {
    held.delete(object);
    const owner = owners.get(object);

    if (owner !== undefined) {
      owners.delete(object);
      owned.get(owner)?.delete(object);
    }

    for (const child of owned.get(object) ?? []) {
      drop(child);
    }
    owned.delete(object);
  };

  const get: Records["get"] = (kind, id) => {
    const placed = held.get(key(kind, id));

    return placed && recordOf(kind, placed.written);
  };

  const all: Records["all"] = (kind) =>
    [...held.values()].flatMap(({ written }) => recordOf(kind, written) ?? []);

  const current: Records["current"] = () =>
    [...held.values()]
      .map(({ written }) => written)
      .toSorted(
        (a, b) => (ranks.get(a.change.kind) ?? 0) - (ranks.get(b.change.kind) ?? 0),
      );

  const snapshot = (filter: Filter): Array<Entry> => {
    const pending = new Set(
      all("run").flatMap((run) =>
        run.state.status === "completed"
          ? []
          : (held.get(key("run", run.id))?.written.requestId ?? []),
      ),
    );

    return current()
      .filter((written) => selects(filter, written))
      .map(({ event, data: { time: _time, request_id: request, ...body } }) => ({
        event,
        data:
          typeof request === "string" && pending.has(request)
            ? { ...body, request_id: request }
            : body,
      }));
  };

  /** What was written after `cursor`, or undefined when a reader must start again. */
  const since = (cursor: string, filter: Filter): Array<Entry> | undefined => {
    const [, issuer, digits] = /^([0-9a-f]+)-([0-9]+)$/.exec(cursor) ?? [];
    const from = Number(digits);

    if (issuer !== epoch || from > last || from < floor) {
      return undefined;
    }

    return [...held.values(), ...passed]
      .filter(({ position, written }) => position > from && selects(filter, written))
      .toSorted((a, b) => a.position - b.position)
      .map(({ written }) => written);
  };

  /** What brings a reader with `cursor`, or a new one, to what is current. */
  const opening = (
    cursor: string | undefined,
    filter: Filter,
  ): Arr.NonEmptyArray<Entry> => {
    const missed = cursor === undefined ? undefined : since(cursor, filter);
    const events: Array<Entry> =
      missed ??
      (cursor === undefined
        ? snapshot(filter)
        : [{ event: "reset", data: {} }, ...snapshot(filter)]);

    return Arr.append(events, { event: "ready", id: cursorAt(last), data: {} });
  };

  const records: Records = {
    put: (kind, record, requestId = null) => {
      const definition = definitions[kind];
      const id = definition.id(record);
      const object = key(kind, id);
      const owner = definition.owner?.(record) ?? null;

      if (owner !== null) {
        owners.set(object, owner);
        const children = owned.get(owner) ?? new Set();
        owned.set(owner, children.add(object));
      }
      const placed = write(
        kind,
        { [kind]: record },
        {
          change: { _tag: "Put", kind, record },
          runId:
            kind === "run"
              ? id
              : ((owner === null ? undefined : held.get(owner))?.written.runId ?? null),
          requestId,
        },
      );
      held.set(object, placed);
    },
    remove: (kind, id, requestId = null) => {
      const object = key(kind, id);
      const removed = held.get(object);

      if (removed === undefined) {
        return;
      }
      drop(object);
      keep(
        write(
          `${kind}.removed`,
          { id },
          {
            change: { _tag: "Removed", kind, id },
            runId: removed.written.runId,
            requestId,
          },
        ),
      );
    },
    emit: ({ type, data }, requestId = null) => {
      keep(
        write(
          "custom",
          { custom: { type, data } },
          { change: { _tag: "Custom", kind: "custom" }, runId: null, requestId },
        ),
      );
    },
    get,
    all,
    current,
    open: Effect.fnUntraced(function* ({ cursor, ...filter }: OpenOptions = {}) {
      const queue = yield* Queue.unbounded<Entry, Cause.Done>();
      const reader: Reader = { filter, behind: null };

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          readers.delete(queue);
          Queue.shutdownUnsafe(queue);
        }),
      );

      // A write reaches a reader that is behind through the records alone, and it reads
      // them and is handed the next write again in one step.
      const next = Effect.suspend(() => {
        if (reader.behind === null || Queue.sizeUnsafe(queue) > 0) {
          return Queue.takeAll(queue);
        }
        const missed = opening(cursorAt(reader.behind), filter);
        reader.behind = null;

        return Effect.succeed(missed);
      });

      // Nothing writes between the opening events and the first live one, because
      // reading them and joining the readers is one step.
      return yield* Effect.sync(() => {
        const events = opening(cursor, filter);

        if (ended) {
          Queue.endUnsafe(queue);
        } else {
          readers.set(queue, reader);
        }

        return Stream.concat(
          Stream.fromIterable(events),
          Stream.fromPull(Effect.succeed(next)),
        );
      });
    }),
    follow: Effect.fnUntraced(function* (deliver) {
      const thrown = Deferred.makeUnsafe<void>();

      yield* Deferred.await(thrown).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logError("mori.stream.follower_failed", cause),
        ),
        Effect.forkScoped,
      );
      yield* Effect.acquireRelease(
        Effect.sync(() => followers.set(deliver, thrown)),
        () => Effect.sync(() => followers.delete(deliver)),
      );
    }),
    end: () => {
      ended = true;

      for (const queue of readers.keys()) {
        Queue.endUnsafe(queue);
      }
      readers.clear();
    },
  };

  return records;
});

/** Encodes one event as a server-sent event frame. */
export const frame = (entry: Entry): string =>
  `${entry.id === undefined ? "" : `id: ${entry.id}\n`}event: ${entry.event}\ndata: ${JSON.stringify(entry.data)}\n\n`;

/** The comment a stream writes when it has been idle. */
export const ping = ": ping\n\n";

/** How {@link sse} encodes a stream. */
export interface SseOptions {
  /** How long a stream stays silent before it writes {@link ping}. Defaults to 15 seconds. */
  readonly pingInterval?: Duration.Input | undefined;
}

/**
 * Encodes events as a server-sent event body.
 *
 * Writes {@link ping} whenever nothing else has been written for `pingInterval`, so
 * clients and proxies can tell an idle stream from a lost one.
 */
export function sse(
  events: Stream.Stream<Entry>,
  options: SseOptions = {},
): Stream.Stream<Uint8Array> {
  const interval = Duration.toMillis(options.pingInterval ?? "15 seconds");

  const frames = Stream.callback<string>(
    (queue) =>
      Effect.gen(function* () {
        let written = yield* Clock.currentTimeMillis;

        const write = (text: string) =>
          Effect.flatMap(Clock.currentTimeMillis, (now) => {
            written = now;

            return Queue.offer(queue, text);
          });

        yield* events.pipe(
          Stream.runForEach((entry) => write(frame(entry))),
          Effect.andThen(Queue.end(queue)),
          Effect.forkScoped,
        );
        yield* Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const wait = written + interval - now;

          if (wait > 0) {
            yield* Effect.sleep(Duration.millis(wait));
          } else {
            yield* write(ping);
          }
        }).pipe(Effect.forever, Effect.forkScoped);
      }),
    // A small buffer passes the reader's pace back to the subscription, so a client that
    // stops reading falls behind there and catches up instead of buffering here.
    { bufferSize: 16, strategy: "suspend" },
  );

  return Stream.encodeText(frames);
}
