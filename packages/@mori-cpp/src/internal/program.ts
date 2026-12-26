/**
 * The worker thread that holds one runtime's C++ program and its memory.
 *
 * All values of a program live in one block of memory, which stays when the program is
 * compiled again: the new build keeps every variable, constant and function number in its
 * place. A cell that runs again first destroys what it made, with the code that made it.
 *
 * Before a cell runs, the worker copies the memory. When the cell throws, traps or is
 * stopped, the copy comes back, so a cell ran to its end or not at all. The copy lies in
 * shared memory, so a loop that never ends costs only the thread: the supervisor ends it,
 * and the next worker continues from the copy.
 *
 * A trial leaves that copy alone and makes another one of what it did. The supervisor
 * continues from the other one once the trial is kept, and otherwise everything goes back
 * to the first.
 *
 * @module
 */
import * as NodeWorker from "node:worker_threads";
import * as Console from "@mori/core/Console";
import * as Search from "@mori/core/Search";
import * as Messages from "@mori/core/WorkerMessages";
import type { Solved } from "@mori/core/Cells";
import * as Table from "@mori/core/Table";
import * as Quantity from "@mori/protocol/Quantity";
import type * as Results from "@mori/protocol/Results";
import { Data, Predicate, Result, Schema } from "effect";
import * as Builds from "./messages.ts";
import { Question, Task } from "./messages.ts";
import * as Display from "./display.ts";
import * as Values from "./values.ts";
import * as Wasi from "./wasi.ts";

const page = 65_536;
const port = NodeWorker.parentPort;
const shared = Schema.decodeUnknownSync(Messages.WorkerData)(NodeWorker.workerData);
/** The interrupt counter, then the last cancelled run. */
const signals = new Int32Array(shared.signals);
const post = (reply: Messages.Reply) => Messages.send(port, reply);
const append = Console.writer(shared.console, () => post({ kind: "console" }));

/** A cell that ran, with the version of the code whose values it left. */
interface Live {
  readonly version: string;
}

/** What the next worker needs to continue. */
const State = Schema.Struct({
  memory: Schema.instanceOf(SharedArrayBuffer),
  /** The bytes of memory there are, and the ones in use below the heap. */
  size: Schema.instanceOf(SharedArrayBuffer),
  build: Schema.NullOr(Builds.Build),
  serial: Schema.Number,
  versions: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  live: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  revisions: Schema.Array(
    Schema.Tuple([
      Schema.String,
      Schema.Struct({ executionId: Schema.String, update: Schema.Number }),
    ]),
  ),
});

/** The functions every program exports. */
interface Program {
  readonly call: (number: bigint) => number;
  readonly read: (number: bigint, limit: bigint) => number;
  readonly flush: () => void;
  readonly write: (number: bigint) => number;
  readonly _initialize: () => void;
}

/** The program did something that C++ leaves undefined, at a place the compiler knows. */
class Fault extends Data.TaggedError("Fault")<{
  readonly message: string;
  readonly cell: string | null;
  readonly line: number | null;
}> {}

const decoder = new TextDecoder();

let build: Builds.Build | null = null;
let versions = new Map<string, string>();
let serial = 0;
let memory = new WebAssembly.Memory({ initial: 0 });
let program: Program | null = null;
let live = new Map<string, Live>();
/** Cells whose names the runtime took back. Their values go when the next cell runs. */
let forgotten = new Set<string>();
let revisions = new Map<string, { executionId: string; update: number }>();
/** What the running cell reported: the things it showed, and what it threw. */
interface Report {
  shown: Array<Display.Item>;
  thrown: { readonly type: string; readonly what: string } | null;
  value: Values.Value | null;
}

const said: Report = { shown: [], thrown: null, value: null };
/** What the cell that just ran threw. The program fills it in while it runs. */
const lastThrown = () => said.thrown;

/** The execution that runs, which its output belongs to. */
interface Context extends Console.Execution {
  readonly run: number;
  readonly epoch: number;
}

let current: Context | null = null;
const cancelled = new Set<number>();
const halted = ({ run, epoch }: Pick<Context, "run" | "epoch">) =>
  Atomics.load(signals, 0) !== epoch ||
  Atomics.load(signals, 1) === run ||
  cancelled.has(run);

/** Thrown through a program that prints after it was asked to stop. */
class Stopped extends Data.TaggedError("Stopped") {}

