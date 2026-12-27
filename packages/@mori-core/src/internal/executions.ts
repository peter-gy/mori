/**
 * Runs, executions, and their items for one notebook.
 *
 * Every transition returns the records to publish in order. The notebook publishes
 * them under its lock, so clients see a cell's bindings leave before the next
 * execution is queued and its displayed result survive until the replacement settles.
 */
import * as Bundle from "@mori/protocol/Bundle";
import * as Output from "@mori/protocol/Output";
import * as Relations from "@mori/protocol/Relations";
import * as ConsoleText from "../Console.ts";
import * as Ids from "../Ids.ts";
import type * as Protocol from "../Protocol.ts";

/** A record to publish, or a removal. */
export type Change =
  | {
      readonly _tag: "Run";
      readonly run: Protocol.Run;
      readonly requestId: string | null;
    }
  | {
      readonly _tag: "Execution";
      readonly execution: Protocol.Execution;
      readonly requestId: string | null;
    }
  | {
      readonly _tag: "Item";
      readonly kind: "output" | "console" | "variable" | "input";
      readonly item:
        | Protocol.Output
        | Protocol.Console
        | Protocol.Variable
        | Protocol.Input;
      /** The run's request, or the request that answered or cancelled an input. */
      readonly requestId: string | null;
    }
  | {
      readonly _tag: "Removed";
      readonly kind: "run" | "execution" | "console" | "variable";
      readonly id: string;
      readonly requestId: string | null;
    }
  | { readonly _tag: "Released"; readonly runId: Protocol.RunId };

interface TrackedRun {
  run: Protocol.Run;
  readonly requestId: string | null;
  readonly executions: Set<string>;
  readonly retired: Set<string>;
  /** The cells deleted since the run was accepted, whose results it no longer shows. */
  readonly deleted: Set<string>;
  /** The worst ending of any member, including members since removed. */
  worst: "failed" | "cancelled" | null;
  /** Why the run fails however it ends, when no execution's error says it. */
  fault: string | null;
}

/** The names a source reads, by its code fingerprint, when an analysis described it. */
export type Sources = (fingerprint: string) => ReadonlyArray<string> | undefined;

interface Result {
  execution: Protocol.Execution;
  /** The names the execution's source reads, captured when it was planned. */
  refs: ReadonlyArray<string> | undefined;
  /** The output as published, whose media also describes its table and preview. */
  output: Protocol.Output | null;
  /** The table the output shows, which relation queries and exports read. */
  relation: Relations.Relation | null;
  /** The full text behind a capped text output, which output reads return. */
  fullOutput: { readonly preview: Protocol.Preview; readonly text: string } | null;
  console: Console;
  readonly variables: Map<string, Protocol.Variable>;
  readonly inputs: Map<string, Protocol.Input>;
  seq: number;
}

/** An execution's console: its entries by id, and what counts against its bounds. */
interface Console {
  readonly entries: Map<string, { readonly seq: number; readonly bytes: number }>;
  /** The UTF-8 bytes of the text the entries hold, without the notice of a full console. */
  bytes: number;
  /** Whether text was dropped, so no entry of text is added any more. */
  full: boolean;
}

const emptyConsole = (): Console => ({ entries: new Map(), bytes: 0, full: false });

type Ending = "succeeded" | "failed" | "cancelled";

const completedRun = (
  run: Protocol.Run,
  ending: Ending,
  now: Protocol.Timestamp,
  message: string | null,
): Protocol.Run => ({
  ...run,
  state: {
    status: "completed",
    started_at: run.state.status === "queued" ? null : run.state.started_at,
    completed_at: now,
    outcome:
      ending === "failed"
        ? { kind: "failed", message }
        : ending === "succeeded"
          ? { kind: "succeeded" }
          : { kind: "cancelled" },
  },
});

const completedExecution = (
  execution: Protocol.Execution,
  outcome: Protocol.ExecutionOutcome,
  now: Protocol.Timestamp,
  dependsOn: Readonly<Record<string, Protocol.Revision | null>>,
): Protocol.Execution => ({
  ...execution,
  state: {
    status: "completed",
    started_at:
      execution.state.status === "running" ? execution.state.started_at : null,
    completed_at: now,
    outcome,
    depends_on: record(Object.entries(dependsOn)),
  },
});

