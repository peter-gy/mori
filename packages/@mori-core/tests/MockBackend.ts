/**
 * An in-memory backend whose cells are scripts of one command per line.
 *
 * `let x = 1` binds `x`, `use x` reads it, `print hi` writes to stdout, `show hi` sets
 * the output, `sleep 50` waits, `ask name?` waits for an input, and `fail boom` raises.
 * Analysis reports `let` names as definitions and `use` names as references.
 *
 * Tests of other workspace packages import it as `@mori/core/testing/MockBackend`.
 *
 * @module
 */
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";
import * as Backend from "../src/Backend.ts";
import type * as Document from "../src/Document.ts";
import * as Ids from "../src/Ids.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Problems, Schemas } from "../src/Protocol.ts";

export interface Options {
  /** How long a runtime takes to become ready, in milliseconds. */
  readonly startDelay?: number;
  /** How long a runtime takes to report that it stopped, in milliseconds. */
  readonly stopDelay?: number;
  /** Report `Exited` instead of `Running` when a runtime starts. */
  readonly failStart?: string;
  /** How long a reply takes to return once it delivered the answer, in milliseconds. */
  readonly replyDelay?: number;
  /** How long analysis takes, in milliseconds. */
  readonly analysisDelay?: number;
  /** Leave scratch execution out, as an engine without it would. */
  readonly withoutExecute?: boolean;
  /** Replaces the default save, which accepts every revision. */
  readonly save?: Backend.Backend["save"];
  /** How clients read the cells, which the mock leaves to the marimo convention otherwise. */
  readonly syntax?: Backend.Backend["syntax"];
  /** A decision every start must carry, which a preparation without it asks for. */
  readonly needs?: {
    readonly id: string;
    readonly prompt: string;
    readonly options: ReadonlyArray<{ readonly id: string; readonly label: string }>;
  };
}

/** What a test can observe and drive for one notebook's backend. */
export interface Instance {
  readonly calls: Array<string>;
  /** The decisions each `start` received, in call order. */
  readonly decisions: Array<Readonly<Record<string, string>> | undefined>;
  readonly report: (event: Backend.Event) => Effect.Effect<void>;
  /** The runtime the backend last started, or null before its first start. */
  readonly runtime: () => Protocol.RuntimeId | null;
  /** Makes the live runtime exit on its own. */
  readonly crash: (reason: string) => Effect.Effect<void>;
  /** Makes the live runtime lose its namespace, as an engine that ended a stuck worker. */
  readonly reset: (reason: string) => Effect.Effect<void>;
}

const statements = (code: string) =>
  code
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

/** The names a cell defines and reads. */
function analyzeCode(code: string) {
  const defs: Array<string> = [];
  const refs: Array<string> = [];

  for (const line of statements(code)) {
    const bound = /^let (\w+) = /.exec(line);

    if (bound?.[1]) {
      defs.push(bound[1]);
    }
    const used = /^use (\w+)$/.exec(line);

    if (used?.[1]) {
      refs.push(used[1]);
    }
  }

  return { defs, refs };
}