/** Thrown through a program whose result would differ from run to run. */
class Varies extends Data.TaggedError("Varies")<{ readonly what: string }> {}

/** When the solve in progress has to be done, by the clock of `performance`, or null. */
let deadline: number | null = null;

/** A copy of a piece of the program's memory. */
const taken = (at: number, size: number) =>
  new Uint8Array(memory.buffer).slice(at >>> 0, (at >>> 0) + (size >>> 0));

const text = (at: number, size: number) =>
  decoder.decode(
    new Uint8Array(memory.buffer).slice(at >>> 0, (at >>> 0) + (size >>> 0)),
  );

/** Ends the program where it stands once it was asked to stop, or a solve took too long. */
function pause(context: Context) {
  if (halted(context)) {
    throw new Stopped();
  }
  if (deadline !== null && performance.now() > deadline) {
    throw new Search.Spent();
  }
}

/** Splits output into text without cutting a character that two writes share. */
const streams = { 1: new TextDecoder(), 2: new TextDecoder() };

const wasi = Wasi.make(
  {
    args: ["notebook"],
    files: new Map(),
    write: (stream, bytes) => {
      if (current === null) {
        return;
      }
      pause(current);
      if (deadline !== null) {
        return;
      }
      const written = streams[stream].decode(bytes, { stream: true });

      if (written !== "") {
        append(current, stream === 2 ? "stderr" : "stdout", written);
      }
    },
    varies: (what) => {
      if (deadline !== null) {
        throw new Varies({ what });
      }
    },
  },
  () => memory,
);

/** The bytes the program asks the host for: where its sliders stand, or a value to take. */
let offered: Uint8Array = new Uint8Array();
let answers: ReadonlyMap<string, Uint8Array> = new Map();

/** The functions of `Math` that the program calls, which are native code. */
const mathematics = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  exp: Math.exp,
  expm1: Math.expm1,
  log: Math.log,
  log2: Math.log2,
  log10: Math.log10,
  log1p: Math.log1p,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  cbrt: Math.cbrt,
  pow: Math.pow,
  atan2: Math.atan2,
  hypot: Math.hypot,
};

const host = {
  ...mathematics,
  /** A loop asks whether it may go on. Bun cannot end a thread that WebAssembly keeps. */
  poll: () => {
    if (current !== null) {
      pause(current);
    }
  },
  size: (at: number, size: number) => {
    if (size > 0) {
      offered = answers.get(text(at, size)) ?? new Uint8Array();
    }

    return offered.length;
  },
  fetch: (into: number) => {
    new Uint8Array(memory.buffer).set(offered, into >>> 0);
  },
  shown: (at: number, size: number) =>
    said.shown.push(Display.read(taken(at, size))) - 1,
  note: (item: number, at: number, size: number) => {
    Display.note(said.shown[item], taken(at, size));
  },
  value: (at: number, size: number) => {
    said.value = Values.read(taken(at, size));
  },
  failed: (typeAt: number, typeSize: number, at: number, size: number) => {
    // The library adds what the error's number means, which says less.
    const what = text(at, size).replace(/^(A notebook has one thread.*): .*$/, "$1");

    said.thrown = { type: text(typeAt, typeSize), what };
  },
  fault: (at: number, size: number) => {
    const {
      cell = null,
      line,
      what = "",
    } = /^(?<cell>.*):(?<line>\d+):\d+: runtime error: (?<what>[\s\S]*)$/.exec(
      text(at, size),
    )?.groups ?? {};

    throw new Fault({
      message: Values.fault(what),
      cell,
      line: line === undefined ? null : Number(line),
    });
  },
  no_function: (number: number) => {
    throw new Fault({
      message:
        number === 0
          ? "The cell called a null function pointer"
          : "The cell called a function that no longer exists, because the cell that defined it has changed",
      cell: null,
      line: null,
    });
  },
};

function instantiate({ module: bytes }: Builds.Build): Program {
  const module = new WebAssembly.Module(bytes.slice());
  const { exports } = new WebAssembly.Instance(
    module,
    Wasi.link(module, { mori: { ...host, memory }, wasi_snapshot_preview1: wasi }),
  );

  // SAFETY: the compiler exports these two from every notebook. `scripts/cpp.ts` builds
  // one before it accepts a compiler.
  // @ts-expect-error WebAssembly's types know nothing of a module's exports.
  const started: Program = exports;

  started._initialize();

  return started;
}

