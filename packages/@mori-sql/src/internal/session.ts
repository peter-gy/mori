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
  /** The live source of the retained rows, when replaying it reads the same relation. */
  readonly source?: { source: Selection.Source; identity: string } | undefined;
  /** The scalar the cell bound, which other cells read by value. */
  readonly literal?: Cell.Literal | undefined;
  /** The session views the cell bound. */
  readonly views: ReadonlyArray<string>;
  /** Whether the cell ended inside a transaction. */
  readonly open: boolean;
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
  cell: Evaluation,
): Effect.Effect<Evaluated, SqlFailure> => {
  const { parsed, binding, info, relation, parameters, revision } = cell;
  const { engine } = driver.catalog;
  let statement = parsed.text;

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
        views: [],
        open: false,
      };
    }

    if (parsed.kind === "parameter") {
      if (binding) {
        yield* driver.bind(
          binding,
          "SELECT " + parsed.literal.sql + " AS " + quote(binding),
        );
      }

      return {
        media: { mimetype: "text/plain", data: parsed.literal.preview },
        literal: parsed.literal,
        count: 1,
        views: binding ? [binding] : [],
        open: yield* driver.transaction,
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

    // A transaction open before the cell belongs to an earlier cell, so the cell runs
    // inside it and its failure leaves it to that cell's author. A statement that
    // controls transactions can end that one and open the cell's own, so ownership
    // follows the engine's answer after each such statement.
    let open = yield* driver.transaction;
    const transaction =
      !open &&
      !relation &&
      (info.mutating || info.writes.length > 0) &&
      statements.length > 1 &&
      !statements.some((s) => controls.has(keyword(s.tokens[0])));
    let owned = false;

    const run = Effect.gen(function* () {
      if (transaction) {
        // Claimed first, since an interrupted BEGIN may still have opened it.
        owned = true;
        yield* driver.execute("BEGIN");
      }
      let query: string | undefined;

      for (const stmt of statements) {
        statement = stmt.sql;
        const part = Analysis.analyzeCell(statement, engine);
        const last = stmt === statements.at(-1);
        const retain = last && parsed.output ? revision : undefined;

        if (part.tempView) {
          yield* driver.bind(part.tempView.name, part.tempView.sql);
          views.add(part.tempView.name);
          query = "SELECT * FROM " + quote(part.tempView.name);
          result = yield* driver.execute(query, retain);
        } else {
          const control = controls.has(keyword(stmt.tokens[0]));
          owned ||= control && !open;
          result = yield* driver.execute(statement, part.target ? undefined : retain);

          query = part.statementKind === "select" ? statement : undefined;

          if (control) {
            const now = yield* driver.transaction;
            owned = now && (owned || !open);
            open = now;
          }

          if (part.target && last) {
            query = "SELECT * FROM " + part.target;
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
        yield* driver.bind(binding, query);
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

    // A probe that fails leaves the state unknown, and a rollback without a
    // transaction fails harmlessly.
    yield* run.pipe(
      Effect.onError(() =>
        Effect.gen(function* () {
          if (owned && (yield* Effect.orElseSucceed(driver.transaction, () => true))) {
            yield* Effect.ignore(driver.execute("ROLLBACK"));
          }
        }),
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
      views: [...views],
      open,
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
