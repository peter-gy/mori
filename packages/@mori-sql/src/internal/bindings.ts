/** What the cells of one runtime left in its session, and which results still hold. @module */
import type * as Document from "@mori/core/Document";
import type * as Protocol from "@mori/core/Protocol";
import { qualified, readName, tokenize } from "@mori/sql-language/Lexer";
import type * as Analysis from "../SqlAnalysis.ts";
import type * as Cell from "../SqlCell.ts";
import type { SessionEvent } from "./driver.ts";
import * as Transaction from "./transaction.ts";

type Graph = ReturnType<typeof Analysis.analyzeDocument>;
type Inputs = Record<string, Protocol.Revision | null>;

const same = (a: Protocol.Revision | null, b: Protocol.Revision | null) =>
  a?.execution_id === b?.execution_id && a?.update === b?.update;

const partsOf = (name: string) =>
  (readName(tokenize(name).tokens, 0)?.parts ?? [name]).map((part) =>
    part.toLowerCase(),
  );

type Parts = ReadonlyArray<string>;

const endsWith = (long: Parts, short: Parts) =>
  short.every((part, i) => part === long[long.length - short.length + i]);

/** `shop.main.t` without the schema that `shop.t` leaves out. */
const brief = (parts: Parts) =>
  parts.length === 3 && parts[1] === "main" ? [parts[0], parts[2]] : parts;

/**
 * Whether two spellings can name one relation. A name without its schema or database
 * reads as any relation of that name, since a session decides which one it finds first.
 * A last part `*` stands for everything in its schema or database.
 */
const sameRelation = (written: Parts, held: Parts) => {
  if (written.at(-1) === "*") {
    return held.slice(0, -1).includes(written.at(-2) ?? "");
  }
  return (
    endsWith(written, held) ||
    endsWith(held, written) ||
    endsWith(brief(written), brief(held))
  );
};

/** What the cells and scratch code of a run did to names that others bound. */
export interface Published {
  /** The bound names whose values changed, which the cell that ran wrote. */
  readonly updated: ReadonlySet<string>;
  /** The names whose values left the session. */
  readonly unbound: ReadonlyArray<string>;
}

