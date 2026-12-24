/**
 * Serves Hurl documents beside the recorded GitHub API, and beside a JavaScript host
 * when a test sends requests to a host of the protocol.
 *
 * @module
 */
import * as Served from "@mori/core/testing/Served";
import { implementation as Js } from "@mori/js/host";
import { Redacted } from "effect";
import type { Schema } from "effect";
import { make } from "../src/host.ts";
import type { Settings } from "../src/index.ts";
import * as GitHub from "./GitHub.ts";

/** Where cells send requests, which `open` binds as names. */
export interface Targets {
  /** The recorded GitHub API's origin, which cells read as `{{github}}`. */
  readonly github: string;
  /**
   * The API of a JavaScript host on loopback, which cells read as `{{js_api}}` with its
   * token as the secret `{{js_token}}`, when the test asked for one.
   */
  readonly js: string | undefined;
}

export interface Opened extends Served.Opened {
  /** The recorded GitHub API, with the requests it answered. */
  readonly github: GitHub.Served;
  /** The JavaScript host, when the test asked for one. */
  readonly js: Served.Opened | undefined;
}

/**
 * Serves `files` from a fresh root through the HTTP API, for the stock client, beside
 * the recorded GitHub API, whose origin cells read as `{{github}}` with an empty
 * `{{github_auth}}`. With `protocol`, a JavaScript host on loopback serves an empty
 * project, whose API cells read as `{{js_api}}` and whose token they read as the
 * secret `{{js_token}}`. `options` may take the targets, to allow them, and its names
 * replace the ones `open` binds.
 */
export async function open(
  files: Readonly<Record<string, string>>,
  options: Settings | ((targets: Targets) => Settings) = {},
  { protocol = false }: { readonly protocol?: boolean } = {},
): Promise<Opened> {
  const github = await GitHub.serve();
  let js: Served.Opened | undefined;

  try {
    js = protocol ? await Served.open(Js, {}) : undefined;
    const chosen =
      typeof options === "function"
        ? options({ github: github.url, js: js?.url })
        : options;
    const secrets = new Map(Object.entries(chosen.secrets ?? {}));
    const variables = new Map<string, Schema.Json | bigint>([
      ["github", github.url],
      ["github_auth", ""],
    ]);

    if (js !== undefined) {
      variables.set("js_api", js.url);
      secrets.set("js_token", Redacted.make(js.token));
    }
    for (const [name, value] of Object.entries(chosen.variables ?? {})) {
      variables.set(name, value);
    }
    for (const name of secrets.keys()) {
      variables.delete(name);
    }
    const served = await Served.open(
      make({
        ...chosen,
        variables: Object.fromEntries(variables),
        secrets: Object.fromEntries(secrets),
      }),
      files,
    );

    return {
      ...served,
      github,
      js,
      close: async () => {
        try {
          await served.close();
        } finally {
          await js?.close();
          await github.close();
        }
      },
    };
  } catch (error) {
    await js?.close();
    await github.close();
    throw error;
  }
}
