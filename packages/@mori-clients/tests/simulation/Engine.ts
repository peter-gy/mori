/**
 * The engine of one simulated notebook, and a ledger of what reached it and what it
 * reported, which is the truth that every page is held to.
 *
 * It runs the scripts of the core's mock. `show big 7` displays a text too long for its
 * record, and `show table 7` a table of one row that holds `7`.
 *
 * @module
 */
import * as Relations from "@mori/protocol/Relations";
import * as Backend from "@mori/core/Backend";
import type * as Protocol from "@mori/core/Protocol";
import * as Value from "@mori/core/Value";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { Effect } from "effect";

/** What the engine reported of one execution. */
interface Execution {
  readonly runId: string;
  readonly cellId: string | null;
  /** How it ended, or null when the engine never said. */
  outcome: string | null;
  /** The text it displayed last. */
  output: string | null;
  readonly console: Array<string>;
  readonly variables: Map<string, string>;
}

/** What the engine did for a run, and whether it finished it. */
interface Run {
  readonly executions: Array<string>;
  ended: "finished" | "cancelled" | null;
}

/** What reached an engine and what it reported, in order. */
export class Ledger {
  readonly executions = new Map<string, Execution>();
  readonly runs = new Map<string, Run>();
  /** The execution the engine planned last for each cell. */
  readonly latest = new Map<string, string>();
  /** The answers each input got. */
  readonly answers = new Map<string, Array<string>>();
  /** The values the binding was given, by runtime, oldest first. */
  readonly values = new Map<string, Array<Protocol.Json>>();
  readonly started = new Set<string>();
  /** The runtimes that have started and not gone down. */
  readonly up = new Set<string>();
  /** The runtime each preparation led to, or null while it led to none. */
  readonly preparations: Array<string | null> = [];
  readonly stopped = new Set<string>();
  /** The text of each table, by the revision that names it. */
  readonly tables = new Map<string, string>();
  runtime: string | null = null;

  receive(runId: string): void {
    this.runs.set(runId, { executions: [], ended: null });
  }

  /** Notes a report as the engine makes it. */
  report(event: Backend.Event): void {
    switch (event._tag) {
      case "Stopped":
      case "Exited":
      case "Reset":
        this.up.delete(event.runtimeId);
        break;
      case "Planned":
        for (const { id, cellId } of event.executions) {
          this.runs.get(event.runId)?.executions.push(id);
          this.executions.set(id, {
            runId: event.runId,
            cellId,
            outcome: null,
            output: null,
            console: [],
            variables: new Map(),
          });
          if (cellId !== null) {
            this.latest.set(cellId, id);
          }
        }
        break;
      case "Completed": {
        const execution = this.executions.get(event.executionId);
        if (execution !== undefined) {
          execution.outcome = event.outcome.kind;
        }
        break;
      }
      case "OutputDisplayed": {
        const execution = this.executions.get(event.executionId);
        if (execution !== undefined) {
          execution.output = event.media?.data ?? null;
        }
        break;
      }
      case "ConsoleAppended":
        if (event.content.kind === "text") {
          this.executions.get(event.executionId)?.console.push(event.content.text);
        }
        break;
      case "VariableBound":
        this.executions
          .get(event.executionId)
          ?.variables.set(event.name, event.preview ?? "");
        break;
      case "RunDone": {
        const run = this.runs.get(event.runId);
        if (run !== undefined) {
          run.ended = event.outcome === "cancelled" ? "cancelled" : "finished";
        }
        break;
      }
      default:
        break;
    }
  }

  /** How a run ended by what the engine said of it and its executions. */
  outcome(runId: string): string | null {
    const run = this.runs.get(runId);

    if (run === undefined || run.ended !== "finished") {
      return run?.ended ?? null;
    }
    return run.executions.some((id) => this.executions.get(id)?.outcome === "failed")
      ? "failed"
      : "succeeded";
  }
}

const knob = {
  id: "knob",
  value: 0,
  control: { kind: "number" as const, min: 0, max: 1000, step: 1 },
};

/** How long the engine takes to read a table or a value, in which cells can run again. */
const reading = 1000;

/** The text `show big n` displays, longer than an output's record holds. */
const big = (text: string) => `${text} `.repeat(Math.ceil(20_000 / (text.length + 1)));

