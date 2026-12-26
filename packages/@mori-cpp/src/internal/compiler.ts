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
import { Schema } from "effect";
import * as Messages from "./messages.ts";
import * as Wasi from "./wasi.ts";

const compiler = new WebAssembly.Module(
  NodeFs.readFileSync(new URL("../../../../vendor/cpp/compiler.wasm", import.meta.url)),
);
const encoder = new TextEncoder();
const nothing = new Uint8Array();

/** What every program starts with, so a cell needs no `#include` for the library. */
const prologue = `#include <bits/stdc++.h>
#include <ftl/debug.h>
#include <mori.h>
using namespace std;
`;

const source = (units: ReadonlyArray<Messages.Unit>) =>
  prologue +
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
const decodeFacts = Schema.decodeUnknownSync(Schema.fromJsonString(Messages.Facts));
const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

const stopped = (message: string): Messages.Refusal => ({
  kind: "refused",
  diagnostics: [{ file: null, line: 0, col: 0, severity: "error", message, notes: [] }],
});

/** Compiles one program. */
function compile(
  units: ReadonlyArray<Messages.Unit>,
  state: Uint8Array,
): Messages.Outcome {
  const files = new Map([
    ["/notebook.cpp", encoder.encode(source(units))],
    ["/last", state],
  ]);
  const errors: Array<Uint8Array> = [];
  let memory: WebAssembly.Memory | undefined;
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
    () => {
      if (memory === undefined) {
        throw new Error("The compiler has no memory yet");
      }

      return memory;
    },
  );
  const { exports } = new WebAssembly.Instance(
    compiler,
    Wasi.link(compiler, { wasi_snapshot_preview1: wasi }),
  );
  let code = 0;

  if (!(exports.memory instanceof WebAssembly.Memory)) {
    throw new Error("The compiler exports no memory");
  }
  memory = exports.memory;

  try {
    (exports._start as () => void)();
  } catch (error) {
    if (!(error instanceof Wasi.Exit)) {
      return stopped(`The C++ compiler stopped on this program (${String(error)})`);
    }
    ({ code } = error);
  }

  const lines = text(Buffer.concat(errors)).split("\n");
  const diagnostics = lines.flatMap((line) => {
    const read = decodeDiagnostic(line);

    return read._tag === "Some" ? [read.value] : [];
  });

  if (code !== 0) {
    return diagnostics.some(({ severity }) => severity === "error")
      ? { kind: "refused", diagnostics }
      : stopped(`The C++ compiler stopped on this program: ${lines[0] ?? ""}`);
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

const port = NodeWorker.parentPort;
const decodeRequest = Schema.decodeUnknownSync(Messages.Request);

port?.on("message", (message: unknown) => {
  const { id, units, state } = decodeRequest(message);

  port.postMessage({
    id,
    outcome: compile(units, state),
  } satisfies typeof Messages.Reply.Type);
});
