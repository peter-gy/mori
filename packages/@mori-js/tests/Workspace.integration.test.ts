import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import { Effect, Schema, Stream } from "effect";
import * as Protocol from "@mori/core/Protocol";
import * as CellFile from "@mori/core/CellFile";
import * as FileHost from "@mori/core/FileHost";
import * as Files from "@mori/core/Files";
import * as Host from "@mori/core/Host";
import { attach, cellFile, data, open } from "@mori/core/testing/Served";
import type { Notebook } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const format = CellFile.make("//");
const notebookFile = cellFile("//");
const examples = (root: string) => FileHost.examples(root, implementation.examples);

const disk = vi.hoisted(() => ({ skippedDirectoryUnreadable: false }));

// The fault ledger outlives a case, so every case starts and ends with it clear.
const clear = () => Object.assign(disk, { skippedDirectoryUnreadable: false });
beforeEach(clear);
afterEach(clear);

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    readdir: (...args: Parameters<typeof actual.readdir>) => {
      const [path, options] = args;

      if (
        disk.skippedDirectoryUnreadable &&
        (options?.recursive === true || /(?:node_modules|\.cache)$/.test(String(path)))
      ) {
        return Promise.reject(new Error("No access to ignored directories"));
      }

      return actual.readdir(...args);
    },
  };
});

/** Saves over another program's version, as a refused save offers. */
const overwrite = async ({ client }: Notebook) => {
  const refused = await client.save();
  const option =
    !refused.ok && refused.problem.type === "urn:marimo:problem:decision-required"
      ? refused.problem.decisions[0]?.options.at(-1)
      : undefined;
  expect(option?.label).toMatch(/^Save this revision/);

  return client.save({ decisions: { file: option?.id ?? "" } });
};

const byText = (a: string, b: string) => a.localeCompare(b);

const NotebookMessage = Schema.Struct({ notebook: Protocol.Schemas.Notebook });

/** The cells of every notebook a fresh host finds under `root`, by path. */
const reopen = (root: string) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* Host.build(implementation.host({ root }));
        const events = yield* host.events({ kinds: "notebook" });
        const records = yield* events.pipe(
          Stream.takeWhile((event) => event.event !== "ready"),
          Stream.map(
            (event) => Schema.decodeUnknownSync(NotebookMessage)(event.data).notebook,
          ),
          Stream.runCollect,
        );
        const found: Record<string, Array<string>> = {};

        for (const record of records) {
          const document = yield* Effect.flatMap(
            host.notebook(record.id),
            (nb) => nb.document,
          );

          found[record.path ?? ""] = [...document.cells.values()].map(
            (cell) => cell.code,
          );
        }

        return found;
      }),
    ),
  );

it("creates notebook files exclusively at paths inside the root", async () => {
  const s = await open(implementation, {
    "existing.js": notebookFile({ a: "const a = 1;" }),
  });

  try {
    const projectId = Protocol.Schemas.ProjectId.make(s.project?.id ?? "");
    const create = () =>
      s.client.createNotebook({ project_id: projectId, path: "draft.py" });
    const [first, second] = await Promise.all([create(), create()]);
    const record = data(first.ok ? first : second);

    expect(first.ok ? second : first).toMatchObject({ ok: false, status: 409 });
    expect(record).toMatchObject({ path: "draft.py", name: "draft.py" });
    expect(
      await s.client.createNotebook({ project_id: projectId, name: "x" }),
    ).toMatchObject({
      ok: false,
      status: 400,
    });

    for (const path of ["../escape.js", NodePath.join(s.root, "absolute.js"), " "]) {
      expect(
        await s.client.createNotebook({ project_id: projectId, path }),
      ).toMatchObject({
        ok: false,
        status: 400,
      });
    }

    expect(await NodeFs.readFile(NodePath.join(s.root, "draft.py"), "utf8")).toBe(
      "// @cell\n\n",
    );
  } finally {
    await s.close();
  }
});

