/**
 * One C++ runtime's session: the worker that holds its program, and the build each run
 * hands it.
 *
 * The program of a run is made of the cells it evaluates, the cells whose values live, with
 * the code that made them, and the rest of the document. It is compiled once per run, and
 * not at all when no code changed, as when someone moves a slider.
 *
 * @module
 */
import type * as Cells from "@mori/core/Cells";
import * as Worker from "@mori/core/Worker";
import type * as Graph from "@mori/core/Graph";
import * as Transfer from "@mori/core/Transfer";
import { Effect, Result, Schema } from "effect";
import * as Compiler from "../Compiler.ts";
import * as Program from "../Program.ts";
import * as Reader from "../Reader.ts";
import { Solved } from "./messages.ts";
import type { Question, Task } from "./messages.ts";
import * as Values from "./values.ts";

const url = new URL("program.ts", import.meta.url);

/** Whether an error says that the program has no room for its variables. */
const isFull = ({ message }: Graph.Diagnostic) =>
  message.includes("the variables of a notebook share");

/** How long a cell may go on after an interrupt. Its values are saved, so not long. */
const grace = 100;

/** A cell with what the worker gets for it. */
interface Sent extends Reader.Cell {
  readonly task?: typeof Task.Type;
  readonly program?: unknown;
}

/** The name scratch code goes by in a program, which no cell can have. */
const scratch = "scratch code";

const decodeSolved = Schema.decodeUnknownSync(Schema.fromJsonString(Solved));

const same = (
  left: ReadonlyArray<Compiler.Unit>,
  right: ReadonlyArray<Compiler.Unit>,
) =>
  left.length === right.length &&
  left.every(({ id, version }, at) => {
    const other = right[at];

    return other?.id === id && other.version === version;
  });

/** An import whose data cannot become a C++ value. */
const refusal = (message: string): Cells.Done => ({
  updated: [],
  result: {
    status: "failed",
    name: "TransferError",
    message,
    traceback: "TransferError: " + message,
    range: null,
  },
});

const cancelled: Cells.Done = { updated: [], result: { status: "cancelled" } };

const definitionOf = (of: Compiler.Build, name: string) =>
  of.facts.definitions.find((definition) => definition.name === name);

/** The words of a C++ type or of code. */
const words = (text: string) => text.match(/\w+/g) ?? [];

