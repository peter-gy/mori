/**
 * The public results of one composite notebook: its executions, the revision each name
 * holds, and the captures and tables that serve them.
 *
 * Engines and links both produce results, and this module alone decides what they do to
 * the public record. It follows the rules `@mori/core` applies to the reports it makes,
 * so the revision it holds for a name is the one the notebook publishes. Planning a
 * cell takes the bindings of the cell's previous execution away. An execution that is
 * no longer its cell's latest binds nothing. A binding starts at its execution's update
 * 0, or at the revision it carried forward, and each later update advances it by one.
 *
 * A capture is filed under the revision its bytes hold. It stays while its execution is
 * retained or a name still holds that revision, as a value carried forward from a
 * released execution does, and its pin in the spool goes with it.
 *
 * @module
 */
import * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import type * as Protocol from "@mori/core/Protocol";
import type * as Relations from "@mori/protocol/Relations";
import { Effect } from "effect";
import type * as Child from "./Child.ts";

export type Reads = Readonly<Record<string, Protocol.Revision | null>>;

/** The child table behind the output an execution shows. */
interface Table {
  readonly child: Child.Child;
  /** The child execution that holds the table. */
  readonly execution: Protocol.ExecutionId;
  readonly descriptor: Relations.Descriptor;
}

/** A public execution, and what was published for it. */
export interface Execution {
  readonly id: Protocol.ExecutionId;
  readonly cell: Protocol.CellId;
  readonly run: Protocol.RunId;
  /** The composite runtime it was planned in. */
  readonly runtime: Protocol.RuntimeId | null;
  readonly fingerprint: Protocol.CodeFingerprint;
  /** `Document.Cell.created` of its cell, which an undo of a deletion does not bring back. */
  readonly created: number;
  /** The public execution whose code was running when it was scheduled, once known. */
  readonly cause: Protocol.ExecutionId | null;
  readonly state:
    | { readonly status: "queued" }
    | { readonly status: "running" }
    | {
        readonly status: "completed";
        readonly outcome: Protocol.ExecutionOutcome;
        readonly dependsOn: Reads;
      };
  /** The table its output shows, which clients query. */
  readonly table: Table | null;
}

/** A name an execution bound, with how clients show its value. */
interface Value {
  readonly name: string;
  readonly type: string | null;
  readonly preview: string | null;
}

/** The execution that binds a name, with its cell, and the revision the name holds. */
interface Binding {
  readonly cell: Protocol.CellId;
  readonly execution: Protocol.ExecutionId;
  readonly revision: Protocol.Revision;
}

/** The bytes the spool holds of a revision. */
interface Capture {
  readonly digest: string;
  readonly execution: Protocol.ExecutionId;
  /** How long reading the value took. */
  readonly ms: number | null;
}

/** What the results report to and release from. */
export interface Options {
  readonly report: (event: Backend.Event) => Effect.Effect<void>;
  /** Releases every blob the spool pins for `owner`. */
  readonly release: (owner: string) => Effect.Effect<void>;
}

/** The public results of one composite notebook. */
export interface Results {
  /** Forgets every binding, as a runtime does when it starts or ends. */
  readonly begin: (runtime: Protocol.RuntimeId | null) => void;
  /** Publishes a queued execution of each of `cells` the run's document holds. */
  readonly plan: (
    run: { readonly id: Protocol.RunId; readonly document: Document.State },
    cells: ReadonlyArray<string>,
    cause: Protocol.ExecutionId | null,
  ) => Effect.Effect<ReadonlyArray<Execution>>;
  /** Names what caused an execution, once and before it completes. */
  readonly attribute: (
    execution: Execution,
    cause: Protocol.ExecutionId,
  ) => Effect.Effect<void>;
  /** Starts an execution once, at `at` when a child reported when it began. */
  readonly start: (
    execution: Execution,
    at?: Protocol.Timestamp | null,
  ) => Effect.Effect<void>;
  /** Completes an execution once. */
  readonly complete: (
    execution: Execution,
    outcome: Protocol.ExecutionOutcome,
    dependsOn?: Reads,
    at?: Protocol.Timestamp | null,
  ) => Effect.Effect<void>;
  /**
   * Advances what a completed execution read to `dependsOn` where its own code updated
   * a value after it completed, so its result stays current.
   */
  readonly reread: (execution: Execution, dependsOn: Reads) => Effect.Effect<void>;
  /** Shows `media`, and the table behind it, unless the execution already shows both. */
  readonly display: (
    execution: Execution,
    media: Protocol.Media | null,
    table: Table | null,
  ) => Effect.Effect<void>;
  /** Drops the table behind an execution's output once its child no longer holds it. */
  readonly dropTable: (execution: Execution) => void;

