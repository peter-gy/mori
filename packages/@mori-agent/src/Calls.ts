/**
 * The calls an agent makes through `WebMcp.register`, for a page to show as they
 * land, such as by marking the cells a call ran.
 *
 * @example
 * ```ts
 * import { Stream } from "effect";
 * import * as Calls from "@mori/agent/Calls";
 *
 * const ran = Calls.calls.pipe(Stream.filter((call) => call.tool === "notebook_run"));
 * ```
 *
 * @module
 */
import { Context, Effect, Layer, PubSub, Stream } from "effect";

/** One call an agent made, once its result is in. */
export interface Call {
  readonly tool: string;
  readonly host: string | null;
  readonly notebook: string | null;
  /** The action parameter for multi-action tools such as `notebook_manage`. */
  readonly action?: string | null | undefined;
  /** The cells the call named or ran, by id, name, or a variable they define. */
  readonly cells: ReadonlyArray<string>;
  readonly failed: boolean;
}

/** The calls agents make in this page. */
export class Calls extends Context.Service<Calls, PubSub.PubSub<Call>>()(
  "@mori/agent/Calls",
) {
  static readonly layer = Layer.effect(this, PubSub.unbounded<Call>());
}

/** The calls agents make from now on. */
export const calls: Stream.Stream<Call, never, Calls> = Stream.unwrap(
  Effect.gen(function* () {
    return Stream.fromPubSub(yield* Calls);
  }),
);
