/**
 * The host's ordered event log, with cursors, bounded replay, and live subscriptions.
 *
 * The catalog stream and every notebook stream filter one shared log, so a cursor is a
 * position in that log. {@link open} subscribes and builds the opening phase of a
 * stream under the lock that changes take, so the snapshot and the live events that
 * follow it never overlap or leave a gap.
 *
 * @example
 * ```ts
 * import { Effect, Semaphore, Stream } from "effect";
 * import * as StreamLog from "@mori/core/StreamLog";
 *
 * const program = Effect.gen(function* () {
 *   const log = yield* StreamLog.make();
 *   const lock = yield* Semaphore.make(1);
 *   const events = StreamLog.open(log, {
 *     lock,
 *     filter: StreamLog.catalog(),
 *     snapshot: () => [],
 *   });
 *   const body = StreamLog.sse(events); // id, event, and data lines, with `: ping`
 * });
 * ```
 *
 * @module
 */
import { Clock, Duration, Effect, Queue, Scope, Stream } from "effect";
import type { Cause, Semaphore } from "effect";
import { objectDefinitions } from "@mori/protocol";
import type * as Protocol from "./Protocol.ts";

/** One event and where it belongs. */
export interface Entry {
  /** The event name, such as `cell`, `cell.removed`, `custom`, `ready`, or `reset`. */
  readonly event: Protocol.EventName;
  /** The cursor. Absent on snapshot and reset events. */
  readonly id?: string | undefined;
  /** The event's data as it is sent. Live and replayed events carry `time`. */
  readonly data: Readonly<Record<string, Protocol.Json>>;
  /** The notebook the event belongs to, or null for host and project events. */
  readonly notebookId: string | null;
  /** The run the event belongs to, for the `run_id` filter. */
  readonly runId: string | null;
}

/** An event to append, before the log stamps its cursor and time. */
export type Draft = Omit<Entry, "id">;

/** A shared, ordered event log. Append only while holding the host lock. */
export interface Log {
  /** The cursor of the last event, as `ready` carries it. */
  readonly cursor: () => string;
  /** Stamps `id` and `time` on the event, records it, and delivers it to subscribers. */
  readonly append: (draft: Draft) => Entry;
  /**
   * The events after `cursor`.
   *
   * Undefined when another log issued the cursor or its events are no longer retained,
   * which a stream answers with `reset`.
   */
  readonly since: (cursor: string) => ReadonlyArray<Entry> | undefined;
  /**
   * Receives every event appended after subscribing, until the scope closes.
   *
   * A subscriber that falls `backlog` events behind is ended after the events it
   * already holds, so its stream closes and the client resumes from its last cursor.
   */
  readonly subscribe: Effect.Effect<
    Queue.Dequeue<Entry, Cause.Done>,
    never,
    Scope.Scope
  >;
  /**
   * Hands every event appended after following to `deliver`, inside `append`, until
   * the scope closes.
   *
   * A follower in the host's process sees each event the moment it is appended, in
   * log order, with no queue that could fall behind. `deliver` runs under the host
   * lock, so it must only record the event. A follower that throws is detached.
   */
  readonly follow: (
    deliver: (entry: Entry) => void,
  ) => Effect.Effect<void, never, Scope.Scope>;
}

