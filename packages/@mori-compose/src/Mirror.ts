/**
 * The translation of one composite runtime's child records into the composite's own
 * executions, outputs, inputs, and bindings.
 *
 * The coordinator hands its mirror every record an execution child delivers about its
 * executions and items, in log order and under the coordinator's lock. Child ids are
 * unique only within their child, so each engine's child has its own maps, and a
 * mirror lives as long as its composite runtime. An entry leaves when the child retires
 * its record, when core forgets the public run, or with the runtime.
 *
 * A child execution of a projected cell stands for a public execution of the run whose
 * attempt the child run is. A bridge's execution stands for the staged revision it
 * loaded, and an export's execution files its capture once it succeeded and its
 * receipt arrived. Child revisions translate through the execution they name, and an
 * origin outlives the child execution for a value carried forward.
 *
 * @module
 */
import * as Backend from "@mori/core/Backend";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import type { ReadResult } from "@mori/core/Value";
import * as Output from "@mori/protocol/Output";
import * as Relations from "@mori/protocol/Relations";
import { Deferred, Effect, Result } from "effect";
import * as Child from "./Child.ts";
import * as Grammar from "./Grammar.ts";
import type * as Projection from "./Projection.ts";
import * as Results from "./Results.ts";
import { failure, plan } from "./Run.ts";
import type { Attempt, RunState, Segment, Staged } from "./Run.ts";
import type * as Spool from "./Spool.ts";

type Outcome = Protocol.ExecutionOutcome;

type Related = Protocol.CellAnalysis["diagnostics"][number]["related"];

/** The records a mirror translates: a child's executions and their items. */
type Translated = Exclude<
  Child.Record,
  { readonly _tag: "Runtime" | "Run" | "BindingRemoved" | "Invalid" | "Lost" }
>;

/** What a mirror translates between: a runtime's children and the public results. */
export interface Options {
  readonly projections: ReadonlyMap<string, Projection.Projection>;
  readonly spool: Spool.Spool;
  readonly results: Results.Results;
  /** The live attempt whose child run is `childRun` on `kind`. */
  readonly attempt: (kind: string, childRun: string) => Attempt | undefined;
  readonly report: (event: Backend.Event) => Effect.Effect<void>;
  readonly publishSegment: (run: RunState, segment: Segment) => Effect.Effect<void>;
}

/** One composite runtime's translation of its children's records. */
export interface Mirror {
  /** Translates one record of the execution child of `kind`, under the lock. */
  readonly observe: (kind: string, record: Translated) => Effect.Effect<void>;
  /** The child and child input a public input stands for. */
  readonly input: (
    id: string,
  ) => { readonly child: Child.Child; readonly input: string } | undefined;
  /** Samples the child binding a public revision stands for, or null when none does. */
  readonly read: (
    name: string,
    revision: Protocol.Revision,
    accept?: string,
  ) => Effect.Effect<ReadResult | null, Child.ChildError>;
  /**
   * Forgets the child executions of a public run the results released, and every origin
   * whose public execution they no longer hold.
   */
  readonly forget: (runId: string) => void;
}

/** A child execution of an export cell, and the capture it produced. */
interface Export {
  readonly kind: "export";
  readonly attempt: Attempt;
  readonly name: string;
  media: Protocol.Media | null;
  /** The child revision the export read, once it succeeded. */
  read: { readonly revision: Protocol.Revision | null } | null;
  /** Whether its receipt went to the spool, which takes each receipt once. */
  adopted: boolean;
  /** How long the export took in the child, once it completed. */
  ms: number | null;
}

/** What one child execution stands for. */
type Private =
  | {
      readonly kind: "cell";
      readonly attempt: Attempt;
      readonly exec: Results.Execution;
      /** Each child console item's public id, and what it last showed. */
      readonly consoles: Map<
        string,
        { readonly id: Protocol.ItemId; readonly shown: string }
      >;
    }
  | {
      readonly kind: "bridge";
      readonly attempt: Attempt;
      readonly staged: Staged | null;
    }
  | Export;

