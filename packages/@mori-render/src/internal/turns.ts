/**
 * Turns at something a renderer has few of, such as a browser's pages or processes of
 * its own.
 *
 * At most {@link Options.slots} renders hold a turn at once and {@link Options.queue}
 * more wait for one, for {@link Options.wait} each. A render past either bound fails with
 * a problem that says the renderer is busy. However a render ends, and also when its
 * caller leaves, it gives up its place and its turn.
 *
 * @module
 */
import { Duration, Effect, Semaphore } from "effect";
import type { Scope } from "effect";
import { RenderProblem } from "../Problem.ts";

/** What the renders take turns at, and how many may. */
export interface Options {
  /** What a turn gives a render, as in "No page was free". */
  readonly name: string;
  /** Renders that hold a turn at once. */
  readonly slots: number;
  /** Renders that wait for a turn before more are refused. */
  readonly queue: number;
  /** How long a render waits for a turn. */
  readonly wait: Duration.Input;
}

/** Waits for a turn and takes it, until the scope closes. */
export type Turn = Effect.Effect<void, RenderProblem, Scope.Scope>;

/** The turns at one thing. */
export interface Turns {
  /**
   * Lets a render in, or refuses it before it holds anything, and runs it.
   *
   * The render takes its turn when it needs it, after whatever it prepares first.
   */
  readonly admit: <A, E, R>(
    render: (turn: Turn) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | RenderProblem, R>;
}

const busy = (detail: string) =>
  Effect.fail(
    new RenderProblem({
      title: "The renderer is busy",
      detail,
      next: "Render again in a moment.",
      status: 503,
    }),
  );

/** Makes the turns at one thing, all of them free. */
export const make = Effect.fnUntraced(function* (options: Options) {
  const { name, slots, queue } = options;
  const wait = Duration.fromInputUnsafe(options.wait);
  const free = yield* Semaphore.make(slots);
  // Renders between enter() and depart(): holding a turn, waiting, or preparing.
  let admitted = 0;

  const enter = Effect.suspend(() => {
    if (admitted >= slots + queue) {
      return busy(`${admitted} renders are drawing or waiting for a ${name}.`);
    }
    admitted += 1;
    return Effect.void;
  });
  const depart = Effect.sync(() => {
    admitted -= 1;
  });
  const turn: Turn = Semaphore.takeScoped(free, 1).pipe(
    Effect.timeoutOrElse({
      duration: wait,
      orElse: () => busy(`No ${name} was free within ${Duration.format(wait)}.`),
    }),
    Effect.asVoid,
  );

  const turns: Turns = {
    admit: (render) =>
      Effect.acquireUseRelease(
        enter,
        () => render(turn),
        () => depart,
      ),
  };

  return turns;
});
