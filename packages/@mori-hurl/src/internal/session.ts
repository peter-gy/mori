/**
 * One Hurl document: how `hurlfmt` reads its cells, and the private directory in which
 * each of its runtimes runs a cell's entries with one `hurl` process.
 *
 * Each cell's process passes the values its templates read as variables and shares
 * the runtime's cookie jar, so a session cookie a login sets reaches every later
 * request until the runtime stops. Secret values never leave the host: they reach Hurl
 * through a private file, and mori replaces them by `***` in every text it keeps from
 * a run, such as captured values, error messages, and response bodies. Before a cell
 * runs, its requests and options pass the host's policy, as `policy.ts` describes.
 *
 * Interrupting an execution ends its process, which is how the run loop stops one. The
 * runtime's directory goes once the process has ended.
 *
 * @module
 */
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Backend from "@mori/core/Backend";
import type * as Cells from "@mori/core/Cells";
import * as Console from "@mori/core/Console";
import * as Protocol from "@mori/core/Protocol";
import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import * as Bundle from "@mori/protocol/Bundle";
import * as Rows from "@mori/relations";
import {
  Cache,
  Duration,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Redacted,
  Result,
  Schema,
} from "effect";
import { marked } from "marked";
import * as Analysis from "../Analysis.ts";
import * as Hurl from "../Hurl.ts";
import type { Settings } from "../index.ts";
import * as Guard from "./guard.ts";
import * as Policy from "./policy.ts";
import * as Response from "./response.ts";

/** What the cells of a host may reach and read, once its settings were found right. */
export interface Access {
  readonly binaries: Hurl.Binaries;
  /** Values every cell reads by name, such as the base URL of an API. */
  readonly variables: ReadonlyMap<string, Hurl.Json>;
  /** Secret values every cell reads by name, which mori never shows. */
  readonly secrets: ReadonlyMap<string, string>;
  /** The URL prefixes requests may reach, or undefined for any HTTP or HTTPS URL. */
  readonly allow: ReadonlyArray<Policy.Prefix> | undefined;
  /** Whether a cell may set the `[Options]` that read files of the host. */
  readonly hostFiles: boolean;
  readonly timeout: Duration.Duration;
}

const internal = (detail: string) => new Protocol.Problems.InternalProblem({ detail });

/** Finds the binaries and checks the settings of a host. */
export const accessOf = Effect.fnUntraced(function* (settings: Settings) {
  const binaries = yield* Hurl.locate(settings.binaries).pipe(
    Effect.mapError((error) => internal(String(error))),
  );
  const secrets = new Map(
    Object.entries(settings.secrets ?? {}).map(([name, value]) => [
      name,
      Redacted.value(value),
    ]),
  );
  const invalid = [...secrets].find(
    ([name, value]) => !Analysis.isIdentifier(name) || /[\r\n]/.test(value),
  );

  if (invalid !== undefined) {
    return yield* internal(
      `The secret ${invalid[0]} needs a name of letters, digits, and underscores and a value on one line`,
    );
  }
  const allow =
    settings.allow === undefined ? undefined : Policy.prefixes(settings.allow);

  if (typeof allow === "string") {
    return yield* internal(allow);
  }
  const access: Access = {
    binaries,
    variables: new Map(Object.entries(settings.variables ?? {})),
    secrets,
    allow,
    hostFiles: settings.hostFiles ?? false,
    timeout: Duration.fromInputUnsafe(settings.timeout ?? "30 seconds"),
  };

  return access;
});

/** A failure a cell reports. */
class CellFailure extends Schema.TaggedError<CellFailure>()("@mori/hurl/CellFailure", {
  name: Schema.String,
  kind: Schema.String,
  message: Schema.String,
  line: Schema.NullOr(Schema.Number),
  traceback: Schema.NullOr(Schema.String),
}) {}

const fail = (
  name: string,
  kind: string,
  message: string,
  line: number | null = null,
  traceback: string | null = null,
) => new CellFailure({ name, kind, message, line, traceback });

