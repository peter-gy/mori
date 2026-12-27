/**
 * The client commands of `mori`: `hosts`, `inspect`, `watch`, `query`, and `audit`.
 *
 * Each command talks to its host only through the host protocol, so it works with a
 * mori host, a stock marimo server, or any other host that discovery or `--url` names.
 *
 * @module
 */
import type { NotebookStreamEvent } from "@mori/clients/Client";
import * as AsciiGraph from "@mori/clients/AsciiGraph";
import * as Edit from "@mori/clients/Edit";
import * as Events from "@mori/clients/Events";
import * as Freshness from "@mori/clients/Freshness";
import * as Words from "@mori/clients/Words";
import * as MarimoSyntax from "@mori/clients/MarimoSyntax";
import * as Session from "@mori/clients/Session";
import * as Marker from "@mori/protocol/Marker";
import type { MediaOutput } from "@mori/protocol/Schemas";
import * as Json from "@mori/relations/Json";
import { Effect, Result } from "effect";
import * as AuditorAgent from "./AuditorAgent.ts";
import * as Connect from "./Connect.ts";
import * as Signals from "./Signals.ts";
import { UsageError } from "./Usage.ts";
import { clip, color, paint, table, terminalLabel, terminalText } from "./Terminal.ts";

const print = (text = "") => process.stdout.write(`${text}\n`);

/** The mark of an execution's status or outcome. */
const glyphs = new Map([
  ["queued", "⧗"],
  ["running", "▶"],
  ["succeeded", "●"],
  ["failed", "✕"],
  ["cancelled", "■"],
  ["skipped", "↷"],
]);

const runtimeStatus = (
  runtime: { readonly state: { readonly status: string } } | null | undefined,
) => runtime?.state.status ?? "none";

/** A Media value as terminal text: HTML loses its tags and JSON is indented. */
function media(value: MediaOutput | null | undefined): string {
  if (value === null || value === undefined) {
    return paint("dim", "(no output)");
  }
  const { mimetype, data } = value;

  if (mimetype === "application/json" || mimetype.endsWith("+json")) {
    try {
      return Json.pretty(data);
    } catch {
      return terminalText(data);
    }
  }

  if (mimetype === "text/html") {
    return terminalText(data)
      .replaceAll(/<(br|\/p|\/div|\/tr|\/h\d|\/li)\s*\/?>/gi, "\n")
      .replaceAll(/<\/t[dh]>/gi, "\t")
      .replaceAll(/<[^>]+>/g, "")
      .replaceAll("&lt;", "<")
      .replaceAll("&gt;", ">")
      .replaceAll("&amp;", "&")
      .replaceAll(/\n{3,}/g, "\n\n")
      .trim();
  }

  if (mimetype.startsWith("text/")) {
    return terminalText(data);
  }

  return paint("dim", `(${mimetype}, ${data.length} bytes)`);
}

/** Lists the hosts running on this machine and the documents each one serves. */
export async function hosts(flags: Connect.Flags): Promise<void> {
  const found = await Connect.targets(flags);

  if (found.length === 0) {
    print("No running hosts found. Start one with `mori serve`.");

    return;
  }

  const rows: Array<Array<string>> = [];
  const workspaces: Array<Array<string>> = [];

  for (const target of found) {
    const state = await Connect.catalog(target).catch((error: unknown) => {
      const failed = Connect.failure(target, error);

      if (flags.url !== undefined) {
        throw new UsageError(failed.message);
      }

      return failed;
    });

    if (!("notebooks" in state)) {
      rows.push([
        target.name,
        String(target.pid ?? ""),
        target.url,
        "?",
        "?",
        state.status,
        "?",
      ]);
      continue;
    }

    const runtimes = Session.runtimesByNotebook(state);
    const attached = Session.attachmentsByNotebook(state);
    const statuses = [...runtimes.values()].map((runtime) => runtime.state.status);
    rows.push([
      target.name,
      String(target.pid ?? ""),
      target.url,
      String(state.projects.size),
      String(state.notebooks.size),
      statuses.length === 0 ? "none" : statuses.join(", "),
      String(state.attachments.size),
    ]);

    for (const notebook of state.notebooks.values()) {
      workspaces.push([
        notebook.id,
        notebook.name,
        state.projects.get(notebook.project_id)?.name ?? notebook.project_id,
        runtimeStatus(runtimes.get(notebook.id)),
        (attached.get(notebook.id) ?? [])
          .map((attachment) => attachment.name ?? attachment.kind)
          .join(", ") || "nobody",
        target.url,
      ]);
    }
  }

  print(
    table(
      ["NAME", "PID", "URL", "PROJECTS", "DOCUMENTS", "RUNTIMES", "ATTACHMENTS"],
      rows,
    ),
  );

  if (workspaces.length > 0) {
    print();
    print(
      table(["DOCUMENT", "NAME", "PROJECT", "RUNTIME", "ATTACHED", "HOST"], workspaces),
    );
  }
}

