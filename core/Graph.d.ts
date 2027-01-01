/**
 * The dependency graph of a document whose cells an engine parses one at a time.
 *
 * An engine reads each cell on its own into a {@link Cell}: the names it defines, the
 * names it reads, and the transfer form it is, if any. {@link analyze} joins those
 * readings into the analysis a host publishes: each cell's references, its parents,
 * and the diagnostics that keep it from running, such as a name two cells define or
 * cells that depend on each other.
 *
 * {@link Results} holds what a runtime's executions bound and read, and answers which
 * results are current, which a run needs to know of every ancestor. A result is current
 * while its code is unchanged, every name it refers to holds the revision it read,
 * including names that were unbound, and the results that bound those names are current,
 * as the host protocol defines it. The runtime adds what only it knows: the cell
 * still refers to the same names, still binds the names it defines, may run at all, and
 * every cell that defines a name it refers to has a current result itself.
 * {@link plan} and {@link skip} decide which cells a run evaluates and which it skips. A
 * cell that changes something outside its runtime is manual, and runs only when a run
 * names it.
 *
 * @example
 * ```ts
 * import * as Graph from "@mori/core/Graph";
 *
 * const graph = Graph.analyze(document, parse, {
 *   source: "calc",
 *   spool: false,
 *   transfer: "mori.load",
 *   provided: () => false,
 *   isPrivate: (name) => name.startsWith("_"),
 * });
 * const order = Graph.topological(graph, new Set(["total"]), [...document.cells.keys()]);
 * ```
 *
 * @module
 */
import type * as Bindings from "../protocol/extensions/bindings.js";
import type { Schema } from "effect";
import type * as Backend from "./Backend.js";
import type * as Document from "./Document.js";
import type * as Protocol from "./Protocol.js";
/** A finding about a cell, in the protocol's diagnostic form. */
export type Diagnostic = Protocol.CellAnalysis["diagnostics"][number];
/** Where a diagnostic or a definition sits in a cell's code. */
export type Range = NonNullable<Diagnostic["range"]>;
/**
 * A live value, which the runtime declares as a runtime binding when it starts.
 *
 * `problem` explains a form whose value or control the runtime cannot declare, which
 * keeps the cell from running.
 */
export type Live = {
    readonly kind: "live";
    readonly name: string;
    /** What the author calls it, for clients to show. */
    readonly label?: string | undefined;
} & ({
    readonly value: Schema.Json;
    readonly control: Bindings.Control;
    readonly problem: null;
} | {
    readonly problem: string;
});
/**
 * A cell that takes a value from another engine, or declares a live value.
 *
 * An import binds `name` to the value staged under `handle`, and an import whose handle
 * is null defines the name and fails if it runs.
 */
export type Form = {
    readonly kind: "load";
    readonly name: string;
    readonly handle: string | null;
} | Live;
/** What one cell declares and reads on its own. */
export interface Cell {
    /** Public names the cell defines, in source order. */
    readonly defs: ReadonlyArray<string>;
    /** Free names the cell reads. */
    readonly reads: ReadonlyArray<string>;
    /**
     * Names the cell calls as functions, which refer only to cells whose code defines
     * them, so a value another engine or a live input bound never answers a call.
     */
    readonly calls?: ReadonlyArray<string> | undefined;
    /** Where each public name is defined, for diagnostics that point at it. */
    readonly sites?: ReadonlyMap<string, Range> | undefined;
    /** The error that keeps the cell from running, whether or not it parsed. */
    readonly error: Diagnostic | null;
    /**
     * What else a reader should see. A finding keeps the cell from running only when its
     * severity is `error`.
     */
    readonly findings?: ReadonlyArray<Diagnostic> | undefined;
    /**
     * What the cell does that keeps it from running unasked, such as `sends a POST request`,
     * or null.
     *
     * Such a cell is manual. It runs only when a run names it, and what reads from it waits.
     */
    readonly manual?: string | null | undefined;
    /** The transfer or live form the cell is, or null for ordinary code. */
    readonly form: Form | null;
    /** The live values that ordinary code declares among other things. */
    readonly lives?: ReadonlyArray<Declared> | undefined;
}
/** A live value that a cell declares among other code. */
export type Declared = Live & {
    /**
     * Whether that other code reads the value, so the cell runs again when a client
     * commits another one. Otherwise only the cells that read it do.
     */
    readonly read: boolean;
};
/** Every live value a cell declares, as the whole cell or among other code. */
export declare const livesOf: ({ form, lives }: Pick<Cell, "form" | "lives">) => readonly Declared[];
/** The cells that each cell reads from. */
export interface Parents {
    readonly cells: Readonly<Record<string, Pick<Protocol.CellAnalysis, "parents">>>;
}
/** A document's analysis together with each cell's own reading. */
export interface Graph<C extends Cell = Cell> {
    readonly cells: Readonly<Record<string, Protocol.CellAnalysis>>;
    readonly sources: ReadonlyMap<string, C>;
}
/** How {@link analyze} resolves names. */
export interface Options {
    /** The `source` of the diagnostics it adds, such as `js`. */
    readonly source: string;
    /**
     * Whether the host has a spool. Without one, an import gets a `spool-unavailable`
     * error, since the host has no value to give it.
     */
    readonly spool: boolean;
    /** How the language spells its import, such as `mori.load`. */
    readonly transfer: string;
    /** Whether the language provides `name`, so a cell reading it refers to no other cell. */
    readonly provided: (name: string) => boolean;
    /** Whether `name` stays private to the cell that binds it. */
    readonly isPrivate: (name: string) => boolean;
}
/**
 * Analyzes every cell of one revision.
 *
 * `cells` reads one cell, or holds the readings already made, by cell id.
 */
