/**
 * The Hurl engine: HTTP requests written in Hurl, whose captures feed later requests.
 *
 * Every `.hurl` file under a host's root is a document, which stock `hurl` still runs
 * from top to bottom. Each cell runs as one `hurl` process with the values it reads.
 * A cell may reach any HTTP or HTTPS URL unless {@link Settings.allow} lists the URL
 * prefixes it may reach, and its request body files resolve inside the document's
 * directory. A cell never sets Hurl's `output` option, and sets the options that read
 * other files of the host, such as `cacert` and `netrc-file`, only with
 * {@link Settings.hostFiles}. The host passes {@link Settings.variables} to every cell
 * by name, such as the base URL of an API, and {@link Settings.secrets} the same way,
 * which reach Hurl through a private file and never appear in an output, a variable,
 * a console, or an error.
 *
 * This module declares the engine and loads nothing that runs it, so browsers may
 * import it. `@mori/hurl/host` holds the implementation.
 *
 * @example
 * ```ts
 * import { Redacted } from "effect";
 * import * as Hurl from "@mori/hurl";
 *
 * const engine = Hurl.make({
 *   variables: { github: "https://api.github.com" },
 *   secrets: { github_auth: Redacted.make(`Bearer ${process.env.GITHUB_TOKEN}`) },
 * });
 * ```
 *
 * @module
 */
import type * as Engine from "@mori/core/Engine";
import type * as Host from "./host.ts";

/** The module that runs the engine on a server, which browser bundles leave out. */
const host = "@mori/hurl/host";
import type { Duration, Redacted, Schema } from "effect";

/** What a Hurl host's cells may reach and read. */
export interface Settings {
  /**
   * Values every cell reads by name, such as `github` for the base URL of GitHub's API.
   * A bigint keeps every digit of an integer that a JavaScript number would round.
   */
  readonly variables?: Readonly<Record<string, Schema.Json | bigint>> | undefined;
  /** Secret values every cell reads by name, which mori never shows. */
  readonly secrets?: Readonly<Record<string, Redacted.Redacted<string>>> | undefined;
  /**
   * The URLs a request may reach, each an `http` or `https` URL such as
   * `https://api.github.com/repos/`. Defaults to any HTTP or HTTPS URL.
   *
   * A request matches an entry's scheme, host, and port exactly, and its path equals
   * the entry's or continues past a `/`, so `https://api.github.com/repos/marimo-team`
   * allows `/repos/marimo-team/marimo` and refuses `/repos/marimo-team-fork`. A URL with a user name or password, or one that
   * reads a name its own cell sets, is refused. With a list, a cell may set only the
   * `[Options]` that keep a request where its URL points: no redirects, proxies,
   * `connect-to`, `resolve`, `unix-socket`, or `insecure`.
   */
  readonly allow?: ReadonlyArray<string> | undefined;
  /**
   * Whether a cell may set the `[Options]` that read files of the host: `cacert`,
   * `cert`, `key`, `netrc`, `netrc-file`, `netrc-optional`, and a `pinnedpubkey` file.
   * Defaults to false. Hurl reads these from any path, outside the notebook's
   * directory.
   */
  readonly hostFiles?: boolean | undefined;
  /**
   * The longest one request may take, which an entry's `max-time` option overrides.
   * Defaults to 30 seconds.
   */
  readonly timeout?: Duration.Input | undefined;
  /** A directory holding `hurl` and `hurlfmt`. Defaults to the ones on `PATH`. */
  readonly binaries?: string | undefined;
}

/** The Hurl engine with `settings`. */
export const make = (settings: Settings = {}): Engine.Engine => ({
  kind: "hurl",
  name: "Hurl",
  description: "HTTP requests written in Hurl, whose captures feed later requests",
  language: "hurl",
  logos: ["hurl"],
  extensions: ["hurl"],
  guides: {
    host: {
      title: "HTTP requests as Hurl notebooks",
      body: `A cell holds Hurl entries: a request line such as \`GET {{github}}/repos/marimo-team/marimo\`, headers, a body, and an optional response section that starts with \`HTTP 200\` and holds \`[Captures]\` and \`[Asserts]\`. A capture, such as \`token: jsonpath "$.token"\`, defines a variable later cells read as \`{{token}}\`, and \`variable: page=2\` in an \`[Options]\` section defines one too, which notebook_edit set_parameter rewrites. The host provides some names, such as \`{{github}}\`, and secrets, such as \`{{js_token}}\`, whose values you never see: outputs, variables, and errors show them as \`***\`.

A GET, HEAD, OPTIONS, or GraphQL query cell reruns when its inputs change. A POST, PUT, PATCH, DELETE, or GraphQL mutation cell is manual: it runs only when notebook_run names it in \`cells\`, never as a dependent, never from notebook_run without cells, and never from notebook_edit with \`run: true\`. A cell that reads its captures while it is not current shows \`waits_for\` and keeps its last result, and naming it skips it with reason \`manual\` until the manual cell ran. Name a manual cell only when the person asked for that change on the server.

A JSON array of objects shows as a table you query with data_query (\`table\`). Each result's \`http\` holds its output's \`mori.http\` metadata: the status, timings, and \`cache.expires_at\`, after which the server's copy may have changed, so run the cell again to fetch it. A cell's output line in notebook_read starts with the method, status, and that time. A failed assert or a 4xx or 5xx status that a \`HTTP 200\` line rejects fails the cell with the assert's message and still shows the response. The runtime keeps one cookie jar, so a login's session cookie reaches later requests until the runtime stops. notebook_execute runs scratch Hurl against the current values. A cell of comment lines alone renders as Markdown.`,
    },
    cells: `\`%%hurl\` cells send HTTP requests written in Hurl. \`{{name}}\` reads a value any engine bound, a list or an object as its JSON text, and a capture such as \`rows: jsonpath "$"\` binds a value other engines read, so a JSON array of objects arrives in \`%%sql\` and \`%%malloy\` as a table. A GET or GraphQL query reruns when what it reads changes. A POST, PUT, PATCH, DELETE, or GraphQL mutation is manual: it runs only when notebook_run names it in \`cells\`, never from notebook_edit with \`run: true\`. A cell that reads it while it is not current shows \`waits_for\` and keeps its result, and naming that cell skips it with reason \`manual\` until the manual cell ran. The host provides names such as \`{{github}}\` and secrets such as \`{{js_token}}\` whose values never show.`,
  },
  load: () =>
    import(/* @vite-ignore */ host).then((module: typeof Host) =>
      module.make(settings),
    ),
});

/** The Hurl engine with its default settings. */
export const engine: Engine.Engine = make();
