/**
 * One headless browser per process, started on the first render that needs it,
 * shared by every render after, and closed once no render has used it for a while.
 *
 * The first render opens the browser: it launches it, and installs it first when the
 * {@link Driver} reports it missing. Renders that arrive meanwhile wait for the same
 * browser, and all of them fail when it does not open. Opening belongs to the scope and
 * not to a render, so a render that leaves gives up its place at once, and an install
 * that outlasts its callers is there for the next one. At most {@link Options.pages}
 * captures run at once. At most {@link Options.queue} renders more are let in, each waits
 * for {@link Options.wait} once the browser is open, and a render past either bound fails
 * with a problem that says the renderer is busy. When the last render lets go, a timer
 * closes the browser after {@link Options.idle}, unless a render took it again in between.
 * A browser that exits on its own is forgotten, and the next render opens a new one.
 *
 * @module
 */
import { Deferred, Duration, Effect, Exit, FiberHandle, Schema } from "effect";
import type * as Raster from "./Raster.ts";
import * as Turns from "./internal/turns.ts";
import { RenderProblem } from "./Problem.ts";

/** The driver found no browser to launch, so it has to install one first. */
export class Missing extends Schema.TaggedError<Missing>()(
  "@mori/render/BrowserMissing",
  {
    detail: Schema.String,
  },
) {}

/** A launched browser. */
export interface Instance {
  /** Draws a page the server rendered. */
  readonly capture: (
    page: Raster.Page,
    options: Raster.Options,
  ) => Effect.Effect<Raster.Image, RenderProblem>;
  readonly close: Effect.Effect<void>;
  /** Completes when the browser exits on its own. */
  readonly exited: Effect.Effect<void>;
}

/** How the lifecycle gets a browser. */
export interface Driver {
  readonly launch: Effect.Effect<Instance, Missing | RenderProblem>;
  /** Installs the browser `launch` reported missing. */
  readonly install: Effect.Effect<void, RenderProblem>;
}

/** The browser's lifecycle as a render can see it. */
interface Status {
  readonly phase: "closed" | "open";
  /** Renders holding the browser now. */
  readonly users: number;
  readonly launches: number;
  readonly installs: number;
}

interface Interface {
  /** Draws a page in the shared browser, launching or installing it first if needed. */
  readonly page: Raster.Interface["page"];
  readonly status: Effect.Effect<Status>;
}

/** How the shared browser behaves. */
export interface Options {
  /** Captures that run at once. Defaults to 2. */
  readonly pages?: number | undefined;
  /** Renders that wait for a capture to end before more are refused. Defaults to 16. */
  readonly queue?: number | undefined;
  /** How long a render waits for a capture to end. Defaults to 60 seconds. */
  readonly wait?: Duration.Input | undefined;
  /** How long the browser stays open after its last render. Defaults to 60 seconds. */
  readonly idle?: Duration.Input | undefined;
  /** How long one capture may take. Defaults to 20 seconds. */
  readonly deadline?: Duration.Input | undefined;
}

/** The browser that renders share, from the moment the first one asks for it. */
interface Shared {
  /** The browser once it is open, or why it did not open. */
  readonly opened: Deferred.Deferred<Instance, RenderProblem>;
  /** The open browser. */
  instance: Instance | undefined;
  /** Renders that wait for it or hold it. */
  users: number;
}

const closed = new RenderProblem({
  title: "The renderer is closed",
  detail: "The process that draws is shutting down.",
  next: "Render again once it is back.",
  status: 503,
});

