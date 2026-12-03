/**
 * Readers and bookmark resolutions of a notebook file while several mori saves race to
 * replace it. The file system is real and the interleavings are whatever the system
 * schedules, so each round checks what must hold in all of them.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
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

const catalog = (): CatalogState => ({
  phase: "live",
  status: "connected",
  host: null,
  composites: new Map(),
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
        name: "book.js",
        path: "book.js",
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