/** A type whose values lead to code, which goes when its cell changes. */
const leadsToCode = /\(|\bfunction</;

/**
 * The cells of `live` whose values are made of something that the `changed` cells define
 * differently in `next`, also through a cell between them. A changed cell comes with the
 * macros that it had or has.
 */
function staleValues(
  last: Compiler.Build,
  next: Compiler.Build,
  changed: ReadonlyMap<string, ReadonlyArray<string>>,
  live: ReadonlyArray<Program.Part>,
): ReadonlyArray<string> {
  const stale = new Set<string>();
  /** Types, templates and constants that mean something else now. */
  const shapes = new Set<string>();
  const functions = new Set<string>();
  /** Macros, which only the text of a cell mentions. */
  const macros = new Set<string>();
  const takeNames = (id: string) => {
    for (const { facts } of [last, next]) {
      for (const { cell, name, kind } of facts.definitions) {
        if (facts.cells[cell]?.id === id && kind !== "variable") {
          (kind === "function" ? functions : shapes).add(name);
        }
      }
    }
  };

  for (const [id, names] of changed) {
    takeNames(id);
    names.forEach((name) => macros.add(name));
  }
  for (let more = true; more;) {
    more = false;
    for (const { id, cell } of live) {
      if (stale.has(id) || changed.has(id)) {
        continue;
      }
      const at = next.facts.cells.findIndex((known) => known.id === id);
      const used = next.facts.uses.flatMap(([user, , name]) =>
        user === at ? [name] : [],
      );
      const own = next.facts.definitions.flatMap((definition) =>
        definition.cell === at && definition.type !== undefined
          ? [definition.type]
          : [],
      );
      const moved = used.some((name) => {
        const [was, is] = [definitionOf(last, name), definitionOf(next, name)];

        return was?.kind === "variable" && is?.type !== was.type;
      });

      if (
        moved ||
        used.some((name) => shapes.has(name)) ||
        [...cell.mentions].some((name) => macros.has(name)) ||
        own.some((type) =>
          words(type).some(
            (word) => shapes.has(word) && definitionOf(last, word) !== undefined,
          ),
        ) ||
        (used.some((name) => functions.has(name)) &&
          own.some((type) => leadsToCode.test(type)))
      ) {
        stale.add(id);
        takeNames(id);
        cell.macros.forEach((name) => macros.add(name));
        more = true;
      }
    }
  }

  return [...stale];
}

/** The names of variables without a value that running the cell `id` would read. */
function missing(
  { facts }: Compiler.Build,
  id: string,
  has: (id: string) => boolean,
): ReadonlyArray<string> {
  const reached = new Set([facts.cells.findIndex((cell) => cell.id === id)]);
  const names = new Set<string>();

  for (const at of reached) {
    for (const [user, owner, name] of facts.uses) {
      if (user !== at) {
        continue;
      }
      const variable = facts.definitions.some(
        (definition) => definition.name === name && definition.kind === "variable",
      );

      if (variable && !has(facts.cells[owner]?.id ?? "")) {
        names.add(name);
      }
      reached.add(owner);
    }
  }

  return [...names];
}

/** Starts the worker of one runtime, which closing the scope stops. */
/** The program of one runtime, which can take a cell back and look for an input. */
export interface Session extends Cells.Session<Reader.Cell> {
  readonly assign: (commit: Cells.Commit<Reader.Cell>) => Effect.Effect<void>;
  readonly trials: Cells.Trials<Reader.Cell>;
  readonly solve: (question: Cells.Question) => Effect.Effect<Cells.Solved | null>;
}

export const launch = (context: Cells.Launch<Reader.Cell>) => {
  void Compiler.warm();

  return start(context);
};

const start = (context: Cells.Launch<Reader.Cell>) =>
  Effect.map(
    Worker.session<Sent>({
      url,
      grace,
      context: { ...context, cells: new Map() },
      compile: ({ cell }) =>
        cell.task === undefined
          ? null
          : { source: JSON.stringify(cell.task), payload: cell.program },
    }),
    (worker): Session => {
      /** The program the worker has, and its number. */
      let adopted: Program.Assembly = {
        build: null,
        asked: [],
        units: [],
        errors: new Map(),
        skipped: new Set(),
      };
      let serial = 0;
      let last: { readonly serial: number; readonly of: Program.Assembly } | null =
        null;
      /** Builds that the worker may not have taken over, since their run was cancelled. */
      let missed: ReadonlyArray<{
        readonly serial: number;
        readonly build: Compiler.Build;
      }> = [];
      /** The code of each cell whose values live. */
      const live = new Map<string, Program.Part>();
      let document: ReadonlyArray<Program.Part> = [];
      let planned: Program.Assembly = adopted;

      const assemble = async (parts: ReadonlyArray<Program.Part>) => {
        // The same program again needs no compiler, and keeps the worker's build.
        const asked = Program.membersOf(parts).map(Program.unitOf);

        return adopted.build !== null && same(asked, adopted.asked)
          ? adopted
          : Program.assemble(parts, adopted.build?.state ?? Compiler.nowhere);
      };

      /** Live cells whose values `next` could no longer read, as after a type changed. */
      const outdated = (next: Compiler.Build): ReadonlyArray<string> => {
        const { build, units } = adopted;

        if (build === null || next === build) {
          return [];
        }
        const before = new Map(units.map(({ id, version }) => [id, version]));
        const changed = new Map(
          planned.units.flatMap(({ id, version }) =>
            before.has(id) && before.get(id) !== version
              ? [
                  [
                    id,
                    [live.get(id), document.find((part) => part.id === id)].flatMap(
                      (part) => part?.cell.macros ?? [],
                    ),
                  ] as const,
                ]
              : [],
          ),
        );

        return staleValues(build, next, changed, [...live.values()]);
      };

      /** The declarations of the values that other engines handed over, by name. */
      const imports = new Map<string, Values.Incoming>();
      /** A document with the declarations of the imports whose data has arrived. */
      const resolved = (parts: ReadonlyArray<Program.Part>) =>
        parts.map((part) => {
          const { form } = part.cell;
          const known = form?.kind === "load" ? imports.get(form.name) : undefined;

          return known === undefined ? part : { ...part, code: known.code };
        });
      /** The cells the current run evaluates. */
      let running: ReadonlySet<string> = new Set();
      /**
       * Starts the runtime over when only the places of earlier builds leave no room for the
       * program. Texts keep their place for good, since a pointer to one can live on.
       */
      const renew = async (extra: ReadonlyArray<Program.Part>) => {
        const full = [...planned.errors.values()].flat().some(isFull);

        if (full && adopted.build !== null) {
          const alone = await Program.assemble(
            [...resolved(document), ...extra],
            Compiler.nowhere,
          );

          if (![...alone.errors.values()].flat().some(isFull)) {
            context.reset(
              "The texts and variables of earlier versions of the cells filled the memory of the program, so it started over. Run the document again",
            );
          }
        }
      };
      const plan = async (extra: ReadonlyArray<Program.Part> = []) => {
        planned = await assemble([
          ...resolved(document).map((part) => {
            const made = running.has(part.id) ? undefined : live.get(part.id);
            // A name that another cell defines by now is no longer the old code's.
            const taken =
              made !== undefined &&
              made.code !== part.code &&
              document.some(
                ({ id, cell }) =>
                  id !== part.id &&
                  cell.defs.some((name) => made.cell.defs.includes(name)),
              );

            return made === undefined || taken ? part : made;
          }),
          ...extra,
        ]);
        await renew(extra);
      };

      /** How often the session was interrupted. */
      let interrupts = 0;
      /** Plans within an execution, and tells whether it was interrupted meanwhile. */
      const planWithin = (extra?: ReadonlyArray<Program.Part>) =>
        Effect.promise(async () => {
          const before = interrupts;

          await plan(extra);

          return interrupts !== before;
        });

      /** Runs the part `id` of the planned program with `send`. */
      const evaluate = Effect.fnUntraced(function* (
        part: Program.Part,
        execution: Omit<Cells.Execution<Reader.Cell>, "id" | "cell" | "code">,
        incoming?: { readonly name: string; readonly bytes: Uint8Array },
        send: Worker.Session<Sent>["run"] = worker.run,
      ) {
        const { id, cell } = part;
        const { build, errors } = planned;
        const [error] = errors.get(id) ?? [];

        if (build === null || !build.facts.cells.some((known) => known.id === id)) {
          const message = error?.message ?? "The cell is not part of the program";

          return {
            updated: [],
            result: {
              status: "failed",
              name: "Compile error",
              message,
              traceback: message,
              range: error?.range ?? null,
            },
          } satisfies Cells.Done;
        }
        if (last?.of !== planned) {
          serial += 1;
          last = { serial, of: planned };
        }
        const drop = outdated(build);
        const absent = missing(
          build,
          id,
          (owner) =>
            owner === id ||
            (live.has(owner) &&
              !drop.includes(owner) &&
              planned.units.some(
                (unit) =>
                  unit.id === owner &&
                  unit.version === Program.unitOf(live.get(owner) ?? part).version,
              )),
        );

        if (absent.length > 0) {
          const message = `${absent.join(" and ")} lost ${absent.length > 1 ? "their values" : "its value"} because something ${absent.length > 1 ? "they are" : "it is"} made of changed. Run the cell that defines ${absent.length > 1 ? "them" : "it"} again`;

          return {
            updated: [],
            result: {
              status: "failed",
              name: "No value",
              message,
              traceback: message,
              range: null,
            },
          } satisfies Cells.Done;
        }
        const program = {
          serial: last.serial,
          build,
          versions: planned.units.map((unit) => [unit.id, unit.version] as const),
          missed,
        };
        const done = yield* send({
          ...execution,
          id,
          code: part.code,
          cell: {
            ...cell,
            task: {
              cell: id,
              drop,
              lives: cell.lives.flatMap(({ name, label }) => {
                const json = execution.live.get(name);

                return json === undefined ? [] : [[label, name, json] as const];
              }),
              // The cell also defines the type of the value, so its names do not say which.
              fill: incoming?.name ?? null,
            },
            program:
              incoming === undefined
                ? program
                : { ...program, incoming: incoming.bytes },
          },
        });

        const versions = new Map(program.versions);

        // What another version made went first, also when the run was cancelled after that.
        for (const [gone, made] of live) {
          if (
            drop.includes(gone) ||
            versions.get(gone) !== Program.unitOf(made).version
          ) {
            live.delete(gone);
          }
        }
        adopted = planned;
        missed =
          done.result.status !== "cancelled"
            ? []
            : missed.some((earlier) => earlier.serial === program.serial)
              ? missed
              : [...missed, { serial: program.serial, build }];
        if (done.result.status === "succeeded" && id !== scratch) {
          live.set(id, part);
        } else {
          live.delete(id);
        }

        return done;
      });

      const run = Effect.fnUntraced(function* (
        execution: Cells.Execution<Reader.Cell>,
      ) {
        // The part as the document has it. The compiler's reading of the same code could
        // put the cells in another order, which would be another program.
        const part = document.find(
          ({ id, code }) => id === execution.id && code === execution.code,
        ) ?? {
          id: execution.id ?? scratch,
          code: execution.code,
          cell: execution.cell,
        };

        if (execution.id === null) {
          running = new Set();
          // The worker knows nothing of the execution yet, so it cannot be interrupted.
          if (yield* planWithin([part])) {
            return cancelled;
          }
        }

        return yield* evaluate(part, execution);
      });

      /** Declares an import with the type of its data and fills it. */
      const load = Effect.fnUntraced(function* (request: Cells.Load<Reader.Cell>) {
        const { id, name, cell, text } = request;
        const decoded = Transfer.decode(text);

        if (Result.isFailure(decoded)) {
          return refusal(decoded.failure);
        }
        const incoming = Values.declare(name, decoded.success, Reader.isName);

        if (typeof incoming === "string") {
          return refusal(`${name} cannot become a C++ value. ${incoming}`);
        }
        const known = imports.get(name);

        imports.set(name, incoming);
        // Cells that use the value compile once its type is known, and again if it changes.
        if (known?.code !== incoming.code && (yield* planWithin())) {
          return cancelled;
        }

        return yield* evaluate(
          { id, code: incoming.code, cell },
          {
            executionId: request.executionId,
            token: request.token,
            label: name,
            inputs: [],
            outputs: [name],
            track: [],
            live: new Map(),
          },
          { name, bytes: incoming.bytes },
        );
      });

      /** Hears which cells of `parts` run next. */
      const expect = (
        parts: ReadonlyArray<Program.Part>,
        cells: ReadonlyArray<string>,
      ) => {
        document = parts;
        running = new Set(cells);
      };

      /** The trial that waits to be kept: its program, and the way back. */
      let tried: {
        readonly program: Program.Assembly;
        readonly back: () => void;
      } | null = null;
      const undo = Effect.suspend(() => {
        tried?.back();
        tried = null;

        return worker.undo;
      });

      const attempt = Effect.fnUntraced(function* (
        execution: Cells.Execution<Reader.Cell>,
        parts: ReadonlyArray<Program.Part>,
        cells: ReadonlyArray<string>,
      ) {
        const values = new Map(live);
        const known = { adopted, last, missed, document, planned, running };
        const back = () => {
          ({ adopted, last, missed, document, planned, running } = known);
          live.clear();
          values.forEach((part, id) => live.set(id, part));
        };
        const part = parts.find(({ id }) => id === execution.id);

        expect(parts, cells);
        const done =
          part === undefined || (yield* planWithin())
            ? cancelled
            : yield* evaluate(part, execution, undefined, worker.attempt);

        if (done.result.status === "succeeded") {
          tried = { program: planned, back };
        } else {
          back();
        }

        return done;
      });

      const solve = Effect.fnUntraced(function* (question: Cells.Question) {
        const { cells, executionId, token, ...rest } = question;
        const values = {
          ...rest,
          cells: cells.map(({ id, live: held }) => ({
            cell: id,
            lives:
              document
                .find((part) => part.id === id)
                ?.cell.lives.flatMap(({ name, label }) => {
                  const json = held.get(name);

                  return json === undefined ? [] : [[label, name, json] as const];
                }) ?? [],
          })),
        } satisfies typeof Question.Type;
        const result = yield* worker.ask({
          executionId,
          token,
          source: JSON.stringify(values),
        });

        return result.status === "succeeded" && result.json !== undefined
          ? decodeSolved(result.json)
          : null;
      });

      return {
        ...worker,
        solve,
        trials: {
          run: attempt,
          undo,
          keep: Effect.fnUntraced(function* (parts, cells) {
            expect(parts, cells);
            yield* Effect.promise(() => plan());

            if (tried === null || planned !== tried.program) {
              yield* undo;

              return false;
            }
            tried = null;

            return yield* worker.keep;
          }),
        },
        forget: (names) =>
          Effect.suspend(() => {
            for (const name of names) {
              const { build } = adopted;
              const owner = build && definitionOf(build, name)?.cell;
              const id =
                typeof owner === "number" ? build?.facts.cells[owner]?.id : null;

              live.delete(id ?? "");
            }

            return worker.forget(names);
          }),
        run,
        load,
        stops: {
          all: Effect.suspend(() => {
            interrupts += 1;

            return worker.stops?.all ?? Effect.void;
          }),
          run: (token) => worker.stops?.run(token) ?? Effect.void,
        },
        refine: (parts) =>
          Effect.promise(async () =>
            Program.readings(parts, await assemble(resolved(parts))),
          ),
        plan: (parts, cells) =>
          Effect.promise(async () => {
            expect(parts, cells);
            await plan();
          }),
      };
    },
  );

/** Reads a document that no runtime holds. */
export const refine = (parts: ReadonlyArray<Program.Part>) =>
  Effect.promise(async () =>
    Program.readings(parts, await Program.assemble(parts, Compiler.nowhere)),
  );