/** Makes the engine of one notebook, which notes everything in `ledger`. */
export const make = Effect.fnUntraced(function* (
  context: Backend.Context,
  options: {
    readonly ledger: Ledger;
    readonly save: NonNullable<Backend.Backend["save"]>;
    /** How long each of its steps takes, in milliseconds. */
    readonly delay: number;
    /** Called with a promise the host breaks towards its engine. */
    readonly breaks: (line: string) => void;
    /** Leaves it to the host to see that a run with a failed cell failed. */
    readonly terse: boolean;
  },
) {
  const { ledger, delay } = options;
  const mock = MockBackend.make({
    save: options.save,
    startDelay: delay,
    stopDelay: delay,
    analysisDelay: delay,
  });
  let tables = 0;
  let bound = 0;

  /** What the engine reports in place of what the script did. */
  const told = (event: Backend.Event): Backend.Event => {
    if (event._tag === "Running") {
      return Backend.Event.Running({ ...event, bindings: [knob] });
    }
    if (event._tag === "RunDone" && event.outcome === "failed" && options.terse) {
      return Backend.Event.RunDone({ ...event, outcome: "succeeded" });
    }
    if (event._tag === "VariableBound") {
      // Every run binds a value of its own, so a reader can tell two runs apart.
      return Backend.Event.VariableBound({
        ...event,
        preview: `${event.preview ?? ""} #${(bound += 1)}`,
      });
    }
    if (event._tag !== "OutputDisplayed" || !event.media) {
      return event;
    }
    const { data } = event.media;

    if (data.startsWith("big ")) {
      return Backend.Event.OutputDisplayed({
        ...event,
        media: { ...event.media, data: big(data) },
      });
    }
    if (!data.startsWith("table ")) {
      return event;
    }
    const revision = Relations.Revision.make(`t${(tables += 1)}`);
    ledger.tables.set(revision, data);

    return Backend.Event.OutputDisplayed({
      ...event,
      relation: { revision, columns: [{ name: "n", type: "INT" }], rows: 1 },
    });
  };

  const engine = yield* mock.backend({
    ...context,
    report: (event) =>
      Effect.suspend(() => {
        const reported = told(event);
        ledger.report(reported);

        return context.report(reported);
      }),
  });
  const instance = mock.instances.get(context.notebookId);

  const backend: Backend.Backend<unknown> = {
    ...engine,
    prepare: () =>
      Effect.suspend(() => {
        const preparation = ledger.preparations.push(null) - 1;

        return Effect.as(Effect.sleep(delay), preparation);
      }),
    start: (runtimeId, prepared) =>
      Effect.suspend(() => {
        if (ledger.up.size > 0) {
          options.breaks(
            `runtime ${runtimeId} starts beside ${[...ledger.up].join()}, which is still up`,
          );
        }
        ledger.preparations[Number(prepared)] = runtimeId;
        ledger.started.add(runtimeId);
        ledger.up.add(runtimeId);
        ledger.runtime = runtimeId;

        return engine.start(runtimeId, undefined);
      }),
    stop: (runtimeId) =>
      Effect.suspend(() => {
        ledger.stopped.add(runtimeId);

        return engine.stop(runtimeId);
      }),
    runCells: (run) =>
      Effect.suspend(() => {
        ledger.receive(run.runId);

        return engine.runCells(run);
      }),
    execute: (run) =>
      Effect.suspend(() => {
        ledger.receive(run.runId);

        return engine.execute?.(run) ?? Effect.void;
      }),
    replyInput: (inputId, value) =>
      Effect.suspend(() => {
        ledger.answers.set(inputId, [...(ledger.answers.get(inputId) ?? []), value]);

        return engine.replyInput?.(inputId, value) ?? Effect.void;
      }),
    // Any cell can be tried, and one that fails does not fit.
    syntax: {
      engine: "mock",
      language: "text",
      describe: () => ({
        language: "text",
        parameters: [],
        sql: null,
        manual: false,
        reversible: true,
      }),
    },
    rehearse: ({ document, cellId, admit }) =>
      Effect.gen(function* () {
        yield* Effect.sleep(delay);
        if (document.cells.get(cellId)?.code.startsWith("fail") === true) {
          return Backend.Rehearsed.Refused({
            cellId,
            error: {
              source: "simulation",
              kind: "failure",
              severity: "error",
              message: "It fails",
              range: null,
              related: [],
            },
          });
        }
        yield* admit;
        yield* Effect.sleep(delay);

        return Backend.Rehearsed.Fits({ drop: Effect.void });
      }),
    commitBinding: (_id, value) =>
      Effect.andThen(
        Effect.sleep(delay),
        Effect.sync(() => {
          const runtime = ledger.runtime ?? "";
          ledger.values.set(runtime, [...(ledger.values.get(runtime) ?? []), value]);
        }),
      ),
    // The engine answers from what it holds once it gets to it, whatever the revision
    // asked for, so only the host can tell that a cell ran again meanwhile.
    queryRelation: (executionId) =>
      Effect.andThen(
        Effect.sleep(reading),
        Effect.sync(() => {
          const text = ledger.executions.get(executionId)?.output;

          return text === undefined || text === null
            ? null
            : { kind: "page" as const, offset: 0, total: 1, rows: [[text]] };
        }),
      ),
    readValue: (name) =>
      Effect.andThen(
        Effect.sleep(reading),
        Effect.sync(() => {
          // Scratch code runs beside the cells and leaves their names alone.
          const holder = [...ledger.executions.values()].findLast(
            ({ cellId, variables }) => cellId !== null && variables.has(name),
          );

          return holder === undefined
            ? null
            : Value.json(holder.variables.get(name) ?? null);
        }),
      ),
  };

  return { backend, instance };
});
