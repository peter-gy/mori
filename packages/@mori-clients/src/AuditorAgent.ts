/**
 * A headless agent that audits a notebook's computation graph on any host.
 *
 * The auditor attaches to a notebook as `kind: "agent"` named `mori-auditor`, reads the
 * graph and the freshness of every result, and reports unexecuted and outdated cells,
 * diagnostics, failures, roots, leaves, and cycles. {@link auditAndPatch} then acts on
 * the notebook alongside whoever else is attached:
 *
 * 1. When the runtime is ready and the notebook permits `runtime.run`, it runs the stale
 *    cells in dependency order with their etags as preconditions, waits for the run to
 *    complete, and records the `depends_on` revisions the new results were computed
 *    against. Cells the run left outdated, such as readers of a value it rebound, run
 *    in a further pass, up to {@link convergencePasses} runs in all.
 * 2. In a document that supports a Markdown summary, it writes the report into a cell.
 *    If another client changes the summary during the audit, that edit stands. If only
 *    the order changed before insertion, the auditor updates the report and tries again.
 * 3. When the notebook permits `notebook.emit`, it publishes the report as a
 *    `mori.audit.completed` custom event, so every attached client receives it live.
 *    Consumers decode the payload with {@link Report}.
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as AuditorAgent from "@mori/clients/AuditorAgent";
 *
 * const report = await Effect.runPromise(
 *   AuditorAgent.auditAndPatch({ url, token, notebookId: "n1" }),
 * );
 * console.log(report.stale, report.summary?.attempts);
 * ```
 *
 * @module
 */
import type { NotebookClient, Result as Reply } from "@mori/clients/Client";
import { Effect, Result, Schema } from "effect";
import * as Edit from "./Edit.ts";
import * as Freshness from "./Freshness.ts";
import * as Graph from "./Graph.ts";
import * as Session from "./Session.ts";
import * as MarimoSyntax from "./MarimoSyntax.ts";

/** The custom event type the auditor publishes its report under. */
export const eventType = "mori.audit.completed";

/** How many runs the auditor starts at most while stale cells remain. */
export const convergencePasses = 3;

/** The auditor could not finish, because a request or a wait failed. */
export class AuditError extends Schema.TaggedError<AuditError>()("AuditError", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

const Revision = Schema.Struct({ execution_id: Schema.String, update: Schema.Number });

/** The audit report, as the summary cell shows it and the custom event carries it. */
export const Report = Schema.Struct({
  notebook_id: Schema.String,
  /** The document revision the findings describe. */
  document_etag: Schema.String,
  auditor: Schema.String,
  audited_at: Schema.String,
  cells: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      freshness: Schema.String,
      detail: Schema.NullOr(Schema.String),
    }),
  ),
  /** Cells whose result is missing or outdated, in document order. */
  stale: Schema.Array(Schema.String),
  unexecuted: Schema.Array(Schema.String),
  outdated: Schema.Array(
    Schema.Struct({ id: Schema.String, reason: Schema.String, detail: Schema.String }),
  ),
  failed: Schema.Array(Schema.String),
  diagnostics: Schema.Array(
    Schema.Struct({
      cell_id: Schema.String,
      severity: Schema.String,
      source: Schema.String,
      kind: Schema.String,
      message: Schema.String,
    }),
  ),
  roots: Schema.Array(Schema.String),
  leaves: Schema.Array(Schema.String),
  cycles: Schema.Array(Schema.Array(Schema.String)),
  /**
   * The runs the auditor started for the stale cells, or null when it ran nothing.
   *
   * `run_id` names the last run, `cells` lists every cell it ran in dispatch order,
   * and `outcome` is the first outcome other than `succeeded`, if any.
   */
  run: Schema.NullOr(
    Schema.Struct({
      run_id: Schema.String,
      cells: Schema.Array(Schema.String),
      outcome: Schema.String,
    }),
  ),
  /** The variable revisions each cell's latest result depends on, by cell id. */
  lineage: Schema.Record(
    Schema.String,
    Schema.Record(Schema.String, Schema.NullOr(Revision)),
  ),
  /** The summary cell the auditor wrote, or null when it did not write one. */
  summary: Schema.NullOr(
    Schema.Struct({
      cell_id: Schema.String,
      /** How many edits it sent, counting retries after a precondition failed. */
      attempts: Schema.Number,
      /** The document etag each attempt was based on, oldest first. */
      bases: Schema.Array(Schema.String),
    }),
  ),
});

