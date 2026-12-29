/**
 * The composite analysis of a document revision, merged from each engine's own.
 *
 * An analysis runs in two phases on the engines' analysis projections. The first
 * writes each engine's cells alone and reads what they define. The second adds an
 * unstaged bridge for every name another engine defines, because an engine resolves a
 * reference only against cells of its own notebook, and reads each cell's references,
 * parents, and diagnostics. The merge keeps every engine's `parents` as the engine
 * reported them, edges that names cannot express included, and replaces each bridge
 * parent with the cell that defines the bridged name.
 *
 * The {@link Analyzer} owns analyses: it computes the analysis of any revision it is
 * asked about, one revision at a time, and keeps each result by document etag while
 * the latest request or a {@link Analyzer.hold holder} needs it. A run accepted at one
 * revision holds that revision's analysis, so an edit that supersedes it never leaves
 * the run waiting. An engine whose projected cells, and bridge names, are unchanged
 * reuses its last phase, so an edit re-analyzes only the engines it touches.
 *
 * @module
 */
import type * as Document from "@mori/core/Document";
import { cycles, sameRevision } from "@mori/core/Graph";
import * as Protocol from "@mori/core/Protocol";
import { Deferred, Effect, Exit, Schema, Scope, Semaphore } from "effect";
import type * as Child from "./Child.ts";
import * as Grammar from "./Grammar.ts";
import type * as Projection from "./Projection.ts";

/** A composite analysis that could not be computed. */
export class AnalysisError extends Schema.TaggedError<AnalysisError>()(
  "@mori/compose/AnalysisError",
  {
    message: Schema.String,
  },
) {}

type Diagnostic = Protocol.CellAnalysis["diagnostics"][number];

/** How the composite evaluates one cell. */
export interface Cell {
  readonly id: string;
  readonly parsed: Grammar.Parsed;
  /** The engine kind that evaluates it, or null for Markdown and cells no engine runs. */
  readonly engine: string | null;
  /**
   * Whether the cell runs only when a run names it, as its engine describes it, such
   * as an HTTP POST in a `%%hurl` cell.
   */
  readonly manual: boolean;
}

/** The composite analysis of one revision. */
export interface Result {
  readonly etag: Protocol.Etag;
  /** Each cell's merged analysis, as core publishes it. */
  readonly cells: Readonly<Record<string, Protocol.CellAnalysis>>;
  readonly info: ReadonlyMap<string, Cell>;
  /** The cell defining each name, for names exactly one cell defines. */
  readonly definers: ReadonlyMap<string, string>;
}

/** Computes and keeps composite analyses. */
interface Analyzer {
  /** The analysis of `document`, which becomes the latest one the analyzer keeps. */
  readonly latest: (document: Document.State) => Effect.Effect<Result, AnalysisError>;
  /** The analysis of `document`, kept until the scope closes. */
  readonly hold: (
    document: Document.State,
  ) => Effect.Effect<Result, AnalysisError, Scope.Scope>;
}

const diagnostic = (
  kind: string,
  message: string,
  related: Diagnostic["related"] = [],
): Diagnostic => ({
  source: "mori",
  kind,
  severity: "error",
  message,
  range: null,
  related,
});

/** A cell's classification by its marker. */
interface Classified {
  readonly cell: Cell;
  /** The diagnostic that keeps the cell from running, or null. */
  readonly blocked: Diagnostic | null;
}

/** Classifies a cell by its marker. */
function classify(
  cell: Document.Cell,
  projections: ReadonlyMap<string, Projection.Projection>,
  languages: ReadonlyMap<string, string>,
  missing: ReadonlyMap<string, string>,
): Classified {
  const parsed = Grammar.parse(cell.code);
  const blocked = (kind: string, message: string): Classified => ({
    cell: { id: cell.id, parsed, engine: null, manual: false },
    blocked: diagnostic(kind, message),
  });

  if (parsed.kind === null) {
    return blocked("unknown-engine", `%%${parsed.marker ?? ""} names no engine`);
  }

  if (parsed.kind === "link") {
    const link = Grammar.link(parsed);
    return typeof link === "string"
      ? blocked("invalid-link", link)
      : { cell: { id: cell.id, parsed, engine: "link", manual: false }, blocked: null };
  }
  if (parsed.kind === "md") {
    return {
      cell: { id: cell.id, parsed, engine: null, manual: false },
      blocked: null,
    };
  }

  const projection = projections.get(parsed.kind);

  if (projection === undefined) {
    return parsed.marker !== null && !languages.has(parsed.kind)
      ? blocked("unknown-engine", `%%${parsed.marker ?? ""} names no engine`)
      : blocked(
          "engine-unavailable",
          parsed.marker === null
            ? "A cell without a marker is Python, and this host has no Python engine"
            : [`This host has no ${parsed.kind} engine`, missing.get(parsed.kind)]
                .filter((part) => part !== undefined)
                .join(". "),
        );
  }

  if (projection.engine.forms.isForm(parsed.body)) {
    return blocked("private-form", "mori.load belongs to the composite's own cells");
  }

  return {
    cell: {
      id: cell.id,
      parsed,
      engine: parsed.kind,
      manual: projection.engine.describe(parsed.body).manual,
    },
    blocked: null,
  };
}

