/**
 * One reader of a stream that loses its connection, falls behind and meets a restarted
 * host, while the host writes, removes and announces.
 *
 * `Records` applies each write in one step: it stamps the event, hands it to the readers
 * and keeps it, a record in place of the object's last one and a removal or custom event
 * in a history with a bound. Opening a stream is one step too, which reads what the
 * reader missed and joins it to the live events. A reader that holds a full backlog is
 * handed nothing more, and once it took what it holds it reads what it missed the same
 * way, on the connection it has. The reader applies one event at a time
 * and holds the cursor of the last one that had a cursor, as a snapshot's events have
 * none. `SessionStream.tla.ts` in @mori/clients checks the shipped reader.
 *
 * @covers packages/@mori-core/src/Records.ts#make.write bcca0d6e1bb5ee31
 * @covers packages/@mori-core/src/Records.ts#make.keep 1292ffad364fee33
 * @covers packages/@mori-core/src/Records.ts#make.since 0a4cc3728522c3cd
 * @covers packages/@mori-core/src/Records.ts#make.snapshot 88c513338d8590f6
 * @covers packages/@mori-core/src/Records.ts#make.opening 0aa93b9374d8c4e7
 * @covers packages/@mori-core/src/Records.ts#make.records.open 758d5f4b68d05ba4
 * @bounds one object, three writes, a history of one event, a backlog of two, one lost connection, one restart
 * @omits filters, owners and more than one notebook, which tests/Resume.test.ts plays at random
 * @mutation joinsLate readyMeansCurrent reading the snapshot and joining the live events are one step
 * @mutation resumesTooOld customsArriveOrReset a reader older than the history is sent a reset
 * @mutation ignoresEpoch readyMeansCurrent a cursor of an earlier host is sent a reset
 * @mutation dropsWhenBehind readyMeansCurrent a slow reader catches up, so it misses nothing
 * @mutation catchesUpEarly readyMeansCurrent a slow reader takes the events it holds before it catches up
 * @mutation skipsCustom customsArriveOrReset a resume replays the custom events since the cursor
 * @module
 */
const variant = "none" as
  | "none"
  | "joinsLate"
  | "resumesTooOld"
  | "ignoresEpoch"
  | "dropsWhenBehind"
  | "catchesUpEarly"
  | "skipsCustom";

type Value = "absent" | "v1" | "v2";
interface Held {
  readonly at: number;
  readonly value: Value;
}
interface Cursor {
  readonly epoch: 1 | 2;
  readonly at: number;
}
type Event =
  | { readonly kind: "put"; readonly at: number; readonly value: Value }
  | { readonly kind: "removed"; readonly at: number }
  | { readonly kind: "custom"; readonly at: number }
  | { readonly kind: "snapshot"; readonly value: Value }
  | { readonly kind: "reset" }
  | { readonly kind: "ready"; readonly at: number; readonly customs: number };

const history = 1;
const backlog = 2;

// The host: its epoch, the last position, the record, and what the history keeps.
let epoch: 1 | 2 = 1;
let last = 0;
let held: Held = { at: 0, value: "absent" };
let passed: ReadonlyArray<Event> = [];
let floor = 0;
let writes = 0;

// The reader: its connection, the events on their way, its cursor and what it knows.
let connection: "closed" | "open" = "closed";
let coming: ReadonlyArray<Event> = [];
let unjoined = false;
// The last event a reader that fell behind was handed, from which it catches up.
let behind: number | "none" = "none";
let cursor: Cursor | "none" = "none";
let view: Value = "absent";
let losses = 0;
// Custom events the host sent in this epoch, and those the reader has or was told it lost.
let sent = 0;
let heard = 0;

const positionOf = (event: Event) => ("at" in event ? event.at : 0);

// Records.write(): a reader that holds a full backlog is handed nothing more.
const write = (event: Event) => {
  last += 1;
  writes += 1;

  if (connection !== "open" || unjoined || behind !== "none") {
    return;
  }
  if (coming.length < backlog) {
    coming = [...coming, event];
  } else if (variant !== "dropsWhenBehind") {
    behind = last - 1;
  }
};

// Records.keep()
const keep = (event: Event) => {
  passed = [...passed, event];
  const oldest = passed[0];

  if (passed.length > history && oldest !== undefined) {
    floor = positionOf(oldest);
    passed = passed.slice(1);
  }
};

