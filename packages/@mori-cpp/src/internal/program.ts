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
 * @module
 */
import * as NodeWorker from "node:worker_threads";
import * as Console from "@mori/core/Console";
import * as Messages from "@mori/core/WorkerMessages";
import * as Table from "@mori/core/Table";
import { present as presentTable } from "@mori/relations/Html";
import { Result, Schema } from "effect";
import * as Builds from "./messages.ts";
import { Task } from "./messages.ts";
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
  build: Builds.Build,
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
class Failure extends Error {
  readonly cell: string | null;
  readonly line: number | null;

  constructor(message: string, cell: string | null = null, line: number | null = null) {
    super(message);
    this.cell = cell;
    this.line = line;
  }
}

const decoder = new TextDecoder();

let build: Builds.Build | null = null;
let versions = new Map<string, string>();
let serial = 0;
let memory = new WebAssembly.Memory({ initial: 0 });
let program: Program | null = null;
const live = new Map<string, Live>();
/** Cells whose names the runtime took back. Their values go when the next cell runs. */
const forgotten = new Set<string>();
const revisions = new Map<string, { executionId: string; update: number }>();
/** What the running cell reported: the value it showed, or what it threw. */
let shown: Values.Value | null = null;
let value: Values.Value | null = null;
let thrown: { readonly type: string; readonly what: string } | null = null;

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
class Stopped extends Error {}

const text = (at: number, size: number) =>
  decoder.decode(
    new Uint8Array(memory.buffer).slice(at >>> 0, (at >>> 0) + (size >>> 0)),
  );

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
      if (halted(current)) {
        throw new Stopped();
      }
      const written = streams[stream].decode(bytes, { stream: true });

      if (written !== "") {
        append(current, stream === 2 ? "stderr" : "stdout", written);
      }
    },
  },
  () => memory,
);

/** The bytes the program asks the host for: where its sliders stand, or a value to take. */
let offered: Uint8Array = new Uint8Array();
let answers: ReadonlyMap<string, Uint8Array> = new Map();

