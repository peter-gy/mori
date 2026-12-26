/**
 * The worker thread that holds the C++ compiler.
 *
 * Every compile starts the compiler anew, so none sees anything of another. Its
 * WebAssembly module stays, with the machine code the JavaScript engine made of it.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodeWorker from "node:worker_threads";
import { Predicate, Schema } from "effect";
import * as Messages from "./messages.ts";
import * as Wasi from "./wasi.ts";

const compiler = new WebAssembly.Module(
  NodeFs.readFileSync(new URL("../../../../vendor/cpp/compiler.wasm", import.meta.url)),
);
const encoder = new TextEncoder();
const nothing = new Uint8Array();

/** Headers every program starts with, which cost little and give names their usual meaning. */
const common =
  "algorithm array cassert chrono cmath cstdint cstdio cstdlib cstring format functional iostream map numeric optional print set sstream string tuple unordered_map utility variant vector".split(
    " ",
  );

/**
 * What a program starts with, so a cell needs no `#include` for the library. The compiler
 * adds the headers of other names it knows. `everything` brings in all of them, which
 * takes a few milliseconds more.
 */
const prologue = (everything: boolean) =>
  (everything ? ["bits/stdc++.h"] : common)
    .concat("ftl/debug.h", "mori.h")
    .map((header) => `#include <${header}>\n`)
    .join("") + "using namespace std;\n";

const source = (units: ReadonlyArray<Messages.Unit>, everything: boolean) =>
  prologue(everything) +
  units
    .map(({ id, version, code, given }) => {
      const name = JSON.stringify(id);

      return `__mori_cell(${name}, "${version}", "${given.join(" ")}");\n#line 1 ${name}\n${code}\n`;
    })
    .join("") +
  "__mori_cell();\n";

const decodeDiagnostic = Schema.decodeUnknownOption(
  Schema.fromJsonString(Messages.Diagnostic),
);
const decodeExports = Schema.decodeUnknownSync(
  Schema.Struct({
    _start: Schema.declare((value): value is () => void => typeof value === "function"),
    memory: Schema.instanceOf(WebAssembly.Memory),
  }),
);
const decodeFacts = Schema.decodeUnknownSync(Schema.fromJsonString(Messages.Facts));
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

/**
 * The compiler's words under the name of this engine. It is a changed version of FTLC, whose
 * name and address its own messages carry.
 */
const plainly = (message: string) =>
  message
    .replace(/^ftlc: /, "")
    .replace(
      /^'(.+)' is not available on \S+ \(absent: [^)]*\): it has (.*)$/,
      "A notebook cannot call $1, because it has $2",
    )
    .replaceAll(/\bFTLC's\b/g, "this compiler's")
    .replaceAll(/\bFTLC\b/g, "this compiler");

const stopped = (message: string): Messages.Refusal => ({
  kind: "refused",
  diagnostics: [{ file: null, line: 0, col: 0, severity: "error", message, notes: [] }],
});

/** A compiler that has not started, with the files it will find. */
function prepare() {
  const files = new Map<string, Uint8Array>();
  const errors: Array<Uint8Array> = [];
  const wasi = Wasi.make(
    {
      args: [
        "c++",
        "-O1",
        // These end a cell with a message and a place, where C++ leaves it undefined.
        "-fsanitize=null,bounds,integer-divide-by-zero,return",
        "-fno-sanitize-recover=null,bounds,integer-divide-by-zero,return",
        "--diagnostics-format=json",
        "--notebook=/last,/next",
        "-o",
        "/notebook.wasm",
        "/notebook.cpp",
      ],
      files,
      write: (_stream, bytes) => errors.push(bytes),
    },
    () => memory,
  );
  const instance = new WebAssembly.Instance(
    compiler,
    Wasi.link(compiler, { wasi_snapshot_preview1: wasi }),
  );
  const { _start: start, memory } = decodeExports(instance.exports);

  return { files, errors, start };
}

/** The compiler of the next program, made while nobody waits for one. */
let next: ReturnType<typeof prepare> | null = null;

/** Compiles one program with the headers it seems to need, or with every one there is. */
function attempt(
  units: ReadonlyArray<Messages.Unit>,
  state: Uint8Array,
  everything: boolean,
): Messages.Outcome {
  const { files, errors, start } = next ?? prepare();
  let code = 0;

  next = null;
  files.set("/notebook.cpp", encoder.encode(source(units, everything)));
  files.set("/last", state);

  try {
    start();
  } catch (error) {
    if (!Predicate.isTagged(error, "Exit") || !Predicate.hasProperty(error, "code")) {
      return stopped(
        /stack|recursion/i.test(String(error))
          ? "This is nested too deeply for the C++ compiler, as a template that never ends is"
          : `The C++ compiler stopped on this program (${String(error)})`,
      );
    }
    code = Number(error.code);
  }

  const lines = text(Buffer.concat(errors)).split("\n");
  const diagnostics = lines.flatMap((line) => {
    const read = decodeDiagnostic(line);

    return read._tag === "Some"
      ? [{ ...read.value, message: plainly(read.value.message) }]
      : [];
  });

  if (code !== 0) {
    return diagnostics.some(({ severity }) => severity === "error")
      ? { kind: "refused", diagnostics }
      : stopped(`The C++ compiler stopped on this program: ${plainly(lines[0] ?? "")}`);
  }

  return {
    kind: "built",
    module: files.get("/notebook.wasm") ?? nothing,
    image: files.get("/next.image") ?? nothing,
    state: files.get("/next.state") ?? nothing,
    facts: decodeFacts(text(files.get("/next.json"))),
    diagnostics,
  };
}

/**
 * Compiles one program. One that fails could need a header nobody named, so it is tried
 * again with all of them, and only what that says counts.
 */
function compile(units: ReadonlyArray<Messages.Unit>, state: Uint8Array) {
  const outcome = attempt(units, state, false);

  return outcome.kind === "built" ? outcome : attempt(units, state, true);
}

const port = NodeWorker.parentPort;
const decodeRequest = Schema.decodeUnknownSync(Messages.Request);

port?.on("message", (message: unknown) => {
  const { id, units, state } = decodeRequest(message);

  port.postMessage({
    id,
    outcome: compile(units, state),
  } satisfies typeof Messages.Reply.Type);
  setImmediate(() => {
    next ??= prepare();
  });
});
