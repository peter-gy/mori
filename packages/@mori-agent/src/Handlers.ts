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
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Problems from "@marimo-team/host-protocol/Problems";
import type { NotebookStreamEvent, Result } from "@mori/clients/Client";
import { StaleBindingProblem } from "@mori/protocol/Bindings";
import * as Canvas from "@mori/protocol/Canvas";
import * as Guide from "@mori/protocol/Guide";
import { StaleRelationProblem } from "@mori/protocol/Relations";
import * as Values from "@mori/protocol/Values";
import * as Syntax from "@mori/protocol/Syntax";
import type { Change as ProtocolChange } from "@mori/protocol/Schemas";
import type * as Sql from "@mori/protocol/Sql";
import { Effect, Layer, Predicate, Schema } from "effect";
import * as Digest from "./Digest.ts";
import * as Failure from "./Failure.ts";
import * as Hosts from "./Hosts.ts";
import * as Layouts from "./Layouts.ts";
import * as Reads from "./Reads.ts";
import * as Renders from "./Renders.ts";
import { toolkit } from "./Tools.ts";
import type { Change } from "./Tools.ts";

/** A tool result, checked to be JSON. */
const json = Schema.decodeUnknownSync(Schema.Json);

/** The key reads are recorded under. */
const readKey = (opened: Hosts.Opened) => `${opened.host.url} ${opened.record.id}`;

/** The guide composed for an open notebook. */
export const guideOf = (opened: Hosts.Opened) => {
  const state = opened.session.state;
  return Guide.compose({
    guides: opened.host.catalog.state.guides.values(),
    projectId: opened.record.project_id,
    languages: Digest.languages(state),
    notebook: state.document?.app_config[Guide.key],
  });
};

/** Guide sections as one Markdown document. */
const markdown = (sections: ReadonlyArray<Guide.Section>) =>
  sections
    .map(
      (section) => `## ${section.title}\n\n_From ${section.source}_\n\n${section.body}`,
    )
    .join("\n\n");

/** The guides a host declares for itself and its engines. */
const hostGuides = (entry: Hosts.Host): ReadonlyArray<Guide.Section> =>
  [...entry.catalog.state.guides.values()].filter((guide) => guide.layer !== "project");

/** What notebook_follow shows of one stream event. */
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
    case "custom":
      return event.data.custom;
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
const reply = <A, P>(send: (signal: AbortSignal) => Promise<Result<A, P>>) =>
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
  const found = Digest.named(state, reference);
  return found.length === 1 ? state.cells.get(found[0] ?? "") : undefined;
};

/** Why a reference names no one cell, with what it could have meant. */
const unknownCell = (opened: Hosts.Opened, reference: string) => {
  const state = opened.session.state;
  const found = Digest.named(state, reference);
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

/**
 * The layout file that keeps the canvas of a notebook its host cannot configure, or
 * null for a notebook without a file.
 */
const layoutOf = (opened: Hosts.Opened) => {
  const root = opened.host.catalog.state.projects.get(opened.record.project_id)?.root;
  return root === undefined || root === null || opened.record.path === null
    ? null
    : Layouts.path(root, opened.record.path);
};

/** A fresh id for a cell the agent creates. */
const cellId = () => `cell-${NodeCrypto.randomBytes(5).toString("hex")}`;

/** A run the agent chose not to wait for, and how to follow it. */
const pending = (opened: Hosts.Opened, runId: string, status: string) => ({
  run: { id: runId, status, executions: [] },
  cursor: opened.session.cursor,
  next: "Call notebook_follow with this cursor and run to wait for its results.",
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
            ? "The run waits for input. Answer it with input_reply, using an input id from the executions' pending_inputs."
            : "The run is still going. Call notebook_follow with this cursor and run to wait for it.",
    };
  });

