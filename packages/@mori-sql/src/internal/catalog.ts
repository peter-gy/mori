/** Serves a notebook's live catalog and reads of the relations it lists. @module */
import * as Crypto from "node:crypto";
import type * as Backend from "@mori/core/Backend";
import type * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as Relations from "@mori/protocol/Relations";
import * as Sql from "@mori/protocol/Sql";
import { Effect, Option } from "effect";
import type { Semaphore } from "effect";
import { qualified, quote } from "@mori/sql-language/Lexer";
import * as Render from "../Render.ts";
import * as Analysis from "../SqlAnalysis.ts";
import * as Cell from "../SqlCell.ts";
import type { Driver } from "./driver.ts";
import type { Source } from "./session.ts";

const reference = (relation: Render.CatalogRelation) =>
  Render.reference(relation).map(quote).join(".");
const isTemporary = (relation: Render.CatalogRelation) =>
  relation.schema === "temp" && relation.database === undefined;

const unavailable = () =>
  new Protocol.Problems.NotFoundProblem({
    detail: "The catalog relation is unavailable.",
  });

export interface Options {
  readonly driver: Driver;
  /** The execution session's permit, which a running cell holds. */
  readonly permit: Semaphore.Semaphore;
  /** The relations that generated cells define. */
  readonly relations: ReadonlyMap<string, Source>;
  /** The generation of the live session, or null without one. */
  readonly session: () => number | null;
}

interface Listed {
  readonly session: number | null;
  readonly relations: ReadonlyArray<Render.CatalogRelation>;
}

export const make = ({ driver, permit, relations, session }: Options) => {
  const { catalog } = driver;
  /** The temporary relations of a session, listed while no cell ran. */
  let listed: Listed = { session: null, relations: [] };

  const revisionOf = (relation: Render.CatalogRelation) =>
    Sql.Revision.make(
      Crypto.createHash("sha256")
        .update(
          JSON.stringify([
            reference(relation),
            relation.kind,
            relation.sql,
            relation.columns,
            isTemporary(relation) ? session() : null,
          ]),
        )
        .digest("hex"),
    );

  /** Lists the session's temporary relations. The caller holds the session's permit. */
  const temporary = Effect.suspend(() => {
    const live = session();
    return live === null
      ? Effect.succeed([])
      : driver.inspectTemporary.pipe(
          Effect.tap((relations) =>
            Effect.sync(() => {
              listed = { session: live, relations };
            }),
          ),
        );
  });

  /** Reads a relation, answering for the revision current before and after it. */
  const read = Effect.fnUntraced(function* (
    relation: Render.CatalogRelation,
    request: Sql.CatalogQuery,
    find: Effect.Effect<Render.CatalogRelation | undefined, Backend.BackendError>,
  ) {
    const revision = revisionOf(relation);
    if (revision !== request.revision) {
      return yield* new Sql.StaleCatalogRelationProblem({ revision });
    }
    if (
      relation.columns.length === 0 ||
      !Relations.admits(relation.columns.length, request.query)
    ) {
      return yield* new Protocol.Problems.InvalidRequestProblem({
        detail: "Expected a catalog relation and valid column ordinals.",
      });
    }
    const refused = isTemporary(relation)
      ? driver.guests?.refuses(relation, request.query)
      : undefined;
    if (refused !== undefined) {
      return yield* new Protocol.Problems.InvalidRequestProblem({ detail: refused });
    }
    const result = yield* Effect.result(driver.queryCatalog(relation, request.query));
    const after = yield* find;
    if (after === undefined) {
      return yield* unavailable();
    }
    if (revisionOf(after) !== revision) {
      return yield* new Sql.StaleCatalogRelationProblem({
        revision: revisionOf(after),
      });
    }
    return yield* Effect.fromResult(result);
  });

  return {
    /** Reads a page or a column profile of the relation a request names. */
    query: Effect.fnUntraced(function* (request: Sql.CatalogQuery) {
      const matches = (item: Render.CatalogRelation) =>
        reference(item) === request.reference;
      const persistent = Effect.map(driver.inspect, ({ relations }) =>
        relations.find(matches),
      );
      const relation = yield* persistent;
      if (relation !== undefined) {
        return yield* read(relation, request, persistent);
      }
      // A temporary relation exists only in the session, so its reads wait for the run.
      const own = Effect.map(temporary, (found) => found.find(matches));
      return yield* Effect.gen(function* () {
        const found = yield* own;
        return found === undefined
          ? yield* unavailable()
          : yield* read(found, request, own);
      }).pipe(permit.withPermits(1));
    }),
    /** Lists the relations beside the cells that show them. */
    describe: Effect.fnUntraced(function* (document: Document.State) {
      const { relations: persistent, schemas } = yield* driver.inspect;
      const live = session();
      const found = yield* temporary.pipe(permit.withPermitsIfAvailable(1));
      // While a cell runs, list the temporary relations from before the run.
      const own = Option.getOrElse(found, () =>
        listed.session === live ? listed.relations : [],
      );
      const current = live !== null && session() === live ? own : [];
      return {
        dialect: catalog.engine,
        version: catalog.version,
        schemas: current.length ? [...schemas, "temp"] : schemas,
        relations: [...persistent, ...current].map((relation) => {
          const schema = qualified(Render.reference(relation));
          const cell = document.cells.get("rel-" + encodeURIComponent(schema));
          const source = cell && relations.get(cell.id);
          return {
            schema: Render.schemaLabel(relation),
            name: relation.name,
            kind: relation.kind,
            reference: reference(relation),
            revision: revisionOf(relation),
            definition: relation.sql,
            columns: relation.columns,
            cell:
              cell &&
              source &&
              Analysis.catalogSource(
                source,
                Cell.parseSqlCell(cell.code).text,
                catalog.engine,
              )
                ? { id: cell.id, etag: cell.etag }
                : null,
          };
        }),
      };
    }),
  };
};
