/**
 * Implements the agent toolkit against the hosts' streams and operations.
 *
 * Reads come from the notebook stream the agent attaches to, so a result shows the
 * state every other client sees. Writes go through the host's operations with a fresh
 * idempotency key that names the agent, and wait on the same stream for what they
 * caused.
 *
 * @module
 */
import * as Problems from "@marimo-team/host-protocol/Problems";
import type { NotebookStreamEvent, Result as Reply } from "@mori/clients/Client";
import * as Edit from "@mori/clients/Edit";
import * as Session from "@mori/clients/Session";
import { StaleBindingProblem } from "@mori/protocol/Bindings";
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import { StaleRelationProblem } from "@mori/protocol/Relations";
import * as Values from "@mori/protocol/Values";
import type * as Sql from "@mori/protocol/Sql";
import { Effect, Predicate, Result, Schema } from "effect";
import * as Digest from "./Digest.ts";
import * as Failure from "./Failure.ts";
import * as Files from "./Files.ts";
import * as Hosts from "./Hosts.ts";
import * as Instructions from "./Instructions.ts";
import * as Layouts from "./Layouts.ts";
import * as Reads from "./Reads.ts";
import * as Renders from "./Renders.ts";
import { toolkit } from "./Tools.ts";

/** A tool result, checked to be JSON. */
const json = Schema.decodeUnknownSync(Schema.Json);

/** The key reads are recorded under. */
const readKey = (opened: Hosts.Opened) => `${opened.host.url} ${opened.record.id}`;

/** The guide composed for an open notebook. */
export const guideOf = (opened: Hosts.Opened) => {
  const state = opened.session.state;
  return Instructions.compose({
    guides: opened.host.catalog.state.guides.values(),
    projectId: opened.record.project_id,
    languages: Digest.languages(state),
    notebook: state.document?.app_config[Guide.key],
  });
};

/** The guides a host declares for itself and its engines. */
const hostGuides = (entry: Hosts.Host): ReadonlyArray<Guide.Section> =>
  [...entry.catalog.state.guides.values()].filter((guide) => guide.layer !== "project");

/** What notebook_read (`cursor`) shows of one stream event. */
const summarize = (event: NotebookStreamEvent) => {
  switch (event.event) {
    case "cell":
      return {
        id: event.data.cell.id,
        name: event.data.cell.name,
        etag: event.data.cell.etag,
      };
    case "execution":
      return {
        id: event.data.execution.id,
        cell_id: event.data.execution.cell_id,
        run_id: event.data.execution.run_id,
        status: event.data.execution.state.status,
        outcome:
          event.data.execution.state.status === "completed"
            ? event.data.execution.state.outcome.kind
            : null,
      };
    case "run":
      return {
        id: event.data.run.id,
        status: event.data.run.state.status,
        request_id: event.data.request_id ?? null,
      };
    case "document":
      return { etag: event.data.document.etag, order: event.data.document.order };
    case "runtime":
      return { id: event.data.runtime.id, status: event.data.runtime.state.status };
    case "attachment":
      return { kind: event.data.attachment.kind, name: event.data.attachment.name };
    case "mori.binding":
      return event.data["mori.binding"];
    case "marimo.breakpoints":
      return event.data["marimo.breakpoints"];
    case "marimo.configuration":
      return event.data["marimo.configuration"];
    case "custom":
      return event.data.custom;
    case "unknown":
      return { name: event.name, data: event.data };
    default:
      return null;
  }
};

/** Lists one host with its projects, notebooks, and guides. */
const catalog = (entry: Hosts.Host) => {
  const state = entry.catalog.state;
  const runtimes = new Map(
    state.runtimes
      .values()
      .map((runtime) => [runtime.notebook_id, runtime.state.status]),
  );
  const attached = new Map<string, Array<string>>();
  for (const attachment of state.attachments.values()) {
    attached.set(attachment.notebook_id, [
      ...(attached.get(attachment.notebook_id) ?? []),
      attachment.name ?? attachment.kind,
    ]);
  }
  return {
    id: entry.id,
    name: entry.name,
    url: entry.url,
    operations: (state.host?.operations ?? []).join(", "),
    projects: [...state.projects.values()].map((project) => ({
      id: project.id,
      name: project.name,
      root: project.root,
      status: project.status,
    })),
    notebooks: [...state.notebooks.values()].map((record) => ({
      id: record.id,
      name: record.name,
      path: record.path,
      project_id: record.project_id,
      runtime: runtimes.get(record.id) ?? null,
      attached: attached.get(record.id) ?? [],
      operations: record.operations.join(", "),
    })),
    guides: [...state.guides.values()].map((guide) => ({
      id: guide.id,
      layer: guide.layer,
      title: guide.title,
      source: guide.source,
      languages: guide.languages,
    })),
  };
};

/** Collects a notebook stream's events after `cursor` until a run completes or time runs out. */
const collect = (
  opened: Hosts.Opened,
  options: {
    readonly cursor: string;
    readonly run: string | undefined;
    readonly timeout: number;
  },
) =>
  Effect.callback<{
    readonly events: ReadonlyArray<NotebookStreamEvent>;
    readonly reset: boolean;
  }>((resume) => {
    const events: Array<NotebookStreamEvent> = [];
    const stream = opened.host.client
      .notebook(opened.record.id)
      .events({ cursor: options.cursor });
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const finish = (reset: boolean) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(limit);
      clearTimeout(quiet);
      stream.close();
      resume(Effect.succeed({ events, reset }));
    };
    const limit = setTimeout(() => finish(false), options.timeout);
    stream.subscribe(
      (event) => {
        if (event.event === "reset") {
          finish(true);
          return;
        }
        events.push(event);
        if (
          event.event === "run" &&
          event.data.run.id === options.run &&
          event.data.run.state.status === "completed"
        ) {
          finish(false);
        } else if (options.run === undefined) {
          // Without a run to wait for, a burst of changes ends after a quiet spell.
          clearTimeout(quiet);
          quiet = setTimeout(() => finish(false), 250);
        }
      },
      () => finish(false),
    );
    return Effect.sync(() => finish(false));
  });

/** The type every marimo agent message has, which pair's forwarder delivers too. */
const agentMessage = "marimo.agents.message.v1";

