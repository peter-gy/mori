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
import type { ReadResult } from "@mori/core/Value";
import * as Rows from "@mori/relations";
import * as Html from "@mori/relations/Html";
import { Effect, Predicate } from "effect";
import * as Codegen from "../Codegen.ts";
import * as Compiler from "../Compiler.ts";
import type * as Reader from "../Reader.ts";
import * as Toolchain from "../Toolchain.ts";
import * as Worker from "./worker.ts";

/** One Mojo runtime session, whose live bindings clients commit in place. */
export interface Session extends Cells.Session<Reader.Cell> {
  readonly assign: (commit: Cells.Commit<Reader.Cell>) => Effect.Effect<void>;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const cancelled: Cells.Done = { updated: [], result: { status: "cancelled" } };

/** Synthetic cell id used when compiling ephemeral scratch snippets. */
const scratchId = "__mori_scratch__";

type LiveKind = "int" | "float" | "bool" | "string";

interface LiveAssignTarget {
  readonly symbol: string;
  readonly slot: number;
  readonly kind: LiveKind;
}

interface DecodedOutput {
  readonly output: Protocol.Media | null;
  readonly rows?: Rows.Snapshot | undefined;
}

const errorMessage = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

const failedDone = (
  name: string,
  message: string,
  range: Graph.Range | null = null,
): Cells.Done => ({
  updated: [],
  result: {
    status: "failed",
    name,
    message,
    traceback: message,
    range,
  },
});

const isRecordRows = (value: unknown): value is ReadonlyArray<Rows.RecordRow> =>
  Table.isRecords(value) && value.every(Predicate.isObject);

/** Encodes a committed live binding value into the byte layout `mori_live_*` reads. */
function encodeLiveInput(kind: LiveKind, value: unknown): Uint8Array {
  if (kind === "int") {
    const buf = Buffer.allocUnsafe(8);

    buf.writeBigInt64LE(BigInt(Math.trunc(Number(value))), 0);

    return buf;
  }
  if (kind === "float") {
    const buf = Buffer.allocUnsafe(8);

    buf.writeDoubleLE(Number(value), 0);

    return buf;
  }
  if (kind === "bool") {
    return new Uint8Array([value ? 1 : 0]);
  }

  return textEncoder.encode(String(value));
}

/** Turns a worker result payload into protocol media and an optional relation snapshot. */
function decodeOutput(resultKind: number, resultBytes: Uint8Array): DecodedOutput {
  if (resultKind === 1) {
    return {
      output: {
        mimetype: "text/plain",
        data: textDecoder.decode(resultBytes),
      },
    };
  }
  if (resultKind === 3) {
    const text = textDecoder.decode(resultBytes);

    try {
      const parsed: unknown = JSON.parse(text);

      if (isRecordRows(parsed)) {
        const output: Protocol.Media = {
          mimetype: "text/html",
          data: Html.renderTable(parsed),
        };

        try {
          const rows = Rows.fromRecords(parsed);

          return rows.columns.length > 0 ? { output, rows } : { output };
        } catch (error) {
          return { output: Html.unviewed(output, error) };
        }
      }
    } catch {
      // Fall through to plain text when JSON decoding fails.
    }

    return { output: { mimetype: "text/plain", data: text } };
  }

  return { output: null };
}

/** Display label for a non-value declaration (function, struct, trait, comptime, import). */
function declKindLabel(cell: Reader.Cell, name: string): string {
  const stmt = cell.statements.find(
    (entry) => entry.name === name || entry.names.includes(name),
  );

  if (stmt === undefined) {
    return "declaration";
  }

  return stmt.kind === "def" ? "function" : stmt.kind;
}

type BuiltUnit = NonNullable<Compiler.Assembly["build"]>;
type WorkerRunOutcome = Awaited<ReturnType<Worker.Worker["runCell"]>>;
type SucceededOutcome = Extract<WorkerRunOutcome, { readonly status: "succeeded" }>;

function resolveCompiled(
  assembly: Compiler.Assembly | null,
  id: string,
  missingMessage: string,
):
  | { readonly ok: true; readonly build: BuiltUnit; readonly symbol: string }
  | { readonly ok: false; readonly done: Cells.Done } {
  if (assembly === null || assembly.status === "cancelled") {
    return { ok: false, done: cancelled };
  }
  const diag = assembly.errors.get(id)?.[0];

  if (diag !== undefined) {
    return {
      ok: false,
      done: failedDone("CompileError", diag.message, diag.range),
    };
  }
  const build = assembly.build;
  const symbol = build?.unit.cellSymbols.get(id);

  if (build === null || symbol === undefined) {
    return { ok: false, done: failedDone("CompileError", missingMessage) };
  }

  return { ok: true, build, symbol };
}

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
      let document: ReadonlyArray<Codegen.Part> = [];
      let planned: Compiler.Assembly | null = null;
      const liveParts = new Map<string, Codegen.Part>();
      const loadedUnits = new Set<string>();
      const revisions = new Map<string, { executionId: string; update: number }>();
      const readSymbols = new Map<string, string>();
      const assignTargets = new Map<string, LiveAssignTarget>();
      const declKinds = new Map<string, string>();
      const cancelledRuns = new Set<number>();

