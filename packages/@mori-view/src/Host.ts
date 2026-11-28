/**
 * Reads the catalog of one host: its notebooks, their runtimes, and who is attached.
 *
 * {@link Notebooks} is a query keyed by the host's gateway id. Every component that
 * shows the same host shares one cache entry, refetched every few seconds while any
 * of them is mounted.
 *
 * @example
 * ```ts
 * import * as Host from "@mori/view/Host";
 *
 * const HostCard = Html.component({
 *   name: "HostCard",
 *   props: Schema.Struct({ host: Schema.String }),
 *   model: Schema.Struct({}),
 *   message: Schema.Never,
 *   queries: { catalog: { query: Host.Notebooks, args: ({ props }) => ({ host: props.host }) } },
 * });
 * ```
 *
 * @module
 */
import { Query } from "@effect/ui";
import * as Session from "@mori/clients/Session";
import { DateTime, Deferred, Effect, Option, Schema, Semaphore } from "effect";
import * as Gateway from "./Gateway.ts";
import { Attachment, Runtime } from "./Presence.ts";

/** A notebook as the host's catalog describes it. */
export const Notebook = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  path: Schema.NullOr(Schema.String),
  project: Schema.String,
  engines: Schema.Array(Schema.String),
  /** The runtime's status, or null while the notebook has none. */
  runtime: Schema.NullOr(Runtime),
  attachments: Schema.Array(Attachment),
  modifiedAt: Schema.NullOr(Schema.Number),
});
export type Notebook = typeof Notebook.Type;

/** A project, the unit a host indexes notebooks in. */
export const Project = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  root: Schema.NullOr(Schema.String),
  status: Schema.Literals(["indexing", "indexed", "partial"]),
});
export type Project = typeof Project.Type;

/** What a host's catalog says, with notebooks in name order. */
export const Catalog = Schema.Struct({
  phase: Schema.Literals(["snapshot", "replay", "live"]),
  connection: Schema.Literals(["connecting", "connected", "closed"]),
  operations: Schema.Array(Schema.String),
  projects: Schema.Array(Project),
  notebooks: Schema.Array(Notebook),
});
export type Catalog = typeof Catalog.Type;

/** The host did not send its catalog. */
export class Disconnected extends Schema.TaggedError<Disconnected>()("Disconnected", {
  message: Schema.String,
}) {}

const millis = (iso: string | null) =>
  iso === null
    ? null
    : DateTime.make(iso).pipe(Option.map(DateTime.toEpochMillis), Option.getOrNull);

/** Folds a `@mori/clients` catalog state into a {@link Catalog}. */
export function fromState(state: Session.CatalogState): Catalog {
  const runtimes = Session.runtimesByNotebook(state);
  const attachments = Session.attachmentsByNotebook(state);

  return {
    phase: state.phase,
    connection: state.status,
    operations: state.host?.operations ?? [],
    projects: [...state.projects.values()].map((project) => ({
      id: project.id,
      name: project.name,
      root: project.root,
      status: project.status,
    })),
    notebooks: [...state.notebooks.values()]
      .map((notebook): Notebook => {
        const runtime = runtimes.get(notebook.id);

        return {
          id: notebook.id,
          name: notebook.name,
          path: notebook.path,
          project: notebook.project_id,
          engines: Object.keys(state.composites.get(notebook.id)?.engines ?? {}),
          runtime:
            runtime === undefined
              ? null
              : {
                  id: runtime.id,
                  status: runtime.state.status,
                  message:
                    runtime.state.status === "starting" ? runtime.state.message : null,
                  failed:
                    runtime.state.status === "ended" &&
                    runtime.state.outcome.kind === "failed",
                },
          attachments: (attachments.get(notebook.id) ?? []).map((attachment) => ({
            id: attachment.id,
            kind: attachment.kind,
            name: attachment.name,
            identity: attachment.identity,
            createdAt: millis(attachment.created_at) ?? 0,
          })),
          modifiedAt: millis(notebook.modified_at),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * The catalog of one host, read once per fetch and refetched every few seconds.
 *
 * Each read opens the catalog stream, takes its snapshot, and closes it, so a page
 * that lists many hosts keeps no stream open per host. A browser allows six
 * connections to the gateway's origin, and a notebook's own stream needs one, so
 * reads share four. A read fails as soon as the stream is refused, since the next
 * refetch is the retry. Hosts whose last read failed retry through one of the four
 * connections, so a batch of slow hosts never holds back the hosts that answer.
 */
export class Notebooks extends Query.Service<Notebooks>()("@mori/view/Host/Notebooks", {
  args: { host: Schema.String },
  success: Catalog,
  error: Disconnected,
  staleTime: "2 seconds",
  refetchInterval: "5 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const answering = yield* Semaphore.make(3);
      const retrying = yield* Semaphore.make(1);
      const failing = new Set<string>();

      const read = (host: string) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const refused = Deferred.makeUnsafe<never, Disconnected>();
            const session = new Session.HostSession(
              gateway.client(host, (response) => {
                if (!response.ok) {
                  Deferred.doneUnsafe(
                    refused,
                    Effect.fail(
                      new Disconnected({
                        message: `The host did not answer (HTTP ${response.status}).`,
                      }),
                    ),
                  );
                }
              }),
            );

            return { session, refused };
          }),
          ({ session, refused }) =>
            Effect.raceFirst(
              Effect.tryPromise({
                try: () => session.waitFor((state) => state.phase === "live", 4000),
                catch: () => new Disconnected({ message: "The host did not answer." }),
              }),
              Deferred.await(refused),
            ).pipe(Effect.map(fromState)),
          ({ session }) => Effect.sync(() => session.close()),
        );

      return ({ host }) =>
        read(host).pipe(
          (failing.has(host) ? retrying : answering).withPermits(1),
          Effect.tap(() => Effect.sync(() => failing.delete(host))),
          Effect.tapError(() => Effect.sync(() => failing.add(host))),
        );
    }),
  );
}
