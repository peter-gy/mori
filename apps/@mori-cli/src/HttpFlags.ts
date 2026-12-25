/** Reads the flags of commands whose `%%hurl` cells send requests. @module */
import type * as HurlEngine from "@mori/hurl";
import { Option, Redacted } from "effect";
import { UsageError } from "./Usage.ts";

/** A `--variable` value as Hurl infers its type: a boolean, null, a number, or text. */
function inferred(text: string) {
  if (text === "true" || text === "false") {
    return text === "true";
  }
  if (text === "null") {
    return null;
  }
  if (/^-?\d+$/.test(text) && !Number.isSafeInteger(Number(text))) {
    return BigInt(text);
  }
  return text.trim() !== "" && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** The HTTP flags as given. */
export interface HttpFlagValues {
  readonly variables: ReadonlyArray<string>;
  readonly secrets: ReadonlyArray<string>;
  readonly allow: ReadonlyArray<string>;
  readonly hostFiles: boolean;
  readonly timeout: Option.Option<number>;
}

/** Reads the HTTP flags, taking each `--secret` from the environment variable it names. */
export function httpSettings(values: HttpFlagValues): HurlEngine.Settings {
  const variables = Object.fromEntries(
    values.variables.map((entry) => {
      const at = entry.indexOf("=");

      if (at <= 0) {
        throw new UsageError(`--variable takes name=value, not ${entry}.`);
      }
      return [entry.slice(0, at), inferred(entry.slice(at + 1))];
    }),
  );
  const secrets = Object.fromEntries(
    values.secrets.map((name) => {
      const value = process.env[name];

      if (value === undefined || value === "") {
        throw new UsageError(
          `--secret ${name} reads the environment variable ${name}, which is not set.`,
        );
      }
      return [name, Redacted.make(value)];
    }),
  );
  const timeout = Option.getOrUndefined(values.timeout);

  return {
    variables,
    secrets,
    allow: values.allow.length > 0 ? values.allow : undefined,
    hostFiles: values.hostFiles,
    timeout: timeout === undefined ? undefined : `${timeout} seconds`,
  };
}