/** Writes the first bytes of a range of memory. */
function write(from: Builds.Build, [at, size, data]: Builds.Facts["fresh"][number]) {
  const target = new Uint8Array(memory.buffer, at, size);

  if (data < 0) {
    target.fill(0);
  } else {
    target.set(from.image.subarray(data, data + size));
  }
}

/** Puts the variables of a cell back to how they start. */
function clear(from: Builds.Build, id: string) {
  for (const range of from.facts.variables) {
    if (from.facts.cells[range[3]]?.id === id) {
      write(from, range);
    }
  }
}

/** A copy of the memory, with its pages and the bytes in use below the heap. */
interface Copy {
  readonly memory: SharedArrayBuffer;
  readonly size: SharedArrayBuffer;
}

const empty = (): Copy => ({
  memory: new SharedArrayBuffer(0),
  size: new SharedArrayBuffer(8),
});

/** The copy of the memory from before the execution, and the lock the supervisor shares. */
const lock = new Int32Array(new SharedArrayBuffer(4));
let copy = empty();
/** The memory for the copy of a trial. */
let spare = empty();
/** Everything as it was before the trial that runs or waits to be kept, or null. */
let before: {
  readonly build: Builds.Build | null;
  readonly serial: number;
  readonly versions: typeof versions;
  readonly live: typeof live;
  readonly forgotten: typeof forgotten;
  readonly revisions: typeof revisions;
  readonly copy: Copy;
} | null = null;
/** How many requests that nobody waits for this worker has received. */
let seen = 0;
/** Whether the copy lacks something the program or this worker did since. */
let outdated = true;

/**
 * Copies the memory that a program can use, and leaves out its stack, which is empty now.
 *
 * A worker that is ended is followed by one that starts from the copy, so it has to be up
 * to date before anything that can fail or take long, also a read.
 */
function save() {
  if (!outdated) {
    return;
  }
  if (build !== null) {
    const { end, heap } = build.facts;
    const all = new Uint8Array(memory.buffer);
    const base = Math.min(stack, end);
    const needed = end - base + (all.length - heap);

    if (copy.memory.byteLength < needed) {
      copy = {
        ...copy,
        memory: new SharedArrayBuffer(Math.ceil((needed * 1.5) / page) * page),
      };
    }
    const target = new Uint8Array(copy.memory);
    const size = new Int32Array(copy.size);

    Messages.save(lock, () => {
      target.set(all.subarray(base, end));
      target.set(all.subarray(heap), end - base);
      size[0] = all.length / page;
      size[1] = end;
    });
  }
  outdated = false;
  if (before === null) {
    tell({});
  }
}

/** Tells the supervisor what another worker can continue from. */
const tell = (trial: { readonly trial?: true }) => {
  post({
    kind: "saved",
    state: {
      memory: copy.memory,
      size: copy.size,
      build,
      serial,
      versions: [...versions],
      live: [...live].map(([id, { version }]) => [id, version] as const),
      revisions: [...revisions],
    } satisfies typeof State.Type,
    lock: lock.buffer,
    seen,
    ...trial,
  });
};

/** Where the stack ends and the variables begin. */
const stack = 8 * 1024 * 1024 + page;

/** Brings the copy back. A cell that made the memory grow gives the rest back too. */
function restore(from: Copy) {
  const [pages = 0, end = 0] = new Int32Array(from.size);

  if (build === null) {
    memory = new WebAssembly.Memory({ initial: 0 });
    program = null;

    return;
  }
  const { heap } = build.facts;

  if (memory.buffer.byteLength !== pages * page) {
    memory = new WebAssembly.Memory({ initial: pages });
  }
  const all = new Uint8Array(memory.buffer);
  const saved = new Uint8Array(from.memory);

  all.set(saved.subarray(0, end - stack), stack);
  all.set(saved.subarray(end - stack, end - stack + all.length - heap), heap);
  // A trap leaves the instance's own state behind, such as how far its stack went.
  program = instantiate(build);
}

/** Keeps everything aside for a trial, which works with a copy of its own. */
function begin() {
  save();
  before = {
    build,
    serial,
    versions,
    live: new Map(live),
    forgotten: new Set(forgotten),
    revisions: new Map(revisions),
    copy,
  };
  copy = spare;
  outdated = true;
}