/** What a failed cell reports, with the response it got, if any. */
const failed = (
  { name, kind, message, line, traceback }: CellFailure,
  code: string,
  shown?: Response.Shown,
): Cells.Result => {
  const text = line === null ? undefined : code.split("\n")[line];

  return {
    status: "failed",
    name,
    kind,
    message,
    traceback,
    range:
      line === null || text === undefined
        ? null
        : { start: { line, character: 0 }, end: { line, character: text.length } },
    output: shown?.media,
    rows: shown?.rows,
  };
};

const refused = (message: string) =>
  failed(fail("TransferError", "transfer", message), "");

/** The JSON type of a value, as the variables view shows it. */
const typeOf = (value: Hurl.Json) =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? Table.isRecords(value)
        ? "table"
        : "list"
      : typeof value === "object"
        ? "object"
        : typeof value === "bigint"
          ? "number"
          : typeof value;

/** A short JSON preview of a value. */
const previewOf = (value: Hurl.Json) => {
  if (Array.isArray(value)) {
    return (
      value.length.toLocaleString("en-US") + (value.length === 1 ? " item" : " items")
    );
  }
  const text = Hurl.jsonText(value);

  return text.length > 120 ? text.slice(0, 119) + "…" : text;
};

/**
 * A value as Hurl infers it from `[Options]` variable text: a boolean, null, a
 * number, a quoted string without its quotes, or the text itself.
 */
function inferred(text: string): Hurl.Json {
  if (text === "true" || text === "false") {
    return text === "true";
  }
  if (text === "null") {
    return null;
  }
  if (/^-?\d+$/.test(text)) {
    return Number.isSafeInteger(Number(text)) ? Number(text) : BigInt(text);
  }
  if (/^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(text) && Number.isFinite(Number(text))) {
    return Number(text);
  }
  return text.length >= 2 && text.startsWith('"') && text.endsWith('"')
    ? text.slice(1, -1)
    : text;
}

const template = /\{\{\s*([\p{L}\p{N}_-]+)\s*\}\}/gu;

/** Text with each template that names a known value replaced by that value's text. */
const render = (text: string, known: (name: string) => Hurl.Json | undefined) =>
  text.replaceAll(template, (whole, name: string) => {
    const value = known(name);

    return value === undefined
      ? "\u0000"
      : typeof value === "string"
        ? value
        : Hurl.jsonText(value);
  });

/**
 * What Hurl's functions write, in a URL mori checks: a UUID and a date of the shapes
 * Hurl writes.
 */
const functionValues: ReadonlyMap<string, string> = new Map([
  ["newUuid", "00000000-0000-4000-8000-000000000000"],
  ["newDate", "2000-01-01T00:00:00.000000Z"],
]);

/** Replaces every secret value in what a run left with `***`, as Hurl does in its logs. */
function redaction(secrets: Access["secrets"]) {
  const hidden = [...secrets.values()]
    .filter((value) => value !== "")
    .sort((a, b) => b.length - a.length);
  const text = (shown: string) =>
    hidden.reduce((done, secret) => done.replaceAll(secret, "***"), shown);
  const json = (value: Hurl.Json): Hurl.Json =>
    typeof value === "string"
      ? text(value)
      : Array.isArray(value)
        ? value.map(json)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(
              Object.entries(value).map(([key, item]) => [text(key), json(item)]),
            )
          : value;

  return { text, json };
}

/** Looks a name up, among the values an execution reads and the host's own. */
type Known = (name: string) => Hurl.Json | undefined;

/**
 * Refuses an option the host does not allow, and with `allow`, a request outside
 * the allowed URLs or whose URL reads a name the cell itself sets, before any is
 * sent.
 */