it("moves and renames a notebook without replacing another file", async () => {
  const s = await open(implementation, {
    "first.js": notebookFile({ a: "const a = 1;" }),
    "second.js": notebookFile({ b: "const b = 2;" }),
  });

  try {
    const notebook = await s.notebook("first.js");

    expect(await notebook.client.update({ path: "second.js" })).toMatchObject({
      ok: false,
      status: 409,
    });
    expect(data(await notebook.client.update({ path: "renamed.js" }))).toMatchObject({
      path: "renamed.js",
      name: "renamed.js",
    });
    expect(data(await notebook.client.update({ name: "Model" }))).toMatchObject({
      path: "renamed.js",
      name: "Model",
    });
    expect((await NodeFs.readdir(s.root)).toSorted(byText)).toEqual([
      "renamed.js",
      "second.js",
    ]);
  } finally {
    await s.close();
  }
});

it("saves edits to the file, reopens them, and deletes the file", async () => {
  const s = await open(implementation, {
    "existing.js": notebookFile({ a: "const a = 1;" }),
  });

  try {
    const projectId = Protocol.Schemas.ProjectId.make(s.project?.id ?? "");
    const record = data(
      await s.client.createNotebook({ project_id: projectId, path: "draft.py" }),
    );
    const notebook = await attach(s.client, s.host, record.id);

    await notebook.add("growth", "const growth = 0.1;");
    const { document } = data(await notebook.client.save());
    const text = await NodeFs.readFile(NodePath.join(s.root, "draft.py"), "utf8");

    expect(document.saved_etag).toBe(document.etag);
    expect(format.decode(text).cells.map((cell) => cell.code)).toEqual([
      "",
      "const growth = 0.1;",
    ]);
    expect(await reopen(s.root)).toEqual({
      "draft.py": ["", "const growth = 0.1;"],
      "existing.js": ["const a = 1;"],
    });
    data(await notebook.client.delete());
    expect(await NodeFs.readdir(s.root)).toEqual(["existing.js"]);
  } finally {
    await s.close();
  }
});

it("asks before saving over a file that changed on disk", async () => {
  const s = await open(implementation, {
    "model.js": notebookFile({ a: "const a = 1;" }),
  });
  const path = NodePath.join(s.root, "model.js");

  try {
    const notebook = await s.notebook("model.js");

    await notebook.replace("a", "const a = 2;");
    await NodeFs.writeFile(path, notebookFile({ a: "const a = 3;" }));
    expect(await notebook.client.save()).toMatchObject({ ok: false, status: 409 });
    data(await notebook.client.save({ decisions: { file: "reload" } }));
    expect((await notebook.state()).cells.map((cell) => cell.code)).toEqual([
      "const a = 3;",
    ]);
    await notebook.replace("a", "const a = 4;");
    await NodeFs.writeFile(path, notebookFile({ a: "const a = 5;" }));
    data(await overwrite(notebook));
    expect(await NodeFs.readFile(path, "utf8")).toBe(
      notebookFile({ a: "const a = 4;" }),
    );
  } finally {
    await s.close();
  }
});

it("replaces the notebook file in one step, so a failed save keeps the original", async () => {
  const s = await open(implementation, {
    "locked/model.js": notebookFile({ a: "const a = 1;" }),
  });
  const locked = NodePath.join(s.root, "locked");
  const path = NodePath.join(locked, "model.js");
  const held = NodePath.join(s.root, "held.js");

  try {
    const notebook = await s.notebook(NodePath.join("locked", "model.js"));

    await NodeFs.link(path, held);
    await notebook.replace("a", "const a = 2;");
    data(await notebook.client.save());
    expect(await NodeFs.readFile(held, "utf8")).toBe(
      notebookFile({ a: "const a = 1;" }),
    );
    expect(await NodeFs.readFile(path, "utf8")).toBe(
      notebookFile({ a: "const a = 2;" }),
    );

    await notebook.replace("a", "const a = 3;");
    await NodeFs.chmod(locked, 0o555);
    expect(await notebook.client.save()).toMatchObject({ ok: false });
    expect(await NodeFs.readFile(path, "utf8")).toBe(
      notebookFile({ a: "const a = 2;" }),
    );
    expect(await NodeFs.readdir(locked)).toEqual(["model.js"]);
  } finally {
    await NodeFs.chmod(locked, 0o755);
    await s.close();
  }
});

