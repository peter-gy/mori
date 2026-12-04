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
import type { NotebookStreamEvent } from "@mori/clients/Client";
import * as Guide from "@mori/protocol/Guide";
import { Effect, Schema } from "effect";
import * as Digest from "./Digest.ts";
import * as Hosts from "./Hosts.ts";
import * as Reads from "./Reads.ts";
import { toolkit } from "./Tools.ts";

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

/** Implements every tool against {@link Hosts.Service} and {@link Reads.Service}. */
export const layer = toolkit.toLayer(
  Effect.gen(function* () {
    const hosts = yield* Hosts.Service;
    const reads = yield* Reads.Service;
    /** The guide text each notebook was last given, so a reread shows only a change. */
    const delivered = new Map<string, string>();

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

      notebook_read: ({ host, notebook, cells, code }) =>
        Effect.gen(function* () {
          const opened = yield* hosts.open({ host, notebook });
          const state = opened.session.state;
          const digest = Digest.notebook(state, { cells, code });
          yield* reads.record(readKey(opened), {
            cells: Object.fromEntries(digest.cells.map((cell) => [cell.id, cell.etag])),
            order: state.document?.order_etag,
            appConfig: state.document?.app_config_etag,
          });
          const guide = guideOf(opened);
          const seen = delivered.get(readKey(opened));
          delivered.set(readKey(opened), guide.text);
          return json({
            host: opened.host.id,
            ...digest,
            guide:
              seen === guide.text
                ? {
                    unchanged: true,
                    sections: guide.sections.map((section) => section.title),
                  }
                : guide.text,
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
            return json({
              reset: true,
              events: [],
              next: "The cursor is too old to resume from. Call notebook_read for the current state and a new cursor.",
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
            run: record === undefined ? null : Digest.run(opened.session.state, record),
            cursor:
              collected.events.findLast((event) => event.id !== undefined)?.id ??
              cursor,
          });
        }),
    });
  }),
);