/** The public cell a private cell of an engine stands for, a bridge being its definer. */
const publicOf = (
  projection: Projection.Projection,
  definers: Result["definers"],
  privateId: string,
) => {
  const owner = projection.owner(privateId);

  return owner?.kind === "cell"
    ? owner.id
    : owner?.kind === "bridge"
      ? definers.get(owner.name)
      : undefined;
};

/** What an engine found in the private cell of `parsed`, in terms of the composite's cells. */
const translate = (
  projection: Projection.Projection,
  { info, definers }: Pick<Result, "info" | "definers">,
  parsed: Grammar.Parsed,
  diagnostics: ReadonlyArray<Diagnostic>,
) =>
  diagnostics.map((item) => ({
    ...item,
    range: Grammar.shift(item.range, parsed),
    related: item.related.flatMap((related) => {
      const id = publicOf(projection, definers, related.cell_id);
      const owner = id === undefined ? undefined : info.get(id);

      return id === undefined || owner === undefined
        ? []
        : [
            {
              ...related,
              cell_id: Protocol.Schemas.CellId.make(id),
              range: Grammar.shift(related.range, owner.parsed),
            },
          ];
    }),
  }));

/** Makes an analyzer over the engines' projections. Its work runs in the current scope. */
export const make = Effect.fnUntraced(function* (
  projections: ReadonlyMap<string, Projection.Projection>,
  languages: ReadonlyMap<string, string>,
  missing: ReadonlyMap<string, string> = new Map(),
) {
  const scope = yield* Scope.Scope;
  const serial = yield* Semaphore.make(1);
  const entries = new Map<
    string,
    {
      readonly result: Deferred.Deferred<Result, AnalysisError>;
      holders: number;
      latest: boolean;
    }
  >();
  /** Each engine's last phase results, by the projected content they analyzed. */
  const phases = new Map<
    string,
    { readonly key: string; readonly analysis: Protocol.Analysis }
  >();

  /**
   * Writes `projected` to an engine's analysis projection and waits for its analysis, once
   * more on a fresh child when the engine lost the first. An analysis runs no cell, and
   * core asks for the analysis of a revision only once.
   */
  const phase = Effect.fnUntraced(function* (
    projection: Projection.Projection,
    name: string,
    projected: ReadonlyArray<Projection.Entry>,
  ) {
    const key = JSON.stringify(projected);
    const kept = phases.get(name);

    if (kept?.key === key) {
      return kept.analysis;
    }

    const fail = (message: string) =>
      new AnalysisError({
        message: `The ${projection.engine.kind} engine could not analyze its cells: ${message}`,
      });
    let asked: Child.Child | undefined;
    const analysis = yield* Effect.gen(function* () {
      const child = yield* projection.analysis;

      asked = child;
      const written = yield* projection.write(child, projected);

      return yield* child.analysis(written.document);
    }).pipe(
      Effect.retry({ times: 1, while: () => asked?.lost() === true }),
      Effect.mapError((error) => fail(error.message)),
    );

    phases.set(name, { key, analysis });

    return analysis;
  });

  const compute = Effect.fnUntraced(function* (document: Document.State) {
    const info = new Map<string, Cell>();
    const blocked = new Map<string, Diagnostic>();

    for (const cell of document.cells.values()) {
      const classified = classify(cell, projections, languages, missing);

      info.set(cell.id, classified.cell);

      if (classified.blocked !== null) {
        blocked.set(cell.id, classified.blocked);
      }
    }

    const byEngine = new Map<string, Array<Document.Cell>>();

    for (const cell of document.cells.values()) {
      const engine = info.get(cell.id)?.engine;

      if (engine !== null && engine !== undefined) {
        byEngine.set(engine, [...(byEngine.get(engine) ?? []), cell]);
      }
    }

    const entriesOf = (
      projection: Projection.Projection,
      cells: ReadonlyArray<Document.Cell>,
    ) =>
      cells.map((cell): Projection.Entry => ({
        id: projection.cell(cell.id),
        code: info.get(cell.id)?.parsed.body ?? "",
        name: cell.name,
        config: cell.config,
      }));

    const engines = [...byEngine].flatMap(([kind, cells]) => {
      const projection = projections.get(kind);

      return projection === undefined ? [] : [{ kind, cells, projection }];
    });

    const definitions = yield* Effect.forEach(
      engines,
      ({ kind, cells, projection }) =>
        phase(projection, `${kind}:definitions`, entriesOf(projection, cells)),
      { concurrency: "unbounded" },
    );

    const definers = new Map<string, Array<string>>();

    for (const [index, { cells, projection }] of engines.entries()) {
      const analysis = definitions[index];

      for (const cell of cells) {
        for (const name of analysis?.cells[projection.cell(cell.id)]?.defs ?? []) {
          definers.set(name, [...(definers.get(name) ?? []), cell.id]);
        }
      }
    }

    const imports = new Map<string, ReadonlyArray<string>>();
    for (const cell of info.values()) {
      if (cell.engine !== "link") {
        continue;
      }
      const link = Grammar.link(cell.parsed);
      if (typeof link === "string") {
        continue;
      }
      imports.set(cell.id, [...link.names.keys()]);
      for (const name of link.names.keys()) {
        definers.set(name, [...(definers.get(name) ?? []), cell.id]);
      }
    }
    const unique = new Map<string, string>();

    for (const [name, cells] of definers) {
      const [only, ...others] = cells;

      if (only !== undefined && others.length === 0) {
        unique.set(name, only);
      }
    }

    const references = yield* Effect.forEach(
      engines,
      ({ kind, cells, projection }) => {
        const foreign = [...unique]
          .flatMap(([name, definer]) =>
            info.get(definer)?.engine !== kind && projection.engine.forms.accepts(name)
              ? [name]
              : [],
          )
          .sort();
        const bridges = foreign.map((name): Projection.Entry => ({
          id: projection.bridge(name),
          code: projection.engine.forms.load(name, null),
          name: "_",
          config: {
            column: null,
            disabled: false,
            hide_code: false,
            expand_output: false,
          },
        }));

        return phase(projection, `${kind}:references`, [
          ...bridges,
          ...entriesOf(projection, cells),
        ]);
      },
      { concurrency: "unbounded" },
    );

    const cells: Record<string, Protocol.CellAnalysis> = {};

    for (const cell of document.cells.values()) {
      const diagnostic = blocked.get(cell.id);

      cells[cell.id] = {
        defs: imports.get(cell.id) ?? [],
        refs: [],
        parents: [],
        diagnostics: diagnostic === undefined ? [] : [diagnostic],
      };
    }

    for (const [index, { cells: engineCells, projection }] of engines.entries()) {
      const analysis = references[index];

      for (const cell of engineCells) {
        const reported = analysis?.cells[projection.cell(cell.id)];
        const parsed = info.get(cell.id)?.parsed;

        if (reported === undefined || parsed === undefined) {
          continue;
        }

        const parents = new Set(
          (reported.parents ?? []).flatMap(
            (parent) => publicOf(projection, unique, parent) ?? [],
          ),
        );

        // No bridge stands for a name that several cells define, so its engine cannot say
        // where the name comes from. The reader waits for them as in a single engine.
        for (const name of reported.refs) {
          const ids = definers.get(name) ?? [];

          if (ids.length > 1 && !ids.includes(cell.id)) {
            for (const id of ids) {
              parents.add(id);
            }
          }
        }
        parents.delete(cell.id);
        cells[cell.id] = {
          defs: reported.defs,
          refs: reported.refs,
          parents: [...parents].map((parent) => Protocol.Schemas.CellId.make(parent)),
          diagnostics: translate(
            projection,
            { info, definers: unique },
            parsed,
            reported.diagnostics,
          ),
        };
      }
    }

    for (const [name, ids] of definers) {
      const kinds = new Set(ids.map((id) => info.get(id)?.engine));

      // An engine reports two of its own cells itself, and no engine sees a link.
      if (ids.length < 2 || (kinds.size < 2 && !kinds.has("link"))) {
        continue;
      }

      for (const id of ids) {
        const current = cells[id];

        if (current !== undefined) {
          cells[id] = {
            ...current,
            diagnostics: [
              ...current.diagnostics,
              diagnostic(
                "multiple-definitions",
                `More than one cell defines ${name}`,
                ids.map((other) => ({
                  cell_id: Protocol.Schemas.CellId.make(other),
                  range: null,
                  message: `Defines ${name}`,
                })),
              ),
            ],
          };
        }
      }
    }

    const parents = new Map(
      Object.entries(cells).map(([id, analysis]) => [id, analysis.parents ?? []]),
    );

    for (const members of cycles(parents)) {
      if (new Set(members.map((id) => info.get(id)?.engine)).size < 2) {
        continue;
      }

      const related = members.map((id) => ({
        cell_id: Protocol.Schemas.CellId.make(id),
        range: null,
        message: "Part of the cycle",
      }));

      for (const id of members) {
        const current = cells[id];

        if (current !== undefined) {
          cells[id] = {
            ...current,
            diagnostics: [
              ...current.diagnostics,
              diagnostic(
                "cycle-dependencies",
                "These cells depend on each other",
                related,
              ),
            ],
          };
        }
      }
    }

    const result: Result = { etag: document.etag, cells, info, definers: unique };

    return result;
  });

  const release = (etag: string) => {
    const entry = entries.get(etag);

    if (entry !== undefined && entry.holders === 0 && !entry.latest) {
      entries.delete(etag);
    }
  };

  /** The entry for a revision, starting its computation when none exists. */
  const request = (document: Document.State) =>
    Effect.gen(function* () {
      const existing = entries.get(document.etag);

      if (existing !== undefined) {
        return existing;
      }

      const entry = {
        result: Deferred.makeUnsafe<Result, AnalysisError>(),
        holders: 0,
        latest: false,
      };

      entries.set(document.etag, entry);
      yield* serial
        .withPermits(1)(compute(document))
        .pipe(
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.suspend(() => {
              // Whoever asks after a failure has it computed again.
              if (Exit.isFailure(exit)) {
                entries.delete(document.etag);
              }

              return Deferred.done(entry.result, exit);
            }),
          ),
          Effect.forkIn(scope),
        );

      return entry;
    });

  const analyzer: Analyzer = {
    latest: (document) =>
      Effect.gen(function* () {
        const entry = yield* request(document);

        for (const [etag, other] of entries) {
          if (other !== entry && other.latest) {
            other.latest = false;
            release(etag);
          }
        }

        entry.latest = true;

        return yield* Deferred.await(entry.result);
      }),
    hold: (document) =>
      Effect.acquireRelease(
        Effect.tap(request(document), (entry) =>
          Effect.sync(() => {
            entry.holders += 1;
          }),
        ),
        (entry) =>
          Effect.sync(() => {
            entry.holders -= 1;
            release(document.etag);
          }),
      ).pipe(Effect.flatMap((entry) => Deferred.await(entry.result))),
  };

  return analyzer;
});

