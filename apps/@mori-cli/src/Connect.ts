/**
 * Finds the host a command talks to, from flags or local discovery.
 *
 * `--url` and `--token-file` name a host directly. A bare origin such as
 * `http://127.0.0.1:2718` means the API at `/api/marimo/v1`. Without them, the command
 * scans the discovery records of running hosts, and a document id picks the host
 * whose catalog holds that notebook.
 *
 * @module
 */
import * as LocalHosts from "@mori/core/LocalHosts";
import { Schema } from "effect";
import { CliError } from "effect/cli";
import { EventUnreadable, StreamRefused } from "@mori/clients/Client";
import * as Session from "@mori/clients/Session";

/** A host to connect to. */
export interface Target {
  readonly url: string;
  /**
   * Sends a request with the host's token. A host found by its record is looked up before
   * each request, so a program that takes over its address does not receive the token.
   */
  readonly fetch: typeof globalThis.fetch;
  /** The program the discovery record names, or `direct` for `--url`. */
  readonly name: string;
  readonly pid: number | null;
}

/** The flags every client command accepts. */
export interface Flags {
  readonly url?: string | undefined;
  readonly token?: string | undefined;
}

/** A command failed in a way the person can fix, so it prints without a stack. */
export class UsageError extends Error {
  override readonly name = "UsageError";

  override get [CliError.userMessage]() {
    return this.message;
  }
}

const apiPath = "/api/marimo/v1";

/** Reads `--url` as an API base URL, completing a bare origin. */
function apiUrl(url: string): string {
  const parsed = URL.parse(url);

  if (
    parsed === null ||
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
  ) {
    throw new UsageError(`--url takes a host's http or https URL, not ${url}.`);
  }

  if (parsed.pathname === "/" || parsed.pathname === "") {
    parsed.pathname = apiPath;
  }

  return parsed.toString().replace(/\/$/, "");
}

/** Every host this machine's discovery records name. */
export async function discovered(): Promise<ReadonlyArray<Target>> {
  return LocalHosts.make().list();
}

/** The host `--url` names, or every discovered host without it. */
export async function targets(flags: Flags): Promise<ReadonlyArray<Target>> {
  return flags.url === undefined
    ? discovered()
    : [
        {
          url: apiUrl(flags.url),
          fetch: LocalHosts.bearer(flags.token ?? ""),
          name: "direct",
          pid: null,
        },
      ];
}

/** Why a host's catalog could not be read: a short status and what to fix. */
export function failure(target: Target, error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);

  if (Schema.is(StreamRefused)(error)) {
    return error.status === 401 || error.status === 403
      ? {
          status: "unauthorized",
          message: `${target.url} refused the token. Pass the host's token with --token-file.`,
        }
      : {
          status: "refused",
          message: `${target.url} refused the catalog stream: ${reason}. Check that --url names the host's API.`,
        };
  }

  if (Schema.is(EventUnreadable)(error)) {
    return {
      status: "unreadable",
      message: `${target.url} sent a ${error.event} event this version of mori cannot read. Update mori.`,
    };
  }

  return { status: "unreachable", message: `Could not reach ${target.url}: ${reason}` };
}

/** Reads a host's catalog snapshot and closes the stream. */
export async function catalog(
  target: Target,
  timeout = 3000,
): Promise<Session.CatalogState> {
  const session = new Session.HostSession(
    Session.connect({ url: target.url, fetch: target.fetch }),
  );

  try {
    return await session.waitFor((state) => state.phase === "live", timeout);
  } finally {
    session.close();
  }
}

/**
 * The host and document a command works with.
 *
 * Without a document id, the first notebook of the first host is chosen, which is
 * what a person running one `mori serve` expects. A host `--url` names fails with the
 * reason its catalog could not be read, such as a refused token.
 */
export async function resolve(
  flags: Flags,
  workspace: string | undefined,
): Promise<{ readonly target: Target; readonly workspace: string }> {
  const candidates = await targets(flags);

  if (candidates.length === 0) {
    throw new UsageError(
      "No running hosts found. Start one with `mori serve`, or pass --url and --token-file.",
    );
  }

  for (const target of candidates) {
    const state = await catalog(target).catch((error: unknown) => {
      if (flags.url !== undefined) {
        throw new UsageError(failure(target, error).message);
      }

      return undefined;
    });

    if (state === undefined) {
      continue;
    }

    if (workspace === undefined) {
      const first = [...state.notebooks.keys()][0];

      if (first !== undefined) {
        return { target, workspace: first };
      }
    } else if (state.notebooks.has(workspace)) {
      return { target, workspace };
    }
  }

  const hosts =
    flags.url === undefined ? "The hosts found serve" : `${flags.url} serves`;

  throw new UsageError(
    workspace === undefined
      ? `${hosts} no documents.`
      : `${hosts} no document ${workspace}. Run \`mori hosts\` to list them.`,
  );
}

/** A notebook session announcing this command as a `cli` attachment. */
export function attach(target: Target, workspace: string, name: string) {
  return new Session.NotebookSession(
    Session.connect({
      url: target.url,
      fetch: target.fetch,
      attachment: { kind: "cli", name },
    }).notebook(workspace),
  );
}
