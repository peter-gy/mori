/**
 * Finds and runs the `hurl` and `hurlfmt` binaries.
 *
 * [Hurl](https://hurl.dev) is a command line HTTP client that runs requests written
 * in plain text files and checks their responses. {@link locate} finds its binaries in
 * a directory given explicitly or on `PATH`. {@link parse} reads a cell's
 * syntax tree with `hurlfmt --out json`, and {@link run} runs one cell's entries with
 * `hurl --report-json`, which reports each request, response, capture, and assert
 * with the response bodies beside them.
 *
 * Every process runs with a cleared environment, so `HURL_*` variables and the
 * user's Hurl configuration never reach a cell, and its scope ends the process.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as Hurl from "@mori/hurl/Hurl";
 *
 * const program = Effect.gen(function* () {
 *   const binaries = yield* Hurl.locate();
 *   const parsed = yield* Hurl.parse(binaries, "GET https://example.org\nHTTP 200\n");
 * }).pipe(Effect.provide(Hurl.platform));
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as NodeFileSystem from "@effect/platform-node-shared/NodeFileSystem";
import * as NodePlatformPath from "@effect/platform-node-shared/NodePath";
import * as NodeChildProcessSpawner from "@effect/platform-node-shared/NodeChildProcessSpawner";
import { Duration, Effect, FileSystem, Layer, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import * as Transfer from "@mori/core/Transfer";

/** Hurl is not installed where mori looks for it. */
class HurlMissing extends Schema.TaggedError<HurlMissing>()("@mori/hurl/HurlMissing", {
  message: Schema.String,
}) {}

/** Hurl could not run, or answered something mori cannot read. */
class HurlError extends Schema.TaggedError<HurlError>()("@mori/hurl/HurlError", {
  message: Schema.String,
}) {}

/** How to install Hurl, as a message names it. */
export const installHint =
  "Run mori through `pixi run` in the mori repository, which provides the Hurl that pixi.lock pins.";

/** The bytes of one response's body, past which the request fails. */
export const maxBodyBytes = 32 * 1024 * 1024;

/** The bytes kept from the end of what a process logs, where Hurl writes its errors. */
const maxLogBytes = 1024 * 1024;

/** How long a process that was asked to end has before it is killed. */
const forceKillAfter = "2 seconds";

/** The paths of the two binaries. */
export interface Binaries {
  readonly hurl: string;
  readonly hurlfmt: string;
}

/** The services the processes and files of a run need on Node. */
export const platform = NodeChildProcessSpawner.layer.pipe(
  Layer.provideMerge(Layer.merge(NodeFileSystem.layer, NodePlatformPath.layer)),
);

const executable = (path: string) => {
  try {
    NodeFs.accessSync(path, NodeFs.constants.X_OK);
    return NodeFs.statSync(path).isFile();
  } catch {
    return false;
  }
};

/** The binaries on `PATH`. */
function onPath(): Binaries | undefined {
  for (const directory of (process.env.PATH ?? "").split(NodePath.delimiter)) {
    const found = {
      hurl: NodePath.join(directory, "hurl"),
      hurlfmt: NodePath.join(directory, "hurlfmt"),
    };

    if (directory !== "" && executable(found.hurl) && executable(found.hurlfmt)) {
      return found;
    }
  }
  return undefined;
}

/** The binaries in `directory`, or on `PATH` without one, or undefined when absent. */
export function find(directory?: string): Binaries | undefined {
  if (directory !== undefined) {
    const found = {
      hurl: NodePath.join(directory, "hurl"),
      hurlfmt: NodePath.join(directory, "hurlfmt"),
    };

    return executable(found.hurl) && executable(found.hurlfmt) ? found : undefined;
  }
  return onPath();
}

/** {@link find}, failing with {@link HurlMissing} when Hurl is not installed. */
export const locate = (directory?: string) =>
  Effect.suspend(() => {
    const found = find(directory);

    return found === undefined
      ? Effect.fail(
          new HurlMissing({
            message:
              (directory === undefined
                ? "Hurl is not installed. "
                : `No hurl and hurlfmt in ${directory}. `) + installHint,
          }),
        )
      : Effect.succeed(found);
  });

/**
 * The environment every process starts with: the search path, the locale, the proxy
 * and certificate settings curl reads, and a configuration home of mori's own.
 */
function environment(home: string) {
  const kept = [
    "PATH",
    "LANG",
    "LC_ALL",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "CURL_CA_BUNDLE",
  ];

  return {
    ...Object.fromEntries(
      kept.flatMap((name) => {
        const value = process.env[name];
        return value === undefined ? [] : [[name, value]];
      }),
    ),
    HOME: home,
    XDG_CONFIG_HOME: home,
    NO_COLOR: "1",
  };
}

