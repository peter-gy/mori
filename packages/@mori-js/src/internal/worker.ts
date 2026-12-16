/**
 * The worker thread that holds one runtime's namespace and evaluates its code.
 *
 * The runtime sends one execution at a time. Each execution runs in an async context
 * that names it, and background work it starts, such as timers and promises it does
 * not await, keeps that context. Console writes and uncaught errors belong to the
 * execution whose context they happen in, so a function a cell defines writes to the
 * console of the execution that calls it.
 *
 * Shared memory holds an interrupt counter and the last cancelled run. The checks
 * compiled into every loop and function compare them with the context's own
 * generation, even while synchronous code runs, so an interrupt stops every
 * execution started before it, including work it left running, and a cancellation
 * stops the work of one run. Later executions start at the new generation. An
 * interrupt also abandons an execution that is awaiting. Values a successful cell
 * execution returns are bound in the namespace by name.
 *
 * Every cell sees `md`, `html`, `svg`, `chart`, and `Arrow` as globals, and `print` and
 * `console` write to the console of the execution they run in. `chart.colors` holds
 * `@mori/design/Chart`'s light colors, and an `svg` template whose markup is an
 * `<svg>` element carries the theme's stylesheet, so a drawing in those colors follows
 * the reader's theme as `chart` helpers do.
 *
 * Import and export cells reach the namespace without running code: `load` binds a
 * fresh value decoded from the JSON text the runtime resolved, and `export` serializes
 * the value one name holds under `@mori/core`'s JSON contract in a single turn, so no
 * other execution can change it in between.
 *
 * @module
 */
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeConsole from "node:console";
import * as NodeCrypto from "node:crypto";
import * as NodeStream from "node:stream";
import * as NodeUtil from "node:util";
import * as NodeVm from "node:vm";
import * as NodeWorker from "node:worker_threads";
import * as Value from "@mori/core/Value";
import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import * as Arrow from "apache-arrow";
import { Predicate, Result, Schema } from "effect";
import { marked } from "marked";
import * as Chart from "@mori/design/Chart";
import * as Charts from "./charts.ts";
import * as Messages from "@mori/core/WorkerMessages";
import * as Render from "./render.ts";

const port = NodeWorker.parentPort;

const { flag } = Schema.decodeUnknownSync(
  Schema.Struct({ flag: Schema.instanceOf(SharedArrayBuffer) }),
)(NodeWorker.workerData);
/** The interrupt counter, then the last cancelled run. */
const signals = new Int32Array(flag);
const revisions = new Map<string, { executionId: string; update: number }>();
const namespace = new Map<string, unknown>();

const post = (reply: Messages.Reply) => port?.postMessage(reply);

/** The execution code runs for, and the generation it stops at. */
interface Context {
  readonly executionId: string;
  readonly run: number;
  readonly epoch: number;
}

const storage = new NodeAsyncHooks.AsyncLocalStorage<Context>();

/** Runs cancelled so far, which the shared slot only remembers one of. */
const cancelled = new Set<number>();

/** The latest execution of each cell, by script name, for errors without a context. */
const latest = new Map<string, string>();

/** The awaiting execution, and how to abandon it. */
let current: { readonly context: Context; readonly abandon: () => void } | null = null;

const interruption: unique symbol = Symbol("interruption");

/** What stops cell code, which the worker recognizes and does not report. */
class Interrupted extends Error {
  readonly [interruption] = true;

  constructor() {
    super("Interrupted");
  }
}

const stopped = (context: Context) =>
  Atomics.load(signals, 0) !== context.epoch ||
  Atomics.load(signals, 1) === context.run ||
  cancelled.has(context.run);

/** What compiled code receives first: the interrupt check and its output slot. */
interface Handle {
  readonly check: () => void;
  value: unknown;
}

/**
 * The async function a compiled cell evaluates to, which resolves with the values of
 * the names the cell defines.
 */
type Compiled = (
  handle: Handle,
  ...values: ReadonlyArray<unknown>
) => Promise<ReadonlyArray<unknown>>;

/** Whether evaluating compiled source produced its function, as compiled source does. */
const isCompiled = (value: unknown): value is Compiled => Predicate.isFunction(value);

