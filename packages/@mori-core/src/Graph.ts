/**
 * The dependency graph of a document whose cells an engine parses one at a time.
 *
 * An engine reads each cell on its own into a {@link Cell}: the names it defines, the
 * names it reads, and the transfer form it is, if any. {@link analyze} joins those
 * readings into the analysis a host publishes: each cell's references, its parents,
 * and the diagnostics that keep it from running, such as a name two cells define or
 * cells that depend on each other.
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
  /** The transfer or live form the cell is, or null for ordinary code. */
  readonly form: Form | null;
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
        const kind = sources.get(cellId)?.form?.kind;

        return kind !== "load" && kind !== "live";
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
      ...(parsed?.form?.kind === "live" && parsed.form.problem !== null
        ? [error(options.source, "invalid-live-value", parsed.form.problem, null)]
        : []),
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
 * Cells in a cycle keep document order among themselves.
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
