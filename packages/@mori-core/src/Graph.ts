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
 * {@link plan} and {@link skip} decide which cells a run evaluates and which it skips.
 *
 * @example
 * ```ts
 * import * as Graph from "@mori/core/Graph";
 *
 * const graph = Graph.analyze(document, parse, {
 *   source: "calc",
 *   spool: false,
 *   transfer: "mori.load and mori.export",
 *   provided: () => false,
 *   isPrivate: (name) => name.startsWith("_"),
 * });
 * const order = Graph.topological(graph, new Set(["total"]), [...document.cells.keys()]);
 * ```
 *
 * @module
 */
import type * as Bindings from "@mori/protocol/Bindings";
import type { Schema } from "effect";
import type * as Backend from "./Backend.ts";
import type * as Document from "./Document.ts";
import type * as Protocol from "./Protocol.ts";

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
} & (
  | {
      readonly value: Schema.Json;
      readonly control: Bindings.Control;
      readonly problem: null;
    }
  | { readonly problem: string }
);

/**
 * A cell that moves a value between engines, or declares a live value.
 *
 * An import binds `name` to the value staged under `handle`, and an import whose handle
 * is null defines the name and fails if it runs. An export captures the value `name`
 * holds.
 */
export type Form =
  | { readonly kind: "load"; readonly name: string; readonly handle: string | null }
  | { readonly kind: "export"; readonly name: string }
  | Live;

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
  /** Findings that a reader should see and that keep nothing from running. */
  readonly findings?: ReadonlyArray<Diagnostic> | undefined;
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
export const livesOf = ({ form, lives }: Pick<Cell, "form" | "lives">) =>
  form?.kind === "live" ? [{ ...form, read: false }] : (lives ?? []);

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
   * Whether the host has a spool. Without one, import and export forms get a
   * `spool-unavailable` error, since the host has no values to give them.
   */
  readonly spool: boolean;
  /** How the language spells its import and export, such as `mori.load and mori.export`. */
  readonly transfer: string;
  /** Whether the language provides `name`, so a cell reading it refers to no other cell. */
  readonly provided: (name: string) => boolean;
  /** Whether `name` stays private to the cell that binds it. */
  readonly isPrivate: (name: string) => boolean;
}

const error = (
  source: string,
  kind: string,
  message: string,
  at: Range | null,
  related: Diagnostic["related"] = [],
): Diagnostic => ({ source, kind, severity: "error", message, range: at, related });

/**
 * Analyzes every cell of one revision.
 *
 * `cells` reads one cell, or holds the readings already made, by cell id.
 */
