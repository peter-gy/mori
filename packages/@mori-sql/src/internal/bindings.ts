/** What the cells of one runtime left in its session, and which results still hold. @module */
import type * as Document from "@mori/core/Document";
import * as Graph from "@mori/core/Graph";
import type * as Protocol from "@mori/core/Protocol";
import type * as Relations from "@mori/protocol/Relations";
import { qualified, readName, tokenize } from "@mori/sql-language/Lexer";
import type * as Cell from "../SqlCell.ts";
import type { SessionEvent } from "./driver.ts";
import * as Transaction from "./transaction.ts";

type Inputs = Record<string, Protocol.Revision | null>;

/**
 * The name whose revision stands for the session's settings. Results that read no
 * relation depend on it, so a change of a time zone or a variable outdates them.
 */
export const settings = "session settings";

type Parts = ReadonlyArray<string>;

const partsOf = (name: string): Parts =>
  (name === settings || name.endsWith("()")
    ? [name]
    : (readName(tokenize(name).tokens, 0)?.parts ?? [name])
  ).map((part) => part.toLowerCase());

const endsWith = (long: Parts, short: Parts) =>
  short.every((part, i) => part === long[long.length - short.length + i]);

/** A change of a name's relation. */
interface Change {
  readonly name: string;
  /** Whether it is certain. */
  readonly since: Relations.SinceRun;
  /** The number of the open transaction that can undo it, or null once it is committed. */
  readonly transaction: number | null;
}

/** What the cells and scratch code of a run did to names that others bound. */
export interface Published {
  /** The bound names whose values changed, which the cell that ran wrote. */
  readonly updated: ReadonlySet<string>;
  /** The names whose values left the session. */
  readonly unbound: ReadonlyArray<string>;
  readonly rewritten: ReadonlyArray<Change>;
  /**
   * The names a rollback gave the values from before the numbered transaction. It is
   * uncertain after a COMMIT nobody answered for, which may have kept the changes.
   */
  readonly restored: ReadonlyMap<
    string,
    { readonly transaction: number; readonly certain: boolean }
  >;
  /** Whether the session answers queries in another way now. */
  readonly resettled: boolean;
}