export type Report = typeof Report.Type;

/** Reads a `mori.audit.completed` payload, or undefined when it is not a report. */
export const decodeReport = Schema.decodeUnknownOption(Report);

/** Where the auditor connects and what it may do. */
export interface Options {
  /** The host's API base URL. */
  readonly url: string | URL;
  readonly token?: string | undefined;
  readonly notebookId: string;
  /** The attachment name. Defaults to `mori-auditor`. */
  readonly name?: string | undefined;
  /** Whether to run stale cells. Defaults to true. */
  readonly run?: boolean | undefined;
  /** Whether to start a runtime when the notebook has none. Defaults to false. */
  readonly start?: boolean | undefined;
  /** Whether to write the summary cell. Defaults to true. */
  readonly patch?: boolean | undefined;
  /** Whether to publish the report as a custom event. Defaults to true. */
  readonly emit?: boolean | undefined;
  /** The id of the summary cell. Defaults to `mori_audit`. */
  readonly summaryCell?: string | undefined;
  /** How long to wait for the stream, the runtime, and runs, in ms. Defaults to 30 s. */
  readonly timeout?: number | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
}

/** What the auditor found in one state of the notebook. */
export interface Findings {
  /** The state the findings describe, whose etags guard the auditor's edits. */
  readonly state: Session.NotebookState;
  readonly graph: Graph.Graph;
  readonly freshness: ReadonlyMap<string, Freshness.Freshness>;
  readonly residency: ReadonlyMap<string, Freshness.Residency>;
  /** The cells that need a run: never run, outdated, or not live. */
  readonly stale: ReadonlyArray<string>;
}

/** A connected auditor whose steps can run one at a time. */
export interface Auditor {
  readonly session: Session.NotebookSession;
  readonly summaryCell: string;
  /** Audits the notebook as the session last saw it. */
  readonly inspect: Effect.Effect<Findings>;
  /** Runs the stale cells the findings name, when the runtime and permissions allow it. */
  readonly run: (findings: Findings) => Effect.Effect<Report["run"], AuditError>;
  /**
   * Writes the report into the summary cell and returns the report it wrote.
   *
   * The auditor retries insertion after an order conflict. A change to the summary
   * cell leaves the other client's work intact and returns a report with `summary: null`.
   */
  readonly patch: (
    findings: Findings,
    report: Report,
  ) => Effect.Effect<Report, AuditError>;
  /** Publishes the report as a custom event. Returns whether the notebook permitted it. */
  readonly emit: (report: Report) => Effect.Effect<boolean, AuditError>;
}

const attempt = <A>(message: string, call: () => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => new AuditError({ message, cause }),
  });

/** Fails with the host's problem unless a request succeeded. */
const accepted = <
  A,
  P extends { readonly title: string; readonly detail?: string | undefined },
>(
  operation: string,
  result: Reply<A, P>,
) =>
  result.ok
    ? Effect.succeed(result)
    : Effect.fail(
        new AuditError({
          message: `${operation} failed with ${result.status} ${result.problem.title}${result.problem.detail ? `: ${result.problem.detail}` : ""}`,
          cause: result.problem,
        }),
      );

/** The stale cells in dependency order: parents before the cells that read them. */
export function runOrder(findings: Findings): ReadonlyArray<string> {
  const layer = new Map(findings.graph.nodes.map((node) => [node.id, node.layer]));

  return [...findings.stale].sort((a, b) => (layer.get(a) ?? 0) - (layer.get(b) ?? 0));
}

/**
 * Audits a notebook state.
 *
 * Ignores the summary cell, whose content is the previous report.
 */