/** What a process wrote and how it exited. */
interface Ended {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Runs a command to its end, collecting its output and the end of its log. Interruption
 * ends the process. `running` receives its id, and null once it ended.
 */
const execute = (
  command: ChildProcess.Command,
  running: (pid: number | null) => void = () => undefined,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      // Added before the process, so it runs after the process was ended.
      yield* Effect.addFinalizer(() => Effect.sync(() => running(null)));
      const handle = yield* spawner.spawn(command);

      running(Number(handle.pid));
      const [stdout, stderr, code] = yield* Effect.all(
        [
          Stream.mkString(Stream.decodeText(handle.stdout)),
          Stream.runFold(
            Stream.decodeText(handle.stderr),
            () => "",
            (log, text) => (log + text).slice(-maxLogBytes),
          ),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      const ended: Ended = { code: Number(code), stdout, stderr };

      return ended;
    }),
  ).pipe(Effect.mapError((cause) => new HurlError({ message: cause.message })));

const Value = Schema.Unknown;

/** A request option as `hurlfmt` writes it, such as `{"name":"variable","value":"n=1"}`. */
const Option = Schema.Struct({
  name: Schema.String,
  value: Schema.optionalKey(Value),
  unit: Schema.optionalKey(Schema.String),
});

/** One entry of a parsed file, keeping what mori reads of it. */
export const Entry = Schema.Struct({
  request: Schema.Struct({
    method: Schema.String,
    url: Schema.String,
    body: Schema.optionalKey(
      Schema.Struct({ type: Schema.String, value: Schema.optionalKey(Value) }),
    ),
    options: Schema.optionalKey(Schema.Array(Option)),
  }),
  response: Schema.optionalKey(
    Schema.Struct({
      captures: Schema.optionalKey(
        Schema.Array(Schema.Struct({ name: Schema.String })),
      ),
      /** A bare placeholder, `== {{x}}`, is a predicate value of the name alone. */
      asserts: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            predicate: Schema.Struct({ value: Schema.optionalKey(Value) }),
          }),
        ),
      ),
    }),
  ),
});
export type Entry = typeof Entry.Type;

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json));
const decodeEntries = Schema.decodeUnknownEffect(
  Schema.Struct({ entries: Schema.Array(Entry) }),
);

/** Every string a JSON value holds, keys aside. */
const strings = (value: Schema.Json): ReadonlyArray<string> =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(strings)
      : value !== null && typeof value === "object"
        ? Object.values(value).flatMap(strings)
        : [];

/** Where `hurlfmt` or `hurl` found a problem, in a file of one cell. */
export interface Problem {
  readonly message: string;
  /** Zero-based line and UTF-16 column, or null when the message names no place. */
  readonly line: number | null;
  readonly column: number | null;
}

/**
 * Reads the first problem from Hurl's error format: its title, then what the caret
 * line or the `actual` and `expected` lines say about it.
 *
 * ```text
 * error: Parsing literal
 *   --> -:2:10
 *    |
 *  2 | HTTP 2000x
 *    |          ^ expecting 'line_terminator'
 * ```
 */
export function problem(text: string): Problem {
  const lines = text.split("\n");
  const first = lines.find((line) => line.trim() !== "")?.trim() ?? "";
  const title = first.replace(/^error:\s*/, "");
  const place = /-->\s+\S*?:(\d+):(\d+)/.exec(text);
  const caret = /^\s*\|\s*\^+\s*(.+)$/m.exec(text)?.[1]?.trim();
  const compared = lines.flatMap((line) => {
    const found = /^\s*\|\s+(actual|expected):\s+(.+)$/.exec(line);
    return found === null ? [] : [`${found[1]} ${found[2]?.trim() ?? ""}`];
  });
  const detail = caret ?? (compared.length > 0 ? compared.join(", ") : undefined);
  const message =
    [title, detail].filter((part) => part !== undefined && part !== "").join(": ") ||
    "Hurl failed without a message";

  return {
    message,
    line: place === null ? null : Number(place[1]) - 1,
    column: place === null ? null : Math.max(0, Number(place[2]) - 1),
  };
}

/** A cell's entries, or the problem that keeps it from parsing. */
export type Parsed =
  | {
      readonly kind: "parsed";
      readonly entries: ReadonlyArray<Entry>;
      /**
       * Every string value of the entries, such as a URL, a header value, a body, or
       * an assert's expected value, with templates as the source spells them. Hurl
       * leaves comments out of them.
       */
      readonly strings: ReadonlyArray<string>;
    }
  | { readonly kind: "invalid"; readonly problem: Problem };

