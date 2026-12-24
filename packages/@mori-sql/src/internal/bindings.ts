/** What the cells of one runtime left in its session, and which results still hold. @module */
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import { qualified } from "@mori/sql-language/Lexer";
import type * as Analysis from "../SqlAnalysis.ts";
import type * as Cell from "../SqlCell.ts";

type Graph = ReturnType<typeof Analysis.analyzeDocument>;
type Inputs = Record<string, Protocol.Revision | null>;

const same = (a: Protocol.Revision | null, b: Protocol.Revision | null) =>
  a?.execution_id === b?.execution_id && a?.update === b?.update;

export const make = () => {
  /** The names cells defined, each with its cell and the revision readers record. */
  const names = new Map<
    string,
    {
      readonly cell: Protocol.CellId;
      readonly created: number;
      readonly revision: Protocol.Revision;
    }
  >();
  /** The literals parameter cells last bound, which SQL reads by value. */
  const parameters = new Map<string, Cell.Literal>();
  /** The session views to drop, each with the cell that bound it. */
  const views = new Map<string, Protocol.CellId>();
  /** The last successful result of each cell. */
  const results = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly created: number;
      readonly inputs: Readonly<Inputs>;
    }
  >();
  /** The cells whose work an open transaction still holds. */
  const uncommitted = new Set<Protocol.CellId>();

  const revision = (name: string) => names.get(name)?.revision ?? null;

  return {
    parameters: parameters as ReadonlyMap<string, Cell.Literal>,
    views: views as ReadonlyMap<string, Protocol.CellId>,
    /** The revision a reader of `name` depends on now, or null while it is unbound. */
    revision,
    names: () => names.keys(),
    /** The revisions a reader of `refs` depends on now. */
    inputs: (refs: ReadonlyArray<string>): Inputs =>
      Object.fromEntries(refs.map((name) => [name, revision(name)])),
    /** Advances a name whose value changed in place. */
    update(name: string) {
      const held = names.get(name);

      if (held) {
        const { execution_id, update } = held.revision;
        names.set(name, { ...held, revision: { execution_id, update: update + 1 } });
      }
    },
    /**
     * Forgets what cells that left `document` produced, as the notebook does. A cell that
     * was deleted and created again under its id left it. Their views stay until the
     * session drops them.
     */
    keep(document: Document.State) {
      for (const [id, { created }] of results) {
        if (document.cells.get(id)?.created !== created) {
          results.delete(id);
        }
      }
      for (const [name, { cell, created }] of names) {
        if (document.cells.get(cell)?.created !== created) {
          names.delete(name);
        }
      }
    },
    /** Forgets what the cells of a new run produced, which they replace. */
    replace(cells: ReadonlySet<string>) {
      for (const id of cells) {
        results.delete(id);
      }
      for (const [name, { cell }] of names) {
        if (cells.has(cell)) {
          names.delete(name);
        }
      }
    },
    /** Forgets a view the session no longer holds. */
    drop(name: string) {
      parameters.delete(name);
      views.delete(name);
      names.delete(name);
    },
    bindView: (name: string, cell: Protocol.CellId) => {
      views.set(name, cell);
    },
    bindLiteral: (name: string, literal: Cell.Literal) => {
      parameters.set(name, literal);
    },
    bind: (
      name: string,
      { id, created }: Document.Cell,
      execution_id: Protocol.ExecutionId,
    ) => {
      names.set(name, { cell: id, created, revision: { execution_id, update: 0 } });
    },
    /** Records a cell's success against the revisions it read. */
    succeed: (cell: Document.Cell, inputs: Inputs) => {
      results.set(cell.id, {
        fingerprint: cell.code_fingerprint,
        created: cell.created,
        inputs,
      });
    },
    /** Records whether a transaction stayed open once `cell`, or scratch code, ended. */
    transaction(open: boolean, cell: Protocol.CellId | null) {
      if (!open) {
        uncommitted.clear();
      } else if (cell !== null) {
        uncommitted.add(cell);
      }
    },
    /** Whether a cell's last success ran this code. */
    ran: (cell: string, fingerprint: string) =>
      results.get(cell)?.fingerprint === fingerprint,
    /** Decides which cells' last results still hold for a graph and its fingerprints. */
    currency(graph: Graph, fingerprint: (id: string) => string) {
      const memo = new Map<string, boolean>();
      const current = (id: string): boolean => {
        const known = memo.get(id);

        if (known !== undefined) {
          return known;
        }
        memo.set(id, false);
        const last = results.get(id);
        const valid =
          !graph[id].diagnostics.some((d) => d.severity === "error") &&
          last?.fingerprint === fingerprint(id) &&
          Object.entries(last.inputs).every(([name, read]) =>
            same(revision(name), read),
          ) &&
          (graph[id].parents ?? []).every(current);

        memo.set(id, valid);
        return valid;
      };

      return current;
    },
    /**
     * Forgets what left with a lost session and answers the names it unbound: those of
     * each cell that made one of the `temporary` relations or worked inside the
     * transaction that was open. Everything else is in the database or was restored.
     */
    lose(temporary: ReadonlyArray<string>) {
      const gone = new Set(
        temporary.flatMap((name) =>
          [qualified([name]), qualified(["temp", name])].map((n) => n.toLowerCase()),
        ),
      );
      const cells = new Set<string>(uncommitted);
      for (const [name, { cell }] of names) {
        if (gone.has(name.toLowerCase())) {
          cells.add(cell);
        }
      }
      uncommitted.clear();
      const unbound = [...names].flatMap(([name, { cell }]) =>
        cells.has(cell) ? [name] : [],
      );
      this.replace(cells);
      return unbound;
    },
    clear() {
      for (const held of [names, parameters, views, results, uncommitted]) {
        held.clear();
      }
    },
  };
};