/** Throws when the work calling it was interrupted or cancelled. Compiled code calls it. */
function check() {
  const context = storage.getStore();

  if (context !== undefined && stopped(context)) {
    throw new Interrupted();
  }
}

/** Joins template parts, inserting markup as is and other values as `text` makes them. */
function template(
  strings: TemplateStringsArray,
  values: ReadonlyArray<unknown>,
  text: (value: string) => string,
) {
  return strings.reduce((joined, part, index) => {
    if (index === 0) {
      return part;
    }

    const value: unknown = values[index - 1];
    const items: ReadonlyArray<unknown> = Array.isArray(value) ? value : [value];
    const inserted = items
      .map((item) =>
        Render.isHtml(item)
          ? Render.markup(item)
          : text(Predicate.isString(item) ? item : NodeUtil.format("%s", item)),
      )
      .join("");

    return joined + inserted + part;
  }, "");
}

/**
 * Renders Markdown whose interpolated values show as text.
 *
 * Each value enters the Markdown as an alphanumeric placeholder, which no Markdown
 * rule changes, and the rendered HTML gets the escaped value in its place, so only
 * the template's own text becomes markup.
 */
function markdown(strings: TemplateStringsArray, values: ReadonlyArray<unknown>) {
  const nonce = "mori" + NodeCrypto.randomUUID().replaceAll("-", "");
  const texts: Array<string> = [];
  const source = template(strings, values, (text) => {
    texts.push(text);

    return nonce + "p" + (texts.length - 1) + "e";
  });
  const rendered = marked
    .parse(source, { async: false })
    .replaceAll(new RegExp(nonce + String.raw`p(\d+)e`, "g"), (_, index: string) =>
      Render.escape(texts[Number(index)] ?? ""),
    );

  return Render.html('<div class="markdown">' + rendered + "</div>");
}

Object.assign(globalThis, {
  Arrow,
  md: (strings: TemplateStringsArray, ...values: Array<unknown>) =>
    markdown(strings, values),
  html: (strings: TemplateStringsArray, ...values: Array<unknown>) =>
    Render.html(template(strings, values, Render.escape)),
  svg: (strings: TemplateStringsArray, ...values: Array<unknown>) =>
    Render.html(
      template(strings, values, Render.escape).replace(
        /^\s*<svg\b[^>]*>/,
        (root) => root + Chart.style,
      ),
    ),
  chart: {
    bar: Charts.bar,
    line: Charts.line,
    scatter: Charts.scatter,
    // Frozen, so a cell can't recolor the charts every later cell draws.
    colors: Object.freeze({
      ...Chart.light,
      series: Object.freeze([...Chart.light.series]),
    }),
  },
});

/** A stream whose writes become console entries of the execution writing them. */
const stream = (name: "stdout" | "stderr") =>
  new NodeStream.Writable({
    write(chunk: Buffer | string, _encoding, done) {
      const context = storage.getStore();

      if (context !== undefined) {
        post({
          kind: "console",
          executionId: context.executionId,
          stream: name,
          text: String(chunk),
        });
      }

      done();
    },
  });

/** The console every execution receives, which writes to the calling execution's console. */
const cellConsole = new NodeConsole.Console({
  stdout: stream("stdout"),
  stderr: stream("stderr"),
  colorMode: false,
});

const print = (...values: Array<unknown>) => cellConsole.log(...values);

const frame = /cell:([^:\s()]+):(\d+)(?::\d+)?/;

/** Text for a property of a thrown value, which code may have set to anything. */
const describe = (value: unknown) =>
  Predicate.isString(value) ? value : NodeUtil.inspect(value, { depth: 2 });

/** The error as the protocol shows it, with frames from cell code only. */
function failure(error: unknown, filename: string): Messages.Result {
  const name = Predicate.isError(error) ? describe(error.name) : null;
  const message = Predicate.isError(error) ? describe(error.message) : describe(error);
  const stack =
    Predicate.isError(error) && Predicate.isString(error.stack) ? error.stack : "";
  const frames: Array<string> = [];
  let line: number | null = null;

  for (const text of stack.split("\n")) {
    const found = frame.exec(text);

    if (found === null) {
      continue;
    }

    const label = decodeURIComponent(found[1] ?? "");
    const number = Number(found[2]);

    line ??= "cell:" + found[1] === filename ? number : null;
    frames.push("    at " + label + ", line " + number);
  }

  return {
    status: "failed",
    name,
    message,
    traceback: [(name === null ? "" : name + ": ") + message, ...frames].join("\n"),
    line,
  };
}

