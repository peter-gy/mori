/**
 * Implements the agent toolkit against the hosts' streams and operations.
 *
 * Reads come from the notebook stream the agent attaches to, so a result shows the
 * state every other client sees. A handler opens a notebook, asks to {@link Permit} the
 * job its input names, and gets the operations that job declares. A call on a notebook
 * that does not permit the job ends there, with nothing sent.
 *
 * @module
 */
import type { NotebookClient, NotebookStreamEvent } from "@mori/clients/Client";
import * as CellEdit from "@mori/clients/Edit";
import * as Events from "@mori/clients/Events";
import * as Session from "@mori/clients/Session";
import * as Trace from "@mori/core/Trace";
import * as Canvas from "@mori/protocol/Canvas";
import type * as Config from "@mori/protocol/Config";
import * as Guide from "@mori/protocol/Guide";
import * as Results from "@mori/protocol/Results";
import type { NotebookOutput } from "@mori/protocol/Schemas";
import type * as Sql from "@mori/protocol/Sql";
import * as Values from "@mori/protocol/Values";
import { Cause, Context, Effect, Option, Result, Schema } from "effect";
import * as Digest from "./Digest.ts";
import * as Failure from "./Failure.ts";
import * as Files from "./Files.ts";
import * as Hosts from "./Hosts.ts";
import * as Instructions from "./Instructions.ts";
import * as Layouts from "./Layouts.ts";
import * as Operations from "./Operations.ts";
import * as Reads from "./Reads.ts";
import * as Renders from "./Renders.ts";
import * as Runs from "./Runs.ts";
import * as Tools from "./Tools.ts";
import * as Undo from "./Undo.ts";
import * as Names from "./internal/names.ts";
import * as Revisions from "./internal/revisions.ts";

/** A tool result, checked to be JSON. */
const json = Schema.decodeUnknownSync(Schema.Json);

/** What a tool takes for the variant `Kind`. */
type Input<Union extends { readonly Type: unknown }, Kind extends string> = Extract<
  Union["Type"],
  { readonly kind: Kind }
>;

/** The key reads are recorded under. */
const readKey = (opened: Hosts.Watched) => `${opened.host.url} ${opened.record.id}`;

/** A notebook as a reply names it. */
const brief = ({ id, name, path }: NotebookOutput) => ({ id, name, path });

/** The guide composed for an open notebook. */
export const guideOf = (opened: Hosts.Watched) => {
  const state = opened.session.state;
  return Instructions.compose({
    guides: opened.host.catalog.state.guides.values(),
    projectId: opened.record.project_id,
    engines: Session.engines(state),
    notebook: state.document?.app_config[Guide.key],
  });
};

/** The guides a host declares for itself and its engines. */
const hostGuides = (entry: Hosts.Host): ReadonlyArray<Guide.Section> =>
  [...entry.catalog.state.guides.values()].filter((guide) => guide.layer !== "project");

/**
 * What notebook_read (`changes`) shows of one stream event, or undefined for one that
 * tells the agent nothing: records a later run replaced, results that the run or
 * notebook_read shows, and the agent's own arrival, which `identity` names.
 */
const summarize = (event: NotebookStreamEvent, identity: string) => {
  switch (event.event) {
    case "notebook":
      return brief(event.data.notebook);
    case "cell.removed":
    case "mori.binding.removed":
      return { id: event.data.id };
    case "input": {
      const { id, prompt, status } = event.data.input;
      return { id, prompt, status };
    }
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
            ? Events.kindOf(event.data.execution.state.outcome)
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
      return event.data.attachment.identity === identity
        ? undefined
        : { kind: event.data.attachment.kind, name: event.data.attachment.name };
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
      return undefined;
  }
};

/** How many characters of events one read of the changes returns. */
const changesLimit = 6000;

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
  const only = state.projects.size === 1;
  return {
    id: entry.id,
    // What follows says only what the id, the path, or the one project does not.
    ...Digest.said({ name: entry.name === entry.id ? null : entry.name }),
    projects: [...state.projects.values()].map((project) => ({
      id: project.id,
      ...Digest.said({
        name: project.name,
        root: project.root,
        status: project.status === "indexed" ? null : project.status,
      }),
    })),
    notebooks: [...state.notebooks.values()].map((record) => ({
      id: record.id,
      path: record.path,
      ...Digest.said({
        name: record.name === record.path ? null : record.name,
        project_id: only ? null : record.project_id,
        runtime: runtimes.get(record.id) ?? null,
        attached: attached.get(record.id) ?? [],
      }),
    })),
    ...Digest.said({ guides: [...state.guides.values()].map((guide) => guide.title) }),
  };
};

/** What a read listed, or why it listed nothing and what to do about it. */
const listed = <A>(read: Effect.Effect<A, Failure.Failure>) =>
  read.pipe(
    Effect.tapError((failure) =>
      Effect.logWarning("mori.agent.sources_unread", Cause.fail(failure)),
    ),
    Effect.catch(({ problem, next }) => Effect.succeed({ failure: problem, next })),
  );

/** {@link catalog} with what each project's notebook_create takes, or why it is unknown. */
const withSources = (entry: Hosts.Host) =>
  Effect.gen(function* () {
    const base = catalog(entry);
    const operations = Operations.onHost(entry.client);
    const projects = yield* Effect.forEach(base.projects, (project) =>
      Effect.gen(function* () {
        const offered = entry.catalog.state.projects.get(project.id)?.operations ?? [];
        return {
          ...project,
          ...(offered.includes("mori.sql.sources") && {
            sql_sources: yield* listed(operations["mori.sql.sources"](project.id)),
          }),
          ...(offered.includes("mori.files.formats") && {
            import_formats: yield* listed(operations["mori.files.formats"](project.id)),
          }),
        };
      }),
    );
    return { ...base, projects };
  });

/** Opens the notebook's event stream after a cursor. */
type Follow = (cursor: string) => ReturnType<NotebookClient["events"]>;

/** Whether an event says that the run `id` completed. */
const completes = (event: NotebookStreamEvent, id: string | undefined) =>
  event.event === "run" &&
  event.data.run.id === id &&
  event.data.run.state.status === "completed";

/**
 * Collects a notebook stream's events after `cursor` until a run completes or time runs
 * out. The agent's own stream may know that the run is over when nothing after `cursor`
 * says so, and what is left then ends after a quiet spell.
 */
const collect = (
  follow: Follow,
  options: {
    readonly session: Hosts.Watched["session"];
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
    const stream = follow(options.cursor);
    let quiet: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const finish = (reset: boolean) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(limit);
      clearTimeout(quiet);
      unsubscribe();
      stream.close();
      resume(Effect.succeed({ events, reset }));
    };
    const limit = setTimeout(() => finish(false), options.timeout);
    const settle = () => {
      clearTimeout(quiet);
      quiet = setTimeout(() => finish(false), 250);
    };
    const over = () =>
      options.run !== undefined &&
      options.session.state.runs.get(options.run)?.state.status === "completed";
    const unsubscribe = options.session.subscribe((event) => {
      if (event?.event === "run" && over()) {
        settle();
      }
    });
    if (over()) {
      settle();
    }
    stream.subscribe(
      (event) => {
        if (event.event === "reset") {
          finish(true);
          return;
        }
        events.push(event);
        if (completes(event, options.run)) {
          finish(false);
        } else if (options.run === undefined || over()) {
          // Without a run to wait for, a burst of changes ends after a quiet spell.
          settle();
        }
      },
      () => finish(false),
    );
    return Effect.sync(() => finish(false));
  });

/** The type every marimo agent message has, which pair's forwarder delivers too. */
const agentMessage = "marimo.agents.message.v1";

/**
 * The operations a job declares, or a failure naming the one it needs when the notebook
 * does not permit it.
 */
type Permit = <Op extends Operations.Id>(
  job: Tools.Access<Op>,
) => Effect.Effect<
  Pick<Operations.NotebookOperations, Op & keyof Operations.NotebookOperations>,
  Failure.Failure
>;

/** The operations the notebook permits now. */
const permitted = ({ session, record }: Hosts.Watched): ReadonlySet<string> =>
  new Set(session.state.notebook?.operations ?? record.operations);

const nameOf = ({ record }: Hosts.Watched) =>
  `Notebook ${record.name ?? record.path ?? record.id}`;

/** Refuses `operation` when the notebook does not permit it. */
const allow = (opened: Hosts.Watched, operation: Operations.Id) =>
  permitted(opened).has(operation)
    ? Effect.void
    : Effect.fail(Operations.refused(nameOf(opened), [operation]));