/** What to do about a run that has not completed, or null once it has. */
const followed = (run: { readonly status: string }) =>
  run.status === "completed"
    ? null
    : "The run is still going. Call notebook_follow with this cursor and run to wait for it.";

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
          "Call notebook_read to see the runtime, then runtime_start or runtime_restart.",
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
          "Pass `project` with an id or name from catalog_read.",
        ),
      )
    : Effect.succeed(found);
};

/**
 * Turns the agent's changes into protocol changes, filling etags from what it read
 * and keeping each replaced cell's name and settings unless it passes new ones.
 */
const plan = (opened: Hosts.Opened, changes: ReadonlyArray<Change>, read: Reads.Read) =>
  Effect.gen(function* () {
    const state = opened.session.state;
    let order = [...(state.document?.order ?? [])];
    let placed = false;
    const planned: Array<ProtocolChange> = [];
    const touched: Array<string> = [];
    const resolve = (reference: string) => {
      const found = cellOf(opened, reference);
      return found === undefined
        ? planned.some(
            (change) => change.kind === "create_cell" && change.cell.id === reference,
          )
          ? Effect.succeed(reference)
          : Effect.fail(unknownCell(opened, reference))
        : Effect.succeed(found.id);
    };
    for (const change of changes) {
      switch (change.kind) {
        case "create_cell": {
          const id = change.cell.id ?? cellId();
          planned.push({
            kind: "create_cell",
            cell: {
              id,
              code: change.cell.code,
              name: change.cell.name ?? "_",
              config: change.cell.config ?? {},
            },
          });
          touched.push(id);
          const anchor = change.after ?? change.before;
          if (anchor === undefined) {
            order.push(id);
          } else {
            const at = order.indexOf(yield* resolve(anchor));
            order.splice(change.after === undefined ? at : at + 1, 0, id);
            placed = true;
          }
          break;
        }
        case "replace_cell": {
          const current = cellOf(opened, change.cell.id);
          if (current === undefined) {
            return yield* Effect.fail(unknownCell(opened, change.cell.id));
          }
          const base = change.base_etag ?? read.cells[current.id];
          if (base === undefined) {
            return yield* Effect.fail(unread(`cell ${change.cell.id}`));
          }
          const code = change.cell.code ?? current.code;
          if (code === null) {
            return yield* Effect.fail(
              Failure.local(
                "The host withholds this cell's code",
                `Cell ${change.cell.id} has no readable code to keep.`,
                "Pass the cell's full `code`.",
              ),
            );
          }
          planned.push({
            kind: "replace_cell",
            base_etag: base,
            cell: {
              id: current.id,
              code,
              name: change.cell.name ?? current.name,
              config: change.cell.config ?? current.config,
            },
          });
          touched.push(current.id);
          break;
        }
        case "set_parameter": {
          const described = Digest.syntax(state);
          const declaring = [...state.cells.values()].filter(
            (candidate) =>
              (change.cell === undefined ||
                Digest.named(state, change.cell).includes(candidate.id)) &&
              described
                .get(candidate.id)
                ?.parameters.some((parameter) => parameter.name === change.name) ===
                true,
          );
          const current = declaring[0];
          if (current === undefined || declaring.length > 1 || current.code === null) {
            return yield* Effect.fail(
              Failure.local(
                current === undefined ? "Unknown parameter" : "Which cell?",
                current === undefined
                  ? `No cell declares the source parameter ${change.name}.`
                  : `${declaring.length} cells declare ${change.name}.`,
                "Call notebook_read and use a name from a cell's `parameters`, with `cell` when two cells declare it.",
              ),
            );
          }
          const parameter = described
            .get(current.id)
            ?.parameters.find((entry) => entry.name === change.name);
          const code =
            parameter === undefined
              ? undefined
              : Syntax.rewrite(current.code, parameter, change.value);
          if (code === undefined) {
            return yield* Effect.fail(
              Failure.local(
                "The value does not fit",
                `${change.name} is a ${parameter?.literal.kind ?? "literal"}, and ${JSON.stringify(change.value)} is not.`,
                "Pass a value of the parameter's kind.",
              ),
            );
          }
          const base = change.base_etag ?? read.cells[current.id];
          if (base === undefined) {
            return yield* Effect.fail(unread(`cell ${current.name}`));
          }
          planned.push({
            kind: "replace_cell",
            base_etag: base,
            cell: { id: current.id, code, name: current.name, config: current.config },
          });
          touched.push(current.id);
          break;
        }
        case "delete_cell": {
          const id = yield* resolve(change.id);
          const base = change.base_etag ?? read.cells[id];
          if (base === undefined) {
            return yield* Effect.fail(unread(`cell ${change.id}`));
          }
          planned.push({ kind: "delete_cell", id, base_etag: base });
          order = order.filter((entry) => entry !== id);
          break;
        }
        case "set_order": {
          const base = change.base_etag ?? read.order;
          if (base === null) {
            return yield* Effect.fail(
              unread("the cell order", "Call notebook_read, then retry the edit."),
            );
          }
          order = [];
          for (const reference of change.order) {
            order.push(yield* resolve(reference));
          }
          planned.push({ kind: "set_order", base_etag: base, order: [...order] });
          placed = false;
          break;
        }
      }
    }
    if (placed) {
      planned.push({
        kind: "set_order",
        base_etag: state.document?.order_etag ?? "*",
        order,
      });
    }
    return { planned, touched };
  });

