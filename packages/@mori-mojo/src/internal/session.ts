/**
 * One Mojo document's compiler and runtime session: compiles cells during `refine` and
 * `plan`, runs them in a persistent LLVM ORC JIT worker, keeps live values and bindings
 * in worker slots, and samples values as JSON or Arrow.
 *
 * @module
 */
import * as Backend from "@mori/core/Backend";
import type * as Cells from "@mori/core/Cells";
import type * as Graph from "@mori/core/Graph";
import type * as Protocol from "@mori/core/Protocol";
import * as Table from "@mori/core/Table";
import * as Transfer from "@mori/core/Transfer";
import type { ReadResult } from "@mori/core/Value";
import * as Rows from "@mori/relations";
import * as Html from "@mori/relations/Html";
import { Effect, Predicate, Result } from "effect";
import * as Codegen from "../Codegen.ts";
import * as Compiler from "../Compiler.ts";
import * as Reader from "../Reader.ts";
import * as Toolchain from "../Toolchain.ts";
import * as Mangle from "./mangle.ts";
import * as Values from "./values.ts";
import * as Worker from "./worker.ts";

/** One Mojo runtime session, whose live bindings clients commit in place. */
export interface Session extends Cells.Session<Reader.Cell> {
  readonly assign: (commit: Cells.Commit<Reader.Cell>) => Effect.Effect<void>;
}

const textDecoder = new TextDecoder();

const cancelled: Cells.Done = { updated: [], result: { status: "cancelled" } };

/** The id scratch code goes by in a program, which no cell has. */
const scratchId = "__mori_scratch__";

type Build = NonNullable<Compiler.Assembly["build"]>;
type LiveKind = NonNullable<Codegen.SlotSpec["liveKind"]>;
type Outcome = Awaited<ReturnType<Worker.Worker["runCell"]>>;
type Succeeded = Extract<Outcome, { readonly status: "succeeded" }>;

/** The bytes staged for a slot before a cell runs. */
type Input = readonly [slot: number, bytes: Uint8Array];

/** What a name of the namespace holds. */
interface Bound {
  readonly executionId: string;
  readonly update: number;
  /** The symbol that writes the value as JSON, or null for a declaration such as a function. */
  readonly read: string | null;
  readonly type: string;
  /** How a client's value replaces a live one. */
  readonly live: {
    readonly symbol: string;
    readonly slot: number;
    readonly kind: LiveKind;
  } | null;
}

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const failed = (
  name: string,
  message: string,
  range: Graph.Range | null = null,
): Cells.Done => ({
  updated: [],
  result: { status: "failed", name, message, traceback: message, range },
});

/** The line of the cell `id` that a line of its unit came from, from its first word on. */
function lineOf(
  { lineMap }: Codegen.GeneratedUnit,
  code: string,
  id: string,
  line: number | null,
): Graph.Range | null {
  const origin = line === null ? undefined : lineMap.get(line);

  if (origin === undefined || origin.cellId !== id || origin.synthetic === true) {
    return null;
  }
  const text = code.split("\n")[origin.cellLine] ?? "";

  return {
    start: { line: origin.cellLine, character: text.length - text.trimStart().length },
    end: { line: origin.cellLine, character: text.trimEnd().length },
  };
}

const isRecordRows = (value: unknown): value is ReadonlyArray<Rows.RecordRow> =>
  Table.isRecords(value) && value.every(Predicate.isObject);

/** Encodes a live value as `mori_live_*` reads it. */
function encodeLive(kind: LiveKind, value: unknown): Uint8Array {
  const number = Buffer.allocUnsafe(8);

  switch (kind) {
    case "int":
      number.writeBigInt64LE(BigInt(Math.trunc(Number(value))));

      return number;
    case "float":
      number.writeDoubleLE(Number(value));

      return number;
    case "bool":
      return new Uint8Array([value ? 1 : 0]);
    case "string":
      return Buffer.from(String(value));
  }
}

/** The inputs of the live bindings that a cell declares, from their JSON. */
const liveInputs =
  (values: ReadonlyMap<string, string>) =>
  ({ unit }: Build): ReadonlyArray<Input> =>
    [...values].flatMap(([name, json]) => {
      const spec = unit.slots.get(name);

      return spec === undefined || spec.liveKind === null
        ? []
        : [[spec.slot, encodeLive(spec.liveKind, JSON.parse(json))] as const];
    });