const answered = (cause: Schema.SchemaError) =>
  new HurlError({ message: "hurlfmt answered " + cause.message });

/** Parses Hurl source with `hurlfmt --out json`. */
export const parse = (binaries: Binaries, code: string) =>
  Effect.gen(function* () {
    const ended = yield* execute(
      ChildProcess.make(binaries.hurlfmt, ["--out", "json", "--no-color"], {
        env: environment(NodePath.dirname(binaries.hurlfmt)),
        extendEnv: false,
        forceKillAfter,
        stdin: { stream: Stream.make(new TextEncoder().encode(code)) },
      }),
    );

    if (ended.code !== 0) {
      const parsed: Parsed = { kind: "invalid", problem: problem(ended.stderr) };
      return parsed;
    }
    const tree = yield* decodeJson(ended.stdout).pipe(Effect.mapError(answered));
    const decoded = yield* decodeEntries(tree).pipe(Effect.mapError(answered));
    const parsed: Parsed = {
      kind: "parsed",
      entries: decoded.entries,
      strings: strings(tree),
    };

    return parsed;
  });

/** The installed Hurl's version, such as `8.1.0`. */
export const version = (binaries: Binaries) =>
  execute(
    ChildProcess.make(binaries.hurl, ["--version"], {
      env: environment(NodePath.dirname(binaries.hurl)),
      extendEnv: false,
      forceKillAfter,
    }),
  ).pipe(Effect.map((ended) => /^hurl (\S+)/.exec(ended.stdout)?.[1] ?? "unknown"));

const Header = Schema.Struct({ name: Schema.String, value: Schema.String });

/** One HTTP exchange of an entry, as the JSON report records it. */
export const Call = Schema.Struct({
  request: Schema.Struct({
    method: Schema.String,
    url: Schema.String,
    headers: Schema.Array(Header),
  }),
  response: Schema.Struct({
    status: Schema.Number,
    http_version: Schema.String,
    headers: Schema.Array(Header),
    /** The response body's file, relative to the report directory. */
    body: Schema.optionalKey(Schema.String),
  }),
  timings: Schema.Struct({
    begin_call: Schema.String,
    end_call: Schema.String,
    /** Microseconds, as are the other phases. */
    total: Schema.Number,
    name_lookup: Schema.Number,
    connect: Schema.Number,
    app_connect: Schema.Number,
    pre_transfer: Schema.Number,
    start_transfer: Schema.Number,
  }),
});
export type Call = typeof Call.Type;

/**
 * A value Hurl reads as a variable. An integer that a JavaScript number would round is a
 * bigint, since Hurl holds and sends every digit of it.
 */
export type Json =
  | string
  | number
  | bigint
  | boolean
  | null
  | ReadonlyArray<Json>
  | { readonly [name: string]: Json };
const Json: Schema.Codec<Json> = Schema.Union([
  Schema.String,
  Schema.Number,
  Schema.BigInt,
  Schema.Boolean,
  Schema.Null,
  Schema.Array(Schema.suspend(() => Json)),
  Schema.Record(
    Schema.String,
    Schema.suspend(() => Json),
  ),
]);

/** Whether a value is one Hurl reads as a variable. */
export const isJson = Schema.is(Json);

/** The JSON text of a value, with every digit of its integers. */
export const jsonText = (value: Json): string =>
  JSON.stringify(value, (_, item: unknown) =>
    typeof item === "bigint" ? JSON.rawJSON(String(item)) : item,
  );

/** One entry's result. */
const EntryResult = Schema.Struct({
  index: Schema.Number,
  calls: Schema.Array(Call),
  captures: Schema.Array(Schema.Struct({ name: Schema.String, value: Json })),
  asserts: Schema.Array(
    Schema.Struct({
      line: Schema.Number,
      success: Schema.Boolean,
      message: Schema.optionalKey(Schema.String),
    }),
  ),
  curl_cmd: Schema.String,
});
type EntryResult = typeof EntryResult.Type;

const decodeEntryResults = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ entries: Schema.Array(EntryResult) })),
);
const decodeReport = (text: string) =>
  Effect.flatMap(
    Effect.try({
      try: () => JSON.parse(text, Transfer.integers) as unknown,
      catch: (error) => new HurlError({ message: String(error) }),
    }),
    decodeEntryResults,
  );

/** What one run of a cell needs. */
export interface Request {
  /** The cell's Hurl source. */
  readonly code: string;
  /** The directory request body files resolve against and must lie in. */
  readonly root: string;
  /** The runtime's private directory, which holds its cookie jar. */
  readonly directory: string;
  readonly variables: ReadonlyMap<string, Json>;
  /** Values Hurl redacts from its own messages and logs. */
  readonly secrets: ReadonlyMap<string, string>;
  /** The longest a request may take, which an entry's `max-time` option overrides. */
  readonly timeout: Duration.Duration;
  /** Receives the id of the process that runs, which leads a group, then null. */
  readonly running: (pid: number | null) => void;
}