/**
 * The error in a cell's analysis that keeps it from running, or undefined.
 *
 * Errors include the composite's own, such as a name two engines define, which no
 * engine sees, so the composite fails such a cell instead of submitting it.
 */
export const blocking = (analysis: Protocol.CellAnalysis | undefined) =>
  analysis?.diagnostics.find((item) => item.severity === "error");

/** What the runtime of an engine found in its private cells. */
export interface Reading {
  readonly projection: Projection.Projection;
  readonly analysis: Protocol.Analysis;
  /** The values of other engines it held, by name. */
  readonly loaded: ReadonlyMap<string, { readonly revision: Protocol.Revision }>;
}

/**
 * The cells of a composite analysis with what the engines' runtimes found in them.
 *
 * An analysis reads a cell without the values that other engines hand over, so only a
 * runtime can tell that a cell does not fit the type of one. Its reading of a cell holds
 * while the runtime has the present values of all foreign names that the cell and the
 * cells of its engine above it read, and no error in the analysis keeps one of them from
 * running. `readings` has the engines whose cells are still the
 * ones their runtime read, and `bound` answers what a name is bound to now.
 */
export const informed = (
  result: Result,
  readings: ReadonlyMap<string, Reading>,
  bound: (
    name: string,
  ) => { readonly cell: string; readonly revision: Protocol.Revision } | undefined,
): Result["cells"] => {
  const { cells, info, definers } = result;
  const engineOf = (id: string) => info.get(id)?.engine;

  const holds = (cell: Cell, loaded: Reading["loaded"]) => {
    const read = new Set([cell.id]);

    for (const id of read) {
      for (const parent of cells[id]?.parents ?? []) {
        if (engineOf(parent) === cell.engine) {
          read.add(parent);
        }
      }
    }

    const isPresent = (name: string) => {
      const definer = definers.get(name);
      const held = loaded.get(name);

      if (definer === undefined) {
        return held === undefined;
      }
      const now = bound(name);

      return (
        engineOf(definer) === cell.engine ||
        (held !== undefined &&
          now?.cell === definer &&
          sameRevision(held.revision, now.revision))
      );
    };

    return [...read].every(
      (id) => blocking(cells[id]) === undefined && cells[id]?.refs.every(isPresent),
    );
  };

  return Object.fromEntries(
    Object.entries(cells).map(([id, analysis]) => {
      const cell = info.get(id);
      const reading = readings.get(cell?.engine ?? "");
      const found = reading?.analysis.cells[reading.projection.cell(id)]?.diagnostics;

      return cell === undefined ||
        reading === undefined ||
        found === undefined ||
        !holds(cell, reading.loaded)
        ? [id, analysis]
        : [
            id,
            {
              ...analysis,
              diagnostics: translate(reading.projection, result, cell.parsed, found),
            },
          ];
    }),
  );
};
