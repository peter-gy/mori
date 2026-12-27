/** Runs database sessions behind the core notebook event interface. @module */
import * as Backend from "@mori/core/Backend";
import * as Features from "../Features.ts";
import * as Document from "@mori/core/Document";
import * as Graph from "@mori/core/Graph";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import * as Runner from "@mori/core/Runner";
import * as Value from "@mori/core/Value";
import * as Transfer from "@mori/core/Transfer";
import * as Relations from "@mori/protocol/Relations";
import * as NodeFs from "node:fs/promises";
import * as SelectionSource from "./selectionSource.ts";
import { selectionSql } from "./relationQuery.ts";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  Option,
  Result,
  Scope,
  Semaphore,
} from "effect";
import * as Analysis from "../SqlAnalysis.ts";
import * as Cell from "../SqlCell.ts";
import * as Text from "@mori/relations/Text";
import * as Render from "../Render.ts";
import { qualified, quote } from "@mori/sql-language/Lexer";

import * as Bindings from "./bindings.ts";
import * as Catalog from "./catalog.ts";
import { backendError } from "./driver.ts";
import type { Borrow, Driver } from "./driver.ts";
import * as Retained from "./retained.ts";
import { evaluate, SqlFailure } from "./session.ts";
import type { Evaluated, Options, Session, Source } from "./session.ts";

/** The SQL literal of a scalar another engine captured, or undefined for a table or a list. */
function literalOf(value: unknown): Cell.Literal | undefined {
  if (value === null) {
    return { type: "NoneType", preview: "None", sql: "NULL" };
  }

  switch (typeof value) {
    case "boolean":
      return value
        ? { type: "bool", preview: "True", sql: "TRUE" }
        : { type: "bool", preview: "False", sql: "FALSE" };
    case "number":
      return Number.isSafeInteger(value)
        ? { type: "int", preview: String(value), sql: String(value) }
        : { type: "float", preview: String(value), sql: value.toExponential() };
    case "string":
      return {
        type: "str",
        preview: value,
        sql: "'" + value.replaceAll("'", "''") + "'",
      };
    default:
      return undefined;
  }
}

/** The value a parameter's literal spells, as the JSON contract carries it. */
function valueOf(literal: Cell.Literal): string | number | bigint | boolean | null {
  switch (literal.type) {
    case "NoneType":
      return null;
    case "bool":
      return literal.preview === "True";
    case "str":
      return literal.preview;
    case "int":
      return BigInt(literal.sql);
    case "float":
      return Number(literal.sql);
  }
}

function cellById(document: Document.State, id: string) {
  const cell = document.cells.get(id);
  if (cell === undefined) {
    throw new Error("Missing document cell " + id);
  }
  return cell;
}

/** Builds the overview and dependency-ordered relation cells for a catalog.
 * Relation IDs derive from schema and name so saved edits match reopened databases.
 */
export function seed(catalog: Render.Catalog, format: Cell.CellFormat = "mo-sql") {
  const used = new Set(["overview"]);
  const relations = new Map<string, Source>();
  const markdown = Render.overview(catalog);

  const cells: Array<Protocol.CellInput> = [
    {
      id: Protocol.Schemas.CellId.make("overview"),
      name: "overview",
      code: Cell.formatMarkdownCell(markdown),
    },
  ];

  for (const relation of catalog.relations) {
    const parts =
      relation.schema === "main" ? [relation.name] : [relation.schema, relation.name];

    const binding = Cell.cellName(qualified(parts), used);

    const id = Protocol.Schemas.CellId.make(
      "rel-" + encodeURIComponent(qualified([relation.schema, relation.name])),
    );

    relations.set(id, { ...relation, binding });
    cells.push({
      id,
      name: binding,
      code: Cell.formatSqlCell(relation.sql, binding, format),
    });
  }

  const doc = Document.make({
    notebookId: Protocol.Schemas.NotebookId.make("seed"),
    cells,
  });

  const graph = Analysis.analyzeDocument(doc, catalog.engine, relations);

  const ids = cells.map((c) => c.id);
  const ordered = Graph.topological({ cells: graph }, new Set(ids), ids);

  return {
    cells: ordered.map((id) => Document.cellInput(cellById(doc, id))),
    relations,
  };
}

/** Why a query would not select the rows of a result any more. */
const outdated = (detail: string) =>
  Effect.fail(new Protocol.Problems.ConflictProblem({ detail }));

const aborted = (signal: AbortSignal) =>
  Effect.callback<void>((resume) => {
    const stop = () => resume(Effect.void);

    signal.addEventListener("abort", stop, { once: true });

    return Effect.sync(() => signal.removeEventListener("abort", stop));
  });

/**
 * Runs a step that ends once `signal` aborts, and answers undefined then. The step has
 * settled in either case.
 */
const abortable = <A, E>(signal: AbortSignal, step: Effect.Effect<A, E>) =>
  Effect.suspend(() =>
    signal.aborted
      ? Effect.undefined
      : Effect.raceFirst(Effect.result(step), aborted(signal)).pipe(
          Effect.map((ended) =>
            signal.aborted || ended === undefined ? undefined : ended,
          ),
        ),
  );