export declare function analyze<C extends Cell>(document: Document.State, cells: ((code: string) => C) | ReadonlyMap<string, C>, options: Options): Graph<C>;
/**
 * The cells that depend on each other, as strongly connected sets of two or more and
 * cells that are their own parent.
 */
export declare function cycles(parents: ReadonlyMap<string, ReadonlyArray<string>>): Array<Array<string>>;
/** The first error diagnostic on a cell, which keeps it from running. */
export declare const blocking: (analysis: Protocol.CellAnalysis | undefined) => Diagnostic | undefined;
/**
 * Orders cells so each comes after its parents, breaking ties by document order.
 *
 * The cells of a cycle, which all fail with its diagnostic, follow no such order.
 */
export declare function topological(graph: Parents, selected: ReadonlySet<string>, order: ReadonlyArray<string>): Array<string>;
/** The cells that read, directly or not, from any of `roots`. */
export declare function descendants(graph: Parents, roots: Iterable<string>): Set<string>;
/** The cells that any of `roots` reads from, directly or not. */
export declare const ancestors: (graph: Parents, roots: Iterable<string>) => Set<string>;
/** The revisions an execution reads, by name, with null for a name nothing bound. */
export type Inputs = Readonly<Record<string, Protocol.Revision | null>>;
/** Whether two names hold the same revision, or are both unbound. */
export declare const sameRevision: (a: Protocol.Revision | null | undefined, b: Protocol.Revision | null | undefined) => boolean;
/** What a cell's last execution read, with the code it had. */
export interface Last {
    /** Whether it succeeded, or a run skipped the cell. */
    readonly outcome: "succeeded" | "skipped";
    readonly fingerprint: string;
    /** The version of the document that created the cell. */
    readonly created: number;
    readonly inputs: Inputs;
}
/** What {@link currency} and {@link waiting} ask about the executions of one runtime. */
export interface Executed {
    /**
     * The last execution of a cell, or undefined when it neither succeeded nor was skipped,
     * or a run has planned the cell since.
     */
    readonly last: (cellId: string) => Last | undefined;
    /** The revision `name` holds, or undefined while it is unbound. */
    readonly revision: (name: string) => Protocol.Revision | undefined;
    /** The cell whose execution bound `name`. */
    readonly binder: (name: string) => string | undefined;
}
/**
 * Answers whether a cell's result still holds for `document` once a run evaluates the
 * cells in `rerun`.
 *
 * It holds as long as the host protocol calls it current and its cell could give it again.
 * Cells of a cycle are never current.
 */
export declare function currency({ last, revision, binder }: Executed, document: Document.State, graph: Pick<Graph, "cells">, rerun?: ReadonlySet<string>): (cellId: string) => boolean;
/**
 * The cells of `document` that a run skipped with the code they have, each with what it
 * read then.
 *
 * An engine may read more into a cell while another one is broken, such as a name that
 * only its text mentions. It no longer refers to that name once the other cell is mended,
 * but still waits for it.
 */
export declare function waiting({ last }: Pick<Executed, "last">, document: Document.State): Map<string, ReadonlySet<string>>;
/**
 * What one runtime's executions left: which cell bound each name at which revision, and
 * what each cell's last successful execution read.
 *
 * The methods that take names out answer them, so the engine drops their values too.
 */