/** How a log is configured. */
export interface Options {
  /** How many events replay retains. Zero retains none. Defaults to 1000. */
  readonly history?: number | undefined;
  /** How many undelivered events a subscriber may hold. Defaults to 1000. */
  readonly backlog?: number | undefined;
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * Makes an empty log.
 *
 * Cursors are `<epoch>-<position>`. The epoch is random, so a cursor from before a
 * restart resets instead of replaying another log's history.
 */
export const make = Effect.fnUntraced(function* (options: Options = {}) {
  const history = Math.max(0, options.history ?? 1000);
  const backlog = Math.max(1, options.backlog ?? 1000);
  const clock = yield* Clock.Clock;
  const subscribers = new Set<Queue.Queue<Entry, Cause.Done>>();
  const followers = new Set<(entry: Entry) => void>();
  const epoch = hex(crypto.getRandomValues(new Uint8Array(4)));
  let last = 0;
  let retained: Array<Entry> = [];
  const cursorAt = (position: number) => `${epoch}-${position}`;

  const position = (cursor: string) => {
    const match = /^([0-9a-f]+)-([0-9]+)$/.exec(cursor);

    return match && match[1] === epoch ? Number(match[2]) : undefined;
  };

  const log: Log = {
    cursor: () => cursorAt(last),
    append: (draft) => {
      last += 1;
      const time = new Date(clock.currentTimeMillisUnsafe()).toISOString();

      const entry: Entry = {
        ...draft,
        id: cursorAt(last),
        data: { ...draft.data, time },
      };

      if (history > 0) {
        retained.push(entry);

        if (retained.length >= history * 2) {
          retained = retained.slice(-history);
        }
      }

      for (const deliver of followers) {
        // A follower that throws loses its place, and the others and the
        // subscribers still receive the entry.
        try {
          deliver(entry);
        } catch {
          followers.delete(deliver);
        }
      }

      for (const subscriber of subscribers) {
        if (Queue.sizeUnsafe(subscriber) >= backlog) {
          subscribers.delete(subscriber);
          Queue.endUnsafe(subscriber);
        } else {
          Queue.offerUnsafe(subscriber, entry);
        }
      }

      return entry;
    },
    since: (cursor) => {
      const from = position(cursor);

      if (from === undefined || from > last) {
        return undefined;
      }

      if (from === last) {
        return [];
      }
      const kept = history === 0 ? [] : retained.slice(-history);
      const oldest = kept.length > 0 ? last - kept.length + 1 : last + 1;

      if (from < oldest - 1) {
        return undefined;
      }

      return kept.slice(from - oldest + 1);
    },
    subscribe: Effect.acquireRelease(
      Effect.tap(Queue.unbounded<Entry, Cause.Done>(), (subscriber) =>
        Effect.sync(() => subscribers.add(subscriber)),
      ),
      (subscriber) =>
        Effect.sync(() => {
          subscribers.delete(subscriber);
          Queue.shutdownUnsafe(subscriber);
        }),
    ),
    follow: (deliver) =>
      Effect.acquireRelease(
        Effect.sync(() => followers.add(deliver)),
        () => Effect.sync(() => followers.delete(deliver)),
      ).pipe(Effect.asVoid),
  };

  return log;
});

/** Which events a stream sends. */
export interface Filter {
  /** The notebook stream's notebook, or null for the catalog stream. */
  readonly notebookId: string | null;
  /** The kinds to send, or null for every kind. A kind also selects `<kind>.removed`. */
  readonly kinds: ReadonlySet<string> | null;
  /** Narrows a notebook stream to one run, its executions, and their items. */
  readonly runId: string | null;
}

/** The filter of the catalog stream, optionally limited to `kinds`. */
export const catalog = (kinds: ReadonlySet<string> | null = null): Filter => ({
  notebookId: null,
  kinds,
  runId: null,
});

const kindsOn = (stream: "catalog" | "notebook") =>
  new Set<string>(
    objectDefinitions
      .filter((object) => object.streams.some((name) => name === stream))
      .map((object) => object.kind),
  );
const catalogKinds = kindsOn("catalog");
const notebookKinds = kindsOn("notebook");
notebookKinds.add("custom");

/** The kind an event describes, so `cell.removed` is a `cell` event. */
export const kindOf = (event: string): string =>
  event.endsWith(".removed") ? event.slice(0, -".removed".length) : event;

/**
 * Whether `entry` passes `filter`.
 *
 * `ready` and `reset` always pass. The catalog stream carries the host, projects,
 * notebooks, runtimes, and attachments. A notebook stream carries its notebook's
 * events, and `run_id` keeps only that run's events, so it drops `custom` events.
 */
export function matches(entry: Entry, filter: Filter): boolean {
  if (entry.event === "ready" || entry.event === "reset") {
    return true;
  }
  const kind = kindOf(entry.event);

  if (filter.notebookId === null) {
    if (!catalogKinds.has(kind)) {
      return false;
    }
  } else if (entry.notebookId !== filter.notebookId || !notebookKinds.has(kind)) {
    return false;
  }

  if (filter.kinds !== null && !filter.kinds.has(kind)) {
    return false;
  }

  return filter.runId === null || entry.runId === filter.runId;
}

/** A snapshot record: no cursor and no time. */
export const snapshot = (
  event: Protocol.EventName,
  data: Entry["data"],
  routing: { readonly notebookId: string | null; readonly runId?: string | null },
): Entry => ({
  event,
  data,
  notebookId: routing.notebookId,
  runId: routing.runId ?? null,
});

/** How a stream opens. */
export interface OpenOptions {
  /** The lock every change to the log takes. */
  readonly lock: Semaphore.Semaphore;
  readonly filter: Filter;
  /** The client's last cursor, when resuming. */
  readonly cursor?: string | undefined;
  /**
   * The current state as snapshot events, parents before children.
   *
   * Called under the lock, after `acquire`, only when the stream cannot resume.
   */
  readonly snapshot: () => ReadonlyArray<Entry>;
  /**
   * Runs before the opening phase, with the stream's scope, and outside the lock, which
   * it may take itself.
   *
   * A notebook stream creates its attachment here, so the attachment appears in the
   * snapshot and is removed when the stream closes, even when that scope has already
   * closed and its release runs at once.
   */
  readonly acquire?: Effect.Effect<void, never, Scope.Scope> | undefined;
}

/**
 * Opens a stream: the snapshot or missed events, `ready`, and then live events.
 *
 * A known cursor replays the events after it with their original ids and times. A
 * cursor this log did not issue, or whose events it no longer retains, sends `reset`
 * and a fresh snapshot instead. Subscribing and reading the opening phase happen under
 * `lock`, so no change lands between them.
 */
export function open(log: Log, options: OpenOptions): Stream.Stream<Entry> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const scope = yield* Scope.Scope;

      if (options.acquire) {
        yield* Scope.provide(options.acquire, scope);
      }

      return yield* options.lock.withPermits(1)(
        Effect.gen(function* () {
          const subscription = yield* Scope.provide(log.subscribe, scope);

          const missed =
            options.cursor === undefined ? undefined : log.since(options.cursor);

          const opening: Array<Entry> =
            missed === undefined
              ? [
                  ...(options.cursor === undefined
                    ? []
                    : [snapshot("reset", {}, { notebookId: null })]),
                  ...options.snapshot(),
                ]
              : [...missed];

          opening.push({
            event: "ready",
            id: log.cursor(),
            data: {},
            notebookId: null,
            runId: null,
          });

          return Stream.fromIterable(opening).pipe(
            Stream.concat(Stream.fromQueue(subscription)),
            Stream.filter((entry) => matches(entry, options.filter)),
          );
        }),
      );
    }),
  );
}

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
    // A small buffer passes the reader's pace back to the subscription, so a client
    // that stops reading falls behind and is closed instead of buffering here.
    { bufferSize: 16, strategy: "suspend" },
  );

  return Stream.encodeText(frames);
}