  /** The execution that binds `name` and the revision it holds, when it is bound. */
  readonly binding: (name: string) => Binding | undefined;
  /**
   * Binds a name to its cell's latest execution, at `revision` when the execution
   * carried forward an earlier value. Binding it again describes the value anew.
   */
  readonly bind: (
    execution: Execution,
    value: Value,
    revision?: Protocol.Revision,
  ) => Effect.Effect<void>;
  /** Advances a bound name to `update`, publishing each update between for `cause`. */
  readonly update: (
    value: Value,
    update: number,
    cause?: Backend.Cause,
  ) => Effect.Effect<void>;
  /** Unbinds `name` while `execution` binds it. */
  readonly unbind: (
    name: string,
    execution: Protocol.ExecutionId,
    cause?: Backend.Cause,
  ) => Effect.Effect<void>;

  /** Files the capture of `name` at a revision, which bridges read. */
  readonly file: (
    name: string,
    revision: Protocol.Revision,
    digest: string,
    ms: number | null,
  ) => void;
  readonly capture: (name: string, revision: Protocol.Revision) => Capture | undefined;
  /**
   * Forgets the captures of `name` at the updates before `revision`, which no cell reads
   * once a newer one is kept. Answers the digests its execution still needs, or null when
   * there was nothing to forget.
   */
  readonly supersede: (
    name: string,
    revision: Protocol.Revision,
  ) => ReadonlySet<string> | null;
  /** Forgets one capture, whose pin its owner releases. */
  readonly discard: (name: string, revision: Protocol.Revision) => void;

  readonly execution: (id: string) => Execution | undefined;
  /** The latest execution of a cell. */
  readonly latest: (cell: string) => Execution | undefined;
  /** Whether `name` holds `revision`, or a retained result read it there. */
  readonly reads: (name: string, revision: Protocol.Revision) => boolean;
  /**
   * Whether a child may still name an execution's revisions: it is retained, a name
   * holds one, or its cell's latest execution replaced it and may carry its value on.
   */
  readonly holds: (execution: string) => boolean;
  /** Forgets the cells `document` no longer has, deleted and created again included. */
  readonly keep: (document: Document.State) => void;
  /** Releases a run's executions, and each capture nothing holds. */
  readonly forget: (run: string) => Effect.Effect<void>;
  /** Releases every execution and capture, as the notebook does when it goes away. */
  readonly clear: Effect.Effect<void>;
}

/** Who pins the blobs captured for an execution's revisions. */
export const owner = (execution: string) => `revision:${execution}`;

const same = (a: Protocol.Revision, b: Protocol.Revision | null | undefined) =>
  a.execution_id === b?.execution_id && a.update === b.update;

const keyOf = (name: string, revision: Protocol.Revision) =>
  `${name}\u0000${revision.execution_id}\u0000${revision.update}`;

type Mutable<A> = { -readonly [K in keyof A]: A[K] };

