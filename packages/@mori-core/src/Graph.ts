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
 * A cell that takes a value from another engine, or declares a live value.
 *
 * An import binds `name` to the value staged under `handle`, and an import whose handle
 * is null defines the name and fails if it runs.
 */
export type Form =
  | { readonly kind: "load"; readonly name: string; readonly handle: string | null }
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
export const livesOf = ({ form, lives }: Pick<Cell, "form" | "lives">) =>
  form?.kind === "live" ? [{ ...form, read: false }] : (lives ?? []);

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
  graph: Parents,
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

/** Follows `next` from `roots`, and answers every cell it reaches. */
function reach(
  roots: Iterable<string>,
  next: (cellId: string) => Iterable<string>,
): Set<string> {
  const found = new Set<string>();
  const queue = [...roots];

  for (const id of queue) {
    for (const reached of next(id)) {
      if (!found.has(reached)) {
        found.add(reached);
        queue.push(reached);
      }
    }
  }

  return found;
}

/** The cells that read from each cell. */
function childrenOf(graph: Parents): ReadonlyMap<string, ReadonlyArray<string>> {
  const children = new Map<string, Array<string>>();

  for (const [id, cell] of Object.entries(graph.cells)) {
    for (const parent of cell.parents ?? []) {
      children.set(parent, [...(children.get(parent) ?? []), id]);
    }
  }

  return children;
}

/** The cells that read, directly or not, from any of `roots`. */
export function descendants(graph: Parents, roots: Iterable<string>): Set<string> {
  const children = childrenOf(graph);

  return reach(roots, (id) => children.get(id) ?? []);
}

/** The cells that any of `roots` reads from, directly or not. */
export const ancestors = (graph: Parents, roots: Iterable<string>): Set<string> =>
  reach(roots, (id) => graph.cells[id]?.parents ?? []);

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
export function currency(
  { last, revision, binder }: Executed,
  document: Document.State,
  graph: Pick<Graph, "cells">,
  rerun: ReadonlySet<string> = new Set(),
): (cellId: string) => boolean {
  const known = new Map<string, boolean>();

  const isCurrent = (id: string): boolean => {
    const answered = known.get(id);

    if (answered !== undefined) {
      return answered;
    }
    known.set(id, false);
    const cell = document.cells.get(id);
    const before = last(id);
    const analysis = graph.cells[id];
    const refs = new Set(analysis?.refs);
    const current =
      !rerun.has(id) &&
      cell !== undefined &&
      before?.outcome === "succeeded" &&
      analysis !== undefined &&
      !cell.config.disabled &&
      blocking(analysis) === undefined &&
      before.fingerprint === cell.code_fingerprint &&
      before.created === cell.created &&
      [...refs].every((name) => Object.hasOwn(before.inputs, name)) &&
      Object.entries(before.inputs).every(([name, read]) => {
        const binding = binder(name);

        return (
          sameRevision(revision(name), read) &&
          // An execution can record a name that the analysis leaves out, as marimo's does
          // for a builtin such as `max`. That holds while no cell binds the name.
          (refs.has(name) || read === null) &&
          // The cell that bound the name may define it no more, and is no parent then.
          (binding === undefined || isCurrent(binding))
        );
      }) &&
      analysis.defs.every((name) => binder(name) === id) &&
      (analysis.parents ?? []).every(isCurrent);

    known.set(id, current);

    return current;
  };

  return isCurrent;
}

/**
 * The cells of `document` that a run skipped with the code they have, each with what it
 * read then.
 *
 * An engine may read more into a cell while another one is broken, such as a name that
 * only its text mentions. It no longer refers to that name once the other cell is mended,
 * but still waits for it.
 */
export function waiting(
  { last }: Pick<Executed, "last">,
  document: Document.State,
): Map<string, ReadonlySet<string>> {
  return new Map(
    [...document.cells.values()].flatMap(({ id, code_fingerprint, created }) => {
      const before = last(id);

      return before?.outcome === "skipped" &&
        before.fingerprint === code_fingerprint &&
        before.created === created
        ? [[id, new Set(Object.keys(before.inputs))] as const]
        : [];
    }),
  );
}