      let activePlanAbort: AbortController | null = null;
      let activeToken: number | null = null;
      let inWorkerRun = false;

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

      const ensureLoaded = async (build: BuiltUnit): Promise<void> => {
        if (loadedUnits.has(build.unit.unitKey)) {
          return;
        }
        await worker.loadObject(build.unit.unitKey, build.objPath);
        loadedUnits.add(build.unit.unitKey);
      };

      /** Loads `build` into the worker, runs `symbol`, and converts non-success outcomes. */
      const executeSymbol = (
        build: BuiltUnit,
        request: {
          readonly token: number;
          readonly executionId: Protocol.ExecutionId;
          readonly symbol: string;
          readonly retireSlots: ReadonlyArray<number>;
          readonly beforeRun?: () => Promise<void>;
          readonly afterRun?: () => Promise<void>;
        },
        onSuccess: (outcome: SucceededOutcome) => Cells.Done,
      ): Promise<Cells.Done> =>
        serialize(async () => {
          if (cancelledRuns.has(request.token)) {
            return cancelled;
          }
          try {
            await ensureLoaded(build);
          } catch (error) {
            return failedDone("LoadError", errorMessage(error));
          }
          if (request.beforeRun !== undefined) {
            await request.beforeRun();
          }

          activeToken = request.token;
          inWorkerRun = true;
          let outcome: WorkerRunOutcome;

          try {
            outcome = await worker.runCell({
              executionId: request.executionId,
              symbol: request.symbol,
              retireSlots: request.retireSlots,
            });
          } finally {
            inWorkerRun = false;
            if (activeToken === request.token) {
              activeToken = null;
            }
          }

          if (request.afterRun !== undefined) {
            await request.afterRun();
          }
          if (outcome.status === "cancelled") {
            return cancelled;
          }
          if (outcome.status === "failed") {
            return failedDone("MojoError", outcome.message);
          }

          return onSuccess(outcome);
        });