/** Makes what the trial did count. The supervisor already continues from its copy. */
function keep() {
  if (before !== null) {
    spare = before.copy;
    before = null;
  }
}

/** Puts everything back to how it was before the trial. */
function undo() {
  if (before !== null) {
    spare = copy;
    ({ build, serial, versions, live, forgotten, revisions, copy } = before);
    before = null;
    restore(copy);
    outdated = false;
  }
}

/** Destroys what cells made, the newest first, with the code that made it. */
function drop(ids: ReadonlySet<string>) {
  if (build === null) {
    return;
  }
  for (const id of [...live.keys()].reverse()) {
    if (!ids.has(id)) {
      continue;
    }
    const made = build.facts.cells.find((cell) => cell.id === id);

    if (made === undefined) {
      live.delete(id);
      continue;
    }
    save();
    outdated = true;
    live.delete(id);
    try {
      program?.call(BigInt(made.drop));
    } catch (error) {
      // A destructor that fails is not called again. What it left behind stays in the heap.
      restore(copy);
      if (Predicate.isTagged(error, "Stopped")) {
        throw error;
      }
    }
    clear(build, id);
  }
}

/** Takes over a build: what is new gets its first bytes, and everything else stays. */
function adopt({
  build: next,
  serial: number,
  versions: nextVersions,
  missed,
}: typeof Builds.Program.Type) {
  const { fresh, heap } = next.facts;

  outdated = true;
  if (build === null) {
    memory = new WebAssembly.Memory({ initial: heap / page });
  }
  for (const earlier of missed) {
    if (earlier.serial > serial) {
      for (const range of earlier.build.facts.fresh) {
        write(earlier.build, range);
      }
    }
  }
  build = next;
  serial = number;
  versions = new Map(nextVersions);
  for (const range of fresh) {
    write(next, range);
  }
  program = instantiate(next);
}

const isFault = Schema.is(Schema.instanceOf(Fault));
const isExit = Schema.is(Schema.instanceOf(Wasi.Exit));

/** What the engine's own errors mean, by a pattern each JavaScript engine's text matches. */
const causes = [
  [
    /stack|recursion/i,
    "Stack overflow",
    "The cell called functions too deeply, as endless recursion does",
  ],
  [
    /out of bounds|out-of-bounds/i,
    "Invalid memory access",
    "The cell read or wrote memory that the program does not have",
  ],
  [
    /divi(?:de|sion) by zero/i,
    "Division by zero",
    "The cell divided a whole number by zero",
  ],
  [/unreachable/i, "Aborted", "The cell ended the program, as abort() does"],
] as const;

/** What the runtime's own exit code for a failed allocation is. */
const outOfMemory = 134;

/** What a program that ended by itself did, in words for the person who wrote it. */
function explain(error: unknown) {
  const message = Predicate.isError(error) ? error.message : String(error);

  if (isFault(error)) {
    return { name: "Runtime error", message };
  }
  if (isExit(error)) {
    return error.code === outOfMemory
      ? {
          name: "Out of memory",
          message: "The cell needs more memory than the 2 GiB a program can have",
        }
      : { name: "Exit", message };
  }
  const [, name = "Error", meaning = message] =
    causes.find(([pattern]) => pattern.test(message)) ?? [];

  return { name, message: meaning };
}

const failed = (
  name: string,
  message: string,
  line: number | null = null,
): Messages.Result => ({
  status: "failed",
  name,
  message,
  traceback: `${name}: ${message}`,
  line,
});

/** The most elements of a list that a preview needs. */
const glance = 50;

/**
 * Reads the variable `name`, or gives null when no cell that ran defines it.
 *
 * Reading runs code of the program, which can fail or never end like any other.
 */
function variable(name: string, limit: number): Values.Value | null {
  const found = build?.facts.definitions.find((item) => item.name === name);
  const owner = found && build?.facts.cells[found.cell]?.id;

  if (found?.read === undefined || owner === undefined || !live.has(owner)) {
    return null;
  }
  save();
  said.value = null;
  try {
    program?.read(BigInt(found.read), BigInt(limit));
  } catch (error) {
    restore(copy);
    if (Predicate.isTagged(error, "Stopped")) {
      throw error;
    }

    return { kind: "refused", what: "unreadable", reason: explain(error).message };
  }

  return said.value;
}

