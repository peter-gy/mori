/** Identifies catalog files across discovered host generations. @module */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import type { CatalogState } from "@mori/clients/Session";

import * as SaveReceipts from "@mori/core/SaveReceipts";

/** A discovery name at one API endpoint. */
export const hostKey = (name: string, url: string) => SaveReceipts.hash([name, url]);

const inside = (path: string) =>
  path !== "" &&
  path !== ".." &&
  !NodePath.isAbsolute(path) &&
  !path.startsWith(".." + NodePath.sep);

async function directory(path: string) {
  try {
    const root = await NodeFs.realpath(path);
    await NodeFs.access(root, NodeFs.constants.R_OK | NodeFs.constants.X_OK);
    const stat = await NodeFs.lstat(root, { bigint: true });

    const key = stat.isDirectory() ? SaveReceipts.projectKey(root, stat) : undefined;
    if (key !== undefined) {
      return { root, key };
    }
  } catch {
    return undefined;
  }
}

/**
 * How often a resolution looks at a notebook file again after a save replaced it while
 * the resolution read its identity.
 */
const LOOKS = 20;

/**
 * The origin of the save lineage of the file at `path`, undefined when the path names
 * no regular file of its own, or `changing` when saves kept replacing the file faster
 * than the resolution could read it.
 *
 * Only the directory is resolved to its real path. A save exchanges the file with a
 * private one beside it, and Bun reads a file's real path from the file itself, so a
 * real path of the file can name the private file for a moment. The file is opened
 * without following a symbolic link and compared with the entry at its name instead.
 */
async function fileOrigin(root: string, path: string, key: string, stateDir: string) {
  const full = NodePath.join(root, path);

  for (let look = 0; look < LOOKS; look++) {
    const found = await lookOnce(full, key, stateDir);

    if (found !== "replaced") {
      return found;
    }
  }

  return "changing" as const;
}

/** Whether the directory of `full` is its own real path, with no symbolic link in it. */
const realDirectory = async (full: string) =>
  (await NodeFs.realpath(NodePath.dirname(full))) === NodePath.dirname(full);

async function lookOnce(full: string, key: string, stateDir: string) {
  try {
    if (!(await realDirectory(full))) {
      return undefined;
    }

    const file = await NodeFs.open(
      full,
      NodeFs.constants.O_RDONLY |
        NodeFs.constants.O_NOFOLLOW |
        NodeFs.constants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat({ bigint: true });
      const identity = stat.isFile() ? SaveReceipts.fileKey(stat) : undefined;
      if (identity === undefined) {
        return undefined;
      }
      const origin = await SaveReceipts.origin(stateDir, key, identity);
      if (!(await realDirectory(full))) {
        return undefined;
      }
      const current = await NodeFs.lstat(full, { bigint: true });
      // A save installed another file since the open. Its receipt names the lineage.
      return current.isFile() && SaveReceipts.fileKey(current) === identity
        ? origin
        : "replaced";
    } finally {
      await file.close();
    }
  } catch {
    // A file nobody can open is not one the link can lead to.
    return undefined;
  }
}

/** Decodes a locator carried in a workspace URL. */
export function parse(source: string) {
  const match = /^v1\.([\w-]{43})\.([\w-]{43})\.([\w-]{43})$/.exec(source);

  return match?.[1] && match[2] && match[3]
    ? { host: match[1], path: match[2], file: match[3] }
    : undefined;
}

/**
 * Finds a unique catalog entry for a live notebook id or a saved locator.
 *
 * Answers `indexing` instead of `missing` while the host is still indexing the project
 * that lists the entry, or any of its projects when no entry matches, and `changing`
 * when saves kept replacing the notebook file while the resolution read it. A save keeps
 * a file at the path at every instant, so `missing` means the file is gone.
 */
export async function resolve(
  catalog: CatalogState,
  host: string,
  stateDir: string,
  target: string | NonNullable<ReturnType<typeof parse>>,
) {
  const roots = new Map<string, Awaited<ReturnType<typeof directory>>>();
  const candidates = [];

  for (const notebook of catalog.notebooks.values()) {
    const project = catalog.projects.get(notebook.project_id);
    if (
      project === undefined ||
      project.root === null ||
      !NodePath.isAbsolute(project.root)
    ) {
      continue;
    }

    const { root } = project;
    const { path } = notebook;
    if (path === null) {
      continue;
    }
    if (
      path === "." ||
      !inside(path) ||
      path.endsWith(NodePath.sep) ||
      NodePath.normalize(path) !== path
    ) {
      continue;
    }
    if (!roots.has(root)) {
      roots.set(root, await directory(root));
    }

    const location = roots.get(root);
    if (location === undefined) {
      continue;
    }

    candidates.push({
      notebook: notebook.id,
      project,
      root: location.root,
      rootKey: location.key,
      path,
      key: SaveReceipts.hash([location.key, path]),
    });
  }

  const key =
    typeof target === "string"
      ? candidates.find((candidate) => candidate.notebook === target)?.key
      : target.path;
  const matches = candidates.filter((candidate) => candidate.key === key);
  if (matches.length > 1) {
    return { status: "ambiguous" } as const;
  }
  const [match] = matches;
  // A project the host is still indexing may list the notebook later, so its absence
  // says nothing yet.
  if (
    match === undefined
      ? [...catalog.projects.values()].some((project) => project.status === "indexing")
      : match.project.status === "indexing"
  ) {
    return { status: "indexing" } as const;
  }
  if (match === undefined) {
    return { status: "missing" } as const;
  }

  const file = await fileOrigin(match.root, match.path, match.key, stateDir);
  if (file === "changing") {
    return { status: "changing" } as const;
  }
  const root = await directory(match.root);
  if (
    file === undefined ||
    root?.key !== match.rootKey ||
    (typeof target !== "string" && file !== target.file)
  ) {
    return { status: "missing" } as const;
  }

  return {
    status: "found",
    notebook: match.notebook,
    source: `v1.${host}.${match.key}.${file}`,
  } as const;
}
