import { expect, it, vi } from "@effect/vitest";
import { Schema } from "effect";
import * as Console from "../src/Console.ts";

type Entry = readonly [executionId: string, stream: Console.Stream, text: string];

/** A writer and a reader over shared memory, whose signals the test delivers. */
const pair = () => {
  const entries: Array<Entry> = [];
  const broken: Array<string> = [];
  const shared = Console.allocate();
  let signals = 0;
  const reader = Console.reader(
    shared,
    (...entry) => {
      entries.push(entry);
    },
    (reason) => {
      broken.push(reason);
    },
  );
  // A real worker waits in `write` while the memory is full, and its second signal has
  // the host read. Here the host reads within the signal.
  const write = Console.writer(shared, () => {
    signals++;
    if (full) {
      reader.signal();
    }
  });
  let full = false;

  return {
    entries,
    broken,
    shared,
    reader,
    write,
    signals: () => signals,
    readWhenAsked: () => {
      full = true;
    },
  };
};

const execution = (executionId: string): Console.Execution => ({
  executionId,
  budget: new Console.Budget(),
});

/** Joins neighboring entries of one source, as consecutive writes. */
function joined(entries: ReadonlyArray<Entry>) {
  const done: Array<Entry> = [];

  for (const [id, stream, text] of entries) {
    const last = done.at(-1);

    if (last !== undefined && last[0] === id && last[1] === stream) {
      done[done.length - 1] = [id, stream, last[2] + text];
    } else {
      done.push([id, stream, text]);
    }
  }

  return done;
}

it("sends consecutive writes as one entry and one signal, and others apart", () => {
  const { entries, reader, write, signals } = pair();
  const one = execution("e1");

  write(one, "stdout", "a");
  write(one, "stdout", "\uFEFFb");
  write(one, "stderr", "c");
  write(execution("e2"), "stderr", "d");
  expect(entries).toEqual([]);
  expect(signals()).toBe(1);

  reader.drain();
  expect(entries).toEqual([
    ["e1", "stdout", "a\uFEFFb"],
    ["e1", "stderr", "c"],
    ["e2", "stderr", "d"],
  ]);
  write(one, "stdout", "later");
  expect(signals()).toBe(2);
});

