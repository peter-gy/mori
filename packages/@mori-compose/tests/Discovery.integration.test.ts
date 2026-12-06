import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { writeExamples } from "../src/index.ts";
import { document, follow, open, until } from "./host.ts";

/** A change to the filesystem made once, right before or after the host opens a path. */
const swap = vi.hoisted(() => {
  let next:
    | {
        readonly path: string;
        readonly when: "before" | "after";
        readonly run: () => Promise<void>;
      }
    | undefined;

  return {
    set: (change: NonNullable<typeof next>) => {
      next = change;
    },
    pending: () => next !== undefined,
    clear: () => {
      next = undefined;
    },
    take: (path: string, when: "before" | "after") => {
      if (next?.path !== path || next.when !== when) {
        return undefined;
      }

      const run = next.run;

      next = undefined;

      return run;
    },
  };
});

// The fault ledger outlives a case, so every case starts and ends with it clear.
beforeEach(swap.clear);
afterEach(swap.clear);

// Opening a file is where the host checks it, so the test changes the filesystem
// right around that open, as another process could.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      await swap.take(String(args[0]), "before")?.();

      const handle = await actual.open(...args);

      await swap.take(String(args[0]), "after")?.();

      return handle;
    },
  };
});

const temporary = (prefix: string) =>
  NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), prefix));

/** A root holding `a.mori` in `directory`, and a signed document outside it. */
async function fixture(directory = "") {
  const root = await NodeFs.realpath(await temporary("mori-compose-root-"));
  const outside = await NodeFs.realpath(await temporary("mori-compose-outside-"));
  const path = NodePath.join(root, directory, "a.mori");

  await NodeFs.mkdir(NodePath.dirname(path), { recursive: true });
  await NodeFs.writeFile(path, document({ mine: "%%sql\nmine = 1" }));
  await NodeFs.writeFile(
    NodePath.join(outside, "a.mori"),
    document({ theirs: "%%sql\ntheirs = 2" }),
  );

  return {
    root,
    outside,
    path,
    remove: async () => {
      await NodeFs.rm(root, { recursive: true, force: true });
      await NodeFs.rm(outside, { recursive: true, force: true });
    },
  };
}

/** The cells a stock client sees in the notebook at `path`. */
async function cellsOf(s: Awaited<ReturnType<typeof open>>, path: string) {
  const notebook = await s.notebook(path);
  const stream = follow(notebook.client);

  try {
    await until(() => stream.state.ready);

    return [...stream.state.cells.keys()];
  } finally {
    stream.close();
  }
}

/** The project the host serves, as its catalog reports it. */
async function project(s: Awaited<ReturnType<typeof open>>) {
  for await (const event of s.client.events({ kinds: ["project"] })) {
    if (event.event === "project") {
      return event.data.project;
    }
  }

  throw new Error("The catalog named no project");
}

describe("discovering composite notebooks", () => {
  it("refuses a notebook whose file becomes a link right after the host opens it", async () => {
    const f = await fixture();

    swap.set({
      path: f.path,
      when: "after",
      run: async () => {
        await NodeFs.rm(f.path);
        await NodeFs.symlink(NodePath.join(f.outside, "a.mori"), f.path);
      },
    });

    const s = await open(
      {},
      { root: f.root, state: NodePath.join(f.outside, "state") },
    );

    try {
      expect(swap.pending()).toBe(false);
      expect(s.notebooks).toEqual([]);
      expect(await project(s)).toMatchObject({
        status: "partial",
        message: expect.stringContaining("a.mori"),
      });
    } finally {
      await s.close();
      await f.remove();
    }
  }, 60_000);

  it("refuses a notebook whose directory is swapped for a link outside the root as it opens", async () => {
    const f = await fixture("dir");

    swap.set({
      path: f.path,
      when: "before",
      run: async () => {
        await NodeFs.rename(NodePath.dirname(f.path), NodePath.join(f.root, "moved"));
        await NodeFs.symlink(f.outside, NodePath.dirname(f.path));
      },
    });

    const s = await open(
      {},
      { root: f.root, state: NodePath.join(f.outside, "state") },
    );

    try {
      expect(swap.pending()).toBe(false);
      expect(s.notebooks.map((record) => record.path)).not.toContain(
        NodePath.join("dir", "a.mori"),
      );
      expect(await project(s)).toMatchObject({
        status: "partial",
        message: expect.stringContaining("outside the project"),
      });
    } finally {
      await s.close();
      await f.remove();
    }
  }, 60_000);

  it("reads a notebook an editor replaced in place as the host opened it", async () => {
    const f = await fixture();

    swap.set({
      path: f.path,
      when: "after",
      run: async () => {
        const saved = f.path + ".saving";

        await NodeFs.writeFile(saved, document({ edited: "%%sql\nedited = 3" }));
        await NodeFs.rename(saved, f.path);
      },
    });

    const s = await open(
      {},
      { root: f.root, state: NodePath.join(f.outside, "state") },
    );

    try {
      expect(swap.pending()).toBe(false);
      expect(await cellsOf(s, "a.mori")).toEqual(["edited"]);
    } finally {
      await s.close();
      await f.remove();
    }
  }, 60_000);

  it("serves the example notebooks written into a directory the helper creates", async () => {
    const parent = await temporary("mori-compose-examples-");
    const root = NodePath.join(parent, "notebooks");

    try {
      expect(await writeExamples(root)).toEqual([
        NodePath.join(root, "catalog.mori"),
        NodePath.join(root, "checkout.mori"),
        NodePath.join(root, "coffee.mori"),
        NodePath.join(root, "conference.mori"),
        NodePath.join(root, "fireflies.mori"),
        NodePath.join(root, "members.mori"),
        NodePath.join(root, "rides.mori"),
        NodePath.join(root, "roastery.mori"),
      ]);

      const s = await open({}, { root, state: NodePath.join(parent, "state") });

      try {
        expect(
          s.notebooks
            .map((record) => record.path)
            .toSorted((a, b) => String(a).localeCompare(String(b))),
        ).toEqual([
          "catalog.mori",
          "checkout.mori",
          "coffee.mori",
          "conference.mori",
          "fireflies.mori",
          "members.mori",
          "rides.mori",
          "roastery.mori",
        ]);
      } finally {
        await s.close();
      }
    } finally {
      await NodeFs.rm(parent, { recursive: true, force: true });
    }
  }, 60_000);
});
