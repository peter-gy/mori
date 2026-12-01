/** Runs database sessions behind the core notebook event interface. @module */
import * as Backend from "@mori/core/Backend";
import * as Document from "@mori/core/Document";
import * as Ids from "@mori/core/Ids";
import * as Protocol from "@mori/core/Protocol";
import * as Value from "@mori/core/Value";
import * as Transfer from "@mori/core/Transfer";
import { Effect, Result, Scope, Semaphore } from "effect";
import * as Analysis from "../SqlAnalysis.ts";
import * as Cell from "../SqlCell.ts";
import * as Render from "../Render.ts";
import { qualified, quote } from "./lexer.ts";

import { attempt, evaluate, SqlFailure } from "./session.ts";
import type { Driver, Source, Options } from "./session.ts";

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
      catalog.engine === "sqlite" || relation.schema === "main"
        ? [relation.name]
        : [relation.schema, relation.name];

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

export const makeRuntime = Effect.fnUntraced(function* (
  driver: Driver,
  ctx: Backend.Context,
  relations: ReadonlyMap<string, Source>,
  options: Options,
  save: Backend.Backend["save"],
) {
  const scope = yield* Scope.Scope;
  // This child scope closes after the interrupt finalizer has settled native work.
  const runs = yield* Scope.fork(scope);
  const permit = yield* Semaphore.make(1);
  const watcher = yield* Semaphore.make(1);
  const revisions = new Map<string, Protocol.Revision>();
  const owners = new Map<string, string>();
  const parameters = new Map<string, Cell.Literal>();
  const views = new Map<string, string>();

  const results = new Map<
    string,
    { fingerprint: string; inputs: Record<string, Protocol.Revision | null> }
  >();

  const { catalog } = driver;
  let active: { id: Protocol.RunId; controller: AbortController } | undefined;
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

  const interrupt = Effect.sync(() => {
    if (active) {
      active.controller.abort();
      driver.interrupt();
    }
  });

  const update = Effect.fnUntraced(function* (
    name: string,
    exemptCell?: Protocol.CellId,
  ) {
    const revision = revisions.get(name);

    if (revision) {
      revisions.set(name, { ...revision, update: revision.update + 1 });
    }
    if (current !== null) {
      yield* report(
        Backend.Event.VariableUpdated({ runtimeId: current, name, exemptCell }),
      );
    }
  });

  const readChanges = Effect.fnUntraced(function* (exemptCell?: Protocol.CellId) {
    if (!driver.changes || !live) {
      return;
    }
    const sampled = generation;
    const changed = yield* attempt(driver.changes);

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

  if (driver.changes && (options.pollIntervalMs ?? 1000) > 0) {
    yield* Effect.sleep(options.pollIntervalMs ?? 1000).pipe(
      Effect.andThen(checkExternalChanges().pipe(Effect.catch(() => Effect.void))),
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

  /** Binds an import's staged scalar as a parameter view of the literal's type. */
  const load = Effect.fnUntraced(function* (
    parsed: Extract<Cell.ParsedCell, { kind: "import" }>,
    spool: Transfer.Spool,
    signal: AbortSignal,
  ) {
    const fail = (message: string) =>
      new SqlFailure({ message, statement: parsed.text, kind: "transfer" });

    if (parsed.handle === null) {
      return yield* fail("mori has not transferred " + parsed.name + " to sql");
    }

    if (parsed.handle.endsWith(".arrow") && spool.loadTable) {
      const rel = yield* spool
        .loadTable({ notebookId: ctx.notebookId, handle: parsed.handle })
        .pipe(Effect.mapError((error) => fail(error.message)));
      const bind = driver.materialize ?? driver.bind;
      yield* attempt(() => bind(parsed.name, rel.sql, signal)).pipe(
        Effect.mapError((error) => fail(error.message)),
      );
      return {
        media: { mimetype: "text/plain", data: rel.count + " rows" },
        count: rel.count,
        views: [parsed.name],
        literal: undefined,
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

    yield* attempt(() =>
      driver.bind(
        parsed.name,
        "SELECT " + literal.sql + " AS " + quote(parsed.name),
        signal,
      ),
    ).pipe(Effect.mapError((error) => fail(error.message)));

    return {
      media: { mimetype: "text/plain", data: literal.preview },
      count: 1,
      views: [parsed.name],
      literal,
    };
  });

  /** Captures the scalar a parameter holds, under the JSON contract. */
  const capture = Effect.fnUntraced(function* (
    parsed: Extract<Cell.ParsedCell, { kind: "export" }>,
    spool: Transfer.Spool,
    signal: AbortSignal,
  ) {
    const fail = (message: string) =>
      new SqlFailure({ message, statement: parsed.text, kind: "transfer" });
    const name = parsed.exported;
    const literal = parameters.get(name);

    if (literal === undefined) {
      if (driver.readTable && spool.captureTable && revisions.has(name)) {
        const read = driver.readTable;
        const table = yield* attempt(() => read(name, signal)).pipe(
          Effect.mapError((error) => fail(error.message)),
        );
        const media = yield* spool
          .captureTable({ notebookId: ctx.notebookId, name, chunks: table.chunks })
          .pipe(Effect.mapError((error) => fail(error.message)));
        return { media, count: 0, views: [], literal: undefined };
      }
      return yield* fail(
        views.has(name)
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

    return { media, count: 0, views: [], literal: undefined };
  });

  const analyze = Effect.fnUntraced(function* (doc: Document.State) {
    const graph = graphOf(doc);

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
      const sql = Cell.interpolate(parsed, (_, width) => "0".padEnd(width));
      const statements = Analysis.splitStatements(sql, catalog.engine);
      const local = new Set<string>();

      for (const stmt of statements) {
        const statement = Analysis.analyzeCell(stmt.sql, catalog.engine);
        const validate = statement.tempView?.sql ?? stmt.sql;

        const issue = yield* attempt(() => driver.validate(validate)).pipe(
          Effect.uninterruptible,
        );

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

    const memo = new Map<string, boolean>();

    function current(id: string): boolean {
      const known = memo.get(id);

      if (known !== undefined) {
        return known;
      }
      memo.set(id, false);

      const cell = cellById(run.document, id),
        last = results.get(id);

      const valid =
        !graph[id].diagnostics.some((d) => d.severity === "error") &&
        last?.fingerprint === cell.code_fingerprint &&
        Object.entries(last.inputs).every(([name, read]) => {
          const now = revisions.get(name);

          return (
            now?.execution_id === read?.execution_id && now?.update === read?.update
          );
        }) &&
        (graph[id].parents ?? []).every(current);

      memo.set(id, valid);

      return valid;
    }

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
    for (const [name, owner] of views) {
      if (
        !plannedCells.has(owner) &&
        graph[owner]?.defs.some((n) => n === name || n === qualified([name]))
      ) {
        continue;
      }
      yield* attempt(() => driver.discard(name));
      parameters.delete(name);
      views.delete(name);
      owners.delete(name);
      revisions.delete(name);

      if (!plannedCells.has(owner) && current !== null) {
        yield* report(Backend.Event.VariableUnbound({ runtimeId: current, name }));
      }
    }
  });

  const execute = Effect.fnUntraced(function* (
    run: Backend.CellRun,
    signal: AbortSignal,
    { graph, cells }: ReturnType<typeof plan>,
  ) {
    const plannedCells = new Set<string>(cells.map((c) => c.id));
    const discarded = yield* discard(graph, plannedCells).pipe(Effect.result);

    if (discarded._tag === "Failure") {
      return yield* report(
        Backend.Event.RunDone({
          runId: run.runId,
          outcome: "failed",
          message: discarded.failure.message,
        }),
      );
    }

    for (const cell of cells) {
      results.delete(cell.id);
    }

    const executions = cells.map((c) => ({
      id: Ids.execution(),
      cellId: c.id,
      codeFingerprint: c.code_fingerprint,
    }));

    yield* report(Backend.Event.Planned({ runId: run.runId, executions }));

    for (const [name, owner] of owners) {
      if (plannedCells.has(owner)) {
        revisions.delete(name);
        owners.delete(name);
      }
    }

    const skipped = new Set<string>();
    let outcome: "succeeded" | "failed" | "cancelled" = "succeeded";

    for (const [index, cell] of cells.entries()) {
      const executionId = executions[index].id;

      const blocked = (graph[cell.id].parents ?? []).filter(
        (p) => skipped.has(p) || run.document.cells.get(p)?.config.disabled,
      );

      // Checking for a cancellation and reporting the cell's skip or start are one
      // synchronous step, so a cancellation either comes first and the cell neither
      // skips nor starts, or finds that reported.
      const decided = yield* Effect.sync(() => {
        if (signal.aborted) {
          return "cancelled" as const;
        }

        if (cell.config.disabled || blocked.length) {
          skipped.add(cell.id);
          Effect.runSync(
            report(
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
            ),
          );

          return "skipped" as const;
        }

        Effect.runSync(report(Backend.Event.Started({ executionId })));

        return "started" as const;
      });

      if (decided === "cancelled") {
        outcome = "cancelled";
        break;
      }

      if (decided === "skipped") {
        continue;
      }

      const parsed = Cell.parseSqlCell(cell.code),
        node = graph[cell.id];

      const source = relations.get(cell.id);
      const relation = Analysis.catalogSource(source, parsed.text, catalog.engine);
      const binding = Analysis.bindingName(parsed, cell.name);

      const dependsOn = Object.fromEntries(
        node.refs.map((n) => [n, revisions.get(n) ?? null]),
      );

      const info = Analysis.analyzeCell(cell.code, catalog.engine);

      const spool = options.spool;
      const diagnosed = node.diagnostics.some((d) => d.severity === "error");

      const executed =
        spool !== undefined && !diagnosed && parsed.kind === "import"
          ? yield* Effect.result(load(parsed, spool, signal))
          : spool !== undefined && !diagnosed && parsed.kind === "export"
            ? yield* Effect.result(capture(parsed, spool, signal))
            : yield* evaluate(driver, {
                parsed,
                binding,
                info,
                relation,
                diagnostics: node.diagnostics,
                readWrite: options.readWrite === true,
                parameters,
                signal,
              }).pipe(
                Effect.map((done) => ({
                  ...done,
                  literal: parsed.kind === "parameter" ? parsed.literal : undefined,
                })),
                Effect.result,
              );

      if (signal.aborted) {
        outcome = "cancelled";
        break;
      }

      if (executed._tag === "Failure") {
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
        outcome = "failed";
        skipped.add(cell.id);
        continue;
      }

      const { media, count, literal } = executed.success;

      for (const name of executed.success.views) {
        views.set(name, cell.id);
      }
      yield* report(Backend.Event.OutputDisplayed({ executionId, media }));

      if (literal !== undefined && binding) {
        parameters.set(binding, literal);
      }

      const type =
        literal !== undefined
          ? literal.type
          : (relation?.kind.toUpperCase() ??
            (["table", "view"].includes(info.statementKind)
              ? info.statementKind.toUpperCase()
              : "QUERY"));

      for (const name of node.defs) {
        owners.set(name, cell.id);
        revisions.set(name, { execution_id: executionId, update: 0 });
        yield* report(
          Backend.Event.VariableBound({
            executionId,
            name,
            type,
            preview:
              literal !== undefined
                ? Render.previewValue(literal.preview)
                : type +
                  " (" +
                  count.toLocaleString("en-US") +
                  ("truncated" in executed.success &&
                  executed.success.truncated === true
                    ? "+"
                    : "") +
                  " rows)",
          }),
        );
      }

      if (!relation && info.mutating) {
        if (driver.changes) {
          yield* refresh(cell.id).pipe(Effect.catch(() => Effect.void));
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

        for (const name of node.refs) {
          dependsOn[name] = revisions.get(name) ?? null;
        }
      }

      results.set(cell.id, { fingerprint: cell.code_fingerprint, inputs: dependsOn });
      yield* report(
        Backend.Event.Completed({
          executionId,
          dependsOn,
          outcome: { kind: "succeeded" },
        }),
      );
    }

    yield* report(Backend.Event.RunDone({ runId: run.runId, outcome }));
  });

  const runCells = Effect.fnUntraced(function* (run: Backend.CellRun) {
    const controller = new AbortController();
    active = { id: run.runId, controller };
    yield* execute(run, controller.signal, plan(run)).pipe(
      permit.withPermits(1),
      Effect.ensuring(
        Effect.sync(() => {
          if (active?.id === run.runId) {
            active = undefined;
          }
        }),
      ),
      Effect.forkIn(runs),
    );
  });

  yield* Effect.addFinalizer(() =>
    interrupt.pipe(
      Effect.andThen(
        permit
          .withPermits(1)(Effect.void)
          .pipe(Effect.interruptible, Effect.timeoutOption(2000)),
      ),
    ),
  );

  const backend: Backend.Backend = {
    prepare: () => Effect.void,
    readValue: (name, revision, accept) =>
      permit.withPermits(1)(
        attempt(async () => {
          const current = revisions.get(name);
          if (
            !live ||
            current?.execution_id !== revision.execution_id ||
            current.update !== revision.update
          ) {
            return null;
          }
          const literal = parameters.get(name);
          if (literal) {
            return Value.accepts(accept, "json")
              ? Value.json(valueOf(literal))
              : { encoding: "json" as const, mode: "sample" as const };
          }
          if (!driver.readTable) {
            return null;
          }
          return Value.accepts(accept, "arrow")
            ? driver.readTable(name)
            : { encoding: "arrow" as const, mode: "sample" as const };
        }),
      ),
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
        yield* permit
          .withPermits(1)(attempt(driver.reset))
          .pipe(
            Effect.matchEffect({
              onSuccess: () => {
                results.clear();
                views.clear();
                parameters.clear();
                owners.clear();
                revisions.clear();

                return report(Backend.Event.Stopped({ runtimeId: id }));
              },
              onFailure: (e) =>
                report(Backend.Event.Exited({ runtimeId: id, reason: e.message })),
            }),
          );
      }),
    runCells,
    interrupt,
    cancel: (id) => Effect.suspend(() => (active?.id === id ? interrupt : Effect.void)),
    replyInput: (inputId) =>
      Effect.fail(
        new Protocol.Problems.NotFoundProblem({ detail: `No input ${inputId}` }),
      ),
    forget: () => Effect.void,
    analyze,
    save,
  };

  return {
    backend,
    checkExternalChanges,
    copy: (path: string) => permit.withPermits(1)(attempt(() => driver.copy(path))),
  };
});
