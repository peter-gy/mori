/**
 * One headless browser per process, started on the first render that needs it,
 * shared by every render after, and closed once no render has used it for a while.
 *
 * The browser's lifecycle runs under one lock. The first render takes it to launch the
 * browser, and installs it first when the {@link Driver} reports it missing, so renders
 * that arrive together share one install and one launch. Each render then holds the
 * browser until its capture ends, and at most {@link Options.pages} captures run at
 * once. At most {@link Options.queue} more wait, for {@link Options.wait} each, and a
 * render past either bound fails with a problem that says the renderer is busy. An
 * interrupted render gives up its place or its page. When the last render lets go, a
 * timer closes the browser after
 * {@link Options.idle}, unless a render took it again in between. A browser that exits
 * on its own is forgotten, and the next render launches a new one.
 *
 * @module
 */
import {
  Duration,
  Effect,
  FiberHandle,
  Schema,
  Semaphore,
  SynchronizedRef,
} from "effect";
import type * as Raster from "./Raster.ts";
import { RenderProblem } from "./Raster.ts";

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

type State =
  | { readonly phase: "closed"; readonly generation: number }
  | {
      readonly phase: "open";
      readonly generation: number;
      readonly instance: Instance;
      readonly users: number;
    };

/** A render that found no page to draw in. */
const busy = (detail: string) =>
  Effect.fail(
    new RenderProblem({
      title: "The renderer is busy",
      detail,
      next: "Render again in a moment.",
      status: 503,
    }),
  );

/** Builds the lifecycle over `driver`. Closing the scope closes the browser. */
export const make = Effect.fnUntraced(function* (
  driver: Driver,
  options: Options = {},
) {
  const scope = yield* Effect.scope;
  const idle = Duration.fromInputUnsafe(options.idle ?? "60 seconds");
  const deadline = Duration.fromInputUnsafe(options.deadline ?? "20 seconds");
  const wait = Duration.fromInputUnsafe(options.wait ?? "60 seconds");
  const pages = options.pages ?? 2;
  const queue = options.queue ?? 16;
  const captures = yield* Semaphore.make(pages);
  // Renders between admit() and dismiss(): capturing, waiting, or launching.
  let admitted = 0;
  const idleTimer = yield* FiberHandle.make<void>();
  const state = yield* SynchronizedRef.make<State>({ phase: "closed", generation: 0 });
  const counts = { launches: 0, installs: 0 };

  // admit(): a render past the queue's bound is refused before it holds anything.
  const admit = Effect.suspend(() => {
    if (admitted >= pages + queue) {
      return busy(`${admitted} renders are drawing or waiting for a page.`);
    }
    admitted += 1;
    return Effect.void;
  });
  const dismiss = Effect.sync(() => {
    admitted -= 1;
  });

  // closeIdle(): only a browser no render holds closes, and only the one the timer was
  // armed for, so a render that took it again keeps it.
  const closeIdle = (generation: number) =>
    SynchronizedRef.updateEffect(state, (current) =>
      current.phase === "open" &&
      current.generation === generation &&
      current.users === 0
        ? Effect.as(current.instance.close, {
            phase: "closed" as const,
            generation: current.generation,
          })
        : Effect.succeed(current),
    );

  // exited(): a browser that exits on its own is forgotten, if it is still the current one.
  const exited = (generation: number) =>
    SynchronizedRef.update(state, (current) =>
      current.phase === "open" && current.generation === generation
        ? { phase: "closed" as const, generation }
        : current,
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

  // acquire(): the first render launches, later ones join, all under the lock.
  // Any armed idle timer is cancelled so the next idle period starts fresh on release.
  const acquire = SynchronizedRef.modifyEffect(state, (current) =>
    current.phase === "open"
      ? Effect.as(FiberHandle.clear(idleTimer), [
          { instance: current.instance, generation: current.generation },
          { ...current, users: current.users + 1 },
        ] as const)
      : Effect.gen(function* () {
          yield* FiberHandle.clear(idleTimer);
          const instance = yield* launch;
          const generation = current.generation + 1;
          yield* Effect.forkIn(
            Effect.andThen(instance.exited, exited(generation)),
            scope,
          );
          return [
            { instance, generation },
            { phase: "open" as const, generation, instance, users: 1 },
          ] as const;
        }),
  );

  // release(): the last render out arms one idle timer for this browser, replacing any
  // earlier timer so warm browsers stay open for the full idle window.
  const release = (generation: number) =>
    SynchronizedRef.updateEffect(state, (current) => {
      if (current.phase !== "open" || current.generation !== generation) {
        return Effect.succeed(current);
      }
      const users = current.users - 1;
      return Effect.as(
        users === 0
          ? FiberHandle.run(
              idleTimer,
              Effect.andThen(Effect.sleep(idle), closeIdle(generation)),
            )
          : Effect.void,
        { ...current, users },
      );
    });

  yield* Effect.addFinalizer(() =>
    SynchronizedRef.updateEffect(state, (current) =>
      current.phase === "open"
        ? Effect.as(current.instance.close, {
            phase: "closed" as const,
            generation: current.generation,
          })
        : Effect.succeed(current),
    ),
  );

  // capture(): waits for a page, then draws in it. The scope returns the page however
  // the capture ends.
  const capture = (
    instance: Instance,
    rendered: Raster.Page,
    drawing: Raster.Options,
  ) =>
    Effect.gen(function* () {
      yield* Semaphore.takeScoped(captures, 1).pipe(
        Effect.timeoutOrElse({
          duration: wait,
          orElse: () => busy(`No page was free within ${Duration.format(wait)}.`),
        }),
      );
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
    Effect.acquireUseRelease(
      admit,
      () =>
        Effect.acquireUseRelease(
          acquire,
          ({ instance }) => capture(instance, rendered, drawing),
          ({ generation }) => release(generation),
        ),
      () => dismiss,
    );

  const status = Effect.map(SynchronizedRef.get(state), (current) => ({
    phase: current.phase,
    users: current.phase === "open" ? current.users : 0,
    ...counts,
  }));

  const browser: Interface = { page, status };

  return browser;
});