/** A host's problem as a tool failure, with what the host holds now when it says. */
const failure = (error: unknown): Failure.Failure => {
  if (Schema.is(Problems.PreconditionFailedProblem)(error)) {
    return Failure.fromProblem(
      error,
      json({
        index: error.index,
        cell:
          error.cell === null
            ? null
            : {
                id: error.cell.id,
                name: error.cell.name,
                etag: error.cell.etag,
                code: error.cell.code,
              },
        order_etag: error.document.order_etag,
        app_config_etag: error.document.app_config_etag,
      }),
    );
  }
  if (Schema.is(Problems.DecisionRequiredProblem)(error)) {
    return Failure.fromProblem(error, json(error.decisions));
  }
  if (Schema.is(StaleBindingProblem)(error)) {
    return Failure.fromProblem(error, json(error.binding));
  }
  if (Schema.is(StaleRelationProblem)(error)) {
    return Failure.fromProblem(error, json({ revision: error.revision }));
  }
  if (
    Predicate.hasProperty(error, "type") &&
    Predicate.hasProperty(error, "title") &&
    Predicate.hasProperty(error, "status") &&
    Predicate.isString(error.type) &&
    Predicate.isString(error.title) &&
    Predicate.isNumber(error.status)
  ) {
    return Failure.fromProblem({
      type: error.type,
      title: error.title,
      status: error.status,
      detail:
        Predicate.hasProperty(error, "detail") && Predicate.isString(error.detail)
          ? error.detail
          : undefined,
    });
  }
  return Failure.unreachable(error);
};

/** Sends a mutation and fails with the host's problem, or `unknown` when no answer came. */
const reply = <A, P>(send: (signal: AbortSignal) => Promise<Reply<A, P>>) =>
  Effect.tryPromise({ try: send, catch: Failure.unknown }).pipe(
    Effect.flatMap((result) =>
      result.ok ? Effect.succeed(result.data) : Effect.fail(failure(result.problem)),
    ),
  );

/** Sends a read and fails with the host's problem. */
const read = <A, E>(effect: Effect.Effect<A, E>) => Effect.mapError(effect, failure);

/** Waits for `predicate` on the notebook's stream, answering whether it held in time. */
const until = (
  opened: Hosts.Opened,
  predicate: Parameters<Hosts.Opened["session"]["waitFor"]>[0],
  timeout: number,
) =>
  Effect.promise(() =>
    opened.session.waitFor(predicate, timeout).then(
      () => true,
      () => false,
    ),
  );

/** The one cell a reference names by id, name, or a variable it defines. */
const cellOf = (opened: Hosts.Opened, reference: string) => {
  const state = opened.session.state;
  const found = Session.named(state, reference);
  return found.length === 1 ? state.cells.get(found[0] ?? "") : undefined;
};

/** Why a reference names no one cell, with what it could have meant. */
const unknownCell = (opened: Hosts.Opened, reference: string) => {
  const state = opened.session.state;
  const found = Session.named(state, reference);
  return found.length > 1
    ? Failure.local(
        "Which cell?",
        `${found.length} cells define \`${reference}\`: ${found.map((id) => state.cells.get(id)?.name ?? id).join(", ")}.`,
        "Name the cell by its id.",
      )
    : Failure.local(
        "Unknown cell",
        Digest.unmatched(state, reference),
        "Call notebook_read for every cell's name and the names it defines.",
      );
};

const unread = (
  what: string,
  next = "Call notebook_read with `cells` naming it, then retry the edit.",
) =>
  Failure.local(
    "Read it first",
    `You have not read ${what} of this notebook, so the edit could replace a change you have not seen.`,
    next,
  );

/** Why the planner refused the agent's changes, as the agent reads it. */
const invalid = (error: Edit.InvalidEditError) => {
  const subject = error.subject ?? "";
  switch (error.reason) {
    case "unknown-cell":
      return Failure.local(
        "Unknown cell",
        error.message,
        "Call notebook_read and name each cell you change by the `id` it lists.",
      );
    case "unread":
      return error.subject === null
        ? unread("the cell order", "Call notebook_read, then retry the edit.")
        : unread(`cell ${subject}`);
    case "withheld-code":
      return Failure.local(
        "The host withholds this cell's code",
        `Cell ${subject} has no readable code to keep.`,
        "Pass the cell's full `code`.",
      );
    case "unknown-parameter":
      return Failure.local(
        "Unknown parameter",
        error.message,
        "Call notebook_read and pass a name from the cell's `parameters` with that cell's `id`.",
      );
    case "parameter-mismatch":
      return Failure.local(
        "The value does not fit",
        error.message,
        "Pass a value of the parameter's kind.",
      );
    case "conflicting-changes":
      return Failure.local(
        "The changes conflict",
        error.message,
        "Change each cell once, leave deleted cells out of `set_order`, and place new cells either with `after` or `before` or in one `set_order`.",
      );
  }
};

/** A catalog column as one line of SQL: its name, type, and constraints. */
const column = (entry: typeof Sql.Column.Type) =>
  [
    entry.name,
    entry.type,
    entry.primary === true ? "primary key" : "",
    entry.required === true && entry.primary !== true ? "not null" : "",
    entry.foreign === undefined ? "" : `references ${entry.foreign}`,
  ]
    .filter((part) => part !== "")
    .join(" ");

/** A run the agent chose not to wait for, and how to follow it. */
const pending = (opened: Hosts.Opened, runId: string, status: string) => ({
  run: { id: runId, status, executions: [] },
  cursor: opened.session.cursor,
  next: "Call notebook_read with this cursor and run to wait for its results.",
});

/** The run's results once it completes, or how to follow it when it outlasts the wait. */
const finished = (opened: Hosts.Opened, runId: string, timeout: number) =>
  Effect.gen(function* () {
    yield* until(
      opened,
      (state) =>
        state.runs.get(runId)?.state.status === "completed" || asking(state, runId),
      timeout,
    );
    const state = opened.session.state;
    const record = state.runs.get(runId);
    if (record === undefined) {
      return {
        run: { id: runId, status: "unknown", executions: [] },
        cursor: opened.session.cursor,
        next: "The run is no longer retained. Call notebook_read for the cells' results.",
      };
    }
    return {
      run: Digest.run(state, record),
      cursor: opened.session.cursor,
      next:
        record.state.status === "completed"
          ? null
          : asking(state, runId)
            ? "The run waits for input. Answer it with notebook_interact (`input`), using an id from the executions' pending_inputs."
            : "The run is still going. Call notebook_read with this cursor and run to wait for it.",
    };
  });