/** Puts `bytes` into the variable `name`, which its cell declared for that. */
function fill(name: string, bytes: Uint8Array): void {
  const found = build?.facts.definitions.find((item) => item.name === name);

  if (found?.write === undefined) {
    throw new Error(`The program has no variable ${name} that takes a value`);
  }
  outdated = true;
  offered = bytes;
  if (program?.write(BigInt(found.write)) !== 0) {
    throw new Error(`The value of ${name} did not fit into the program`);
  }
}

const decodeTask = Schema.decodeUnknownSync(Schema.fromJsonString(Task));
const decodeQuestion = Schema.decodeUnknownSync(Schema.fromJsonString(Question));
const decodeProgram = Schema.decodeUnknownSync(Builds.Program);

/** Runs a cell so that nothing is left of it unless it succeeds and is then kept. */
function attempt(request: typeof Messages.Run.Type): Messages.Result {
  begin();
  const result = evaluate(request);

  if (result.status === "succeeded") {
    tell({ trial: true });
  } else {
    undo();
  }

  return result;
}

/** Runs one cell of the program that `request` brings, or of the one there is. */
function evaluate(request: typeof Messages.Run.Type): Messages.Result {
  const context: Context = {
    executionId: request.executionId,
    budget: new Console.Budget(),
    run: request.run,
    epoch: request.epoch,
  };

  if (halted(context)) {
    return { status: "cancelled" };
  }
  const task = decodeTask(request.source);
  const handed = request.payload === undefined ? null : decodeProgram(request.payload);
  const next = handed?.serial === serial ? null : handed;
  const nextVersions = next === null ? versions : new Map(next.versions);

  current = context;
  said.shown = [];
  said.thrown = null;
  try {
    drop(
      new Set([
        ...forgotten,
        ...task.drop,
        task.cell,
        ...[...live].flatMap(([id, { version }]) =>
          nextVersions.get(id) === version ? [] : [id],
        ),
      ]),
    );
    forgotten.clear();
    if (next !== null) {
      adopt(next);
    }
    const cell = build?.facts.cells.find(({ id }) => id === task.cell);
    const version = versions.get(task.cell);

    if (build === null || cell === undefined || version === undefined) {
      return failed("Error", "The program does not have this cell");
    }
    outdated = true;
    clear(build, task.cell);
    // A trial goes back further than to here.
    if (before === null) {
      save();
      outdated = true;
    }
    answers = new Map(
      task.lives.map(([label, , json]) => [label, Values.incoming(JSON.parse(json))]),
    );
    const status = program?.call(BigInt(cell.run));

    program?.flush();
    if (status === 0 && task.fill !== null && handed?.incoming !== undefined) {
      fill(task.fill, handed.incoming);
    }
    if (status !== 0) {
      if (before === null) {
        restore(copy);
        outdated = false;
      }

      const thrown = lastThrown();

      return thrown === null || thrown.type === ""
        ? failed("Exception", "The cell threw a value of a type that cannot be shown")
        : thrown.type.includes("__mori_exit")
          ? failed("Exit", thrown.what)
          : failed(Values.className(thrown.type), thrown.what);
    }
    live.set(task.cell, { version });
    for (const name of request.outputs) {
      revisions.set(name, { executionId: request.executionId, update: 0 });
    }
    const shownNow = Display.output(said.shown);
    const variables = request.outputs.flatMap((name) => {
      const definition = build?.facts.definitions.find((item) => item.name === name);

      // A type, a template or a macro has a name but no value.
      if (definition?.type === undefined) {
        return [{ name, type: definition?.kind ?? "macro", preview: "" }];
      }
      const read = variable(name, glance);

      return read === null
        ? []
        : [
            {
              name,
              type: Values.typeName(definition.type),
              preview: Values.describe(read),
            },
          ];
    });

    save();

    return { status: "succeeded", ...shownNow, variables };
  } catch (error) {
    if (!Predicate.isTagged(error, "Stopped")) {
      try {
        program?.flush();
      } catch {
        // A program that broke its own output has nothing more to say.
      }
    }
    if (before === null) {
      restore(copy);
      live.delete(task.cell);
      outdated = true;
    }
    if (Predicate.isTagged(error, "Stopped")) {
      return { status: "cancelled" };
    }
    const { name, message } = explain(error);
    // A function of another cell can fail here, and its line means nothing in this one.
    const here = isFault(error) && error.cell === task.cell ? error.line : null;

    return failed(name, message, here);
  } finally {
    current = null;
  }
}

