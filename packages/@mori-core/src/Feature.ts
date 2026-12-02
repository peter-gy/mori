/**
 * Protocol features that a host package serves beside the core routes.
 *
 * Core serves the routes of `Protocol.Api`. The host that offers any other feature
 * supplies that feature's handlers. The package builds a {@link Feature} from the
 * feature's API and handlers and passes it to `Host.make`, and `Http` mounts it beside
 * the core routes. Handlers reach a notebook's engine through
 * `Notebook.Interface.use` and a project's services through `Host.Interface.project`.
 * They make idempotent changes through `Host.Interface.mutate`, so the feature's
 * mutations share the core receipts.
 *
 * @example
 * ```ts
 * import { Context, Effect, Option } from "effect";
 * import { HttpApiBuilder } from "effect/http-api";
 * import * as Feature from "@mori/core/Feature";
 * import * as Host from "@mori/core/Host";
 *
 * class Catalog extends Context.Service<Catalog, { read: Effect.Effect<Shape> }>()(
 *   "example/Catalog",
 * ) {}
 *
 * const feature = Feature.make(CatalogApi, {
 *   handlers: HttpApiBuilder.group(CatalogApi, "Catalog", (handlers) =>
 *     Effect.gen(function* () {
 *       const host = yield* Host.Service;
 *       return handlers.handle("readCatalog", ({ params }) =>
 *         Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
 *           notebook.use(Catalog, (catalog) => catalog.read),
 *         ),
 *       );
 *     }),
 *   ),
 *   operations: {
 *     "example.catalog.read": (services) =>
 *       Option.isSome(Context.getOption(services, Catalog)),
 *   },
 * });
 *
 * const host = Host.layer({ operations: [...Host.operations, "example.catalog.read"], features: [feature] });
 * ```
 *
 * @module
 */
import type { Context, FileSystem, Path } from "effect";
import { Layer } from "effect";
import type { Etag, HttpPlatform, HttpRouter } from "effect/http";
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { HttpApiBuilder } from "effect/http-api";
import type * as Host from "./Host.ts";
import type * as Protocol from "./Protocol.ts";

/** What `Http` provides to a feature's handlers. */
export type Requirements =
  | Host.Service
  | Protocol.Host.HostToken
  | Protocol.Host.RequestValidation;

/**
 * Reports whether a notebook's engine serves an operation, from the services its
 * backend offers in `Backend.services`.
 */
export type Serves = (services: Context.Context<never>) => boolean;

/** A feature's routes, their handlers, and the notebook operations it adds. */
export interface Feature {
  /** The feature's endpoints, mounted under the protocol's base path. */
  readonly api: Protocol.Routes;
  /** Registers the handlers of every endpoint in {@link Feature.api}. */
  readonly routes: Layer.Layer<
    never,
    never,
    | Requirements
    | HttpRouter.HttpRouter
    | Etag.Generator
    | FileSystem.FileSystem
    | HttpPlatform.HttpPlatform
    | Path.Path
  >;
  /**
   * The notebook operations the feature adds, each with whether a notebook's engine
   * serves it.
   *
   * A notebook lists one of these operations only when the host offers it and its
   * engine serves it.
   */
  readonly operations: Readonly<Record<string, Serves>>;
}

/** Pairs a feature's API with the handlers of all of its groups. */
export const make = <Id extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<Id, Groups> & Protocol.Routes,
  options: {
    readonly handlers: Layer.Layer<
      HttpApiGroup.ToService<Id, Groups>,
      never,
      Requirements
    >;
    readonly operations?: Readonly<Record<string, Serves>> | undefined;
  },
): Feature => ({
  api,
  routes: HttpApiBuilder.layer(api).pipe(Layer.provide(options.handlers)),
  operations: options.operations ?? {},
});