export function analyze<C extends Cell>(
  document: Document.State,
  cells: ((code: string) => C) | ReadonlyMap<string, C>,
  options: Options,
): Graph<C> {
  const sources = new Map<string, C>();
  const owners = new Map<string, Array<Protocol.CellId>>();

  for (const cell of document.cells.values()) {
    const parsed = typeof cells === "function" ? cells(cell.code) : cells.get(cell.id);

    if (parsed === undefined) {
      continue;
    }
    sources.set(cell.id, parsed);

    for (const name of parsed.defs) {
      owners.set(name, [...(owners.get(name) ?? []), cell.id]);
    }
  }

  const refs = new Map<string, Array<string>>();
  const parents = new Map<string, Array<Protocol.CellId>>();
  const diagnostics = new Map<string, Array<Diagnostic>>();
  // A value that crossed from another engine or a live input is data, so a call
  // never resolves to it.
  const callable = new Set(
    [...owners].flatMap(([name, definers]) =>
      definers.some((cellId) => {
        const source = sources.get(cellId);

        return (
          source?.form?.kind !== "load" &&
          !(source !== undefined && livesOf(source).some((live) => live.name === name))
        );
      })
        ? [name]
        : [],
    ),
  );

  for (const { id } of document.cells.values()) {
    const parsed = sources.get(id);
    const names = [
      ...(parsed?.reads ?? []).filter(
        (name) =>
          !options.isPrivate(name) && (owners.has(name) || !options.provided(name)),
      ),
      ...(parsed?.calls ?? []).filter(
        (name) => !options.isPrivate(name) && callable.has(name),
      ),
    ];
    const from = new Set(names.flatMap((name) => owners.get(name) ?? []));

    from.delete(id);
    refs.set(id, names);
    parents.set(id, [...from]);
    diagnostics.set(id, [
      ...(parsed?.error ? [parsed.error] : []),
      ...(parsed?.findings ?? []),
      ...(parsed === undefined ? [] : livesOf(parsed)).flatMap(({ name, problem }) =>
        problem === null
          ? []
          : [
              error(
                options.source,
                "invalid-live-value",
                problem,
                parsed?.sites?.get(name) ?? null,
              ),
            ],
      ),
      ...(parsed?.form && parsed.form.kind !== "live" && !options.spool
        ? [
            error(
              options.source,
              "spool-unavailable",
              "This host has no spool, so " + options.transfer + " cannot run here",
              null,
            ),
          ]
        : []),
    ]);
  }

  for (const [name, definers] of owners) {
    if (definers.length < 2) {
      continue;
    }

    const related = definers.map((cellId) => ({
      cell_id: cellId,
      range: sources.get(cellId)?.sites?.get(name) ?? null,
      message: "Defines " + name,
    }));

    for (const cellId of definers) {
      diagnostics
        .get(cellId)
        ?.push(
          error(
            options.source,
            "multiple-definitions",
            "Multiple cells define " + name,
            sources.get(cellId)?.sites?.get(name) ?? null,
            related,
          ),
        );
    }
  }

  const order = [...document.cells.values()].map((cell) => cell.id);

  for (const found of cycles(parents)) {
    const members = order.filter((id) => found.includes(id));
    const related = members.flatMap((child) =>
      members.flatMap((parent) => {
        if (!(parents.get(child) ?? []).includes(parent)) {
          return [];
        }

        const through = (refs.get(child) ?? []).filter((name) =>
          (owners.get(name) ?? []).includes(parent),
        );

        return [
          {
            cell_id: child,
            range: null,
            message: "Depends on " + parent + " through " + through.join(", "),
          },
        ];
      }),
    );

    for (const member of members) {
      diagnostics
        .get(member)
        ?.push(
          error(
            options.source,
            "cycle-dependencies",
            "These cells depend on each other",
            null,
            related,
          ),
        );
    }
  }

  const analysis: Record<string, Protocol.CellAnalysis> = {};

  for (const id of sources.keys()) {
    analysis[id] = {
      defs: sources.get(id)?.defs ?? [],
      refs: refs.get(id) ?? [],
      parents: parents.get(id) ?? [],
      diagnostics: diagnostics.get(id) ?? [],
    };
  }

  return { cells: analysis, sources };
}

/**
 * The cells that depend on each other, as strongly connected sets of two or more and
 * cells that are their own parent.
 */
export function cycles(
  parents: ReadonlyMap<string, ReadonlyArray<string>>,
): Array<Array<string>> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: Array<string> = [];
  const active = new Set<string>();
  const found: Array<Array<string>> = [];

  const visit = (id: string) => {
    const at = index.size;

    index.set(id, at);
    low.set(id, at);
    stack.push(id);
    active.add(id);

    for (const parent of parents.get(id) ?? []) {
      if (!index.has(parent)) {
        visit(parent);
        low.set(id, Math.min(low.get(id) ?? at, low.get(parent) ?? at));
      } else if (active.has(parent)) {
        low.set(id, Math.min(low.get(id) ?? at, index.get(parent) ?? at));
      }
    }

    if (low.get(id) !== at) {
      return;
    }

    const members: Array<string> = [];

    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      active.delete(member);
      members.push(member);

      if (member === id) {
        break;
      }
    }

    if (members.length > 1 || (parents.get(id) ?? []).includes(id)) {
      found.push(members);
    }
  };

  for (const id of parents.keys()) {
    if (!index.has(id)) {
      visit(id);
    }
  }

  return found;
}

/** The first error diagnostic on a cell, which keeps it from running. */
export const blocking = (
  analysis: Protocol.CellAnalysis | undefined,
): Diagnostic | undefined =>
  analysis?.diagnostics.find((diagnostic) => diagnostic.severity === "error");

/**
 * Orders cells so each comes after its parents, breaking ties by document order.
 *
 * The cells of a cycle, which all fail with its diagnostic, follow no such order.
 */