const waitingForRead =
  "This run waits for someone's read of a temporary relation, which runs inside the open transaction. Interrupt stops the read and rolls the transaction back.\n";

/** What several changes of a table come to. */
const sinceRun = (
  aged: ReadonlyMap<number | null, Relations.SinceRun>,
): Relations.SinceRun | undefined => {
  const said = [...aged.values()];
  return said.includes("changed") ? "changed" : said[0];
};

/**
 * What a result can be exported as. A query needs a source to select from again, and
 * columns that it can name.
 */
const formatsOf = ({
  relation,
  source,
}: Pick<Evaluated, "relation" | "source">): ReadonlyArray<Relations.ExportFormat> => {
  const names = relation?.columns.map(({ name }) => name.toLowerCase()) ?? [];

  return source === undefined ||
    names.includes("") ||
    new Set(names).size < names.length
    ? ["parquet"]
    : ["parquet", "sql"];
};

/** A result's output, which says so when its rows are no longer those of the table. */
const shown = (
  { media, relation, source }: Pick<Evaluated, "media" | "relation" | "source">,
  since?: Relations.SinceRun,
) => ({
  media: since === undefined ? media : media && Render.sinceRun(media, since),
  relation: relation && {
    ...relation,
    export: formatsOf({ relation, source }),
    ...(since !== undefined && { since_run: since }),
  },
});

/** A view that fails as it is read, or a type that cannot cross, is what the read finds. */
const refusing = (read: Effect.Effect<Value.Capture, Backend.BackendError>) =>
  Effect.catch(read, ({ message }) => Effect.succeed({ refused: message }));