const refused = (message: string) => failed("TransferError", message);

/** Every element of a list, for a value that leaves the program. */
const everything = 100_000_000;

function serialized(name: string): Result.Result<unknown, string> {
  const read = variable(name, everything);

  return read === null
    ? Result.fail(`${name} is not bound in cpp`)
    : Values.portable(read);
}

function exported(request: typeof Messages.Export.Type): Messages.Result {
  if (halted(request)) {
    return { status: "cancelled" };
  }
  current = { ...request, budget: new Console.Budget() };
  try {
    const portable = serialized(request.name);

    if (Result.isFailure(portable)) {
      return refused(portable.failure);
    }
    const encoded = Table.encode(portable.success, request.limit);

    return Result.isSuccess(encoded)
      ? { status: "succeeded", output: null, variables: [], ...encoded.success }
      : refused(encoded.failure);
  } catch (error) {
    if (Predicate.isTagged(error, "Stopped")) {
      return { status: "cancelled" };
    }
    throw error;
  } finally {
    current = null;
  }
}

/**
 * The number at a place among what the cell that ran last showed, with its text.
 *
 * A number that the program gave counts itself. Of a text only what it reads is known.
 */
function numberAt(place: Results.Place | null) {
  const { part, series, point } = place ?? {};
  const parts = Display.visible(said.shown);
  const shown =
    part === undefined ? parts.find(({ kind }) => kind === "stat") : parts[part];

  if (shown?.kind === "stat") {
    const value = shown.number ?? Quantity.read(shown.text)?.value;

    return value === undefined ? null : { value, text: shown.text };
  }
  const value =
    shown?.kind === "plot" && series !== undefined && point !== undefined
      ? Display.numberOf(shown, series, point)
      : null;

  return value === null
    ? null
    : {
        value,
        text: value.toLocaleString("en-US", { maximumSignificantDigits: 6 }),
      };
}

const answer = (json: Solved): Messages.Result => ({
  status: "succeeded",
  output: null,
  variables: [],
  json: JSON.stringify(json),
});

/**
 * Finds the value of an input that makes a cell show a number, and leaves the program as
 * it was.
 *
 * Every probe runs the cells between the two in place, as moving a slider does. The memory
 * goes back once at the end, and after a probe that failed. The answer is then checked on
 * the untouched memory, so a cell that gives something else each time is found out.
 */
function solve(request: typeof Messages.Solve.Type): Messages.Result {
  if (halted(request)) {
    return { status: "cancelled" };
  }
  const { cells, place, target, within, patience, input } = decodeQuestion(
    request.source,
  );
  const known = build?.facts.cells ?? [];
  const slice = cells.map(({ cell: id, lives }) => ({
    id,
    lives,
    made: known.find((cell) => cell.id === id),
  }));
  const holder = build?.facts.definitions.find(({ name }) => name === input.name);

  if (
    build === null ||
    holder === undefined ||
    slice.some(({ id, made }) => made === undefined || !live.has(id))
  ) {
    return answer({ kind: "refused", reason: "outdated" });
  }
  const from = build;
  const inSlice = slice.some(({ id }) => id === known[holder.cell]?.id);
  let failure: string | null = null;
  /**
   * How far from the target a result may be and still be the target. It comes from the
   * last digits of floating-point numbers alone, never from the digits of a text: `1` is
   * not 0.5, however few digits it has.
   */
  let exact = Math.abs(target) * 1e-12;

  /** Shows what the cells show for `value`, or answers false when one of them fails. */
  const run = (value: number) => {
    const bytes = Values.incoming(value);

    if (!inSlice) {
      fill(input.name, bytes);
    }
    for (const { made } of [...slice].reverse()) {
      program?.call(BigInt(made?.drop ?? 0));
    }
    for (const { id, lives, made } of slice) {
      clear(from, id);
      said.shown = [];
      said.thrown = null;
      answers = new Map(
        lives.map(([label, name, json]) => [
          label,
          name === input.name ? bytes : Values.incoming(JSON.parse(json)),
        ]),
      );
      if (program?.call(BigInt(made?.run ?? 0)) !== 0) {
        failure = lastThrown()?.what ?? "";

        return false;
      }
    }

    return true;
  };
  const evaluate = (value: number) => {
    // A short cell has no loop that would look at the time.
    pause(context);
    try {
      if (run(value)) {
        const read = numberAt(place);

        return read && { result: read.value, within: within ?? exact };
      }
    } catch (error) {
      if (
        Predicate.isTagged(error, "Spent") ||
        Predicate.isTagged(error, "Stopped") ||
        Predicate.isTagged(error, "Varies")
      ) {
        throw error;
      }
      failure = explain(error).message;
    }
    restore(copy);

    return null;
  };

  save();
  const context: Context = { ...request, budget: new Console.Budget() };

  current = context;
  deadline = performance.now() + patience;
  try {
    const now = evaluate(input.value);

    // Beside zero, what the result is made of says how fine it can be.
    exact ||= Math.abs(now?.result ?? 0) * 1e-12;
    if (now === null) {
      return answer(
        failure === null
          ? { kind: "refused", reason: "no-number" }
          : { kind: "refused", reason: "fails", detail: failure },
      );
    }
    const found = Search.search({
      evaluate,
      range: input,
      from: input.value,
      target,
      rough: within !== null,
    });

    if (found.kind === "none") {
      return answer({ kind: "refused", reason: "too-long" });
    }
    if (found.kind === "unrelated") {
      return answer(found);
    }
    restore(copy);
    deadline = performance.now() + patience;

    return answer(
      evaluate(found.input)?.result === found.result
        ? { ...found, text: numberAt(place)?.text ?? "" }
        : { kind: "refused", reason: "varies" },
    );
  } catch (error) {
    if (Predicate.isTagged(error, "Stopped")) {
      return { status: "cancelled" };
    }
    if (Predicate.isTagged(error, "Spent")) {
      return answer({ kind: "refused", reason: "too-long" });
    }
    if (Predicate.isTagged(error, "Varies")) {
      return answer({ kind: "refused", reason: "varies" });
    }
    throw error;
  } finally {
    deadline = null;
    current = null;
    said.shown = [];
    restore(copy);
  }
}

