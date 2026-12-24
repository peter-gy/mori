/**
 * The worker thread that holds one runtime's Lua state and evaluates its code.
 *
 * The runtime sends one execution at a time, and the worker evaluates it to the end
 * before it reads the next message. The prelude runs every cell under a count hook
 * that asks {@link stopped} whether the execution was interrupted or cancelled, which
 * reads shared memory, so a busy loop ends without the worker reading a message.
 *
 * Console text goes through shared memory that the host reads on its own clock, so it
 * arrives while Lua code keeps this thread.
 *
 * Shared memory holds an interrupt counter and the last cancelled run. An execution
 * stops once the counter passes the count it was sent at or its run is cancelled.
 * Values a successful execution returns are bound in the prelude's namespace by name,
 * and the worker keeps the revision each name holds for value reads.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeWorker from "node:worker_threads";
import * as Rows from "@mori/relations";
import { unviewed } from "@mori/relations/Html";
import * as Console from "@mori/core/Console";
import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import { Result, Schema } from "effect";
import { LuaFactory } from "wasmoon";
import * as Chart from "@mori/design/Chart";
import * as Media from "./media.ts";
import * as Messages from "@mori/core/WorkerMessages";

const port = NodeWorker.parentPort;

const shared = Schema.decodeUnknownSync(Messages.WorkerData)(NodeWorker.workerData);
/** The interrupt counter, then the last cancelled run. */
const signals = new Int32Array(shared.signals);
const revisions = new Map<string, { executionId: string; update: number }>();
/** Runs cancelled so far, which the shared slot only remembers one of. */
const cancelled = new Set<number>();

const post = (reply: Messages.Reply) => port?.postMessage(reply);
const append = Console.writer(shared.console, () => post({ kind: "console" }));

/** The execution Lua code runs for, and the generation it stops at. */
interface Context extends Console.Execution {
  readonly run: number;
  readonly epoch: number;
}

let current: Context | null = null;

const halted = (context: Pick<Context, "run" | "epoch">) =>
  Atomics.load(signals, 0) !== context.epoch ||
  Atomics.load(signals, 1) === context.run ||
  cancelled.has(context.run);

/** Whether the running execution was interrupted or cancelled. The prelude's hook calls it. */
const stopped = () => current !== null && halted(current);

const write = (stream: string, text: string) => {
  if (current !== null) {
    append(current, stream === "stderr" ? "stderr" : "stdout", text);
  }
};

/** What a prelude entry point answers: JSON text, whether a name is bound, or nothing. */
type Answer = string | boolean | undefined;

const Entry = Schema.declare(
  (value: unknown): value is (...args: ReadonlyArray<string>) => Answer =>
    typeof value === "function",
);
const decodeEntries = Schema.decodeUnknownSync(
  Schema.Tuple([Entry, Entry, Entry, Entry, Entry]),
);

const lua = await new LuaFactory().createEngine({
  injectObjects: false,
  enableProxy: false,
});
const prelude = NodeFs.readFileSync(new URL("prelude.lua", import.meta.url), "utf8");

/** `@mori/design/Chart`'s light colors and stylesheet, as the Lua table `draw` reads. */
const theme = (() => {
  const text = JSON.stringify;
  const { series, ...roles } = Chart.light;
  const fields = Object.entries(roles).map(
    ([role, color]) => `${role} = ${text(color)}`,
  );
  return `{ ${fields.join(", ")}, series = { ${series.map((color) => text(color)).join(", ")} }, stylesheet = ${text(Chart.stylesheet)} }`;
})();

lua.global.set("__mori_host", [stopped, write, Media.png]);
/** The text that stands for NaN in the JSON of rows, which no cell can know. */
const nan = NodeCrypto.randomUUID();
const [run, bind, exportJson, forget, bound] = decodeEntries(
  lua.doStringSync(
    `local host = __mori_host
     __mori_host = nil
     local prelude = assert(load(${JSON.stringify(prelude)}, "=prelude"))
     return { prelude(host[1], host[2], host[3], ${theme}, ${JSON.stringify(nan)}) }`,
  ),
);
const version = String(lua.global.get("_VERSION"));

const decodeRun = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.Union([
        Schema.Struct({
          status: Schema.Literal("succeeded"),
          output: Schema.NullOr(Messages.Media),
          records: Schema.NullOr(Schema.String),
          variables: Schema.Array(Messages.Variable),
        }),
        Messages.Result.members[1],
        Messages.Result.members[2],
      ]),
      updated: Schema.Array(Messages.Variable),
    }),
  ),
);
const decodeBound = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Union([Messages.Variable, Messages.Result.members[1]])),
);
const decodeExport = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ json: Schema.String }),
      Schema.Struct({ refusal: Schema.String }),
    ]),
  ),
);

/**
 * The rows in text the prelude wrote, whose integers beyond doubles keep their digits, or
 * undefined for other JSON.
 */
function parseRows(text: string) {
  const value: unknown = JSON.parse(
    text,
    (_, field: unknown, context: { readonly source?: string }) => {
      if (field === nan) {
        return Number.NaN;
      }

      return Number.isInteger(field) &&
        !Number.isSafeInteger(field) &&
        /^-?\d+$/.test(context.source ?? "")
        ? new Rows.NumberText(context.source ?? "")
        : field;
    },
  );

  return Rows.isRecordArray(value) ? value : undefined;
}
const parseJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json));

/** A transfer the contract refused, as an import or export reports it. */
const refused = (message: string): Messages.Result => ({
  status: "failed",
  name: "TransferError",
  message,
  traceback: "TransferError: " + message,
  line: null,
});

const failed = (error: unknown): Messages.Result => {
  const message = error instanceof Error ? error.message : String(error);

  return {
    status: "failed",
    name: "LuaError",
    message,
    traceback: "LuaError: " + message,
    line: null,
  };
};