export const makeRuntime = Effect.fnUntraced(function* (
  driver: Driver,
  ctx: Backend.Context,
  relations: ReadonlyMap<string, Source>,
  options: Options,
  save: Backend.Backend["save"],
) {
  const scope = yield* Scope.Scope;
  /** The execution session: cell runs, temp relations, bindings, and the session's own reads. */
  const permit = yield* Semaphore.make(1);
  const watcher = yield* Semaphore.make(1);
  const retained = Retained.make(driver.releaseRelation);
  const bindings = Bindings.make(driver.catalog.database);
  const { catalog } = driver;
  // The runs have a scope of their own, so the backend can close without a run whose
  // statement never settles.
  const runs = yield* Scope.make();
  const runner = yield* Runner.make({ report: ctx.report }).pipe(Scope.provide(runs));
  /** Whether the active run holds the session, so its own statement may be running. */
  let holdsSession = false;
  /**
   * Whether a runtime is live, and a count that each start and stop advance. A change
   * sample belongs to the generation it was taken in, so one that finishes after its
   * runtime ended reports nothing, and every variable report precedes that end.
   */
  let live = false;
  let generation = 0;
  /** The runtime the engine serves, whose namespace variable reports describe. */
  let current: Protocol.RuntimeId | null = null;
  const report = ctx.report;
  const { query: queryCatalog, describe } = Catalog.make({
    driver,
    permit,
    relations,
    session: () => (live ? generation : null),
  });

  /**
   * The outputs that show a table their cell defines. Such a result reads as current
   * whatever other cells do to the table, as the protocol has it, so the output says
   * once its rows are old, and takes that back when a rollback undoes the change.
   */
  const shownTables = new Map<
    Protocol.CellId,
    {
      readonly executionId: Protocol.ExecutionId;
      readonly output: Pick<Evaluated, "media" | "relation" | "source">;
      /**
       * How the table changed since, in each transaction that a rollback could undo and,
       * under null, for good.
       */
      readonly aged: ReadonlyMap<number | null, Relations.SinceRun>;
    }
  >();
  const age = (
    rewritten: Bindings.Published["rewritten"],
    restored: Bindings.Published["restored"] = new Map(),
  ) => {
    const events: Array<Backend.Event> = [];
    const touched = bindings.holding([
      ...restored.keys(),
      ...rewritten.map(({ name }) => name),
    ]);

    for (const [cell, held] of touched) {
      const table = shownTables.get(cell);

      if (table === undefined) {
        continue;
      }
      const { executionId, output } = table;
      const aged = new Map(table.aged);
      // A rollback comes first, since the same cell can write again after it.
      for (const name of held) {
        const back = restored.get(name);
        if (back?.certain) {
          aged.delete(back.transaction);
        } else if (back && aged.has(back.transaction)) {
          aged.set(back.transaction, "may-have-changed");
        }
      }
      for (const { name, since, transaction } of rewritten) {
        if (held.has(name) && aged.get(transaction) !== "changed") {
          aged.set(transaction, since);
        }
      }
      shownTables.set(cell, { ...table, aged });
      const since = sinceRun(aged);
      if (since !== sinceRun(table.aged)) {
        events.push(
          Backend.Event.OutputDisplayed({ executionId, ...shown(output, since) }),
        );
      }
    }
    return events;
  };

  /** Gives the session's settings a new revision, bound by the run that changed them. */
  const resettle = (
    runtimeId: Protocol.RuntimeId,
    by?: { readonly cell: Document.Cell; readonly executionId: Protocol.ExecutionId },
    cause?: Backend.Cause,
  ): Array<Backend.Event> => {
    const name = Bindings.settings;
    const bound = bindings.revision(name) !== null;

    if (by === undefined) {
      return [];
    }
    bindings.bind(name, by.cell, by.executionId);
    return [
      ...(bound ? [Backend.Event.VariableUnbound({ runtimeId, name, cause })] : []),
      Backend.Event.VariableBound({
        executionId: by.executionId,
        name,
        type: "SETTINGS",
        preview: Text.clip(by.cell.code),
      }),
    ];
  };

  /**
   * Tells clients which names hold other values than their readers saw. The cell `by`
   * of the run `runId` made the changes, so its result stays current. Answers the names it
   * changed.
   */
  const publish = (
    runId?: Protocol.RunId,
    by?: {
      readonly cell: Document.Cell;
      readonly executionId: Protocol.ExecutionId;
    },
  ) =>
    Effect.suspend(() => {
      const { updated, unbound, rewritten, restored, resettled } = bindings.publish();
      const runtimeId = current;
      const cause = runId && { runId };
      if (!live || runtimeId === null) {
        return Effect.succeed(updated);
      }
      return Effect.forEach(
        [
          ...unbound.map((name) =>
            Backend.Event.VariableUnbound({ runtimeId, name, cause }),
          ),
          ...[...updated].map((name) =>
            Backend.Event.VariableUpdated({
              runtimeId,
              name,
              exemptCell: by?.cell.id,
              cause,
            }),
          ),
          ...(resettled ? resettle(runtimeId, by, cause) : []),
          ...age(rewritten, restored),
        ],
        report,
        { discard: true },
      ).pipe(Effect.as(updated));
    });

  yield* driver.watchSession((event) => {
    bindings.follow(event);
    // A statement's changes wait for the end of its cell, which may still undo them. No
    // cell ends for a read that aborted the transaction from beside the run.
    if (event.kind === "lost" || !holdsSession) {
      Effect.runSync(publish());
    }
  });

  const display = (
    runId: Protocol.RunId,
    executionId: Protocol.ExecutionId,
    { media, relation, source }: Pick<Evaluated, "media" | "relation" | "source">,
    cell?: { id: Protocol.CellId; fingerprint: string },
  ) =>
    Effect.suspend(() => {
      if (relation) {
        retained.add(executionId, {
          runId,
          relation,
          source,
          ...(cell && { cell }),
          generation,
        });
      }
      return report(
        Backend.Event.OutputDisplayed({
          executionId,
          ...shown({ media, relation, source }),
        }),
      );
    });

  /**
   * Ends the active run. A run that holds the session has its own statement stopped, which
   * may cost the session, and one that waits for the session leaves whoever holds it alone.
   */
  const cancel = Effect.suspend(() => {
    runner.active()?.controller.abort();
    return holdsSession ? driver.interrupt : runner.halt;
  });
  /** Ends the active run and whatever else the session is running. */
  const interrupt = Effect.andThen(cancel, driver.interrupt);

  /** Tells clients that something outside the notebook changed what `name` holds. */
  const update = Effect.fnUntraced(function* (name: string) {
    bindings.update(name);
    if (current !== null) {
      yield* report(Backend.Event.VariableUpdated({ runtimeId: current, name }));
    }
  });

  const readChanges = Effect.fnUntraced(function* (borrow: Borrow) {
    if (!driver.external || !live) {
      return;
    }
    const sampled = generation;
    const changed = yield* driver.external.changes(borrow);

    for (const { table, certain } of changed) {
      for (const name of bindings.holders([qualified(["main", table])])) {
        if (generation !== sampled) {
          return;
        }
        yield* update(name);
        const since = certain ? "changed" : "may-have-changed";
        // Another program's commit is in the file whatever the notebook rolls back.
        yield* Effect.forEach(age([{ name, since, transaction: null }]), report, {
          discard: true,
        });
      }
    }
  });

  const refresh = (borrow: Borrow) => watcher.withPermits(1)(readChanges(borrow));
  const checkExternalChanges = () =>
    refresh((call) => permit.withPermitsIfAvailable(1)(call));
  let unread = false;
  /**
   * Looks for what another program changed. A look that fails leaves results current that
   * may not be, so it is logged, once until a look succeeds again.
   */
  const look = (check: Effect.Effect<void, Backend.BackendError>) =>
    check.pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          unread = false;
        }),
      ),
      Effect.catch((error) => {
        if (unread) {
          return Effect.void;
        }
        unread = true;

        return Effect.logWarning("mori.sql.changes_unread", Cause.fail(error)).pipe(
          Effect.annotateLogs({ notebook_id: ctx.notebookId }),
        );
      }),
    );

  if (driver.external && (options.pollIntervalMs ?? 1000) > 0) {
    yield* Effect.sleep(options.pollIntervalMs ?? 1000).pipe(
      Effect.andThen(look(checkExternalChanges())),
      Effect.forever,
      Effect.forkIn(scope),
    );
  }

  /**
   * The document's graph, with import cells failing when the host has no spool for them.
   */
  const graphOf = (doc: Document.State) => {
    const graph = Analysis.analyzeDocument(
      doc,
      catalog.engine,
      relations,
      options.readWrite === true,
    );

    if (options.spool !== undefined) {
      return graph;
    }

    for (const cell of doc.cells.values()) {
      if (Cell.parseSqlCell(cell.code).kind === "import") {
        graph[cell.id] = {
          ...graph[cell.id],
          diagnostics: [
            ...graph[cell.id].diagnostics,
            Analysis.diagnostic(
              cell.code,
              "This host has no spool, so mori.load cannot run here",
              "spool-unavailable",
            ),
          ],
        };
      }
    }

    return graph;
  };

  /**
   * Accounts for what a cell or scratch code left in the database, however it ended, and
   * answers the names it wrote.
   */
  const account = Effect.fnUntraced(function* (
    mutating: boolean,
    runId: Protocol.RunId,
    by?: Parameters<typeof publish>[1],
  ) {
    const own = yield* publish(runId, by);
    if (mutating && driver.external) {
      // The run holds the session.
      yield* look(refresh(Effect.map(Option.some)));
    }
    return own;
  });
  /** Deletes the rows of a result that a cancellation left without a reader. */
  const abandon = (executionId: Protocol.ExecutionId) =>
    Effect.ignore(driver.releaseRelation(executionId), {
      log: "Warn",
      message: "mori.sql.release_failed",
    });
  const sessionOf = (cell?: Protocol.CellId): Session => ({
    transaction: bindings.transaction,
    binds: (name) => {
      if (cell !== undefined) {
        bindings.bindView(name, cell);
      }
    },
  });

  /** Binds an import's staged scalar as a parameter view of the literal's type. */
  const load = Effect.fnUntraced(function* (
    parsed: Extract<Cell.ParsedCell, { kind: "import" }>,
    spool: Transfer.Spool,
    session: Session,
  ): Effect.fn.Return<Evaluated, SqlFailure> {
    const fail = (message: string) =>
      new SqlFailure({ message, statement: parsed.text, kind: "transfer" });

    if (parsed.handle === null) {
      return yield* fail("mori has not transferred " + parsed.name + " to sql");
    }

    if (parsed.handle.endsWith(".arrow") && spool.loadTable) {
      const rel = yield* spool
        .loadTable({
          notebookId: ctx.notebookId,
          handle: parsed.handle,
          dialect: catalog.engine,
        })
        .pipe(Effect.mapError((error) => fail(error.message)));
      session.binds(parsed.name);
      yield* driver
        .materialize(parsed.name, rel.sql)
        .pipe(Effect.mapError((error) => fail(error.message)));
      return {
        media: { mimetype: "text/plain", data: rel.count + " rows" },
        count: rel.count,
      };
    }
    const json = yield* spool
      .load({ notebookId: ctx.notebookId, handle: parsed.handle })
      .pipe(Effect.mapError((error) => fail(error.message)));
    const decoded = Transfer.decode(json);

    if (Result.isFailure(decoded)) {
      return yield* fail(decoded.failure);
    }

    const literal = literalOf(decoded.success);

    if (literal === undefined) {
      return yield* fail(
        parsed.name + " is a list or an object, and SQL cells read scalars",
      );
    }

    session.binds(parsed.name);
    yield* driver
      .bind(parsed.name, "SELECT " + literal.sql + " AS " + quote(parsed.name))
      .pipe(Effect.mapError((error) => fail(error.message)));

    return {
      media: { mimetype: "text/plain", data: literal.preview },
      count: 1,
      literal,
    };
  });

  const analyze = Effect.fnUntraced(function* (doc: Document.State) {
    const graph = graphOf(doc);
    const kinds = new Map<string, Cell.Literal["type"]>();

    for (const [name, literal] of bindings.parameters) {
      kinds.set(name, literal.type);
    }
    for (const cell of doc.cells.values()) {
      const parsed = Cell.parseSqlCell(cell.code);

      if (parsed.kind === "parameter") {
        kinds.set(parsed.name, parsed.literal.type);
      }
    }
    // A stand-in of the parameter's kind keeps typed forms such as `DATE {since}`
    // valid. Neither `0` nor `''` parses in every position a value can take.
    const standIn = (name: string, width: number) =>
      (kinds.get(name) === "str" ? "''" : "0").padEnd(width);

    for (const cell of doc.cells.values()) {
      const parsed = Cell.parseSqlCell(cell.code),
        node = graph[cell.id];

      if (
        parsed.kind !== "sql" ||
        Analysis.catalogSource(relations.get(cell.id), parsed.text, catalog.engine)
      ) {
        continue;
      }

      if (node.diagnostics.some((d) => d.severity === "error")) {
        continue;
      }
      const sql = Cell.interpolate(parsed, standIn);
      const statements = Analysis.splitStatements(sql, catalog.engine);
      const local = new Set<string>();

      for (const stmt of statements) {
        const statement = Analysis.analyzeCell(stmt.sql, catalog.engine);
        const validate = statement.tempView?.sql ?? stmt.sql;

        const issue = yield* driver.validate(validate);

        if (statement.target) {
          local.add(statement.target.toLowerCase());
        }

        if (!issue) {
          continue;
        }

        // Analysis connections cannot see a query's runtime binding.
        const missing =
          issue.kind === "missing-table" &&
          ([...local].some((name) =>
            issue.message.toLowerCase().endsWith(": " + name),
          ) ||
            (node.parents ?? []).some((p) =>
              graph[p].defs.some((name) =>
                issue.message.toLowerCase().endsWith(": " + name.toLowerCase()),
              ),
            ));

        if (missing) {
          continue;
        }

        const offset =
          issue.offset === undefined
            ? undefined
            : parsed.offset(
                stmt.start + (statement.tempView?.offset ?? 0) + issue.offset,
              );

        graph[cell.id] = {
          ...graph[cell.id],
          diagnostics: [
            ...graph[cell.id].diagnostics,
            Analysis.diagnostic(cell.code, issue.message, issue.kind, offset),
          ],
        };
      }
    }

    return graph;
  });

  /** The cells a run evaluates, in order, once names nothing defines any more have left. */
  function plan(run: Backend.CellRun, graph: ReturnType<typeof graphOf>) {
    const idle = new Map<string, boolean>();
    /** Whether the run skips a cell because it or a cell it reads from is disabled. */
    const isIdle = (id: string): boolean => {
      const known = idle.get(id);

      if (known !== undefined) {
        return known;
      }
      idle.set(id, false);
      const found =
        cellById(run.document, id).config.disabled ||
        (graph[id].parents ?? []).some(isIdle);

      idle.set(id, found);
      return found;
    };

    return Graph.plan(
      run,
      { cells: graph, sources: new Map() },
      bindings,
      options.onCellChange ?? "autorun",
      // A cell that writes to the database runs when someone names it.
      (id) => {
        const cell = cellById(run.document, id);

        return (
          isIdle(id) ||
          Boolean(
            Analysis.catalogSource(
              relations.get(id),
              Cell.parseSqlCell(cell.code).text,
              catalog.engine,
            ),
          ) ||
          Graph.blocking(graph[id]) !== undefined ||
          !Analysis.analyzeCell(cell.code, catalog.engine).mutating
        );
      },
    ).cells;
  }

  /**
   * Drops the views no result stands behind: those of the cells a run is about to
   * evaluate, of a cell that failed or was rolled back, and of code the document gave up.
   *
   * An aborted transaction refuses to drop anything until it is rolled back, and refuses
   * every read as well. A name that now holds a table someone made refuses too. Such
   * names stay listed, and the next cell's turn tries again.
   */
  const discard = Effect.fnUntraced(function* (
    graph: ReturnType<typeof graphOf>,
    runId: Protocol.RunId,
  ) {
    for (const [name, owner] of bindings.views()) {
      if (
        bindings.has(owner) &&
        graph[owner]?.defs.some((n) => n === name || n === qualified([name]))
      ) {
        continue;
      }
      if (Result.isFailure(yield* Effect.result(driver.discard(name)))) {
        continue;
      }
      const bound = bindings.revision(name) !== null;
      bindings.drop(name);

      if (bound && current !== null) {
        yield* report(
          Backend.Event.VariableUnbound({ runtimeId: current, name, cause: { runId } }),
        );
      }
    }
  });

  const execute = Effect.fnUntraced(function* (
    run: Backend.CellRun,
    signal: AbortSignal,
  ): Effect.fn.Return<Runner.Outcome> {
    bindings.keep(run.document);
    const graph = graphOf(run.document);
    yield* discard(graph, run.runId);
    const cells = plan(run, graph);
    bindings.replace(new Set(cells.map((c) => c.id)));
    yield* discard(graph, run.runId);

    const executions = cells.map((c) => ({
      id: Ids.execution(),
      cellId: c.id,
      codeFingerprint: c.code_fingerprint,
    }));

    yield* report(Backend.Event.Planned({ runId: run.runId, executions }));

    const ended = new Map<string, Graph.Skip>();
    let failed = false;

    for (const [index, cell] of cells.entries()) {
      const executionId = executions[index].id;
      // A rollback brings names back that this run or an earlier one had dropped.
      yield* discard(graph, run.runId);

      const node = graph[cell.id];
      const skip = Graph.skip(cell, node, ended);

      // From this check to the report of the cell's skip or start nothing yields, so a
      // cancellation either comes first and the cell neither skips nor starts, or finds
      // that reported.
      if (signal.aborted) {
        return "cancelled";
      }

      if (skip !== undefined) {
        ended.set(cell.id, skip);
        yield* report(
          Backend.Event.Completed({
            executionId,
            dependsOn: bindings.inputs(node.refs),
            outcome: Graph.skipped(skip, cell.id, node.parents ?? []),
          }),
        );
        continue;
      }

      const blocked = Graph.blocking(node);

      if (blocked !== undefined) {
        yield* report(
          Backend.Event.Completed({
            executionId,
            dependsOn: bindings.inputs(node.refs),
            outcome: Graph.diagnosed(blocked),
          }),
        );
        ended.set(cell.id, { reason: "upstream-failed", cause: cell.id });
        failed = true;
        continue;
      }

      yield* report(Backend.Event.Started({ executionId }));

      const parsed = Cell.parseSqlCell(cell.code);

      const source = relations.get(cell.id);
      const relation = Analysis.catalogSource(source, parsed.text, catalog.engine);
      const binding = Analysis.bindingName(parsed, cell.name);
      const inputs = bindings.inputs(node.refs);
      // A query that reads no cell's relation still answers by the session's settings.
      const dependsOn =
        parsed.kind === "sql" && Object.values(inputs).every((read) => read === null)
          ? { ...inputs, ...bindings.inputs([Bindings.settings]) }
          : inputs;
      const info = Analysis.analyzeCell(cell.code, catalog.engine);
      const spool = options.spool;
      const session = sessionOf(cell.id);

      const executed = yield* abortable(
        signal,
        spool !== undefined && parsed.kind === "import"
          ? load(parsed, spool, session)
          : evaluate(driver, session, {
              parsed,
              binding,
              info,
              relation,
              diagnostics: node.diagnostics,
              readWrite: options.readWrite === true,
              parameters: bindings.parameters,
              revision: executionId,
            }),
      );

      const own = yield* account(!relation && info.mutating, run.runId, {
        cell,
        executionId,
      });

      if (executed === undefined) {
        yield* abandon(executionId);
        return "cancelled";
      }

      if (Result.isFailure(executed)) {
        const { message, statement, kind = "sql" } = executed.failure;
        yield* report(
          Backend.Event.OutputDisplayed({
            executionId,
            media: Render.sqlError(message, statement),
          }),
        );
        yield* report(
          Backend.Event.Completed({
            executionId,
            dependsOn,
            outcome: {
              kind: "failed",
              error: {
                ...Analysis.diagnostic(cell.code, message, kind),
                name: kind === "transfer" ? "TransferError" : "SQLError",
                traceback: null,
              },
            },
          }),
        );
        ended.set(cell.id, { reason: "upstream-failed", cause: cell.id });
        failed = true;
        continue;
      }

      const done = executed.success;
      const { count, literal } = done;

      yield* display(run.runId, executionId, done, {
        id: cell.id,
        fingerprint: cell.code_fingerprint,
      });

      if (done.table) {
        shownTables.set(cell.id, { executionId, output: done, aged: new Map() });
      } else {
        shownTables.delete(cell.id);
      }

      if (literal !== undefined && binding) {
        bindings.bindLiteral(binding, literal);
      }

      const type =
        literal !== undefined
          ? literal.type
          : (relation?.kind.toUpperCase() ??
            (["table", "view"].includes(info.statementKind)
              ? info.statementKind.toUpperCase()
              : "QUERY"));

      for (const name of node.defs) {
        bindings.bind(name, cell, executionId);
        yield* report(
          Backend.Event.VariableBound({
            executionId,
            name,
            type,
            preview:
              literal !== undefined
                ? Text.clip(literal.preview)
                : type +
                  " (" +
                  Render.grouped(count) +
                  (done.truncated === true ? "+" : "") +
                  " rows)",
          }),
        );
      }

      if (bindings.boundBy(Bindings.settings, executionId)) {
        delete dependsOn[Bindings.settings];
      }
      for (const name of own) {
        // The cell read these before it changed them, and no other name.
        if (Object.hasOwn(dependsOn, name)) {
          dependsOn[name] = bindings.revision(name);
        }
      }

      bindings.succeed(cell, dependsOn);
      yield* report(
        Backend.Event.Completed({
          executionId,
          dependsOn,
          outcome: { kind: "succeeded" },
        }),
      );
    }

    return failed ? "failed" : "succeeded";
  });

  const fingerprintOf = (run: Backend.CodeRun) =>
    Protocol.Schemas.CodeFingerprint.make(Cell.fingerprint(run.code, catalog.engine));

  const executeCode = Effect.fnUntraced(function* (
    run: Backend.CodeRun,
    signal: AbortSignal,
  ): Effect.fn.Return<Runner.Outcome> {
    const executionId = Ids.execution();
    yield* report(
      Backend.Event.Planned({
        runId: run.runId,
        executions: [
          {
            id: executionId,
            cellId: null,
            codeFingerprint: fingerprintOf(run),
          },
        ],
      }),
    );

    if (signal.aborted) {
      return "cancelled";
    }
    yield* report(Backend.Event.Started({ executionId }));

    const info = Analysis.analyzeCell(run.code, catalog.engine);
    const readWrite = options.readWrite === true;
    const result = yield* abortable(
      signal,
      evaluate(driver, sessionOf(), {
        parsed: {
          kind: "sql",
          text: run.code,
          output: true,
          name: null,
          placeholders: [],
          offset: (i) => i,
        },
        binding: null,
        info,
        relation: undefined,
        diagnostics:
          !readWrite && info.mutating
            ? [
                Analysis.diagnostic(
                  run.code,
                  "Persistent changes require a read-write workspace.",
                  "read-only",
                ),
              ]
            : info.diagnostics,
        readWrite,
        parameters: bindings.parameters,
        revision: executionId,
      }),
    );

    yield* account(info.mutating, run.runId);

    if (result === undefined) {
      yield* abandon(executionId);
      return "cancelled";
    }
    if (Result.isFailure(result)) {
      const { message, statement } = result.failure;
      yield* report(
        Backend.Event.Completed({
          executionId,
          dependsOn: {},
          outcome: {
            kind: "failed",
            error: {
              ...Analysis.diagnostic(statement, message, "sql"),
              name: "SQLError",
              traceback: null,
            },
          },
        }),
      );
      return "failed";
    }

    yield* display(run.runId, executionId, result.success);
    yield* report(
      Backend.Event.Completed({
        executionId,
        dependsOn: bindings.inputs(info.refs),
        outcome: { kind: "succeeded" },
      }),
    );
    return "succeeded";
  });

  /**
   * Says on a run that waits for a client's read inside the open transaction what it
   * waits for, with an execution that stands in until the run can plan its own. Answers
   * how to take it back.
   */
  const explainWait = Effect.fnUntraced(function* (
    runId: Protocol.RunId,
    planned: Omit<Backend.PlannedExecution, "id">,
    told: (executionId: Protocol.ExecutionId) => void,
  ) {
    if (driver.guests?.reading() !== true) {
      return;
    }
    const executionId = Ids.execution();
    told(executionId);
    yield* report(
      Backend.Event.Planned({ runId, executions: [{ id: executionId, ...planned }] }),
    );
    yield* report(Backend.Event.Started({ executionId }));
    yield* report(
      Backend.Event.ConsoleAppended({
        executionId,
        content: { kind: "text", stream: "stderr", text: waitingForRead },
      }),
    );
  }, Effect.uninterruptible);

  /** Hands a run to the runner, which holds the session until its work is done. */
  const accept = (
    runId: Protocol.RunId,
    planned: Omit<Backend.PlannedExecution, "id">,
    work: (signal: AbortSignal) => Effect.Effect<Runner.Outcome>,
  ) =>
    runner.accept(runId, (signal) =>
      Effect.gen(function* () {
        let stand: Protocol.ExecutionId | undefined;
        const waiting = yield* Effect.forkChild(
          Effect.sleep(1000).pipe(
            Effect.andThen(
              explainWait(runId, planned, (executionId) => {
                stand = executionId;
              }),
            ),
          ),
        );
        return yield* Effect.gen(function* () {
          holdsSession = true;
          yield* Fiber.interrupt(waiting);
          if (stand !== undefined) {
            yield* report(
              Backend.Event.Completed({
                executionId: stand,
                dependsOn: {},
                outcome: {
                  kind: "skipped",
                  reason: "superseded",
                  message: "The read ended, and the run goes on.",
                  related: [],
                },
              }),
            );
          }
          return yield* work(signal);
        }).pipe(
          Effect.ensuring(
            // A run can end before a cell accounts for what dropping its views left.
            Effect.suspend(() => {
              holdsSession = false;
              return publish(runId);
            }),
          ),
          permit.withPermits(1),
        );
      }),
    );

  // Closing waits for the active run and whoever else holds the session, but no longer
  // than two seconds, since a driver may never settle an interrupted statement.
  yield* Effect.addFinalizer(() =>
    interrupt.pipe(
      Effect.andThen(
        Scope.close(runs, Exit.void).pipe(
          Effect.andThen(permit.withPermits(1)(Effect.void)),
          Effect.forkDetach,
        ),
      ),
      Effect.flatMap((closing) =>
        Fiber.await(closing).pipe(Effect.interruptible, Effect.timeoutOption(2000)),
      ),
    ),
  );

  /** The SQL that selects the rows of a result from its source, or null once it is gone. */
  const queryOf = (
    executionId: Protocol.ExecutionId,
    revision: string,
    selection: Relations.ExportSelection,
  ) =>
    retained
      .read(
        executionId,
        revision,
        ({ relation, cell, source: held, generation: ran }) =>
          Effect.gen(function* () {
            if (held === undefined) {
              return yield* outdated("Mori knows no SQL source of this result.");
            }
            const { source, identity } = held;
            if (!live || ran !== generation) {
              return yield* outdated("This result belongs to a previous SQL session.");
            }
            const document = ctx.currentDocument?.() ?? ctx.document;
            if (
              source.kind === "select" &&
              source.binding !== undefined &&
              (!cell ||
                bindings.views().get(source.binding) !== cell.id ||
                !bindings.ran(cell.id, cell.fingerprint) ||
                document.cells.get(cell.id)?.code_fingerprint !== cell.fingerprint)
            ) {
              return yield* outdated("The source query binding has changed.");
            }
            const replay = yield* SelectionSource.liveSource(
              catalog.engine,
              source,
              driver,
            );
            if (replay === undefined || replay.identity !== identity) {
              return yield* outdated(
                "Mori could not verify the current SQL source for this result.",
              );
            }

            return selectionSql(catalog.engine, relation, selection, replay.from);
          }),
      )
      .pipe(permit.withPermits(1));

  const preview = driver.previewSqlDraft;
  /** Previews a draft with the parameters the document's cells declare now. */
  const previewDraft: Features.SqlEngine["Service"]["preview"] =
    preview === undefined
      ? undefined
      : (document, code) => {
          const declared = new Map<string, Cell.Literal>();
          for (const cell of document.cells.values()) {
            const parsed = Cell.parseSqlCell(cell.code);
            if (parsed.kind === "parameter" && !declared.has(parsed.name)) {
              declared.set(parsed.name, parsed.literal);
            }
          }
          return preview(code, declared);
        };
  const backend = {
    prepare: () => Effect.void,
    queryRelation: (executionId, revision, query) =>
      retained.read(executionId, revision, ({ relation }) =>
        Relations.admits(relation.columns.length, query)
          ? driver.queryRelation(relation, query)
          : Effect.fail(backendError("Column is outside the relation")),
      ),
    exportRelation: (executionId, revision, format, selection, destination) =>
      (format === "sql"
        ? Effect.flatMap(queryOf(executionId, revision, selection), (sql) =>
            sql === null
              ? Effect.succeed(null)
              : Effect.tryPromise({
                  try: (signal) => NodeFs.writeFile(destination, sql, { signal }),
                  catch: (cause) =>
                    backendError(
                      cause instanceof Error ? cause.message : String(cause),
                    ),
                }).pipe(Effect.as(true)),
          )
        : retained.read(executionId, revision, ({ relation }) =>
            Effect.as(driver.exportRelation(relation, selection, destination), true),
          )
      ).pipe(Effect.map((written) => written === true)),
    services: Context.make(Features.SqlEngine, {
      preview: previewDraft,
      catalog: describe,
      queryCatalog,
    }),
    readValue: (name, revision, accept) =>
      Effect.suspend(
        (): Effect.Effect<Value.ReadResult | null, Backend.BackendError> => {
          const held = bindings.revision(name);
          if (
            !live ||
            held?.execution_id !== revision.execution_id ||
            held.update !== revision.update
          ) {
            return Effect.succeed(null);
          }
          const literal = bindings.parameters.get(name);
          if (literal) {
            return Value.accepts(accept, "json")
              ? refusing(
                  Effect.try({
                    try: () => Value.json(valueOf(literal)),
                    catch: backendError,
                  }),
                )
              : Effect.succeed({ encoding: "json", mode: "sample" });
          }
          return Value.accepts(accept, "arrow")
            ? refusing(driver.readTable(name))
            : Effect.succeed({ encoding: "arrow", mode: "sample" });
        },
      ).pipe(permit.withPermits(1)),
    start: (id) =>
      Effect.suspend(() => {
        live = true;
        generation += 1;
        current = id;

        return report(
          Backend.Event.Running({ runtimeId: id, version: catalog.version }),
        );
      }),
    stop: (id) =>
      Effect.gen(function* () {
        live = false;
        generation += 1;
        yield* interrupt;
        yield* runner.whenIdle(permit.withPermits(1)(driver.reset)).pipe(
          Effect.matchEffect({
            onSuccess: () => {
              bindings.clear();

              return report(Backend.Event.Stopped({ runtimeId: id }));
            },
            onFailure: (e) => {
              bindings.clear();

              return report(Backend.Event.Exited({ runtimeId: id, reason: e.message }));
            },
          }),
        );
      }),
    runCells: (run) => {
      const cellId = run.cellIds[0] ?? null;
      const cell = cellId === null ? undefined : run.document.cells.get(cellId);
      const codeFingerprint =
        cell?.code_fingerprint ?? Protocol.Schemas.CodeFingerprint.make("");
      return accept(run.runId, { cellId, codeFingerprint }, (signal) =>
        execute(run, signal),
      );
    },
    execute: (run) =>
      accept(
        run.runId,
        { cellId: null, codeFingerprint: fingerprintOf(run) },
        (signal) => executeCode(run, signal),
      ),
    interrupt,
    cancel: (id) =>
      Effect.suspend(() => (runner.active()?.runId === id ? cancel : Effect.void)),
    forget: retained.forget,
    analyze,
    save,
  } satisfies Backend.Backend;

  return {
    backend,
    checkExternalChanges,
    copy: (path: string) => driver.copy(path).pipe(permit.withPermits(1)),
  };
});