      const runDocumentCell = async (
        id: string,
        executionId: Protocol.ExecutionId,
        token: number,
        cell: Reader.Cell,
        outputs: ReadonlyArray<string>,
        liveValues: ReadonlyMap<string, string>,
      ): Promise<Cells.Done> => {
        if (cancelledRuns.has(token)) {
          return cancelled;
        }
        const resolved = resolveCompiled(
          planned,
          id,
          "The cell is not part of the compiled Mojo program",
        );

        if (!resolved.ok) {
          return resolved.done;
        }
        const { build, symbol } = resolved;
        const ownSlots = build.unit.cellSlots.get(id) ?? [];

        // Decode live binding values before talking to the worker so invalid JSON fails loudly.
        const encodedLive: Array<readonly [number, Uint8Array]> = [];

        for (const [liveName, liveJson] of liveValues) {
          const spec = build.unit.slots.get(liveName);

          if (spec?.liveKind !== null && spec?.liveKind !== undefined) {
            const decoded: unknown = JSON.parse(liveJson);

            encodedLive.push([spec.slot, encodeLiveInput(spec.liveKind, decoded)]);
          }
        }

        return executeSymbol(
          build,
          {
            token,
            executionId,
            symbol,
            retireSlots: ownSlots.map((spec) => spec.slot),
            beforeRun: async () => {
              for (const [slot, bytes] of encodedLive) {
                await worker.setInput(slot, bytes);
              }
            },
          },
          (outcome) => {
            const boundSlots = new Map(outcome.slots.map((meta) => [meta.slot, meta]));
            const variables: Array<Cells.Variable> = [];
            const seenNames = new Set<string>();

            for (const spec of ownSlots) {
              const meta = boundSlots.get(spec.slot);

              if (meta === undefined) {
                continue;
              }
              seenNames.add(spec.name);
              revisions.set(spec.name, { executionId, update: 0 });
              declKinds.delete(spec.name);
              const readSym = build.unit.readSymbols.get(spec.name);

              if (readSym !== undefined) {
                readSymbols.set(spec.name, readSym);
              }
              const assignSym = build.unit.liveAssignSymbols.get(spec.name);

              if (assignSym !== undefined && spec.liveKind !== null) {
                assignTargets.set(spec.name, {
                  symbol: assignSym,
                  slot: spec.slot,
                  kind: spec.liveKind,
                });
              } else {
                assignTargets.delete(spec.name);
              }
              variables.push({
                name: spec.name,
                type: Codegen.formatPrettyType(meta.typeName),
                preview: meta.preview,
              });
            }

            // Bind non-value declarations so the host graph treats the cell as current.
            for (const name of outputs) {
              if (seenNames.has(name)) {
                continue;
              }
              const kind = declKindLabel(cell, name);

              revisions.set(name, { executionId, update: 0 });
              readSymbols.delete(name);
              assignTargets.delete(name);
              declKinds.set(name, kind);
              variables.push({ name, type: kind, preview: "" });
            }

            const part = document.find((entry) => entry.id === id);

            if (part !== undefined) {
              liveParts.set(id, part);
            }

            return {
              updated: [],
              result: {
                status: "succeeded",
                ...decodeOutput(outcome.resultKind, outcome.resultBytes),
                variables,
              },
            };
          },
        );
      };

      const runScratch = async (
        execution: Cells.Execution<Reader.Cell>,
      ): Promise<Cells.Done> => {
        if (cancelledRuns.has(execution.token)) {
          return cancelled;
        }
        const controller = new AbortController();

        activeToken = execution.token;
        activePlanAbort = controller;
        let assembly: Compiler.Assembly;

        try {
          assembly = await compiler.compileScratch(
            [...liveParts.values()],
            { id: scratchId, code: execution.code, cell: execution.cell },
            controller.signal,
          );
        } finally {
          if (activePlanAbort === controller) {
            activePlanAbort = null;
          }
          if (activeToken === execution.token) {
            activeToken = null;
          }
        }

        if (controller.signal.aborted || cancelledRuns.has(execution.token)) {
          return cancelled;
        }
        const resolved = resolveCompiled(
          assembly,
          scratchId,
          "Scratch code did not compile",
        );

        if (!resolved.ok) {
          return resolved.done;
        }
        const { build, symbol } = resolved;
        const scratchSlots = (build.unit.cellSlots.get(scratchId) ?? []).map(
          (spec) => spec.slot,
        );

        return executeSymbol(
          build,
          {
            token: execution.token,
            executionId: execution.executionId,
            symbol,
            retireSlots: [],
            afterRun: async () => {
              if (scratchSlots.length === 0 || !worker.isAlive()) {
                return;
              }
              try {
                await worker.forgetSlots(scratchSlots);
              } catch (error) {
                if (worker.isAlive()) {
                  throw error;
                }
              }
            },
          },
          (outcome) => ({
            updated: [],
            result: {
              status: "succeeded",
              ...decodeOutput(outcome.resultKind, outcome.resultBytes),
              variables: [],
            },
          }),
        );
      };