/**
 * Identifies a value's contents, to tell whether an execution changed it in place.
 *
 * A value that cannot be inspected, such as a proxy whose traps throw, counts as
 * unchanged.
 */
function contents(value: unknown): string | null {
  try {
    return NodeUtil.inspect(value, {
      depth: Infinity,
      maxArrayLength: Infinity,
      maxStringLength: Infinity,
      breakLength: Infinity,
      customInspect: false,
      getters: false,
    });
  } catch {
    return null;
  }
}

async function evaluate(
  request: typeof Messages.Run.Type,
  context: Context,
  abandoned: Promise<never>,
): Promise<Messages.Result> {
  const handle: Handle = { check, value: undefined };

  try {
    const compiled: unknown = NodeVm.runInThisContext(request.source, {
      filename: filenameOf(request),
    });

    if (!isCompiled(compiled)) {
      throw new TypeError("The compiled cell is not a function");
    }

    const returned = compiled(
      handle,
      ...request.provide.map((name) => (name === "console" ? cellConsole : print)),
      ...request.inputs.map((name) => namespace.get(name)),
    );
    const values = await Promise.race([returned, abandoned]);
    let value: unknown = handle.value;

    if (Predicate.isPromiseLike(value)) {
      value = await Promise.race([value, abandoned]);
    }

    const display = Render.display(value);
    if (stopped(context)) {
      return { status: "cancelled" };
    }

    const variables = request.outputs.map((name, index) => {
      const bound: unknown = values[index];

      namespace.set(name, bound);
      revisions.set(name, { executionId: request.executionId, update: 0 });

      return { name, type: Render.typeName(bound), preview: Render.preview(bound) };
    });

    return { status: "succeeded", ...display, variables };
  } catch (error) {
    return stopped(context)
      ? { status: "cancelled" }
      : failure(error, filenameOf(request));
  }
}

async function run(request: typeof Messages.Run.Type) {
  const context: Context = {
    executionId: request.executionId,
    run: request.run,
    epoch: request.epoch,
  };
  const { promise: abandoned, reject } = Promise.withResolvers<never>();
  const before = request.track.map((name) => contents(namespace.get(name)));

  // The race keeps the rejection handled when the execution ends first.
  abandoned.catch(() => undefined);
  current = { context, abandon: () => reject(new Interrupted()) };
  latest.set(filenameOf(request), request.executionId);

  try {
    const result = await storage.run(context, () =>
      evaluate(request, context, abandoned),
    );
    const updated = request.track.flatMap((name, index) => {
      const value = namespace.get(name);

      return contents(value) === before[index]
        ? []
        : [{ name, type: Render.typeName(value), preview: Render.preview(value) }];
    });

    for (const { name } of updated) {
      const revision = revisions.get(name);
      if (revision) {
        revision.update += 1;
      }
    }
    return { result, updated };
  } finally {
    current = null;
  }
}

/** The execution that owns an error from background work. */
function owner(error: unknown) {
  const context = storage.getStore();

  if (context !== undefined) {
    return context.executionId;
  }

  // Bun runs rejection handlers outside the context of the rejected promise, so the
  // first cell frame of the stack names the owner instead.
  const stack =
    Predicate.isError(error) && Predicate.isString(error.stack) ? error.stack : "";
  const found = frame.exec(stack);

  return found === null ? undefined : latest.get("cell:" + found[1]);
}

/** Reports an error from background work to the console of the execution it belongs to. */
function background(error: unknown) {
  const executionId = owner(error);

  if (Predicate.hasProperty(error, interruption) || executionId === undefined) {
    return;
  }

  post({
    kind: "console",
    executionId,
    stream: "stderr",
    text: NodeUtil.format("Uncaught %s\n", error),
  });
}