export const put = () => {
  if (writes >= 3) {
    return;
  }
  const value: Value = held.value === "v1" ? "v2" : "v1";
  write({ kind: "put", at: last + 1, value });
  held = { at: last, value };
};

export const remove = () => {
  if (writes >= 3 || held.value === "absent") {
    return;
  }
  const event: Event = { kind: "removed", at: last + 1 };
  write(event);
  held = { at: last, value: "absent" };
  keep(event);
};

export const emit = () => {
  if (writes >= 3) {
    return;
  }
  const event: Event = { kind: "custom", at: last + 1 };
  write(event);
  sent += 1;
  keep(event);
};

// Records.opening(): since() or snapshot(), then `ready`.
const opening = (from: Cursor | "none"): ReadonlyArray<Event> => {
  const ready: Event = { kind: "ready", at: last, customs: sent };
  const snapshot: ReadonlyArray<Event> =
    held.value === "absent" ? [] : [{ kind: "snapshot", value: held.value }];

  if (from === "none") {
    return [...snapshot, ready];
  }
  if (
    (from.epoch !== epoch && variant !== "ignoresEpoch") ||
    from.at > last ||
    (from.at < floor && variant !== "resumesTooOld")
  ) {
    return [{ kind: "reset" }, ...snapshot, ready];
  }
  const missed: ReadonlyArray<Event> = [
    ...passed.filter(
      (event) =>
        positionOf(event) > from.at &&
        !(variant === "skipsCustom" && event.kind === "custom"),
    ),
    ...(held.value !== "absent" && held.at > from.at
      ? [{ kind: "put" as const, at: held.at, value: held.value }]
      : []),
  ];

  return [...missed.toSorted((a, b) => positionOf(a) - positionOf(b)), ready];
};

// Records.open(): reading the opening events and joining the readers is one step.
export const open = () => {
  if (connection !== "closed") {
    return;
  }
  coming = opening(cursor);
  connection = "open";
  unjoined = variant === "joinsLate";
};

// Records.open(): a reader that fell behind and took what it held reads what it missed,
// and is handed live events again, in one step.
export const catchUp = () => {
  if (behind === "none" || (coming.length > 0 && variant !== "catchesUpEarly")) {
    return;
  }
  coming = opening({ epoch, at: behind });
  behind = "none";
};

// The reader applies the next event.
export const read = () => {
  const [event, ...rest] = coming;

  if (event === undefined) {
    return;
  }
  coming = rest;

  switch (event.kind) {
    case "put":
      view = event.value;
      break;
    case "snapshot":
      view = event.value;
      return;
    case "removed":
      view = "absent";
      break;
    case "custom":
      heard += 1;
      break;
    case "reset":
      view = "absent";
      cursor = "none";
      return;
    case "ready":
      // A snapshot carries no custom events, and says so by being one.
      if (cursor === "none") {
        heard = event.customs;
      }
      unjoined = false;
      break;
  }
  cursor = { epoch, at: event.at };
};

// A reader that lost a snapshot has no cursor and starts over with nothing.
const disconnect = () => {
  connection = "closed";
  coming = [];
  unjoined = false;
  behind = "none";

  if (cursor === "none") {
    view = "absent";
  }
};

// The connection breaks, and what was on its way is gone.
export const lose = () => {
  if (connection === "closed" || losses >= 1) {
    return;
  }
  disconnect();
  losses += 1;
};

// The host stops, and another one takes its place with a log of its own.
export const restart = () => {
  if (epoch === 2) {
    return;
  }
  epoch = 2;
  last = 0;
  held = { at: 0, value: "absent" };
  passed = [];
  floor = 0;
  sent = 0;
  heard = 0;
  disconnect();
};

const caughtUp = () =>
  connection === "open" &&
  coming.length === 0 &&
  behind === "none" &&
  cursor !== "none";

// Rules

/** A reader that applied everything it was sent holds what the host holds. */
export const readyMeansCurrent = () => !caughtUp() || view === held.value;

/** A reader misses no custom event unless a reset told it that it may have. */
export const customsArriveOrReset = () => !caughtUp() || heard === sent;

export const ends = () => {
  if (caughtUp()) {
    process.exit();
  }
};