/** Makes the results of a composite notebook, which begin empty. */
export function make({ report, release }: Options): Results {
  /** Every retained execution. The one place an execution's fields change. */
  const executions = new Map<string, Mutable<Execution> & { shown: string | null }>();
  const latest = new Map<string, Protocol.ExecutionId>();
  /** The execution each cell's latest one replaced. */
  const replaced = new Map<string, Protocol.ExecutionId>();
  const bindings = new Map<string, Binding>();
  const captures = new Map<string, Capture>();
  let runtime: Protocol.RuntimeId | null = null;

  const retire = (cell: string) => {
    const previous = latest.get(cell);

    for (const [name, binding] of bindings) {
      if (binding.execution === previous) {
        bindings.delete(name);
      }
    }

    return previous;
  };

  /** Whether a capture of an execution's revision still serves a reader. */
  const serves = (execution: string) =>
    executions.has(execution) ||
    [...bindings.values()].some(({ revision }) => revision.execution_id === execution);

  const results: Results = {
    begin: (next) => {
      runtime = next;
      bindings.clear();
    },
    plan: (run, cells, cause) =>
      Effect.gen(function* () {
        const planned = cells.flatMap((id) => {
          const cell = run.document.cells.get(id);

          if (cell === undefined) {
            return [];
          }

          const execution = {
            id: Ids.execution(),
            cell: cell.id,
            run: run.id,
            runtime,
            fingerprint: cell.code_fingerprint,
            created: cell.created,
            cause,
            state: { status: "queued" as const },
            table: null,
            shown: null,
          };
          const previous = retire(id);

          if (previous !== undefined) {
            replaced.set(id, previous);
          }

          latest.set(id, execution.id);
          executions.set(execution.id, execution);

          return [execution];
        });

        if (planned.length > 0) {
          yield* report(
            Backend.Event.Planned({
              runId: run.id,
              executions: planned.map((execution) => ({
                id: execution.id,
                cellId: execution.cell,
                codeFingerprint: execution.fingerprint,
                causedById: cause,
              })),
            }),
          );
        }

        return planned;
      }),
    attribute: ({ id }, cause) =>
      Effect.suspend(() => {
        const execution = executions.get(id);

        if (
          execution === undefined ||
          execution.cause !== null ||
          execution.state.status === "completed"
        ) {
          return Effect.void;
        }

        execution.cause = cause;

        return report(Backend.Event.Caused({ executionId: id, causedById: cause }));
      }),
    start: ({ id }, at = null) =>
      Effect.suspend(() => {
        const execution = executions.get(id);

        if (execution?.state.status !== "queued") {
          return Effect.void;
        }

        execution.state = { status: "running" };

        return report(Backend.Event.Started({ executionId: id, at: at ?? undefined }));
      }),
    complete: ({ id }, outcome, dependsOn = {}, at = null) =>
      Effect.suspend(() => {
        const execution = executions.get(id);

        if (execution === undefined || execution.state.status === "completed") {
          return Effect.void;
        }

        execution.state = { status: "completed", outcome, dependsOn };

        return report(
          Backend.Event.Completed({
            executionId: id,
            outcome,
            dependsOn,
            at: at ?? undefined,
          }),
        );
      }),
    reread: ({ id }, dependsOn) =>
      Effect.gen(function* () {
        const execution = executions.get(id);

        for (const [name, read] of Object.entries(dependsOn)) {
          const held = bindings.get(name)?.revision;

          if (
            execution?.state.status !== "completed" ||
            runtime === null ||
            held === undefined ||
            !same(held, read)
          ) {
            continue;
          }

          const before = execution.state.dependsOn[name];

          if (
            before === undefined ||
            before === null ||
            before.update === held.update
          ) {
            continue;
          }

          execution.state = {
            ...execution.state,
            dependsOn: { ...execution.state.dependsOn, [name]: held },
          };
          yield* report(
            Backend.Event.Advanced({ runtimeId: runtime, executionId: id, name }),
          );
        }
      }),
    display: ({ id }, media, table) =>
      Effect.suspend(() => {
        const execution = executions.get(id);

        if (execution === undefined) {
          return Effect.void;
        }

        const relation = table?.descriptor;
        const shown = JSON.stringify([media, relation]);

        execution.table = table;

        if (execution.shown === shown) {
          return Effect.void;
        }

        execution.shown = shown;

        return report(
          Backend.Event.OutputDisplayed({ executionId: id, media, relation }),
        );
      }),
    dropTable: ({ id }) => {
      const execution = executions.get(id);

      if (execution !== undefined) {
        execution.table = null;
      }
    },
    binding: (name) => bindings.get(name),
    bind: ({ id, cell }, value, revision) =>
      Effect.suspend(() => {
        if (latest.get(cell) !== id) {
          return Effect.void;
        }

        bindings.set(value.name, {
          cell,
          execution: id,
          revision: revision ?? { execution_id: id, update: 0 },
        });

        return report(
          Backend.Event.VariableBound({ executionId: id, ...value, revision }),
        );
      }),
    update: (value, update, cause) =>
      Effect.gen(function* () {
        for (
          let binding = bindings.get(value.name);
          binding !== undefined && runtime !== null && binding.revision.update < update;
          binding = bindings.get(value.name)
        ) {
          const revision = {
            ...binding.revision,
            update: binding.revision.update + 1,
          };

          bindings.set(value.name, { ...binding, revision });
          yield* report(
            Backend.Event.VariableUpdated({ runtimeId: runtime, ...value, cause }),
          );
        }
      }),
    unbind: (name, execution, cause) =>
      Effect.suspend(() => {
        if (runtime === null || bindings.get(name)?.execution !== execution) {
          return Effect.void;
        }

        bindings.delete(name);

        return report(
          Backend.Event.VariableUnbound({ runtimeId: runtime, name, cause }),
        );
      }),
    file: (name, revision, digest, ms) => {
      captures.set(keyOf(name, revision), {
        digest,
        execution: revision.execution_id,
        ms,
      });
    },
    capture: (name, revision) => captures.get(keyOf(name, revision)),
    supersede: (name, { execution_id: execution, update }) => {
      let found = false;

      for (let before = update - 1; before >= 0; before--) {
        found =
          captures.delete(keyOf(name, { execution_id: execution, update: before })) ||
          found;
      }

      return found
        ? new Set(
            captures
              .values()
              .filter((capture) => capture.execution === execution)
              .map(({ digest }) => digest),
          )
        : null;
    },
    discard: (name, revision) => {
      captures.delete(keyOf(name, revision));
    },
    execution: (id) => executions.get(id),
    latest: (cell) => executions.get(latest.get(cell) ?? ""),
    reads: (name, revision) =>
      same(revision, bindings.get(name)?.revision) ||
      [...executions.values()].some(
        ({ state }) =>
          state.status === "completed" && same(revision, state.dependsOn[name]),
      ),
    holds: (execution) =>
      serves(execution) || [...replaced.values()].some((id) => id === execution),
    keep: (document) => {
      for (const [cell, id] of latest) {
        const created = executions.get(id)?.created;

        if (document.cells.get(cell)?.created !== created) {
          retire(cell);
          latest.delete(cell);
          replaced.delete(cell);
        }
      }
    },
    forget: (run) =>
      Effect.gen(function* () {
        const released = new Set<string>();

        for (const [id, execution] of executions) {
          if (execution.run === run) {
            executions.delete(id);
            released.add(id);
          }
        }

        // A capture can outlive its execution while a name holds its revision, so each
        // release also looks for the captures an earlier one had to keep.
        for (const [key, capture] of captures) {
          if (!serves(capture.execution)) {
            captures.delete(key);
            released.add(capture.execution);
          }
        }

        yield* Effect.forEach(
          [...released].filter((id) => !serves(id)),
          (id) => release(owner(id)),
          { concurrency: "unbounded", discard: true },
        );
      }),
    clear: Effect.gen(function* () {
      const held = new Set<string>(executions.keys());

      for (const capture of captures.values()) {
        held.add(capture.execution);
      }
      // The spool may still be keeping a value for a revision that a name carried forward.
      for (const { revision } of bindings.values()) {
        held.add(revision.execution_id);
      }

      bindings.clear();
      executions.clear();
      captures.clear();

      yield* Effect.forEach(held, (id) => release(owner(id)), {
        concurrency: "unbounded",
        discard: true,
      });
    }),
  };

  return results;
}