export function topological(
  graph: Pick<Graph, "cells">,
  selected: ReadonlySet<string>,
  order: ReadonlyArray<string>,
): Array<string> {
  const sorted: Array<string> = [];
  const seen = new Set<string>();

  const visit = (id: string) => {
    if (seen.has(id) || !selected.has(id)) {
      return;
    }

    seen.add(id);

    for (const parent of graph.cells[id]?.parents ?? []) {
      visit(parent);
    }

    sorted.push(id);
  };

  for (const id of order) {
    visit(id);
  }

  return sorted;
}

/** The cells that read, directly or not, from any of `roots`. */
export function descendants(
  graph: Pick<Graph, "cells">,
  roots: Iterable<string>,
): Set<string> {
  const children = new Map<string, Array<string>>();

  for (const [id, cell] of Object.entries(graph.cells)) {
    for (const parent of cell.parents ?? []) {
      children.set(parent, [...(children.get(parent) ?? []), id]);
    }
  }

  const found = new Set<string>();
  const queue = [...roots];

  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    for (const child of children.get(id) ?? []) {
      if (!found.has(child)) {
        found.add(child);
        queue.push(child);
      }
    }
  }

  return found;
}

/** The revisions an execution reads, by name, with null for a name nothing bound. */
export type Inputs = Readonly<Record<string, Protocol.Revision | null>>;

/** Whether two names hold the same revision, or are both unbound. */
export const sameRevision = (
  a: Protocol.Revision | null | undefined,
  b: Protocol.Revision | null | undefined,
): boolean =>
  (a ?? null) === null || (b ?? null) === null
    ? (a ?? null) === (b ?? null)
    : a?.execution_id === b?.execution_id && a?.update === b?.update;

/**
 * What one runtime's executions left: which cell bound each name at which revision, and
 * what each cell's last successful execution read.
 *
 * The methods that take names out answer them, so the engine drops their values too.
 */