export const make = () => {
  /** The names cells defined, each with its cell and the revision readers record. */
  const names = new Map<
    string,
    {
      readonly cell: Protocol.CellId;
      readonly created: number;
      /** The name's parts, which every statement that writes compares with its own. */
      readonly parts: ReadonlyArray<string>;
      readonly revision: Protocol.Revision;
    }
  >();
  /** The literals parameter cells last bound, which SQL reads by value. */
  const parameters = new Map<string, Cell.Literal>();
  /** The session views to drop, each with the cell that bound it. */
  let views: ReadonlyMap<string, Protocol.CellId> = new Map();
  /** The last successful result of each cell. */
  const results = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly created: number;
      readonly inputs: Readonly<Inputs>;
    }
  >();
  let transaction: Transaction.Transaction<
    Protocol.CellId,
    ReadonlyMap<string, Protocol.CellId>
  > = [];
  /** Counts the transactions, so the one that is open has a number of its own. */
  let opened = 0;
  /** What the next {@link Published} tells. */
  const changed = new Set<string>();
  const unbound = new Set<string>();

  const revision = (name: string) => names.get(name)?.revision ?? null;

  /** The bound names of every cell that bound one of `relations`. */
  const holders = (relations: ReadonlyArray<string>) => {
    if (relations.length === 0) {
      return [];
    }
    const written = relations.map(partsOf);
    const cells = new Set(
      [...names].flatMap(([, { cell, parts }]) =>
        written.some((relation) => sameRelation(relation, parts)) ? [cell] : [],
      ),
    );
    return [...names].flatMap(([name, { cell }]) => (cells.has(cell) ? [name] : []));
  };

  const replace = (cells: ReadonlySet<string>) => {
    for (const id of cells) {
      results.delete(id);
    }
    for (const [name, { cell }] of names) {
      if (cells.has(cell)) {
        names.delete(name);
      }
    }
  };

  /** Forgets cells whose work left the session, and the names they bound. */
  const forget = (cells: ReadonlySet<string>) => {
    for (const [name, { cell }] of names) {
      if (cells.has(cell)) {
        unbound.add(name);
      }
    }
    replace(cells);
  };

  const apply = ({
    undone,
    written,
    transaction: next,
  }: Transaction.Step<Protocol.CellId, ReadonlyMap<string, Protocol.CellId>>) => {
    if (transaction.length === 0 && next.length > 0) {
      opened += 1;
    }
    transaction = next;
    for (const name of written) {
      changed.add(name);
    }
    if (undone !== null) {
      views = new Map(undone.views.flatMap((held) => [...held]));
      forget(new Set(undone.cells));
      for (const name of undone.published) {
        changed.add(name);
      }
    }
  };

  return {
    parameters: parameters as ReadonlyMap<string, Cell.Literal>,
    /** The views at this moment. A change makes another map, so a frame can keep one. */
    views: () => views,
    /** The revision a reader of `name` depends on now, or null while it is unbound. */
    revision,
    /** The cell that bound `name`. */
    owner: (name: string) => names.get(name)?.cell,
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
    replace,
    holders,
    /** Forgets a view the session no longer holds. */
    drop(name: string) {
      parameters.delete(name);
      views = new Map([...views].filter(([held]) => held !== name));
      names.delete(name);
    },
    bindView: (name: string, cell: Protocol.CellId) => {
      views = new Map([...views, [name, cell]]);
    },
    bindLiteral: (name: string, literal: Cell.Literal) => {
      parameters.set(name, literal);
    },
    bind: (
      name: string,
      { id, created }: Document.Cell,
      execution_id: Protocol.ExecutionId,
    ) => {
      names.set(name, {
        cell: id,
        created,
        parts: partsOf(name),
        revision: { execution_id, update: 0 },
      });
    },
    /** Records a cell's success against the revisions it read. */
    succeed: (cell: Document.Cell, inputs: Inputs) => {
      results.set(cell.id, {
        fingerprint: cell.code_fingerprint,
        created: cell.created,
        inputs,
      });
      transaction = Transaction.succeed(transaction, cell.id);
    },
    /** The number of the open transaction, or null in autocommit. */
    transaction: () => (transaction.length > 0 ? opened : null),
    /** Whether a cell's last success still stands. */
    has: (cell: string) => results.has(cell),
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
    /** Follows what the session did, whoever asked for it. */
    follow(event: SessionEvent) {
      if (event.kind === "settled") {
        apply(
          Transaction.settle(
            transaction,
            { ...event, wrote: holders(event.wrote) },
            views,
          ),
        );
        return;
      }
      const { temporary, unsettled } = event;
      apply(
        Transaction.lose(
          transaction,
          unsettled && { ...unsettled, wrote: holders(unsettled.wrote) },
          views,
        ),
      );
      const gone = new Set(
        temporary.flatMap((name) =>
          [qualified([name]), qualified(["temp", name])].map((n) => n.toLowerCase()),
        ),
      );
      forget(
        new Set(
          [...names].flatMap(([name, { cell }]) =>
            gone.has(name.toLowerCase()) ? [cell] : [],
          ),
        ),
      );
    },
    /** Advances the names whose values changed and answers what clients have to hear. */
    publish(): Published {
      const { names: written, transaction: next } = Transaction.publish(transaction);
      const updated = new Set(
        [...changed, ...written].filter((name) => names.has(name)),
      );
      const told = {
        updated,
        unbound: [...unbound].filter((name) => !names.has(name)),
      };
      transaction = next;
      changed.clear();
      unbound.clear();
      for (const name of updated) {
        this.update(name);
      }
      return told;
    },
    clear() {
      for (const held of [names, parameters, results, changed, unbound]) {
        held.clear();
      }
      views = new Map();
      transaction = [];
    },
  };
};
