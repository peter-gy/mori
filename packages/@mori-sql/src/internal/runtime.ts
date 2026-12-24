/** Runs database sessions behind the core notebook event interface. @module */
import * as Backend from "@mori/core/Backend";
import * as Features from "../Features.ts";
import * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import * as Runner from "@mori/core/Runner";
import * as Value from "@mori/core/Value";
import * as Transfer from "@mori/core/Transfer";
import * as Relations from "@mori/protocol/Relations";
import type * as Sql from "@mori/protocol/Sql";
import * as SelectionSource from "./selectionSource.ts";
import { selectionSql } from "./relationQuery.ts";
import { Cause, Context, Effect, Exit, Fiber, Result, Scope, Semaphore } from "effect";
import * as Analysis from "../SqlAnalysis.ts";
import * as Cell from "../SqlCell.ts";
import * as Text from "@mori/relations/Text";
import * as Render from "../Render.ts";
import { qualified, quote } from "@mori/sql-language/Lexer";

import * as Bindings from "./bindings.ts";
import * as Catalog from "./catalog.ts";
import { backendError } from "./driver.ts";
import type { Driver } from "./driver.ts";
import * as Retained from "./retained.ts";
import { evaluate, SqlFailure } from "./session.ts";
import type { Evaluated, Source, Options } from "./session.ts";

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
      return Number.isInteger(value)
        ? { type: "int", preview: String(value), sql: String(value) }
        : { type: "float", preview: String(value), sql: String(value) };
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
function valueOf(literal: Cell.Literal): string | number | boolean | null {
  switch (literal.type) {
    case "NoneType":
      return null;
    case "bool":
      return literal.preview === "True";
    case "str":
      return literal.preview;
    case "int":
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

  const ordered = Analysis.executionOrder(
    graph,
    cells.map((c) => c.id),
  );

  return {
    cells: ordered.map((id) => Document.cellInput(cellById(doc, id))),
    relations,
  };
}

const snapshot = (reason: string): Sql.SelectionQuery => ({ kind: "snapshot", reason });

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
  const bindings = Bindings.make();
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

  yield* driver.watchSession((lost) => {
    const runtimeId = current;
    if (!live || runtimeId === null) {
      return;
    }
    for (const name of bindings.lose(lost)) {
      Effect.runSync(report(Backend.Event.VariableUnbound({ runtimeId, name })));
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
      return report(Backend.Event.OutputDisplayed({ executionId, media, relation }));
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

  const update = Effect.fnUntraced(function* (
    name: string,
    exemptCell?: Protocol.CellId,
  ) {
    bindings.update(name);
    if (current !== null) {
      yield* report(
        Backend.Event.VariableUpdated({ runtimeId: current, name, exemptCell }),
      );
    }
  });

  const readChanges = Effect.fnUntraced(function* (exemptCell?: Protocol.CellId) {
    if (!driver.external || !live) {
      return;
    }
    const sampled = generation;
    const changed = yield* driver.external.changes;

    for (const source of relations.values()) {
      if (changed.includes(source.name)) {
        for (const name of new Set([
          source.binding,
          qualified([source.name]),
          qualified([source.schema, source.name]),
        ])) {
          if (generation !== sampled) {
            return;
          }
          yield* update(name, exemptCell);
        }
      }
    }
  });

  const refresh = (cell?: Protocol.CellId) => watcher.withPermits(1)(readChanges(cell));
  const checkExternalChanges = () => refresh();
  let unread = false;
  /**
   * Looks for what another program changed. A look that fails leaves results current that
   * may not be, so it is logged, once until a look succeeds again.
   */
  const look = (cell?: Protocol.CellId) =>
    refresh(cell).pipe(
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
      Effect.andThen(look()),
      Effect.forever,
      Effect.forkIn(scope),
    );
  }

  /**
   * The document's graph, with import and export cells failing when the host has no
   * spool for them.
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
      const kind = Cell.parseSqlCell(cell.code).kind;

      if (kind === "import" || kind === "export") {
        graph[cell.id] = {
          ...graph[cell.id],
          diagnostics: [
            ...graph[cell.id].diagnostics,
            Analysis.diagnostic(
              cell.code,
              "This host has no spool, so mori.load and mori.export cannot run here",
              "spool-unavailable",
            ),
          ],
        };
      }
    }

    return graph;
  };

  /** Whether the session holds an open transaction, failing as `fail` says when unknown. */
  const inTransaction = (fail: (message: string) => SqlFailure) =>
    Effect.mapError(driver.transaction, (error) => fail(error.message));

  /** Binds an import's staged scalar as a parameter view of the literal's type. */
  const load = Effect.fnUntraced(function* (
    parsed: Extract<Cell.ParsedCell, { kind: "import" }>,
    spool: Transfer.Spool,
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
      yield* driver
        .materialize(parsed.name, rel.sql)
        .pipe(Effect.mapError((error) => fail(error.message)));
      return {
        media: { mimetype: "text/plain", data: rel.count + " rows" },
        count: rel.count,
        views: [parsed.name],
        open: yield* inTransaction(fail),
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

    yield* driver
      .bind(parsed.name, "SELECT " + literal.sql + " AS " + quote(parsed.name))
      .pipe(Effect.mapError((error) => fail(error.message)));

    return {
      media: { mimetype: "text/plain", data: literal.preview },
      count: 1,
      views: [parsed.name],
      open: yield* inTransaction(fail),
      literal,
    };
  });

  /** Captures the scalar a parameter holds, under the JSON contract. */
  const capture = Effect.fnUntraced(function* (
    parsed: Extract<Cell.ParsedCell, { kind: "export" }>,
    spool: Transfer.Spool,
  ): Effect.fn.Return<Evaluated, SqlFailure> {
    const fail = (message: string) =>
      new SqlFailure({ message, statement: parsed.text, kind: "transfer" });
    const name = parsed.exported;
    const literal = bindings.parameters.get(name);

    if (literal === undefined) {
      if (spool.captureTable && bindings.revision(name) !== null) {
        const table = yield* driver
          .readTable(name)
          .pipe(Effect.mapError((error) => fail(error.message)));
        const media = yield* spool
          .captureTable({ notebookId: ctx.notebookId, name, chunks: table.chunks })
          .pipe(Effect.mapError((error) => fail(error.message)));
        return { media, count: 0, views: [], open: yield* inTransaction(fail) };
      }
      return yield* fail(
        bindings.views.has(name)
          ? name + " is a relation, and only scalar parameters cross engines"
          : name + " is not bound in sql",
      );
    }

    const json = Transfer.encode(valueOf(literal), spool.limit);

    if (Result.isFailure(json)) {
      return yield* fail(json.failure);
    }

    const media = yield* spool
      .capture({ notebookId: ctx.notebookId, name, json: json.success })
      .pipe(Effect.mapError((error) => fail(error.message)));

    return { media, count: 0, views: [], open: yield* inTransaction(fail) };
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

  function plan(run: Backend.CellRun) {
    const graph = graphOf(run.document);

    const current = bindings.currency(
      graph,
      (id) => cellById(run.document, id).code_fingerprint,
    );

    const cells = Analysis.executionOrder(
      graph,
      run.cellIds,
      (id) => {
        if (current(id)) {
          return false;
        }
        const cell = cellById(run.document, id);

        return (
          Boolean(
            Analysis.catalogSource(
              relations.get(id),
              Cell.parseSqlCell(cell.code).text,
              catalog.engine,
            ),
          ) ||
          graph[id].diagnostics.some((d) => d.kind === "multiple-definitions") ||
          !Analysis.analyzeCell(cell.code, catalog.engine).mutating
        );
      },
      options.onCellChange !== "lazy",
    ).map((id) => cellById(run.document, id));

    return { graph, cells };
  }

  const discard = Effect.fnUntraced(function* (
    graph: ReturnType<typeof plan>["graph"],
    plannedCells: Set<string>,
  ) {
    for (const [name, owner] of bindings.views) {
      if (
        !plannedCells.has(owner) &&
        graph[owner]?.defs.some((n) => n === name || n === qualified([name]))
      ) {
        continue;
      }
      yield* driver.discard(name);
      bindings.drop(name);

      if (!plannedCells.has(owner) && current !== null) {
        yield* report(Backend.Event.VariableUnbound({ runtimeId: current, name }));
      }
    }
  });

  const execute = Effect.fnUntraced(function* (
    run: Backend.CellRun,
    signal: AbortSignal,
  ): Effect.fn.Return<Runner.Outcome> {
    bindings.keep(run.document);
    const { graph, cells } = plan(run);
    const plannedCells = new Set<string>(cells.map((c) => c.id));
    // Without its old names gone, the session would answer the run with stale values.
    yield* Effect.orDie(discard(graph, plannedCells));

    const executions = cells.map((c) => ({
      id: Ids.execution(),
      cellId: c.id,
      codeFingerprint: c.code_fingerprint,
    }));

    yield* report(Backend.Event.Planned({ runId: run.runId, executions }));
    bindings.replace(plannedCells);

    const skipped = new Set<string>();
    let failed = false;

    for (const [index, cell] of cells.entries()) {
      const executionId = executions[index].id;

      const blocked = (graph[cell.id].parents ?? []).filter(
        (p) => skipped.has(p) || run.document.cells.get(p)?.config.disabled,
      );

      // From this check to the report of the cell's skip or start nothing yields, so a
      // cancellation either comes first and the cell neither skips nor starts, or finds
      // that reported.
      if (signal.aborted) {
        return "cancelled";
      }

      if (cell.config.disabled || blocked.length > 0) {
        skipped.add(cell.id);
        yield* report(
          Backend.Event.Completed({
            executionId,
            dependsOn: {},
            outcome: {
              kind: "skipped",
              reason: cell.config.disabled ? "disabled" : "ancestor",
              message: cell.config.disabled
                ? "Cell disabled"
                : "An upstream cell did not complete.",
              related: blocked.map((id) => ({
                cell_id: id,
                range: null,
                message: "Upstream cell",
              })),
            },
          }),
        );
        continue;
      }

      yield* report(Backend.Event.Started({ executionId }));

      const parsed = Cell.parseSqlCell(cell.code),
        node = graph[cell.id];

      const source = relations.get(cell.id);
      const relation = Analysis.catalogSource(source, parsed.text, catalog.engine);
      const binding = Analysis.bindingName(parsed, cell.name);
      const dependsOn = bindings.inputs(node.refs);
      const info = Analysis.analyzeCell(cell.code, catalog.engine);
      const spool = options.spool;
      const diagnosed = node.diagnostics.some((d) => d.severity === "error");

      const executed = yield* abortable(
        signal,
        spool !== undefined && !diagnosed && parsed.kind === "import"
          ? load(parsed, spool)
          : spool !== undefined && !diagnosed && parsed.kind === "export"
            ? capture(parsed, spool)
            : evaluate(driver, {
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

      if (executed === undefined) {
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
        skipped.add(cell.id);
        failed = true;
        continue;
      }

      const done = executed.success;
      const { count, literal } = done;

      for (const name of done.views) {
        bindings.bindView(name, cell.id);
      }
      if (parsed.kind !== "markdown") {
        bindings.transaction(done.open, cell.id);
      }
      yield* display(run.runId, executionId, done, {
        id: cell.id,
        fingerprint: cell.code_fingerprint,
      });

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
                  count.toLocaleString("en-US") +
                  (done.truncated === true ? "+" : "") +
                  " rows)",
          }),
        );
      }

      if (!relation && info.mutating) {
        if (driver.external) {
          yield* look(cell.id);
        } else {
          for (const parent of node.parents ?? []) {
            const source = relations.get(parent);
            const names = graph[parent].defs;

            const targets = new Set(
              [...names, ...(source ? [qualified([source.name])] : [])].map((n) =>
                n.toLowerCase(),
              ),
            );

            if (info.writes.some((name) => targets.has(name.toLowerCase()))) {
              for (const name of names) {
                yield* update(name, cell.id);
              }
            }
          }
        }

        Object.assign(dependsOn, bindings.inputs(node.refs));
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
            codeFingerprint: Protocol.Schemas.CodeFingerprint.make(
              Cell.fingerprint(run.code, catalog.engine),
            ),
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
      evaluate(driver, {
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

    if (result === undefined) {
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

    bindings.transaction(result.success.open, null);
    yield* display(run.runId, executionId, result.success);
    if (info.mutating) {
      if (driver.external) {
        yield* look();
      } else {
        for (const name of bindings.names()) {
          if (
            info.writes.some((target) => target.toLowerCase() === name.toLowerCase())
          ) {
            yield* update(name);
          }
        }
      }
    }
    yield* report(
      Backend.Event.Completed({
        executionId,
        dependsOn: bindings.inputs(info.refs),
        outcome: { kind: "succeeded" },
      }),
    );
    return "succeeded";
  });

  /** Hands a run to the runner, which holds the session until its work is done. */
  const accept = (
    runId: Protocol.RunId,
    work: (signal: AbortSignal) => Effect.Effect<Runner.Outcome>,
  ) =>
    runner.accept(runId, (signal) =>
      Effect.suspend(() => {
        holdsSession = true;
        return work(signal);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            holdsSession = false;
          }),
        ),
        permit.withPermits(1),
      ),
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

  const selection = (
    document: Document.State,
    executionId: Protocol.ExecutionId,
    revision: string,
    request: Relations.ExportSelection,
  ) =>
    retained
      .read(executionId, revision, (result) =>
        Effect.gen(function* () {
          const { relation, cell, source: held } = result;
          if (!held) {
            return snapshot(
              "Mori could not verify a reusable SQL source for this result.",
            );
          }
          const { source, identity } = held;
          if (!live || result.generation !== generation) {
            return snapshot("This result belongs to a previous SQL session.");
          }
          const labels = relation.columns.map(({ name }) => name.toLowerCase());
          if (labels.includes("") || new Set(labels).size !== labels.length) {
            return snapshot("This result has empty or duplicate column names.");
          }
          if (
            source.kind === "select" &&
            source.binding !== undefined &&
            (!cell ||
              bindings.views.get(source.binding) !== cell.id ||
              !bindings.ran(cell.id, cell.fingerprint) ||
              document.cells.get(cell.id)?.code_fingerprint !== cell.fingerprint)
          ) {
            return snapshot("The source query binding has changed.");
          }
          const replay = yield* SelectionSource.liveSource(
            catalog.engine,
            source,
            driver,
          );
          if (replay === undefined || replay.identity !== identity) {
            return snapshot(
              "Mori could not verify the current SQL source for this result.",
            );
          }
          const sql = selectionSql(catalog.engine, relation, request, replay.from);

          return { kind: "sql", sql, code: sql } satisfies Sql.SelectionQuery;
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
    exportRelation: (executionId, revision, selection, destination) =>
      retained
        .read(executionId, revision, ({ relation }) =>
          Effect.as(driver.exportRelation(relation, selection, destination), true),
        )
        .pipe(Effect.map((written) => written === true)),
    services: Context.make(Features.SqlEngine, {
      selection,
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
              ? Effect.try({
                  try: () => Value.json(valueOf(literal)),
                  catch: backendError,
                })
              : Effect.succeed({ encoding: "json", mode: "sample" });
          }
          return Value.accepts(accept, "arrow")
            ? driver.readTable(name)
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
            onFailure: (e) =>
              report(Backend.Event.Exited({ runtimeId: id, reason: e.message })),
          }),
        );
      }),
    runCells: (run) => accept(run.runId, (signal) => execute(run, signal)),
    execute: (run) => accept(run.runId, (signal) => executeCode(run, signal)),
    interrupt,
    cancel: (id) =>
      Effect.suspend(() => (runner.active()?.runId === id ? cancel : Effect.void)),
    replyInput: (inputId) =>
      Effect.fail(
        new Protocol.Problems.NotFoundProblem({ detail: `No input ${inputId}` }),
      ),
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