export class Results {
  readonly #owners = new Map<string, Pick<Document.Cell, "id" | "created">>();
  readonly #revisions = new Map<string, Protocol.Revision>();
  readonly #read = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly created: number;
      readonly inputs: Inputs;
    }
  >();
  /** What each skipped cell read when the last run that planned it skipped it. */
  readonly #skipped = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly created: number;
      readonly names: ReadonlySet<string>;
    }
  >();

  /** The revision `name` holds, or undefined while it is unbound. */
  revision(name: string): Protocol.Revision | undefined {
    return this.#revisions.get(name);
  }

  /** The revisions `names` hold now, as an execution's `depends_on` records them. */
  inputs(names: Iterable<string>): Inputs {
    return Object.fromEntries(
      [...names].map((name) => [name, this.#revisions.get(name) ?? null]),
    );
  }

  /** Whether a cell's last execution succeeded and no run has planned it since. */
  has(cellId: string): boolean {
    return this.#read.has(cellId);
  }

  /** Records that an execution of `cell` bound `name`. */
  bind(name: string, cell: Document.Cell, executionId: Protocol.ExecutionId): void {
    this.#owners.set(name, { id: cell.id, created: cell.created });
    this.#revisions.set(name, { execution_id: executionId, update: 0 });
  }

  /** Advances the revision of a bound name whose value changed, or answers false. */
  update(name: string): boolean {
    const revision = this.#revisions.get(name);

    if (revision === undefined) {
      return false;
    }
    this.#revisions.set(name, { ...revision, update: revision.update + 1 });

    return true;
  }

  /** Records that an execution of `cell` succeeded after reading `inputs`. */
  succeed(cell: Document.Cell, inputs: Inputs): void {
    this.#read.set(cell.id, {
      fingerprint: cell.code_fingerprint,
      created: cell.created,
      inputs,
    });
  }

  /** Records that a run skipped `cell`, which read `names` then. */
  skip(cell: Document.Cell, names: Iterable<string>): void {
    this.#skipped.set(cell.id, {
      fingerprint: cell.code_fingerprint,
      created: cell.created,
      names: new Set(names),
    });
  }

  /**
   * The cells of `document` that a run skipped with the code they have, each with what it
   * read then.
   *
   * An engine may read more into a cell while another one is broken, such as a name that
   * only its text mentions. It no longer refers to that name once the other cell is
   * mended, but still waits for it.
   */
  waiting(document: Document.State): Map<string, ReadonlySet<string>> {
    return new Map(
      [...this.#skipped].flatMap(([id, { fingerprint, created, names }]) => {
        const cell = document.cells.get(id);

        return cell?.code_fingerprint === fingerprint && cell.created === created
          ? [[id, names] as const]
          : [];
      }),
    );
  }

  /** Drops the results of cells a run plans, whose executions retire, with their names. */
  release(cellIds: ReadonlySet<string>): Array<string> {
    for (const id of cellIds) {
      this.#read.delete(id);
      this.#skipped.delete(id);
    }

    return this.#unbind((_name, owner) => cellIds.has(owner.id));
  }

  /**
   * Drops the results of cells that left `document`, and the names whose cell left it
   * or, given the document's `graph`, no longer defines them. A cell deleted and created
   * again under its id left it.
   */
  prune(document: Document.State, graph?: Pick<Graph, "cells">): Array<string> {
    const holds = (id: string, created: number) =>
      document.cells.get(id)?.created === created;

    for (const [id, { created }] of this.#read) {
      if (!holds(id, created)) {
        this.#read.delete(id);
      }
    }
    for (const [id, { created }] of this.#skipped) {
      if (!holds(id, created)) {
        this.#skipped.delete(id);
      }
    }

    return this.#unbind(
      (name, owner) =>
        !holds(owner.id, owner.created) ||
        (graph !== undefined && !(graph.cells[owner.id]?.defs ?? []).includes(name)),
    );
  }

  /** Forgets everything, as when the runtime ends. */
  clear(): void {
    this.#owners.clear();
    this.#revisions.clear();
    this.#read.clear();
    this.#skipped.clear();
  }

  /**
   * Answers whether a cell's result still holds for `document` once a run evaluates the
   * cells in `rerun`.
   *
   * `rerun` may gain cells the answer already called outdated, as a plan does while it
   * grows. Cells of a cycle are never current.
   */
  currency(
    document: Document.State,
    graph: Pick<Graph, "cells">,
    rerun: ReadonlySet<string> = new Set(),
  ): (cellId: string) => boolean {
    const known = new Map<string, boolean>();

    /** Whether a cell's result is current. No cell bound an unbound name, which is. */
    const isCurrent = (id: string | null): boolean => {
      if (id === null) {
        return true;
      }
      const answered = known.get(id);

      if (answered !== undefined) {
        return answered;
      }
      known.set(id, false);
      const cell = document.cells.get(id);
      const last = this.#read.get(id);
      const analysis = graph.cells[id];
      const refs = new Set(analysis?.refs ?? []);
      const current =
        !rerun.has(id) &&
        cell !== undefined &&
        last !== undefined &&
        analysis !== undefined &&
        !cell.config.disabled &&
        blocking(analysis) === undefined &&
        last.fingerprint === cell.code_fingerprint &&
        last.created === cell.created &&
        Object.keys(last.inputs).length === refs.size &&
        [...refs].every(
          (name) =>
            Object.hasOwn(last.inputs, name) &&
            sameRevision(this.#revisions.get(name), last.inputs[name]) &&
            // The cell that bound the name may define it no more, and is no parent then.
            isCurrent(this.#owners.get(name)?.id ?? null),
        ) &&
        analysis.defs.every((name) => this.#owners.get(name)?.id === id) &&
        (analysis.parents ?? []).every(isCurrent);

      known.set(id, current);

      return current;
    };

    return isCurrent;
  }

  /**
   * Whether `cellIds` and every cell above them ran the code that `document` has, on the
   * revisions that the names they refer to hold now.
   *
   * It is less strict than {@link currency}, for which a result is outdated also when it
   * read a name that a better reading of the same code no longer finds in it.
   */
  hold(
    document: Document.State,
    graph: Pick<Graph, "cells">,
    cellIds: Iterable<string>,
  ): boolean {
    const above = new Set(cellIds);

    for (const id of above) {
      const cell = document.cells.get(id);
      const last = this.#read.get(id);
      const analysis = graph.cells[id];

      if (
        cell === undefined ||
        last === undefined ||
        analysis === undefined ||
        last.fingerprint !== cell.code_fingerprint ||
        last.created !== cell.created ||
        !analysis.refs.every(
          (name) =>
            Object.hasOwn(last.inputs, name) &&
            sameRevision(this.#revisions.get(name), last.inputs[name]),
        ) ||
        !analysis.defs.every((name) => this.#owners.get(name)?.id === id)
      ) {
        return false;
      }
      analysis.parents?.forEach((parent) => above.add(parent));
    }

    return true;
  }

  #unbind(
    leaves: (name: string, owner: Pick<Document.Cell, "id" | "created">) => boolean,
  ): Array<string> {
    const gone = [...this.#owners].flatMap(([name, owner]) =>
      leaves(name, owner) ? [name] : [],
    );

    for (const name of gone) {
      this.#owners.delete(name);
      this.#revisions.delete(name);
    }

    return gone;
  }
}

/** What {@link plan} asks about the results a runtime holds, as {@link Results} answers it. */
export type Held = Pick<Results, "currency" | "waiting">;

/**
 * The cells a run evaluates, in order: the requested ones, with `autorun` the cells that
 * read from them or were skipped while they did, and every ancestor whose result is not
 * current or that reads from a cell the run evaluates.
 *
 * `joins` answers whether such an ancestor runs though nobody named it. An engine answers
 * false for a cell that changes something outside the values of its runtime, such as a
 * table of a database file. Defaults to every ancestor.
 */
export function plan(
  run: Pick<Backend.CellRun, "document" | "cellIds">,
  graph: Pick<Graph, "cells">,
  results: Held,
  onCellChange: "autorun" | "lazy",
  joins: (cellId: string) => boolean = () => true,
): Array<Document.Cell> {
  const selected = new Set<string>(run.cellIds);

  if (onCellChange === "autorun") {
    const waiting = results.waiting(run.document);

    for (let next = [...selected]; next.length > 0;) {
      const reached = [...next, ...descendants(graph, next)];
      const defs = reached.flatMap((id) => graph.cells[id]?.defs ?? []);

      reached.forEach((id) => selected.add(id));
      next = [...waiting].flatMap(([id, names]) =>
        !selected.has(id) && defs.some((name) => names.has(name)) ? [id] : [],
      );
    }
  }
  const isCurrent = results.currency(run.document, graph, selected);

  // Only outdated ancestors join, so what the rule answered so far stays right.
  for (const id of selected) {
    for (const parent of graph.cells[id]?.parents ?? []) {
      if (!isCurrent(parent) && joins(parent)) {
        selected.add(parent);
      }
    }
  }

  return topological(graph, selected, [...run.document.cells.keys()]).flatMap(
    (id) => run.document.cells.get(id) ?? [],
  );
}

/** Why a run completes a cell without evaluating it, and the cell that caused it. */
export interface Skip {
  readonly reason: "upstream-failed" | "disabled";
  readonly cause: Protocol.CellId;
}

/**
 * Whether a run skips `cell`, given the ancestors in `ended` that failed or were skipped.
 *
 * A cell's own blocking diagnostic comes before the skips of its parents, so every
 * member of a cycle fails with its diagnostic.
 */
export function skip<S>(
  cell: Document.Cell,
  analysis: Protocol.CellAnalysis | undefined,
  ended: ReadonlyMap<string, S>,
): Skip | S | undefined {
  if (cell.config.disabled) {
    return { reason: "disabled", cause: cell.id };
  }

  if (blocking(analysis) !== undefined) {
    return undefined;
  }

  for (const parent of analysis?.parents ?? []) {
    const found = ended.get(parent);

    if (found !== undefined) {
      return found;
    }
  }

  return undefined;
}

/** The outcome of a cell a run skipped. */
export const skipped = (
  { reason, cause }: Skip,
  cellId: Protocol.CellId,
): Protocol.ExecutionOutcome => ({
  kind: "skipped",
  reason,
  message:
    cause === cellId
      ? "This cell is disabled."
      : reason === "disabled"
        ? "A cell this one reads from is disabled."
        : "A cell this one reads from did not complete.",
  related:
    cause === cellId
      ? []
      : [
          { cell_id: cause, range: null, message: "Did not complete" },
          { cell_id: cellId, range: null, message: "Reads from it" },
        ],
});

/** The outcome of a cell its own diagnostic keeps from running. */
export const diagnosed = (diagnostic: Diagnostic): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: { ...diagnostic, name: null, traceback: null },
});
