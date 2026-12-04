/**
 * The backend of one Lua notebook: plans runs and evaluates them in a worker that
 * holds the runtime's Lua state.
 *
 * A run evaluates the requested cells, the cells that read from them when the
 * notebook runs dependents automatically, and every ancestor whose result is not
 * current or that reads from a cell the run evaluates, in dependency order. Planning
 * a run retires the previous executions of its cells, so their names leave the
 * namespace then, and a cell the run does not reach has no current result. A cell
 * whose own diagnostic blocks it fails, a cell whose parent failed or was skipped is
 * skipped as `upstream-failed`, and a disabled cell and the cells below it as
 * `disabled`.
 *
 * A result is current while its code is unchanged, every name it refers to holds the
 * revision it read, including names that were unbound, and it refers to the same
 * names. Scratch code changes a variable when the contents of a value it reads by
 * name differ afterwards, which advances the variable's revision and outdates the
 * results that read it. Changes cells make to values they read, and changes made
 * through closures or by background work, are not tracked.
 *
 * @module
 */
import type * as Rows from "@mori/relations";
import * as RelationQuery from "@mori/relations/Query";
import * as NodeCrypto from "node:crypto";
import * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import type * as Transfer from "@mori/core/Transfer";
import * as Bindings from "@mori/protocol/Bindings";
import { Effect, Result, Scope, Semaphore } from "effect";
import * as Analysis from "../Analysis.ts";
import * as Engine from "./engine.ts";
import type * as Messages from "./messages.ts";

/** The run an execution belongs to, by the token the worker cancels it with. */
interface Active {
  readonly runId: Protocol.RunId;
  readonly token: number;
  aborted: boolean;
}

/** Whether running a cell also runs the cells that read from it, as in marimo. */
export type OnCellChange = "autorun" | "lazy";

/** Identifies Lua source exactly, under a scheme of its own. */
export const fingerprint = (code: string): string =>
  "lua-v1:" + NodeCrypto.createHash("sha256").update(code).digest("hex");

/**
 * The source the worker evaluates for a parsed cell: its code ending in a `return` of
 * the worker's mark, a table holding the values of `outputs`, and the values its last
 * statement gives, packed.
 *
 * The worker passes the mark and its own `table.pack` as the chunk's arguments, so a
 * cell that rebinds `table` still runs, and a `return` inside a top-level block, which
 * returns no mark, ends the cell early. The rewrite stays on the lines of the
 * statement it replaces and the prefix stays on the first line, so the line numbers of
 * errors match the cell's code.
 */
function compile(
  text: string,
  ending: Analysis.Ending | null,
  outputs: ReadonlyArray<string>,
) {
  const captured = "{" + outputs.map((name) => name + " = " + name).join(", ") + "}";
  const body =
    ending === null
      ? text + "\nreturn __mori_mark, " + captured
      : text.slice(0, ending.start) +
        "local __mori_out = __mori_pack(" +
        ending.values +
        ") return __mori_mark, " +
        captured +
        ", __mori_out" +
        text.slice(ending.end);

  return "local __mori_mark, __mori_pack = ... " + body;
}

/** What a notebook's backend needs from its host. */
export interface Options {
  readonly onCellChange: OnCellChange;
  readonly save?: Backend.Backend["save"];
  /** Where import and export forms reach values another engine owns. */
  readonly spool?: Transfer.Spool | undefined;
}

/** The inputs a cell's last successful execution read, to tell whether it is current. */
interface Result {
  readonly fingerprint: string;
  readonly inputs: Readonly<Record<string, Protocol.Revision | null>>;
}

interface Skip {
  readonly reason: "upstream-failed" | "disabled";
  readonly cause: Protocol.CellId;
}

const same = (a: Protocol.Revision | null | undefined, b: Protocol.Revision | null) =>
  (a ?? null) === null
    ? b === null
    : b !== null && a?.execution_id === b.execution_id && a.update === b.update;

const label = (cell: Document.Cell) => (cell.name === "_" ? cell.id : cell.name);