const permitted = Effect.fnUntraced(function* (
  { allow, hostFiles, secrets }: Access,
  cell: Analysis.Cell,
  known: Known,
) {
  const option = Policy.refused(cell.entries, { allow, hostFiles });

  if (option !== undefined) {
    return yield* fail("BlockedRequest", "blocked", option);
  }
  if (allow === undefined) {
    return;
  }
  const listed = allow.map((prefix) => prefix.text).join(", ");

  for (const { request } of cell.entries) {
    const local = [...request.url.matchAll(template)]
      .map((match) => match[1] ?? "")
      .find((name) => cell.defs.includes(name));

    if (local !== undefined) {
      return yield* fail(
        "BlockedRequest",
        "blocked",
        `This host allows requests to ${listed} only, and ${request.url} reads ${local}, which the cell sets after mori checks the URL`,
      );
    }
    const url = render(
      request.url,
      (name) => known(name) ?? secrets.get(name) ?? functionValues.get(name),
    );

    if (!Policy.permits(allow, url)) {
      return yield* fail(
        "BlockedRequest",
        "blocked",
        `This host allows requests to ${listed} only, and ${request.url} is not under one`,
      );
    }
  }
});

/** Why `hurl` failed a cell, by the last thing it tried or what it wrote about it. */
function refusal(
  { code, stderr, entries }: Effect.Success<ReturnType<typeof Hurl.run>>,
  clean: (text: string) => string,
): CellFailure | null {
  if (code === 0) {
    return null;
  }
  // Each try of a request that retries is an entry of its own, and Hurl stops at the
  // entry that failed for good.
  const assert = entries.at(-1)?.asserts.find((item) => !item.success);

  if (assert !== undefined) {
    const message = clean(assert.message ?? "An assert failed");

    return fail(
      "AssertError",
      "assert",
      Hurl.problem(message).message,
      assert.line - 1,
      message,
    );
  }
  const found = Hurl.problem(clean(stderr));
  const timeout = /timed out|\(28\)/i.test(found.message);
  // curl's error for a body that passes `--max-filesize`.
  const large = found.message.includes("(63)");

  return fail(
    timeout ? "TimeoutError" : "HttpError",
    timeout ? "timeout" : "exception",
    large
      ? `The response is larger than ${Response.size(Hurl.maxBodyBytes)}, the most a cell reads`
      : found.message,
    found.line,
    clean(stderr).trim() || null,
  );
}

const done = (result: Cells.Result): Cells.Done => ({ result, updated: [] });