/** Prints a document's graph, which results are current, its variables, and diagnostics. */
export async function inspect(flags: Connect.Flags, workspace?: string): Promise<void> {
  const { target, workspace: id } = await Connect.resolve(flags, workspace);
  const session = Connect.attach(target, id, "mori inspect");

  try {
    await session.ready;

    // Analysis can trail the document it describes, so give it a moment to catch up.
    const state = await session
      .waitFor((current) => Session.analysis(current) !== null, 1500)
      .catch(() => session.state);

    const cells = Session.cells(state);
    const freshness = Freshness.compute(state);
    const residency = Freshness.residency(state);
    print(
      `${paint("bold", terminalLabel(state.notebook?.name ?? id))} ${paint("dim", `· ${terminalLabel(id)} · ${cells.length} cells · runtime ${runtimeStatus(state.runtime)} · ${state.attachments.size} attached`)}`,
    );

    if (Session.analysis(state) === null) {
      print(
        paint(
          "yellow",
          "The host has not analyzed this revision, so the graph shows no edges.",
        ),
      );
    }

    print();
    print(AsciiGraph.render(state, { color }));
    print(paint("dim", AsciiGraph.legend));
    print();
    const counts = new Map<string, number>();

    for (const [cellId, cell] of freshness) {
      const name = Words.describe(cell, residency.get(cellId));
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }

    print(
      `freshness ${[...counts].map(([name, count]) => `${count} ${name}`).join(" · ") || "none"}`,
    );
    if (state.bindings.size > 0) {
      print();
      print(
        table(
          ["RUNTIME INPUT", "TYPE", "VALUE", "REVISION"],
          [...state.bindings.values()].map((binding) => [
            binding.id,
            binding.control.kind,
            clip(JSON.stringify(binding.value), 40),
            String(binding.revision),
          ]),
        ),
      );
    }

    const variables = [...state.variables.values()];

    if (variables.length > 0) {
      print();
      print(
        table(
          ["VARIABLE", "TYPE", "PREVIEW", "BOUND BY", "REVISION"],
          variables.map((variable) => {
            const execution = state.executions.get(variable.execution_id);
            const cellId = execution?.cell_id ?? null;

            return [
              variable.name,
              variable.type ?? "",
              clip(variable.preview ?? "", 40),
              cellId === null ? "" : AsciiGraph.label(state.cells.get(cellId), cellId),
              `${variable.revision.execution_id}@${variable.revision.update}`,
            ];
          }),
        ),
      );
    }
  } finally {
    session.close();
  }
}