/**
 * What one runtime's executions left: which cell bound each name at which revision, and
 * what each cell's last successful execution read.
 *
 * The methods that take names out answer them, so the engine drops their values too.
 */
export class Results {
  readonly #owners = new Map<string, Pick<Document.Cell, "id" | "created">>();
  readonly #revisions = new Map<string, Protocol.Revision>();
  readonly #last = new Map<string, Last>();
  readonly #executed: Executed = {
    last: (cellId) => this.#last.get(cellId),
    revision: (name) => this.#revisions.get(name),
    binder: (name) => this.#owners.get(name)?.id,
  };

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
    return this.#last.get(cellId)?.outcome === "succeeded";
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
    this.#last.set(cell.id, {
      outcome: "succeeded",
      fingerprint: cell.code_fingerprint,
      created: cell.created,
      inputs,
    });
  }

  /** Records that a run skipped `cell`, which read `names` then. */
  skip(cell: Document.Cell, names: Iterable<string>): void {
    this.#last.set(cell.id, {
      outcome: "skipped",
      fingerprint: cell.code_fingerprint,
      created: cell.created,
      inputs: this.inputs(names),
    });
  }

  /** The cells that a run skipped, as {@link waiting} says. */
  waiting(document: Document.State): Map<string, ReadonlySet<string>> {
    return waiting(this.#executed, document);
  }

  /** Drops the results of cells a run plans, whose executions retire, with their names. */
  release(cellIds: ReadonlySet<string>): Array<string> {
    for (const id of cellIds) {
      this.#last.delete(id);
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

    for (const [id, { created }] of this.#last) {
      if (!holds(id, created)) {
        this.#last.delete(id);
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
    this.#last.clear();
  }

  /** Whether a cell's result still holds, as {@link currency} says. */
  currency(
    document: Document.State,
    graph: Pick<Graph, "cells">,
    rerun?: ReadonlySet<string>,
  ): (cellId: string) => boolean {
    return currency(this.#executed, document, graph, rerun);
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
      const last = this.#last.get(id);
      const analysis = graph.cells[id];

      if (
        cell === undefined ||
        last?.outcome !== "succeeded" ||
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
  readonly needs: (
    selected: ReadonlySet<string>,
  ) => (cellId: string, parent: string) => boolean;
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
export function select(
  graph: Parents,
  { requested, dependents, manual, needs }: Selecting,
): Selected {
  const named = new Set(requested);
  const isHeld = (id: string) => manual(id) && !named.has(id);
  let joined = reach(named, (id) =>
    [...dependents(id)].filter((dependent) => !isHeld(dependent)),
  );
  let selected = new Set([...named, ...joined]);
  let waiting = new Map<string, string>();

  for (;;) {
    const { size } = selected;
    const isNeeded = needs(new Set(selected));

    // It goes on through the parents that join, so a chain takes one round.
    for (const id of selected) {
      for (const parent of graph.cells[id]?.parents ?? []) {
        if (selected.has(parent) || !isNeeded(id, parent)) {
          continue;
        }
        if (!isHeld(parent)) {
          selected.add(parent);
        } else if (!waiting.has(id)) {
          waiting.set(id, parent);
        }
      }
    }
    if (selected.size > size) {
      continue;
    }
    const below = descendants(graph, waiting.keys());
    // Without these the run may need fewer ancestors, so it starts from the others.
    const kept = [...joined].filter((id) => !waiting.has(id) && !below.has(id));

    if (kept.length === joined.size) {
      return { selected, waiting };
    }
    joined = new Set(kept);
    selected = new Set([...named, ...joined]);
    waiting = new Map();
  }
}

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
export function plan(
  run: Pick<Backend.CellRun, "document" | "cellIds">,
  graph: Graph,
  results: Held,
  onCellChange: "autorun" | "lazy",
  joins: (cellId: string) => boolean = () => true,
): Plan {
  const children = childrenOf(graph);
  const skippedBefore = results.waiting(run.document);
  const manual = (id: string) => graph.sources.get(id)?.manual ?? null;
  const { selected, waiting } = select(graph, {
    requested: run.cellIds,
    dependents: (id) => {
      if (onCellChange === "lazy") {
        return [];
      }
      const defs = graph.cells[id]?.defs ?? [];

      return [
        ...(children.get(id) ?? []),
        ...[...skippedBefore].flatMap(([reader, names]) =>
          defs.some((name) => names.has(name)) ? [reader] : [],
        ),
      ];
    },
    manual: (id) => manual(id) !== null,
    needs: (cells) => {
      const isCurrent = results.currency(run.document, graph, cells);

      return (_id, parent) => !isCurrent(parent) && joins(parent);
    },
  });

  return {
    cells: topological(graph, selected, [...run.document.cells.keys()]).flatMap(
      (id) => run.document.cells.get(id) ?? [],
    ),
    waiting: new Map(
      [...waiting].flatMap(([id, ancestor]) => {
        const cause = run.document.cells.get(ancestor)?.id;

        return cause === undefined
          ? []
          : [[id, { reason: "manual", cause, does: manual(cause) ?? "" }] as const];
      }),
    ),
  };
}

/** Why a run completes a cell without evaluating it, and the cell that caused it. */
export interface Skip {
  /** `disabled`, `manual`, `upstream-failed`, or what another host said of its cell. */
  readonly reason: string;
  readonly cause: Protocol.CellId;
  /** What a manual cause does, as {@link Cell.manual} says it. */
  readonly does?: string | undefined;
}

/** The reasons that are known before a run evaluates anything, the lasting one first. */
const known = ["disabled", "manual"];

/**
 * The reason a cell gives when several of its parents did not complete.
 *
 * A disabled cell comes before a manual one, and both before a cell that failed, since
 * mending that one would not let the cell run. It depends on no order in which the parents
 * ended.
 */
export const foremost = <S extends { readonly reason: string }>(
  skips: ReadonlyArray<S>,
): S | undefined =>
  known.flatMap((reason) => skips.find((skip) => skip.reason === reason) ?? [])[0] ??
  skips[0];

/**
 * Whether a run skips `cell`, given the ancestors in `ended` that failed or were skipped,
 * and the cells that wait for a manual one, as {@link plan} answers them.
 *
 * A cell's own blocking diagnostic comes before the skips of its parents, so every
 * member of a cycle fails with its diagnostic.
 */
export function skip<S extends { readonly reason: string }>(
  cell: Document.Cell,
  analysis: Protocol.CellAnalysis | undefined,
  ended: ReadonlyMap<string, S>,
  waiting: Plan["waiting"] = new Map(),
): Skip | S | undefined {
  if (cell.config.disabled) {
    return { reason: "disabled", cause: cell.id };
  }
  const waits = waiting.get(cell.id);

  if (waits !== undefined) {
    return waits;
  }

  if (blocking(analysis) !== undefined) {
    return undefined;
  }

  return foremost(
    (analysis?.parents ?? []).flatMap((parent) => ended.get(parent) ?? []),
  );
}

/**
 * The outcome of a cell a run skipped, whose `parents` it reads from.
 *
 * The cause can lie further up, so the outcome says that the cell reads from it only when
 * it is a parent.
 */
export function skipped(
  { reason, cause, does = "changes something outside the document" }: Skip,
  cellId: Protocol.CellId,
  parents: ReadonlyArray<string>,
): Protocol.ExecutionOutcome {
  if (cause === cellId) {
    return { kind: "skipped", reason, message: "This cell is disabled.", related: [] };
  }
  const isParent = parents.includes(cause);

  return {
    kind: "skipped",
    reason,
    message:
      reason === "manual"
        ? `Cell ${cause} ${does}, so it runs only when a run names it.`
        : reason === "disabled"
          ? isParent
            ? "A cell this one reads from is disabled."
            : "A cell above this one is disabled."
          : "A cell this one reads from did not complete.",
    related: [
      {
        cell_id: cause,
        range: null,
        message:
          reason === "manual"
            ? "Runs only when a run names it"
            : reason === "disabled"
              ? "Is disabled"
              : "Did not complete",
      },
      ...(isParent ? [{ cell_id: cellId, range: null, message: "Reads from it" }] : []),
    ],
  };
}

/** The outcome of a cell its own diagnostic keeps from running. */
export const diagnosed = (diagnostic: Diagnostic): Protocol.ExecutionOutcome => ({
  kind: "failed",
  error: { ...diagnostic, name: null, traceback: null },
});