/** What a cell shows. */
type Shown = Pick<Extract<Cells.Result, { status: "succeeded" }>, "output" | "rows">;

/** Nothing, text, or the JSON of a list, which is a table when it holds records. */
function decodeOutput({ resultKind, resultBytes }: Succeeded): Shown {
  if (resultKind === 0) {
    return { output: null };
  }
  const text = textDecoder.decode(resultBytes);
  const value: unknown = resultKind === 3 ? JSON.parse(text, Transfer.integers) : null;

  if (!isRecordRows(value)) {
    return { output: { mimetype: "text/plain", data: Mangle.unmangle(text) } };
  }
  const output: Protocol.Media = {
    mimetype: "text/html",
    data: Html.renderTable(value),
  };

  try {
    const rows = Rows.fromRecords(value);

    return rows.columns.length > 0 ? { output, rows } : { output };
  } catch (error) {
    return { output: Html.unviewed(output, error) };
  }
}

/** What a client calls a name that holds no value, such as `struct`. */
function declarationKind(cell: Reader.Cell, name: string): string {
  const kind = cell.statements.find(({ names }) => names.includes(name))?.kind;

  return kind === "def" ? "function" : (kind ?? "declaration");
}

/**
 * The document with the code of its imports in place, as far as their types are known: from
 * the cell, or from the value that `imports` last held.
 */
const withImports = (
  compiler: Compiler.DocumentCompiler,
  parts: ReadonlyArray<Codegen.Part>,
  imports: ReadonlyMap<string, Values.Declaration> = new Map(),
): ReadonlyArray<Codegen.Part> =>
  parts.map((part) => {
    const { form } = part.cell;

    if (form?.kind !== "load") {
      return part;
    }
    const type = Reader.loadTypeOf(part.cell);
    const code =
      type === undefined
        ? imports.get(form.name)?.code
        : Values.loader(form.name, type, compiler.slotOf(form.name));

    return code === undefined ? part : { id: part.id, code, cell: Reader.read(code) };
  });