function sample(
  request: Extract<Messages.Request, { kind: "read" }>,
): (typeof Messages.Sample.Type)["result"] {
  const revision = revisions.get(request.name);

  if (
    revision?.executionId !== request.executionId ||
    revision.update !== request.update
  ) {
    return null;
  }
  try {
    const portable = serialized(request.name);

    return Result.isFailure(portable)
      ? { error: portable.failure }
      : Table.sample(portable.success, request.accept);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

if (shared.saved !== null) {
  const saved = Schema.decodeUnknownSync(State)(shared.saved.state);

  ({ build, serial } = saved);
  versions = new Map(saved.versions);
  for (const [id, version] of saved.live) {
    live.set(id, { version });
  }
  for (const [name, revision] of saved.revisions) {
    revisions.set(name, revision);
  }
  restore(saved);
}

const decodeRequest = Schema.decodeUnknownSync(Messages.Request);

port?.on("message", (message: unknown) => {
  const request = decodeRequest(message);
  const done = (result: Messages.Result) =>
    post({
      kind: "done",
      executionId:
        "executionId" in request && request.kind !== "read" ? request.executionId : "",
      result,
      updated: [],
    });

  switch (request.kind) {
    case "interrupt":
      break;
    case "cancel":
      cancelled.add(request.run);
      break;
    case "read":
      post({ kind: "sample", id: request.id, result: sample(request) });
      break;
    case "forget":
      seen += 1;
      for (const name of request.names) {
        const found = build?.facts.definitions.find((item) => item.name === name);
        const owner = found && build?.facts.cells[found.cell]?.id;

        revisions.delete(name);
        outdated = true;
        if (owner !== undefined) {
          forgotten.add(owner);
        }
      }
      break;
    case "keep":
      keep();
      break;
    case "undo":
      undo();
      break;
    case "run":
      done(request.trial === true ? attempt(request) : evaluate(request));
      break;
    case "export":
      done(exported(request));
      break;
    case "solve":
      done(solve(request));
      break;
    case "assign": {
      seen += 1;
      outdated = true;
      const revision = revisions.get(request.name);

      if (revision !== undefined) {
        fill(request.name, Values.incoming(JSON.parse(request.text)));
        revisions.set(request.name, { ...revision, update: revision.update + 1 });
      }
      break;
    }
    // The session turns a load into the run of a cell that declares the value.
    case "load":
      done(failed("Error", "The program does not load values by themselves"));
      break;
  }
});

post({ kind: "ready", version: "C++23" });
