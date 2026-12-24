/** Evaluates a cell and its SQL bindings inside a native database session. @module */
import type { BackendError } from "@mori/core/Backend";
import type * as Protocol from "@mori/core/Protocol";
import type * as Transfer from "@mori/core/Transfer";
import type { Descriptor } from "@mori/protocol/Relations";
import { backendError } from "./driver.ts";
import type { Driver } from "./driver.ts";
import * as Selection from "./selectionSource.ts";
import { Data, Effect } from "effect";
import * as Analysis from "../SqlAnalysis.ts";
import * as Cell from "../SqlCell.ts";
import * as Render from "../Render.ts";
import { keyword, quote } from "@mori/sql-language/Lexer";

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
export class SqlFailure extends Data.TaggedError("@mori/sql/SqlFailure")<{
  message: string;
  statement: string;
  kind?: string;
}> {}

/** What a cell left behind once it succeeded. */
export interface Evaluated {
  readonly media: Protocol.Media | null;
  readonly count: number;
  readonly truncated?: boolean | undefined;
  readonly relation?: Descriptor | undefined;
  /** Whether the rows are those of a table or a stored view the cell defines. */
  readonly table?: boolean | undefined;
  /** The live source of the retained rows, when replaying it reads the same relation. */
  readonly source?: { source: Selection.Source; identity: string } | undefined;
  /** The scalar the cell bound, which other cells read by value. */
  readonly literal?: Cell.Literal | undefined;
}

/** What evaluation needs to know about the session, and tells it. */
export interface Session {
  /** Identifies the open transaction, or answers null in autocommit. */
  readonly transaction: () => number | null;
  /** Records a session view before the cell binds it, so a cell that fails leaks none. */
  readonly binds: (name: string) => void;
}

export interface Evaluation {
  readonly parsed: Cell.ParsedCell;
  readonly binding: string | null;
  readonly info: ReturnType<typeof Analysis.analyzeCell>;
  readonly relation: Source | undefined;
  readonly diagnostics: Protocol.CellAnalysis["diagnostics"];
  readonly parameters: ReadonlyMap<string, Cell.Literal>;
  readonly readWrite: boolean;
  /** Names the rows the cell's last statement retains. */
  readonly revision: string;
}

/**
 * Evaluates one cell in the driver's session.
 *
 * A cell that fails or is interrupted rolls back the transaction it opened and retains
 * no rows. The failure names the statement of the cell that failed.
 */
