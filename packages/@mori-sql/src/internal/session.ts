/** Evaluates a cell and its SQL bindings inside a native database session. @module */
import * as Backend from "@mori/core/Backend";
import type * as Protocol from "@mori/core/Protocol";
import type { Capture } from "@mori/core/Value";
import type * as Transfer from "@mori/core/Transfer";
import { Data, Effect } from "effect";
import * as Analysis from "../SqlAnalysis.ts";
import * as Cell from "../SqlCell.ts";
import * as Render from "../Render.ts";
import { quote, keyword } from "./lexer.ts";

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
  readTable?: (name: string, signal?: AbortSignal) => Promise<Capture>;
  execute: (sql: string, signal: AbortSignal) => Promise<Render.Result>;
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

      const sql = relation
        ? "SELECT * FROM " + [relation.schema, relation.name].map(quote).join(".")
        : Cell.interpolate(parsed, (name) => {
            const literal = parameters.get(name);

            if (!literal) {
              throw new Error("Unbound literal parameter: " + name);
            }

            return " " + literal.sql + " ";
          });

      const statements = Analysis.splitStatements(sql, driver.catalog.engine);

      const transaction =
        !relation &&
        info.mutating &&
        statements.length > 1 &&
        !statements.some((s) =>
          ["BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE"].includes(
            keyword(s.tokens[0]),
          ),
        );

      if (transaction) {
        await driver.execute("BEGIN", signal);
      }
      let opened = transaction;

      try {
        let query: string | undefined;

        for (const stmt of statements) {
          statement = stmt.sql;
          signal.throwIfAborted();
          const part = Analysis.analyzeCell(statement, driver.catalog.engine);

          if (part.tempView) {
            await driver.bind(part.tempView.name, part.tempView.sql, signal);
            views.add(part.tempView.name);
            query = "SELECT * FROM " + quote(part.tempView.name);
            result = await driver.execute(query, signal);
          } else {
            result = await driver.execute(statement, signal);

            if (result.truncated && relation?.kind === "table") {
              const total = await driver.execute(
                "SELECT count(*) FROM " +
                  [relation.schema, relation.name].map(quote).join("."),
                signal,
              );

              result = { ...result, count: Number(total.rows[0][0]), truncated: false };
            }

            const command = keyword(stmt.tokens[0]);

            if (command === "BEGIN") {
              opened = true;
            }

            if (
              command === "END" ||
              command === "COMMIT" ||
              (command === "ROLLBACK" && keyword(stmt.tokens[1]) !== "TO")
            ) {
              opened = false;
            }
            query = part.statementKind === "select" ? statement : undefined;

            if (part.target && stmt === statements.at(-1)) {
              query = "SELECT * FROM " + part.target;
              result = await driver.execute(query, signal);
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

        if (transaction) {
          await driver.execute("COMMIT", signal);
        }
      } catch (error_) {
        // Killing the SQLite worker rolls back its transaction as the connection closes.
        if (
          (opened || (signal.aborted && driver.catalog.engine === "duckdb")) &&
          !(driver.catalog.engine === "sqlite" && signal.aborted)
        ) {
          await driver
            .execute("ROLLBACK", new AbortController().signal)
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

      return {
        media: parsed.output
          ? Render.resultTable(result, performance.now() - start, relation)
          : null,
        truncated: result.truncated,
        count: result.count,
        views: [...views],
      };
    },
    catch: (cause) =>
      new SqlFailure({ message: backendError(cause).message, statement }),
  });
}
