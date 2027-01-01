import { Effect } from "effect";
/**
 * Hands `publish` the text of the `AGENTS.md` at `root`, or null when there is none or
 * it is blank, then each change of it.
 *
 * Answers once the file was read, with an effect that goes on looking at it. A file that
 * is there and cannot be read changes nothing, and the host logs it once until it reads
 * the file again.
 */
export declare const follow: (root: string, publish: (text: string | null) => Effect.Effect<void>) => Effect.Effect<Effect.Effect<never, never, never>, never, never>;