/** Why a reference names no one cell, with what it could have meant. */
const unknownCell = (opened: Hosts.Watched, reference: string) => {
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

/** The one cell a reference names by id, name, or a variable it defines. */
const cellOf = (opened: Hosts.Watched, reference: string) => {
  const { state } = opened.session;
  const found = Session.named(state, reference);
  const cell = found.length === 1 ? state.cells.get(found[0] ?? "") : undefined;
  return cell === undefined
    ? Effect.fail(unknownCell(opened, reference))
    : Effect.succeed(cell);
};

const unread = (
  what: string,
  next = "Call notebook_read (`cells`) naming it, then retry the edit.",
) =>
  Failure.local(
    "Read it first",
    `You have not read ${what} of this notebook, so the edit could replace a change you have not seen.`,
    next,
  );

/**
 * How long an edit waits for the agent's stream to show the version the agent knows of, in
 * milliseconds. The stream trails the host by a moment, as after the agent's own edit.
 */
const catchUp = 2000;

/** The same wait for a record without a version, such as the breakpoints or a binding. */
const moment = 500;

/** Refuses a change to `what`, which is at another revision than the change names. */
const outdated = (what: string, current: Schema.Json) =>
  Failure.fromProblem(
    {
      type: "urn:marimo:problem:precondition-failed",
      title: "Precondition failed",
      status: 412,
      detail: `${what} changed since the revision this edit builds on.`,
    },
    current,
  );

/** {@link outdated} for a change to cells, with what the notebook holds now. */
const overtaken = (state: Session.NotebookState, change: CellEdit.Change) => {
  const cell = state.cells.get(Revisions.cellOf(change) ?? "");
  return outdated(
    cell === undefined ? "The cell order" : `Cell ${cell.id}`,
    json({
      cell:
        cell === undefined
          ? null
          : { id: cell.id, name: cell.name, etag: cell.etag, code: cell.code },
      ...(cell === undefined && { order: state.document?.order ?? [] }),
      order_etag: state.document?.order_etag ?? null,
    }),
  );
};

/** Refuses an undo whose `what` no longer holds what the call it undoes left there. */
const undoOutdated = (what: string, current: Schema.Json): Failure.Failure => ({
  ...outdated(what, current),
  next: "Someone changed it after the call this undoes, so nothing was put back. `current` has what is there now. Tell the person, or make the edit you want after a notebook_read.",
});

/** `change` against the revision `state` shows, which it replaces with the same. */
const rebased = (state: Session.NotebookState, change: CellEdit.Change) => {
  const etag =
    change.kind === "set_order"
      ? state.document?.order_etag
      : state.cells.get(Revisions.cellOf(change) ?? "")?.etag;
  return etag === undefined || change.kind === "create_cell"
    ? change
    : { ...change, base_etag: etag };
};

/**
 * Whether the notebook already is what `change` makes of it, at whatever revision. An
 * agent sends such a change again when the first answer was lost.
 */
const isDone = (state: Session.NotebookState, change: CellEdit.Change) => {
  if (change.kind === "set_order") {
    return change.order.join("\n") === state.document?.order.join("\n");
  }
  if (change.kind === "create_cell") {
    const { id, code, name = "_", config = {} } = change.cell;
    const made = state.cells.get(id ?? "");
    return (
      made !== undefined &&
      made.code === code.replaceAll(/\r\n?/g, "\n") &&
      made.name === name &&
      Reads.digest(json({ ...made.config, ...config })) ===
        Reads.digest(json(made.config))
    );
  }
  const cell = state.cells.get(Revisions.cellOf(change) ?? "");
  const planned =
    cell === undefined
      ? undefined
      : Result.getOrUndefined(
          CellEdit.plan(state, CellEdit.read(state), [rebased(state, change)]),
        )?.changes[0];
  return (
    planned?.kind === "replace_cell" &&
    planned.cell.code === cell?.code &&
    planned.cell.name === cell.name &&
    Reads.digest(json(planned.cell.config)) === Reads.digest(json(cell.config))
  );
};

/**
 * Follows what `view` shows on the notebook's stream until the call ends, to say what a
 * change without a precondition replaced. `digest` tells two values apart.
 */
const watching = <A>(
  { session }: Hosts.Watched,
  view: (state: Session.NotebookState) => A,
  digest: (value: A) => string,
) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const first = view(session.state);
      const values = [first];
      const digests = [digest(first)];
      const stop = session.subscribe(() => {
        const { state } = session;
        const value = view(state);
        if (digest(value) !== digests.at(-1)) {
          values.push(value);
          digests.push(digest(value));
        }
      });
      return {
        stop,
        /** What came right before `made`, and whether the call never saw it. */
        replacedBy: (made: string) => {
          const at = Revisions.replacedBy(digests, made);
          return { before: values[at] ?? first, unseen: at > 0 };
        },
      };
    }),
    ({ stop }) => Effect.sync(stop),
  );

const replacedTheirs =
  "Someone changed this while your edit was on its way, and your edit replaced what they set. `undo` puts theirs back. Tell the person.";

const isSame = (a: Canvas.Canvas, b: Canvas.Canvas) =>
  Reads.digest(json(a)) === Reads.digest(json(b));

/** What an edit answers that found its own work in place. */
const alreadyThere =
  "The notebook already held this edit, as after an answer that was lost. Nothing changed, so there is nothing to undo.";

/** What the app config a stream shows holds under `keys`. */
const heldIn = ({ document }: Session.NotebookState, keys: ReadonlyArray<string>) =>
  Undo.held(document?.app_config ?? {}, keys);

const isPartial = Schema.is(
  Schema.Struct({ outcome: Schema.Literal("partial"), applied: Schema.Json }),
);

const isPlacement = Schema.is(Schema.Struct({ index: Schema.Number }));

/** Refuses a change to `what`, which holds `current` and not what the agent last saw. */
const changedSince = (
  what: string,
  known: boolean,
  current: Schema.Json,
  unkept: string | null,
) =>
  Failure.local(
    known ? "It changed since you read it" : "Read it first",
    `${what} ${known ? "changed since you last read it" : "holds something you have not read"}. \`current\` has what is there now.`,
    unkept ??
      "Call notebook_read, apply your change to what is there now, and retry only what still holds.",
    current,
  );

/**
 * Why the planner refused the agent's changes, as the agent reads it. `unkept` is what to
 * do when nothing the agent reads is recorded.
 */