export function inspect(
  state: Session.NotebookState,
  summaryCell = "mori_audit",
): Findings {
  const order = Session.cells(state)
    .map((cell) => cell.id)
    .filter((id) => id !== summaryCell);

  const graph = Graph.build(order, Session.analysis(state));
  const freshness = Freshness.compute(state);
  const residency = Freshness.residency(state);

  const stale = Freshness.stale(Session.dependents(state)).filter(
    (id) => id !== summaryCell,
  );

  return { state, graph, freshness, residency, stale };
}

/** The report for a set of findings and what the auditor did about them. */
export function report(
  findings: Findings,
  done: {
    readonly auditor?: string;
    readonly run?: Report["run"];
    readonly summary?: Report["summary"];
    readonly at?: Date;
  } = {},
): Report {
  const { state, graph, freshness, residency } = findings;
  const ids = graph.nodes.map((node) => node.id);

  const nameOf = (id: string) => {
    const cell = state.cells.get(id);

    return cell === undefined || cell.name === "_" ? id : cell.name;
  };

  const latest = Freshness.cellExecutions(state.executions).current;

  const lineage: Record<
    string,
    Record<string, { execution_id: string; update: number } | null>
  > = {};

  for (const id of ids) {
    const execution = latest.get(id);

    if (execution?.state.status === "completed") {
      lineage[id] = Object.fromEntries(
        Object.entries(execution.state.depends_on).map(([name, revision]) => [
          name,
          revision === null
            ? null
            : { execution_id: revision.execution_id, update: revision.update },
        ]),
      );
    }
  }

  const of = (id: string) => freshness.get(id) ?? { status: "unexecuted" as const };

  return {
    notebook_id: state.notebook?.id ?? state.document?.notebook_id ?? "",
    document_etag: state.document?.etag ?? "",
    auditor: done.auditor ?? "mori-auditor",
    audited_at: (done.at ?? new Date()).toISOString(),
    cells: ids.map((id) => {
      const cell = of(id);

      return {
        id,
        name: nameOf(id),
        freshness: Freshness.describe(cell, residency.get(id)),
        detail: cell.status === "outdated" ? cell.detail : null,
      };
    }),
    stale: [...findings.stale],
    unexecuted: ids.filter((id) => of(id).status === "unexecuted"),
    outdated: ids.flatMap((id) => {
      const cell = of(id);

      return cell.status === "outdated"
        ? [{ id, reason: cell.reason, detail: cell.detail }]
        : [];
    }),
    failed: ids.filter((id) => Freshness.isFailed(of(id))),
    diagnostics: graph.nodes.flatMap((node) =>
      node.diagnostics.map((diagnostic) => ({
        cell_id: node.id,
        severity: diagnostic.severity,
        source: diagnostic.source,
        kind: diagnostic.kind,
        message: diagnostic.message,
      })),
    ),
    roots: [...graph.roots],
    leaves: [...graph.leaves],
    cycles: graph.cycles.map((cycle) => [...cycle]),
    run: done.run ?? null,
    lineage,
    summary: done.summary ?? null,
  };
}

/** The Markdown the summary cell shows for a report. */
export function summarize(report: Report): string {
  const rows = report.cells.map(
    (cell) => `| \`${cell.name}\` | ${cell.freshness} | ${cell.detail ?? ""} |`,
  );

  const lines = [
    "## mori audit",
    "",
    `Audited revision \`${report.document_etag}\` at ${report.audited_at} as **${report.auditor}**.`,
    "",
    "| cell | freshness | detail |",
    "| --- | --- | --- |",
    ...rows,
    "",
    `Roots: ${report.roots.map((id) => `\`${id}\``).join(", ") || "none"}. Leaves: ${report.leaves.map((id) => `\`${id}\``).join(", ") || "none"}.`,
  ];

  if (report.cycles.length > 0) {
    lines.push(
      `Cycles: ${report.cycles.map((cycle) => cycle.join(" ⇄ ")).join("; ")}.`,
    );
  }

  if (report.diagnostics.length > 0) {
    lines.push(
      "",
      ...report.diagnostics.map(
        (diagnostic) =>
          `- **${diagnostic.severity}** in \`${diagnostic.cell_id}\` (${diagnostic.source}/${diagnostic.kind}): ${diagnostic.message}`,
      ),
    );
  }

  if (report.run !== null) {
    lines.push(
      "",
      `Ran ${report.run.cells.length} stale cell${report.run.cells.length === 1 ? "" : "s"} in run \`${report.run.run_id}\`, which ${report.run.outcome}.`,
    );
  }

  return lines.join("\n");
}