/** Shows records as a relation and, for clients without one, as an HTML table. */
function records(
  text: string,
): Pick<Extract<Messages.Result, { status: "succeeded" }>, "output" | "rows"> {
  const rows = parseRows(text) ?? [];
  const columns = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const output = { mimetype: "text/html", data: Media.table(rows, columns) };

  try {
    const snapshot = Rows.fromRecords(rows);

    return snapshot.columns.length > 0 ? { output, rows: snapshot } : { output };
  } catch (error) {
    return { output: unviewed(output, error) };
  }
}

function evaluate(request: typeof Messages.Run.Type) {
  const context: Context = {
    executionId: request.executionId,
    budget: new Console.Budget(),
    run: request.run,
    epoch: request.epoch,
  };

  if (halted(context)) {
    return { result: { status: "cancelled" as const }, updated: [] };
  }
  current = context;

  try {
    const reply = decodeRun(
      run(
        request.source,
        "cell:" + request.label,
        request.inputs.join("\n"),
        request.outputs.join("\n"),
        request.track.join("\n"),
      ),
    );

    for (const { name } of reply.updated) {
      const revision = revisions.get(name);

      if (revision) {
        revision.update += 1;
      }
    }
    if (reply.result.status !== "succeeded") {
      return reply;
    }
    for (const name of request.outputs) {
      revisions.set(name, { executionId: request.executionId, update: 0 });
    }
    const { output, records: shown, variables } = reply.result;
    const display = shown === null ? { output } : records(shown);

    return {
      result: { status: "succeeded" as const, ...display, variables },
      updated: reply.updated,
    };
  } catch (error) {
    return { result: failed(error), updated: [] };
  } finally {
    current = null;
  }
}

/** Binds a fresh value decoded from JSON text, as an import or a live value does. */
function load(request: typeof Messages.Load.Type): Messages.Result {
  if (halted(request)) {
    return { status: "cancelled" };
  }
  const decoded = Transfer.decode(request.text);

  if (Result.isFailure(decoded)) {
    return refused(decoded.failure);
  }

  try {
    const reply = decodeBound(
      bind(request.name, Media.literal(decoded.success, request.float)),
    );

    if ("status" in reply) {
      return reply;
    }
    revisions.set(request.name, { executionId: request.executionId, update: 0 });

    return { status: "succeeded", output: null, variables: [reply] };
  } catch (error) {
    return failed(error);
  }
}

/**
 * Rows with the numbers JSON cannot spell, or undefined for a value that is no rows.
 *
 * A column that holds an integer beyond doubles becomes one of 64-bit integers. It is
 * undefined too when the column also holds something else.
 */
function rowsOf(name: string) {
  const reply = decodeExport(exportJson(name, "rows"));
  const value = "json" in reply ? parseRows(reply.json) : undefined;

  if (value === undefined) {
    return undefined;
  }
  const wide = new Set(
    value.flatMap((row) =>
      Object.keys(row).filter((column) => Rows.isNumberText(row[column])),
    ),
  );
  const rows = value.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([column, field]) => [
        column,
        !wide.has(column)
          ? field
          : Rows.isNumberText(field)
            ? BigInt(field.text)
            : Number.isInteger(field)
              ? BigInt(Number(field))
              : field,
      ]),
    ),
  );

  return rows.every((row) =>
    [...wide].every(
      (column) =>
        !(column in row) || row[column] === null || typeof row[column] === "bigint",
    ),
  )
    ? rows
    : undefined;
}

/**
 * The value `name` holds under the JSON contract, or why it cannot cross. Rows travel as
 * a table, whose columns of numbers also hold infinities and NaN.
 */
function serialized(name: string): Result.Result<unknown, string> {
  if (bound(name) !== true) {
    return Result.fail(name + " is not bound in lua");
  }
  const reply = decodeExport(exportJson(name));

  if ("json" in reply) {
    return Result.succeed(parseJson(reply.json));
  }
  const rows = rowsOf(name);

  return rows === undefined ? Result.fail(reply.refusal) : Result.succeed(rows);
}

/** Serializes the value an export names, or explains what keeps it from crossing. */
function exported(request: typeof Messages.Export.Type): Messages.Result {
  if (halted(request)) {
    return { status: "cancelled" };
  }
  const value = serialized(request.name);

  if (Result.isFailure(value)) {
    return refused(value.failure);
  }
  const encoded = Table.encode(value.success, request.limit);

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
    const value = serialized(request.name);

    return Result.isFailure(value)
      ? { error: value.failure }
      : Table.sample(value.success, request.accept);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const decodeRequest = Schema.decodeUnknownSync(Messages.Request);

port?.on("message", (message: unknown) => {
  const request = decodeRequest(message);

  switch (request.kind) {
    case "interrupt":
      // The prelude's count hook reads the interrupt counter in shared memory.
      break;
    case "cancel":
      cancelled.add(request.run);
      break;
    case "read":
      post({ kind: "sample", id: request.id, result: sample(request) });
      break;
    case "assign": {
      const decoded = Transfer.decode(request.text);
      const revision = revisions.get(request.name);

      if (Result.isSuccess(decoded) && revision !== undefined) {
        bind(request.name, Media.literal(decoded.success, request.float));
        revisions.set(request.name, { ...revision, update: revision.update + 1 });
      }
      break;
    }
    case "forget":
      forget(request.names.join("\n"));

      for (const name of request.names) {
        revisions.delete(name);
      }
      break;
    case "run": {
      const { result, updated } = evaluate(request);

      post({ kind: "done", executionId: request.executionId, result, updated });
      break;
    }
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

post({ kind: "ready", version });