/** What to do about a run that has not completed, or null once it has. */
const followed = (run: { readonly status: string }) =>
  run.status === "completed"
    ? null
    : "The run is still going. Call notebook_read with this cursor and run to wait for it.";

/** Whether one of the run's executions waits for an answer. */
const asking = (state: Hosts.Opened["session"]["state"], runId: string) =>
  state.inputs
    .values()
    .some(
      (input) =>
        input.status === "pending" &&
        state.executions.get(input.execution_id)?.run_id === runId,
    );

/**
 * The runs that started after `before`, once they complete, as one run: the reruns an
 * edit or a binding caused on a host that runs dependents on its own. Null when none
 * started.
 */
const followups = (
  opened: Hosts.Opened,
  before: ReadonlySet<string>,
  timeout: number,
) =>
  Effect.gen(function* () {
    const fresh = (state: typeof opened.session.state) =>
      [...state.runs.values()].filter((run) => !before.has(run.id));
    const started = yield* until(opened, (state) => fresh(state).length > 0, 1500);
    if (!started) {
      return null;
    }
    yield* until(
      opened,
      (state) => fresh(state).every((run) => run.state.status === "completed"),
      timeout,
    );
    const state = opened.session.state;
    return Digest.combined(state, fresh(state));
  });

/**
 * Makes sure the notebook has a ready runtime, starting one when it has none.
 *
 * A host that needs a decision first fails with the decisions it offers.
 */
const ready = (
  opened: Hosts.Opened,
  key: string,
  decisions: Readonly<Record<string, string>> | undefined,
  timeout: number,
) =>
  Effect.gen(function* () {
    const runtime = opened.session.state.runtime;
    if (runtime?.state.status === "ready") {
      return runtime;
    }
    let id = runtime?.id;
    if (runtime === null || runtime.state.status === "ended") {
      if (!opened.record.operations.includes("runtime.start")) {
        return yield* Effect.fail(
          Failure.local(
            "No runtime",
            "The notebook has no runtime and does not permit runtime.start.",
            "Ask someone with access to start it.",
          ),
        );
      }
      const started = yield* reply((signal) =>
        opened.session.client.start(
          decisions === undefined
            ? { signal, idempotencyKey: key }
            : { signal, idempotencyKey: key, decisions: { ...decisions } },
        ),
      );
      id = started.id;
    }
    yield* until(
      opened,
      (state) =>
        state.runtime !== null &&
        state.runtime.id === id &&
        (state.runtime.state.status === "ready" ||
          state.runtime.state.status === "ended"),
      timeout,
    );
    const now = opened.session.state.runtime;
    if (now?.state.status !== "ready") {
      const outcome = now?.state.status === "ended" ? now.state.outcome : null;
      return yield* Effect.fail(
        Failure.local(
          "The runtime did not start",
          outcome?.kind === "failed" && outcome.message !== null
            ? outcome.message
            : `The runtime is ${now?.state.status ?? "gone"}.`,
          'Call notebook_read to see the runtime, then runtime_control with `action: "start"` or `"restart"`.',
        ),
      );
    }
    return now;
  });

/** The project a reference names on a host, or its only project. */
const projectOf = (host: Hosts.Host, reference: string | undefined) => {
  const projects = [...host.catalog.state.projects.values()];
  const found =
    reference === undefined
      ? projects.length === 1
        ? projects[0]
        : undefined
      : projects.find(
          (project) => project.id === reference || project.name === reference,
        );
  return found === undefined
    ? Effect.fail(
        Failure.local(
          "Which project?",
          reference === undefined
            ? `Host ${host.id} has ${projects.length} projects.`
            : `Host ${host.id} has no project ${reference}.`,
          "Pass `project` with an id or name from catalog.",
        ),
      )
    : Effect.succeed(found);
};

/**
 * Implements every tool against {@link Hosts.Service} and {@link Reads.Service},
 * rendering through {@link Renders.Service} and keeping files and layout files
 * through {@link Files.Service} and {@link Layouts.Service}.
 */