/** How a run ended, with the body of the last response it received. */
interface Report {
  /** Hurl's exit code: 0, 3 for a runtime error, 4 for a failed assert. */
  readonly code: number;
  readonly stderr: string;
  readonly entries: ReadonlyArray<EntryResult>;
  /** The last response's body, or undefined when it had none. */
  readonly body: Uint8Array | undefined;
}

/**
 * A variables file line, or undefined for a string with a line break, which only the
 * command line carries.
 *
 * Hurl infers a variable's type from its text, so strings are quoted, and lists and
 * objects pass as their JSON text, a string, which a JSON body reads inside quotes.
 */
function variableText(value: Json): string {
  if (typeof value === "string") {
    return '"' + value + '"';
  }
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    !Number.isSafeInteger(value)
  ) {
    // Hurl would send the exponent as it is, and writes a double this large in full.
    return BigInt(value) + ".0";
  }
  if (value === null || typeof value !== "object") {
    return String(value);
  }
  return '"' + jsonText(value) + '"';
}

/** Runs a cell's entries, sharing the runtime's cookie jar. */
export const run = (binaries: Binaries, request: Request) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const work = yield* fs.makeTempDirectoryScoped({
        directory: request.directory,
        prefix: "run-",
      });
      const file = NodePath.join(work, "cell.hurl");
      const variables = NodePath.join(work, "variables.env");
      const secrets = NodePath.join(work, "secrets.env");
      const report = NodePath.join(work, "report");
      const jar = NodePath.join(request.directory, "cookies.txt");
      // Hurl writes the jar in place as it ends, so a process that is cancelled then
      // leaves part of one. It writes another file, which replaces the jar once whole.
      const written = NodePath.join(work, "cookies.txt");
      const lines = [...request.variables].map(
        ([name, value]) => [name, variableText(value)] as const,
      );

      yield* fs.writeFileString(file, request.code, { mode: 0o600 });
      yield* fs.writeFileString(
        variables,
        lines
          .flatMap(([name, text]) => (/[\r\n]/.test(text) ? [] : [`${name}=${text}\n`]))
          .join(""),
        { mode: 0o600 },
      );
      yield* fs.writeFileString(
        secrets,
        [...request.secrets].map(([name, value]) => `${name}=${value}\n`).join(""),
        { mode: 0o600 },
      );
      if (!(yield* fs.exists(jar))) {
        yield* fs.writeFileString(jar, "", { mode: 0o600 });
      }

      const ended = yield* execute(
        ChildProcess.make(
          binaries.hurl,
          [
            "--no-output",
            "--no-color",
            "--report-json",
            report,
            "--variables-file",
            variables,
            "--secrets-file",
            secrets,
            ...lines.flatMap(([name, text]) =>
              /[\r\n]/.test(text) ? ["--variable", `${name}=${text}`] : [],
            ),
            "--cookie",
            jar,
            "--cookie-jar",
            written,
            "--file-root",
            request.root,
            "--max-time",
            `${Math.max(1, Math.ceil(Duration.toMillis(request.timeout)))}ms`,
            "--max-filesize",
            String(maxBodyBytes),
            file,
          ],
          {
            cwd: request.root,
            env: environment(request.directory),
            extendEnv: false,
            stdin: "ignore",
            forceKillAfter,
          },
        ),
        request.running,
      );

      if (yield* fs.exists(written)) {
        yield* fs.rename(written, jar);
      }
      const results = NodePath.join(report, "report.json");

      if (!(yield* fs.exists(results))) {
        const failed: Report = {
          code: ended.code,
          stderr: ended.stderr,
          entries: [],
          body: undefined,
        };
        return failed;
      }
      const reported = yield* decodeReport(yield* fs.readFileString(results)).pipe(
        Effect.mapError(
          (cause) => new HurlError({ message: "hurl reported " + cause.message }),
        ),
      );
      const entries = reported.flatMap((result) => result.entries);
      const path = entries.flatMap((entry) => entry.calls).at(-1)?.response.body;
      const done: Report = {
        code: ended.code,
        stderr: ended.stderr,
        entries,
        body:
          path === undefined
            ? undefined
            : yield* fs.readFile(NodePath.join(report, path)),
      };

      return done;
    }),
  ).pipe(
    Effect.mapError((cause) =>
      cause._tag === "@mori/hurl/HurlError"
        ? cause
        : new HurlError({ message: cause.message }),
    ),
  );