const host = {
  size: (at: number, size: number) => {
    if (size > 0) {
      offered = answers.get(text(at, size)) ?? new Uint8Array();
    }

    return offered.length;
  },
  fetch: (into: number) => {
    new Uint8Array(memory.buffer).set(offered, into >>> 0);
  },
  shown: (at: number, size: number) => {
    shown = Values.read(
      new Uint8Array(memory.buffer).slice(at >>> 0, (at >>> 0) + size),
    );
  },
  value: (at: number, size: number) => {
    value = Values.read(
      new Uint8Array(memory.buffer).slice(at >>> 0, (at >>> 0) + size),
    );
  },
  failed: (typeAt: number, typeSize: number, at: number, size: number) => {
    thrown = { type: text(typeAt, typeSize), what: text(at, size) };
  },
  fault: (at: number, size: number) => {
    const {
      cell = null,
      line,
      what = "",
    } = /^(?<cell>.*):(?<line>\d+):\d+: runtime error: (?<what>[\s\S]*)$/.exec(
      text(at, size),
    )?.groups ?? {};

    throw new Failure(
      Values.fault(what),
      cell,
      line === undefined ? null : Number(line),
    );
  },
  no_function: (number: number) => {
    throw new Failure(
      number === 0
        ? "The cell called a null function pointer"
        : "The cell called a function that no longer exists, because the cell that defined it has changed",
    );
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

/** The copy of the memory from before the execution, and the lock the supervisor shares. */
const lock = new Int32Array(new SharedArrayBuffer(4));
const size = new Int32Array(new SharedArrayBuffer(8));
let copy = new SharedArrayBuffer(0);

/** Copies the memory that a program can use, and leaves out its stack, which is empty now. */
function save() {
  if (build === null) {
    return;
  }
  const { end, heap } = build.facts;
  const all = new Uint8Array(memory.buffer);
  const base = Math.min(stack, end);
  const needed = end - base + (all.length - heap);
  const grew = copy.byteLength < needed;

  if (grew) {
    copy = new SharedArrayBuffer(Math.ceil((needed * 1.5) / page) * page);
  }
  Messages.save(lock, () => {
    const into = new Uint8Array(copy);

    into.set(all.subarray(base, end));
    into.set(all.subarray(heap), end - base);
    size[0] = all.length / page;
    size[1] = end;
  });
  post({
    kind: "saved",
    state: {
      memory: copy,
      size: size.buffer,
      build,
      serial,
      versions: [...versions],
      live: [...live].map(([id, { version }]) => [id, version] as const),
      revisions: [...revisions],
    } satisfies typeof State.Type,
    lock: lock.buffer,
  });
}

/** Where the stack ends and the variables begin. */
const stack = 8 * 1024 * 1024 + page;

/** Brings the copy back. A cell that made the memory grow gives the rest back too. */
function restore(from: {
  readonly memory: SharedArrayBuffer;
  readonly size: Int32Array;
}) {
  const [pages = 0, end = 0] = from.size;

  if (build === null) {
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

    live.delete(id);
    if (made === undefined) {
      continue;
    }
    save();
    try {
      program?.call(BigInt(made.drop));
    } catch (error) {
      // A destructor that fails is not called again. What it left behind stays in the heap.
      restore({ memory: copy, size });
      if (error instanceof Stopped) {
        throw error;
      }
    }
    clear(build, id);
  }
}

/** Takes over a build: what is new gets its first bytes, and everything else stays. */
function adopt(next: Builds.Build, nextVersions: ReadonlyMap<string, string>) {
  const { fresh, heap } = next.facts;

  if (build === null) {
    memory = new WebAssembly.Memory({ initial: heap / page });
  }
  build = next;
  versions = new Map(nextVersions);
  for (const range of fresh) {
    write(next, range);
  }
  program = instantiate(next);
}

/** What a program that ended by itself did, in words for the person who wrote it. */
function explain(error: unknown): { readonly name: string; readonly message: string } {
  if (error instanceof Failure) {
    return { name: "Runtime error", message: error.message };
  }
  if (error instanceof Wasi.Exit && error.code === 134) {
    return {
      name: "Out of memory",
      message: "The cell needs more memory than the 2 GiB a program can have",
    };
  }
  if (error instanceof Wasi.Exit) {
    return { name: "Exit", message: error.message };
  }
  const message = error instanceof Error ? error.message : String(error);

  if (error instanceof RangeError || /stack|recursion/i.test(message)) {
    return {
      name: "Stack overflow",
      message: "The cell called functions too deeply, as endless recursion does",
    };
  }
  if (/out of bounds|out-of-bounds/i.test(message)) {
    return {
      name: "Invalid memory access",
      message: "The cell read or wrote memory that the program does not have",
    };
  }
  if (/divide by zero|division by zero/i.test(message)) {
    return {
      name: "Division by zero",
      message: "The cell divided a whole number by zero",
    };
  }
  if (/unreachable/i.test(message)) {
    return { name: "Aborted", message: "The cell ended the program, as abort() does" };
  }

  return { name: "Error", message };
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

/** Reads the variable `name`, or gives null when no cell that ran defines it. */
function variable(name: string, limit: number): Values.Value | null {
  const found = build?.facts.definitions.find((item) => item.name === name);
  const owner = found && build?.facts.cells[found.cell]?.id;

  if (found?.read === undefined || owner === undefined || !live.has(owner)) {
    return null;
  }
  value = null;
  try {
    program?.read(BigInt(found.read), BigInt(limit));
  } catch (error) {
    if (build !== null) {
      program = instantiate(build);
    }

    return { kind: "refused", what: "unreadable", reason: explain(error).message };
  }

  return value;
}

/** Puts `bytes` into the variable `name`, which its cell declared for that. */
function fill(name: string, bytes: Uint8Array): void {
  const found = build?.facts.definitions.find((item) => item.name === name);

  if (found?.write !== undefined) {
    offered = bytes;
    program?.write(BigInt(found.write));
  }
}

/** What a cell shows: a table that can be paged, or text. */
function present(from: Values.Value | null) {
  if (from === null) {
    return { output: null };
  }
  if (from.kind === "table") {
    return presentTable(Values.columns(from), from.rows);
  }

  return {
    output: { mimetype: "text/plain", data: Values.describe(from, 10_000) },
  };
}

const decodeTask = Schema.decodeUnknownSync(Schema.fromJsonString(Task));
const decodeProgram = Schema.decodeUnknownSync(Builds.Program);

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
  shown = null;
  thrown = null;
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
      adopt(next.build, nextVersions);
      ({ serial } = next);
    }
    const cell = build?.facts.cells.find(({ id }) => id === task.cell);
    const version = versions.get(task.cell);

    if (build === null || cell === undefined || version === undefined) {
      return failed("Error", "The program does not have this cell");
    }
    clear(build, task.cell);
    save();
    answers = new Map(
      task.lives.map(([label, , json]) => [label, Values.incoming(JSON.parse(json))]),
    );
    const status = program?.call(BigInt(cell.run));

    program?.flush();
    if (status === 0 && task.fill !== null && handed?.incoming !== undefined) {
      fill(task.fill, handed.incoming);
    }
    if (status !== 0) {
      restore({ memory: copy, size });

      return failed(
        thrown === null || thrown.type === ""
          ? "Exception"
          : Values.className(thrown.type),
        thrown === null || thrown.type === ""
          ? "The cell threw a value of a type that cannot be shown"
          : thrown.what,
      );
    }
    live.set(task.cell, { version });
    const shownNow = present(shown);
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

    for (const { name } of variables) {
      revisions.set(name, { executionId: request.executionId, update: 0 });
    }

    return { status: "succeeded", ...shownNow, variables };
  } catch (error) {
    if (!(error instanceof Stopped)) {
      try {
        program?.flush();
      } catch {
        // A program that broke its own output has nothing more to say.
      }
    }
    if (build !== null) {
      restore({ memory: copy, size });
    }
    if (error instanceof Stopped) {
      return { status: "cancelled" };
    }
    const { name, message } = explain(error);
    // A function of another cell can fail here, and its line means nothing in this one.
    const here =
      error instanceof Failure && error.cell === task.cell ? error.line : null;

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
  const portable = serialized(request.name);

  if (Result.isFailure(portable)) {
    return refused(portable.failure);
  }
  const encoded = Table.encode(portable.success, request.limit);

  return Result.isSuccess(encoded)
    ? { status: "succeeded", output: null, variables: [], ...encoded.success }
    : refused(encoded.failure);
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
  restore({ memory: saved.memory, size: new Int32Array(saved.size) });
}

const decodeRequest = Schema.decodeUnknownSync(Messages.Request);

port?.on("message", (message: unknown) => {
  const request = decodeRequest(message);
  const done = (result: Messages.Result) =>
    post({
      kind: "done",
      executionId:
        request.kind === "run" || request.kind === "load" || request.kind === "export"
          ? request.executionId
          : "",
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
      for (const name of request.names) {
        const found = build?.facts.definitions.find((item) => item.name === name);
        const owner = found && build?.facts.cells[found.cell]?.id;

        revisions.delete(name);
        if (owner !== undefined) {
          forgotten.add(owner);
        }
      }
      break;
    case "run":
      done(evaluate(request));
      break;
    case "export":
      done(exported(request));
      break;
    case "assign": {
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