export declare class Results {
    #private;
    /** The revision `name` holds, or undefined while it is unbound. */
    revision(name: string): Protocol.Revision | undefined;
    /** The revisions `names` hold now, as an execution's `depends_on` records them. */
    inputs(names: Iterable<string>): Inputs;
    /** Records that an execution of `cell` bound `name`. */
    bind(name: string, cell: Document.Cell, executionId: Protocol.ExecutionId): void;
    /** Advances the revision of a bound name whose value changed, or answers false. */
    update(name: string): boolean;
    /** Records that an execution of `cell` succeeded after reading `inputs`. */
    succeed(cell: Document.Cell, inputs: Inputs): void;
    /** Records that a run skipped `cell`, which read `names` then. */
    skip(cell: Document.Cell, names: Iterable<string>): void;
    /** The cells that a run skipped, as {@link waiting} says. */
    waiting(document: Document.State): Map<string, ReadonlySet<string>>;
    /** Drops the results of cells a run plans, whose executions retire, with their names. */
    release(cellIds: ReadonlySet<string>): Array<string>;
    /**
     * Drops the results of cells that left `document`, and the names whose cell left it
     * or, given the document's `graph`, no longer defines them. A cell deleted and created
     * again under its id left it.
     */
    prune(document: Document.State, graph?: Pick<Graph, "cells">): Array<string>;
    /** Whether a cell's result still holds, as {@link currency} says. */
    currency(document: Document.State, graph: Pick<Graph, "cells">, rerun?: ReadonlySet<string>): (cellId: string) => boolean;
    /**
     * Whether `cellIds` and every cell above them ran the code that `document` has, on the
     * revisions that the names they refer to hold now.
     *
     * It is less strict than {@link currency}, for which a result is outdated also when it
     * read a name that a better reading of the same code no longer finds in it.
     */
    hold(document: Document.State, graph: Pick<Graph, "cells">, cellIds: Iterable<string>): boolean;
}
/** What {@link plan} asks about the results a runtime holds, as {@link Results} answers it. */
export type Held = Pick<Results, "currency" | "waiting">;
/** What {@link select} asks about the cells of a document. */
export interface Selecting {
    /** The cells the run names. */
    readonly requested: ReadonlyArray<string>;
    /** The cells that run after a cell when dependents run automatically. */
    readonly dependents: (cellId: string) => Iterable<string>;
    /** Whether a cell runs only when a run names it. */
    readonly manual: (cellId: string) => boolean;
    /**
     * Answers for a run of `selected` whether one of its cells needs a run of a `parent`
     * that is not among them. An answer that is true stays true for more cells.
     */
    readonly needs: (selected: ReadonlySet<string>) => (cellId: string, parent: string) => boolean;
}
/** The cells of a run, and those among them that wait, each with the cell it waits for. */
interface Selected {
    readonly selected: ReadonlySet<string>;
    readonly waiting: ReadonlyMap<string, string>;
}
/**
 * Selects the cells of a run, and those among them that wait for a manual cell, each with
 * that cell.
 *
 * A manual cell joins only when the run names it. A dependent that would wait for one, or
 * read from a cell that waits, stays out of the run and keeps its last result, so only a
 * cell that the run names can wait, or one that such a cell needs.
 */
export declare function select(graph: Parents, { requested, dependents, manual, needs }: Selecting): Selected;
/** What a run evaluates. */
export interface Plan {
    /** Its cells, in order. */
    readonly cells: ReadonlyArray<Document.Cell>;
    /** The cells among them that wait for a manual one, which the run skips. */
    readonly waiting: ReadonlyMap<string, Skip>;
}
/**
 * The cells a run evaluates, in order: the requested ones, with `autorun` the cells that
 * read from them or were skipped while they did, and every ancestor whose result is not
 * current or that reads from a cell the run evaluates. {@link select} says what becomes of
 * the manual cells, which `graph.sources` names.
 *
 * `joins` answers whether such an ancestor runs though nobody named it. When it answers
 * false, the cells below still run, on what the names they read hold. Defaults to every
 * ancestor.
 */
export declare function plan(run: Pick<Backend.CellRun, "document" | "cellIds">, graph: Graph, results: Held, onCellChange: "autorun" | "lazy", joins?: (cellId: string) => boolean): Plan;
/** Why a run completes a cell without evaluating it, and the cell that caused it. */
export interface Skip {
    /** `disabled`, `manual`, `upstream-failed`, or what another host said of its cell. */
    readonly reason: string;
    readonly cause: Protocol.CellId;
    /** What a manual cause does, as {@link Cell.manual} says it. */
    readonly does?: string | undefined;
}
/**
 * The reason a cell gives when several of its parents did not complete.
 *
 * A disabled cell comes before a manual one, and both before a cell that failed, since
 * mending that one would not let the cell run. It depends on no order in which the parents
 * ended.
 */
export declare const foremost: <S extends {
    readonly reason: string;
}>(skips: ReadonlyArray<S>) => S | undefined;
/**
 * Whether a run skips `cell`, given the ancestors in `ended` that failed or were skipped,
 * and the cells that wait for a manual one, as {@link plan} answers them.
 *
 * A cell's own blocking diagnostic comes before the skips of its parents, so every
 * member of a cycle fails with its diagnostic.
 */
export declare function skip<S extends {
    readonly reason: string;
}>(cell: Document.Cell, analysis: Protocol.CellAnalysis | undefined, ended: ReadonlyMap<string, S>, waiting?: Plan["waiting"]): Skip | S | undefined;
/**
 * The outcome of a cell a run skipped, whose `parents` it reads from.
 *
 * The cause can lie further up, so the outcome says that the cell reads from it only when
 * it is a parent.
 */
export declare function skipped({ reason, cause, does }: Skip, cellId: Protocol.CellId, parents: ReadonlyArray<string>): Protocol.ExecutionOutcome;
/** The outcome of a cell its own diagnostic keeps from running. */
export declare const diagnosed: (diagnostic: Diagnostic) => Protocol.ExecutionOutcome;
export {};
