/** Evaluates a cell and its SQL bindings inside a native database session. @module */
import * as Backend from "@mori/core/Backend";
import type * as Protocol from "@mori/core/Protocol";
import type { Capture } from "@mori/core/Value";
import type * as Transfer from "@mori/core/Transfer";
import type * as Relations from "@mori/protocol/Relations";
import type * as Features from "../Features.ts";
import * as Selection from "./selectionSource.ts";
import type { Definition } from "./selectionSource.ts";
import { Data, Effect } from "effect";
import * as Analysis from "../SqlAnalysis.ts";
import * as Cell from "../SqlCell.ts";
import * as Render from "../Render.ts";
import { quote, keyword } from "@mori/sql-language/Lexer";

/** The first keywords of statements that open, end, or nest transactions. */
const controls = new Set([
  "BEGIN",
  "START",
  "COMMIT",
  "END",
  "ROLLBACK",
  "ABORT",
  "SAVEPOINT",
  "RELEASE",
]);

export const backendError = (cause: unknown) =>
  new Backend.BackendError({
    message: cause instanceof Error ? cause.message : String(cause),
  });

export const attempt = <A>(work: () => Promise<A>) =>
  Effect.tryPromise({ try: work, catch: backendError });

/** One notebook's execution connection and independent catalog analysis connection.
 * Bindings live until discard or reset. A driver interrupts active execution on request.
 */
export interface Driver {
  catalog: Render.Catalog;
  inspect: () => Promise<{
    relations: ReadonlyArray<Render.CatalogRelation>;
    schemas: ReadonlyArray<string>;
  }>;
  /** Reads temporary relation metadata while holding the execution connection's permit. */
  inspectTemporary: () => Promise<ReadonlyArray<Render.CatalogRelation>>;
  selectionSources?: (signal: AbortSignal) => Promise<ReadonlyArray<Definition>>;
  stableFunctions?: NonNullable<Selection.Catalog["stableFunctions"]>;
  readTable?: (name: string, signal?: AbortSignal) => Promise<Capture>;
  /**
   * Whether the execution connection holds an open transaction, as the engine reports
   * it, including one a failed statement left aborted.
   */
  transaction: () => Promise<boolean>;
  /** Executes one statement and retains its rows when a revision is supplied. */
  execute: (
    sql: string,
    signal: AbortSignal,
    revision?: string,
  ) => Promise<Render.Result>;
  queryCatalog?: (
    relation: Render.CatalogRelation,
    query: Relations.Query,
    signal: AbortSignal,
  ) => Promise<Relations.Result>;
  /** Evaluates a draft, reading each `{name}` it holds from `parameters`. */
  previewSqlDraft?: (
    code: string,
    parameters: ReadonlyMap<string, Cell.Literal>,
  ) => ReturnType<NonNullable<Features.SqlEngine["Service"]["preview"]>>;
  queryRelation?: (
    relation: Relations.Descriptor,
    query: Relations.Query,
    signal: AbortSignal,
  ) => Promise<Relations.Result>;
  exportRelation?: (
    relation: Relations.Descriptor,
    selection: Relations.ExportSelection,
    destination: string,
    signal: AbortSignal,
  ) => Promise<void>;
  releaseRelation?: (revision: string) => Promise<void>;
  /** Creates or replaces a session view over the supplied query. */
  bind: (name: string, sql: string, signal: AbortSignal) => Promise<void>;
  /** Materializes the rows of a staged relation in the execution connection. */
  materialize?: (name: string, sql: string, signal: AbortSignal) => Promise<void>;
  /** Drops a session binding while preserving physical catalog relations. */
  discard: (name: string) => Promise<void>;
  interrupt: () => void;
  reset: () => Promise<void>;
  validate: (
    sql: string,
  ) => Promise<{ message: string; offset?: number; kind: string } | undefined>;
  /** Captures a change-detection baseline when a table is first evaluated. */
  observe?: (table: string) => Promise<void>;
  /** Returns table names invalidated since the previous successful check. */
  changes?: () => Promise<Array<string>>;
  copy: (target: string) => Promise<void>;
}

export interface Options {
  /** Permit persistent changes in file-backed databases. Defaults to false. */
  readWrite?: boolean | undefined;
  /** Presentation of generated SQL cells. Defaults to mo-sql. */
  cellFormat?: Cell.CellFormat | undefined;
  /** Milliseconds between SQLite data-version checks. Defaults to 1000. Set to zero to check through checkExternalChanges() on demand. */
  pollIntervalMs?: number | undefined;
  /**
   * Whether running a cell runs the cells that read from it. Defaults to `autorun`.
   *
   * With `lazy`, a run evaluates the requested cells and the stale parents they need,
   * and leaves the readers' results outdated.
   */
  onCellChange?: "autorun" | "lazy" | undefined;
  /**
   * Where import and export cells reach values another engine owns, as a composite
   * host provides. Without it, those cells fail with `spool-unavailable`.
   */
  spool?: Transfer.Spool | undefined;
}

export type Source = Analysis.Relation & Render.CatalogRelation;

/** A cell that failed, with the statement that failed and the diagnostic kind it reports. */
export class SqlFailure extends Data.TaggedError("SqlFailure")<{
  message: string;
  statement: string;
  kind?: string;
}> {}