const invalid = (error: CellEdit.InvalidEditError, unkept: string | null) => {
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
        ? unread("the cell order", unkept ?? "Call notebook_read, then retry the edit.")
        : unread(`cell ${subject}`, unkept ?? undefined);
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

/** The database's relations: every name, or the ones `wanted` names in full. */
const relations = (
  schema: typeof Sql.Catalog.Type,
  wanted: ReadonlyArray<string> | undefined,
) =>
  Effect.gen(function* () {
    const { dialect, version } = schema;
    const named = schema.relations.map((relation) => ({
      relation,
      name:
        relation.schema === "main"
          ? relation.name
          : `${relation.schema}.${relation.name}`,
    }));
    if (wanted === undefined || wanted.length === 0) {
      return {
        dialect,
        version,
        relations: named.map(({ relation, name }) => ({
          name,
          kind: relation.kind,
          columns: relation.columns.map((entry) => entry.name).join(", "),
          cell: relation.cell?.id ?? null,
        })),
        next: "Name some in `relations` for column types, view definitions, and the reference and revision to query rows with, or write a cell that selects from one.",
      };
    }
    const chosen = new Set<(typeof named)[number]>();
    for (const reference of wanted) {
      const matches = named.filter(
        ({ relation, name }) =>
          name === reference ||
          relation.reference === reference ||
          relation.name === reference,
      );
      const exact = matches.find(({ name }) => name === reference);
      const found = exact ?? (matches.length === 1 ? matches[0] : undefined);
      if (found === undefined) {
        return yield* Effect.fail(
          Failure.local(
            matches.length === 0 ? "Unknown relation" : "Which relation?",
            matches.length === 0
              ? `The database has no relation ${reference}.`
              : `${reference} names ${matches.map(({ name }) => name).join(" and ")}.`,
            "Call data_query (`schema`) without `relations` for every name.",
          ),
        );
      }
      chosen.add(found);
    }
    const { taken, rest } = Digest.page(
      [...chosen].map(({ relation, name }) => ({
        name,
        kind: relation.kind,
        columns: relation.columns.map(column).join(", "),
        definition: relation.kind === "view" ? relation.definition : null,
        reference: relation.reference,
        revision: relation.revision ?? null,
        cell: relation.cell?.id ?? null,
      })),
    );
    return {
      dialect,
      version,
      relations: taken,
      more: rest.map((relation) => relation.name),
      next:
        rest.length === 0
          ? "Read rows with data_query (`relation`), or write a cell that selects from it."
          : `${rest.length} more did not fit. Call data_query (\`schema\`) with \`relations\` set to \`more\` for them.`,
    };
  });

const firstRows = { kind: "page", offset: 0, limit: 50 } as const;

type Start = Pick<Operations.NotebookOperations, "runtime.start">;

const live = ({ session: { state } }: Hosts.Watched) =>
  state.runtime !== null && state.runtime.state.status !== "ended";

/**
 * The notebook's ready runtime, started when it has none.
 *
 * A host that needs a decision first fails with the decisions it offers.
 */
const ready = (
  opened: Hosts.Watched,
  operations: Start,
  decisions?: Readonly<Record<string, string>>,
) =>
  Effect.gen(function* () {
    let previous: string | undefined;
    // A runtime that is stopping is on its way out, so the call needs the next one.
    yield* Runs.until(opened, ({ runtime }) => runtime?.state.status !== "stopping");
    if (!live(opened)) {
      yield* allow(opened, "runtime.start");
      previous = opened.session.state.runtime?.id;
      yield* operations["runtime.start"](decisions).pipe(
        Effect.catchIf(
          ({ problem }) => problem.type.endsWith(":conflict"),
          // Someone else started one first, which the stream may show after the answer.
          (failure) =>
            Effect.flatMap(
              Runs.until(opened, () => live(opened), catchUp),
              (joined) => (joined ? Effect.void : Effect.fail(failure)),
            ),
        ),
      );
    }
    const now = yield* Runs.runtime(opened, previous);
    if (now?.state.status === "ready") {
      return now;
    }
    const closed = Runs.closed(opened);
    if (closed !== null) {
      return yield* Effect.fail(
        Failure.local(
          "The notebook's stream closed",
          `The call no longer sees whether the runtime starts. ${closed}`,
          "Call notebook_read, which opens the stream again and shows the runtime.",
        ),
      );
    }
    if (now !== null && now.state.status !== "ended") {
      return yield* Effect.fail(
        Failure.local(
          "The runtime is still starting",
          `It is ${now.state.status}.`,
          "Call runtime_control (`start`), which waits for it.",
        ),
      );
    }
    const outcome = now?.state.status === "ended" ? now.state.outcome : null;
    return yield* Effect.fail(
      Failure.local(
        "The runtime did not start",
        outcome?.kind === "failed" && outcome.message !== null
          ? outcome.message
          : `The runtime is ${now === null ? "gone" : "ended"}.`,
        "Call notebook_read to see the runtime, then runtime_control (`start` or `restart`).",
      ),
    );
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

/** One step or more for the agent, or null when nothing is left to do. */
const advice = (...steps: ReadonlyArray<string | null>) =>
  steps.filter((step) => step !== null).join(" ") || null;

/** A runtime or a run by id, with its status. */
const statusOf = (record: {
  readonly id: string;
  readonly state: { readonly status: string };
}) => ({ id: record.id, status: record.state.status });

/** Gives the host's refusal `kind` the step that fits what was asked. */
const advising = (kind: string, next: string) =>
  Effect.mapError((failure: Failure.Failure) =>
    failure.problem.type.endsWith(`:${kind}`) ? { ...failure, next } : failure,
  );

/** What to do when a file holds something that its notebook never read. */
const settleFile =
  "When the file changed outside the notebook, nobody here has seen what it holds now, so tell the person. notebook_save asks whether to reload the file or to write over it.";

/** The one host that lists the notebook `reference` names. */
const hostOf = (listed: ReadonlyArray<Hosts.Host>, reference: string) => {
  const found = listed.filter(
    (host) =>
      Session.notebookNamed(host.catalog.state.notebooks.values(), reference) !==
      undefined,
  );
  const [only] = found;
  return only !== undefined && found.length === 1
    ? Effect.succeed(only)
    : Effect.fail(
        Failure.local(
          only === undefined ? "Unknown notebook" : "Which host?",
          only === undefined
            ? `No host has a notebook ${reference}.`
            : `${found.map(({ id }) => id).join(" and ")} have a notebook ${reference}.`,
          "Pass `host` with the notebook, as catalog lists them.",
        ),
      );
};

/** A runtime variable's current value, a page of rows when it is a table. */
const readVariable = (
  opened: Hosts.Watched,
  read: Operations.NotebookOperations["mori.value.read"],
  { name, offset = 0, limit = 50 }: Input<typeof Tools.Source, "variable">,
) =>
  Effect.gen(function* () {
    const bound = [...opened.session.state.variables.values()].findLast(
      (entry) => entry.name === name,
    );
    if (bound === undefined) {
      return yield* Effect.fail(
        Failure.local(
          "Unknown variable",
          `No cell has bound ${name}.`,
          "Run the cell that defines it, then retry.",
        ),
      );
    }
    const response = yield* read(name, bound.revision);
    if (response.headers.get("content-type")?.startsWith(Values.mediaTypes.arrow)) {
      const bytes = yield* Effect.tryPromise({
        try: () => response.arrayBuffer(),
        catch: Failure.unreachable,
      });
      const Arrow = yield* Effect.promise(() => import("./internal/arrow.ts"));
      const { rows, columns, count } = Arrow.page(new Uint8Array(bytes), offset, limit);
      return { name, value: rows, table: { columns, rows: count, offset } };
    }
    const value: unknown = yield* Effect.tryPromise({
      try: () => response.json(),
      catch: Failure.unreachable,
    });
    return { name, value };
  });

/** What a patch names that `canvas`, the canvas it makes, or the notebook lacks. */
const unplaced = (
  opened: Hosts.Watched,
  canvas: Canvas.Canvas,
  patch: Canvas.Patch,
) => {
  const { state } = opened.session;
  const cells = new Set(
    [...state.cells.values()].flatMap(({ id, name }) =>
      name === "_" ? [id] : [id, name],
    ),
  );
  const nodes = new Set([
    ...cells,
    "cells",
    ...canvas.frames.map(({ id }) => Canvas.nodeOf(id)),
  ]);
  const named = [
    ...(patch.frames ?? []).flatMap(({ layout }) => Canvas.cells(layout)),
    ...Object.entries(patch.positions ?? {}).flatMap(([node, place]) =>
      place === null
        ? []
        : Canvas.isPosition(place)
          ? [node]
          : [node, "right_of" in place ? place.right_of : place.below],
    ),
  ];
  const missing = named.find((name) => !nodes.has(name));
  if (missing === undefined) {
    return undefined;
  }
  return missing.startsWith("frame:")
    ? Failure.local(
        "Unknown frame",
        `The canvas has no frame ${missing.slice("frame:".length)}.`,
        "Add the frame in the same patch, or call notebook_read for the frames there are.",
      )
    : Failure.local(
        "Unknown cell",
        Digest.unmatched(state, missing),
        "Name cells by their name or id, as notebook_read lists them.",
      );
};

/** Waits until the agent's stream shows the document version a change made. */
const shown = (opened: Hosts.Watched, { version }: { readonly version: number }) =>
  Runs.until(opened, (state) => (state.document?.version ?? 0) >= version, 5000);

/** Whether the host's store holds the document, or the host keeps none. */
const isSaved = (
  opened: Hosts.Watched,
  document: { readonly etag: string; readonly saved_etag: string | null },
) => !permitted(opened).has("notebook.save") || document.saved_etag === document.etag;

const toSave = (saved: boolean) =>
  saved ? null : "Call notebook_save when your change is done.";

/** A change that landed, when the run it asked for after that failed. */
const landed = (failure: Failure.Failure, applied: Schema.Json) =>
  Failure.partial(
    failure,
    applied,
    failure.outcome === "unknown"
      ? "Your change was applied, and its run may have started. Call notebook_read before you run anything."
      : `Your change was applied, so do not send it again. Only its run failed. ${failure.next} Then call notebook_run with the cells.`,
  );

/**
 * Runs a call as a span named after its tool, with the stream it opened until it ends and
 * one budget for all its waits, `more` milliseconds longer when the call needs them.
 */
const called =
  (tool: string, more = 0) =>
  <A, E, R>(call: Effect.Effect<A, E, R>) =>
    Effect.scoped(Runs.within(call, more)).pipe(Trace.span(tool));

/** The project directories of a host, which tell it from another one of its name. */
const rootsOf = (host: Pick<Hosts.Host, "catalog">): ReadonlyArray<string> =>
  [...host.catalog.state.projects.values()].flatMap(({ root }) => root ?? []);

/** Where a notebook is, as a reply names what the call acted on. */
const placeOf = (
  host: Pick<Hosts.Host, "id" | "catalog">,
  { project_id, path, name, id }: NotebookOutput,
) => {
  const root = host.catalog.state.projects.get(project_id)?.root;
  const place = path ?? name ?? id;
  return `${host.id}: ${root === undefined || root === null ? place : `${root}/${place}`}`;
};

interface Target {
  on: string | null;
}

/** What the running call acts on, once it is known. */
class Acting extends Context.Service<Acting, Target>()("@mori/agent/Handlers/Acting") {}

/** {@link called} for a tool that changes something, whose reply says `on` what. */
const acting =
  (tool: string, more = 0) =>
  <E, R>(call: Effect.Effect<Schema.Json, E, R>) =>
    Effect.suspend(() => {
      const target: Target = { on: null };
      const naming = (value: Schema.Json): Schema.Json =>
        Reads.isObject(value) && target.on !== null
          ? Object.assign({ on: target.on }, value)
          : value;
      return call.pipe(
        Effect.provideService(Acting, target),
        Effect.map(naming),
        Effect.mapError((error) =>
          isPartial(error) ? { ...error, applied: naming(error.applied) } : error,
        ),
        called(tool, more),
      );
    });

/**
 * What a call may take beyond its budget when it moves a whole file or installs a browser,
 * in milliseconds.
 */
const transfer = 600_000;

/** A notebook opened for one call. */
interface Open {
  readonly opened: Hosts.Watched;
  /** What the agent read of it is kept under this. */
  readonly key: string;
  readonly permit: Permit;
  readonly follow: Follow;
}

/**
 * Implements every tool against {@link Hosts.Service} and {@link Reads.Service},
 * rendering through {@link Renders.Service} and keeping files and layout files
 * through {@link Files.Service} and {@link Layouts.Service}.
 */
export const layer = Tools.toolkit.toLayer(
  Effect.gen(function* () {
    const hosts = yield* Hosts.Service;
    const reads = yield* Reads.Service;
    const renders = yield* Renders.Service;
    const files = yield* Files.Service;
    const layouts = yield* Layouts.Service;

    // A reset on a notebook's stream means the host lost what the agent read of it,
    // so the agent forgets those etags and its next edit asks for a fresh read.
    const watched = new WeakSet<Hosts.Opened["session"]>();

    /**
     * Waits until the notebook's stream shows what the agent knows of. A change it does not
     * show after that is someone else's.
     */
    const caughtUp = ({ opened, key }: Pick<Open, "opened" | "key">) =>
      Effect.flatMap(reads.get(key), (known) =>
        Runs.until(opened, (state) => Revisions.reached(state, known), catchUp),
      );

    /**
     * Refuses a host that took the id of the one the agent met. Hosts of one kind share a
     * name, and often a port and a notebook's path too, but not the project.
     */
    const recognized = (reference: string, host: Pick<Hosts.Host, "id" | "catalog">) =>
      Effect.gen(function* () {
        const met = yield* reads.met(reference);
        const now = rootsOf(host);
        if (met !== null && Names.isStranger(met, now)) {
          return yield* Effect.fail(
            Failure.local(
              "Another host has this name now",
              `${reference} was the host of ${met.join(" and ")}. That one is gone, and ${reference} is now the host of ${now.join(" and ")}.`,
              "Nothing was sent. Call catalog, which shows what runs now, and go on only if this is the notebook you mean.",
            ),
          );
        }
        if (met === null || met.join("\n") !== now.join("\n")) {
          yield* reads.meet(reference, now);
        }
      });

    /**
     * Opens a notebook for one call, which reaches its host through `permit`. What the
     * call sees includes every edit of the agent that a reply told it of.
     */
    const open = (target: { readonly host: string; readonly notebook: string }) =>
      Effect.gen(function* () {
        const notebook = yield* hosts.open(target);
        yield* recognized(target.host, notebook.host);
        const acts = Option.getOrUndefined(yield* Effect.serviceOption(Acting));
        if (acts !== undefined) {
          acts.on = placeOf(notebook.host, notebook.record);
        }
        yield* Effect.annotateCurrentSpan("notebook_id", notebook.record.id);
        const { session } = notebook;
        const opened: Hosts.Watched = notebook;
        const key = readKey(opened);
        if (!watched.has(session)) {
          watched.add(session);
          session.subscribe((event) => {
            if (event?.event === "reset") {
              Effect.runSync(reads.forget(key));
            }
          });
        }
        const operations = Operations.onNotebook(session.client);
        const permit: Permit = (job) =>
          Tools.permits(job, permitted(opened))
            ? Effect.succeed(operations)
            : Effect.fail(Operations.refused(nameOf(opened), job.needs));
        const follow: Follow = (cursor) => session.client.events({ cursor });
        yield* caughtUp({ opened, key });
        return { opened, key, permit, follow };
      });

    /** Returns guide sections and records them as given to the agent. */
    const give = (sections: ReadonlyArray<Instructions.Section>) =>
      Effect.as(reads.see(sections.map(Reads.sectionKey)), {
        sections: sections.map((section) => section.title),
        text: Guide.markdown(sections),
      });

    /** The notebook's guidance the agent has not been given yet, or null. */
    const unseen = (opened: Hosts.Watched) =>
      Effect.gen(function* () {
        const seen = yield* reads.seen;
        const sections = guideOf(opened).sections.filter(
          (section) => !seen.has(Reads.sectionKey(section)),
        );
        return sections.length === 0 ? null : (yield* give(sections)).text;
      });

    /**
     * Changes app config keys while the app config is still `base`, and answers whether
     * the change is saved. The agent knows the result when it had read `base`.
     */
    const configure = (
      { opened, key }: Open,
      operations: Pick<Operations.NotebookOperations, "mori.notebook.configure">,
      base: string,
      change: Config.Change,
    ) =>
      Effect.gen(function* () {
        const replaced = opened.session.state.document;
        const { document } = yield* operations["mori.notebook.configure"]({
          base_etag: base,
          ...change,
        });
        yield* reads.update(key, (read) => ({
          ...read,
          appConfig:
            read.appConfig === base ? document.app_config_etag : read.appConfig,
          version: Math.max(read.version, document.version),
          document: Revisions.documentAfter(read.document, replaced, document),
        }));
        yield* shown(opened, document);
        return { document, saved: isSaved(opened, document) };
      });

    /**
     * Sets and removes `keys` of the app config as `change` says, and answers with what
     * they held and what an undo has to find.
     *
     * An edit replaces the app config the agent read. An undo replaces what the call it
     * undoes left under these keys, whatever happened to the others.
     */
    const editConfig = (
      notebook: Open,
      operations: Pick<Operations.NotebookOperations, "mori.notebook.configure">,
      {
        what,
        keys,
        base: expected,
        change,
      }: {
        readonly what: string;
        readonly keys: ReadonlyArray<string>;
        readonly base: string | undefined;
        readonly change: Config.Change;
      },
    ) =>
      Effect.gen(function* () {
        const { opened, key } = notebook;
        const { appConfig: read } = yield* reads.get(key);
        if (expected === undefined && read === null) {
          return yield* Effect.fail(
            unread(
              "the app config",
              (yield* reads.unkept) ?? "Call notebook_read, then retry the edit.",
            ),
          );
        }
        const { set = {} } = change;
        const wanted = Reads.digest(Undo.held(set, keys));
        /** Whether the keys are as this edit expects them, or already as it sets them. */
        const fits = (state: Session.NotebookState) => {
          const held = Reads.digest(heldIn(state, keys));
          return (
            held === wanted ||
            (expected === undefined
              ? state.document?.app_config_etag === read
              : held === expected || state.document?.app_config_etag === expected)
          );
        };
        for (let attempt = 0; ; attempt++) {
          const { state } = opened.session;
          if (!fits(state)) {
            const now = heldIn(state, keys);
            return yield* Effect.fail(
              expected === undefined ? outdated(what, now) : undoOutdated(what, now),
            );
          }
          const base = state.document?.app_config_etag ?? "*";
          const outcome = yield* Effect.result(
            configure(notebook, operations, base, change),
          );
          if (Result.isSuccess(outcome)) {
            const { document, saved } = outcome.success;
            return {
              config: state.document?.app_config ?? {},
              base: Reads.digest(Undo.held(document.app_config, keys)),
              isThere: Reads.digest(heldIn(state, keys)) === wanted,
              saved,
            };
          }
          if (
            expected === undefined ||
            attempt >= 4 ||
            outcome.failure.problem.status !== 412
          ) {
            return yield* Effect.fail(outcome.failure);
          }
          // Another key changed. The undo still holds when these did not.
          yield* Runs.until(
            opened,
            ({ document }) => document?.app_config_etag !== base,
            catchUp,
          );
        }
      });

    /**
     * Sends cell changes as one edit against the revisions the agent read, and answers
     * with the notebook as it was right before.
     *
     * The stream has to show those revisions: a change keeps what it leaves out, and the
     * undo puts back what was there, so an older cell would come back under the newer one's
     * etag. A new cell keeps the order it lands in, whoever made it, so its
     * placement is worked out again when only the order moved on.
     */
    const applyCells = (
      notebook: Open,
      send: Operations.NotebookOperations["notebook.edit"],
      asked: ReadonlyArray<CellEdit.Change>,
    ) =>
      Effect.gen(function* () {
        const { opened, key } = notebook;
        const shownNow = opened.session.state;
        const changes = Revisions.pinned(yield* reads.get(key), asked).map((change) =>
          Revisions.moved(shownNow, [change]) !== undefined && isDone(shownNow, change)
            ? rebased(shownNow, change)
            : change,
        );
        const ordering = changes.some((change) => change.kind === "set_order");
        for (let attempt = 0; ; attempt++) {
          const { state } = opened.session;
          const moved = Revisions.moved(state, changes);
          if (moved !== undefined) {
            return yield* Effect.fail(overtaken(state, moved));
          }
          const read = yield* reads.get(key);
          const planned = CellEdit.plan(
            state,
            {
              ...read,
              // A cell placed beside another keeps the order it lands in.
              order: ordering ? read.order : (state.document?.order_etag ?? null),
            },
            changes,
          );
          if (Result.isFailure(planned)) {
            return yield* Effect.fail(invalid(planned.failure, yield* reads.unkept));
          }
          const sent = planned.success.changes;
          const outcome = yield* Effect.result(send(sent));
          if (Result.isSuccess(outcome)) {
            const { data: response, requestId } = outcome.success;
            yield* reads.update(key, (known) =>
              Revisions.after(known, { state, changes, sent, response }),
            );
            const repeated = new Set(
              changes.flatMap((change, index) =>
                isDone(state, change) ? [index] : [],
              ),
            );
            return { state, changes, sent, response, requestId, repeated };
          }
          const { failure } = outcome;
          const displaced =
            !ordering &&
            sent.at(-1)?.kind === "set_order" &&
            failure.problem.status === 412 &&
            isPlacement(failure.current) &&
            failure.current.index === sent.length - 1;
          if (!displaced || attempt >= 4) {
            return yield* Effect.fail(failure);
          }
          yield* Runs.until(
            opened,
            ({ document }) => document?.order_etag !== state.document?.order_etag,
            catchUp,
          );
        }
      });

    /** Applies cell changes as one edit, then runs what they touched when asked to. */
    const editCells = (notebook: Open, edit: Input<typeof Tools.Edit, "cells">) =>
      Effect.gen(function* () {
        const { opened } = notebook;
        const operations = yield* notebook.permit(Tools.jobOf(Tools.Edit, edit));
        if (edit.run === true) {
          yield* allow(opened, "runtime.run");
          if (!live(opened)) {
            yield* allow(opened, "runtime.start");
          }
        }
        const { state, changes, sent, response, requestId, repeated } =
          yield* applyCells(notebook, operations["notebook.edit"], edit.changes);
        const touched = sent.flatMap((change) =>
          change.kind === "set_order"
            ? []
            : [change.kind === "delete_cell" ? change.id : change.cell.id],
        );
        const before = new Set(state.runs.keys());
        yield* shown(opened, response.document);

        const described = Session.describe(opened.session.state);
        const cells = touched.flatMap((id) => {
          const etag = response.cells[id]?.etag;
          return etag === undefined
            ? []
            : [{ id, name: opened.session.state.cells.get(id)?.name ?? "_", etag }];
        });
        const saved = isSaved(opened, response.document);
        // What was there already was not replaced, so an undo has nothing to put back.
        const isNew = (_: unknown, index: number) => !repeated.has(index);
        const undone = Undo.cells(
          state,
          changes.filter(isNew),
          sent.filter(isNew),
          response,
        );
        const lost = Undo.withheld(state, sent);
        const applied = {
          cells,
          undo: undone.length === 0 ? null : { kind: "cells", changes: undone },
          ...(lost.length > 0 && { lost }),
          saved,
        };
        const isManual = ({ id }: { readonly id: string }) =>
          described.get(id)?.manual === true;
        const manual = cells.filter(isManual).map(({ name }) => name);
        const runnable = cells.filter((entry) => !isManual(entry));
        const held =
          edit.run === true && manual.length > 0
            ? `${manual.join(", ")} ${manual.length === 1 ? "is manual and" : "are manual and"} did not run. Name ${manual.length === 1 ? "it" : "them"} in notebook_run when the person asked for that change.`
            : null;

        const result =
          edit.run === true
            ? runnable.length === 0
              ? { run: null, next: null }
              : yield* Effect.gen(function* () {
                  yield* ready(opened, operations);
                  return yield* operations["runtime.run"](
                    runnable.map(({ id, etag }) => ({ id, etag })),
                  );
                }).pipe(
                  Effect.mapError((failure) => landed(failure, json(applied))),
                  Effect.flatMap(({ id }) => Runs.finished(opened, id)),
                )
            : yield* Runs.followups(opened, {
                before,
                requestId,
                cells: Digest.dependents(state, touched),
              });
        const unrun =
          edit.run !== true && result.run === null && cells.length > 0
            ? "Run the changed cells with notebook_run to see their results."
            : null;
        return {
          ...applied,
          ...result,
          next: advice(
            repeated.size === changes.length ? alreadyThere : null,
            result.next,
            held,
            unrun,
            lost.length > 0
              ? "The host withholds the code of the cells in `lost`, so `undo` cannot put it back. Tell the person."
              : null,
            toSave(saved),
          ),
        };
      });

    /** Why a try was stopped, and what the agent can do about it. */
    const stoppedBy = {
      interrupt: {
        detail: "Someone interrupted or stopped the runtime.",
        next: "Nothing changed. Ask before you try it again.",
      },
      "newer-try": {
        detail: "A later try of the cell took its place.",
        next: "Nothing changed. Read the cell before you call again.",
      },
      "other-work": {
        detail: "Someone else needed the runtime.",
        next: "Nothing changed. Call again.",
      },
    } as const;

    /** Replaces a cell's code if it works, and says why nothing changed if it does not. */
    const tryCell = (notebook: Open, edit: Input<typeof Tools.Edit, "cells">) =>
      Effect.gen(function* () {
        const { opened } = notebook;
        const operations = yield* notebook.permit(Tools.jobOf(Tools.Edit, edit));
        const [change, ...others] = edit.changes;
        let run: string | null = null;

        if (
          change?.kind !== "replace_cell" ||
          change.cell.code === undefined ||
          others.length > 0
        ) {
          return yield* Effect.fail(
            Failure.local(
              "This cannot be tried",
              "`try` takes one `replace_cell` change with the cell's `code`.",
              "Send that change alone, or leave out `try`.",
            ),
          );
        }
        const { id, code } = change.cell;

        yield* allow(opened, "mori.cell.try");
        yield* ready(opened, operations);
        const { state, changes, sent, response, repeated } = yield* applyCells(
          notebook,
          (planned) =>
            Effect.gen(function* () {
              const etag = planned.flatMap((change) =>
                change.kind === "replace_cell" ? [change.base_etag] : [],
              )[0];
              const { data, requestId } = yield* operations["mori.cell.try"](id, {
                base_etag: etag ?? "",
                code,
              });

              if (data.kind === "accepted") {
                run = data.run_id;

                return { data: data.edit, requestId };
              }
              const other =
                data.kind === "refused" && data.cell_id !== id
                  ? `Cell ${data.cell_id} could not run with it. `
                  : "";
              const place =
                data.kind === "refused" && data.error.range !== null
                  ? ` (line ${data.error.range.start.line + 1})`
                  : "";

              return yield* Effect.fail(
                data.kind === "stopped"
                  ? Failure.local(
                      "The code did not get to run",
                      stoppedBy[data.by].detail,
                      stoppedBy[data.by].next,
                    )
                  : Failure.local(
                      "The code does not work",
                      other + data.error.message + place,
                      "Nothing changed. Mend the code and call again.",
                    ),
              );
            }),
          [change],
        );
        yield* shown(opened, response.document);
        const saved = isSaved(opened, response.document);
        const undone =
          repeated.size > 0 ? [] : Undo.cells(state, changes, sent, response);
        const result =
          run === null ? { run: null, next: null } : yield* Runs.finished(opened, run);

        return {
          undo: undone.length === 0 ? null : { kind: "cells", changes: undone },
          saved,
          ...result,
          next: advice(
            repeated.size > 0 ? alreadyThere : null,
            result.next,
            toSave(saved),
          ),
        };
      });

    /**
     * Applies a patch to whatever canvas is current, in the notebook or its file, while
     * the parts it changes are as the agent last saw them.
     */
    const editCanvas = (notebook: Open, edit: Input<typeof Tools.Edit, "canvas">) =>
      Effect.gen(function* () {
        const { opened, key } = notebook;
        const operations = yield* notebook.permit(Tools.jobOf(Tools.Edit, edit));
        const { canvas: seen } = yield* reads.get(key);
        const unkept = yield* reads.unkept;
        /** The parts the patch changes that are not as it expects them, or null. */
        const conflictIn = (current: Canvas.Canvas) => {
          if (edit.base === undefined) {
            return Reads.canvasConflict(seen, current, edit.patch);
          }
          // The base is an etag of the overview, or an undo's digest of these parts.
          const whole = permitted(opened).has("mori.notebook.configure")
            ? opened.session.state.document?.app_config_etag
            : Reads.digest(json(current));
          if (whole === edit.base) {
            return null;
          }
          const parts = Reads.canvasParts(current, edit.patch);
          return Reads.digest(parts) === edit.base ? null : parts;
        };
        const patched = (current: Canvas.Canvas) => {
          const next = Canvas.apply(current, edit.patch);
          const wrong = unplaced(opened, next, edit.patch);
          if (wrong !== undefined) {
            return Result.fail(wrong);
          }
          const conflict = conflictIn(current);
          // A patch that is there already, as after an answer that was lost, changes nothing.
          return conflict === null || isSame(next, current)
            ? Result.succeed(next)
            : Result.fail(
                edit.base === undefined
                  ? changedSince("The canvas", seen !== null, conflict, unkept)
                  : undoOutdated("The canvas", conflict),
              );
        };
        /** The reply shows the whole canvas, so the agent knows it from then on. */
        const known = (canvas: Canvas.Canvas) =>
          reads.update(key, (read) => ({ ...read, canvas: Reads.canvasSeen(canvas) }));
        const undo = (replaced: Canvas.Canvas, made: Canvas.Canvas) => {
          if (isSame(replaced, made)) {
            return null;
          }
          const patch = Undo.canvas(replaced, edit.patch);
          return {
            kind: "canvas",
            patch,
            base: Reads.digest(Reads.canvasParts(made, patch)),
          };
        };
        if (!permitted(opened).has("mori.notebook.configure")) {
          let replaced = Canvas.empty;
          const { canvas, stored } = yield* layouts.edit(opened, (current) => {
            replaced = current;
            return patched(current);
          });
          yield* known(canvas);
          const undone = undo(replaced, canvas);
          return {
            canvas,
            undo: undone,
            stored,
            next: undone === null ? alreadyThere : null,
          };
        }
        for (let attempt = 0; ; attempt++) {
          const { document } = opened.session.state;
          const base = document?.app_config_etag ?? "*";
          const current = Canvas.read(document?.app_config ?? {});
          const next = yield* Effect.fromResult(patched(current));
          const outcome = yield* Effect.result(
            configure(notebook, operations, base, {
              set: { [Canvas.key]: json(next) },
            }),
          );
          if (Result.isSuccess(outcome)) {
            const { document: changed, saved } = outcome.success;
            const canvas = Canvas.read(changed.app_config);
            yield* known(canvas);
            const undone = undo(current, canvas);
            return {
              canvas,
              undo: undone,
              saved,
              next: advice(undone === null ? alreadyThere : null, toSave(saved)),
            };
          }
          if (attempt >= 4 || outcome.failure.problem.status !== 412) {
            return yield* Effect.fail(outcome.failure);
          }
          yield* Runs.until(
            opened,
            (state) => state.document?.app_config_etag !== base,
            2000,
          );
        }
      });

    /**
     * Replaces the breakpoints while the list is as the agent read it, or as an undo
     * left it. The host takes no condition, so the undo holds the list that the stream
     * shows right before the new one.
     */
    const editBreakpoints = (
      notebook: Open,
      edit: Input<typeof Tools.Edit, "breakpoints">,
    ) =>
      Effect.gen(function* () {
        const { opened, key } = notebook;
        const operations = yield* notebook.permit(Tools.jobOf(Tools.Edit, edit));
        const seen = edit.base ?? (yield* reads.get(key)).breakpoints;
        const fits = ({ breakpoints }: Session.NotebookState) =>
          Reads.digest(json(breakpoints?.cells ?? {})) === seen;
        if (seen !== null) {
          yield* Runs.until(opened, fits, moment);
        }
        const { state } = opened.session;
        const before = state.breakpoints?.cells ?? {};
        // A list nobody has set holds nothing to lose.
        if (!fits(state) && (seen !== null || Object.keys(before).length > 0)) {
          if (edit.base !== undefined) {
            return yield* Effect.fail(
              undoOutdated("The list of breakpoints", json({ breakpoints: before })),
            );
          }
          return yield* Effect.fail(
            changedSince(
              "The list of breakpoints",
              seen !== null,
              json({ breakpoints: before }),
              yield* reads.unkept,
            ),
          );
        }
        const lines: Record<string, ReadonlyArray<number>> = {};
        for (const [reference, wanted] of Object.entries(edit.lines)) {
          lines[(yield* cellOf(opened, reference)).id] = wanted;
        }
        const lists = yield* watching(
          opened,
          ({ breakpoints }) => breakpoints?.cells ?? {},
          (list) => Reads.digest(json(list)),
        );
        const { cells } =
          yield* operations["notebook.extensions.breakpoints.replace"](lines);
        const set = Reads.digest(json(cells));
        yield* reads.update(key, (read) => ({ ...read, breakpoints: set }));
        // The next edit compares with the list the agent's stream shows.
        yield* Runs.until(
          opened,
          ({ breakpoints }) => Reads.digest(json(breakpoints?.cells ?? {})) === set,
          2000,
        );
        const replaced = lists.replacedBy(set);
        return {
          breakpoints: cells,
          ...(Reads.digest(json(replaced.before)) === set
            ? { undo: null, next: alreadyThere }
            : {
                undo: { kind: "breakpoints", lines: replaced.before, base: set },
                ...(replaced.unseen && { next: replacedTheirs }),
              }),
        };
      });

    /**
     * Deletes the notebook an id names, while it is as the agent last read it.
     *
     * A path or a name can mean another project's notebook once hosts came and went. The
     * host takes no condition, so the notebook is compared right before the request.
     */
    const deleteNotebook = ({
      host,
      notebook: id,
      base_etag: named,
    }: {
      readonly host: string;
      readonly notebook: string;
      readonly base_etag?: string;
    }) =>
      Effect.gen(function* () {
        const { opened, key, permit } = yield* open({ host, notebook: id });
        const { record, session } = opened;
        if (record.id !== id) {
          return yield* Effect.fail(
            Failure.local(
              "Name the notebook by its id",
              `${id} is a path or a name, which another project's notebook can have too. Here it means ${record.id}, ${placeOf(opened.host, record)}.`,
              "Call notebook_read, make sure that it is the notebook you mean, and pass its id.",
            ),
          );
        }
        const operations = yield* permit(Tools.single.deleting);
        const base = named ?? (yield* reads.get(key)).document;
        if (base === null) {
          return yield* Effect.fail(
            unread(
              "all",
              (yield* reads.unkept) ??
                "Call notebook_read, and delete the notebook if it is the one you mean.",
            ),
          );
        }
        const current = Effect.suspend(() =>
          session.state.document?.etag === base
            ? Effect.void
            : Effect.fail(
                outdated("The notebook", {
                  etag: session.state.document?.etag ?? null,
                }),
              ),
        );
        yield* current;
        const approve = yield* Tools.Approval;
        if (!(yield* approve({ host: opened.host.id, notebook: id }))) {
          return yield* Effect.fail(Failure.declined(`The person kept ${id}.`));
        }
        // The person may have taken a while to answer.
        yield* current;
        yield* operations["notebook.delete"]().pipe(
          advising(
            "conflict",
            live(opened)
              ? "Nothing was deleted. Stop the notebook's runtime with runtime_control (`stop`), then delete it."
              : `Nothing was deleted. ${settleFile} Then read the notebook again, and delete it only if the person still wants that.`,
          ),
        );
        return json({ deleted: id });
      });

    /**
     * Writes the notebook to its file. A save can take the file's text into the notebook
     * instead, which the agent has not read, so it moves none of the agent's reads on.
     */
    const saveNotebook = ({
      host,
      notebook: name,
      decisions,
    }: {
      readonly host: string;
      readonly notebook: string;
      readonly decisions?: Readonly<Record<string, string>>;
    }) =>
      Effect.gen(function* () {
        const { opened, permit } = yield* open({ host, notebook: name });
        const operations = yield* permit(Tools.single.saving);
        const { document } = yield* operations["notebook.save"](
          opened.session.state.document?.etag ?? "*",
          decisions,
        );
        return json({ saved: document.saved_etag === document.etag });
      });

    return Tools.toolkit.of({
      catalog: ({ host: only, show = { kind: "hosts" } }) =>
        Effect.gen(function* () {
          const found = yield* hosts.hosts;
          if (show.kind === "guide") {
            if (show.notebook !== undefined) {
              const { opened } = yield* open({
                host: only ?? (yield* hostOf(found.hosts, show.notebook)).id,
                notebook: show.notebook,
              });
              return json(yield* give(guideOf(opened).sections));
            }
            if (only !== undefined) {
              return json(yield* give(hostGuides(yield* hosts.host(only))));
            }
            return json({
              ...(yield* give([Instructions.instructions])),
              hosts: found.hosts.map((entry) => ({
                host: entry.id,
                guides: hostGuides(entry).map((item) => item.title),
              })),
              next: "Call catalog (`guide`) with a notebook before you change that notebook.",
            });
          }

          const entries = yield* Effect.forEach(
            found.hosts.filter((entry) => only === undefined || entry.id === only),
            (entry) =>
              show.include_sources === true
                ? withSources(entry)
                : Effect.succeed(catalog(entry)),
          );
          // The agent sees what runs under each name now, so it means these from here on.
          yield* Effect.forEach(
            found.hosts.filter((entry) => only === undefined || entry.id === only),
            (entry) => reads.meet(entry.id, rootsOf(entry)),
            { discard: true },
          );
          return json({
            hosts: entries,
            ...Digest.said({
              unreachable: found.unreachable,
              discovery_failure: found.failure,
            }),
            next:
              found.failure?.next ??
              "Call notebook_read with a host id and a notebook's id or path.",
          });
        }).pipe(called("catalog")),

      notebook_read: ({ host, notebook: name, view = { kind: "overview" } }) =>
        Effect.gen(function* () {
          const notebook = yield* open({ host, notebook: name });
          const { opened, key } = notebook;
          const { state } = opened.session;
          switch (view.kind) {
            case "output": {
              const operations = yield* notebook.permit(Tools.jobOf(Tools.View, view));
              return json({
                text: yield* operations["mori.output.read"](
                  view.output_id,
                  view.revision,
                ),
              });
            }
            case "changes": {
              const { cursor, run, timeout_ms: timeout = 10_000 } = view;
              const isOver = () =>
                opened.session.state.runs.get(run ?? "")?.state.status === "completed";
              const { events, reset } = yield* collect(notebook.follow, {
                session: opened.session,
                cursor,
                run,
                timeout,
              });
              if (reset) {
                yield* reads.forget(key);
                return json({
                  reset: true,
                  events: [],
                  cursor: opened.session.cursor,
                  next: "The host could not resume from the cursor, so your earlier reads no longer hold. Call notebook_read for the current state, then follow from this cursor.",
                });
              }
              if (events.some((event) => completes(event, run))) {
                // The agent's own stream can trail the one that just reported the run.
                yield* Runs.until(opened, isOver, 2000);
              }
              const now = opened.session.state;
              const record = run === undefined ? undefined : now.runs.get(run);
              const telling = events.flatMap((event, index) => {
                const data = summarize(event, hosts.identity);
                return data === undefined ? [] : [{ index, event: event.event, data }];
              });
              const { taken, rest } = Digest.page(telling, changesLimit);
              // The next read goes on after the last event this one shows.
              const upTo =
                rest[0] === undefined ? events : events.slice(0, rest[0].index);
              return json({
                events: taken.map(({ event, data }) => ({ event, data })),
                ...Digest.said({
                  run: record === undefined ? null : Digest.runs(now, [record]),
                }),
                cursor: upTo.findLast((event) => event.id !== undefined)?.id ?? cursor,
                ...(rest.length > 0 && {
                  next: `${rest.length} more ${rest.length === 1 ? "event" : "events"} did not fit. Call notebook_read (\`changes\`) with this cursor for them.`,
                }),
              });
            }
            case "cells": {
              const ids: Array<string> = [];
              for (const reference of view.cells ?? []) {
                const found = Session.named(state, reference);
                if (found.length === 0) {
                  return yield* Effect.fail(unknownCell(opened, reference));
                }
                ids.push(...found);
              }
              const digest = Digest.cells(
                state,
                view.cells === undefined ? undefined : ids,
              );
              yield* reads.update(key, (read) => {
                const etags = digest.cells.map(({ id, etag }) => [id, etag] as const);
                const full = new Set(etags.map(([id]) => id));
                return {
                  ...read,
                  version: state.document?.version ?? 0,
                  // Only a read of every cell shows the whole document.
                  document:
                    view.cells === undefined && full.size === state.cells.size
                      ? (state.document?.etag ?? null)
                      : read.document,
                  cells: { ...read.cells, ...Object.fromEntries(etags) },
                  parameters: Object.fromEntries(
                    Object.entries(read.parameters).filter(([id]) => !full.has(id)),
                  ),
                };
              });
              const guide = yield* unseen(opened);
              return json({
                ...(guide !== null && { guide }),
                ...digest,
                cursor: opened.session.cursor,
              });
            }
            case "overview": {
              const { notebook: record, ...digest } = Digest.notebook(state);
              // A canvas file that did not read leaves the rest of the notebook readable.
              const canvas = permitted(opened).has("mori.notebook.configure")
                ? {}
                : yield* layouts.read(opened).pipe(
                    Effect.match({
                      onSuccess: (stored) =>
                        stored === null ? {} : { canvas: stored },
                      onFailure: (canvas_failure) => ({ canvas: null, canvas_failure }),
                    }),
                  );
              const shownCanvas = "canvas" in canvas ? canvas.canvas : digest.canvas;
              yield* reads.update(key, (read) => ({
                ...read,
                parameters: Object.fromEntries(
                  digest.cells.flatMap(({ id, parameters = [] }) => {
                    const etag = state.cells.get(id)?.etag;
                    return etag === undefined ||
                      parameters.length === 0 ||
                      Revisions.recorded(read.cells, id) === etag
                      ? []
                      : [[id, etag]];
                  }),
                ),
                order: state.document?.order_etag ?? null,
                version: state.document?.version ?? 0,
                document: state.document?.etag ?? null,
                appConfig: state.document?.app_config_etag ?? null,
                canvas: shownCanvas === null ? null : Reads.canvasSeen(shownCanvas),
                breakpoints: Reads.digest(json(state.breakpoints?.cells ?? {})),
              }));
              return json({
                host: opened.host.id,
                notebook: record === null ? null : brief(record),
                guide: yield* unseen(opened),
                ...digest,
                ...canvas,
                // These have no etag of the host's, so an edit names this one as its base.
                ...("canvas" in canvas &&
                  canvas.canvas !== null && {
                    canvas_etag: Reads.digest(json(canvas.canvas)),
                  }),
                ...(state.breakpoints !== null && {
                  breakpoints_etag: Reads.digest(json(state.breakpoints.cells)),
                }),
                ...Digest.said({ without: Tools.lacking(permitted(opened)) }),
                cursor: opened.session.cursor,
              });
            }
          }
        }).pipe(
          called(
            "notebook_read",
            view.kind === "changes" ? (view.timeout_ms ?? 10_000) : 0,
          ),
        ),

      data_query: ({ host, notebook: name, source }) =>
        Effect.gen(function* () {
          const { opened, permit } = yield* open({ host, notebook: name });
          switch (source.kind) {
            case "table": {
              const operations = yield* permit(Tools.jobOf(Tools.Source, source));
              return json(
                yield* operations["mori.relation.query"](
                  source.execution_id,
                  source.revision,
                  source.query ?? firstRows,
                ),
              );
            }
            case "selection_sql": {
              const operations = yield* permit(Tools.jobOf(Tools.Source, source));
              const response = yield* operations["mori.relation.export"](
                source.execution_id,
                source.revision,
                "sql",
                source.selection,
              );
              return json({
                sql: yield* Effect.tryPromise({
                  try: () => response.text(),
                  catch: Failure.unreachable,
                }),
              });
            }
            case "variable": {
              const operations = yield* permit(Tools.jobOf(Tools.Source, source));
              return json(
                yield* readVariable(opened, operations["mori.value.read"], source),
              );
            }
            case "schema": {
              const operations = yield* permit(Tools.jobOf(Tools.Source, source));
              const schema = yield* operations["mori.sql.catalog"]();
              return json(yield* relations(schema, source.relations));
            }
            case "relation": {
              const operations = yield* permit(Tools.jobOf(Tools.Source, source));
              const { reference, revision, query = firstRows } = source;
              return json(
                yield* operations["mori.sql.catalog.query"]({
                  reference,
                  revision,
                  query,
                }),
              );
            }
            case "input": {
              const operations = yield* permit(Tools.jobOf(Tools.Source, source));
              const { cell, target, binding } = source;

              const { bindings, cells } = opened.session.state;
              const solved = yield* operations["mori.result.solve"]({
                cell_id: cell,
                etag: cells.get(cell)?.etag ?? "",
                target,
                ...(binding !== undefined && { input: binding }),
              });

              return json(
                "shown" in solved
                  ? {
                      ...solved,
                      message: Results.say(
                        solved,
                        bindings.get(solved.input)?.label ?? solved.input,
                      ),
                    }
                  : solved,
              );
            }
            case "draft": {
              const operations = yield* permit(Tools.jobOf(Tools.Source, source));
              const preview = yield* operations["mori.sql.preview"](source.code);
              return json({ output: Digest.media(preview) });
            }
          }
        }).pipe(called("data_query")),

      notebook_render: ({ host, notebook: name, ...request }) =>
        Effect.gen(function* () {
          const { opened } = yield* open({ host, notebook: name });
          const { render, data } = yield* Runs.answered(
            renders.render(
              opened.host,
              { notebook: opened.record.id, ...request },
              { name: hosts.name, identity: hosts.identity },
            ),
            () => Failure.unreachable(new Error("The render took too long.")),
          );
          return json({ ...render, data });
        }).pipe(called("notebook_render", transfer)),

      notebook_edit: ({ host, notebook: name, edit }) =>
        Effect.gen(function* () {
          const notebook = yield* open({ host, notebook: name });
          const { opened, permit } = notebook;
          switch (edit.kind) {
            case "cells":
              return json(
                yield* edit.try === true
                  ? tryCell(notebook, edit)
                  : editCells(notebook, edit),
              );
            case "canvas":
              return json(yield* editCanvas(notebook, edit));
            case "guide": {
              const operations = yield* permit(Tools.jobOf(Tools.Edit, edit));
              const { config, base, isThere, saved } = yield* editConfig(
                notebook,
                operations,
                {
                  what: "The app config",
                  keys: [Guide.key],
                  base: edit.base,
                  change:
                    edit.text === null
                      ? { remove: [Guide.key] }
                      : { set: { [Guide.key]: edit.text } },
                },
              );
              return json({
                undo: isThere
                  ? null
                  : { kind: "guide", text: config[Guide.key] ?? null, base },
                saved,
                next: advice(isThere ? alreadyThere : null, toSave(saved)),
              });
            }
            case "app_config": {
              const operations = yield* permit(Tools.jobOf(Tools.Edit, edit));
              const { kind, base: expected, ...change } = edit;
              const keys = [...Object.keys(edit.set ?? {}), ...(edit.remove ?? [])];
              const { config, base, isThere, saved } = yield* editConfig(
                notebook,
                operations,
                {
                  what: "The app config",
                  keys,
                  base: expected,
                  change,
                },
              );
              return json({
                undo: isThere ? null : { kind, ...Undo.appConfig(config, keys), base },
                saved,
                next: advice(isThere ? alreadyThere : null, toSave(saved)),
              });
            }
            case "breakpoints":
              return json(yield* editBreakpoints(notebook, edit));
            case "host_config": {
              const operations = yield* permit(Tools.jobOf(Tools.Edit, edit));
              const { kind, source_id, base: expected, set = [], unset = [] } = edit;
              const paths = [...set.map(({ path }) => path), ...unset];
              const holding = (
                values: Readonly<Record<string, Schema.JsonObject>> | undefined,
              ) => Reads.digest(Undo.configured(values?.[source_id] ?? {}, paths));
              const holds = (digest: string) => (state: Session.NotebookState) =>
                holding(state.configuration?.source_values) === digest;
              if (
                expected !== undefined &&
                !(yield* Runs.until(opened, holds(expected), moment))
              ) {
                const now = opened.session.state.configuration?.source_values;
                return yield* Effect.fail(
                  undoOutdated(
                    "The configuration",
                    json(Undo.configured(now?.[source_id] ?? {}, paths)),
                  ),
                );
              }
              const values = yield* watching(
                opened,
                ({ configuration }) => configuration?.source_values[source_id] ?? {},
                (held) => Reads.digest(Undo.configured(held, paths)),
              );
              const { source_values: after } = yield* operations[
                "notebook.extensions.configuration.set"
              ]({
                source_id,
                changes: [...set, ...unset.map((path) => ({ path, unset: true }))],
              });
              const base = holding(after);
              // An undo that follows at once compares with what the stream shows.
              yield* Runs.until(opened, holds(base), catchUp);
              const { before, unseen } = values.replacedBy(base);
              const { undo, lost } = Undo.configuration(before, paths);
              const next = advice(
                unseen ? replacedTheirs : null,
                lost.length === 0
                  ? null
                  : `\`undo\` cannot put back the ${lost.length === 1 ? "secret" : "secrets"} at ${lost.join(", ")}, because the host never shows ${lost.length === 1 ? "it" : "them"}. Tell the person that the old value is gone.`,
              );
              return json({
                undo:
                  Object.keys(undo).length === 0
                    ? null
                    : { kind, source_id, ...undo, base },
                ...(lost.length > 0 && { lost }),
                ...(next !== null && { next }),
              });
            }
          }
        }).pipe(acting("notebook_edit")),

      notebook_interact: ({ host, notebook: name, action }) =>
        Effect.gen(function* () {
          const { opened, permit } = yield* open({ host, notebook: name });
          const { session } = opened;
          switch (action.kind) {
            case "binding": {
              const operations = yield* permit(Tools.jobOf(Tools.Interaction, action));
              const { id, value } = action;
              if (!session.state.bindings.has(id)) {
                yield* ready(opened, operations);
                yield* Runs.until(opened, (state) => state.bindings.has(id), 5000);
              }
              const { base } = action;
              if (
                base !== undefined &&
                !(yield* Runs.until(
                  opened,
                  ({ bindings }) =>
                    Reads.digest(bindings.get(id)?.value ?? null) === base,
                  moment,
                ))
              ) {
                return yield* Effect.fail(
                  undoOutdated(
                    `Binding ${id}`,
                    json({ value: session.state.bindings.get(id)?.value ?? null }),
                  ),
                );
              }
              const { state } = session;
              const at = state.bindings.get(id);
              if (at === undefined) {
                const published = [...state.bindings.keys()];
                return yield* Effect.fail(
                  Failure.local(
                    "Unknown binding",
                    published.length === 0
                      ? `The notebook's runtime publishes no bindings, so it has no ${id}.`
                      : `The notebook's runtime publishes ${published.join(", ")}, and no ${id}.`,
                    "Pass a binding id from `bindings` in notebook_read.",
                  ),
                );
              }
              const readers = Digest.downstream(state, id);
              // A runtime whose cells declared the binding reruns its readers itself.
              const runs = !Digest.boundInRuntime(state, id) && readers.length > 0;
              if (runs) {
                yield* allow(opened, "runtime.run");
              }
              const before = Runs.begun(state);
              const { data, requestId } = yield* operations["mori.binding.commit"](id, {
                runtime_id: at.runtime_id,
                revision: at.revision,
                value,
              });
              const committed = {
                binding: { id, value: data.value, revision: data.revision },
                undo: {
                  kind: "binding",
                  id,
                  value: at.value,
                  base: Reads.digest(data.value),
                },
              };
              const result = runs
                ? yield* operations["runtime.run"](
                    readers.map((cell) => ({ id: cell })),
                  ).pipe(
                    Effect.mapError((failure) => landed(failure, json(committed))),
                    Effect.flatMap((run) =>
                      Runs.finished(opened, run.id, { brief: true }),
                    ),
                  )
                : yield* Runs.followups(
                    opened,
                    { before, requestId, cells: new Set(readers) },
                    { brief: true },
                  );
              return json({
                ...committed,
                ...result,
                next:
                  result.run === null
                    ? `No cell reads ${id} in this runtime, so none reran.`
                    : result.next,
              });
            }
            case "input": {
              const operations = yield* permit(Tools.jobOf(Tools.Interaction, action));
              const asked = session.state.inputs.get(action.id);
              const input = yield* operations["input.reply"](action.id, action.value);
              const run =
                asked === undefined
                  ? undefined
                  : session.state.executions.get(asked.execution_id)?.run_id;
              if (run === undefined || run === null) {
                return json({ input, cursor: session.cursor });
              }
              yield* Runs.until(
                opened,
                (state) => state.inputs.get(action.id)?.status !== "pending",
                5000,
              );
              return json({ input, ...(yield* Runs.finished(opened, run)) });
            }
            case "message": {
              const operations = yield* permit(Tools.jobOf(Tools.Interaction, action));
              yield* operations["notebook.emit"]({
                type: agentMessage,
                data: {
                  message: action.text,
                  to: action.to ?? null,
                  sender: hosts.name,
                },
              });
              return json({ sent: true });
            }
            case "event": {
              const operations = yield* permit(Tools.jobOf(Tools.Interaction, action));
              yield* operations["notebook.emit"]({
                type: action.type,
                data: action.data ?? null,
              });
              return json({ sent: true });
            }
          }
        }).pipe(acting("notebook_interact")),

      notebook_run: ({ host, notebook: name, cells }) =>
        Effect.gen(function* () {
          const { opened, key, permit } = yield* open({ host, notebook: name });
          const operations = yield* permit(Tools.single.running);
          const read = yield* reads.get(key);
          const requested = yield* Effect.forEach(
            cells ?? Digest.stale(opened.session.state),
            (reference) =>
              Effect.map(cellOf(opened, reference), ({ id }) => {
                const etag = Revisions.recorded(read.cells, id);
                return etag === undefined ? { id } : { id, etag };
              }),
          );
          if (requested.length === 0) {
            return json({
              run: null,
              next: "Every cell is current. Name the cells to run them again.",
            });
          }
          yield* ready(opened, operations);
          const { id } = yield* operations["runtime.run"](requested);
          return json(yield* Runs.finished(opened, id));
        }).pipe(acting("notebook_run")),

      notebook_execute: ({ host, notebook: name, code }) =>
        Effect.gen(function* () {
          const { opened, permit } = yield* open({ host, notebook: name });
          const operations = yield* permit(Tools.single.executing);
          yield* ready(opened, operations);
          const { id } = yield* operations["runtime.execute"](code);
          return json(yield* Runs.finished(opened, id));
        }).pipe(acting("notebook_execute")),

      runtime_control: ({ host, notebook: name, action }) =>
        Effect.gen(function* () {
          const { opened, permit } = yield* open({ host, notebook: name });
          switch (action.kind) {
            case "start": {
              const operations = yield* permit(Tools.jobOf(Tools.Control, action));
              return json({
                runtime: statusOf(yield* ready(opened, operations, action.decisions)),
              });
            }
            case "stop": {
              const operations = yield* permit(Tools.jobOf(Tools.Control, action));
              const stopped = yield* operations["runtime.stop"]();
              yield* Runs.until(
                opened,
                ({ runtime }) =>
                  runtime?.id !== stopped.id || runtime.state.status === "ended",
                15_000,
              );
              const now = opened.session.state.runtime;
              return json({
                runtime:
                  now?.id === stopped.id
                    ? statusOf(now)
                    : { id: stopped.id, status: "ended" },
              });
            }
            case "restart": {
              const operations = yield* permit(Tools.jobOf(Tools.Control, action));
              const previous = opened.session.state.runtime?.id;
              const replacement = yield* operations["runtime.restart"]();
              const now = yield* Runs.runtime(opened, previous);
              return json({
                runtime: statusOf(
                  now === null || now.id === previous ? replacement : now,
                ),
                next:
                  now?.state.status === "ready"
                    ? "The new runtime holds no values. Run the cells you need."
                    : "The runtime is not ready. Call notebook_read to see it.",
              });
            }
            case "interrupt": {
              const operations = yield* permit(Tools.jobOf(Tools.Control, action));
              return json({
                runtime: statusOf(yield* operations["runtime.interrupt"]()),
              });
            }
            case "cancel": {
              const operations = yield* permit(Tools.jobOf(Tools.Control, action));
              return json({
                run: statusOf(yield* operations["runtime.cancel"](action.run_id)),
              });
            }
          }
        }).pipe(acting("runtime_control")),

      notebook_save: (target) => saveNotebook(target).pipe(acting("notebook_save")),

      notebook_create: ({ host: id, project: reference, from }) =>
        Effect.gen(function* () {
          const host = yield* hosts.host(id);
          yield* recognized(id, host);
          const project = yield* projectOf(host, reference);
          const operations = Operations.onHost(host.client);
          const sources =
            "Call catalog with `include_sources: true`, which lists the `sql_sources` a join takes and the `import_formats` of each project that has them.";
          const unoffered = Failure.local(
            "Not permitted",
            `Project ${project.name} takes no notebook made from a \`${from.kind}\`.`,
            sources,
          );
          const permit = <Op extends Operations.Id>(
            job: Tools.Access<Op>,
          ): Effect.Effect<
            Pick<Operations.HostOperations, Op & keyof Operations.HostOperations>,
            Failure.Failure
          > =>
            Tools.permits(job, new Set(project.operations))
              ? Effect.succeed(operations)
              : Effect.fail(unoffered);
          /** The reply for a new notebook, once the catalog lists it for the next call. */
          const listed = (notebook: NotebookOutput) =>
            Effect.tryPromise({
              try: () =>
                host.catalog.waitFor((state) => state.notebooks.has(notebook.id)),
              catch: (error) => error,
            }).pipe(
              // A page reads the catalog again on its next call, so it follows none here.
              Effect.catchIf(Schema.is(Session.SessionClosed), () => Effect.void),
              Effect.matchEffect({
                onSuccess: () =>
                  Effect.succeed(
                    "Call notebook_read with its id to start working in it.",
                  ),
                onFailure: (error) =>
                  Effect.as(
                    Effect.logWarning(
                      "mori.agent.notebook_unlisted",
                      Cause.fail(error),
                    ),
                    "The host made it and does not list it yet. Call catalog until it does, then notebook_read with its id.",
                  ),
              }),
              Effect.map((next) =>
                json({
                  on: placeOf(host, notebook),
                  notebook: brief(notebook),
                  next,
                }),
              ),
            );
          switch (from.kind) {
            case "blank": {
              const ask = yield* permit(Tools.jobOf(Tools.Origin, from));
              const notebook = yield* ask["notebook.create"]({
                project_id: project.id,
                ...(project.root === null ? { name: from.path } : { path: from.path }),
              }).pipe(
                advising(
                  "conflict",
                  "Pass another `path`, or call notebook_read with this one to work in what is there.",
                ),
              );
              return yield* listed(notebook);
            }
            case "join": {
              const ask = yield* permit(Tools.jobOf(Tools.Origin, from));
              /** A source by its path or name too, as every other tool takes a notebook. */
              const source = (reference: string) =>
                Session.notebookNamed(host.catalog.state.notebooks.values(), reference)
                  ?.id ?? reference;
              const notebook = yield* ask["mori.sql.join"](
                project.id,
                source(from.left),
                source(from.right),
              ).pipe(advising("forbidden", sources));
              return yield* listed(notebook);
            }
            case "file": {
              const ask = yield* permit(Tools.jobOf(Tools.Origin, from));
              const file = yield* files.read(from.path);
              const notebook = yield* ask["mori.files.import"](
                project.id,
                file.name,
                file.bytes,
              ).pipe(
                advising(
                  "conflict",
                  "Pass the `path` of a copy with another file name, or call notebook_read with the file's name to work in what is there.",
                ),
              );
              return yield* listed(notebook);
            }
          }
        }).pipe(acting("notebook_create", from.kind === "file" ? transfer : 0)),

      notebook_manage: ({ host, notebook: name, action }) =>
        Effect.gen(function* () {
          const { opened, permit } = yield* open({ host, notebook: name });
          const { session } = opened;
          const now = () => session.state.notebook ?? opened.record;
          /** Changes the notebook's `field`, which an undo expects to hold `base`. */
          const update = (
            field: "name" | "path",
            value: string,
            base: string | undefined,
            operations: Pick<Operations.NotebookOperations, "notebook.update">,
          ) =>
            Effect.gen(function* () {
              if (
                base !== undefined &&
                !(yield* Runs.until(opened, () => now()[field] === base, moment))
              ) {
                return yield* Effect.fail(
                  undoOutdated(`The notebook's ${field}`, brief(now())),
                );
              }
              const values = yield* watching(
                opened,
                (state) => (state.notebook ?? opened.record)[field],
                String,
              );
              const made = yield* operations["notebook.update"](
                field === "name" ? { name: value } : { path: value },
              ).pipe(
                advising(
                  "conflict",
                  `Nothing changed. When the path is taken, pass another one. ${settleFile} Then move it again.`,
                ),
              );
              // The next change's undo puts back what the stream shows by then.
              yield* Runs.until(opened, () => now()[field] === made[field], catchUp);
              const { before, unseen } = values.replacedBy(String(made[field]));
              return json({
                notebook: brief(made),
                ...(unseen && { next: replacedTheirs }),
                undo:
                  before === null || made[field] === null || before === made[field]
                    ? null
                    : { kind: action.kind, [field]: before, base: made[field] },
              });
            });
          switch (action.kind) {
            case "move": {
              const operations = yield* permit(Tools.jobOf(Tools.Manage, action));
              return yield* update("path", action.path, action.base, operations);
            }
            case "rename": {
              const operations = yield* permit(Tools.jobOf(Tools.Manage, action));
              return yield* update("name", action.name, action.base, operations);
            }
            case "open": {
              const operations = yield* permit(Tools.jobOf(Tools.Manage, action));
              return json(yield* operations["notebook.open"]());
            }
          }
        }).pipe(acting("notebook_manage")),

      data_export: ({ host, notebook: name, path, overwrite = false, ...table }) =>
        Effect.gen(function* () {
          const { permit } = yield* open({ host, notebook: name });
          const operations = yield* permit(Tools.single.exporting);
          const response = yield* operations["mori.relation.export"](
            table.execution_id,
            table.revision,
            "parquet",
            table.columns === undefined ? {} : { columns: table.columns },
          );
          const bytes = yield* Effect.tryPromise({
            try: () => response.arrayBuffer(),
            catch: Failure.unreachable,
          });
          return json({
            path: yield* files.write(path, new Uint8Array(bytes), { overwrite }),
            bytes: bytes.byteLength,
          });
        }).pipe(called("data_export", transfer)),

      notebook_delete: (target) =>
        deleteNotebook(target).pipe(acting("notebook_delete")),
    });
  }),
);