/** Starts one persistent Mojo worker session using the document's shared compiler cache. */
const launch = (
  toolchain: Toolchain.Toolchain,
  compiler: Compiler.DocumentCompiler,
  context: Cells.Launch<Reader.Cell>,
) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: (signal) =>
        Worker.spawn(
          toolchain,
          {
            console: context.console,
            reset: context.reset,
            exit: context.exit,
          },
          signal,
        ),
      catch: (cause) => new Backend.BackendError({ message: errorMessage(cause) }),
    }).pipe(Effect.interruptible),
    (worker) => Effect.promise(() => worker.stop()),
  ).pipe(
    Effect.map((worker): Session => {
      /** The document of the current run, and the cells the run evaluates. */
      let document: ReadonlyArray<Codegen.Part> = [];
      let cells: ReadonlyArray<string> = [];
      /** The program of the current run, or null once an import brought another type. */
      let planned: Compiler.Assembly | null = null;
      /** The type and code that the last value of each import gave it, by name. */
      const imports = new Map<string, Values.Declaration>();
      /** The code of each cell whose names live, for scratch code to compile with. */
      const live = new Map<string, Codegen.Part>();
      const loadedUnits = new Set<string>();
      const bound = new Map<string, Bound>();
      const cancelledRuns = new Set<number>();
      let compiling: {
        readonly token: number | null;
        readonly controller: AbortController;
      } | null = null;
      /** The token of the cell that the worker runs. */
      let running: number | null = null;

      // Serialize worker control operations so value reads and live commits never overlap
      // a cell execution on the single worker command channel.
      let tail: Promise<unknown> = Promise.resolve();
      const serialize = <A>(fn: () => Promise<A>): Promise<A> => {
        const next = tail.then(fn, fn);

        tail = next.then(
          () => undefined,
          () => undefined,
        );

        return next;
      };

      /** Asks the worker for something that means nothing once the worker ended. */
      const whileAlive = async <A>(work: () => Promise<A>): Promise<void> => {
        try {
          await (worker.isAlive() ? work() : undefined);
        } catch (error) {
          if (worker.isAlive()) {
            throw error;
          }
        }
      };

      /** Compiles for the run of `token`, or for a run about to begin, until it is stopped. */
      const compile = async (
        token: number | null,
        work: (signal: AbortSignal) => Promise<Compiler.Assembly>,
      ): Promise<Compiler.Assembly> => {
        const own = { token, controller: new AbortController() };

        compiling = own;
        try {
          const assembly = await work(own.controller.signal);

          return own.controller.signal.aborted ? Compiler.cancelled : assembly;
        } finally {
          if (compiling === own) {
            compiling = null;
          }
        }
      };
      const plan = (token: number | null) =>
        compile(token, (signal) =>
          compiler.plan(withImports(compiler, document, imports), cells, signal),
        );

      /** Runs the cell `id` of a compiled program in the worker. */
      const execute = (
        { status, errors, build }: Compiler.Assembly,
        {
          id,
          token,
          executionId,
          code,
        }: {
          readonly id: string;
          readonly token: number;
          readonly executionId: Protocol.ExecutionId;
          /** What the cell says, whose lines a failure names. */
          readonly code: string;
        },
        steps: {
          readonly inputs?: (build: Build) => ReadonlyArray<Input>;
          readonly retire?: (build: Build) => ReadonlyArray<number>;
          /** Runs however the cell ended. */
          readonly after?: (build: Build) => Promise<void>;
          readonly succeed: (outcome: Succeeded, build: Build) => Cells.Done;
        },
      ): Promise<Cells.Done> =>
        serialize(async () => {
          if (status === "cancelled" || cancelledRuns.has(token)) {
            return cancelled;
          }
          const [error] = errors.get(id) ?? [];
          const symbol = build?.unit.cellSymbols.get(id);

          if (error !== undefined || build === null || symbol === undefined) {
            return failed(
              "CompileError",
              error?.message ?? "The cell is not part of the compiled Mojo program",
              error?.range,
            );
          }
          const { unitKey } = build.unit;
          const inputs = steps.inputs?.(build) ?? [];

          try {
            if (!loadedUnits.has(unitKey)) {
              await worker.loadObject(unitKey, build.objPath);
              loadedUnits.add(unitKey);
            }
            for (const [slot, bytes] of inputs) {
              await worker.setInput(slot, bytes);
            }
          } catch (error_) {
            return failed("LoadError", errorMessage(error_));
          }
          running = token;
          const outcome = await worker
            .runCell({
              executionId,
              symbol,
              retireSlots: steps.retire?.(build) ?? [],
              lineOf: (line) => {
                const range = lineOf(build.unit, code, id, line);

                return range === null ? null : range.start.line + 1;
              },
            })
            .finally(() => {
              running = null;
            });

          await whileAlive(async () => steps.after?.(build));
          switch (outcome.status) {
            case "cancelled":
              return cancelled;
            case "failed": {
              const { name, message, line } = outcome.failure;

              return failed(
                name,
                Mangle.unmangle(message),
                lineOf(build.unit, code, id, line),
              );
            }
            case "succeeded":
              return steps.succeed(outcome, build);
          }
        });

      /** Evaluates a cell of the document and binds the names it defines. */
      const evaluate = async (
        execution: Pick<
          Cells.Execution<Reader.Cell>,
          "executionId" | "token" | "cell" | "outputs"
        > & { readonly id: string },
        program: Compiler.Assembly | null,
        steps: Pick<Parameters<typeof execute>[2], "inputs" | "after">,
      ): Promise<Cells.Done> => {
        const { id, executionId, cell, outputs } = execution;
        const slotsOf = ({ unit }: Build) => unit.cellSlots.get(id) ?? [];

        const compiled = program ?? (planned ??= await plan(execution.token));

        const code = document.find((part) => part.id === id)?.code ?? "";
        const coded = { ...execution, code };

        return execute(compiled, coded, {
          ...steps,
          retire: (build) => slotsOf(build).map(({ slot }) => slot),
          succeed: (outcome, build) => {
            const { unit } = build;
            const values = new Map(outcome.slots.map((meta) => [meta.slot, meta]));
            const variables: Array<Cells.Variable> = [];

            for (const { name, slot, liveKind } of slotsOf(build)) {
              const value = values.get(slot);
              const symbol = unit.liveAssignSymbols.get(name);

              if (value === undefined) {
                continue;
              }
              const type = Codegen.formatPrettyType(value.typeName);

              bound.set(name, {
                executionId,
                update: 0,
                read: unit.readSymbols.get(name) ?? null,
                type,
                live:
                  symbol === undefined || liveKind === null
                    ? null
                    : { symbol, slot, kind: liveKind },
              });
              variables.push({ name, type, preview: Mangle.unmangle(value.preview) });
            }
            // A declaration is bound too, so that the cell counts as current.
            for (const name of outputs) {
              if (!variables.some((variable) => variable.name === name)) {
                const type = declarationKind(cell, name);

                bound.set(name, {
                  executionId,
                  update: 0,
                  read: null,
                  type,
                  live: null,
                });
                variables.push({ name, type, preview: "" });
              }
            }
            const part = withImports(compiler, document, imports).find(
              (entry) => entry.id === id,
            );

            if (part !== undefined) {
              live.set(id, part);
            }

            return {
              updated: [],
              result: { status: "succeeded", ...decodeOutput(outcome), variables },
            };
          },
        });
      };

      const runScratch = async (
        execution: Cells.Execution<Reader.Cell>,
      ): Promise<Cells.Done> => {
        const program = await compile(execution.token, (signal) =>
          compiler.compileScratch(
            [...live.values()],
            { id: scratchId, code: execution.code, cell: execution.cell },
            signal,
          ),
        );

        return execute(
          program,
          { ...execution, id: scratchId },
          {
            after: ({ unit }) =>
              worker.forgetSlots(
                (unit.cellSlots.get(scratchId) ?? []).map(({ slot }) => slot),
              ),
            succeed: (outcome) => ({
              updated: [],
              result: { status: "succeeded", ...decodeOutput(outcome), variables: [] },
            }),
          },
        );
      };

      /** Gives an import the type of its value, unless the cell names one, and fills it. */
      const load = async (request: Cells.Load<Reader.Cell>): Promise<Cells.Done> => {
        const { id, name, cell, token } = request;
        const refused = (message: string) =>
          failed("TransferError", message, cell.sites.get(name) ?? null);
        const value = Transfer.decode(request.text);

        if (Result.isFailure(value)) {
          return refused(value.failure);
        }
        const slot = compiler.slotOf(name);
        const known = imports.get(name);

        // An earlier value of the name says nothing about this one.
        imports.delete(name);
        if (Reader.loadTypeOf(cell) === undefined) {
          const declared = Values.declare(name, value.success, slot, Reader.isName);

          if (Result.isFailure(declared)) {
            return refused(`${name} cannot become a Mojo value. ${declared.failure}`);
          }
          imports.set(name, declared.success);
          // The cells that read it compile once its type is known, and again if it changes.
          if (known?.code !== declared.success.code) {
            planned = null;
          }
        }
        const parts = withImports(compiler, document, imports);
        // While other imports of the run have no type yet, only the cells above this one
        // compile. The rest follows once, with the last import.
        const early =
          planned === null &&
          parts.some(
            (part) => cells.includes(part.id) && part.cell.form?.kind === "load",
          );
        const program = early
          ? await compile(token, (signal) =>
              compiler.plan(Codegen.orderCells(parts, undefined, [id]), [id], signal),
            )
          : null;
        const done = await evaluate({ ...request, outputs: [name] }, program, {
          inputs: () => [
            [slot, Values.encode(value.success, imports.get(name)?.fields)],
          ],
          after: () => worker.setInput(slot, new Uint8Array()),
        });

        return done.result.status === "failed" ? refused(done.result.message) : done;
      };

      return {
        version: toolchain.version.raw,
        refine: (parts) =>
          Effect.promise(async () =>
            Compiler.readings(
              parts,
              await compiler.refine(withImports(compiler, parts, imports)),
            ),
          ),
        plan: (parts, planning) =>
          Effect.promise(async () => {
            document = parts;
            cells = planning;
            planned = await plan(null);
          }),
        run: (execution) =>
          Effect.promise(() => {
            const { id } = execution;

            return id === null
              ? runScratch(execution)
              : evaluate({ ...execution, id }, null, {
                  inputs: liveInputs(execution.live),
                });
          }),
        load: (request) =>
          Effect.promise(() =>
            request.cell.form?.kind === "live"
              ? evaluate({ ...request, outputs: [request.name] }, null, {
                  inputs: liveInputs(new Map([[request.name, request.text]])),
                })
              : load(request),
          ),
        assign: ({ name, text }) =>
          Effect.promise(() => {
            const value: unknown = JSON.parse(text);

            return serialize(() =>
              whileAlive(async () => {
                const held = bound.get(name);

                if (held === undefined || held.live === null) {
                  return;
                }
                const { slot, kind, symbol } = held.live;

                await worker.setInput(slot, encodeLive(kind, value));
                const outcome = await worker.runCell({
                  executionId: "__assign__",
                  symbol,
                  retireSlots: [],
                });

                if (outcome.status === "failed") {
                  throw new Error(outcome.failure.message);
                }
                bound.set(name, { ...held, update: held.update + 1 });
              }),
            );
          }),
        forget: (names) =>
          Effect.promise(() =>
            serialize(async () => {
              for (const name of names) {
                bound.delete(name);
              }
              for (const [id, { cell }] of live) {
                if (cell.defs.some((name) => names.includes(name))) {
                  live.delete(id);
                }
              }
              const slots = names.flatMap((name) => compiler.slots().get(name) ?? []);

              await whileAlive(() => worker.forgetSlots(slots));
            }),
          ),
        read: (name, revision, accept) =>
          Effect.tryPromise({
            try: (): Promise<ReadResult | null> =>
              serialize(async () => {
                const held = bound.get(name);

                if (
                  held?.executionId !== revision.execution_id ||
                  held.update !== revision.update
                ) {
                  return null;
                }
                if (held.read === null) {
                  return {
                    refused: `'${name}' is a Mojo ${held.type} and has no JSON or Arrow representation`,
                  };
                }
                const outcome = await worker.runCell({
                  executionId: "__read__",
                  symbol: held.read,
                  retireSlots: [],
                });

                if (outcome.status !== "succeeded") {
                  return outcome.status === "failed"
                    ? { refused: outcome.failure.message }
                    : null;
                }
                const value: unknown = JSON.parse(
                  textDecoder.decode(outcome.resultBytes),
                  Transfer.integers,
                );

                return Table.sample(
                  isRecordRows(value) ? Table.widened(value) : value,
                  accept,
                );
              }),
            catch: (cause) =>
              new Backend.BackendError({ message: errorMessage(cause) }),
          }),
        stops: {
          all: Effect.sync(() => {
            compiling?.controller.abort();
            if (running !== null) {
              worker.interrupt();
            }
          }),
          run: (token) =>
            Effect.sync(() => {
              cancelledRuns.add(token);
              if (compiling?.token === null || compiling?.token === token) {
                compiling.controller.abort();
              }
              if (running === token) {
                worker.interrupt();
              }
            }),
        },
      };
    }),
  );

/**
 * Opens one Mojo document, resolving its toolchain and creating the per-document object
 * cache shared across runtime restarts and resets.
 */
export const open = (place: Cells.Place) =>
  Effect.gen(function* () {
    const toolchain = yield* Toolchain.resolve().pipe(
      Effect.mapError((cause) => new Backend.BackendError({ message: cause.message })),
    );
    const compiler = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new Compiler.DocumentCompiler(toolchain, {
            workspace: place.workspace ?? place.root,
          }),
      ),
      (instance) => Effect.promise(() => instance.close()),
    );

    return {
      refine: (parts: ReadonlyArray<Codegen.Part>) =>
        Effect.promise(async () =>
          Compiler.readings(parts, await compiler.refine(withImports(compiler, parts))),
        ),
      launch: (context: Cells.Launch<Reader.Cell>) =>
        launch(toolchain, compiler, context),
    };
  });