/** Describes one notebook event as a line, or undefined for events not worth a line. */
function line(
  state: Session.NotebookState,
  before: Session.NotebookState,
  event: NotebookStreamEvent,
): string | undefined {
  const name = (cellId: string | null) =>
    cellId === null
      ? "scratch"
      : terminalLabel(AsciiGraph.label(state.cells.get(cellId), cellId));

  switch (event.event) {
    case "attachment": {
      const { kind, name: who } = event.data.attachment;

      return `${paint("green", "+")} ${terminalLabel(kind)} ${terminalLabel(who ?? "")} attached`.trimEnd();
    }

    case "attachment.removed": {
      const gone = before.attachments.get(event.data.id);

      return `${paint("red", "−")} ${terminalLabel(gone ? `${gone.kind} ${gone.name ?? ""}`.trimEnd() : event.data.id)} detached`;
    }

    case "cell":
      return `${paint("magenta", "✎")} ${name(event.data.cell.id)} edited (v${event.data.cell.version})`;
    case "cell.removed":
      return `${paint("magenta", "✎")} ${terminalLabel(event.data.id)} deleted`;
    case "runtime":
      return `${paint("blue", "◆")} runtime ${event.data.runtime.state.status}`;
    case "run": {
      const { run } = event.data;

      const outcome =
        run.state.status === "completed" ? ` ${run.state.outcome.kind}` : "";

      return `${paint("blue", "▸")} run ${terminalLabel(run.id)} ${run.state.status}${outcome}`;
    }

    case "execution": {
      const { execution } = event.data;

      const outcome =
        execution.state.status === "completed"
          ? ` ${terminalLabel(Events.kindOf(execution.state.outcome))}`
          : "";

      return `  ${paint("dim", "·")} ${name(execution.cell_id)} ${execution.state.status}${outcome}`;
    }

    case "mori.binding": {
      const binding = event.data["mori.binding"];
      return `  input ${terminalLabel(binding.id)} = ${clip(JSON.stringify(binding.value), 60)} (revision ${binding.revision})`;
    }
    case "mori.binding.removed":
      return `  input ${terminalLabel(event.data.id)} released`;
    case "marimo.breakpoints": {
      const cells = Object.keys(event.data["marimo.breakpoints"].cells);
      return `  ${paint("dim", "●")} breakpoints updated (${cells.length} ${cells.length === 1 ? "cell" : "cells"})`;
    }
    case "marimo.configuration":
      return `  ${paint("dim", "⚙")} configuration updated`;
    case "output": {
      const { output } = event.data;
      const cellId = state.executions.get(output.execution_id)?.cell_id ?? null;

      return `  ${paint("dim", "→")} ${name(cellId)}: ${clip(media(output.media), 60)}`;
    }

    case "console":
      return event.data.console.content.kind === "text"
        ? `  ${paint("dim", event.data.console.content.stream)} ${clip(event.data.console.content.text, 70)}`
        : undefined;
    case "custom": {
      const { custom } = event.data;

      if (custom.type === AuditorAgent.eventType) {
        const report = AuditorAgent.decodeReport(custom.data);

        if (report._tag === "Some") {
          const { stale, outdated, run } = report.value;

          return `${paint("yellow", "★")} ${terminalLabel(report.value.auditor)}: ${stale.length} stale, ${outdated.length} outdated${run ? `, ran ${run.cells.length} (${terminalLabel(run.outcome)})` : ""}`;
        }
      }

      return `${paint("yellow", "★")} ${terminalLabel(custom.type)} ${clip(JSON.stringify(custom.data), 60)}`;
    }

    default:
      return undefined;
  }
}

/** Streams a document's events, or the catalog's without one, until Ctrl-C or until
 * nobody reads them. */
