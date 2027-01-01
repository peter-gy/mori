import * as Relations from "../../protocol/extensions/relations.js";
import type * as Protocol from "../Protocol.js";
/** A record to publish, or a removal. */
export type Change = {
    readonly _tag: "Run";
    readonly run: Protocol.Run;
    readonly requestId: string | null;
} | {
    readonly _tag: "Execution";
    readonly execution: Protocol.Execution;
    readonly requestId: string | null;
} | {
    readonly _tag: "Item";
    readonly kind: "output" | "console" | "variable" | "input";
    readonly item: Protocol.Output | Protocol.Console | Protocol.Variable | Protocol.Input;
    /** The run's request, or the request that answered or cancelled an input. */
    readonly requestId: string | null;
} | {
    readonly _tag: "Removed";
    readonly kind: "run" | "execution" | "console" | "variable";
    readonly id: string;
    readonly requestId: string | null;
} | {
    readonly _tag: "Released";
    readonly runId: Protocol.RunId;
};
/** The names a source reads, by its code fingerprint, when an analysis described it. */
export type Sources = (fingerprint: string) => ReadonlyArray<string> | undefined;
type Ending = "succeeded" | "failed" | "cancelled";
/** The bookkeeping for one notebook's runs and results. */
export declare class Executions {
    #private;
    run(runId: string): Protocol.Run | undefined;
    /** The table attached to an execution's current output. */
    relation(executionId: string): Relations.Relation | null;
    /** The original text for a preview revision, while its execution retains it. */
    outputText(id: string, revision: string): string | undefined;
    /** The current binding reported by the live runtime. */
    variable(name: string): {
        readonly id: string & import("effect/Brand").Brand<"ItemId">;
        readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
        readonly name: string;
        readonly revision: {
            readonly execution_id: string & import("effect/Brand").Brand<"ExecutionId">;
            readonly update: number;
        };
        readonly type: string | null;
        readonly preview: string | null;
    } | undefined;
    /** The revision each name holds now, or null for an unbound name. */
    revisions(names: Iterable<string>): Record<string, Protocol.Revision | null>;
    /**
     * Forgets which execution binds each name, as when the runtime that held them ends.
     *
     * Retained results keep their variables, but later results never depend on them.
     */
    forgetBindings(): void;
    /** The run an execution belongs to, or undefined once the execution is removed. */
    runOf(executionId: string): Protocol.RunId | undefined;
    /** The input `inputId` in any status, or undefined once its execution is removed. */
    input(inputId: string): Protocol.Input | undefined;
    /** Tracks a run the notebook accepted. */
    begin(run: Protocol.Run, requestId: string | null): Array<Change>;
    /** Tracks a run the runtime started on its own. */
    schedule(run: Protocol.Run): Array<Change>;
    plan(runId: string, planned: ReadonlyArray<{
        readonly id: Protocol.ExecutionId;
        readonly cellId: Protocol.CellId | null;
        readonly codeFingerprint: Protocol.CodeFingerprint;
        readonly causedById?: Protocol.ExecutionId | null | undefined;
    }>, runtimeId: Protocol.RuntimeId, now: Protocol.Timestamp, sources?: Sources): Array<Change>;
    /**
     * Records the execution of the same run whose code was running when `executionId`
     * was scheduled, for an unfinished execution that names none.
     */
    cause(executionId: string, causedById: Protocol.ExecutionId): Array<Change>;
    start(executionId: string, now: Protocol.Timestamp): Array<Change>;
    /**
     * Completes an execution.
     *
     * Without `dependsOn`, the result depends on the current revision of each name its
     * own source reads, as the analysis of that source reported, so an analysis of a
     * later edit never stamps another source's references on it. `requestId` is the request
     * that removes what the completion retires, by default the one of the execution's run.
     */
    complete(executionId: string, outcome: Protocol.ExecutionOutcome, dependsOn: Readonly<Record<string, Protocol.Revision | null>> | undefined, now: Protocol.Timestamp, sources?: Sources, requestId?: string | null): Array<Change>;
    display(executionId: string, media: Protocol.Media | null, preview: boolean, relation: Relations.Descriptor | undefined): Array<Change>;
    /**
     * Appends a console entry, or replaces the one with the same id.
     *
     * The console keeps the first {@link ConsoleText.limit} bytes of its text, in at most
     * {@link ConsoleText.maxEntries} entries of any kind. The entry that goes past the
     * bytes is cut, one past the count is left out, and one last entry says that later text
     * was dropped.
     */
    appendConsole(executionId: string, content: Protocol.ConsoleContent, id?: Protocol.ItemId): Array<Change>;
    clearConsole(executionId: string): Array<Change>;
    bind(executionId: string, name: string, type: string | null, preview: string | null, revision?: Protocol.Revision): Array<Change>;
    update(name: string, type: string | null | undefined, preview: string | null | undefined, exemptCell: Protocol.CellId | undefined, requestId: string | null): Array<Change>;
    /**
     * Advances a completed execution's entry for `name` past the variable's latest
     * update, when it held the revision just before it.
     */
    advance(executionId: string, name: string): Array<Change>;
    unbind(name: string, requestId: string | null): Array<Change>;
    request(executionId: string, prompt: string, password: boolean, id: Protocol.ItemId | undefined): Array<Change>;
    /** Marks a pending input answered under the reply's request. */
    answer(input: Protocol.Input, requestId: string): Array<Change>;
    /** Cancels pending inputs, of one run or of every run. */
    cancelInputs(runId: string | undefined, requestId?: string | null): Array<Change>;
    /**
     * Fails what a lost report was about: the execution with an internal error, when it
     * has not completed, and its run once that ends, with the same message.
     */
    fault(lost: {
        readonly runId: string;
    } | {
        readonly executionId: string;
    }, message: string, now: Protocol.Timestamp): Array<Change>;
    /**
     * Completes a run, first cancelling any execution that has not completed.
     *
     * A run that cancelled or failed an execution cannot succeed.
     */
    finish(runId: string, ending: Ending, message: string | null, now: Protocol.Timestamp): Array<Change>;
    /**
     * Completes every unfinished execution and run, as when the runtime ends.
     *
     * With `failure`, the running execution fails with it, queued executions are
     * cancelled, and runs fail with the same message. Otherwise everything is cancelled.
     */
    interrupt(failure: string | null, now: Protocol.Timestamp): Array<Change>;
    /**
     * Removes a deleted cell's completed result. One that has not completed, or that an
     * unfinished run has yet to plan, stays until its run ends.
     */
    removeCell(cellId: string, requestId: string | null): Array<Change>;
    /**
     * Removes a completed run's scratch results, and the run once nothing is left of it.
     * Results of cells stay until their cells replace them.
     */
    expire(runId: string): Array<Change>;
    /** Removes every execution with its items, then the runs, for the request that closes the notebook. */
    clear(requestId: string | null): Array<Change>;
    /** The key of the request that made the run, or null when none did. */
    requestOf(runId: string | null): string | null;
}
export {};