export function make(options: Options = {}) {
  const instances = new Map<string, Instance>();

  const backend: Backend.Make = ({ notebookId, report }) =>
    Effect.gen(function* () {
      const scope = yield* Scope.Scope;
      const calls: Array<string> = [];
      const decisions: Instance["decisions"] = [];
      let runtimeId: Protocol.RuntimeId | null = null;
      let active: { runId: string; fiber: Fiber.Fiber<void> } | null = null;
      // A crash ends work without reporting it, as a dead process would.
      let crashed = false;
      const replies = new Map<string, Deferred.Deferred<string>>();

      const execute = Effect.fnUntraced(function* (
        executionId: Protocol.ExecutionId,
        code: string,
      ) {
        yield* report(Backend.Event.Started({ executionId }));

        for (const line of statements(code)) {
          const [command = "", ...rest] = line.split(" ");
          const argument = rest.join(" ");

          if (command === "let") {
            const [name = "_", , ...value] = rest;
            yield* report(
              Backend.Event.VariableBound({
                executionId,
                name,
                type: "int",
                preview: value.join(" "),
              }),
            );
          } else if (command === "print") {
            yield* report(
              Backend.Event.ConsoleAppended({
                executionId,
                content: { kind: "text", stream: "stdout", text: `${argument}\n` },
              }),
            );
          } else if (command === "show") {
            yield* report(
              Backend.Event.OutputDisplayed({
                executionId,
                media: { mimetype: "text/plain", data: argument },
              }),
            );
          } else if (command === "sleep") {
            yield* Effect.sleep(Number(argument));
          } else if (command === "ask") {
            const id = Ids.item();
            const reply = yield* Deferred.make<string>();
            replies.set(id, reply);
            yield* report(
              Backend.Event.InputRequested({ executionId, prompt: argument, id }),
            );
            const value = yield* Deferred.await(reply);
            yield* report(
              Backend.Event.OutputDisplayed({
                executionId,
                media: { mimetype: "text/plain", data: value },
              }),
            );
          } else if (command === "fail") {
            yield* report(
              Backend.Event.Completed({
                executionId,
                outcome: {
                  kind: "failed",
                  error: {
                    kind: "exception",
                    message: argument,
                    source: "mock",
                    severity: "error",
                    range: null,
                    name: "MockError",
                    traceback: null,
                    related: [],
                  },
                },
              }),
            );

            return false;
          }
        }

        yield* report(
          Backend.Event.Completed({ executionId, outcome: { kind: "succeeded" } }),
        );

        return true;
      });

      /** Runs planned executions in order, and on interruption cancels what remains. */
      const perform = (
        runId: Protocol.RunId,
        planned: ReadonlyArray<{
          readonly id: Protocol.ExecutionId;
          readonly code: string;
        }>,
      ) =>
        Effect.gen(function* () {
          yield* report(
            Backend.Event.Planned({
              runId,
              executions: planned.map(({ id, code }) => ({
                id,
                cellId: null,
                codeFingerprint: Schemas.CodeFingerprint.make(`text-v1:${code}`),
              })),
            }),
          );
          let failed = false;

          for (const { id, code } of planned) {
            if (!(yield* execute(id, code))) {
              failed = true;
            }
          }

          yield* report(
            Backend.Event.RunDone({ runId, outcome: failed ? "failed" : "succeeded" }),
          );
        });

      const launch = Effect.fnUntraced(function* (
        runId: string,
        work: Effect.Effect<void>,
      ) {
        // An interrupt can arrive before the first turn. Install the RunDone handler
        // before the worker accepts that interrupt.
        const fiber = yield* work.pipe(
          Effect.interruptible,
          Effect.onInterrupt(() =>
            crashed
              ? Effect.void
              : report(
                  Backend.Event.RunDone({
                    runId: Schemas.RunId.make(runId),
                    outcome: "cancelled",
                  }),
                ),
          ),
          Effect.ensuring(
            Effect.sync(() => {
              if (active?.runId === runId) {
                active = null;
              }
            }),
          ),
          Effect.forkIn(scope, { uninterruptible: true }),
        );

        active = { runId, fiber };
      });

      const stopActive = Effect.suspend(() => {
        const current = active;
        active = null;

        return current ? Fiber.interrupt(current.fiber) : Effect.void;
      });

      const instance: Instance = {
        calls,
        decisions,
        report,
        runtime: () => runtimeId,
        crash: (reason) =>
          Effect.gen(function* () {
            crashed = true;
            yield* stopActive;
            crashed = false;

            if (runtimeId) {
              yield* report(Backend.Event.Exited({ runtimeId, reason }));
            }
          }),
        reset: (reason) =>
          Effect.gen(function* () {
            crashed = true;
            yield* stopActive;
            crashed = false;

            if (runtimeId) {
              yield* report(Backend.Event.Reset({ runtimeId, reason }));
            }
          }),
      };

      instances.set(notebookId, instance);

      const commands: Backend.Backend<Readonly<Record<string, string>> | undefined> = {
        prepare: (choices) =>
          Effect.suspend(() =>
            options.needs !== undefined && choices?.[options.needs.id] === undefined
              ? Effect.fail(
                  new Problems.DecisionRequiredProblem({ decisions: [options.needs] }),
                )
              : Effect.succeed(choices),
          ),
        start: (id, choices) =>
          Effect.gen(function* () {
            calls.push(`start ${id}`);
            decisions.push(choices);
            runtimeId = id;

            const ready = options.failStart
              ? report(
                  Backend.Event.Exited({ runtimeId: id, reason: options.failStart }),
                )
              : report(Backend.Event.Running({ runtimeId: id, version: "mock-1" }));

            yield* report(
              Backend.Event.Starting({ runtimeId: id, message: "Launching" }),
            );

            if (options.startDelay) {
              yield* ready.pipe(Effect.delay(options.startDelay), Effect.forkIn(scope));
            } else {
              yield* ready;
            }
          }),
        stop: (id) =>
          Effect.gen(function* () {
            calls.push(`stop ${id}`);
            yield* stopActive;
            const stopped = report(Backend.Event.Stopped({ runtimeId: id }));

            if (options.stopDelay) {
              yield* stopped.pipe(
                Effect.delay(options.stopDelay),
                Effect.forkIn(scope),
              );
            } else {
              yield* stopped;
            }
          }),
        runCells: ({ runId, document, cellIds }) =>
          Effect.gen(function* () {
            calls.push(`run ${cellIds.join(",")}`);

            const planned = cellIds.flatMap((cellId) => {
              const cell = document.cells.get(cellId);

              return cell ? [{ id: Ids.execution(), cell }] : [];
            });

            yield* launch(
              runId,
              Effect.gen(function* () {
                yield* report(
                  Backend.Event.Planned({
                    runId,
                    executions: planned.map(({ id, cell }) => ({
                      id,
                      cellId: cell.id,
                      codeFingerprint: cell.code_fingerprint,
                    })),
                  }),
                );
                let failed = false;

                for (const { id, cell } of planned) {
                  if (!(yield* execute(id, cell.code))) {
                    failed = true;
                  }
                }

                yield* report(
                  Backend.Event.RunDone({
                    runId,
                    outcome: failed ? "failed" : "succeeded",
                  }),
                );
              }),
            );
          }),
        cancel: (runId) =>
          Effect.gen(function* () {
            calls.push(`cancel ${runId}`);

            if (active?.runId === runId) {
              yield* stopActive;
            }
          }),
        interrupt: Effect.gen(function* () {
          calls.push("interrupt");
          yield* stopActive;
        }),
        replyInput: (inputId, value) =>
          Effect.sync(() => {
            calls.push(`reply ${inputId} ${value}`);
            const reply = replies.get(inputId);
            replies.delete(inputId);

            if (reply) {
              Deferred.doneUnsafe(reply, Exit.succeed(value));
            }
          }).pipe(Effect.andThen(Effect.sleep(options.replyDelay ?? 0))),
        forget: (runId) => Effect.sync(() => calls.push(`forget ${runId}`)),
        analyze: (document: Document.State) =>
          Effect.gen(function* () {
            calls.push(`analyze ${document.version}`);

            if (options.analysisDelay) {
              yield* Effect.sleep(options.analysisDelay);
            }
            const cells: Record<string, Protocol.CellAnalysis> = {};
            const definers = new Map<string, Protocol.CellId>();

            for (const cell of document.cells.values()) {
              for (const name of analyzeCode(cell.code).defs) {
                definers.set(name, cell.id);
              }
            }

            for (const cell of document.cells.values()) {
              const { defs, refs } = analyzeCode(cell.code);

              const parents = [
                ...new Set(refs.flatMap((name) => definers.get(name) ?? [])),
              ];

              cells[cell.id] = { defs, refs, parents, diagnostics: [] };
            }

            return cells;
          }),
      };

      const executeCode = ({ runId, code }: Backend.CodeRun) =>
        Effect.gen(function* () {
          calls.push(`execute ${code}`);
          yield* launch(runId, perform(runId, [{ id: Ids.execution(), code }]));
        });
      const backend = options.withoutExecute
        ? commands
        : { ...commands, execute: executeCode };
      return {
        ...backend,
        ...(options.save && { save: options.save }),
        ...(options.syntax && { syntax: options.syntax }),
      };
    });

  return { backend, instances };
}