/** Builds the lifecycle over `driver`. Closing the scope closes the browser. */
export const make = Effect.fnUntraced(function* (
  driver: Driver,
  options: Options = {},
) {
  const scope = yield* Effect.scope;
  const idle = Duration.fromInputUnsafe(options.idle ?? "60 seconds");
  const deadline = Duration.fromInputUnsafe(options.deadline ?? "20 seconds");
  const pages = yield* Turns.make({
    name: "page",
    slots: options.pages ?? 2,
    queue: options.queue ?? 16,
    wait: options.wait ?? "60 seconds",
  });
  const idleTimer = yield* FiberHandle.make<void>();
  const counts = { launches: 0, installs: 0 };
  let current: Shared | undefined;

  // forget(): the next render opens another browser, unless one already did.
  const forget = (shared: Shared) => {
    if (current === shared) {
      current = undefined;
    }
  };

  // close(): takes the browser from the next render, then closes it.
  const close = (shared: Shared) =>
    Effect.suspend(() => {
      forget(shared);
      return shared.instance?.close ?? Effect.void;
    });

  // arm(): closes a browser that no render takes again within the idle time. Arming
  // replaces the earlier timer, so each idle time starts at the last render's end. The
  // close has a fiber of its own, so a new timer does not cut it off.
  const arm = (shared: Shared) =>
    FiberHandle.run(
      idleTimer,
      Effect.sleep(idle).pipe(
        Effect.andThen(
          Effect.suspend(() =>
            current === shared && shared.users === 0
              ? Effect.asVoid(
                  Effect.forkIn(close(shared), scope, {
                    startImmediately: true,
                    uninterruptible: true,
                  }),
                )
              : Effect.void,
          ),
        ),
      ),
    );

  // launch(): installs once when the driver reports the browser missing.
  const launch = driver.launch.pipe(
    Effect.catchTag("@mori/render/BrowserMissing", () =>
      Effect.gen(function* () {
        counts.installs += 1;
        yield* driver.install;
        return yield* driver.launch.pipe(
          Effect.catchTag("@mori/render/BrowserMissing", (missing) =>
            Effect.fail(
              new RenderProblem({
                title: "The browser did not install",
                detail: missing.detail,
                next: "Render with format html, or check the network and render again.",
              }),
            ),
          ),
        );
      }),
    ),
    Effect.tap(() => Effect.sync(() => (counts.launches += 1))),
  );

  // open(): launches the browser for every render that waits on it. It cannot be cut off
  // between a launch and keeping what it launched, so the scope closes any browser.
  const open = (shared: Shared) =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(Effect.interruptible(launch));
      if (Exit.isSuccess(exit)) {
        shared.instance = exit.value;
        yield* Effect.forkIn(
          Effect.andThen(
            exit.value.exited,
            Effect.sync(() => forget(shared)),
          ),
          scope,
        );
        // Every render that asked for it may have left while it opened.
        if (shared.users === 0) {
          yield* arm(shared);
        }
      } else {
        forget(shared);
      }
      yield* Deferred.done(shared.opened, exit);
    });

  // acquire(): the first render opens the browser, and later ones join it.
  const acquire = Effect.suspend((): Effect.Effect<Shared, RenderProblem> => {
    if (scope.state._tag === "Closed") {
      return Effect.fail(closed);
    }
    if (current !== undefined) {
      current.users += 1;
      return Effect.succeed(current);
    }
    const shared: Shared = {
      opened: Deferred.makeUnsafe(),
      instance: undefined,
      users: 1,
    };
    current = shared;
    return Effect.as(
      Effect.forkIn(open(shared), scope, { uninterruptible: true }),
      shared,
    );
  });

  // release(): the last render out of an open browser arms its idle timer.
  const release = (shared: Shared) =>
    Effect.suspend(() => {
      shared.users -= 1;
      return shared.users === 0 && shared.instance !== undefined && current === shared
        ? Effect.asVoid(arm(shared))
        : Effect.void;
    });

  yield* Effect.addFinalizer(() =>
    Effect.suspend(() => (current === undefined ? Effect.void : close(current))),
  );

  // capture(): waits for the browser and a page, then draws in it. The scope returns the
  // page however the capture ends.
  const capture = (
    turn: Turns.Turn,
    shared: Shared,
    rendered: Raster.Page,
    drawing: Raster.Options,
  ) =>
    Effect.gen(function* () {
      const instance = yield* Deferred.await(shared.opened);
      yield* turn;
      return yield* instance.capture(rendered, drawing).pipe(
        Effect.timeoutOrElse({
          duration: deadline,
          orElse: () =>
            Effect.fail(
              new RenderProblem({
                title: "The render took too long",
                detail: `The page did not finish within ${Duration.format(deadline)}.`,
                next: "Render it with format html, or render a smaller target.",
              }),
            ),
        }),
      );
    }).pipe(Effect.scoped);

  const page: Interface["page"] = (rendered, drawing) =>
    pages.admit((turn) =>
      Effect.acquireUseRelease(
        acquire,
        (shared) => capture(turn, shared, rendered, drawing),
        release,
      ),
    );

  const status = Effect.sync((): Status => {
    const open = current?.instance === undefined ? undefined : current;
    return {
      phase: open === undefined ? "closed" : "open",
      users: open?.users ?? 0,
      ...counts,
    };
  });

  const browser: Interface = { page, status };

  return browser;
});
