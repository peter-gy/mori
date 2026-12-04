/**
 * Readers and bookmark resolutions of a notebook file while several mori saves race to
 * replace it. The file system is real and the interleavings are whatever the system
 * schedules, so each round checks what must hold in all of them. Resolutions run in this
 * Node process and in Bun processes, whose file systems resolve real paths differently.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import type { CatalogState } from "@mori/clients/Session";
import * as Files from "@mori/core/Files";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import * as NotebookLinks from "../src/NotebookLinks.ts";

let root: string;
let stateDir: string;

beforeEach(async () => {
  stateDir = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-race-")),
  );
  root = NodePath.join(stateDir, "project");
  await NodeFs.mkdir(root, { mode: 0o700 });
});

afterEach(async () => {
  await NodeFs.rm(stateDir, { recursive: true, force: true });
});

const catalog = (path = "book.js"): CatalogState => ({
  phase: "live",
  status: "connected",
  host: null,
  composites: new Map(),
  guides: new Map(),
  runtimes: new Map(),
  attachments: new Map(),
  projects: new Map([
    [
      "p1",
      {
        id: "p1",
        name: "project",
        root,
        status: "indexed",
        message: null,
        operations: [],
      },
    ],
  ]),
  notebooks: new Map([
    [
      "n1",
      {
        id: "n1",
        project_id: "p1",
        name: NodePath.basename(path),
        path,
        modified_at: null,
        operations: [],
      },
    ],
  ]),
});

it("finds the notebook from every reader and bookmark while four saves race each round", async () => {
  await NodeFs.writeFile(NodePath.join(root, "book.js"), "round 0");
  const first = await Files.read(root, "book.js");
  const state = catalog();
  const host = NotebookLinks.hostKey("js", "http://127.0.0.1:2718");
  const issued = await NotebookLinks.resolve(state, host, stateDir, "n1");

  if (first === null || issued.status !== "found") {
    throw new Error("The notebook is missing before the race");
  }
  let base = first;
  const locator = NotebookLinks.parse(issued.source);

  if (locator === undefined) {
    throw new Error("The bookmark does not parse");
  }
  const seen = { reads: 0, resolutions: 0 };
  const missed = { reads: 0, resolutions: 0, gone: 0, rounds: [] as Array<number> };

  for (let round = 1; round <= 40; round++) {
    const expected = base;
    let racing = true;
    const saves = Promise.all(
      [1, 2, 3, 4].map((saver) =>
        Files.save(
          root,
          "book.js",
          `round ${round} saver ${saver}`,
          expected,
          undefined,
          stateDir,
        ),
      ),
    ).finally(() => {
      racing = false;
    });
    const reader = async () => {
      do {
        seen.reads += 1;
        if ((await Files.read(root, "book.js")) === null) {
          missed.reads += 1;
        }
      } while (racing);
    };
    const resolver = async () => {
      do {
        seen.resolutions += 1;
        const resolved = await NotebookLinks.resolve(state, host, stateDir, locator);
        if (resolved.status !== "found") {
          missed.resolutions += 1;
        }
      } while (racing);
    };
    const [results] = await Promise.all([
      saves,
      reader(),
      reader(),
      resolver(),
      resolver(),
    ]);
    const saved = results.filter((result) => result.kind === "saved");
    const conflicts = results.filter((result) => result.kind === "conflict");

    const after = await Files.read(root, "book.js");

    missed.gone += conflicts.filter((result) => result.gone).length;
    if (
      saved.length !== 1 ||
      conflicts.length !== 3 ||
      after?.text !== saved[0]?.text
    ) {
      missed.rounds.push(round);
    }
    if (after === null) {
      break;
    }
    base = after;
  }

  expect(missed).toEqual({ reads: 0, resolutions: 0, gone: 0, rounds: [] });
  expect(seen.reads).toBeGreaterThan(80);
  expect(seen.resolutions).toBeGreaterThan(80);
  expect(await NodeFs.readdir(root)).toEqual(["book.js"]);
}, 60_000);

/**
 * Starts `resolver.worker.ts` under Bun, whose `realpath` of a file reads the name the
 * file has when the call lands, which a save's exchange changes for a moment.
 */
async function bunResolver(source: string) {
  const child = NodeChildProcess.spawn(
    "bun",
    [NodePath.join(import.meta.dirname, "resolver.worker.ts"), stateDir, root, source],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  const lines = NodeReadline.createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  const next = async () => {
    const line = await lines.next();

    if (line.done === true) {
      throw new Error("The Bun resolver exited early");
    }
    return line.value;
  };

  expect(await next()).toBe("ready");

  return async () => {
    child.stdin.end();
    const counts: Record<string, number> = JSON.parse(await next());

    return counts;
  };
}

it("finds the notebook from Bun resolutions while four saves race each round", async () => {
  await NodeFs.writeFile(NodePath.join(root, "book.js"), "round 0");
  const host = NotebookLinks.hostKey("js", "http://127.0.0.1:2718");
  const issued = await NotebookLinks.resolve(catalog(), host, stateDir, "n1");

  if (issued.status !== "found") {
    throw new Error("The notebook is missing before the race");
  }
  const stops = await Promise.all([
    bunResolver(issued.source),
    bunResolver(issued.source),
  ]);

  for (let round = 1; round <= 300; round++) {
    const base = await Files.read(root, "book.js");

    if (base === null) {
      break;
    }
    await Promise.all(
      [1, 2, 3, 4].map((saver) =>
        Files.save(
          root,
          "book.js",
          `round ${round} saver ${saver}`,
          base,
          undefined,
          stateDir,
        ),
      ),
    );
  }
  const counts = await Promise.all(stops.map((stop) => stop()));

  expect(counts.map((count) => Object.keys(count))).toEqual([["found"], ["found"]]);
  expect(counts.every((count) => (count["found"] ?? 0) > 100)).toBe(true);
}, 60_000);

it("answers missing once the notebook's name or a directory above it is a symbolic link", async () => {
  await NodeFs.mkdir(NodePath.join(root, "real"));
  await NodeFs.writeFile(NodePath.join(root, "real", "book.js"), "text");
  const host = NotebookLinks.hostKey("js", "http://127.0.0.1:2718");
  const nested = catalog("real/book.js");
  const issued = await NotebookLinks.resolve(nested, host, stateDir, "n1");
  const locator =
    issued.status === "found" ? NotebookLinks.parse(issued.source) : undefined;

  if (locator === undefined) {
    throw new Error("The notebook is missing before the links");
  }

  await NodeFs.rename(NodePath.join(root, "real"), NodePath.join(root, "elsewhere"));
  await NodeFs.symlink(NodePath.join(root, "elsewhere"), NodePath.join(root, "real"));
  expect(await NotebookLinks.resolve(nested, host, stateDir, locator)).toEqual({
    status: "missing",
  });

  await NodeFs.rm(NodePath.join(root, "real"));
  await NodeFs.mkdir(NodePath.join(root, "real"));
  await NodeFs.symlink(
    NodePath.join(root, "elsewhere", "book.js"),
    NodePath.join(root, "real", "book.js"),
  );
  expect(await NotebookLinks.resolve(nested, host, stateDir, "n1")).toEqual({
    status: "missing",
  });
});
