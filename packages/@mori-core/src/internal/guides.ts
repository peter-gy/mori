/**
 * The guidance a project's own `AGENTS.md` gives the agents that work in it.
 *
 * {@link follow} reads the file at a project's root and looks at it again every second,
 * since it can change at any time. Reads are asynchronous and hold no lock.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { Cause, Data, Effect, Predicate } from "effect";

/** How much of the file a guide carries, in UTF-16 code units. */
const limit = 16_000;

class Unreadable extends Data.TaggedError("@mori/core/Unreadable")<{
  readonly cause: unknown;
}> {}

/** The file as last read. `stamp` tells whether it changed since. */
type Known =
  | { readonly kind: "missing" }
  | { readonly kind: "read"; readonly stamp: string };

const missing: Known = { kind: "missing" };

/** The start of the file at `path`, enough to hold `limit` code units. */
const head = async (path: string) => {
  const handle = await NodeFs.open(path, "r");

  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(limit * 4), 0);

    return buffer.toString("utf8", 0, bytesRead).slice(0, limit).trim();
  } finally {
    await handle.close();
  }
};

/** Reads the file at `path` when it is not the one `known` describes. */
const look = (path: string, known: Known | null) =>
  Effect.tryPromise({
    try: async (): Promise<{ readonly now: Known; readonly text: string | null }> => {
      const stat = await NodeFs.stat(path);
      // Opening something else, such as a pipe, could wait forever.
      if (!stat.isFile()) {
        throw new Error(`${path} is not a regular file`);
      }
      const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;

      return known?.kind === "read" && known.stamp === stamp
        ? { now: known, text: null }
        : { now: { kind: "read", stamp }, text: await head(path) };
    },
    catch: (cause) => new Unreadable({ cause }),
  }).pipe(
    Effect.catchIf(
      ({ cause }) => Predicate.hasProperty(cause, "code") && cause.code === "ENOENT",
      () => Effect.succeed({ now: missing, text: null }),
    ),
  );

/**
 * Hands `publish` the text of the `AGENTS.md` at `root`, or null when there is none or
 * it is blank, then each change of it.
 *
 * Answers once the file was read, with an effect that goes on looking at it. A file that
 * is there and cannot be read changes nothing, and the host logs it once until it reads
 * the file again.
 */
export const follow = Effect.fnUntraced(function* (
  root: string,
  publish: (text: string | null) => Effect.Effect<void>,
) {
  const path = NodePath.join(root, "AGENTS.md");
  let known: Known | null = null;
  let logged = false;

  const refresh = Effect.suspend(() => look(path, known)).pipe(
    Effect.matchEffect({
      onSuccess: ({ now, text }) => {
        const changed = now !== known;

        known = now;
        logged = false;

        return changed ? publish(text === "" ? null : text) : Effect.void;
      },
      onFailure: ({ cause }) => {
        if (logged) {
          return Effect.void;
        }
        logged = true;

        return Effect.logWarning("mori.guide.unreadable", Cause.fail(cause)).pipe(
          Effect.annotateLogs({ path }),
        );
      },
    }),
  );

  yield* refresh;

  return Effect.forever(Effect.andThen(Effect.sleep("1 second"), refresh));
});
