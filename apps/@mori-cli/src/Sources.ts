/** Resolves explicit CLI grants and starts the notebooks the composite examples read.
 * @module
 */
import * as Path from "node:path";
import * as Session from "@mori/clients/Session";
import type { ComposeHost } from "@mori/compose";
import { discoverHosts } from "@marimo-team/client/node";
import { UsageError } from "./Connect.ts";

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
    const engine = name === "marimo" ? "python" : name.replace(/^mori-/, "");
    const operation = name === "marimo" ? "runtime.execute" : "mori.value.read";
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
            notebook.operations.includes(operation)
            ? [Path.resolve(root, path)]
            : [];
        });
        if (eligible.length !== 1) {
          throw new UsageError(
            `Expected one document permitting ${operation} at ${name}:${path}`,
          );
        }
        return eligible[0];
      });
      grants.push({
        name,
        engine,
        url: record.url,
        token: record.token,
        operations: [operation],
        paths,
      });
    } finally {
      host.close();
    }
  }
  return grants;
}

/**
 * Runs the named cells, or every cell, in a demo source notebook before the launcher opens.
 * It rejects with the cells that failed and why.
 */
export async function seed(
  grant: Pick<ComposeHost.Grant, "url" | "token">,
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
        const failures = [...session.state.executions.values()].flatMap(
          ({ run_id, cell_id, state }) =>
            run_id === run.data.id &&
            state.status === "completed" &&
            state.outcome.kind === "failed"
              ? [`${cell_id ?? "a cell"} failed with ${state.outcome.error.message}`]
              : [],
        );
        throw new Error(failures.join(", ") || "its run was cancelled");
      }
    } finally {
      session.close();
    }
  } finally {
    host.close();
  }
}