export async function watch(flags: Connect.Flags, workspace?: string): Promise<void> {
  if (workspace === undefined && flags.url === undefined) {
    const found = await Connect.discovered();

    if (found.length === 0) {
      throw new UsageError("No running hosts found.");
    }
  }

  const { target, workspace: id } = await Connect.resolve(flags, workspace);
  const session = Connect.attach(target, id, "mori watch");
  let before = session.state;
  let fresh = new Map<string, string>();

  const stop = session.subscribe((event) => {
    const { state } = session;
    if (state.phase !== "live") {
      before = state;

      return;
    }

    if (event?.event === "ready" && before.phase !== "live") {
      print(
        `${paint("bold", terminalLabel(state.notebook?.name ?? id))} ${paint("dim", `· ${state.cells.size} cells · runtime ${runtimeStatus(state.runtime)} · ${state.attachments.size} attached · Ctrl-C to stop`)}`,
      );
    } else if (event !== null) {
      const text = line(state, before, event);

      if (text !== undefined) {
        print(text);
      }
    }

    const residency = Freshness.residency(state);
    const now = new Map(
      [...Freshness.compute(state)].map(([cellId, cell]) => [
        cellId,
        `${Words.glyph(cell, residency.get(cellId))} ${Words.describe(cell, residency.get(cellId))}`,
      ]),
    );

    for (const [cellId, label] of now) {
      const previous = fresh.get(cellId);

      if (previous !== undefined && previous !== label && event?.event !== "ready") {
        print(
          `  ${paint("cyan", "≈")} ${terminalLabel(AsciiGraph.label(state.cells.get(cellId), cellId))}: ${previous} → ${label}`,
        );
      }
    }

    fresh = now;
    before = state;
  });

  const done = new AbortController();
  try {
    const stopped = await Promise.race([
      Signals.shutdown(done.signal).then(() => false),
      Signals.outputClosed(done.signal).then(() => false),
      session
        .waitFor((state) => state.status === "closed", 2 ** 31 - 1)
        .then(() => true),
    ]);

    if (stopped) {
      const reason = session.error;
      throw new Error(
        reason instanceof Error
          ? reason.message
          : String(reason ?? "The host closed the stream."),
      );
    }
  } catch (error) {
    throw new UsageError(
      `The stream stopped: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    done.abort();
    stop();
    session.close();
  }
}

/** Options of `mori query`. */
export interface QueryFlags extends Connect.Flags {
  /**
   * The id of a cell to keep the query in. Without it, a host that offers scratch
   * execution runs the query without adding a cell, and any other host keeps it in
   * `mori_query`.
   */
  readonly cell?: string | undefined;
  /** Whether to start a runtime when the document has none. */
  readonly start?: boolean | undefined;
}

/**
 * Fails before `query` writes anything when the document has no runtime and `query`
 * may not start one.
 */
function refuseStart(state: Session.NotebookState, flags: QueryFlags) {
  const status = state.runtime?.state.status;

  if (status === "ready" || status === "starting") {
    return;
  }

  if (!(flags.start ?? true)) {
    throw new UsageError(
      "The document has no running runtime. Start one, or run the query without --no-start.",
    );
  }

  if (!Session.permits(state, "runtime.start")) {
    throw new UsageError(
      "The document has no running runtime, and its host does not let clients start one.",
    );
  }
}

/**
 * The code that runs `text`: SQL under a `%%sql` marker in a composite notebook, or in a
 * `mo.sql` cell in a notebook whose host describes its cells as Python. A host that
 * describes no syntax receives the text as typed, as does every other language.
 */
function queryCode(state: Session.NotebookState, text: string) {
  if (Marker.line(text.trimStart()) !== null || !MarimoSyntax.looksLikeSql(text)) {
    return text;
  }
  if (Session.isComposite(state)) {
    return Marker.write("sql", text);
  }
  return Session.language(state) === MarimoSyntax.language
    ? MarimoSyntax.sql(text)
    : text;
}

/**
 * Writes `code` into the cell `cellId` against the revision `state` holds, and returns
 * the version the host gave the cell.
 *
 * A cell another client changed after that revision is left as it is: the edit fails
 * with the host's current record, which the error shows, and running the query again
 * replaces that record on purpose.
 */
async function retain(
  session: Session.NotebookSession,
  state: Session.NotebookState,
  cellId: string,
  code: string,
) {
  const planned = Edit.plan(state, Edit.read(state), [
    state.cells.has(cellId)
      ? { kind: "replace_cell", cell: { id: cellId, code } }
      : { kind: "create_cell", cell: { id: cellId, code } },
  ]);
  if (Result.isFailure(planned)) {
    throw new UsageError(planned.failure.message);
  }
  const edited = await session.client.edit(planned.success.changes);

  if (!edited.ok) {
    const { problem } = edited;
    if (problem._tag === "PreconditionFailedProblem") {
      const current = problem.cell;
      throw new UsageError(
        current === null
          ? `${cellId} changed while mori wrote it, and the document is now at v${problem.document.version}. Run the query again to write it there.`
          : [
              `${cellId} changed while mori wrote it, so mori left it as the host has it at version ${current.version}:`,
              current.code ?? "(the host withholds its code)",
              "Run the query again to replace it.",
            ].join("\n"),
      );
    }
    throw new UsageError(`The host refused the edit: ${problem.title}`);
  }
  // The host may normalize or withhold the code it stores, so the cell version the
  // edit returned says when the stream has caught up.
  const written = edited.data.cells[cellId];

  if (!written) {
    throw new UsageError(`The host did not report ${cellId} after the edit`);
  }
  await session.waitFor(
    (current) => (current.cells.get(cellId)?.version ?? 0) >= written.version,
  );
  return written;
}

/**
 * Runs code and prints its result and lineage.
 *
 * Without `--cell`, a host that offers `runtime.execute` runs it as a scratch
 * execution, which leaves the document unchanged. Otherwise the code goes into a cell
 * that the run names.
 */
export async function query(
  flags: QueryFlags,
  workspace: string,
  text: string,
): Promise<void> {
  const { target } = await Connect.resolve(flags, workspace);
  const session = Connect.attach(target, workspace, "mori query");

  try {
    let state = await session.ready;

    refuseStart(state, flags);
    const code = queryCode(state, text);
    const cellId =
      flags.cell === undefined && Session.permits(state, "runtime.execute")
        ? null
        : (flags.cell ?? "mori_query");
    const written = cellId === null ? null : await retain(session, state, cellId, code);

    const readiness = await Effect.runPromise(
      Session.readyRuntime(session, {
        start: flags.start ?? true,
        timeout: 60_000,
      }).pipe(Effect.result),
    );

    if (readiness._tag === "Failure") {
      throw new UsageError(readiness.failure.message);
    }

    if (readiness.success === null) {
      throw new UsageError("The document has no running runtime.");
    }

    const run =
      cellId === null || written === null
        ? await session.client.execute({ code })
        : await session.client.run({ cells: [{ id: cellId, etag: written.etag }] });

    if (!run.ok) {
      throw new UsageError(`The host refused the run: ${run.problem.title}`);
    }
    const runId = run.data.id;
    const seen = new Map<string, string>();

    const stop = session.subscribe(() => {
      const { state: current } = session;
      for (const execution of current.executions.values()) {
        if (execution.run_id !== runId) {
          continue;
        }

        const status =
          execution.state.status === "completed"
            ? Events.kindOf(execution.state.outcome)
            : execution.state.status;

        if (seen.get(execution.id) === status) {
          continue;
        }
        seen.set(execution.id, status);

        const glyph = glyphs.get(status) ?? "·";

        const who = AsciiGraph.label(
          current.cells.get(execution.cell_id ?? ""),
          execution.cell_id ?? "scratch",
        );

        print(
          `${paint(status === "failed" ? "red" : status === "succeeded" ? "green" : "blue", glyph)} ${terminalLabel(who)} ${terminalLabel(status)}`,
        );
      }
    });

    const settled = await session.settled(runId, 120_000);
    stop();
    state = session.state;

    const execution = [...state.executions.values()].find(
      (candidate) => candidate.run_id === runId && candidate.cell_id === cellId,
    );

    print();

    if (execution === undefined) {
      throw new UsageError(
        `The run ${settled.state.status} without running ${cellId ?? "the query"}.`,
      );
    }

    const failed =
      execution.state.status === "completed" &&
      (execution.state.outcome.kind === "failed" ||
        execution.state.outcome.kind === "cancelled" ||
        execution.state.outcome.kind === "skipped");

    if (
      execution.state.status === "completed" &&
      execution.state.outcome.kind === "failed"
    ) {
      print(paint("red", execution.state.outcome.error.message));

      if (execution.state.outcome.error.traceback) {
        print(media(execution.state.outcome.error.traceback));
      }
    }

    const results = Session.results(state, execution.id);
    const shown = results.output === null ? undefined : Session.shown(results.output);
    const preview = shown?.preview;
    if (preview === undefined) {
      print(media(shown?.media));
    } else {
      const text = await Effect.runPromise(
        session.client.readOutput(preview.id, preview.revision).pipe(Effect.result),
      );
      if (text._tag === "Failure") {
        throw new UsageError(
          "Could not read the full query output. Run the query again.",
        );
      }
      print(media({ mimetype: "text/plain", data: text.success }));
    }

    for (const entry of results.console) {
      print(
        entry.content.kind === "text"
          ? paint(
              entry.content.stream === "stderr" ? "red" : "dim",
              entry.content.text.trimEnd(),
            )
          : media(entry.content.media),
      );
    }

    if (execution.state.status === "completed") {
      const dependsOn = Object.entries(execution.state.depends_on);
      print();
      print(paint("bold", "lineage"));

      if (dependsOn.length === 0) {
        print(paint("dim", "  reads no variables"));
      }

      for (const [name, revision] of dependsOn) {
        if (revision === null) {
          print(`  ${terminalLabel(name)} ${paint("dim", "unbound")}`);
          continue;
        }

        const binder = state.executions.get(revision.execution_id)?.cell_id ?? null;
        print(
          `  ${terminalLabel(name)} ${paint("dim", `← ${binder === null ? revision.execution_id : AsciiGraph.label(state.cells.get(binder), binder)} @ ${revision.execution_id} update ${revision.update}`)}`,
        );
      }
    }

    if (failed) {
      throw new UsageError(
        cellId === null
          ? "The scratch query did not succeed."
          : `The query cell ${cellId} did not succeed.`,
      );
    }
  } finally {
    session.close();
  }
}

/** Options of `mori audit`. */
export interface AuditFlags extends Connect.Flags {
  readonly run?: boolean | undefined;
  readonly start?: boolean | undefined;
  readonly patch?: boolean | undefined;
}

/** Runs the auditor agent against a document and prints its report. */
export async function audit(flags: AuditFlags, workspace?: string): Promise<void> {
  const { target, workspace: id } = await Connect.resolve(flags, workspace);

  const report = await Effect.runPromise(
    AuditorAgent.audit({
      url: target.url,
      fetch: target.fetch,
      notebookId: id,
      run: flags.run,
      start: flags.start,
      patch: flags.patch,
    }),
  );

  print(
    `${paint("bold", "mori audit")} ${paint("dim", `· ${id} · revision ${report.document_etag}`)}`,
  );
  print();
  print(
    table(
      ["CELL", "FRESHNESS", "DETAIL"],
      report.cells.map((cell) => [
        cell.name,
        cell.freshness,
        clip(cell.detail ?? "", 60),
      ]),
    ),
  );
  print();
  print(
    `roots ${report.roots.map(terminalLabel).join(", ") || "none"} · leaves ${report.leaves.map(terminalLabel).join(", ") || "none"}`,
  );

  if (report.cycles.length > 0) {
    print(
      paint(
        "red",
        `cycles ${report.cycles.map((cycle) => cycle.join(" ⇄ ")).join("; ")}`,
      ),
    );
  }

  for (const diagnostic of report.diagnostics) {
    print(
      `${paint(diagnostic.severity === "error" ? "red" : "yellow", "!")} ${terminalLabel(`${diagnostic.cell_id} ${diagnostic.source}/${diagnostic.kind}: ${diagnostic.message}`)}`,
    );
  }

  print(
    report.run === null
      ? paint(
          "dim",
          report.stale.length === 0
            ? "Nothing was stale."
            : `${report.stale.length} stale cells were left as they are.`,
        )
      : `Ran ${report.run.cells.map(terminalLabel).join(", ")} in ${terminalLabel(report.run.run_id)}: ${terminalLabel(report.run.outcome)}.`,
  );

  if (flags.patch && report.summary === null) {
    print(
      "The summary was not written. Check the document syntax, edit permission and concurrent edits.",
    );
  }
  if (report.summary !== null) {
    print(
      `Wrote ${terminalLabel(report.summary.cell_id)} in ${report.summary.attempts} attempt${report.summary.attempts === 1 ? "" : "s"}.`,
    );
  }
}
