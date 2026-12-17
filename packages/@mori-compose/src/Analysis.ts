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
import * as Protocol from "@mori/core/Protocol";
import { Deferred, Effect, Exit, Schema, Scope, Semaphore } from "effect";
import * as Grammar from "./Grammar.ts";
import type * as Projection from "./Projection.ts";

/** A composite analysis that could not be computed. */
export class AnalysisError extends Schema.TaggedError<AnalysisError>()(
  "AnalysisError",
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
  readonly etag: string;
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
            : `This host has no ${parsed.kind} engine`,
        );
  }

  if (projection.engine.forms.isForm(parsed.body)) {
    return blocked(
      "private-form",
      "mori.load and mori.export belong to the composite's own cells",
    );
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

/** Cells that depend on each other, as strongly connected sets of two or more. */
function cycles(parents: ReadonlyMap<string, ReadonlyArray<string>>) {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: Array<string> = [];
  const active = new Set<string>();
  const found: Array<Array<string>> = [];

  const visit = (id: string) => {
    const at = index.size;

    index.set(id, at);
    low.set(id, at);
    stack.push(id);
    active.add(id);

    for (const parent of parents.get(id) ?? []) {
      if (!index.has(parent)) {
        visit(parent);
        low.set(id, Math.min(low.get(id) ?? at, low.get(parent) ?? at));
      } else if (active.has(parent)) {
        low.set(id, Math.min(low.get(id) ?? at, index.get(parent) ?? at));
      }
    }

    if (low.get(id) !== at) {
      return;
    }

    const members: Array<string> = [];

    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      active.delete(member);
      members.push(member);

      if (member === id) {
        break;
      }
    }

    if (members.length > 1) {
      found.push(members);
    }
  };

  for (const id of parents.keys()) {
    if (!index.has(id)) {
      visit(id);
    }
  }

  return found;
}

/** Makes an analyzer over the engines' projections. Its work runs in the current scope. */
export const make = Effect.fnUntraced(function* (
  projections: ReadonlyMap<string, Projection.Projection>,
  languages: ReadonlyMap<string, string>,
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

  /** Writes `projected` to an engine's analysis projection and waits for its analysis. */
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
    const child = yield* projection.analysis.pipe(
      Effect.mapError((error) => fail(error.message)),
    );
    const written = yield* projection
      .write(child, projected)
      .pipe(Effect.mapError((error) => fail(error.message)));

    const analysis = yield* child
      .analysis(written.document)
      .pipe(Effect.mapError((error) => fail(error.message)));

    phases.set(name, { key, analysis });

    return analysis;
  });

  const compute = Effect.fnUntraced(function* (document: Document.State) {
    const info = new Map<string, Cell>();
    const blocked = new Map<string, Diagnostic>();

    for (const cell of document.cells.values()) {
      const classified = classify(cell, projections, languages);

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

    const publicOf = (projection: Projection.Projection, privateId: string) => {
      const owner = projection.owner(privateId);

      return owner?.kind === "cell"
        ? owner.id
        : owner?.kind === "bridge"
          ? unique.get(owner.name)
          : undefined;
    };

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
            (parent) => publicOf(projection, parent) ?? [],
          ),
        );

        parents.delete(cell.id);
        cells[cell.id] = {
          defs: reported.defs,
          refs: reported.refs,
          parents: [...parents].map((parent) => Protocol.Schemas.CellId.make(parent)),
          diagnostics: reported.diagnostics.map((item) => ({
            ...item,
            range: Grammar.shift(item.range, parsed),
            related: item.related.flatMap((related) => {
              const id = publicOf(projection, related.cell_id);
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
          })),
        };
      }
    }

    for (const [name, ids] of definers) {
      const kinds = new Set(ids.map((id) => info.get(id)?.engine));

      if (ids.length < 2 || kinds.size < 2) {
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
                `Cells of more than one engine define ${name}`,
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
            Deferred.done(entry.result, exit).pipe(
              Effect.andThen(
                Effect.sync(() => {
                  // Do not pin failed analyses as latest, so later reads or runs retry.
                  if (Exit.isFailure(exit)) {
                    entry.latest = false;
                    if (entries.get(document.etag) === entry && entry.holders === 0) {
                      entries.delete(document.etag);
                    }
                  }
                }),
              ),
            ),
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