export const evaluate = (
  driver: Driver,
  session: Session,
  cell: Evaluation,
): Effect.Effect<Evaluated, SqlFailure> => {
  const { parsed, binding, info, relation, parameters, revision } = cell;
  const { engine } = driver.catalog;
  let statement = parsed.text;
  const bind = (name: string, sql: string) =>
    Effect.suspend(() => {
      session.binds(name);
      return driver.bind(name, sql);
    });

  const work = Effect.gen(function* (): Effect.gen.Return<Evaluated, BackendError> {
    const error = cell.diagnostics.find((d) => d.severity === "error");

    if (error) {
      return yield* backendError(error.message);
    }
    const start = performance.now();

    if (parsed.kind === "import" || parsed.kind === "export") {
      return yield* backendError(
        "Import and export cells run through the host's spool",
      );
    }

    if (parsed.kind === "markdown") {
      return {
        media: Render.markdownCell(parsed.text),
        count: 0,
      };
    }

    if (parsed.kind === "parameter") {
      if (binding) {
        yield* bind(binding, "SELECT " + parsed.literal.sql + " AS " + quote(binding));
      }

      return {
        media: { mimetype: "text/plain", data: parsed.literal.preview },
        literal: parsed.literal,
        count: 1,
      };
    }

    if (relation?.kind === "table" && driver.external) {
      yield* driver.external.observe(relation.name);
    }

    const reference = relation && Render.reference(relation);
    const sql = yield* Effect.try({
      try: () =>
        reference
          ? "SELECT * FROM " + reference.map(quote).join(".")
          : Cell.interpolate(parsed, (name) => {
              const literal = parameters.get(name);

              if (!literal) {
                throw new Error("Unbound literal parameter: " + name);
              }

              return " " + literal.sql + " ";
            }),
      catch: backendError,
    });

    const statements = Analysis.splitStatements(sql, engine);
    const views = new Set<string>();
    let result: Render.Result = { columns: [], rows: [], count: 0 };
    let source: Selection.Source | undefined;
    let shows = false;

    // A transaction open before the cell belongs to an earlier cell, so the cell runs
    // inside it and its failure leaves it to that cell's author. A cell that ends that
    // one and opens another owns the new one.
    const inherited = session.transaction();
    const owns = () => {
      const open = session.transaction();
      return open !== null && open !== inherited;
    };
    const transaction =
      inherited === null &&
      !relation &&
      (info.mutating || info.writes.length > 0) &&
      statements.length > 1 &&
      !statements.some((s) => Analysis.transactionControl(s) !== null);

    const run = Effect.gen(function* () {
      if (transaction) {
        yield* driver.execute("BEGIN");
      }
      let query: string | undefined;

      for (const stmt of statements) {
        statement = stmt.sql;
        const part = Analysis.analyzeCell(statement, engine);
        const last = stmt === statements.at(-1);
        const retain = last && parsed.output ? revision : undefined;

        if (part.tempView) {
          yield* bind(part.tempView.name, part.tempView.sql);
          views.add(part.tempView.name);
          query = "SELECT * FROM " + quote(part.tempView.name);
          result = yield* driver.execute(query, retain);
        } else {
          result = yield* driver.execute(statement, part.target ? undefined : retain);

          // No view can hold a plan.
          query =
            part.statementKind === "select" && keyword(stmt.tokens[0]) !== "EXPLAIN"
              ? statement
              : undefined;

          if (part.target && last) {
            query = "SELECT * FROM " + part.target;
            shows = true;
            result = yield* driver.execute(query, retain);
          }
        }
      }

      const physical = relation ? relation.name : info.target;

      const sameName =
        physical &&
        binding?.toLowerCase() === physical.toLowerCase() &&
        (!relation || relation.schema === "main");

      if (binding && query && !sameName) {
        yield* bind(binding, query);
        views.add(binding);
      }

      if (reference) {
        source = { kind: "catalog", reference };
      } else if (statements.length === 1 && !info.mutating && query && !info.tempView) {
        source = {
          kind: "select",
          sql: query,
          binding: binding && views.has(binding) ? binding : undefined,
        };
      }

      if (transaction) {
        yield* driver.execute("COMMIT");
      }
    });

    yield* run.pipe(
      Effect.onError(() =>
        Effect.ignore(driver.execute("ROLLBACK")).pipe(Effect.when(Effect.sync(owns))),
      ),
    );

    // A table whose source no longer resolves stays as the rows it holds, without the
    // selection queries a source offers.
    const replay =
      source &&
      result.relation &&
      (yield* Effect.orElseSucceed(
        Selection.liveSource(engine, source, driver),
        () => undefined,
      ));
    return {
      media: parsed.output
        ? Render.resultTable(result, performance.now() - start, relation)
        : null,
      truncated: result.truncated,
      relation: result.relation,
      source: source && replay ? { source, identity: replay.identity } : undefined,
      count: result.count,
      table: parsed.output && (relation !== undefined || shows),
    };
  });

  return work.pipe(
    Effect.onError(() =>
      Effect.ignore(driver.releaseRelation(revision), {
        log: "Warn",
        message: "mori.sql.release_failed",
      }),
    ),
    Effect.mapError(({ message }) => {
      const refused = !cell.readWrite && /read.?only/i.test(message);
      return new SqlFailure({
        message: refused
          ? "Persistent changes require a read-write workspace. " + message
          : message,
        statement,
      });
    }),
  );
};