      return {
        version: toolchain.version.raw,
        refine: (parts) =>
          Effect.promise(async () => {
            document = parts;

            return Compiler.readings(parts, await compiler.refine(parts));
          }),
        plan: (parts, cells) =>
          Effect.promise(async () => {
            document = parts;
            const controller = new AbortController();

            activePlanAbort = controller;
            try {
              planned = await compiler.plan(parts, cells, controller.signal);
            } finally {
              if (activePlanAbort === controller) {
                activePlanAbort = null;
              }
            }
          }),
        run: (execution) =>
          Effect.promise(() =>
            execution.id === null
              ? runScratch(execution)
              : runDocumentCell(
                  execution.id,
                  execution.executionId,
                  execution.token,
                  execution.cell,
                  execution.outputs,
                  execution.live,
                ),
          ),
        load: (request) =>
          Effect.promise(() => {
            if (request.cell.form?.kind === "live") {
              return runDocumentCell(
                request.id,
                request.executionId,
                request.token,
                request.cell,
                [request.name],
                new Map([[request.name, request.text]]),
              );
            }

            return Promise.resolve(
              failedDone(
                "TransferError",
                `mori.load is not yet supported for ${request.name}`,
              ),
            );
          }),
        assign: ({ name, text }) =>
          Effect.promise(() => {
            // Decode outside worker error handling so malformed JSON fails loudly.
            const decoded: unknown = JSON.parse(text);

            return serialize(async () => {
              const target = assignTargets.get(name);

              if (target === undefined || !worker.isAlive()) {
                return;
              }
              const bytes = encodeLiveInput(target.kind, decoded);

              try {
                await worker.setInput(target.slot, bytes);
                const outcome = await worker.runCell({
                  executionId: "__assign__",
                  symbol: target.symbol,
                  retireSlots: [],
                });

                if (outcome.status === "failed") {
                  throw new Error(outcome.message);
                }
                const currentRev = revisions.get(name);

                if (currentRev !== undefined) {
                  revisions.set(name, {
                    executionId: currentRev.executionId,
                    update: currentRev.update + 1,
                  });
                }
              } catch (error) {
                if (worker.isAlive()) {
                  throw error;
                }
              }
            });
          }),
        forget: (names) =>
          Effect.promise(() =>
            serialize(async () => {
              const slotsToForget: Array<number> = [];
              const nameSet = new Set(names);
              const registry = compiler.slots();

              for (const name of names) {
                revisions.delete(name);
                readSymbols.delete(name);
                assignTargets.delete(name);
                declKinds.delete(name);
                const slot = registry.get(name);

                if (slot !== undefined) {
                  slotsToForget.push(slot);
                }
              }
              for (const [id, part] of liveParts) {
                if (part.cell.defs.some((def) => nameSet.has(def))) {
                  liveParts.delete(id);
                }
              }
              if (slotsToForget.length === 0 || !worker.isAlive()) {
                return;
              }
              try {
                await worker.forgetSlots(slotsToForget);
              } catch (error) {
                if (worker.isAlive()) {
                  throw error;
                }
              }
            }),
          ),
        read: (name, revision, accept) =>
          Effect.tryPromise({
            try: (): Promise<ReadResult | null> =>
              serialize(async () => {
                const currentRev = revisions.get(name);

                if (
                  currentRev === undefined ||
                  currentRev.executionId !== revision.execution_id ||
                  currentRev.update !== revision.update
                ) {
                  return null;
                }
                const readSym = readSymbols.get(name);

                if (readSym === undefined) {
                  const kind = declKinds.get(name) ?? "value";

                  return {
                    refused: `'${name}' is a Mojo ${kind} and has no JSON or Arrow representation`,
                  };
                }
                const outcome = await worker.runCell({
                  executionId: "__read__",
                  symbol: readSym,
                  retireSlots: [],
                });

                if (outcome.status === "cancelled") {
                  return null;
                }
                if (outcome.status === "failed") {
                  return { refused: outcome.message };
                }
                const parsed: unknown = JSON.parse(
                  textDecoder.decode(outcome.resultBytes),
                );

                return Table.sample(parsed, accept);
              }),
            catch: (cause) =>
              new Backend.BackendError({ message: errorMessage(cause) }),
          }),
        stops: {
          all: Effect.sync(() => {
            activePlanAbort?.abort();
            if (inWorkerRun) {
              worker.interrupt();
            }
          }),
          run: (token) =>
            Effect.sync(() => {
              cancelledRuns.add(token);
              if (activeToken === null || activeToken === token) {
                activePlanAbort?.abort();
              }
              if (inWorkerRun && activeToken === token) {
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
          Compiler.readings(parts, await compiler.refine(parts)),
        ),
      launch: (context: Cells.Launch<Reader.Cell>) =>
        launch(toolchain, compiler, context),
    };
  });