/** The child records translated for one child. */
interface Translation {
  /** What each child execution stands for, by child execution id. */
  readonly executions: Map<string, Private>;
  /**
   * The public execution each child cell execution stands for, kept after the child
   * retires the execution, since a value carried forward keeps its revision.
   */
  readonly origins: Map<string, Protocol.ExecutionId>;
  /**
   * The composite revision each child bridge execution loaded, kept after its run is
   * forgotten, since a bridge that still holds its revision is not loaded again.
   */
  readonly loads: Map<string, Protocol.Revision>;
  /** The public binding each child variable item stands for, by child item id. */
  readonly variables: Map<
    string,
    {
      readonly name: string;
      readonly exec: Results.Execution;
      readonly execution: string;
    }
  >;
  /** The public input each child input stands for, by child input id. */
  readonly inputs: Map<
    string,
    { readonly id: Protocol.ItemId; readonly execution: string }
  >;
}

/** The milliseconds between two child timestamps, or null when either is missing. */
const span = (from: string | null, to: string | null) =>
  from === null || to === null ? null : Math.max(0, Date.parse(to) - Date.parse(from));

/** The composite revision a child revision stands for, or null when none does. */
function revisionOf(
  translation: Translation,
  revision: Protocol.Revision | null,
): Protocol.Revision | null {
  if (revision === null) {
    return null;
  }

  const owner = translation.executions.get(revision.execution_id);
  const origin = translation.origins.get(revision.execution_id);

  return owner?.kind === "bridge"
    ? (owner.staged?.revision ?? null)
    : owner?.kind === "cell"
      ? { execution_id: owner.exec.id, update: revision.update }
      : origin !== undefined
        ? { execution_id: origin, update: revision.update }
        : (translation.loads.get(revision.execution_id) ?? null);
}

/** A child execution's `depends_on`, in composite revisions. */
function dependsOf(
  translation: Translation,
  dependsOn: Readonly<Record<string, Protocol.Revision | null>>,
) {
  return Object.fromEntries(
    Object.entries(dependsOn).map(([name, revision]) => [
      name,
      revisionOf(translation, revision),
    ]),
  );
}

