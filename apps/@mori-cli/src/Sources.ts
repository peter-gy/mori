/** Resolves explicit CLI grants and starts the notebooks the composite examples read.
 * @module
 */
import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import type { ComposeHost } from "@mori/compose";
import { discoverHosts } from "@mori/protocol/Discovery";
import { UsageError } from "./Connect.ts";

/**
 * The kind of source each local host record name serves, and the operation a link uses
 * to read it. A stock marimo source is sampled through scratch runs.
 */
const kinds = new Map<
  string,
  {
    readonly engine: ComposeHost.Grant["engine"];
    readonly operation: ComposeHost.Grant["operations"][number];
  }
>([
  ["mori-sql", { engine: "sql", operation: "mori.value.read" }],
  ["mori-js", { engine: "js", operation: "mori.value.read" }],
  ["mori-compose", { engine: "compose", operation: "mori.value.read" }],
  ["marimo", { engine: "python", operation: "runtime.execute" }],
]);

/** Grants reads of individual catalog paths served by named local hosts. */
export async function granted(
  selections: ReadonlyArray<string>,
): Promise<ReadonlyArray<ComposeHost.Grant>> {
  const requested = new Map<string, Set<string>>();
  for (const selection of selections) {
    const separator = selection.indexOf(":");
    const name = selection.slice(0, separator);
    const path = selection.slice(separator + 1);
    if (separator <= 0 || path === "" || Path.isAbsolute(path)) {
      throw new UsageError("--grant requires host:project-relative-path");
    }
    const paths = requested.get(name) ?? new Set();
    paths.add(path);
    requested.set(name, paths);
  }
  if (requested.size === 0) {
    return [];
  }

  const records = await Array.fromAsync(discoverHosts());
  const grants: Array<ComposeHost.Grant> = [];
  for (const [name, selected] of requested) {
    const kind = kinds.get(name);
    if (!kind) {
      throw new UsageError(
        "Source grants name a mori-sql, mori-js, mori-compose, or marimo host",
      );
    }
    const matches = records.filter((record) => record.name === name);
    const [record] = matches;
    if (!record || matches.length !== 1) {
      throw new UsageError("Expected one live discovery record named " + name);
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
      const paths = [...selected].map((path) => {
        const eligible = [...state.notebooks.values()].flatMap((notebook) => {
          const root = state.projects.get(notebook.project_id)?.root;
          return notebook.path === path &&
            root &&
            notebook.operations.includes(kind.operation)
            ? [Path.resolve(root, path)]
            : [];
        });
        if (eligible.length !== 1) {
          throw new UsageError(
            `Expected one notebook permitting ${kind.operation} at ${name}:${path}`,
          );
        }
        return eligible[0];
      });
      grants.push({
        name,
        engine: kind.engine,
        url: record.url,
        token: record.token,
        operations: [kind.operation],
        paths,
      });
    } finally {
      host.close();
    }
  }
  return grants;
}

/** Runs the named cells, or every cell, in a demo source notebook before the launcher opens. */
export async function seed(
  grant: ComposeHost.Grant,
  path: string,
  cells: ReadonlyArray<string> | "all",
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
      const ids =
        cells === "all" ? Session.cells(session.state).map((cell) => cell.id) : cells;
      const run = await session.client.run({ cells: ids.map((id) => ({ id })) });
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
