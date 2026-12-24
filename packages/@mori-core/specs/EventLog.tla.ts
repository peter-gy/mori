/**
 * One reader of a stream that loses its connection, falls behind and meets a restarted
 * host, while the host writes, removes and announces.
 *
 * `Records` applies each write in one step: it stamps the event, hands it to the readers
 * and keeps it, a record in place of the object's last one and a removal or custom event
 * in a history with a bound. Opening a stream is one step too, which reads what the
 * reader missed and joins it to the live events. The reader applies one event at a time
 * and holds the cursor of the last one that had a cursor, as a snapshot's events have
 * none. `SessionStream.tla.ts` in @mori/clients checks the shipped reader.
 *
 * @covers packages/@mori-core/src/Records.ts#make.write 8c7604b561953d77
 * @covers packages/@mori-core/src/Records.ts#make.keep 1292ffad364fee33
 * @covers packages/@mori-core/src/Records.ts#make.since 0a4cc3728522c3cd
 * @covers packages/@mori-core/src/Records.ts#make.snapshot 88c513338d8590f6
 * @covers packages/@mori-core/src/Records.ts#make.records.open 900a100830e3d63f
 * @bounds one object, three writes, a history of one event, a backlog of two, one lost connection, one restart
 * @omits filters, owners and more than one notebook, which tests/Resume.test.ts plays at random
 * @mutation joinsLate readyMeansCurrent a write between the snapshot and the first live event would be lost
 * @mutation resumesTooOld customsArriveOrReset a reader older than the history would miss what it no longer holds without being told
 * @mutation ignoresEpoch readyMeansCurrent a cursor of an earlier host would resume in the middle of another log
 * @mutation dropsWhenBehind readyMeansCurrent a slow reader would skip an event and stay connected
 * @mutation skipsCustom customsArriveOrReset a resumed reader would miss an announcement without being told
 * @module
 */
const variant = "none" as
  | "none"
  | "joinsLate"
  | "resumesTooOld"
  | "ignoresEpoch"
  | "dropsWhenBehind"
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
let connection: "closed" | "open" | "ending" = "closed";
let coming: ReadonlyArray<Event> = [];
let unjoined = false;
let cursor: Cursor | "none" = "none";
let view: Value = "absent";
let losses = 0;
// Custom events the host sent in this epoch, and those the reader has or was told it lost.
let sent = 0;
let heard = 0;

const positionOf = (event: Event) => ("at" in event ? event.at : 0);

// Records.write(): a reader that holds a full backlog is cut off after what it holds.
const write = (event: Event) => {
  last += 1;
  writes += 1;

  if (connection !== "open" || unjoined) {
    return;
  }
  if (coming.length < backlog) {
    coming = [...coming, event];
  } else if (variant !== "dropsWhenBehind") {
    connection = "ending";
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

// Records.open(): since() or snapshot(), `ready`, and joining the readers, in one step.
export const open = () => {
  if (connection !== "closed") {
    return;
  }
  const ready: Event = { kind: "ready", at: last, customs: sent };
  const snapshot: ReadonlyArray<Event> =
    held.value === "absent" ? [] : [{ kind: "snapshot", value: held.value }];

  if (cursor === "none") {
    coming = [...snapshot, ready];
  } else if (
    (cursor.epoch !== epoch && variant !== "ignoresEpoch") ||
    cursor.at > last ||
    (cursor.at < floor && variant !== "resumesTooOld")
  ) {
    coming = [{ kind: "reset" }, ...snapshot, ready];
  } else {
    const from = cursor.at;
    const missed: ReadonlyArray<Event> = [
      ...passed.filter(
        (event) =>
          positionOf(event) > from &&
          !(variant === "skipsCustom" && event.kind === "custom"),
      ),
      ...(held.value !== "absent" && held.at > from
        ? [{ kind: "put" as const, at: held.at, value: held.value }]
        : []),
    ];
    coming = [...missed.toSorted((a, b) => positionOf(a) - positionOf(b)), ready];
  }
  connection = "open";
  unjoined = variant === "joinsLate";
};

// The reader applies the next event, and connects again once an ended stream is through.
export const read = () => {
  const [event, ...rest] = coming;

  if (event === undefined) {
    if (connection === "ending") {
      connection = "closed";
    }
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
  connection === "open" && coming.length === 0 && cursor !== "none";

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