/** Makes the mirror of one composite runtime. */
export function make(options: Options): Mirror {
  const { projections, results, report } = options;
  const translations = new Map<string, Translation>(
    [...projections.keys()].map((kind) => [
      kind,
      {
        executions: new Map(),
        origins: new Map(),
        loads: new Map(),
        variables: new Map(),
        inputs: new Map(),
      },
    ]),
  );
  /** Where each public input goes: the child and the child input it mirrors. */
  const inputs = new Map<
    string,
    { readonly child: Child.Child; readonly input: string }
  >();

  /** The public cell a private cell stands for, with a bridge standing for its definer. */
  const publicCell = (run: RunState, kind: string, privateId: string) => {
    const owner = projections.get(kind)?.owner(privateId);

    return owner?.kind === "cell"
      ? owner.id
      : owner?.kind === "bridge"
        ? run.analysis?.definers.get(owner.name)
        : undefined;
  };

  const related = (run: RunState, kind: string, entries: Related) =>
    entries.flatMap((entry) => {
      const id = publicCell(run, kind, entry.cell_id);
      const parsed = id === undefined ? undefined : run.analysis?.info.get(id)?.parsed;

      return id === undefined || parsed === undefined
        ? []
        : [
            {
              ...entry,
              cell_id: Protocol.Schemas.CellId.make(id),
              range: Grammar.shift(entry.range, parsed),
            },
          ];
    });

  /**
   * The public outcome of a child cell execution.
   *
   * An engine skips the readers of a bridge that failed, and the composite reports
   * the failed transfer on each of them instead, with the engine's own message.
   */
  const outcomeOf = (
    exec: Results.Execution,
    attempt: Attempt,
    outcome: Outcome,
  ): Outcome => {
    const run = attempt.run;
    const kind = attempt.kind;
    const parsed = run.analysis?.info.get(exec.cell)?.parsed;

    switch (outcome.kind) {
      case "failed":
        return {
          kind: "failed",
          error: {
            ...outcome.error,
            range:
              parsed === undefined
                ? outcome.error.range
                : Grammar.shift(outcome.error.range, parsed),
            related: related(run, kind, outcome.error.related),
          },
        };
      case "skipped": {
        const cause = outcome.related[0]?.cell_id;
        const transfer = cause === undefined ? undefined : attempt.failures.get(cause);

        // Cancelling a run ends its transfers, which fails the bridges that wait for them.
        if (transfer !== undefined && run.fenced) {
          return { kind: "cancelled" };
        }

        if (cause !== undefined && transfer !== undefined) {
          const definer = publicCell(run, kind, cause);
          const owner = projections.get(kind)?.owner(cause);

          return failure(
            "transfer",
            transfer,
            definer === undefined || owner?.kind !== "bridge"
              ? []
              : [
                  {
                    cell_id: Protocol.Schemas.CellId.make(definer),
                    range: null,
                    message: `Defines ${owner.name}`,
                  },
                ],
          );
        }

        return { ...outcome, related: related(run, kind, outcome.related) };
      }
      default:
        return outcome;
    }
  };

  /**
   * The public execution a child execution's cause stands for, when it is a cell's
   * execution in the same composite run, the only kind of cause the protocol names.
   */
  const causeOf = (
    translation: Translation,
    run: RunState,
    execution: Protocol.Execution,
  ) => {
    const caused =
      execution.caused_by_id === null
        ? undefined
        : translation.executions.get(execution.caused_by_id);

    return caused?.kind === "cell" && caused.exec.run === run.id
      ? caused.exec.id
      : null;
  };

  /** Maps a child execution of an attempt to its public execution, admitting extras. */
  const claim = (
    translation: Translation,
    attempt: Attempt,
    execution: Protocol.Execution,
    privateId: string,
    cell: string,
  ) =>
    Effect.gen(function* () {
      const reserved = attempt.planned.get(privateId);

      if (reserved !== undefined) {
        attempt.planned.delete(privateId);

        return reserved;
      }

      // The child evaluated a cell the plan left out, or one cell twice, so the
      // evaluation gets a public execution of its own in the same run.
      const [admitted] = yield* plan(
        results,
        attempt.run,
        [cell],
        causeOf(translation, attempt.run, execution),
      );

      if (admitted !== undefined) {
        attempt.segment.executions.push(admitted);
        yield* options.publishSegment(attempt.run, attempt.segment);
      }

      return admitted;
    });

  /** What a child execution stands for, mapping it on first sight. */
  const entryOf = (
    kind: string,
    translation: Translation,
    execution: Protocol.Execution,
  ) =>
    Effect.gen(function* () {
      const known = translation.executions.get(execution.id);

      if (known !== undefined) {
        return known;
      }

      const attempt =
        execution.run_id === null ? undefined : options.attempt(kind, execution.run_id);
      const privateId = execution.cell_id;
      const owner =
        privateId === null ? undefined : projections.get(kind)?.owner(privateId);

      if (attempt === undefined || privateId === null || owner === undefined) {
        return undefined;
      }

      let entry: Private;

      if (owner.kind === "cell") {
        const exec = yield* claim(translation, attempt, execution, privateId, owner.id);

        if (exec === undefined) {
          return undefined;
        }

        entry = { kind: "cell", attempt, exec, consoles: new Map() };
        translation.origins.set(execution.id, exec.id);
      } else if (owner.kind === "bridge") {
        entry = {
          kind: "bridge",
          attempt,
          staged: attempt.bridges.get(privateId) ?? null,
        };
        if (entry.staged !== null) {
          translation.loads.set(execution.id, entry.staged.revision);
        }
      } else {
        entry = {
          kind: "export",
          attempt,
          name: owner.name,
          media: null,
          read: null,
          adopted: false,
          ms: null,
        };
      }

      translation.executions.set(execution.id, entry);

      return entry;
    });

  /**
   * Files the capture of an export once it succeeded and showed its receipt, in
   * whichever order the two arrive.
   */
  const capture = (translation: Translation, entry: Export) =>
    Effect.gen(function* () {
      if (entry.read === null || entry.media === null || entry.adopted) {
        return;
      }

      entry.adopted = true;

      const run = entry.attempt.run;
      const revision = revisionOf(translation, entry.read.revision);

      if (revision === null) {
        run.transfers.set(entry.name, `The export of ${entry.name} read no revision`);

        return;
      }

      // The coordinator's lock is held, which a cancellation needs, so a disk that does
      // not answer holds the adoption up only until the run is fenced.
      const adopted = yield* Effect.raceFirst(
        options.spool.adopt(
          entry.attempt.child.id,
          entry.name,
          entry.media,
          Results.owner(revision.execution_id),
        ),
        Effect.andThen(
          Deferred.await(run.fence),
          Effect.fail({ message: `The export of ${entry.name} was cancelled` }),
        ),
      ).pipe(Effect.result);

      if (Result.isFailure(adopted)) {
        run.transfers.set(entry.name, adopted.failure.message);

        return;
      }

      results.file(entry.name, revision, adopted.success.digest, entry.ms);
      run.transfers.delete(entry.name);
    });

  /** Publishes what a child execution's record says. */
  const progress = (
    kind: string,
    translation: Translation,
    execution: Protocol.Execution,
  ) =>
    Effect.gen(function* () {
      const entry = yield* entryOf(kind, translation, execution);
      const state = execution.state;

      if (entry === undefined) {
        return;
      }

      if (entry.kind === "cell") {
        const exec = entry.exec;
        const cause = causeOf(translation, entry.attempt.run, execution);

        // A child can name the cause on any frame, so the first one that does sets it,
        // before the execution completes and its cause can no longer change.
        if (cause !== null) {
          yield* results.attribute(exec, cause);
        }

        // A child republishes a completed execution whose own code updated a value
        // it read, with the entry advanced to the update.
        if (exec.state.status === "completed") {
          return state.status === "completed"
            ? yield* results.reread(exec, dependsOf(translation, state.depends_on))
            : undefined;
        }

        // The child's own times go through, so an execution published late, as
        // after a held answer, keeps the duration the child measured.
        if (state.status === "running") {
          yield* results.start(exec, state.started_at);
        } else if (state.status === "completed") {
          if (state.started_at !== null) {
            yield* results.start(exec, state.started_at);
          }

          // The child cancelled work the composite never asked it to cancel, so its
          // runtime is ending, and the fault that follows settles the execution.
          if (state.outcome.kind === "cancelled" && !entry.attempt.run.fenced) {
            entry.attempt.abandoned = true;

            return;
          }

          yield* results.complete(
            exec,
            outcomeOf(exec, entry.attempt, state.outcome),
            dependsOf(translation, state.depends_on),
            state.completed_at,
          );
        }

        return;
      }

      if (state.status !== "completed") {
        return;
      }

      if (entry.kind === "bridge") {
        const bridge = execution.cell_id;
        const input =
          bridge === null ? undefined : entry.attempt.segment.inputs.get(bridge);

        if (
          bridge !== null &&
          input !== undefined &&
          state.outcome.kind === "succeeded"
        ) {
          entry.attempt.segment.inputs.set(bridge, {
            ...input,
            materialize_ms: span(state.started_at, state.completed_at),
          });
          yield* options.publishSegment(entry.attempt.run, entry.attempt.segment);
        }

        if (state.outcome.kind === "failed" && execution.cell_id !== null) {
          entry.attempt.failures.set(execution.cell_id, state.outcome.error.message);

          // A blob that is missing or damaged left the spool, so its revision has
          // no capture and the next reader's plan runs the producer again.
          if (
            entry.staged !== null &&
            options.spool.blob(entry.staged.digest) === undefined
          ) {
            results.invalidate(entry.staged.digest);
          }
        }

        return;
      }

      if (state.outcome.kind !== "succeeded") {
        entry.attempt.run.transfers.set(
          entry.name,
          state.outcome.kind === "failed"
            ? state.outcome.error.message
            : `The export of ${entry.name} was ${state.outcome.kind}`,
        );

        return;
      }

      entry.read = { revision: state.depends_on[entry.name] ?? null };
      entry.ms = span(state.started_at, state.completed_at);
      yield* capture(translation, entry);
    });

  /**
   * Brings a public binding to the execution and revision a child record names: a
   * record of another execution binds the name anew, at the revision it carried
   * forward when it kept an earlier execution's value, and each later update of the
   * binding advances it to the child's revision, one public update at a time.
   */
  const advance = (
    translation: Translation,
    exec: Results.Execution,
    variable: Protocol.Variable,
  ) =>
    Effect.gen(function* () {
      const details = {
        name: variable.name,
        type: variable.type,
        preview: variable.preview,
      };
      const carried =
        variable.revision.execution_id === variable.execution_id
          ? undefined
          : (revisionOf(translation, variable.revision) ?? undefined);

      const held = results.binding(variable.name);
      const { update } = variable.revision;

      if (held?.execution !== exec.id) {
        return yield* results.bind(exec, details, carried);
      }

      if (held.revision.update >= update) {
        // A later frame of the same binding describes its value better, as marimo's
        // preview of a value it formatted after binding it does.
        return yield* results.bind(exec, details, held.revision);
      }

      return yield* results.update(details, update);
    });

  /** Mirrors an output, console entry, input, or variable of a child execution. */
  const item = (
    translation: Translation,
    record: Extract<Translated, { _tag: "Output" | "Console" | "Input" | "Variable" }>,
  ) =>
    Effect.gen(function* () {
      switch (record._tag) {
        case "Output": {
          const entry = translation.executions.get(record.output.execution_id);
          // The child's output describes its table and capped text in its own media.
          // The composite describes its own, so it shows what the child showed.
          const table = Relations.detach(record.output.media);
          const capped = Output.detach(table.media);
          const child =
            entry?.kind === "cell" || entry?.kind === "export"
              ? entry.attempt.child
              : undefined;
          // The composite caps text itself, so it shows the whole text the child capped.
          const full =
            capped.preview === undefined || child?.readOutput === undefined
              ? null
              : yield* child.readOutput(record.output.id, capped.preview.revision);
          const media =
            full === null ? capped.media : { mimetype: "text/plain", data: full };

          if (entry?.kind === "export") {
            entry.media = media;

            return yield* capture(translation, entry);
          }

          if (entry?.kind !== "cell") {
            return;
          }

          const held = entry.attempt.child;

          yield* results.display(
            entry.exec,
            media,
            table.descriptor === undefined || held.queryRelation === undefined
              ? null
              : {
                  child: held,
                  execution: record.output.execution_id,
                  // The child lists the formats it writes, and none when this host
                  // cannot reach its export.
                  descriptor: {
                    ...table.descriptor,
                    export: held.exportRelation ? (table.descriptor.export ?? []) : [],
                  },
                },
          );

          return;
        }
        case "Console": {
          const entry = translation.executions.get(record.console.execution_id);

          if (entry?.kind !== "cell") {
            return;
          }

          const before = entry.consoles.get(record.console.id);
          const id = before?.id ?? Ids.item();
          const shown = JSON.stringify(record.console.content);

          if (before?.shown !== shown) {
            entry.consoles.set(record.console.id, { id, shown });
            yield* report(
              Backend.Event.ConsoleAppended({
                executionId: entry.exec.id,
                content: record.console.content,
                id,
              }),
            );
          }

          return;
        }
        case "Input": {
          const input = record.input;
          const entry = translation.executions.get(input.execution_id);

          // Core cancels a public input when its execution completes, and answers
          // one when its reply reaches the child, so only a new prompt goes out.
          if (
            entry?.kind !== "cell" ||
            input.status !== "pending" ||
            translation.inputs.has(input.id)
          ) {
            return;
          }

          const id = Ids.item();

          translation.inputs.set(input.id, { id, execution: input.execution_id });
          inputs.set(id, { child: entry.attempt.child, input: input.id });

          return yield* report(
            Backend.Event.InputRequested({
              executionId: entry.exec.id,
              prompt: input.prompt,
              password: input.password,
              id,
            }),
          );
        }
        case "Variable": {
          const variable = record.variable;
          const entry = translation.executions.get(variable.execution_id);

          if (entry?.kind !== "cell") {
            return;
          }

          translation.variables.set(variable.id, {
            name: variable.name,
            exec: entry.exec,
            execution: variable.execution_id,
          });

          return yield* advance(translation, entry.exec, variable);
        }
      }
    });

  /** Unbinds the public name a child variable item held, when it still holds it. */
  const unbind = (translation: Translation, id: string) =>
    Effect.suspend(() => {
      const bound = translation.variables.get(id);

      translation.variables.delete(id);

      return bound === undefined
        ? Effect.void
        : results.unbind(bound.name, bound.exec.id);
    });

  const forgetExecution = (translation: Translation, id: string) => {
    const entry = translation.executions.get(id);
    if (entry?.kind === "cell") {
      results.dropTable(entry.exec);
    }
    translation.executions.delete(id);
    for (const [key, input] of translation.inputs) {
      if (input.execution === id) {
        inputs.delete(input.id);
        translation.inputs.delete(key);
      }
    }
    for (const [key, variable] of translation.variables) {
      if (variable.execution === id) {
        translation.variables.delete(key);
      }
    }
  };

  return {
    observe: (kind, record) =>
      Effect.gen(function* () {
        const translation = translations.get(kind);

        if (translation === undefined) {
          return;
        }

        switch (record._tag) {
          case "Execution":
            return yield* progress(kind, translation, record.execution);
          case "ExecutionRemoved":
            for (const [id, variable] of translation.variables) {
              if (variable.execution === record.id) {
                yield* unbind(translation, id);
              }
            }
            return forgetExecution(translation, record.id);
          case "Output":
          case "Console":
          case "Input":
          case "Variable":
            return yield* item(translation, record);
          case "Idle":
            return;
          case "VariableRemoved":
            return yield* unbind(translation, record.id);
        }
      }),
    input: (id) => inputs.get(id),
    read: (name, revision, accept) => {
      for (const [kind, translation] of translations) {
        const bound = [...translation.variables.values()].find(
          (binding) =>
            binding.name === name && binding.exec.id === revision.execution_id,
        );
        const projection = projections.get(kind);

        if (bound !== undefined && projection !== undefined) {
          return Effect.flatMap(projection.execution, (child) =>
            child.readValue
              ? child.readValue(
                  name,
                  {
                    execution_id: Protocol.Schemas.ExecutionId.make(bound.execution),
                    update: revision.update,
                  },
                  accept,
                )
              : kind === "python"
                ? Effect.fail(
                    new Child.ChildError({
                      message: `Python binding ${name} has no held export. Read it in a JavaScript or SQL cell and run the producer to capture its revision.`,
                    }),
                  )
                : Effect.succeed(null),
          );
        }
      }

      return Effect.succeed(null);
    },
    forget: (runId) => {
      for (const translation of translations.values()) {
        for (const [id, entry] of translation.executions) {
          if (entry.attempt.run.id === runId) {
            forgetExecution(translation, id);
          }
        }

        for (const [id, origin] of translation.origins) {
          if (!results.holds(origin)) {
            translation.origins.delete(id);
          }
        }

        for (const [id, loaded] of translation.loads) {
          if (!results.holds(loaded.execution_id)) {
            translation.loads.delete(id);
          }
        }
      }
    },
  };
}