/**
 * Builds a protocol dictionary whose every key is an own property.
 *
 * Variable names come from user code, so a name like `__proto__` must stay a key
 * rather than change the record's prototype.
 */
const record = <A>(entries: Iterable<readonly [string, A]>): Record<string, A> =>
  Object.fromEntries(entries);

/** An error outcome for an execution the host ended because its runtime failed. */
const internalFailure = (message: string): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: {
    kind: "internal",
    message,
    source: null,
    severity: "error",
    range: null,
    name: null,
    traceback: null,
    related: [],
  },
});

const consoleNotice: Protocol.ConsoleContent = {
  kind: "text",
  stream: "stderr",
  text: "\nThe cell printed more than its console keeps. The text after this was dropped.\n",
};

const previewBytes = 16 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

/** The start of `text` that fits in `bytes` as UTF-8, cut between two characters. */
const startOf = (text: string, bytes: number) => {
  const buffer = new Uint8Array(bytes);
  const { written } = encoder.encodeInto(text, buffer);

  return decoder.decode(buffer.subarray(0, written));
};

const suffix = "\n…";

/** The bookkeeping for one notebook's runs and results. */
export class Executions {
  readonly #runs = new Map<string, TrackedRun>();
  readonly #results = new Map<string, Result>();
  /** Each cell's latest execution. */
  readonly #cells = new Map<string, string>();
  /** A completed result retained until its successor finishes. */
  readonly #previous = new Map<string, string>();
  /** Each bound name and the variable item that binds it. */
  readonly #names = new Map<string, { executionId: string; itemId: string }>();

  // ---- reads ----------------------------------------------------------

  run(runId: string): Protocol.Run | undefined {
    return this.#runs.get(runId)?.run;
  }

  /** The table attached to an execution's current output. */
  relation(executionId: string): Relations.Relation | null {
    return this.#results.get(executionId)?.relation ?? null;
  }

  /** The original text for a preview revision, while its execution retains it. */
  outputText(id: string, revision: string): string | undefined {
    for (const { fullOutput } of this.#results.values()) {
      if (fullOutput?.preview.id === id && fullOutput.preview.revision === revision) {
        return fullOutput.text;
      }
    }

    return undefined;
  }

  /** The current binding reported by the live runtime. */
  variable(name: string) {
    const bound = this.#names.get(name);
    return bound && this.#results.get(bound.executionId)?.variables.get(bound.itemId);
  }

  /** The revision each name holds now, or null for an unbound name. */
  revisions(names: Iterable<string>): Record<string, Protocol.Revision | null> {
    const revisions: Array<readonly [string, Protocol.Revision | null]> = [];

    for (const name of names) {
      const item = this.variable(name);

      revisions.push([name, item ? { ...item.revision } : null]);
    }

    return record(revisions);
  }

  /**
   * Forgets which execution binds each name, as when the runtime that held them ends.
   *
   * Retained results keep their variables, but later results never depend on them.
   */
  forgetBindings(): void {
    this.#names.clear();
  }

  /** The run an execution belongs to, or undefined once the execution is removed. */
  runOf(executionId: string): Protocol.RunId | undefined {
    return this.#results.get(executionId)?.execution.run_id ?? undefined;
  }

  /** The input `inputId` in any status, or undefined once its execution is removed. */
  input(inputId: string): Protocol.Input | undefined {
    for (const result of this.#results.values()) {
      const item = result.inputs.get(inputId);

      if (item) {
        return item;
      }
    }

    return undefined;
  }

  // ---- transitions ----------------------------------------------------