process.on("uncaughtException", background);
process.on("unhandledRejection", background);

/** A transfer the contract refused, as an import or export reports it. */
const refused = (message: string): Messages.Result => ({
  status: "failed",
  name: "TransferError",
  message,
  traceback: "TransferError: " + message,
  line: null,
});

/** Binds a fresh value decoded from an import's JSON text. */
function load(request: typeof Messages.Load.Type): Messages.Result {
  if (stopped(request)) {
    return { status: "cancelled" };
  }

  const decoded = Transfer.decode(request.text);

  if (Result.isFailure(decoded)) {
    return refused(decoded.failure);
  }

  const value = decoded.success;

  namespace.set(request.name, value);
  revisions.set(request.name, { executionId: request.executionId, update: 0 });

  return {
    status: "succeeded",
    output: null,
    variables: [
      {
        name: request.name,
        type: Render.typeName(value),
        preview: Render.preview(value),
      },
    ],
  };
}

/** Serializes the value an export names, or explains what keeps it from crossing. */
function exported(request: typeof Messages.Export.Type): Messages.Result {
  if (stopped(request)) {
    return { status: "cancelled" };
  }

  if (!namespace.has(request.name)) {
    return refused(request.name + " is not bound in js");
  }

  const value: unknown = namespace.get(request.name);
  if (Table.isRecords(value)) {
    try {
      return {
        status: "succeeded",
        output: null,
        variables: [],
        arrow: Table.records(value).chunks,
      };
    } catch (error) {
      return refused(error instanceof Error ? error.message : String(error));
    }
  }
  const json = Transfer.encode(value, request.limit);

  return Result.isSuccess(json)
    ? { status: "succeeded", output: null, variables: [], json: json.success }
    : refused(json.failure);
}

const decodeRequest = Schema.decodeUnknownSync(Messages.Request);

/** The script name stack traces show for an execution, which identifies its cell. */
const filenameOf = (request: typeof Messages.Run.Type) =>
  "cell:" + encodeURIComponent(request.label);

port?.on("message", (message: unknown) => {
  const request = decodeRequest(message);

  switch (request.kind) {
    case "interrupt":
      current?.abandon();
      break;
    case "cancel":
      cancelled.add(request.run);

      if (current?.context.run === request.run) {
        current.abandon();
      }
      break;
    case "read": {
      const revision = revisions.get(request.name);
      let result: (typeof Messages.Sample.Type)["result"] = null;
      if (
        revision?.executionId === request.executionId &&
        revision.update === request.update
      ) {
        try {
          const value: unknown = namespace.get(request.name);
          const records = Table.isRecords(value);
          const encoding = records ? "arrow" : "json";
          if (!Value.accepts(request.accept, encoding)) {
            result = { encoding };
          } else {
            const capture = records ? Table.records(value) : Value.json(value);
            result = {
              encoding: capture.encoding,
              chunks: capture.chunks,
              capturedAt: capture.capturedAt,
            };
          }
        } catch (error) {
          result = { error: error instanceof Error ? error.message : String(error) };
        }
      }
      post({ kind: "sample", id: request.id, result });
      break;
    }
    case "assign": {
      const decoded = Transfer.decode(request.text);
      const revision = revisions.get(request.name);

      if (Result.isSuccess(decoded) && revision !== undefined) {
        namespace.set(request.name, decoded.success);
        revisions.set(request.name, { ...revision, update: revision.update + 1 });
      }
      break;
    }
    case "forget":
      for (const name of request.names) {
        namespace.delete(name);
        revisions.delete(name);
      }
      break;
    case "run":
      void run(request)
        .catch((error: unknown) => ({
          result: failure(error, filenameOf(request)),
          updated: [],
        }))
        .then(({ result, updated }) =>
          post({ kind: "done", executionId: request.executionId, result, updated }),
        );
      break;
    case "load":
      post({
        kind: "done",
        executionId: request.executionId,
        result: load(request),
        updated: [],
      });
      break;
    case "export":
      post({
        kind: "done",
        executionId: request.executionId,
        result: exported(request),
        updated: [],
      });
      break;
  }
});

post({ kind: "ready" });
