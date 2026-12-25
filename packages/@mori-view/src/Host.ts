/**
 * Reads the catalog of one host: its notebooks, their runtimes, and who is attached.
 *
 * {@link Notebooks} is a query keyed by the host's gateway id. Every component that
 * shows the same host shares one cache entry, refetched every few seconds while any
 * of them is mounted. `Manage` changes what a catalog lists.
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
import { Catalog } from "@mori/clients/Catalog";
import type { Project } from "@mori/clients/Catalog";
import { Query } from "effect/ui";
import { Effect, Schema, Semaphore } from "effect";
import * as Gateway from "./Gateway.ts";

export { Catalog, Notebook, Project } from "@mori/clients/Catalog";

/** Projects where this client may create a notebook. */
export const creatable = (catalog: Catalog): ReadonlyArray<Project> =>
  catalog.operations.includes("notebook.create")
    ? catalog.projects.filter((project) =>
        project.operations.includes("notebook.create"),
      )
    : [];

const importOperations = ["mori.files.import", "mori.files.formats"];

/** Rooted projects that accept data files from this client and list their file types. */
export const importable = (catalog: Catalog): ReadonlyArray<Project> =>
  importOperations.every((operation) => catalog.operations.includes(operation))
    ? catalog.projects.filter(
        (project) =>
          project.root !== null &&
          importOperations.every((operation) => project.operations.includes(operation)),
      )
    : [];

/** Lists SQL projects offering source selection and join notebooks. */
export const joinable = (catalog: Catalog): ReadonlyArray<Project> =>
  catalog.projects.filter((project) =>
    ["mori.sql.sources", "mori.sql.join"].every(
      (operation) =>
        catalog.operations.includes(operation) &&
        project.operations.includes(operation),
    ),
  );

const CatalogTag = Query.Tag("@mori/view/Host/catalog");

/** The host did not send its catalog. */
export class Disconnected extends Schema.TaggedError<Disconnected>()(
  "@mori/view/CatalogDisconnected",
  {
    message: Schema.String,
  },
) {}

/**
 * The catalog of one host, read once per fetch and refetched every few seconds.
 *
 * The gateway reads the host's catalog and answers it whole, or says that it has not
 * changed. A browser allows six connections to the gateway's origin, and a notebook's
 * own stream needs one, so reads share four. Hosts whose last read failed retry through
 * one of the four, so a batch of slow hosts never holds back the hosts that answer.
 */
export class Notebooks extends Query.Service<Notebooks>()("@mori/view/Host/Notebooks", {
  args: { host: Schema.String },
  success: Catalog,
  error: Disconnected,
  staleTime: "2 seconds",
  refetchInterval: "5 seconds",
  tags: [CatalogTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const answering = yield* Semaphore.make(3);
      const retrying = yield* Semaphore.make(1);
      const failing = new Set<string>();

      const read = Effect.fnUntraced(function* (host: string) {
        const path = `/api/hosts/${encodeURIComponent(host)}/catalog`;
        const response = yield* gateway.request(path);

        if (!response.ok) {
          return yield* new Disconnected(
            yield* Gateway.reasonOf(response, "The host did not answer."),
          );
        }
        return yield* Gateway.readJson(Catalog)(response);
      });

      return ({ host }) =>
        read(host).pipe(
          Effect.timeoutOrElse({
            duration: "6 seconds",
            orElse: () => new Disconnected({ message: "The host did not answer." }),
          }),
          Effect.catchTag("@mori/view/Unreachable", ({ message }) =>
            Effect.fail(new Disconnected({ message })),
          ),
          (failing.has(host) ? retrying : answering).withPermits(1),
          Effect.tap(() => Effect.sync(() => failing.delete(host))),
          Effect.tapError(() => Effect.sync(() => failing.add(host))),
        );
    }),
  );
}