/** Retains the failing statement when a cell contains several SQL commands. */
export function evaluate(
  driver: Driver,
  options: {
    parsed: Cell.ParsedCell;
    binding: string | null;
    info: ReturnType<typeof Analysis.analyzeCell>;
    relation: Source | undefined;
    diagnostics: Protocol.CellAnalysis["diagnostics"];
    parameters: ReadonlyMap<string, Cell.Literal>;
    readWrite: boolean;
    signal: AbortSignal;
    revision: string;
  },
) {
  const {
    parsed,
    binding,
    info,
    relation,
    diagnostics,
    parameters,
    readWrite,
    signal,
    revision,
  } = options;

  let statement = parsed.text;
  const views = new Set<string>();

  return Effect.tryPromise({
    try: async () => {
      const error = diagnostics.find((d) => d.severity === "error");

      if (error) {
        throw new Error(error.message);
      }
      const start = performance.now();

      if (parsed.kind === "import" || parsed.kind === "export") {
        throw new Error("Import and export cells run through the host's spool");
      }

      if (parsed.kind === "markdown") {
        return {
          media: Render.markdownCell(parsed.text),
          count: 0,
          views: [],
        };
      }

      if (parsed.kind === "parameter") {
        if (binding) {
          await driver.bind(
            binding,
            "SELECT " + parsed.literal.sql + " AS " + quote(binding),
            signal,
          );
        }

        return {
          media: { mimetype: "text/plain", data: parsed.literal.preview },
          count: 1,
          views: binding ? [binding] : [],
        };
      }

      if (relation?.kind === "table") {
        await driver.observe?.(relation.name);
      }
      let result: Render.Result = { columns: [], rows: [], count: 0 };

      const reference = relation && Render.reference(relation);
      const sql = reference
        ? "SELECT * FROM " + reference.map(quote).join(".")
        : Cell.interpolate(parsed, (name) => {
            const literal = parameters.get(name);

            if (!literal) {
              throw new Error("Unbound literal parameter: " + name);
            }

            return " " + literal.sql + " ";
          });

      const statements = Analysis.splitStatements(sql, driver.catalog.engine);

      // A transaction open before the cell belongs to an earlier cell, so the cell runs
      // inside it and its failure leaves it to that cell's author. A statement that
      // controls transactions can end that one and open the cell's own, so ownership
      // follows the engine's answer after each such statement.
      let open = await driver.transaction();
      const transaction =
        !open &&
        !relation &&
        info.mutating &&
        statements.length > 1 &&
        !statements.some((s) => controls.has(keyword(s.tokens[0])));
      if (transaction) {
        await driver.execute("BEGIN", signal);
        open = true;
      }
      let owned = transaction;

      let source: Selection.Source | undefined;
      try {
        let query: string | undefined;

        for (const stmt of statements) {
          statement = stmt.sql;
          signal.throwIfAborted();
          const part = Analysis.analyzeCell(statement, driver.catalog.engine);
          const last = stmt === statements.at(-1);
          const retain = last && parsed.output ? revision : undefined;

          if (part.tempView) {
            await driver.bind(part.tempView.name, part.tempView.sql, signal);
            views.add(part.tempView.name);
            query = "SELECT * FROM " + quote(part.tempView.name);
            result = await driver.execute(query, signal, retain);
          } else {
            result = await driver.execute(
              statement,
              signal,
              part.target ? undefined : retain,
            );

            query = part.statementKind === "select" ? statement : undefined;

            if (controls.has(keyword(stmt.tokens[0]))) {
              const now = await driver.transaction();
              owned = now && (owned || !open);
              open = now;
            }

            if (part.target && last) {
              query = "SELECT * FROM " + part.target;
              result = await driver.execute(query, signal, retain);
            }
          }
        }

        const physical = relation ? relation.name : info.target;

        const sameName =
          physical &&
          binding?.toLowerCase() === physical.toLowerCase() &&
          (!relation || relation.schema === "main");

        if (binding && query && !sameName) {
          signal.throwIfAborted();
          await driver.bind(binding, query, signal);
          views.add(binding);
        }

        if (reference) {
          source = { kind: "catalog", reference };
        } else if (
          statements.length === 1 &&
          !info.mutating &&
          query &&
          !info.tempView
        ) {
          source = {
            kind: "select",
            sql: query,
            binding: binding && views.has(binding) ? binding : undefined,
          };
        }

        if (transaction) {
          await driver.execute("COMMIT", signal);
        }
      } catch (error_) {
        // Killing the SQLite worker rolls back its transaction as the connection closes.
        // A probe that fails leaves the state unknown, and a rollback without a
        // transaction fails harmlessly.
        if (
          !(driver.catalog.engine === "sqlite" && signal.aborted) &&
          owned &&
          (await driver.transaction().catch(() => true))
        ) {
          await driver
            .execute("ROLLBACK", new AbortController().signal)
            .catch(() => undefined);
        }

        if (result.relation) {
          await driver
            .releaseRelation?.(result.relation.revision)
            .catch(() => undefined);
        }

        if (
          !readWrite &&
          error_ instanceof Error &&
          /read.?only/i.test(error_.message)
        ) {
          throw new Error(
            "Persistent changes require a read-write workspace. " + error_.message,
            { cause: error_ },
          );
        }

        throw error_;
      }

      const candidate = source;
      const { selectionSources, stableFunctions } = driver;
      const replay =
        candidate && result.relation && selectionSources
          ? await Selection.liveSource(
              driver.catalog.engine,
              candidate,
              { selectionSources, stableFunctions },
              signal,
            ).catch(() => undefined)
          : undefined;
      return {
        media: parsed.output
          ? Render.resultTable(result, performance.now() - start, relation)
          : null,
        truncated: result.truncated,
        relation: result.relation,
        source:
          candidate && replay
            ? { source: candidate, identity: replay.identity }
            : undefined,
        count: result.count,
        views: [...views],
      };
    },
    catch: (cause) =>
      new SqlFailure({ message: backendError(cause).message, statement }),
  });
}