it("finds notebooks by their first line and reports files it cannot read", async () => {
  const s = await open(implementation, {
    "plain.js": "export const x = 1;\n",
    "nested/model.mjs": notebookFile({ a: "const a = 1;" }),
    ".hidden/skip.js": notebookFile({ a: "1" }),
    "node_modules/skip.js": notebookFile({ a: "1" }),
    "app.txt": '// @app {"width":"full"}\n\n// @cell\n1\n',
    "broken.js": '// @cell a {"disabled":"no"}\n1\n',
  });

  try {
    expect(s.notebooks.map((record) => record.path ?? "").toSorted(byText)).toEqual([
      "app.txt",
      NodePath.join("nested", "model.mjs"),
    ]);
    expect(s.project).toMatchObject({ status: "partial" });
    expect(s.project?.message).toContain("broken.js");
  } finally {
    await s.close();
  }
});

it("saves cells with marker-like lines and notebooks without cells so both reopen", async () => {
  const s = await open(implementation, {
    "doc.js": notebookFile({ doc: "1" }),
    "empty.js": notebookFile({ only: "1" }),
  });
  const code = "const doc = `\n// @cell inner\n`;\ndoc";

  try {
    const doc = await s.notebook("doc.js");
    const empty = await s.notebook("empty.js");

    await doc.replace("doc", code);
    data(await doc.client.save());
    data(
      await empty.client.edit([{ kind: "delete_cell", id: "only", base_etag: "*" }]),
    );
    data(await empty.client.save());
    expect(await reopen(s.root)).toEqual({ "doc.js": [code], "empty.js": [] });
  } finally {
    await s.close();
  }
});

it("asks before saving over a created notebook's file that changed or was deleted", async () => {
  const s = await open(implementation, {});
  const path = NodePath.join(s.root, "draft.js");

  try {
    const projectId = Protocol.Schemas.ProjectId.make(s.project?.id ?? "");
    const record = data(
      await s.client.createNotebook({ project_id: projectId, path: "draft.js" }),
    );
    const notebook = await attach(s.client, s.host, record.id);

    await NodeFs.writeFile(path, notebookFile({ outside: "const outside = 1;" }));
    expect(await notebook.client.save()).toMatchObject({ ok: false, status: 409 });
    expect(await NodeFs.readFile(path, "utf8")).toBe(
      notebookFile({ outside: "const outside = 1;" }),
    );
    data(await overwrite(notebook));
    await NodeFs.rm(path);
    expect(await notebook.client.save()).toMatchObject({
      ok: false,
      status: 409,
      problem: {
        decisions: [
          { id: "file", options: [{ label: "Save this revision as the file" }] },
        ],
      },
    });
    data(await overwrite(notebook));
    expect(await NodeFs.readFile(path, "utf8")).toBe("// @cell\n\n");
  } finally {
    await s.close();
  }
});

it("refuses to change files through a directory replaced by a link outside the root", async () => {
  const s = await open(implementation, {
    "nested/model.js": notebookFile({ a: "const a = 1;" }),
  });
  const outside = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-js-outside-"),
  );
  const victim = NodePath.join(outside, "model.js");

  try {
    const notebook = await s.notebook(NodePath.join("nested", "model.js"));

    await NodeFs.writeFile(victim, "outside");
    await NodeFs.rm(NodePath.join(s.root, "nested"), { recursive: true });
    await NodeFs.symlink(outside, NodePath.join(s.root, "nested"));
    await notebook.replace("a", "const a = 2;");
    expect(
      await notebook.client.save({ decisions: { file: Files.overwriting("outside") } }),
    ).toMatchObject({ ok: false });
    expect(await notebook.client.update({ path: "moved.js" })).toMatchObject({
      ok: false,
    });
    expect(await notebook.client.delete()).toMatchObject({ ok: false });
    expect(await NodeFs.readdir(outside)).toEqual(["model.js"]);
    expect(await NodeFs.readFile(victim, "utf8")).toBe("outside");
    expect((await NodeFs.readdir(s.root)).toSorted(byText)).toEqual(["nested"]);
  } finally {
    await s.close();
    await NodeFs.rm(outside, { recursive: true, force: true });
  }
});