  /** Tracks a run the notebook accepted. */
  begin(run: Protocol.Run, requestId: string | null): Array<Change> {
    this.#runs.set(run.id, {
      run,
      requestId,
      executions: new Set(),
      retired: new Set(),
      deleted: new Set(),
      worst: null,
      fault: null,
    });

    return [{ _tag: "Run", run, requestId }];
  }

  /** Tracks a run the runtime started on its own. */
  schedule(run: Protocol.Run): Array<Change> {
    return this.#runs.has(run.id) ? [] : this.begin(run, null);
  }

  plan(
    runId: string,
    planned: ReadonlyArray<{
      readonly id: Protocol.ExecutionId;
      readonly cellId: Protocol.CellId | null;
      readonly codeFingerprint: Protocol.CodeFingerprint;
      readonly causedById?: Protocol.ExecutionId | null | undefined;
    }>,
    runtimeId: Protocol.RuntimeId,
    now: Protocol.Timestamp,
    sources: Sources = () => undefined,
  ): Array<Change> {
    const tracked = this.#runs.get(runId);

    if (!tracked || tracked.run.state.status === "completed") {
      return [];
    }
    const changes: Array<Change> = [];

    for (const entry of planned) {
      if (this.#results.has(entry.id) || tracked.retired.has(entry.id)) {
        continue;
      }

      // A run goes on with the cells it was accepted with. The execution of one deleted
      // since then shows until the run ends, and no cell retains it.
      const shown = entry.cellId !== null && !tracked.deleted.has(entry.cellId);

      if (entry.cellId !== null && shown) {
        const previousId = this.#cells.get(entry.cellId);
        const previous =
          previousId === undefined ? undefined : this.#results.get(previousId);
        if (previous) {
          if (previous.execution.state.status === "completed") {
            this.#previous.set(entry.cellId, previous.execution.id);
            changes.push(...this.#clearVariables(previous, tracked.requestId));
          } else {
            const queued = previous.execution.state.status === "queued";
            const outcome: Protocol.ExecutionOutcome = queued
              ? {
                  kind: "skipped",
                  reason: "superseded",
                  message: "Replaced before evaluation",
                  related: [],
                }
              : { kind: "cancelled" };
            changes.push(
              ...this.complete(
                previous.execution.id,
                outcome,
                {},
                now,
                undefined,
                tracked.requestId,
              ),
            );
            if (!queued) {
              changes.push(...this.#retire(previous.execution.id, tracked.requestId));
            }
          }
        }
      }

      const execution: Protocol.Execution = {
        id: entry.id,
        run_id: tracked.run.id,
        runtime_id: runtimeId,
        caused_by_id: entry.causedById ?? null,
        cell_id: entry.cellId,
        code_fingerprint: entry.codeFingerprint,
        created_at: now,
        state: { status: "queued" },
      };

      this.#results.set(execution.id, {
        execution,
        refs: entry.cellId === null ? [] : sources(entry.codeFingerprint),
        output: null,
        relation: null,
        fullOutput: null,
        console: emptyConsole(),
        variables: new Map(),
        inputs: new Map(),
        seq: 0,
      });

      if (execution.cell_id !== null && shown) {
        this.#cells.set(execution.cell_id, execution.id);
      }
      tracked.executions.add(execution.id);
      changes.push({ _tag: "Execution", execution, requestId: tracked.requestId });
    }

    return changes;
  }

  /**
   * Records the execution of the same run whose code was running when `executionId`
   * was scheduled, for an unfinished execution that names none.
   */
  cause(executionId: string, causedById: Protocol.ExecutionId): Array<Change> {
    const result = this.#results.get(executionId);
    const cause = this.#results.get(causedById);

    if (
      !result ||
      !cause ||
      result.execution.caused_by_id !== null ||
      result.execution.state.status === "completed" ||
      cause.execution.run_id !== result.execution.run_id
    ) {
      return [];
    }

    result.execution = { ...result.execution, caused_by_id: causedById };

    return [this.#execution(result)];
  }

  start(executionId: string, now: Protocol.Timestamp): Array<Change> {
    const result = this.#results.get(executionId);

    if (!result || result.execution.state.status !== "queued") {
      return [];
    }
    const changes: Array<Change> = [];
    const tracked = this.#tracked(result);

    if (tracked && tracked.run.state.status === "queued") {
      tracked.run = { ...tracked.run, state: { status: "running", started_at: now } };
      changes.push({ _tag: "Run", run: tracked.run, requestId: tracked.requestId });
    }

    result.execution = {
      ...result.execution,
      state: { status: "running", started_at: now },
    };
    changes.push(this.#execution(result));

    return changes;
  }

  /**
   * Completes an execution.
   *
   * Without `dependsOn`, the result depends on the current revision of each name its
   * own source reads, as the analysis of that source reported, so an analysis of a
   * later edit never stamps another source's references on it. `requestId` is the request
   * that removes what the completion retires, by default the one of the execution's run.
   */
  complete(
    executionId: string,
    outcome: Protocol.ExecutionOutcome,
    dependsOn: Readonly<Record<string, Protocol.Revision | null>> | undefined,
    now: Protocol.Timestamp,
    sources: Sources = () => undefined,
    requestId = this.requestOf(this.runOf(executionId) ?? null),
  ): Array<Change> {
    const result = this.#results.get(executionId);

    if (!result || result.execution.state.status === "completed") {
      return [];
    }
    const changes = this.#cancelInputs(result, undefined);
    const refs = result.refs ?? sources(result.execution.code_fingerprint) ?? [];
    result.execution = completedExecution(
      result.execution,
      outcome,
      now,
      dependsOn ?? this.revisions(refs),
    );
    this.#mark(result, outcome.kind);
    changes.push(this.#execution(result));
    const cellId = result.execution.cell_id;
    if (cellId !== null) {
      if (outcome.kind === "skipped" && outcome.reason === "superseded") {
        changes.push(...this.#retire(executionId, requestId));
      } else if (this.#cells.get(cellId) === executionId) {
        changes.push(...this.#retirePrevious(cellId, requestId));
      }
    }

    return changes;
  }

  display(
    executionId: string,
    media: Protocol.Media | null,
    preview: boolean,
    relation: Relations.Descriptor | undefined,
  ): Array<Change> {
    const result = this.#results.get(executionId);

    if (!result || result.execution.state.status === "queued") {
      return [];
    }
    const id = result.output?.id ?? Ids.item();
    let shown = media;
    result.fullOutput = null;

    // Text with metadata, such as an HTTP response's, caps like plain text and keeps it.
    const text = media === null ? undefined : Bundle.plainText(media);

    if (preview && media !== null && text !== undefined) {
      const bytes = Buffer.byteLength(text, "utf8");

      if (bytes > previewBytes) {
        shown = Bundle.withPlainText(
          media,
          startOf(text, previewBytes - Buffer.byteLength(suffix, "utf8")) + suffix,
        );
        result.fullOutput = {
          preview: { id, revision: Output.Revision.make(Ids.item()), bytes },
          text,
        };
      }
    }

    const execution_id = result.execution.id;
    result.relation =
      relation === undefined
        ? null
        : { ...structuredClone(relation), id, execution_id };
    const previewed =
      result.fullOutput === null || shown === null
        ? shown
        : Bundle.annotate(shown, Output.metadataKey, {
            revision: result.fullOutput.preview.revision,
            bytes: result.fullOutput.preview.bytes,
          });
    result.output = {
      id,
      execution_id,
      media: relation === undefined ? previewed : Relations.attach(previewed, relation),
    };

    return this.#outputItems(result);
  }

  /**
   * The output's record. Its media carries the table the output shows and the
   * preview of capped text, so a client reads one whole record and never pairs two.
   */
  #outputItems(result: Result): Array<Change> {
    return result.output === null ? [] : [this.#item("output", result, result.output)];
  }

  /**
   * Appends a console entry, or replaces the one with the same id.
   *
   * The console keeps the first {@link ConsoleText.limit} bytes of its text, in at most
   * {@link ConsoleText.maxEntries} entries of any kind. The entry that goes past the
   * bytes is cut, one past the count is left out, and one last entry says that later text
   * was dropped.
   */
  appendConsole(
    executionId: string,
    content: Protocol.ConsoleContent,
    id: Protocol.ItemId = Ids.item(),
  ): Array<Change> {
    const result = this.#results.get(executionId);

    if (!result || result.execution.state.status === "queued") {
      return [];
    }
    const { console } = result;
    const previous = console.entries.get(id);

    if (
      previous === undefined &&
      content.kind === "text" &&
      (console.full || content.text === "")
    ) {
      return [];
    }

    if (previous === undefined && console.entries.size >= ConsoleText.maxEntries) {
      return this.#fill(result);
    }

    if (content.kind !== "text") {
      return [this.#entry(result, id, content, 0)];
    }
    const bytes = Buffer.byteLength(content.text, "utf8");
    const room = ConsoleText.limit - console.bytes + (previous?.bytes ?? 0);

    if (bytes <= room) {
      return [this.#entry(result, id, content, bytes)];
    }

    // A cut can leave up to three bytes no character fits in. Nothing goes there, so a
    // console that mirrors a full one, notice included, ends the same way.
    const text = room < 4 ? "" : startOf(content.text, room);
    const changes =
      text === "" && previous === undefined
        ? []
        : [
            this.#entry(
              result,
              id,
              { ...content, text },
              Buffer.byteLength(text, "utf8"),
            ),
          ];

    return [...changes, ...this.#fill(result)];
  }

  /** Ends a console's text with the notice that later text was dropped, once. */
  #fill(result: Result): Array<Change> {
    if (result.console.full) {
      return [];
    }
    result.console.full = true;

    return [this.#entry(result, Ids.item(), consoleNotice, 0)];
  }

  /** Records a console entry whose text counts `bytes` against the console's limit. */
  #entry(
    result: Result,
    id: Protocol.ItemId,
    content: Protocol.ConsoleContent,
    bytes: number,
  ): Change {
    const { console } = result;
    const previous = console.entries.get(id);
    const seq = previous?.seq ?? result.seq++;

    console.bytes += bytes - (previous?.bytes ?? 0);
    console.entries.set(id, { seq, bytes });

    return this.#item("console", result, {
      id,
      execution_id: result.execution.id,
      seq,
      content,
    });
  }

  clearConsole(executionId: string): Array<Change> {
    const result = this.#results.get(executionId);

    if (!result) {
      return [];
    }
    const requestId = this.requestOf(result.execution.run_id);
    const changes: Array<Change> = [...result.console.entries.keys()].map((id) => ({
      _tag: "Removed",
      kind: "console",
      id,
      requestId,
    }));

    result.console = emptyConsole();

    return changes;
  }

  bind(
    executionId: string,
    name: string,
    type: string | null,
    preview: string | null,
    revision?: Protocol.Revision,
  ): Array<Change> {
    const result = this.#results.get(executionId);

    if (
      !result ||
      result.execution.cell_id === null ||
      this.#cells.get(result.execution.cell_id) !== executionId
    ) {
      return [];
    }
    const existing = [...result.variables.values()].find((item) => item.name === name);
    if (result.execution.state.status === "completed" && !existing) {
      return [];
    }

    const item: Protocol.Variable = {
      id: existing?.id ?? Ids.item(),
      execution_id: result.execution.id,
      name,
      revision: revision ?? { execution_id: result.execution.id, update: 0 },
      type,
      preview,
    };

    result.variables.set(item.id, item);
    this.#names.set(name, { executionId, itemId: item.id });

    return [this.#item("variable", result, item)];
  }

  update(
    name: string,
    type: string | null | undefined,
    preview: string | null | undefined,
    exemptCell: Protocol.CellId | undefined,
    requestId: string | null,
  ): Array<Change> {
    const bound = this.#names.get(name);
    const result = bound && this.#results.get(bound.executionId);
    const previous = bound && result?.variables.get(bound.itemId);

    if (!result || !previous) {
      return [];
    }

    const item: Protocol.Variable = {
      ...previous,
      revision: { ...previous.revision, update: previous.revision.update + 1 },
      type: type === undefined ? previous.type : type,
      preview: preview === undefined ? previous.preview : preview,
    };

    result.variables.set(item.id, item);
    const changes: Array<Change> = [
      { _tag: "Item", kind: "variable", item, requestId },
    ];

    if (exemptCell !== undefined) {
      changes.push(...this.#keepCurrent(exemptCell, previous.revision, item));
    }

    return changes;
  }

  /**
   * Advances a completed execution's entry for `name` past the variable's latest
   * update, when it held the revision just before it.
   */
  advance(executionId: string, name: string): Array<Change> {
    const bound = this.#names.get(name);
    const result = bound && this.#results.get(bound.executionId);
    const variable = bound && result?.variables.get(bound.itemId);
    const cellId = this.#results.get(executionId)?.execution.cell_id;

    if (
      !variable ||
      variable.revision.update === 0 ||
      !cellId ||
      this.#cells.get(cellId) !== executionId
    ) {
      return [];
    }

    return this.#keepCurrent(
      cellId,
      { ...variable.revision, update: variable.revision.update - 1 },
      variable,
    );
  }

  unbind(name: string, requestId: string | null): Array<Change> {
    const bound = this.#names.get(name);
    const result = bound && this.#results.get(bound.executionId);

    if (!bound || !result) {
      return [];
    }
    this.#names.delete(name);
    result.variables.delete(bound.itemId);

    return [{ _tag: "Removed", kind: "variable", id: bound.itemId, requestId }];
  }

  request(
    executionId: string,
    prompt: string,
    password: boolean,
    id: Protocol.ItemId | undefined,
  ): Array<Change> {
    const result = this.#results.get(executionId);

    if (!result || result.execution.state.status !== "running") {
      return [];
    }
    const inputId = id ?? Ids.item();

    if (this.input(inputId)) {
      return [];
    }

    const item: Protocol.Input = {
      id: inputId,
      execution_id: result.execution.id,
      seq: result.seq++,
      prompt,
      password,
      status: "pending",
    };

    result.inputs.set(item.id, item);

    return [this.#item("input", result, item)];
  }

  /** Marks a pending input answered under the reply's request. */
  answer(input: Protocol.Input, requestId: string): Array<Change> {
    const result = this.#results.get(input.execution_id);

    if (!result) {
      return [];
    }
    const answered: Protocol.Input = { ...input, status: "answered" };
    result.inputs.set(answered.id, answered);

    return [{ ...this.#item("input", result, answered), requestId }];
  }

  /** Cancels pending inputs, of one run or of every run. */
  cancelInputs(runId: string | undefined, requestId?: string | null): Array<Change> {
    const changes: Array<Change> = [];

    for (const result of this.#results.values()) {
      if (runId === undefined || result.execution.run_id === runId) {
        changes.push(...this.#cancelInputs(result, requestId));
      }
    }

    return changes;
  }

  /**
   * Fails what a lost report was about: the execution with an internal error, when it
   * has not completed, and its run once that ends, with the same message.
   */
  fault(
    lost: { readonly runId: string } | { readonly executionId: string },
    message: string,
    now: Protocol.Timestamp,
  ): Array<Change> {
    const runId = "runId" in lost ? lost.runId : this.runOf(lost.executionId);
    const tracked = runId === undefined ? undefined : this.#runs.get(runId);

    if (tracked) {
      tracked.worst = "failed";
      tracked.fault ??= message;
    }

    return "executionId" in lost
      ? this.complete(lost.executionId, internalFailure(message), {}, now)
      : [];
  }

  /**
   * Completes a run, first cancelling any execution that has not completed.
   *
   * A run that cancelled or failed an execution cannot succeed.
   */
  finish(
    runId: string,
    ending: Ending,
    message: string | null,
    now: Protocol.Timestamp,
  ): Array<Change> {
    const tracked = this.#runs.get(runId);

    if (!tracked || tracked.run.state.status === "completed") {
      return [];
    }
    const changes: Array<Change> = [];

    for (const id of tracked.executions) {
      const result = this.#results.get(id);

      if (!result) {
        continue;
      }

      if (result.execution.state.status !== "completed") {
        changes.push(...this.complete(id, { kind: "cancelled" }, {}, now));
      }
    }

    const outcome = ending === "succeeded" ? (tracked.worst ?? ending) : ending;
    tracked.run = completedRun(tracked.run, outcome, now, message ?? tracked.fault);
    changes.push(
      { _tag: "Run", run: tracked.run, requestId: tracked.requestId },
      ...this.#settle(tracked),
    );

    return changes;
  }

  /**
   * Completes every unfinished execution and run, as when the runtime ends.
   *
   * With `failure`, the running execution fails with it, queued executions are
   * cancelled, and runs fail with the same message. Otherwise everything is cancelled.
   */
  interrupt(failure: string | null, now: Protocol.Timestamp): Array<Change> {
    const changes: Array<Change> = [];

    for (const result of this.#results.values()) {
      const status = result.execution.state.status;

      if (status === "completed") {
        continue;
      }
      const outcome: Protocol.ExecutionOutcome =
        failure !== null && status === "running"
          ? internalFailure(failure)
          : { kind: "cancelled" };
      changes.push(...this.complete(result.execution.id, outcome, {}, now));
    }

    for (const tracked of this.#runs.values()) {
      if (tracked.run.state.status === "completed") {
        continue;
      }
      tracked.run = completedRun(
        tracked.run,
        failure === null ? "cancelled" : "failed",
        now,
        failure,
      );
      changes.push(
        { _tag: "Run", run: tracked.run, requestId: tracked.requestId },
        ...this.#settle(tracked),
      );
    }

    return changes;
  }

  /**
   * Removes a deleted cell's completed result. One that has not completed, or that an
   * unfinished run has yet to plan, stays until its run ends.
   */
  removeCell(cellId: string, requestId: string | null): Array<Change> {
    for (const { run, deleted } of this.#runs.values()) {
      if (run.state.status !== "completed") {
        deleted.add(cellId);
      }
    }
    const current = this.#cells.get(cellId);
    this.#cells.delete(cellId);
    const changes = this.#retirePrevious(cellId, requestId);
    if (
      current !== undefined &&
      this.#results.get(current)?.execution.state.status === "completed"
    ) {
      changes.push(...this.#retire(current, requestId));
    }
    return changes;
  }

  /**
   * Removes a completed run's scratch results, and the run once nothing is left of it.
   * Results of cells stay until their cells replace them.
   */
  expire(runId: string): Array<Change> {
    const tracked = this.#runs.get(runId);

    if (!tracked || tracked.run.state.status !== "completed") {
      return [];
    }
    const changes: Array<Change> = [];

    for (const id of tracked.executions) {
      if (this.#results.get(id)?.execution.cell_id === null) {
        changes.push(...this.#remove(id, null));
      }
    }

    if (tracked.executions.size === 0) {
      changes.push(...this.#release(tracked, null));
    }

    return changes;
  }

  /** Removes every execution with its items, then the runs, for the request that closes the notebook. */
  clear(requestId: string | null): Array<Change> {
    const changes: Array<Change> = [];

    for (const id of this.#results.keys()) {
      changes.push(...this.#remove(id, requestId));
    }

    for (const tracked of this.#runs.values()) {
      changes.push(...this.#release(tracked, requestId));
    }

    return changes;
  }

  // ---- internals ------------------------------------------------------

  #tracked(result: Result): TrackedRun | undefined {
    const runId = result.execution.run_id;

    return runId === null ? undefined : this.#runs.get(runId);
  }

  /** Records a member's ending on its run, so the run cannot succeed after it. */
  #mark(result: Result, ending: Protocol.ExecutionOutcome["kind"]): void {
    const tracked = this.#tracked(result);

    if (!tracked) {
      return;
    }

    if (ending === "failed") {
      tracked.worst = "failed";
    } else if (ending === "cancelled") {
      tracked.worst ??= "cancelled";
    }
  }

  /** The key of the request that made the run, or null when none did. */
  requestOf(runId: string | null): string | null {
    return runId === null ? null : (this.#runs.get(runId)?.requestId ?? null);
  }

  #execution(result: Result): Change {
    return {
      _tag: "Execution",
      execution: result.execution,
      requestId: this.requestOf(result.execution.run_id),
    };
  }

  #item(
    kind: Extract<Change, { _tag: "Item" }>["kind"],
    result: Result,
    item: Extract<Change, { _tag: "Item" }>["item"],
  ): Extract<Change, { _tag: "Item" }> {
    const runId = result.execution.run_id;

    return { _tag: "Item", kind, item, requestId: this.requestOf(runId) };
  }

  #cancelInputs(result: Result, requestId: string | null | undefined): Array<Change> {
    const changes: Array<Change> = [];

    for (const item of result.inputs.values()) {
      if (item.status !== "pending") {
        continue;
      }
      const cancelled: Protocol.Input = { ...item, status: "cancelled" };
      result.inputs.set(item.id, cancelled);
      changes.push({
        ...this.#item("input", result, cancelled),
        requestId: requestId ?? this.requestOf(result.execution.run_id),
      });
    }

    return changes;
  }

  /** Advances a completed result past an update its own cell's code made. */
  #keepCurrent(
    cellId: Protocol.CellId,
    previous: Protocol.Revision,
    updated: Protocol.Variable,
  ): Array<Change> {
    const executionId = this.#cells.get(cellId);

    const result =
      executionId === undefined ? undefined : this.#results.get(executionId);

    const state = result?.execution.state;

    const recorded =
      state?.status === "completed" ? state.depends_on[updated.name] : null;

    if (
      !result ||
      state?.status !== "completed" ||
      !recorded ||
      recorded.execution_id !== previous.execution_id ||
      recorded.update !== previous.update
    ) {
      return [];
    }

    result.execution = {
      ...result.execution,
      state: {
        ...state,
        depends_on: record([
          ...Object.entries(state.depends_on),
          [updated.name, { ...updated.revision }],
        ]),
      },
    };

    return [this.#execution(result)];
  }

  #clearVariables(result: Result, requestId: string | null): Array<Change> {
    const changes: Array<Change> = [];
    for (const item of result.variables.values()) {
      if (this.#names.get(item.name)?.itemId === item.id) {
        this.#names.delete(item.name);
      }
      changes.push({
        _tag: "Removed",
        kind: "variable",
        id: item.id,
        requestId,
      });
    }
    result.variables.clear();
    return changes;
  }

  #retirePrevious(cellId: string, requestId: string | null): Array<Change> {
    const id = this.#previous.get(cellId);
    this.#previous.delete(cellId);
    return id === undefined ? [] : this.#retire(id, requestId);
  }

  #retire(executionId: string, requestId: string | null): Array<Change> {
    const result = this.#results.get(executionId);
    if (!result) {
      return [];
    }
    const tracked = this.#tracked(result);
    const changes = this.#remove(executionId, requestId);
    if (tracked) {
      changes.push(...this.#close(tracked, requestId));
    }
    return changes;
  }

  /** After a run completes, removes its executions that no cell retains. */
  #settle(tracked: TrackedRun): Array<Change> {
    const changes: Array<Change> = [];

    for (const id of tracked.executions) {
      const execution = this.#results.get(id)?.execution;

      if (
        execution !== undefined &&
        execution.cell_id !== null &&
        this.#cells.get(execution.cell_id) !== id &&
        this.#previous.get(execution.cell_id) !== id
      ) {
        changes.push(...this.#remove(id, tracked.requestId));
      }
    }

    changes.push(...this.#close(tracked, tracked.requestId));

    return changes;
  }

  /** Removes a completed run that had executions once none remain. */
  #close(tracked: TrackedRun, requestId: string | null): Array<Change> {
    if (
      tracked.run.state.status !== "completed" ||
      tracked.executions.size > 0 ||
      tracked.retired.size === 0
    ) {
      return [];
    }

    return this.#release(tracked, requestId);
  }

  #release(tracked: TrackedRun, requestId: string | null): Array<Change> {
    this.#runs.delete(tracked.run.id);
    const runId = tracked.run.id;

    return [
      { _tag: "Removed", kind: "run", id: runId, requestId },
      { _tag: "Released", runId },
    ];
  }

  /** The execution removal also retires its output, console, variables and inputs. */
  #remove(executionId: string, requestId: string | null): Array<Change> {
    const result = this.#results.get(executionId);
    if (!result) {
      return [];
    }
    for (const item of result.variables.values()) {
      if (this.#names.get(item.name)?.itemId === item.id) {
        this.#names.delete(item.name);
      }
    }
    const cellId = result.execution.cell_id;
    if (cellId !== null) {
      if (this.#cells.get(cellId) === executionId) {
        this.#cells.delete(cellId);
      }
      if (this.#previous.get(cellId) === executionId) {
        this.#previous.delete(cellId);
      }
    }
    const tracked = this.#tracked(result);
    tracked?.executions.delete(executionId);
    tracked?.retired.add(executionId);
    this.#results.delete(executionId);
    return [{ _tag: "Removed", kind: "execution", id: executionId, requestId }];
  }
}
