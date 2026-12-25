/**
 * The page's side of WebMCP: which agent tools each route registers, and how a tool
 * call waits for the person.
 *
 * {@link layer} runs the agent toolkit in the page with `@mori/agent/Browser`, so a
 * call reaches hosts through the gateway with the tab's session. The launcher
 * registers the catalog's tools with {@link launcher}, and a workspace registers its
 * notebook's tools with {@link workspace}, with the host and notebook bound. Each
 * subscription's scope is the registration's, so leaving a route unregisters its
 * tools and closes the agent's stream of its notebook. Which operation tools a route
 * registers follows the operations its own catalog or notebook query reads, which the
 * page passes on with `Bridge.OfferTools`. A call that needs the page waits on the
 * page's `Bridge`.
 *
 * The toolkit is large and most browsers have no agent, so it loads the first time a
 * route shows in one that does.
 *
 * @module
 */
import * as Calls from "@mori/agent/Calls";
import * as Provider from "@mori/agent/Provider";
import type * as Gateway from "@mori/view/Gateway";
import type * as Notebook from "@mori/view/Notebook";
import { Context, Effect, Fiber, Layer, Option, PubSub, Stream } from "effect";
import { Subscription } from "effect/ui";
import {
  AnswerAgent,
  Bridge,
  FramedCanvas,
  OfferTools,
  ReportWorkspace,
} from "./Bridge.ts";
import type { Asked } from "./Bridge.ts";
import type * as Toolkit from "./Toolkit.ts";

/** The toolkit's module and the services its registrations run with. */
interface Loaded {
  readonly toolkit: typeof Toolkit;
  readonly services: Context.Context<
    Layer.Success<typeof Toolkit.layer> | Bridge | Calls.Calls
  >;
}

/** The toolkit once it loaded, or nothing in a browser without an agent. */
class Loading extends Context.Service<Loading, Effect.Effect<Option.Option<Loaded>>>()(
  "web/Agent/Loading",
) {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const context = yield* Effect.context<Bridge | Calls.Calls | Gateway.Service>();
      const load = Effect.gen(function* () {
        if ((yield* Provider.Current) === undefined) {
          return Option.none();
        }
        const toolkit = yield* Effect.tryPromise(() => import("./Toolkit.ts"));
        const services = yield* Layer.buildWithScope(toolkit.layer, scope);
        return Option.some<Loaded>({
          toolkit,
          services: Context.merge(context, services),
        });
      }).pipe(
        Effect.provideContext(context),
        Effect.tapCause((cause) =>
          Effect.logWarning("mori.web.agent_unavailable", cause),
        ),
        Effect.catchCause(() => Effect.succeed(Option.none<Loaded>())),
      );
      // What a route started to load stays for the next one when the route leaves.
      const started = yield* Effect.cached(Effect.forkIn(load, scope));
      return Effect.flatMap(started, Fiber.join);
    }),
  );
}

/** Follows what a registration emits, once the toolkit has loaded. */
const registered = <A>(
  register: (
    toolkit: typeof Toolkit,
  ) => Stream.Stream<
    A,
    never,
    Layer.Success<typeof Toolkit.layer> | Bridge | Calls.Calls
  >,
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const loaded = yield* yield* Loading;
      return Option.match(loaded, {
        onNone: () => Stream.empty,
        onSome: ({ toolkit, services }) =>
          Stream.provideContext(register(toolkit), services),
      });
    }),
  );

/**
 * Registers the catalog's tools while the launcher shows. A notebook an agent opens
 * becomes `opened`, so the tab shows it.
 */
export const launcher = <Msg>(opened: (target: Notebook.Target) => Msg) =>
  Subscription.make(
    "webmcp",
    registered((toolkit) => toolkit.launcher).pipe(Stream.map(opened)),
  );

/**
 * Registers a notebook's tools while its workspace shows, with its host and notebook
 * bound. Each question a call asks becomes `asked`, and a delete of this notebook that
 * went through becomes `deleted`.
 */
export const workspace = <Msg>(
  target: Notebook.Target,
  on: { readonly asked: (asked: Asked) => Msg; readonly deleted: () => Msg },
) =>
  Subscription.make("webmcp", [target.host, target.notebook], ([host, notebook]) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const bridge = yield* Bridge;
        // Questions are read from before the first tool registers, so none is missed.
        const questions = yield* PubSub.subscribe(bridge.asked);
        return Stream.merge(
          Stream.fromSubscription(questions).pipe(Stream.map(on.asked)),
          registered((toolkit) => toolkit.workspace({ host, notebook })).pipe(
            Stream.map(on.deleted),
          ),
        );
      }),
    ),
  );

/** What the routes and an agent's calls share, and the toolkit once a route needs it. */
export const layer = Layer.mergeAll(
  AnswerAgent.layer,
  FramedCanvas.layer,
  OfferTools.layer,
  ReportWorkspace.layer,
  Loading.layer,
).pipe(Layer.provideMerge(Layer.mergeAll(Bridge.layer, Calls.Calls.layer)));