it("refuses to write or move a notebook file replaced by a symbolic link", async () => {
  const s = await open(implementation, {
    "model.js": notebookFile({ a: "const a = 1;" }),
  });
  const outside = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-js-outside-"),
  );
  const victim = NodePath.join(outside, "victim.js");

  try {
    const notebook = await s.notebook("model.js");

    await NodeFs.writeFile(victim, notebookFile({ a: "const a = 1;" }));
    await NodeFs.rm(NodePath.join(s.root, "model.js"));
    await NodeFs.symlink(victim, NodePath.join(s.root, "model.js"));
    await notebook.replace("a", "const a = 2;");
    expect(
      await notebook.client.save({
        decisions: { file: Files.overwriting(notebookFile({ a: "const a = 1;" })) },
      }),
    ).toMatchObject({ ok: false });
    expect(await notebook.client.update({ path: "moved.js" })).toMatchObject({
      ok: false,
    });
    expect(await NodeFs.readFile(victim, "utf8")).toBe(
      notebookFile({ a: "const a = 1;" }),
    );
    expect(await NodeFs.readdir(s.root)).toEqual(["model.js"]);
  } finally {
    await s.close();
    await NodeFs.rm(outside, { recursive: true, force: true });
  }
});

it("moves a notebook one request at a time, so racing moves leave one file", async () => {
  const s = await open(implementation, {
    "model.js": notebookFile({ a: "const a = 1;" }),
  });

  try {
    const notebook = await s.notebook("model.js");
    const replies = await Promise.all([
      notebook.client.update({ path: "first.js" }),
      notebook.client.update({ path: "second.js" }),
    ]);

    expect(replies.map((reply) => reply.ok)).toEqual([true, true]);
    const files = await NodeFs.readdir(s.root);

    expect(files).toHaveLength(1);
    expect(s.host.record(notebook.id)?.path).toBe(files[0]);
    expect(await NodeFs.readFile(NodePath.join(s.root, files[0] ?? ""), "utf8")).toBe(
      notebookFile({ a: "const a = 1;" }),
    );
  } finally {
    await s.close();
  }
});

it("keeps a notebook at its path when a move cannot remove the old name", async () => {
  const s = await open(implementation, {
    "locked/model.js": notebookFile({ a: "const a = 1;" }),
  });
  const locked = NodePath.join(s.root, "locked");

  try {
    const notebook = await s.notebook(NodePath.join("locked", "model.js"));

    await NodeFs.chmod(locked, 0o555);
    expect(await notebook.client.update({ path: "moved.js" })).toMatchObject({
      ok: false,
    });
    expect(await NodeFs.readdir(s.root)).toEqual(["locked"]);
    expect(await NodeFs.readdir(locked)).toEqual(["model.js"]);
    expect(s.host.record(notebook.id)?.path).toBe(NodePath.join("locked", "model.js"));
  } finally {
    await NodeFs.chmod(locked, 0o755);
    await s.close();
  }
});

it("writes examples into a new directory and leaves one that holds files as it is", async () => {
  const root = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-js-examples-"),
  );
  const notebooks = NodePath.join(root, "notebooks");

  try {
    await examples(notebooks);
    expect((await NodeFs.readdir(notebooks)).toSorted()).toEqual([
      "automata.js",
      "orbits.js",
      "pricing.js",
    ]);
    const pricing = NodePath.join(notebooks, "pricing.js");
    await NodeFs.writeFile(pricing, "user edits");
    await NodeFs.rm(NodePath.join(notebooks, "orbits.js"));
    await examples(notebooks);
    expect((await NodeFs.readdir(notebooks)).toSorted()).toEqual([
      "automata.js",
      "pricing.js",
    ]);
    expect(await NodeFs.readFile(pricing, "utf8")).toBe("user edits");
  } finally {
    await NodeFs.rm(root, { recursive: true, force: true });
  }
});

it("indexes visible notebooks when a skipped directory cannot be read", async () => {
  const root = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-js-discovery-"),
  );
  const code = notebookFile({ a: "const a = 1;" });
  disk.skippedDirectoryUnreadable = true;

  try {
    for (const directory of ["nested", "node_modules", ".cache"]) {
      await NodeFs.mkdir(NodePath.join(root, directory));
      await NodeFs.writeFile(NodePath.join(root, directory, "model"), code);
    }
    await NodeFs.writeFile(NodePath.join(root, "not-a-notebook.js"), "const b = 2;");
    await NodeFs.symlink(NodePath.join("nested", "model"), NodePath.join(root, "link"));

    expect(await reopen(root)).toEqual({
      [NodePath.join("nested", "model")]: ["const a = 1;"],
    });
  } finally {
    disk.skippedDirectoryUnreadable = false;
    await NodeFs.rm(root, { recursive: true, force: true });
  }
});
