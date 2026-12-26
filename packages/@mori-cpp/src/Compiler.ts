/**
 * Compiles the cells of a notebook as one C++ program.
 *
 * A compile depends on the cells and on the places an earlier build gave out, and on
 * nothing else. So one compiler serves every notebook of the process, and asking twice
 * for the same program compiles it once, as when an edit is analyzed and then run.
 *
 * @example
 * ```ts
 * import * as Compiler from "./Compiler.ts";
 *
 * const units = [Compiler.unit("a", "int x = 6 * 7;"), Compiler.unit("b", "x")];
 * const outcome = await Compiler.compile(units, Compiler.nowhere);
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeWorker from "node:worker_threads";
import { Schema } from "effect";
import * as Messages from "./internal/messages.ts";

export type { Build, Diagnostic, Outcome, Unit } from "./internal/messages.ts";

/** The places of a program that no build came before. */
export const nowhere = new Uint8Array();

/** How many outcomes to remember. An edit and its run ask for the same one. */
const remembered = 16;

const digest = (...parts: ReadonlyArray<string | Uint8Array>) => {
  const hash = NodeCrypto.createHash("sha256");

  for (const part of parts) {
    hash.update(String(part.length) + ":").update(part);
  }

  return hash.digest("hex");
};

/** A cell's code as a part of a program. */
export const unit = (
  id: string,
  code: string,
  given: ReadonlyArray<string> = [],
): Messages.Unit => ({
  id,
  code,
  given,
  version: digest(code, ...given).slice(0, 16),
});

const decodeReply = Schema.decodeUnknownSync(Messages.Reply);

interface Running {
  readonly worker: NodeWorker.Worker;
  readonly waiting: Map<number, (outcome: Messages.Outcome) => void>;
}

let running: Running | null = null;
let serial = 0;
const outcomes = new Map<string, Promise<Messages.Outcome>>();

/** The compiler's worker, which starts with the first compile and does not keep the process alive. */
function start(): Running {
  if (running !== null) {
    return running;
  }
  const worker = new NodeWorker.Worker(
    new URL("internal/compiler.ts", import.meta.url),
  );
  const started: Running = { worker, waiting: new Map() };
  let reason = "The C++ compiler's worker ended";

  worker.on("message", (message: unknown) => {
    const { id, outcome } = decodeReply(message);

    started.waiting.get(id)?.(outcome);
    started.waiting.delete(id);
    if (started.waiting.size === 0) {
      worker.unref();
    }
  });
  worker.on("error", (error: Error) => {
    reason = error.message;
  });
  worker.on("exit", () => {
    if (running === started) {
      running = null;
    }
    for (const answer of started.waiting.values()) {
      answer({
        kind: "refused",
        diagnostics: [
          {
            file: null,
            line: 0,
            col: 0,
            severity: "error",
            message: reason,
            notes: [],
          },
        ],
      });
    }
  });
  running = started;

  return started;
}

let asked = 0;

/** How many programs were compiled because someone asked for them, which tests count. */
export const compiled = () => asked;

/** Compiles `units`, in order, over the places in `state`. */
export function compile(
  units: ReadonlyArray<Messages.Unit>,
  state: Uint8Array,
  warmUp = false,
): Promise<Messages.Outcome> {
  const key = digest(state, ...units.flatMap(({ id, version }) => [id, version]));
  const known = outcomes.get(key);

  if (known !== undefined) {
    outcomes.delete(key);
    outcomes.set(key, known);

    return known;
  }
  if (!warmUp) {
    asked += 1;
  }
  const { worker, waiting } = start();
  const id = ++serial;
  const { promise, resolve } = Promise.withResolvers<Messages.Outcome>();

  waiting.set(id, resolve);
  worker.ref();
  worker.postMessage({ id, units, state } satisfies typeof Messages.Request.Type);
  outcomes.set(key, promise);
  for (const oldest of outcomes.keys()) {
    if (outcomes.size <= remembered) {
      break;
    }
    outcomes.delete(oldest);
  }

  return promise;
}

/** Programs that use much of the compiler, so the JavaScript engine makes it fast. */
const exercises = Array.from({ length: 24 }, (_, turn) =>
  [
    'auto step = slider("Step", 0, 10);',
    `map<string, vector<double>> all; for (int i = 0; i < ${turn + 3}; i++) all[to_string(i)].push_back(i * step);`,
    "struct Row { string name; double value; }; vector<Row> rows; for (auto& [k, v] : all) rows.push_back({k, v[0]}); rows",
    'plot(all["0"], "Values"); stat("Rows", rows.size()); println("{}", rows.size());',
  ].map((code, at) => unit(`exercise ${at}`, code, at === 0 ? ["step"] : [])),
);
let warming = false;

/**
 * Compiles a few programs while nobody waits, once per process.
 *
 * The first compiles take several times as long as later ones, until the JavaScript engine
 * has optimized the compiler. They stop as soon as someone asks for a real one.
 */
export async function warm(): Promise<void> {
  if (warming) {
    return;
  }
  warming = true;
  for (const units of exercises) {
    if ((running?.waiting.size ?? 0) > 0) {
      await Promise.race(outcomes.values());
    }
    await compile(units, nowhere, true);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 20).unref();
    });
  }
}