export const layer = toolkit.toLayer(
  Effect.gen(function* () {
    const service = yield* Hosts.Service;
    const reads = yield* Reads.Service;
    const renders = yield* Renders.Service;
    const files = yield* Files.Service;
    const layouts = yield* Layouts.Service;

    // A reset on a notebook's stream means the host lost what the agent read of it,
    // so the agent forgets those etags and its next edit asks for a fresh read.
    const watched = new WeakSet<Hosts.Opened["session"]>();
    const hosts: typeof service = {
      ...service,
      open: (target) =>
        Effect.tap(service.open(target), (opened) =>
          Effect.sync(() => {
            if (watched.has(opened.session)) {
              return;
            }
            watched.add(opened.session);
            const key = readKey(opened);
            opened.session.subscribe((_state, event) => {
              if (event?.event === "reset") {
                Effect.runSync(reads.forget(key));
              }
            });
          }),
        ),
    };

    /** Returns guide sections and records them as given to the agent. */
    const give = (sections: ReadonlyArray<Instructions.Section>) =>
      Effect.as(reads.see(sections.map(Reads.sectionKey)), {
        sections: sections.map((section) => section.title),
        text: Guide.markdown(sections),
      });

    /**
     * Replaces app config keys through `mori.notebook.configure`, records the new etag
     * as read, and waits until the stream shows the change.
     */
    const configure = (
      opened: Hosts.Opened,
      base: string,
      set: Readonly<Record<string, Schema.Json | null>>,
    ) =>
      Effect.gen(function* () {
        const accepted = yield* reply((signal) =>
          opened.session.client.configure(
            { base_etag: base, set },
            { signal, idempotencyKey: hosts.key() },
          ),
        );
        yield* reads.record(readKey(opened), {
          appConfig: accepted.document.app_config_etag,
        });
        yield* until(
          opened,
          (state) => (state.document?.version ?? 0) >= accepted.document.version,
          5000,
        );
        const saved =
          !opened.record.operations.includes("notebook.save") ||
          accepted.document.saved_etag === accepted.document.etag;
        return { document: accepted.document, saved };
      });

    return toolkit.of({
      catalog: ({ host: only, notebook, guide, include_sources }) =>
        Effect.gen(function* () {
          if (guide === true) {
            if (notebook !== undefined) {
              if (only === undefined) {
                return yield* Effect.fail(
                  Failure.local(
                    "Which host?",
                    `Notebook ${notebook} needs its host.`,
                    "Pass `host` with the notebook, as catalog lists them.",
                  ),
                );
              }
              const opened = yield* hosts.open({ host: only, notebook });
              return json(yield* give(guideOf(opened).sections));
            }
            if (only !== undefined) {
              return json(yield* give(hostGuides(yield* hosts.host(only))));
            }
            const found = yield* hosts.hosts;
            const given = yield* give([Instructions.instructions]);
            return json({
              ...given,
              hosts: found.hosts.map((entry) => ({
                host: entry.id,
                guides: hostGuides(entry).map((item) => item.title),
              })),
              next: "Call catalog with `guide: true`, a host, and a notebook before you change that notebook.",
            });
          }

          const found = yield* hosts.hosts;
          const selected = found.hosts.filter(
            (entry) => only === undefined || entry.id === only,
          );
          const listed = yield* Effect.forEach(selected, (entry) =>
            Effect.gen(function* () {
              const base = catalog(entry);
              if (include_sources !== true) {
                return base;
              }
              const projects = yield* Effect.forEach(base.projects, (proj) =>
                Effect.gen(function* () {
                  const raw = entry.catalog.state.projects.get(proj.id);
                  const ops = raw?.operations ?? [];
                  const sources = ops.includes("mori.sql.sources")
                    ? yield* reply((signal) =>
                        entry.client.sqlSources(proj.id, { signal }),
                      ).pipe(Effect.orElseSucceed(() => null))
                    : null;
                  const formats = ops.includes("mori.files.formats")
                    ? yield* reply((signal) =>
                        entry.client.fileFormats(proj.id, { signal }),
                      ).pipe(Effect.orElseSucceed(() => null))
                    : null;
                  return {
                    ...proj,
                    sql_sources: sources,
                    import_formats: formats,
                  };
                }),
              );
              return { ...base, projects };
            }),
          );
          return json({
            hosts: listed,
            unreachable: found.unreachable,
            next: "Call notebook_read with a host id and a notebook's id or path.",
          });
        }),

      notebook_read: ({
        host,
        notebook,
        cells,
        full,
        cursor,
        run,
        timeout_ms,
        output,
      }) =>
        Effect.gen(function* () {
          const opened = yield* hosts.open({ host, notebook });

          if (output !== undefined) {
            const text = yield* read(
              opened.session.client.readOutput(output.output_id, output.revision),
            );
            return json({ text });
          }

          if (cursor !== undefined) {
            const collected = yield* collect(opened, {
              cursor,
              run,
              timeout: timeout_ms ?? 10_000,
            });
            if (collected.reset) {
              yield* reads.forget(readKey(opened));
              return json({
                reset: true,
                events: [],
                cursor: opened.session.cursor,
                next: "The host could not resume from the cursor, so your earlier reads no longer hold. Call notebook_read without `cursor` for the current state, then follow from `cursor`.",
              });
            }
            if (run !== undefined) {
              yield* Effect.promise(() =>
                opened.session
                  .waitFor(
                    (state) => state.runs.get(run)?.state.status === "completed",
                    2000,
                  )
                  .catch(() => undefined),
              );
            }
            const record =
              run === undefined ? undefined : opened.session.state.runs.get(run);
            return json({
              events: collected.events.map((event) => ({
                event: event.event,
                id: event.id ?? null,
                data: summarize(event),
              })),
              run:
                record === undefined ? null : Digest.run(opened.session.state, record),
              cursor:
                collected.events.findLast((event) => event.id !== undefined)?.id ??
                cursor,
            });
          }

          const state = opened.session.state;
          const ids: Array<string> = [];
          for (const reference of cells ?? []) {
            const found = Session.named(state, reference);
            if (found.length === 0) {
              return yield* Effect.fail(unknownCell(opened, reference));
            }
            ids.push(...found);
          }
          const digest = Digest.notebook(state, { cells: ids, full });
          // A read records the etag of each cell whose code it showed, and of each
          // cell whose source parameters the overview showed for set_parameter.
          yield* reads.record(readKey(opened), {
            cells: Object.fromEntries(
              digest.cells.flatMap((cell) => {
                const etag = state.cells.get(cell.id)?.etag;
                return etag === undefined ||
                  (!("code" in cell) && cell.parameters.length === 0)
                  ? []
                  : [[cell.id, etag]];
              }),
            ),
            order: state.document?.order_etag,
            appConfig: state.document?.app_config_etag,
          });
          const canvas = opened.record.operations.includes("mori.notebook.configure")
            ? digest.canvas
            : ((yield* layouts.read(opened)) ?? digest.canvas);
          const seen = yield* reads.seen;
          const sections = guideOf(opened).sections;
          const unseen = sections.filter(
            (section) => !seen.has(Reads.sectionKey(section)),
          );
          const given = yield* give(unseen);
          const { notebook: record, ...rest } = digest;
          return json({
            host: opened.host.id,
            notebook: record,
            guide: {
              text: unseen.length === 0 ? null : given.text,
              already_read: sections.flatMap((section) =>
                unseen.includes(section) ? [] : [section.title],
              ),
            },
            ...rest,
            canvas,
            cursor: opened.session.cursor,
          });
        }),

      data_query: ({
        host,
        notebook,
        table,
        variable,
        catalog: sqlCatalog,
        preview_sql,
      }) =>
        Effect.gen(function* () {
          const modes = [table, variable, sqlCatalog, preview_sql].filter(
            (mode) => mode !== undefined,
          ).length;
          if (modes !== 1) {
            return yield* Effect.fail(
              Failure.local(
                "Pick one query target",
                "Pass exactly one of `table`, `variable`, `catalog`, or `preview_sql`.",
                "Specify one target and call data_query again.",
              ),
            );
          }
          const opened = yield* hosts.open({ host, notebook });

          if (table !== undefined) {
            if (table.selection_sql !== undefined) {
              return json(
                yield* read(
                  opened.session.client.sqlSelectionQuery(
                    table.execution_id,
                    table.revision,
                    table.selection_sql,
                  ),
                ),
              );
            }
            return json(
              yield* read(
                opened.session.client.queryRelation(
                  table.execution_id,
                  table.revision,
                  table.query ?? { kind: "page", offset: 0, limit: 50 },
                ),
              ),
            );
          }

          if (variable !== undefined) {
            const bound = [...opened.session.state.variables.values()].findLast(
              (entry) => entry.name === variable.name,
            );
            if (bound === undefined) {
              return yield* Effect.fail(
                Failure.local(
                  "Unknown variable",
                  `No cell has bound ${variable.name}.`,
                  "Run the cell that defines it, then retry.",
                ),
              );
            }
            const response = yield* read(
              opened.session.client.readValue(
                variable.name,
                bound.revision,
                `${Values.mediaTypes.json}, ${Values.mediaTypes.arrow};q=0.9`,
              ),
            );
            if (!response.ok) {
              const body: unknown = yield* Effect.promise(() => response.json());
              return yield* Effect.fail(failure(body));
            }
            if (
              response.headers.get("content-type")?.startsWith(Values.mediaTypes.arrow)
            ) {
              const bytes = yield* Effect.promise(() => response.arrayBuffer());
              const sliced = Digest.arrow(
                new Uint8Array(bytes),
                variable.offset ?? 0,
                variable.limit ?? 50,
              );
              return json({
                name: variable.name,
                revision: bound.revision,
                value: sliced.rows,
                table: {
                  columns: sliced.columns,
                  rows: sliced.count,
                  offset: variable.offset ?? 0,
                },
              });
            }
            const body: unknown = yield* Effect.promise(() => response.json());
            return json({
              name: variable.name,
              revision: bound.revision,
              value: body,
              table: null,
            });
          }

          if (sqlCatalog !== undefined) {
            if (sqlCatalog.reference !== undefined) {
              if (sqlCatalog.revision === undefined) {
                return yield* Effect.fail(
                  Failure.local(
                    "Missing catalog revision",
                    "Querying a catalog relation by `reference` also requires `revision`.",
                    "Read the relation's `reference` and `revision` with data_query (`catalog: { relations: [...] }`).",
                  ),
                );
              }
              return json(
                yield* read(
                  opened.session.client.querySqlCatalog({
                    reference: sqlCatalog.reference,
                    revision: sqlCatalog.revision,
                    query: sqlCatalog.query ?? { kind: "page", offset: 0, limit: 50 },
                  }),
                ),
              );
            }

            const schema = yield* reply((signal) =>
              opened.session.client.sqlCatalog({ signal }),
            );
            const named = schema.relations.map((relation) => ({
              relation,
              name:
                relation.schema === "main"
                  ? relation.name
                  : `${relation.schema}.${relation.name}`,
            }));
            const wantedList = sqlCatalog.relations;
            if (wantedList === undefined || wantedList.length === 0) {
              return json({
                dialect: schema.dialect,
                version: schema.version,
                relations: named.map(({ relation, name }) => ({
                  name,
                  kind: relation.kind,
                  columns: relation.columns.map((entry) => entry.name).join(", "),
                  cell: relation.cell?.id ?? null,
                })),
                next: "Pass `catalog: { relations: [...] }` for column types, view definitions, and the reference and revision to query rows with, or write a cell that selects from one.",
              });
            }
            const chosen: Array<(typeof named)[number]> = [];
            for (const wanted of wantedList) {
              const matches = named.filter(
                ({ relation, name }) =>
                  name === wanted ||
                  relation.reference === wanted ||
                  relation.name === wanted,
              );
              const exact = matches.find(({ name }) => name === wanted);
              const found = exact ?? (matches.length === 1 ? matches[0] : undefined);
              if (found === undefined) {
                return yield* Effect.fail(
                  Failure.local(
                    matches.length === 0 ? "Unknown relation" : "Which relation?",
                    matches.length === 0
                      ? `The catalog has no relation ${wanted}.`
                      : `${wanted} names ${matches.map(({ name }) => name).join(" and ")}.`,
                    "Call data_query with `catalog: {}` for every relation's name.",
                  ),
                );
              }
              if (!chosen.includes(found)) {
                chosen.push(found);
              }
            }
            const { taken, rest } = Digest.page(
              chosen.map(({ relation, name }) => ({
                name,
                kind: relation.kind,
                columns: relation.columns.map(column).join(", "),
                definition: relation.kind === "view" ? relation.definition : null,
                reference: relation.reference,
                revision: relation.revision ?? null,
                cell: relation.cell?.id ?? null,
              })),
            );
            return json({
              dialect: schema.dialect,
              version: schema.version,
              relations: taken,
              more: rest.map((relation) => relation.name),
              next:
                rest.length === 0
                  ? "Query a relation's rows with data_query (`catalog: { reference, revision }`), or write a cell that selects from it."
                  : `${rest.length} more did not fit. Call data_query with \`catalog: { relations: <more> }\` for them.`,
            });
          }

          const preview = yield* reply((signal) =>
            opened.session.client.previewSqlDraft(preview_sql ?? "", { signal }),
          );
          return json({ output: Digest.media(preview) });
        }),

      notebook_render: ({ host, notebook, ...request }) =>
        Effect.gen(function* () {
          const opened = yield* hosts.open({ host, notebook });
          const rendered = yield* renders.render(
            opened.host,
            { notebook: opened.record.id, ...request },
            { name: hosts.name, identity: hosts.identity },
          );
          return json({ ...rendered.render, data: rendered.data });
        }),

      notebook_edit: ({
        host,
        notebook,
        changes,
        run,
        timeout_ms,
        canvas,
        guide,
        config,
        base_etag,
        breakpoints,
        host_config,
      }) =>
        Effect.gen(function* () {
          const hasConfig =
            guide !== undefined ||
            (config !== undefined && Object.keys(config).length > 0);
          if (
            changes === undefined &&
            canvas === undefined &&
            !hasConfig &&
            breakpoints === undefined &&
            host_config === undefined
          ) {
            return yield* Effect.fail(
              Failure.local(
                "Nothing to edit",
                "Pass at least one of `changes`, `canvas`, `guide`, `config`, `breakpoints`, or `host_config`.",
                "Specify what to change and call notebook_edit again.",
              ),
            );
          }

          const opened = yield* hosts.open({ host, notebook });
          const summary: Record<string, Schema.Json> = {};
          const notes: Array<string> = [];
          let saved: boolean | undefined;

          if (changes !== undefined) {
            const planned = Edit.plan(
              opened.session.state,
              yield* reads.get(readKey(opened)),
              changes,
            );
            if (Result.isFailure(planned)) {
              return yield* Effect.fail(invalid(planned.failure));
            }
            const request = planned.success.changes;
            const touched = request.flatMap((change) =>
              change.kind === "create_cell" || change.kind === "replace_cell"
                ? [change.cell.id]
                : [],
            );
            const before = new Set(opened.session.state.runs.keys());
            const accepted = yield* reply((signal) =>
              opened.session.client.edit(request, {
                signal,
                idempotencyKey: hosts.key(),
              }),
            );
            yield* reads.record(readKey(opened), {
              cells: Object.fromEntries(
                Object.entries(accepted.cells).map(([id, version]) => [
                  id,
                  version?.etag ?? null,
                ]),
              ),
              order: accepted.document.order_etag,
              appConfig: accepted.document.app_config_etag,
            });
            yield* until(
              opened,
              (state) => (state.document?.version ?? 0) >= accepted.document.version,
              5000,
            );
            const cells = touched.flatMap((id) => {
              const version = accepted.cells[id];
              return version === null || version === undefined
                ? []
                : [{ id, name: cellOf(opened, id)?.name ?? "_", etag: version.etag }];
            });
            const unsaved =
              opened.record.operations.includes("notebook.save") &&
              accepted.document.saved_etag !== accepted.document.etag;
            saved = !unsaved;
            const described = Session.describe(opened.session.state);
            const manual = cells.filter(
              (entry) => described.get(entry.id)?.manual === true,
            );
            const runnable = cells.filter((entry) => !manual.includes(entry));
            const held =
              run === true && manual.length > 0
                ? `${manual.map((entry) => entry.name).join(", ")} ${manual.length === 1 ? "is" : "are"} manual, so the edit did not run ${manual.length === 1 ? "it" : "them"}. Name ${manual.length === 1 ? "it" : "them"} in notebook_run when the person asked for that change.`
                : "";

            summary.cells = json(cells);
            if (run === true && runnable.length > 0) {
              yield* ready(opened, hosts.key(), undefined, timeout_ms ?? 60_000);
              const started = yield* reply((signal) =>
                opened.session.client.run({
                  cells: runnable.map((entry) => ({ id: entry.id, etag: entry.etag })),
                  signal,
                  idempotencyKey: hosts.key(),
                }),
              );
              const result = yield* finished(opened, started.id, timeout_ms ?? 60_000);
              summary.run = json(result.run);
              summary.cursor = result.cursor ?? null;
              if (result.next !== null) {
                notes.push(result.next);
              }
              if (held !== "") {
                notes.push(held);
              }
            } else if (held !== "") {
              summary.run = null;
              summary.cursor = opened.session.cursor ?? null;
              notes.push(held);
            } else {
              const rerun = yield* followups(opened, before, timeout_ms ?? 60_000);
              summary.run = rerun === null ? null : json(rerun);
              summary.cursor = opened.session.cursor ?? null;
              notes.push(
                rerun === null
                  ? "Run the changed cells with notebook_run to see their results."
                  : (followed(rerun) ?? "The host ran the changed cells on its own."),
              );
            }
          }

          if (canvas !== undefined) {
            if (!opened.record.operations.includes("mori.notebook.configure")) {
              const written = yield* layouts.edit(opened, (current) =>
                Canvas.apply(current, canvas),
              );
              summary.canvas = json(written.canvas);
              summary.stored = written.stored;
            } else {
              for (let attempt = 0; ; attempt++) {
                const document = opened.session.state.document;
                const sent = document?.app_config_etag ?? "*";
                const patched = Canvas.apply(
                  Canvas.read(document?.app_config ?? {}),
                  canvas,
                );
                const outcome = yield* Effect.result(
                  configure(opened, sent, { [Canvas.key]: json(patched) }),
                );
                if (outcome._tag === "Success") {
                  summary.canvas = json(
                    Canvas.read(outcome.success.document.app_config),
                  );
                  saved = outcome.success.saved;
                  break;
                }
                if (attempt >= 4 || outcome.failure.problem.status !== 412) {
                  return yield* Effect.fail(outcome.failure);
                }
                yield* until(
                  opened,
                  (state) => state.document?.app_config_etag !== sent,
                  2000,
                );
              }
            }
          }

          if (hasConfig) {
            const keys = new Map<string, Schema.Json | null>(
              Object.entries(config ?? {}),
            );
            if (guide !== undefined) {
              keys.set(Guide.key, guide);
            }
            const base = base_etag ?? (yield* reads.get(readKey(opened))).appConfig;
            if (base === null) {
              return yield* Effect.fail(
                unread("the app config", "Call notebook_read, then retry the edit."),
              );
            }
            const accepted = yield* configure(opened, base, Object.fromEntries(keys));
            summary.guide = json(accepted.document.app_config[Guide.key] ?? null);
            saved = accepted.saved;
          }

          if (breakpoints !== undefined) {
            const resolved: Record<string, ReadonlyArray<number>> = {};
            for (const [reference, lines] of Object.entries(breakpoints)) {
              const found = cellOf(opened, reference);
              if (found === undefined) {
                return yield* Effect.fail(unknownCell(opened, reference));
              }
              resolved[found.id] = lines;
            }
            summary.breakpoints = json(
              yield* reply((signal) =>
                opened.session.client.replaceBreakpoints(resolved, {
                  signal,
                  idempotencyKey: hosts.key(),
                }),
              ),
            );
          }

          if (host_config !== undefined) {
            summary.configuration = json(
              yield* reply((signal) =>
                opened.session.client.setConfiguration(host_config, {
                  signal,
                  idempotencyKey: hosts.key(),
                }),
              ),
            );
          }

          if (saved !== undefined) {
            summary.saved = saved;
            if (!saved) {
              notes.push("Call notebook_save when your change is done.");
            }
          }
          summary.next = notes.join(" ").trim() || null;
          return json(summary);
        }),

      notebook_interact: ({
        host,
        notebook,
        binding,
        input,
        message,
        to,
        event,
        timeout_ms,
      }) =>
        Effect.gen(function* () {
          const modes = [
            binding,
            input,
            message !== undefined || event !== undefined ? true : undefined,
          ].filter((mode) => mode !== undefined).length;
          if (modes !== 1) {
            return yield* Effect.fail(
              Failure.local(
                "Pick one interaction",
                "Pass one of `binding`, `input`, or `message`/`event`.",
                "Specify one interaction and call notebook_interact again.",
              ),
            );
          }
          const opened = yield* hosts.open({ host, notebook });

          if (binding !== undefined) {
            const timeout = timeout_ms ?? 60_000;
            if (
              binding.runtime_id === undefined &&
              !opened.session.state.bindings.has(binding.id) &&
              opened.session.state.runtime?.state.status !== "ready"
            ) {
              yield* ready(opened, hosts.key(), undefined, timeout);
              yield* until(opened, (state) => state.bindings.has(binding.id), 5000);
            }
            const current = opened.session.state.bindings.get(binding.id);
            const runtime = binding.runtime_id ?? current?.runtime_id;
            const at = binding.revision ?? current?.revision;
            if (runtime === undefined || at === undefined) {
              const published = [...opened.session.state.bindings.keys()];
              return yield* Effect.fail(
                Failure.local(
                  "Unknown binding",
                  published.length === 0
                    ? `The notebook's runtime publishes no bindings, so it has no ${binding.id}.`
                    : `The notebook's runtime publishes ${published.join(", ")}, and no ${binding.id}.`,
                  "Pass a binding id from `bindings` in notebook_read.",
                ),
              );
            }
            const before = new Set(opened.session.state.runs.keys());
            const declared = Digest.boundInRuntime(opened.session.state, binding.id);
            const committed = yield* reply((signal) =>
              opened.session.client.commitBinding(
                binding.id,
                { runtime_id: runtime, revision: at, value: binding.value },
                { signal, idempotencyKey: hosts.key() },
              ),
            );
            const downstream = declared
              ? []
              : Digest.downstream(opened.session.state, binding.id);
            if (downstream.length > 0) {
              const started = yield* reply((signal) =>
                opened.session.client.run({
                  cells: downstream.map((id) => ({ id })),
                  signal,
                  idempotencyKey: hosts.key(),
                }),
              );
              const result = yield* finished(opened, started.id, timeout);
              return json({
                binding: committed,
                run: result.run,
                cursor: result.cursor,
                next: result.next,
              });
            }
            const rerun = yield* followups(opened, before, timeout);
            return json({
              binding: committed,
              run: rerun,
              cursor: opened.session.cursor,
              next:
                rerun === null
                  ? `No cell reads ${binding.id} in this runtime, so none reran.`
                  : followed(rerun),
            });
          }

          if (input !== undefined) {
            const asked = opened.session.state.inputs.get(input.id);
            const answered = yield* reply((signal) =>
              opened.session.client.input(
                input.id,
                { value: input.value },
                { signal, idempotencyKey: hosts.key() },
              ),
            );
            const runId =
              asked === undefined
                ? null
                : (opened.session.state.executions.get(asked.execution_id)?.run_id ??
                  null);
            if (input.wait === false || runId === null) {
              return json({ input: answered, cursor: opened.session.cursor });
            }
            yield* until(
              opened,
              (state) => state.inputs.get(input.id)?.status !== "pending",
              5000,
            );
            const result = yield* finished(opened, runId, timeout_ms ?? 60_000);
            return json({ input: answered, ...result });
          }

          const payload =
            event === undefined
              ? {
                  type: agentMessage,
                  data: {
                    message: message ?? "",
                    to: to ?? null,
                    sender: hosts.name,
                  },
                }
              : { type: event.type, data: event.data ?? null };
          yield* reply((signal) =>
            opened.session.client.emit(payload, {
              signal,
              idempotencyKey: hosts.key(),
            }),
          );
          return json({ sent: payload });
        }),

      notebook_run: ({ host, notebook, cells, code, wait, timeout_ms }) =>
        Effect.gen(function* () {
          if (cells !== undefined && code !== undefined) {
            return yield* Effect.fail(
              Failure.local(
                "Pass cells or code, not both",
                "notebook_run either runs notebook cells or evaluates scratch code.",
                "Pass `cells` (or omit both for stale cells) or pass `code`.",
              ),
            );
          }
          const opened = yield* hosts.open({ host, notebook });

          if (code !== undefined) {
            yield* ready(opened, hosts.key(), undefined, timeout_ms ?? 60_000);
            const started = yield* reply((signal) =>
              opened.session.client.execute({
                code,
                signal,
                idempotencyKey: hosts.key(),
              }),
            );
            if (wait === false) {
              return json(pending(opened, started.id, started.state.status));
            }
            return json(yield* finished(opened, started.id, timeout_ms ?? 60_000));
          }

          const readState = yield* reads.get(readKey(opened));
          const requested: Array<{ readonly id: string; readonly etag?: string }> = [];
          const named = cells ?? Digest.stale(opened.session.state);
          if (named.length === 0) {
            return json({
              run: null,
              next: "Every cell is current. Name the cells to run them again.",
            });
          }
          for (const reference of named) {
            const found = cellOf(opened, reference);
            if (found === undefined) {
              return yield* Effect.fail(unknownCell(opened, reference));
            }
            const etag = readState.cells[found.id];
            requested.push(
              etag === undefined ? { id: found.id } : { id: found.id, etag },
            );
          }
          yield* ready(opened, hosts.key(), undefined, timeout_ms ?? 60_000);
          const started = yield* reply((signal) =>
            opened.session.client.run({
              cells: requested,
              signal,
              idempotencyKey: hosts.key(),
            }),
          );
          if (wait === false) {
            return json(pending(opened, started.id, started.state.status));
          }
          return json(yield* finished(opened, started.id, timeout_ms ?? 60_000));
        }),

      runtime_control: ({ host, notebook, action, run_id, decisions, timeout_ms }) =>
        Effect.gen(function* () {
          const opened = yield* hosts.open({ host, notebook });
          switch (action) {
            case "start": {
              const runtime = yield* ready(
                opened,
                hosts.key(),
                decisions,
                timeout_ms ?? 60_000,
              );
              return json({
                runtime: { id: runtime.id, status: runtime.state.status },
              });
            }
            case "stop": {
              const stopped = yield* reply((signal) =>
                opened.session.client.stop({ signal, idempotencyKey: hosts.key() }),
              );
              yield* until(
                opened,
                (state) =>
                  state.runtime?.id !== stopped.id ||
                  state.runtime.state.status === "ended",
                15_000,
              );
              return json({
                runtime: {
                  id: stopped.id,
                  status: opened.session.state.runtime?.state.status ?? "ended",
                },
              });
            }
            case "restart": {
              const replacement = yield* reply((signal) =>
                opened.session.client.restart({ signal, idempotencyKey: hosts.key() }),
              );
              yield* until(
                opened,
                (state) =>
                  state.runtime !== null &&
                  state.runtime.id === replacement.id &&
                  (state.runtime.state.status === "ready" ||
                    state.runtime.state.status === "ended"),
                timeout_ms ?? 60_000,
              );
              return json({
                runtime: {
                  id: replacement.id,
                  status: opened.session.state.runtime?.state.status ?? "unknown",
                },
              });
            }
            case "interrupt": {
              const runtime = yield* reply((signal) =>
                opened.session.client.interrupt({
                  signal,
                  idempotencyKey: hosts.key(),
                }),
              );
              return json({
                runtime: { id: runtime.id, status: runtime.state.status },
              });
            }
            case "cancel": {
              if (run_id === undefined) {
                return yield* Effect.fail(
                  Failure.local(
                    "Missing run_id",
                    'runtime_control with `action: "cancel"` requires `run_id`.',
                    "Pass the `run_id` of the running execution to cancel.",
                  ),
                );
              }
              const cancelled = yield* reply((signal) =>
                opened.session.client.cancel({
                  runId: run_id,
                  signal,
                  idempotencyKey: hosts.key(),
                }),
              );
              return json({
                run: { id: cancelled.id, status: cancelled.state.status },
              });
            }
          }
        }),

      notebook_save: ({ host, notebook, decisions }) =>
        Effect.gen(function* () {
          const opened = yield* hosts.open({ host, notebook });
          const etag = opened.session.state.document?.etag ?? "*";
          const saved = yield* reply((signal) =>
            opened.session.client.save(
              decisions === undefined
                ? { signal, idempotencyKey: hosts.key(), ifMatch: `"${etag}"` }
                : {
                    signal,
                    idempotencyKey: hosts.key(),
                    ifMatch: `"${etag}"`,
                    decisions: { ...decisions },
                  },
            ),
          );
          return json({
            saved: saved.document.saved_etag === saved.document.etag,
            document: {
              etag: saved.document.etag,
              saved_etag: saved.document.saved_etag,
            },
          });
        }),

      notebook_create: ({ host, project, path, name, join, import_file }) =>
        Effect.gen(function* () {
          const found = yield* hosts.host(host);
          const target = yield* projectOf(found, project);
          if (join !== undefined) {
            const created = yield* reply((signal) =>
              found.client.sqlJoin(target.id, join.left, join.right, {
                signal,
                idempotencyKey: hosts.key(),
              }),
            );
            return json({ notebook: created });
          }
          if (import_file !== undefined) {
            const file = yield* files.read(import_file.path);
            const created = yield* reply((signal) =>
              found.client.importFile(
                target.id,
                import_file.filename ?? file.name,
                file.bytes,
                {
                  signal,
                  idempotencyKey: hosts.key(),
                },
              ),
            );
            return json({ notebook: created });
          }
          const request =
            path === undefined
              ? name === undefined
                ? { project_id: target.id }
                : { project_id: target.id, name }
              : name === undefined
                ? { project_id: target.id, path }
                : { project_id: target.id, path, name };
          const created = yield* reply((signal) =>
            found.client.createNotebook(request, {
              signal,
              idempotencyKey: hosts.key(),
            }),
          );
          yield* Effect.ignore(
            Effect.tryPromise(() =>
              found.catalog.waitFor((state) => state.notebooks.has(created.id)),
            ),
          );
          return json({
            notebook: created,
            next: "Call notebook_read with its id to start working in it.",
          });
        }),

      notebook_manage: ({ host, notebook, action, path, name, export: exp }) =>
        Effect.gen(function* () {
          const opened = yield* hosts.open({ host, notebook });
          switch (action) {
            case "rename": {
              const request =
                path === undefined
                  ? { name: name ?? opened.record.name }
                  : name === undefined
                    ? { path }
                    : { path, name };
              const updated = yield* reply((signal) =>
                opened.session.client.update(request, {
                  signal,
                  idempotencyKey: hosts.key(),
                }),
              );
              return json({ notebook: updated });
            }
            case "open": {
              const shown = yield* reply((signal) =>
                opened.session.client.open({ signal, idempotencyKey: hosts.key() }),
              );
              return json(shown);
            }
            case "export": {
              if (exp === undefined) {
                return yield* Effect.fail(
                  Failure.local(
                    "Missing export options",
                    'notebook_manage with `action: "export"` requires `export` (`execution_id`, `revision`, `path`).',
                    "Pass `export` with a result's table identity and destination path.",
                  ),
                );
              }
              const response = yield* read(
                opened.session.client.exportRelation(
                  exp.execution_id,
                  exp.revision,
                  exp.columns === undefined ? {} : { columns: [...exp.columns] },
                ),
              );
              const bytes = yield* Effect.promise(() => response.arrayBuffer());
              const written = yield* files.write(exp.path, new Uint8Array(bytes));
              return json({ path: written, bytes: bytes.byteLength });
            }
          }
        }),

      notebook_delete: ({ host, notebook }) =>
        Effect.gen(function* () {
          const opened = yield* hosts.open({ host, notebook });
          yield* reply((signal) =>
            opened.session.client.delete({ signal, idempotencyKey: hosts.key() }),
          );
          return json({ deleted: opened.record.id });
        }),
    });
  }),
);