/** The range of a one-based line of `code`, from its first non-blank character. */
function lineRange(code: string, line: number | null) {
  const text = line === null ? undefined : code.split("\n")[line - 1];

  if (line === null || text === undefined) {
    return null;
  }

  return {
    start: { line: line - 1, character: text.length - text.trimStart().length },
    end: { line: line - 1, character: text.length },
  };
}

/** A failed outcome for an error the worker reported, or a refused transfer. */
function thrown(
  code: string,
  result: Extract<Messages.Result, { status: "failed" }>,
  kind: "exception" | "transfer" = "exception",
): Protocol.ExecutionOutcome {
  return {
    kind: "failed",
    error: {
      kind,
      source: "lua",
      severity: "error",
      message: result.message,
      range: lineRange(code, result.line),
      name: result.name ?? "Error",
      traceback: { mimetype: "text/plain", data: result.traceback },
      related: [],
    },
  };
}

/** What an execution reports when its runtime has no worker. */
const cancelledRun: Engine.Done = { result: { status: "cancelled" }, updated: [] };

/** A refused transfer, as the worker reports one. */
const refused = (message: string): Messages.Result => ({
  status: "failed",
  name: "TransferError",
  message,
  traceback: "TransferError: " + message,
  line: null,
});

/** A failed outcome for a diagnostic that keeps a cell from running. */
const diagnosed = (diagnostic: Analysis.Diagnostic): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: { ...diagnostic, name: null, traceback: null },
});