/** Makes the bindings of a session whose own database is called `database`. */
export const make = (database?: string) => {
  const defaults = new Set(["main", "temp", "memory", database?.toLowerCase()]);
  /** A relation's parts without the database and schema a session takes by itself. */
  const plain = (parts: Parts) =>
    parts.filter((part, i) => i === parts.length - 1 || !defaults.has(part));
  /** Whether the session looks for names in other schemas than it began with. */
  let searches = false;

  /**
   * Whether two spellings can name one relation. Once the session searches elsewhere, a
   * name without its schema reads as any relation of that name. A last part `*` stands
   * for everything in its schema or database.
   */
  const sameRelation = (written: Parts, held: Parts) => {
    if (written.at(-1) === "*") {
      return held.slice(0, -1).includes(written.at(-2) ?? "");
    }
    const [a, b] = [plain(written), plain(held)];
    return searches
      ? endsWith(a, b) || endsWith(b, a)
      : a.length === b.length && endsWith(a, b);
  };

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
  const changed = new Map<string, Relations.SinceRun>();
  const undone = new Set<string>();
  const uncertain = new Set<string>();
  const restored = new Map<string, { transaction: number; certain: boolean }>();
  let resettled = false;
  const unbound = new Set<string>();

  const revision = (name: string) => names.get(name)?.revision ?? null;

  const certainty = (name: string): Relations.SinceRun =>
    uncertain.has(name) ? "may-have-changed" : "changed";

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
    undone: back,
    written,
    transaction: next,
  }: Transaction.Step<Protocol.CellId, ReadonlyMap<string, Protocol.CellId>>) => {
    if (transaction.length === 0 && next.length > 0) {
      opened += 1;
    }
    transaction = next;
    for (const name of written) {
      if (changed.get(name) !== "changed") {
        changed.set(name, certainty(name));
      }
    }
    if (back !== null) {
      views = new Map(back.views.flatMap((held) => [...held]));
      forget(new Set(back.cells));
      const kept = new Set([
        ...written,
        ...next.flatMap((frame) => [...frame.published, ...frame.unpublished]),
      ]);
      for (const name of back.published) {
        undone.add(name);
        if (!back.certain || !kept.has(name)) {
          restored.set(name, { transaction: opened, certain: back.certain });
        }
      }
    }
  };

  return {
    parameters: parameters as ReadonlyMap<string, Cell.Literal>,
    /** The views at this moment. A change makes another map, so a frame can keep one. */
    views: () => views,
    /** The revision a reader of `name` depends on now, or null while it is unbound. */
    revision,
    /** Those of `written` that are bound, by the cell that bound them. */
    holding: (written: ReadonlyArray<string>) => {
      const cells = new Map<Protocol.CellId, Set<string>>();

      for (const name of written) {
        const cell = names.get(name)?.cell;

        if (cell !== undefined) {
          cells.set(cell, (cells.get(cell) ?? new Set()).add(name));
        }
      }

      return cells;
    },
    /** Whether `execution` bound `name`. */
    boundBy: (name: string, execution: Protocol.ExecutionId) =>
      names.get(name)?.revision.execution_id === execution,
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
    /**
     * No cell waits, since a statement names the relations it reads even while it cannot
     * run, so the graph leads to it.
     */
    waiting: () => new Map<string, ReadonlySet<string>>(),
    /**
     * Answers whether a cell's last result still holds for `document` once a run evaluates
     * the cells in `rerun`.
     */
    currency(
      document: Document.State,
      graph: Pick<Graph.Graph, "cells">,
      rerun: ReadonlySet<string> = new Set(),
    ) {
      const memo = new Map<string, boolean>();
      const current = (id: string): boolean => {
        const known = memo.get(id);

        if (known !== undefined) {
          return known;
        }
        memo.set(id, false);
        const cell = document.cells.get(id);
        const last = results.get(id);
        const valid =
          !rerun.has(id) &&
          cell !== undefined &&
          !cell.config.disabled &&
          Graph.blocking(graph.cells[id]) === undefined &&
          last?.fingerprint === cell.code_fingerprint &&
          last.created === cell.created &&
          Object.entries(last.inputs).every(([name, read]) =>
            Graph.sameRevision(revision(name), read),
          ) &&
          (graph.cells[id]?.parents ?? []).every(current);

        memo.set(id, valid);
        return valid;
      };

      return current;
    },
    /** Follows what the session did, whoever asked for it. */
    follow(event: SessionEvent) {
      if (event.kind === "settled") {
        const wrote = holders(event.wrote);
        if (searches || event.outcome === "unknown") {
          for (const name of wrote) {
            uncertain.add(name);
          }
        }
        if (event.setting) {
          resettled = true;
          searches ||= event.setting === "names";
        }
        apply(Transaction.settle(transaction, { ...event, wrote }, views));
        return;
      }
      const { temporary, unsettled } = event;
      // The new session starts with the settings of every session.
      if (names.delete(settings)) {
        unbound.add(settings);
        resettled = true;
      }
      const step = Transaction.lose(
        transaction,
        unsettled && { ...unsettled, wrote: holders(unsettled.wrote) },
        views,
      );
      // Nobody answered for the statement that the session took along.
      for (const name of step.written) {
        uncertain.add(name);
      }
      apply(step);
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
      const rewritten = [
        ...[...changed].map(([name, since]) => ({ name, since, transaction: null })),
        ...written.map((name) => ({
          name,
          since: certainty(name),
          transaction: opened,
        })),
      ];
      const updated = new Set(
        [
          ...rewritten.map(({ name }) => name),
          ...undone,
          ...(resettled ? names.keys() : []),
        ].filter((name) => names.has(name)),
      );
      const told = {
        updated,
        unbound: [...unbound].filter((name) => !names.has(name)),
        rewritten,
        restored: new Map(restored),
        resettled,
      };
      resettled = false;
      undone.clear();
      uncertain.clear();
      restored.clear();
      transaction = next;
      changed.clear();
      unbound.clear();
      for (const name of updated) {
        this.update(name);
      }
      return told;
    },
    clear() {
      for (const held of [
        names,
        parameters,
        results,
        changed,
        undone,
        uncertain,
        restored,
        unbound,
      ]) {
        held.clear();
      }
      views = new Map();
      searches = false;
      resettled = false;
      transaction = [];
    },
  };
};