/**
 * Implements every tool against {@link Hosts.Service} and {@link Reads.Service}, and
 * renders through a {@link Renders.Service} of its own.
 */
export const layer = toolkit
  .toLayer(
    Effect.gen(function* () {
      const service = yield* Hosts.Service;
      const reads = yield* Reads.Service;
      const renders = yield* Renders.Service;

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
      const give = (sections: ReadonlyArray<Guide.Section>) =>
        Effect.as(reads.see(sections.map(Reads.sectionKey)), {
          sections: sections.map((section) => section.title),
          text: markdown(sections),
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
        catalog_read: ({ host: only }) =>
          Effect.map(hosts.hosts, (found) =>
            json({
              hosts: found.hosts
                .filter((entry) => only === undefined || entry.id === only)
                .map(catalog),
              unreachable: found.unreachable,
              next: "Call notebook_read with a host id and a notebook's id or path.",
            }),
          ),

        guide_read: ({ host, notebook }) =>
          Effect.gen(function* () {
            if (notebook !== undefined) {
              if (host === undefined) {
                return yield* Effect.fail(
                  Failure.local(
                    "Which host?",
                    `Notebook ${notebook} needs its host.`,
                    "Pass `host` with the notebook, as catalog_read lists them.",
                  ),
                );
              }
              const opened = yield* hosts.open({ host, notebook });
              return json(yield* give(guideOf(opened).sections));
            }
            if (host !== undefined) {
              return json(yield* give(hostGuides(yield* hosts.host(host))));
            }
            const found = yield* hosts.hosts;
            const given = yield* give([{ layer: "protocol", ...Guide.protocol }]);
            return json({
              ...given,
              hosts: found.hosts.map((entry) => ({
                host: entry.id,
                guides: hostGuides(entry).map((guide) => guide.title),
              })),
              next: "Call guide_read with a host and notebook before you change that notebook.",
            });
          }),

        notebook_read: ({ host, notebook, cells, full }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const state = opened.session.state;
            const ids: Array<string> = [];
            for (const reference of cells ?? []) {
              const found = Digest.named(state, reference);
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
            const layout = opened.record.operations.includes("mori.notebook.configure")
              ? null
              : layoutOf(opened);
            const canvas =
              layout === null ? digest.canvas : yield* Layouts.read(layout);
            // Guidance comes first so a reader that cuts a long result short keeps it,
            // and each section comes once, so later reads show only what changed.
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

        notebook_follow: ({ host, notebook, cursor, run, timeout_ms }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const collected = yield* collect(opened, {
              cursor,
              run,
              timeout: timeout_ms ?? 10_000,
            });
            if (collected.reset) {
              // The host could not resume, so every etag the agent read before may be
              // stale: forget them, and resume from the agent's own fresh snapshot.
              yield* reads.forget(readKey(opened));
              return json({
                reset: true,
                events: [],
                cursor: opened.session.cursor,
                next: "The host could not resume from the cursor, so your earlier reads no longer hold. Call notebook_read for the current state, then follow from `cursor`.",
              });
            }
            if (run !== undefined) {
              // The notebook's own stream folds the run's results. Give it a moment to
              // catch up with the stream this call followed.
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
          }),
        notebook_edit: ({ host, notebook, changes, run, timeout_ms }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const { planned, touched } = yield* plan(
              opened,
              changes,
              yield* reads.get(readKey(opened)),
            );
            const before = new Set(opened.session.state.runs.keys());
            const accepted = yield* reply((signal) =>
              opened.session.client.edit(planned, {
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
            const save = unsaved ? " Call notebook_save when your change is done." : "";
            if (run === true && cells.length > 0) {
              yield* ready(opened, hosts.key(), undefined, timeout_ms ?? 60_000);
              const started = yield* reply((signal) =>
                opened.session.client.run({
                  cells: cells.map((entry) => ({ id: entry.id, etag: entry.etag })),
                  signal,
                  idempotencyKey: hosts.key(),
                }),
              );
              const result = yield* finished(opened, started.id, timeout_ms ?? 60_000);
              return json({
                cells,
                saved: !unsaved,
                run: result.run,
                cursor: result.cursor,
                next: `${result.next ?? ""}${save}`.trim() || null,
              });
            }
            const rerun = yield* followups(opened, before, timeout_ms ?? 60_000);
            return json({
              cells,
              saved: !unsaved,
              run: rerun,
              cursor: opened.session.cursor,
              next:
                rerun === null
                  ? `Run the changed cells with runtime_run to see their results.${save}`
                  : `${followed(rerun) ?? "The host ran the changed cells on its own."}${save}`,
            });
          }),

        canvas_edit: ({ host, notebook, canvas }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            if (!opened.record.operations.includes("mori.notebook.configure")) {
              const file = layoutOf(opened);
              if (file === null) {
                return yield* Effect.fail(
                  Failure.local(
                    "This notebook keeps no canvas",
                    `Host ${opened.host.id} does not offer mori.notebook.configure, and the notebook has no file to keep a canvas beside.`,
                    "Arrange a notebook that has a path, or one on a mori host.",
                  ),
                );
              }
              const next = Canvas.apply(yield* Layouts.read(file), canvas);
              yield* Layouts.write(file, next);
              return json({ canvas: next, stored: file, next: null });
            }
            // A canvas patch applies to whatever canvas is current, so it rebases.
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
                return json({
                  canvas: Canvas.read(outcome.success.document.app_config),
                  saved: outcome.success.saved,
                  next: outcome.success.saved
                    ? null
                    : "Call notebook_save to keep the change in the file.",
                });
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
          }),

        notebook_configure: ({ host, notebook, guide, set, base_etag }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const keys = new Map<string, Schema.Json | null>(Object.entries(set ?? {}));
            if (guide !== undefined) {
              keys.set(Guide.key, guide);
            }
            if (keys.size === 0) {
              return yield* Effect.fail(
                Failure.local(
                  "Nothing to configure",
                  "Pass `guide` or `set`.",
                  "Arrange the canvas with canvas_edit.",
                ),
              );
            }
            const base = base_etag ?? (yield* reads.get(readKey(opened))).appConfig;
            if (base === null) {
              return yield* Effect.fail(
                unread("the app config", "Call notebook_read, then retry the edit."),
              );
            }
            const accepted = yield* configure(opened, base, Object.fromEntries(keys));
            return json({
              guide: accepted.document.app_config[Guide.key] ?? null,
              saved: accepted.saved,
              next: accepted.saved
                ? null
                : "Call notebook_save to keep the change in the file.",
            });
          }),

        runtime_run: ({ host, notebook, cells, wait, timeout_ms }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const read = yield* reads.get(readKey(opened));
            const requested: Array<{ readonly id: string; readonly etag?: string }> =
              [];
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
              const etag = read.cells[found.id];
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

        runtime_execute: ({ host, notebook, code, wait, timeout_ms }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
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
          }),

        binding_commit: ({
          host,
          notebook,
          id: binding,
          value,
          runtime_id,
          revision,
          timeout_ms,
        }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const timeout = timeout_ms ?? 60_000;
            if (
              runtime_id === undefined &&
              !opened.session.state.bindings.has(binding) &&
              opened.session.state.runtime?.state.status !== "ready"
            ) {
              // An engine publishes the bindings its cells declare when its runtime
              // starts, so a notebook without one has none to commit to yet.
              yield* ready(opened, hosts.key(), undefined, timeout);
              yield* until(opened, (state) => state.bindings.has(binding), 5000);
            }
            const current = opened.session.state.bindings.get(binding);
            const runtime = runtime_id ?? current?.runtime_id;
            const at = revision ?? current?.revision;
            if (runtime === undefined || at === undefined) {
              const published = [...opened.session.state.bindings.keys()];
              return yield* Effect.fail(
                Failure.local(
                  "Unknown binding",
                  published.length === 0
                    ? `The notebook's runtime publishes no bindings, so it has no ${binding}.`
                    : `The notebook's runtime publishes ${published.join(", ")}, and no ${binding}.`,
                  "Pass a binding id from `bindings` in notebook_read.",
                ),
              );
            }
            const before = new Set(opened.session.state.runs.keys());
            const declared = Digest.boundInRuntime(opened.session.state, binding);
            const committed = yield* reply((signal) =>
              opened.session.client.commitBinding(
                binding,
                { runtime_id: runtime, revision: at, value },
                { signal, idempotencyKey: hosts.key() },
              ),
            );
            // A host reruns a binding's readers once the cell that declares it has run in
            // this runtime. Before then the commit only sets the value, so that cell and
            // every cell downstream of it run with the new value.
            const downstream = declared
              ? []
              : Digest.downstream(opened.session.state, binding);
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
                  ? `No cell reads ${binding} in this runtime, so none reran.`
                  : followed(rerun),
            });
          }),

        input_reply: ({ host, notebook, input_id: input, value, wait, timeout_ms }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const asked = opened.session.state.inputs.get(input);
            const answered = yield* reply((signal) =>
              opened.session.client.input(
                input,
                { value },
                { signal, idempotencyKey: hosts.key() },
              ),
            );
            const runId =
              asked === undefined
                ? null
                : (opened.session.state.executions.get(asked.execution_id)?.run_id ??
                  null);
            if (wait === false || runId === null) {
              return json({ input: answered, cursor: opened.session.cursor });
            }
            yield* until(
              opened,
              (state) => state.inputs.get(input)?.status !== "pending",
              5000,
            );
            const result = yield* finished(opened, runId, timeout_ms ?? 60_000);
            return json({ input: answered, ...result });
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

        runtime_start: ({ host, notebook, decisions, timeout_ms }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const runtime = yield* ready(
              opened,
              hosts.key(),
              decisions,
              timeout_ms ?? 60_000,
            );
            return json({ runtime: { id: runtime.id, status: runtime.state.status } });
          }),

        runtime_stop: ({ host, notebook }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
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
          }),

        runtime_restart: ({ host, notebook, timeout_ms }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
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
          }),

        runtime_interrupt: ({ host, notebook }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const runtime = yield* reply((signal) =>
              opened.session.client.interrupt({ signal, idempotencyKey: hosts.key() }),
            );
            return json({ runtime: { id: runtime.id, status: runtime.state.status } });
          }),

        runtime_cancel: ({ host, notebook, run_id: run }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const cancelled = yield* reply((signal) =>
              opened.session.client.cancel({
                runId: run,
                signal,
                idempotencyKey: hosts.key(),
              }),
            );
            return json({ run: { id: cancelled.id, status: cancelled.state.status } });
          }),

        notebook_emit: ({ host, notebook, message, to, type, data }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const payload =
              type === undefined
                ? {
                    type: agentMessage,
                    data: {
                      message: message ?? "",
                      to: to ?? null,
                      sender: hosts.name,
                    },
                  }
                : { type, data: data ?? null };
            yield* reply((signal) =>
              opened.session.client.emit(payload, {
                signal,
                idempotencyKey: hosts.key(),
              }),
            );
            return json({ sent: payload });
          }),

        notebook_create: ({ host, project, path, name }) =>
          Effect.gen(function* () {
            const found = yield* hosts.host(host);
            const target = yield* projectOf(found, project);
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
            return json({
              notebook: created,
              next: "Call notebook_read with its id to start working in it.",
            });
          }),

        notebook_update: ({ host, notebook, path, name }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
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
          }),

        notebook_delete: ({ host, notebook }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            yield* reply((signal) =>
              opened.session.client.delete({ signal, idempotencyKey: hosts.key() }),
            );
            return json({ deleted: opened.record.id });
          }),

        notebook_open: ({ host, notebook }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const shown = yield* reply((signal) =>
              opened.session.client.open({ signal, idempotencyKey: hosts.key() }),
            );
            return json(shown);
          }),

        output_read: ({ host, notebook, output_id, revision }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const text = yield* read(
              opened.session.client.readOutput(output_id, revision),
            );
            return json({ text });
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

        relation_query: ({ host, notebook, execution_id, revision, query }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const page = yield* read(
              opened.session.client.queryRelation(
                execution_id,
                revision,
                query ?? { kind: "page", offset: 0, limit: 50 },
              ),
            );
            return json(page);
          }),

        relation_export: ({ host, notebook, execution_id, revision, path, columns }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const response = yield* read(
              opened.session.client.exportRelation(
                execution_id,
                revision,
                columns === undefined ? {} : { columns: [...columns] },
              ),
            );
            const bytes = yield* Effect.promise(() => response.arrayBuffer());
            yield* Effect.tryPromise({
              try: () => NodeFs.writeFile(path, new Uint8Array(bytes)),
              catch: (error) =>
                Failure.local(
                  "Could not write the file",
                  String(error),
                  "Pass a writable `path`.",
                ),
            });
            return json({ path, bytes: bytes.byteLength });
          }),

        value_read: ({ host, notebook, name, offset, limit }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const variable = [...opened.session.state.variables.values()].findLast(
              (entry) => entry.name === name,
            );
            if (variable === undefined) {
              return yield* Effect.fail(
                Failure.local(
                  "Unknown variable",
                  `No cell has bound ${name}.`,
                  "Run the cell that defines it, then retry.",
                ),
              );
            }
            // A host encodes a table, such as an array of row objects, as Arrow.
            const response = yield* read(
              opened.session.client.readValue(
                name,
                variable.revision,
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
              const table = Digest.arrow(
                new Uint8Array(bytes),
                offset ?? 0,
                limit ?? 50,
              );
              return json({
                name,
                revision: variable.revision,
                value: table.rows,
                table: {
                  columns: table.columns,
                  rows: table.count,
                  offset: offset ?? 0,
                },
              });
            }
            const body: unknown = yield* Effect.promise(() => response.json());
            return json({
              name,
              revision: variable.revision,
              value: body,
              table: null,
            });
          }),

        sql_catalog: ({ host, notebook, relations }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const catalog = yield* reply((signal) =>
              opened.session.client.sqlCatalog({ signal }),
            );
            const named = catalog.relations.map((relation) => ({
              relation,
              name:
                relation.schema === "main"
                  ? relation.name
                  : `${relation.schema}.${relation.name}`,
            }));
            if (relations === undefined || relations.length === 0) {
              return json({
                dialect: catalog.dialect,
                version: catalog.version,
                relations: named.map(({ relation, name }) => ({
                  name,
                  kind: relation.kind,
                  columns: relation.columns.map((entry) => entry.name).join(", "),
                  cell: relation.cell?.id ?? null,
                })),
                next: "Pass `relations` for column types, view definitions, and the reference and revision sql_catalog_query takes, or write a cell that selects from one.",
              });
            }
            const chosen: Array<(typeof named)[number]> = [];
            for (const wanted of relations) {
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
                    "Call sql_catalog without `relations` for every relation's name.",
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
              dialect: catalog.dialect,
              version: catalog.version,
              relations: taken,
              more: rest.map((relation) => relation.name),
              next:
                rest.length === 0
                  ? "Query a relation's rows with sql_catalog_query, or write a cell that selects from it."
                  : `${rest.length} more did not fit. Call sql_catalog with \`relations\` set to \`more\` for them.`,
            });
          }),

        sql_catalog_query: ({ host, notebook, reference, revision, query }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            return json(
              yield* read(
                opened.session.client.querySqlCatalog({
                  reference,
                  revision,
                  query: query ?? { kind: "page", offset: 0, limit: 50 },
                }),
              ),
            );
          }),

        sql_preview: ({ host, notebook, code }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            const preview = yield* reply((signal) =>
              opened.session.client.previewSqlDraft(code, { signal }),
            );
            return json({ output: Digest.media(preview) });
          }),

        sql_selection: ({ host, notebook, execution_id, revision, selection }) =>
          Effect.gen(function* () {
            const opened = yield* hosts.open({ host, notebook });
            return json(
              yield* read(
                opened.session.client.sqlSelectionQuery(
                  execution_id,
                  revision,
                  selection,
                ),
              ),
            );
          }),

        files_formats: ({ host, project }) =>
          Effect.gen(function* () {
            const found = yield* hosts.host(host);
            const target = yield* projectOf(found, project);
            return json(
              yield* reply((signal) => found.client.fileFormats(target.id, { signal })),
            );
          }),

        files_import: ({ host, project, path, filename }) =>
          Effect.gen(function* () {
            const found = yield* hosts.host(host);
            const target = yield* projectOf(found, project);
            const bytes = yield* Effect.tryPromise({
              try: () => NodeFs.readFile(path),
              catch: (error) =>
                Failure.local(
                  "Could not read the file",
                  String(error),
                  "Pass the `path` of a file on this machine.",
                ),
            });
            const created = yield* reply((signal) =>
              found.client.importFile(
                target.id,
                filename ?? NodePath.basename(path),
                new Uint8Array(bytes),
                { signal, idempotencyKey: hosts.key() },
              ),
            );
            return json({ notebook: created });
          }),

        sql_sources: ({ host, project }) =>
          Effect.gen(function* () {
            const found = yield* hosts.host(host);
            const target = yield* projectOf(found, project);
            return json({
              sources: yield* reply((signal) =>
                found.client.sqlSources(target.id, { signal }),
              ),
            });
          }),

        sql_join: ({ host, project, left, right }) =>
          Effect.gen(function* () {
            const found = yield* hosts.host(host);
            const target = yield* projectOf(found, project);
            const created = yield* reply((signal) =>
              found.client.sqlJoin(target.id, left, right, {
                signal,
                idempotencyKey: hosts.key(),
              }),
            );
            return json({ notebook: created });
          }),
      });
    }),
  )
  .pipe(Layer.provide(Renders.layer));