/** Builds the backend of one notebook. */
export const make = (options: Options): Backend.Make =>
  Effect.fnUntraced(function* (ctx) {
    const scope = yield* Scope.Scope;
    const permit = yield* Semaphore.make(1);
    const report = (event: Backend.Event) => Effect.runSync(ctx.report(event));
    /** Which cell's execution bound each name in the worker's namespace. */
    const owners = new Map<string, Protocol.CellId>();
    const revisions = new Map<string, Protocol.Revision>();
    const results = new Map<string, Result>();
    /** The live values the runtime declared when it started, with their current values. */
    const live = new Map<string, Pick<Bindings.Binding, "id" | "value" | "control">>();
    /** The live values whose numbers are Lua floats, so a committed `10` binds `10.0`. */
    const floating = new Set<string>();
    const relations = new Map<string, { runId: string; rows: Rows.Snapshot }>();

    const display = (
      runId: Protocol.RunId,
      executionId: Protocol.ExecutionId,
      result: Extract<Messages.Result, { status: "succeeded" }>,
    ) => {
      if (result.rows) {
        relations.set(executionId, { runId, rows: result.rows });
      }
      if (result.output !== null || result.rows) {
        report(
          Backend.Event.OutputDisplayed({
            executionId,
            media: result.output,
            relation: result.rows && {
              revision: executionId,
              columns: result.rows.columns,
              rows: result.rows.data.length,
            },
          }),
        );
      }
    };
    let engine: Engine.Engine | null = null;
    /** The runtime the worker serves, whose namespace variable reports describe. */
    let current: Protocol.RuntimeId | null = null;
    let active: Active | null = null;
    let tokens = 0;
    /** Counts launches and stops, so a launch or worker of an ended runtime is ignored. */
    let generation = 0;
    let launching: Promise<void> | null = null;
    /** The latest revision the notebook analyzed. */
    let committed = ctx.document;

    const forgetAll = () => {
      owners.clear();
      revisions.clear();
      results.clear();
    };

    const handlers = (
      runtimeId: Protocol.RuntimeId,
      launch: number,
    ): Engine.Handlers => ({
      console: (executionId, stream, text) =>
        report(
          Backend.Event.ConsoleAppended({
            executionId: Protocol.Schemas.ExecutionId.make(executionId),
            content: { kind: "text", stream, text },
          }),
        ),
      reset: () => {
        if (launch !== generation) {
          return;
        }

        engine = null;
        forgetAll();
        report(
          Backend.Event.Reset({
            runtimeId,
            reason:
              "A cell did not stop within a second of being asked to, so its worker was terminated and the runtime replaced",
          }),
        );
      },
      exit: (reason) => {
        if (launch !== generation) {
          return;
        }

        engine = null;
        forgetAll();
        report(Backend.Event.Exited({ runtimeId, reason }));
      },
    });

    /**
     * Whether a cell's last result still holds for `document` once the run evaluates
     * the cells in `rerun`, which `rerun` may gain ancestors as the plan grows.
     */
    const currency = (
      document: Document.State,
      graph: Analysis.Graph,
      rerun: ReadonlySet<string>,
    ) => {
      const memo = new Map<string, boolean>();

      const current = (id: string): boolean => {
        const known = memo.get(id);

        if (known !== undefined) {
          return known;
        }

        memo.set(id, false);
        const cell = document.cells.get(id);
        const last = results.get(id);
        const analysis = graph.cells[id];
        const refs = analysis?.refs ?? [];
        const valid =
          !rerun.has(id) &&
          cell !== undefined &&
          last !== undefined &&
          analysis !== undefined &&
          !cell.config.disabled &&
          Analysis.blocking(analysis) === undefined &&
          last.fingerprint === cell.code_fingerprint &&
          Object.keys(last.inputs).length === refs.length &&
          refs.every(
            (name) =>
              Object.hasOwn(last.inputs, name) &&
              same(revisions.get(name), last.inputs[name] ?? null),
          ) &&
          analysis.defs.every((name) => owners.get(name) === id) &&
          (analysis.parents ?? []).every(current);

        memo.set(id, valid);

        return valid;
      };

      return current;
    };

    /** The cells a run evaluates, in order. */
    const plan = (run: Backend.CellRun, graph: Analysis.Graph) => {
      const selected = new Set<string>(run.cellIds);

      if (options.onCellChange === "autorun") {
        for (const id of Analysis.descendants(graph, run.cellIds)) {
          selected.add(id);
        }
      }

      // An ancestor that reads from a selected cell is not current, so it joins the
      // plan as well, and the memo stays valid because only stale cells join.
      const current = currency(run.document, graph, selected);

      for (const id of selected) {
        for (const parent of graph.cells[id]?.parents ?? []) {
          if (!current(parent)) {
            selected.add(parent);
          }
        }
      }

      return Analysis.topological(graph, selected, [
        ...run.document.cells.keys(),
      ]).flatMap((id) => run.document.cells.get(id) ?? []);
    };

    /** Forgets names whose cell left `document` or, per `defines`, no longer defines them. */
    const prune = (
      document: Document.State,
      defines: (owner: Protocol.CellId, name: string) => boolean,
    ) => {
      const gone = [...owners].flatMap(([name, owner]) =>
        document.cells.has(owner) && defines(owner, name) ? [] : [name],
      );

      for (const name of gone) {
        owners.delete(name);
        revisions.delete(name);

        if (current !== null) {
          report(Backend.Event.VariableUnbound({ runtimeId: current, name }));
        }
      }

      for (const id of results.keys()) {
        if (!document.cells.has(id)) {
          results.delete(id);
        }
      }

      if (gone.length > 0) {
        engine?.forget(gone);
      }
    };

    /** Forgets the names of deleted cells, unless a run is using the namespace. */
    const pruneDeleted = () => {
      if (active === null) {
        prune(committed, () => true);
      }
    };

    /** Takes the names planned cells bound out of the namespace, as their executions retire. */
    const release = (cellIds: ReadonlySet<string>) => {
      const names = [...owners].flatMap(([name, owner]) =>
        cellIds.has(owner) ? [name] : [],
      );

      for (const name of names) {
        owners.delete(name);
        revisions.delete(name);
      }

      for (const id of cellIds) {
        results.delete(id);
      }

      if (names.length > 0) {
        engine?.forget(names);
      }
    };

    /** Evaluates a cell's own code in the worker. */
    const code = Effect.fnUntraced(function* (
      cell: Document.Cell,
      parsed: Analysis.Cell,
      text: string,
      refs: ReadonlyArray<string>,
      executionId: Protocol.ExecutionId,
      token: number,
    ) {
      const outputs = parsed.defs;
      const inputs = refs.filter((name) => owners.has(name));
      const running = engine;
      const { result } = running
        ? yield* Effect.promise(() =>
            running.run({
              kind: "run",
              executionId,
              run: token,
              source: compile(text, parsed.ending, outputs),
              label: label(cell),
              inputs,
              outputs,
              track: [],
            }),
          )
        : cancelledRun;

      return result;
    });

    /**
     * Runs a cell form: an import binds the JSON its spool holds for the handle, an
     * export captures the JSON the worker serialized, whose receipt becomes the
     * execution's output, and a live value binds the value its binding holds.
     */
    const transfer = Effect.fnUntraced(function* (
      form: Analysis.Form,
      executionId: Protocol.ExecutionId,
      token: number,
    ) {
      const spool = options.spool;
      const running = engine;

      if (running === null) {
        return cancelledRun.result;
      }

      if (form.kind === "live") {
        if (form.problem !== null) {
          return refused(form.problem);
        }
        const { result } = yield* Effect.promise(() =>
          running.run({
            kind: "load",
            executionId,
            run: token,
            name: form.name,
            text: JSON.stringify(live.get(form.name)?.value ?? form.value),
            float: form.float,
          }),
        );

        return result;
      }

      if (spool === undefined) {
        return refused(
          "This host has no spool, so mori.load and mori.export cannot run here",
        );
      }

      if (form.kind === "load") {
        if (form.handle === null) {
          return refused("mori has not transferred " + form.name + " to lua");
        }

        const text = yield* Effect.result(
          spool.load({ notebookId: ctx.notebookId, handle: form.handle }),
        );

        if (Result.isFailure(text)) {
          return refused(text.failure.message);
        }

        const { result } = yield* Effect.promise(() =>
          running.run({
            kind: "load",
            executionId,
            run: token,
            name: form.name,
            text: text.success,
          }),
        );

        return result;
      }

      const { result } = yield* Effect.promise(() =>
        running.run({
          kind: "export",
          executionId,
          run: token,
          name: form.name,
          limit: spool.limit,
        }),
      );

      if (result.status !== "succeeded") {
        return result;
      }
      const request = { notebookId: ctx.notebookId, name: form.name };
      const capture =
        result.arrow && spool.captureTable
          ? spool.captureTable({ ...request, chunks: result.arrow })
          : result.json !== undefined
            ? spool.capture({ ...request, json: result.json })
            : undefined;
      if (!capture) {
        return refused("The spool cannot capture this table");
      }
      const receipt = yield* Effect.result(capture);

      return Result.isFailure(receipt)
        ? refused(receipt.failure.message)
        : { status: "succeeded" as const, output: receipt.success, variables: [] };
    });

    /** Evaluates a cell whose start the run reported. */
    const evaluate = Effect.fnUntraced(function* (
      cell: Document.Cell,
      executionId: Protocol.ExecutionId,
      graph: Analysis.Graph,
      state: Active,
    ) {
      const token = state.token;
      const analysis = graph.cells[cell.id];
      const parsed = graph.sources.get(cell.id);
      const refs = analysis?.refs ?? [];
      const dependsOn = Object.fromEntries(
        refs.map((name) => [name, revisions.get(name) ?? null]),
      );
      const blocked = Analysis.blocking(analysis);

      if (blocked !== undefined || parsed === undefined || parsed.text === null) {
        report(
          Backend.Event.Completed({
            executionId,
            dependsOn,
            outcome: diagnosed(
              blocked ??
                parsed?.error ?? {
                  source: "lua",
                  kind: "syntax-error",
                  severity: "error",
                  message: "The cell does not parse",
                  range: null,
                  related: [],
                },
            ),
          }),
        );

        return "failed" as const;
      }

      const result =
        parsed.form === null
          ? yield* code(cell, parsed, parsed.text, refs, executionId, token)
          : yield* transfer(parsed.form, executionId, token);

      switch (result.status) {
        case "succeeded": {
          display(state.runId, executionId, result);

          for (const variable of result.variables) {
            owners.set(variable.name, cell.id);
            revisions.set(variable.name, { execution_id: executionId, update: 0 });
            report(Backend.Event.VariableBound({ executionId, ...variable }));
          }

          results.set(cell.id, {
            fingerprint: cell.code_fingerprint,
            inputs: dependsOn,
          });
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: { kind: "succeeded" },
            }),
          );

          return "succeeded" as const;
        }
        case "failed":
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: thrown(
                cell.code,
                result,
                parsed.form === null ? "exception" : "transfer",
              ),
            }),
          );

          return "failed" as const;
        case "cancelled":
          report(
            Backend.Event.Completed({
              executionId,
              dependsOn,
              outcome: { kind: "cancelled" },
            }),
          );

          return "cancelled" as const;
      }
    });

    const runCells = Effect.fnUntraced(function* (run: Backend.CellRun, state: Active) {
      const graph = Analysis.analyze(run.document, {
        spool: options.spool !== undefined,
      });

      prune(run.document, (owner, name) =>
        (graph.cells[owner]?.defs ?? []).includes(name),
      );
      const cells = plan(run, graph);
      const executions = cells.map((cell) => ({
        id: Ids.execution(),
        cellId: cell.id,
        codeFingerprint: cell.code_fingerprint,
      }));

      release(new Set(cells.map((cell) => cell.id)));
      report(Backend.Event.Planned({ runId: run.runId, executions }));
      const skipped = new Map<string, Skip>();
      let outcome: "succeeded" | "failed" | "cancelled" = "succeeded";

      for (const [index, cell] of cells.entries()) {
        const executionId = executions[index]?.id;

        if (executionId === undefined) {
          continue;
        }

        // From this check to the report of the cell's skip or start nothing yields, so
        // a cancellation either comes first and the cell neither skips nor starts, or
        // finds that reported.
        if (state.aborted) {
          outcome = "cancelled";
          break;
        }

        const analysis = graph.cells[cell.id];
        const blocked =
          Analysis.blocking(analysis) !== undefined ||
          (graph.sources.get(cell.id)?.text ?? null) === null;
        const upstream = (analysis?.parents ?? []).flatMap((parent) => {
          const skip = skipped.get(parent);

          return skip === undefined ? [] : [{ parent, skip }];
        });

        // A cell's own blocking diagnostic comes before the skips of its parents, so
        // every member of a cycle fails with its diagnostic.
        if (cell.config.disabled || (upstream.length > 0 && !blocked)) {
          const first = upstream[0];
          const skip: Skip = cell.config.disabled
            ? { reason: "disabled", cause: cell.id }
            : (first?.skip ?? { reason: "upstream-failed", cause: cell.id });

          skipped.set(cell.id, { reason: skip.reason, cause: skip.cause });
          const refs = analysis?.refs ?? [];

          report(
            Backend.Event.Completed({
              executionId,
              dependsOn: Object.fromEntries(
                refs.map((name) => [name, revisions.get(name) ?? null]),
              ),
              outcome: {
                kind: "skipped",
                reason: skip.reason,
                message: cell.config.disabled
                  ? "This cell is disabled."
                  : skip.reason === "disabled"
                    ? "A cell this one reads from is disabled."
                    : "A cell this one reads from did not complete.",
                related:
                  skip.cause === cell.id
                    ? []
                    : [
                        {
                          cell_id: skip.cause,
                          range: null,
                          message: "Did not complete",
                        },
                        { cell_id: cell.id, range: null, message: "Reads from it" },
                      ],
              },
            }),
          );
          continue;
        }

        report(Backend.Event.Started({ executionId }));

        const ended = yield* evaluate(cell, executionId, graph, state);

        if (ended === "cancelled") {
          outcome = "cancelled";
          break;
        }

        if (ended === "failed") {
          outcome = "failed";
          skipped.set(cell.id, { reason: "upstream-failed", cause: cell.id });
        }
      }

      report(Backend.Event.RunDone({ runId: run.runId, outcome }));
    });

    const execute = Effect.fnUntraced(function* (run: Backend.CodeRun, state: Active) {
      const executionId = Ids.execution();
      const parsed = Analysis.parseCell(run.code);

      // The scratch run holds the namespace, so a cell deleted during an earlier run
      // has its names forgotten now.
      prune(committed, () => true);
      report(
        Backend.Event.Planned({
          runId: run.runId,
          executions: [
            {
              id: executionId,
              cellId: null,
              codeFingerprint: Protocol.Schemas.CodeFingerprint.make(
                fingerprint(run.code),
              ),
            },
          ],
        }),
      );

      if (state.aborted) {
        report(Backend.Event.RunDone({ runId: run.runId, outcome: "cancelled" }));

        return;
      }

      report(Backend.Event.Started({ executionId }));

      if (parsed.text === null || parsed.error !== null) {
        report(
          Backend.Event.Completed({
            executionId,
            outcome: diagnosed(
              parsed.error ?? {
                source: "lua",
                kind: "syntax-error",
                severity: "error",
                message: "The code does not parse",
                range: null,
                related: [],
              },
            ),
          }),
        );
        report(Backend.Event.RunDone({ runId: run.runId, outcome: "failed" }));

        return;
      }

      // Assigned names start from the namespace too, so `a += 1` reads the value of `a`.
      const inputs = [...new Set([...parsed.reads, ...parsed.assigned])].filter(
        (name) => owners.has(name),
      );
      const running = engine;
      const { result, updated } = running
        ? yield* Effect.promise(() =>
            running.run({
              kind: "run",
              executionId,
              run: state.token,
              source: compile(parsed.text ?? "", parsed.ending, []),
              label: "scratch",
              inputs,
              outputs: [],
              track: inputs,
            }),
          )
        : cancelledRun;

      for (const variable of updated) {
        const revision = revisions.get(variable.name);

        if (revision !== undefined && current !== null) {
          revisions.set(variable.name, { ...revision, update: revision.update + 1 });
          report(Backend.Event.VariableUpdated({ runtimeId: current, ...variable }));
        }
      }

      if (result.status === "succeeded") {
        display(run.runId, executionId, result);
      }

      report(
        Backend.Event.Completed({
          executionId,
          outcome:
            result.status === "failed"
              ? thrown(run.code, result)
              : { kind: result.status },
        }),
      );
      report(Backend.Event.RunDone({ runId: run.runId, outcome: result.status }));
    });

    /**
     * Runs `work` as the active run, one at a time, without blocking the command.
     *
     * The run is active from the moment the notebook hands it over, so a cancellation
     * that arrives before its work begins still stops it.
     */
    const activate = (
      runId: Protocol.RunId,
      work: (state: Active) => Effect.Effect<void>,
    ) =>
      Effect.suspend(() => {
        const state: Active = { runId, token: ++tokens, aborted: false };

        active = state;

        return work(state).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (active === state) {
                active = null;
              }

              pruneDeleted();
            }),
          ),
          permit.withPermits(1),
          Effect.forkIn(scope),
          Effect.asVoid,
        );
      });

    const interrupt = Effect.sync(() => {
      if (active !== null) {
        active.aborted = true;
      }

      engine?.interrupt();
    });

    const cancel = (runId: Protocol.RunId) =>
      Effect.sync(() => {
        if (active?.runId === runId) {
          active.aborted = true;
          engine?.cancel(active.token);
        }
      });

    /** Ends the runtime's launch and worker, whichever exist. */
    const shutdown = Effect.promise(async () => {
      const launch = launching;
      const stopping = engine;

      generation++;
      launching = null;
      engine = null;
      await launch;
      await stopping?.stop();
    });

    yield* Effect.addFinalizer(() =>
      shutdown.pipe(Effect.ensuring(Effect.sync(() => relations.clear()))),
    );

    const backend: Backend.Backend = {
      queryRelation: (executionId, revision, query) =>
        Effect.try({
          try: () => {
            const held = relations.get(executionId);
            return held && revision === executionId
              ? RelationQuery.query(held.rows, query)
              : null;
          },
          catch: (error) =>
            new Backend.BackendError({
              message: error instanceof Error ? error.message : String(error),
            }),
        }),
      prepare: () => Effect.void,
      start: (runtimeId) =>
        Effect.sync(() => {
          const launch = ++generation;

          current = runtimeId;
          live.clear();
          floating.clear();

          const document = ctx.currentDocument?.() ?? committed;
          const graph = Analysis.analyze(document, {
            spool: options.spool !== undefined,
          });

          for (const [id, parsed] of graph.sources) {
            const form = parsed.form;

            if (
              form?.kind === "live" &&
              form.problem === null &&
              Analysis.blocking(graph.cells[id]) === undefined
            ) {
              live.set(form.name, {
                id: form.name,
                value: form.value,
                control: form.control,
              });
              if (form.float) {
                floating.add(form.name);
              }
            }
          }
          const bindings = [...live.values()];

          launching = Engine.spawn(handlers(runtimeId, launch)).then(
            async (spawned) => {
              if (launch !== generation) {
                await spawned.stop();
                return;
              }

              engine = spawned;
              report(
                Backend.Event.Running({
                  runtimeId,
                  version: spawned.version,
                  bindings,
                }),
              );
            },
            (error: unknown) => {
              if (launch === generation) {
                report(Backend.Event.Exited({ runtimeId, reason: String(error) }));
              }
            },
          );
        }),
      commitBinding: (id, value) =>
        Effect.gen(function* () {
          const binding = live.get(id);

          if (binding === undefined || !Bindings.accepts(binding.control, value)) {
            return yield* new Protocol.Problems.InvalidRequestProblem({
              detail: `The runtime has no live value ${id} that accepts this value`,
            });
          }
          live.set(id, { ...binding, value });
          const revision = revisions.get(id);

          if (engine === null || revision === undefined || current === null) {
            return;
          }
          engine.assign(id, JSON.stringify(value), floating.has(id));
          revisions.set(id, { ...revision, update: revision.update + 1 });

          // Under `lazy`, an owner such as a composite host runs the readers itself.
          if (options.onCellChange !== "autorun" || ctx.schedule === undefined) {
            return;
          }
          const document = ctx.currentDocument?.() ?? committed;
          const graph = Analysis.analyze(document, {
            spool: options.spool !== undefined,
          });
          const readers = [...document.cells.values()].flatMap((cell) =>
            graph.cells[cell.id]?.refs.includes(id) ? [cell.id] : [],
          );

          yield* ctx.schedule(current, document.etag, readers);
        }),
      syntax: { language: "lua", describe: Analysis.describe },
      readValue: (name, revision, accept) =>
        Effect.tryPromise({
          try: async () =>
            engine?.read(name, revision.execution_id, revision.update, accept) ?? null,
          catch: (cause) =>
            new Backend.BackendError({
              message: cause instanceof Error ? cause.message : String(cause),
            }),
        }),
      stop: (runtimeId) =>
        Effect.suspend(() => {
          // The launch in progress sees the new generation and ends its worker.
          generation++;

          if (active !== null) {
            active.aborted = true;
          }

          return Effect.gen(function* () {
            yield* shutdown;
            yield* permit.withPermits(1)(Effect.void);
            forgetAll();
            report(Backend.Event.Stopped({ runtimeId }));
          }).pipe(Effect.forkIn(scope), Effect.asVoid);
        }),
      runCells: (run) => activate(run.runId, (state) => runCells(run, state)),
      execute: (run) => activate(run.runId, (state) => execute(run, state)),
      cancel,
      interrupt,
      replyInput: (inputId) =>
        Effect.fail(
          new Protocol.Problems.NotFoundProblem({ detail: `No input ${inputId}` }),
        ),
      forget: (runId) =>
        Effect.sync(() => {
          for (const [executionId, held] of relations) {
            if (held.runId === runId) {
              relations.delete(executionId);
            }
          }
        }),
      analyze: (document) =>
        Effect.sync(() => {
          const graph = Analysis.analyze(document, {
            spool: options.spool !== undefined,
          });

          committed = document;
          pruneDeleted();

          return graph.cells;
        }),
      save: options.save,
    };

    return backend;
  });
