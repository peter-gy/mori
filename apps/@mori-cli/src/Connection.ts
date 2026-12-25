/** Reads the flags that name a host. @module */
import { Effect, Option } from "effect";
import type * as Connect from "./Connect.ts";
import * as Credentials from "./Credentials.ts";
import { runAsync } from "./Program.ts";
import { UsageError } from "./Usage.ts";

/** The flags that name a host, as given. */
export interface ConnectionFlagValues {
  readonly url: Option.Option<string>;
  readonly tokenFile: Option.Option<string>;
}

/** The host the flags name, with its token, or no URL for local discovery. */
export const connection = (
  values: ConnectionFlagValues,
): Effect.Effect<Connect.Flags, Error> =>
  Effect.gen(function* () {
    const url = Option.getOrUndefined(values.url);
    const tokenFile = Option.getOrUndefined(values.tokenFile);
    if (tokenFile !== undefined && url === undefined) {
      return yield* Effect.fail(
        new UsageError("--token-file requires --url on client commands."),
      );
    }
    const token =
      url === undefined
        ? undefined
        : yield* runAsync(() => Credentials.read(tokenFile, "token-file"));
    return { url, token };
  });
