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
import { Effect } from "effect";
import * as Compiler from "../Compiler.ts";
import * as Program from "../Program.ts";
import type * as Reader from "../Reader.ts";

const url = new URL("program.ts", import.meta.url);

/** How long a cell may go on after an interrupt. Its values are saved, so not long. */
const grace = 100;

/** A cell with what the worker gets for it. */
interface Sent extends Reader.Cell {
  readonly task?: { readonly cell: string; readonly drop: ReadonlyArray<string> };
  readonly program?: unknown;
}

/** The name scratch code goes by in a program, which no cell can have. */
const scratch = "scratch code";

const same = (
  left: ReadonlyArray<Compiler.Unit>,
  right: ReadonlyArray<Compiler.Unit>,
) =>
  left.length === right.length &&
  left.every(({ id, version }, at) => {
    const other = right[at];

    return other?.id === id && other.version === version;
  });

/** Starts the worker of one runtime, which closing the scope stops. */
export const launch = (context: Cells.Launch<Reader.Cell>) =>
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
    (worker): Cells.Session<Reader.Cell> => {
      /** The program the worker has, and its number. */
      let adopted: Program.Assembly = {
        build: null,
        units: [],
        errors: new Map(),
        skipped: new Set(),
      };
      let serial = 0;
      let last: { readonly serial: number; readonly of: Program.Assembly } | null =
        null;
      /** The code of each cell whose values live. */
      const live = new Map<string, Program.Part>();
      let document: ReadonlyArray<Program.Part> = [];
      let planned: Program.Assembly = adopted;

      const assemble = async (parts: ReadonlyArray<Program.Part>) => {
        // The same program again needs no compiler, and keeps the worker's build.
        const units = Program.order(parts).map(({ id, code }) =>
          Compiler.unit(id, code),
        );

        return adopted.build !== null && same(units, adopted.units)
          ? adopted
          : Program.assemble(parts, adopted.build?.state ?? Compiler.nowhere);
      };

      /** Live cells whose values are made of a type or a function that `next` changes. */
      const outdated = (next: Compiler.Build): ReadonlyArray<string> => {
        const { build, units } = adopted;

        if (build === null || next === build) {
          return [];
        }
        const before = new Map(units.map(({ id, version }) => [id, version]));
        const after = new Map(planned.units.map(({ id, version }) => [id, version]));
        const typed = (of: Compiler.Build, name: string) =>
          of.facts.definitions.find((definition) => definition.name === name);

        return next.facts.uses.flatMap(([user, owner, name]) => {
          const from = next.facts.cells[owner]?.id ?? "";
          const id = next.facts.cells[user]?.id ?? "";
          const [was, is] = [typed(build, name), typed(next, name)];

          return before.get(from) === after.get(from) ||
            (is?.kind === "variable" && was?.type === is.type)
            ? []
            : [id];
        });
      };

      const run = Effect.fnUntraced(function* (
        execution: Cells.Execution<Reader.Cell>,
      ) {
        const id = execution.id ?? scratch;

        if (execution.id === null) {
          const parts = document.map((part) => live.get(part.id) ?? part);

          planned = yield* Effect.promise(() =>
            assemble([...parts, { id, code: execution.code, cell: execution.cell }]),
          );
        }
        const { build, errors } = planned;
        const [error] = errors.get(id) ?? [];

        if (build === null || error !== undefined) {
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
        const done = yield* worker.run({
          ...execution,
          cell: {
            ...execution.cell,
            task: { cell: id, drop },
            program: {
              serial: last.serial,
              build,
              versions: planned.units.map((unit) => [unit.id, unit.version]),
            },
          },
        });

        for (const gone of drop) {
          live.delete(gone);
        }
        adopted = planned;
        if (done.result.status === "succeeded" && execution.id !== null) {
          live.set(id, { id, code: execution.code, cell: execution.cell });
        } else {
          live.delete(id);
        }

        return done;
      });

      return {
        ...worker,
        run,
        refine: (parts) =>
          Effect.promise(async () => Program.readings(parts, await assemble(parts))),
        plan: (parts, cells) =>
          Effect.promise(async () => {
            document = parts;
            planned = await assemble(
              parts.map((part) =>
                cells.includes(part.id) ? part : (live.get(part.id) ?? part),
              ),
            );
          }),
      };
    },
  );

/** Reads a document that no runtime holds. */
export const refine = (parts: ReadonlyArray<Program.Part>) =>
  Effect.promise(async () =>
    Program.readings(parts, await Program.assemble(parts, Compiler.nowhere)),
  );