/** Connects an auditor for the lifetime of the scope. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const name = options.name ?? "mori-auditor";
  const summaryCell = options.summaryCell ?? "mori_audit";
  const timeout = options.timeout ?? 30_000;

  const client = Session.connect({
    url: options.url,
    token: options.token,
    fetch: options.fetch,
    attachment: { kind: "agent", name },
  });

  const session = yield* Effect.acquireRelease(
    Effect.sync(() => new Session.NotebookSession(client.notebook(options.notebookId))),
    (session) => Effect.sync(() => session.close()),
  );

  yield* attempt("The document stream did not deliver a snapshot", () =>
    session.waitFor((state) => state.phase === "live", timeout),
  );
  const notebook: NotebookClient = session.client;

  /** Runs one pass of stale cells, or answers null when a cell changed first. */
  const pass = Effect.fnUntraced(function* (findings: Findings) {
    const cells = runOrder(findings).flatMap((id) => {
      const cell = findings.state.cells.get(id);

      return cell === undefined ? [] : [{ id, etag: cell.etag }];
    });

    if (cells.length === 0) {
      return null;
    }

    const result = yield* attempt("Could not run the stale cells", () =>
      notebook.run({ cells }),
    );

    if (
      !result.ok &&
      result.problem.type === "urn:marimo:problem:precondition-failed"
    ) {
      // A cell changed after the audit. Its next audit reports the new revision.
      return null;
    }

    const { data } = yield* accepted("runtime.run", result);

    const settled = yield* attempt("The run did not complete", () =>
      session.settled(data.id, timeout),
    );

    return {
      run_id: data.id,
      cells: cells.map((cell) => cell.id),
      outcome:
        settled.state.status === "completed" ? settled.state.outcome.kind : "unknown",
    };
  });

  const run = Effect.fnUntraced(function* (findings: Findings) {
    if (options.run === false || findings.stale.length === 0) {
      return null;
    }

    if (!Session.permits(findings.state, "runtime.run")) {
      return null;
    }

    const runtime = yield* Session.readyRuntime(session, {
      start: options.start === true,
      timeout,
    }).pipe(
      Effect.mapError((cause) => new AuditError({ cause, message: cause.message })),
    );

    if (runtime === null) {
      return null;
    }
    const cells: Array<string> = [];
    let runId: string | null = null;
    let outcome = "succeeded";
    let current = findings;

    for (let passes = 0; passes < convergencePasses; passes++) {
      const done = yield* pass(current);

      if (done === null) {
        break;
      }
      runId = done.run_id;

      for (const id of done.cells) {
        if (!cells.includes(id)) {
          cells.push(id);
        }
      }

      if (done.outcome !== "succeeded") {
        outcome = done.outcome;
        break;
      }

      current = inspect(session.state, summaryCell);

      if (current.stale.length === 0) {
        break;
      }
    }

    return runId === null ? null : { run_id: runId, cells, outcome };
  });

  /**
   * The summary cell's code as an edit against `state`. A new summary cell goes last
   * with a `set_order` against the order the auditor read, so the edit fails when
   * another client added or moved a cell the summary does not describe.
   */
  const changes = (state: Session.NotebookState, code: string) => {
    const planned = Edit.plan(
      state,
      Edit.read(state),
      state.cells.has(summaryCell)
        ? [{ kind: "replace_cell", cell: { id: summaryCell, code } }]
        : [
            { kind: "create_cell", cell: { id: summaryCell, code } },
            {
              kind: "set_order",
              order: [...(state.document?.order ?? []), summaryCell],
            },
          ],
    );
    return Result.isSuccess(planned)
      ? Effect.succeed(planned.success.changes)
      : Effect.fail(
          new AuditError({ message: planned.failure.message, cause: planned.failure }),
        );
  };

  const patch = Effect.fnUntraced(function* (findings: Findings, draft: Report) {
    if (options.patch === false || !Session.permits(findings.state, "notebook.edit")) {
      return { ...draft, summary: null };
    }

    let base = findings.state;
    let written = draft;
    const bases: Array<string> = [];

    for (let attempts = 1; attempts <= 5; attempts++) {
      bases.push(base.document?.etag ?? "");
      const language = Session.language(base);
      const composite = base.composite !== null;
      if (!composite && language !== MarimoSyntax.language && language !== "sql") {
        return { ...written, summary: null };
      }
      const text = summarize(written);
      const code = composite
        ? `%%md\n${text}`
        : MarimoSyntax.markdown(text, language === "sql" ? "sql" : "python");

      const request = yield* changes(base, code);
      const result = yield* attempt("Could not edit the summary cell", () =>
        notebook.edit(request),
      );

      if (result.ok) {
        return { ...written, summary: { cell_id: summaryCell, attempts, bases } };
      }

      if (result.problem._tag !== "PreconditionFailedProblem") {
        return yield* new AuditError({
          message: `notebook.edit failed with ${result.status} ${result.problem.title}`,
          cause: result.problem,
        });
      }

      // Only the second change, set_order, can be retried. The first change targets
      // the summary itself, even when the host returns a null cell after deletion.
      if (request[result.problem.index]?.kind !== "set_order") {
        return { ...written, summary: null };
      }
      const current = result.problem.document;
      base = yield* attempt("The stream did not catch up with the host", () =>
        session.waitFor(
          (state) => (state.document?.version ?? 0) >= current.version,
          timeout,
        ),
      );
      if (base.cells.has(summaryCell)) {
        return { ...written, summary: null };
      }
      written = report(inspect(base, summaryCell), {
        auditor: draft.auditor,
        run: draft.run,
      });
    }

    return yield* new AuditError({
      message:
        "The document order kept changing while the auditor inserted the summary",
      cause: bases,
    });
  });

  const emit = Effect.fnUntraced(function* (report: Report) {
    if (options.emit === false || !Session.permits(session.state, "notebook.emit")) {
      return false;
    }

    const encoded = JSON.stringify(Schema.encodeSync(Report)(report));
    const data = Schema.decodeSync(Schema.fromJsonString(Schema.MutableJson))(encoded);

    yield* accepted(
      "notebook.emit",
      yield* attempt("Could not publish the report", () =>
        notebook.emit({ type: eventType, data }),
      ),
    );

    return true;
  });

  const auditor: Auditor = {
    session,
    summaryCell,
    inspect: Effect.sync(() => inspect(session.state, summaryCell)),
    run,
    patch,
    emit,
  };

  return auditor;
});

/**
 * Audits a notebook, runs its stale cells, writes the summary cell, and publishes the
 * report, then detaches.
 *
 * The returned report describes the notebook after the run, as of the revision the
 * summary cell was written on. Its `summary` records how many edits the summary cell
 * took and which revisions they were based on.
 */
export const auditAndPatch = Effect.fnUntraced(function* (options: Options) {
  const auditor = yield* make(options);
  const before = yield* auditor.inspect;
  const ran = yield* auditor.run(before);
  const after = ran === null ? before : yield* auditor.inspect;
  const done = { auditor: options.name ?? "mori-auditor", run: ran };
  const draft = report(after, done);
  const final =
    before.state.cells.get(auditor.summaryCell)?.etag ===
    after.state.cells.get(auditor.summaryCell)?.etag
      ? yield* auditor.patch(after, draft)
      : draft;
  yield* auditor.emit(final);

  return final;
}, Effect.scoped);
