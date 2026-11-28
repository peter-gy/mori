/** Resolves explicit CLI grants and starts the two notebooks the revenue example reads.
 * @module
 */
import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import type { ComposeHost } from "@mori/compose";
import { discoverHosts } from "@mori/protocol/Discovery";
import { UsageError } from "./Connect.ts";

/** Grants value reads on the path-backed notebooks a named local host currently serves. */
export async function granted(
  names: ReadonlyArray<string>,
): Promise<ReadonlyArray<ComposeHost.Grant>> {
  if (!names.length) {
    return [];
  }
  const records = await Array.fromAsync(discoverHosts());
  const grants: Array<ComposeHost.Grant> = [];
  for (const name of new Set(names)) {
    const matches = records.filter((record) => record.name === name);
    const [record] = matches;
    if (!record || matches.length !== 1) {
      throw new UsageError("Expected one live discovery record named " + name);
    }
    const engine = name === "mori-js" ? "js" : name === "mori-sql" ? "sql" : undefined;
    if (!engine) {
      throw new UsageError("Source grants require a native SQL or JavaScript host");
    }
    const host = new Session.HostSession(
      Session.connect({ url: record.url, token: record.token }),
    );
    try {
      const state = await host.waitFor(
        (s) =>
          s.phase === "live" &&
          [...s.projects.values()].every((p) => p.status !== "indexing"),
      );
      const paths = [...state.notebooks.values()].flatMap((nb) => {
        const root = state.projects.get(nb.project_id)?.root;
        return nb.path && root && nb.operations.includes("mori.value.read")
          ? [Path.resolve(root, nb.path)]
          : [];
      });
      grants.push({
        name,
        engine,
        url: record.url,
        token: record.token,
        operations: ["mori.value.read"],
        paths,
      });
    } finally {
      host.close();
    }
  }
  return grants;
}

/** Runs the named cells in a demo source notebook before the launcher opens. */
export async function seed(
  grant: ComposeHost.Grant,
  path: string,
  cells: ReadonlyArray<string>,
) {
  const host = new Session.HostSession(
    Session.connect({ url: grant.url, token: grant.token }),
  );
  try {
    const catalog = await host.waitFor((s) =>
      [...s.notebooks.values()].some((nb) => nb.path === path),
    );
    const record = [...catalog.notebooks.values()].find((nb) => nb.path === path);
    if (!record) {
      throw new Error("Missing demo source " + path);
    }
    const session = host.notebook(record.id);
    try {
      const start = await session.client.start();
      if (!start.ok) {
        throw new Error(start.problem.title);
      }
      await session.waitFor((s) => s.runtime?.state.status === "ready");
      const run = await session.client.run({ cells: cells.map((id) => ({ id })) });
      if (!run.ok) {
        throw new Error(run.problem.title);
      }
      const finished = await session.settled(run.data.id);
      if (
        finished.state.status !== "completed" ||
        finished.state.outcome.kind !== "succeeded"
      ) {
        throw new Error("Could not initialize " + path);
      }
    } finally {
      session.close();
    }
  } finally {
    host.close();
  }
}
