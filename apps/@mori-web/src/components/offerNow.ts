/**
 * Hands what someone did in a mounted element to its component at once.
 *
 * @module
 */
import { Effect, Queue, Scheduler } from "effect";

/**
 * Offers events to the queue of a `Mount.makeStream` and lets the component take them
 * before the browser goes on. A queue alone wakes its reader in a later task, and a page
 * that goes in between loses what the person did.
 *
 * Call the function it makes from the browser's own events only.
 */
export const offerNow = <A>(queue: Queue.Enqueue<A>) =>
  Effect.map(Scheduler.Scheduler, (scheduler) => {
    const dispatcher = scheduler.makeDispatcher();
    return (event: A) => {
      Queue.offerUnsafe(queue, event);
      dispatcher.flush();
    };
  });