/** Opens a document, whose cells may reach what `access` allows. */
export const open = Effect.fnUntraced(function* (access: Access, place: Cells.Place) {
  const platform = yield* Layer.build(Hurl.platform);
  const provided = Effect.provide(platform);
  const cache = yield* Cache.makeWith(
    (code: string) =>
      Hurl.parse(access.binaries, Analysis.form(code) === null ? code : "").pipe(
        Effect.map((parsed) => Analysis.parseCell(code, parsed)),
        provided,
      ),
    {
      capacity: 1000,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );
  const read = (code: string) =>
    Cache.get(cache, code).pipe(
      Effect.catch(({ message }) =>
        Effect.succeed(
          Analysis.parseCell(code, {
            kind: "invalid",
            problem: { message, line: null, column: null },
          }),
        ),
      ),
    );
  /** The document's cells as `hurlfmt` read them last. */
  let readings: ReadonlyMap<string, Analysis.Cell> = new Map();
  /** The directory of request body files: the workspace, or else the document's own. */
  const directory = () => {
    const { root, workspace } = place;
    const path = place.path();

    return (
      workspace ?? (path === null ? root : NodePath.dirname(NodePath.join(root, path)))
    );
  };

  const launch = Effect.fnUntraced(function* (context: Cells.Launch<Analysis.Cell>) {
    const redact = redaction(access.secrets);
    const version = yield* Hurl.version(access.binaries);
    const runtime = yield* Effect.acquireRelease(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const home = yield* fs.makeTempDirectory({
          directory: NodeOs.tmpdir(),
          prefix: "mori-hurl-",
        });

        return { home, guard: Guard.make(home) };
      }),
      ({ home, guard }) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;

          yield* Effect.promise(guard.end);
          yield* fs.remove(home, { recursive: true, force: true });
        }).pipe(Effect.ignore({ log: "Warn", message: "mori.hurl.cleanup_failed" })),
    );
    /** The value of each name a cell bound. */
    const values = new Map<string, Hurl.Json>();

    /** The variables a cell's process receives, failing for a name nothing binds. */
    const variablesOf = Effect.fnUntraced(function* (
      cell: Analysis.Cell,
      known: Known,
    ) {
      const variables = new Map(access.variables);

      for (const name of cell.reads) {
        const value = known(name);

        if (value !== undefined) {
          variables.set(name, value);
        } else if (!access.secrets.has(name)) {
          const definer = [...readings].find(([, { defs }]) =>
            defs.includes(name),
          )?.[0];

          return yield* fail(
            "UndefinedVariable",
            "undefined-variable",
            definer === undefined
              ? `{{${name}}} is not defined by any cell or by the host`
              : `{{${name}}} has no value yet: run cell ${definer}, which defines it`,
          );
        }
      }
      return variables;
    });

    /** Runs the entries of a request cell, and answers what it shows and binds. */
    const request = Effect.fnUntraced(function* (
      { executionId, id, code, inputs }: Cells.Execution<Analysis.Cell>,
      cell: Analysis.Cell,
    ) {
      const known: Known = (name) =>
        inputs.includes(name) ? values.get(name) : access.variables.get(name);

      yield* permitted(access, cell, known);
      const variables = yield* variablesOf(cell, known);
      const ran = yield* Hurl.run(access.binaries, {
        code,
        root: directory(),
        directory: runtime.home,
        variables,
        secrets: access.secrets,
        timeout: access.timeout,
        running: runtime.guard.running,
      }).pipe(
        Effect.mapError((error) =>
          fail("HurlError", "exception", redact.text(error.message)),
        ),
      );
      const file = /-->\s+(\S+?cell\.hurl):/.exec(ran.stderr)?.[1];
      // The runtime's directory holds the cookie jar the commands name, which is
      // mori's own detail, so console lines show the jar by its file name.
      const clean = (text: string) =>
        redact
          .text(file === undefined ? text : text.replaceAll(file, id ?? "scratch"))
          .replaceAll(runtime.home + "/", "");
      const entries = ran.entries.map((entry) => ({
        ...entry,
        calls: entry.calls.map((call) => ({
          ...call,
          request: { ...call.request, url: redact.text(call.request.url) },
        })),
        captures: entry.captures.map((capture) => ({
          name: capture.name,
          value: redact.json(capture.value),
        })),
      }));

      const commands = new Console.Budget().take(
        entries.map((entry) => clean(entry.curl_cmd) + "\n").join(""),
        true,
      );

      if (commands !== "") {
        context.console(executionId, "stdout", commands);
      }
      const calls = entries.flatMap((entry) => entry.calls);
      const last = calls.at(-1);
      const shown = last && Response.show(last, ran.body, calls.length, redact.text);
      const failure = refusal(ran, clean);

      if (failure !== null) {
        return failed(failure, code, shown);
      }
      const bound = new Map<string, Hurl.Json>();

      for (const variable of Analysis.optionVariables(cell.entries)) {
        bound.set(
          variable.name,
          inferred(
            render(variable.value, (name) => bound.get(name) ?? variables.get(name)),
          ),
        );
      }
      for (const capture of entries.flatMap((entry) => entry.captures)) {
        bound.set(capture.name, capture.value);
      }

      // Scratch code binds nothing.
      return {
        status: "succeeded",
        output: shown?.media ?? null,
        rows: shown?.rows,
        variables:
          id === null
            ? []
            : [...bound].flatMap(([name, value]) =>
                cell.defs.includes(name) ? [bind(name, value)] : [],
              ),
      } satisfies Cells.Result;
    });
    const bind = (name: string, value: Hurl.Json): Cells.Variable => {
      values.set(name, value);

      return { name, type: typeOf(value), preview: previewOf(value) };
    };

    const run = Effect.fnUntraced(function* (
      execution: Cells.Execution<Analysis.Cell>,
    ) {
      const { code, id } = execution;
      // Scratch code comes without the reading of `hurlfmt`.
      const cell = id === null ? yield* read(code) : execution.cell;

      if (cell.error !== null) {
        const { kind, message, range } = cell.error;

        return failed(
          fail("SyntaxError", kind, message, range?.start.line ?? null),
          code,
        );
      }
      // A cell that is a transfer never gets here, only scratch code does.
      if (cell.form !== null) {
        return refused("Scratch code cannot run mori.load or mori.export");
      }
      if (cell.markdown !== null) {
        return {
          status: "succeeded",
          output: Bundle.make({
            "text/html": `<div class="markdown">${marked.parse(cell.markdown, { async: false })}</div>`,
            "text/markdown": cell.markdown,
          }),
          variables: [],
        } satisfies Cells.Result;
      }

      return cell.entries.length === 0
        ? ({ status: "succeeded", output: null, variables: [] } satisfies Cells.Result)
        : yield* request(execution, cell).pipe(
            Effect.catch((error) => Effect.succeed(failed(error, code))),
          );
    });

    /** Binds a value of another engine. */
    const load = (name: string, text: string): Cells.Result => {
      const decoded = Transfer.decode(text);

      if (Result.isFailure(decoded)) {
        return refused(decoded.failure);
      }
      const value = decoded.success;

      return Hurl.isJson(value)
        ? {
            status: "succeeded",
            output: { mimetype: "text/plain", data: previewOf(value) },
            variables: [bind(name, value)],
          }
        : refused("The value is not JSON");
    };

    /** Serializes a list of objects as a table, and any other value as JSON. */
    const store = (name: string, limit: number): Cells.Result => {
      const value = values.get(name);
      const stored = { status: "succeeded", output: null, variables: [] } as const;

      if (value === undefined) {
        return refused(name + " is not bound in hurl");
      }
      if (Rows.isRecordArray(value)) {
        try {
          return { ...stored, arrow: Table.records(Table.widened(value)).chunks };
        } catch (error) {
          return refused(String(error));
        }
      }
      const encoded = Transfer.encode(value, limit);

      return Result.isFailure(encoded)
        ? refused(encoded.failure)
        : { ...stored, json: encoded.success };
    };

    const session: Cells.Session<Analysis.Cell> = {
      version: "Hurl " + version,
      run: (execution) => run(execution).pipe(Effect.map(done), provided),
      load: ({ name, text }) => Effect.sync(() => done(load(name, text))),
      export: ({ name, limit }) => Effect.sync(() => done(store(name, limit))),
      forget: (names) =>
        Effect.sync(() => names.forEach((name) => values.delete(name))),
      read: (name, _revision, accept) =>
        Effect.try({
          try: () => {
            const value = values.get(name);

            return value === undefined
              ? null
              : Table.sample(
                  Rows.isRecordArray(value) ? Table.widened(value) : value,
                  accept,
                );
          },
          catch: (error) =>
            new Backend.BackendError({
              message: error instanceof Error ? error.message : String(error),
            }),
        }),
    };

    return session;
  });

  const opened: Cells.Opened<Analysis.Cell> = {
    refine: (document) =>
      Effect.map(
        Effect.forEach(document, ({ id, code }) =>
          Effect.map(read(code), (cell) => [id, cell] as const),
        ),
        (cells) => (readings = new Map(cells)),
      ),
    launch: (context) =>
      launch(context).pipe(
        Effect.mapError(({ message }) => new Backend.BackendError({ message })),
        provided,
      ),
  };

  return opened;
});