it("reads on the host's clock, and at once when the memory is full", () => {
  vi.useFakeTimers();

  try {
    const { entries, reader, write } = pair();

    write(execution("e1"), "stdout", "a");
    reader.signal();
    vi.advanceTimersByTime(Console.interval - 1);
    expect(entries).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(entries).toEqual([["e1", "stdout", "a"]]);

    write(execution("e1"), "stdout", "b");
    reader.signal();
    reader.signal();
    expect(entries).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});

it("stops sending an execution's text once it passed the limit", () => {
  const { entries, reader, write, readWhenAsked } = pair();
  const loud = execution("loud");

  readWhenAsked();
  for (let line = 0; line < 300_000; line++) {
    write(loud, "stdout", "😀 tick\n");
  }
  write(loud, "stderr", "dropped");
  write(execution("quiet"), "stdout", "kept");
  reader.drain();

  const text = entries
    .flatMap(([id, , part]) => (id === "loud" ? [part] : []))
    .join("");
  const bytes = Buffer.byteLength(text);

  expect(bytes).toBeGreaterThan(Console.limit);
  expect(bytes).toBeLessThan(Console.limit + 8);
  expect(text.isWellFormed()).toBe(true);
  expect(entries.at(-1)).toEqual(["quiet", "stdout", "kept"]);
  // About one entry per 16 KiB, whatever the number of writes.
  expect(entries.length).toBeLessThan((3 * Console.limit) / Console.batch);
});

it("cuts one huge write close to the limit", () => {
  const { entries, write, reader, readWhenAsked } = pair();

  readWhenAsked();
  write(execution("e1"), "stdout", "😀".repeat(Console.limit));
  reader.drain();
  const text = entries.map(([, , part]) => part).join("");

  expect(text.isWellFormed()).toBe(true);
  expect(Buffer.byteLength(text)).toBeGreaterThan(Console.limit);
});

it("stops sending an execution that writes to both streams in turn", () => {
  const { entries, reader, write, readWhenAsked } = pair();
  const loud = execution("loud");

  readWhenAsked();
  for (let line = 0; line < 2 * Console.maxEntries; line++) {
    write(loud, "stdout", "o");
    write(loud, "stderr", "e");
  }
  write(execution("quiet"), "stdout", "kept");
  reader.drain();

  // One entry past the bound tells the host that there was more.
  expect(entries).toHaveLength(Console.maxEntries + 2);
  expect(entries.at(-1)).toEqual(["quiet", "stdout", "kept"]);
});

it("counts the entries another execution's writes split", () => {
  const { entries, reader, write, readWhenAsked } = pair();
  const executions = [execution("e1"), execution("e2")];

  readWhenAsked();
  for (let line = 0; line < 2 * Console.maxEntries; line++) {
    for (const one of executions) {
      write(one, "stdout", "x");
    }
  }
  reader.drain();
  for (const { executionId } of executions) {
    // The one that goes on alone joins what it writes from then on.
    expect(entries.filter(([id]) => id === executionId)).toHaveLength(
      Console.maxEntries + 1,
    );
  }
});

const Writes = Schema.Array(
  Schema.Struct({
    id: Schema.Literals(["e1", "e2"]),
    stream: Schema.Literals(["stdout", "stderr"]),
    text: Schema.String,
    /** Repeats the text, so frames wrap around the end of the memory. */
    times: Schema.Literals([1, 40, 900]),
    drain: Schema.Boolean,
  }),
);

it.prop("delivers every write whole and in order", [Writes], ([writes]) => {
  const { entries, reader, write, readWhenAsked } = pair();
  const executions = { e1: execution("e1"), e2: execution("e2") };
  const sent: Array<Entry> = [];

  readWhenAsked();
  for (const { id, stream, text, times, drain } of writes) {
    // Text travels as UTF-8, which has no lone surrogates.
    const whole = text.toWellFormed().repeat(times);

    write(executions[id], stream, whole);
    if (whole !== "") {
      sent.push([id, stream, whole]);
    }
    if (drain) {
      reader.drain();
    }
  }
  reader.drain();
  expect(joined(entries)).toEqual(joined(sent));
});

it("reports memory no writer wrote once, and nothing after it", () => {
  const { broken, entries, reader, shared, write } = pair();

  write(execution("e1"), "stdout", "a");
  new Int32Array(shared)[3] = -1;
  reader.drain();
  reader.drain();
  expect(broken).toHaveLength(1);
  expect(entries).toEqual([]);
});

it("joins a process's writes until 16 KiB, a pause, or another source", () => {
  vi.useFakeTimers();

  try {
    const entries: Array<Entry> = [];
    const merge = Console.merge((...entry) => {
      entries.push(entry);
    });

    const one = execution("e1");

    merge.write(one, "stdout", "a");
    merge.write(one, "stdout", "b");
    merge.write(one, "stdout", "");
    vi.advanceTimersByTime(Console.interval);
    expect(entries).toEqual([["e1", "stdout", "ab"]]);

    merge.write(one, "stdout", "c");
    merge.write(one, "stderr", "d");
    expect(entries.at(-1)).toEqual(["e1", "stdout", "c"]);
    merge.flush();
    expect(entries.at(-1)).toEqual(["e1", "stderr", "d"]);

    merge.write(one, "stdout", "x".repeat(Console.batch));
    expect(entries).toHaveLength(4);

    for (let line = 0; line < Console.maxEntries; line++) {
      merge.write(one, "stdout", "o");
      merge.write(one, "stderr", "e");
    }
    merge.flush();
    expect(entries).toHaveLength(Console.maxEntries + 1);
  } finally {
    vi.useRealTimers();
  }
});
