/**
 * Documents and their files through a host that keeps one file per document, while
 * clients change one document at once and other programs change the directory: the
 * interleavings `specs/FileStore.tla.ts` models. The file system is real.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { describe as group, expect, it, vi } from "@effect/vitest";
import { Arbitrary, Deferred, Effect, Exit, Fiber, Schema, Stream } from "effect";
import * as Backend from "../src/Backend.ts";
import * as CellFile from "../src/CellFile.ts";
import * as FileHost from "../src/FileHost.ts";
import * as Host from "../src/Host.ts";
import type * as Protocol from "../src/Protocol.ts";
import { Problems } from "../src/Protocol.ts";
import { body, cell, cellId, lockOf, project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const { encode, decode } = CellFile.make("#");
const format: FileHost.Format = { encode, decode, extension: ".calc" };
const textOf = (code: string) =>
  format.encode({ cells: [{ ...cell("a", code), name: "a" }], appConfig: {} });

const directory = Effect.acquireRelease(
  Effect.promise(async () =>
    NodeFs.realpath(
      await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-store-")),
    ),
  ),
  (root) => Effect.promise(() => NodeFs.rm(root, { recursive: true, force: true })),
);

/** Serves `root`, with `make` in place of the mock engine when given. */
const serve = Effect.fnUntraced(function* (
  root: string,
  make?: (save: NonNullable<Backend.Backend["save"]>) => Backend.Make,
) {
  const host = yield* Host.make();

  yield* FileHost.serve({
    host,
    project: projectId,
    root,
    formats: [format],
    cells: [{ ...cell("a", "new"), name: "a" }],
    backend: (context, save) =>
      (make?.(save) ?? MockBackend.make({ save }).backend)(context),
  });

  const text = (path: string) =>
    Effect.promise(() =>
      NodeFs.readFile(NodePath.join(root, path), "utf8").catch(() => null),
    );

  return {
    host,
    text,
    create: (path: string) =>
      host.create({ key: null, body: { project_id: projectId, path } }),
    /** Replaces the document's one cell and saves it. */
    write: (notebookId: string, code: string, decisions?: Record<string, string>) =>
      Effect.andThen(
        host.edit({
          key: null,
          notebookId,
          body: {
            changes: [
              {
                kind: "replace_cell",
                base_etag: "*",
                cell: { ...cell("a", code), name: "a" },
              },
            ],
          },
        }),
        host.save({ key: null, notebookId, body: { decisions } }),
      ),
    save: (notebookId: string) => host.save({ key: null, notebookId, body: {} }),
    delete: (notebookId: string) => host.delete({ key: null, notebookId, body: {} }),
    update: (notebookId: string, body: { path?: string; name?: string }) =>
      host.update({ key: null, notebookId, body }),
  };
});

type Served = Effect.Success<ReturnType<typeof serve>>;

/** A document whose file another program removed, and a newer one at its path. */
const sharedPath = Effect.gen(function* () {
  const root = yield* directory;
  const served = yield* serve(root);
  const older = yield* served.create("a.calc");

  yield* Effect.promise(() => NodeFs.rm(NodePath.join(root, "a.calc")));
  const newer = yield* served.create("a.calc");
  yield* served.write(newer.id, "newer");

  return { ...served, older, newer };
});

/** The decision to overwrite that a refused save offers. */
const overwriting = (refusal: unknown) => {
  const asked = Schema.is(Problems.DecisionRequiredProblem)(refusal)
    ? refusal.decisions[0]?.options.at(-1)
    : undefined;

  if (asked === undefined) {
    throw new Error(`No decision in ${JSON.stringify(refusal)}`);
  }
  expect(asked.label).toMatch(/^Save this revision/);

  return { file: asked.id };
};

/** Another program writes the file of the document, or deletes it. */
const theirs = (root: string, code: string | null) =>
  Effect.promise(() =>
    code === null
      ? NodeFs.rm(NodePath.join(root, "a.calc"))
      : NodeFs.writeFile(NodePath.join(root, "a.calc"), textOf(code)),
  );

group("a file another program goes on changing", () => {
  it.live.each([
    ["changed again", "first", "second"],
    ["deleted", "first", null],
    ["created again", null, "second"],
  ])("is overwritten only as the person was asked about it, not once %s", (scene) =>
    Effect.gen(function* () {
      const [, asked, now] = scene;
      const root = yield* directory;
      const { create, text, write } = yield* serve(root);
      const { id } = yield* create("a.calc");

      yield* theirs(root, asked);
      const before = overwriting(yield* Effect.flip(write(id, "mine")));
      yield* theirs(root, now);

      // Nobody was asked about this version yet, so the choice does not cover it.
      const refusal = yield* Effect.flip(write(id, "mine", before));
      expect(yield* text("a.calc")).toBe(now === null ? null : textOf(now));

      yield* write(id, "mine", overwriting(refusal));
      expect(yield* text("a.calc")).toBe(textOf("mine"));
    }).pipe(Effect.scoped),
  );
});

group("a file a program writes faster than a person answers", () => {
  it.live("is saved over once the person chooses whatever is there", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const { create, text, write } = yield* serve(root);
      const { id } = yield* create("a.calc");
      let written = 0;
      // Interrupting the program waits for a write under way, which would land later.
      const writes = Effect.uninterruptible(
        Effect.promise(async () => {
          written += 1;
          await NodeFs.writeFile(
            NodePath.join(root, "next"),
            textOf(`later ${written}`),
          );
          await NodeFs.rename(
            NodePath.join(root, "next"),
            NodePath.join(root, "a.calc"),
          );
        }),
      );
      /** Answers once the program has written a version that nobody was asked about. */
      const answer = (decision?: { readonly file: string }) =>
        Effect.andThen(writes, Effect.flip(write(id, "mine", decision)));
      const any = { id: "overwrite-any", label: "Save over whatever is there, unseen" };

      const first = yield* answer();
      expect(first).toMatchObject({
        detail: "The document's file changed on disk since it was read.",
      });
      expect(first).not.toMatchObject({
        decisions: [{ options: expect.arrayContaining([any]) }],
      });
      expect(yield* answer(overwriting(first))).toMatchObject({
        detail: expect.stringMatching(
          /^The document's file changed again at \d\d:\d\d:\d\d, after you were asked about it\. If a program keeps writing it, save over whatever is there/,
        ),
        decisions: [{ options: expect.arrayContaining([any]) }],
      });

      // The save goes through wherever the writes land, also in the middle of it.
      yield* writes;
      const program = yield* Effect.forkChild(Effect.forever(writes));

      yield* write(id, "mine", { file: any.id });
      yield* Fiber.interrupt(program);
      // The program may have written since, but the save went through: the document knows
      // the text it wrote.
      yield* theirs(root, "mine");
      yield* write(id, "mine again");
      expect(yield* text("a.calc")).toBe(textOf("mine again"));
    }).pipe(Effect.scoped),
  );

  it.live("may be deleted and is written again", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const { create, text, write } = yield* serve(root);
      const { id } = yield* create("a.calc");

      yield* theirs(root, "first");
      const decision = overwriting(yield* Effect.flip(write(id, "mine")));
      yield* theirs(root, null);
      expect(yield* Effect.flip(write(id, "mine", decision))).toMatchObject({
        detail: expect.stringContaining("was deleted after you were asked about it."),
      });
      yield* write(id, "mine", { file: "overwrite-any" });
      expect(yield* text("a.calc")).toBe(textOf("mine"));
    }).pipe(Effect.scoped),
  );
});

group("a decision to overwrite", () => {
  it.live("covers the version it names in another file with the same text", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const { create, text, write } = yield* serve(root);
      const { id } = yield* create("a.calc");

      yield* theirs(root, "first");
      const decision = overwriting(yield* Effect.flip(write(id, "mine")));
      yield* Effect.promise(async () => {
        await NodeFs.writeFile(NodePath.join(root, "copy"), textOf("first"));
        await NodeFs.rename(NodePath.join(root, "copy"), NodePath.join(root, "a.calc"));
      });

      yield* write(id, "mine", decision);
      expect(yield* text("a.calc")).toBe(textOf("mine"));
    }).pipe(Effect.scoped),
  );

  it.live("asks again when it is repeated after another program wrote", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const { create, text, write } = yield* serve(root);
      const { id } = yield* create("a.calc");

      yield* theirs(root, "first");
      const decision = overwriting(yield* Effect.flip(write(id, "mine")));
      yield* write(id, "mine", decision);
      yield* theirs(root, "second");

      overwriting(yield* Effect.flip(write(id, "mine", decision)));
      expect(yield* text("a.calc")).toBe(textOf("second"));
    }).pipe(Effect.scoped),
  );

  it.live("covers what its own client was asked about, not what another one was", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const { create, text, write } = yield* serve(root);
      const { id } = yield* create("a.calc");

      yield* theirs(root, "first");
      const one = overwriting(yield* Effect.flip(write(id, "mine")));
      yield* theirs(root, "second");
      const other = overwriting(yield* Effect.flip(write(id, "mine")));

      overwriting(yield* Effect.flip(write(id, "mine", one)));
      expect(yield* text("a.calc")).toBe(textOf("second"));
      yield* write(id, "mine", other);
      expect(yield* text("a.calc")).toBe(textOf("mine"));
    }).pipe(Effect.scoped),
  );
});

group("two documents that name one path", () => {
  it.live.each(["moves away", "is deleted"])(
    "one no longer counts as saved once their file goes, as the other %s",
    (how) =>
      Effect.gen(function* () {
        const { host, older, newer, text, ...served } = yield* sharedPath;
        const notebook = yield* host.notebook(newer.id);

        // The older one takes the file as it is, so both hold it.
        yield* host.save({
          key: null,
          notebookId: older.id,
          body: { decisions: { file: "reload" } },
        });
        const { etag, savedEtag } = yield* notebook.document;
        expect(savedEtag).toBe(etag);

        yield* how === "is deleted"
          ? served.delete(older.id)
          : served.update(older.id, { path: "b.calc" });
        expect(yield* text("a.calc")).toBeNull();
        expect((yield* notebook.document).savedEtag).toBeNull();
      }).pipe(Effect.scoped),
  );

  it.live("leave each other's file alone while both hold the same text", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const served = yield* serve(root);
      const older = yield* served.create("a.calc");
      yield* Effect.promise(() => NodeFs.rm(NodePath.join(root, "a.calc")));
      yield* served.create("a.calc");
      const { ino } = yield* Effect.promise(() =>
        NodeFs.stat(NodePath.join(root, "a.calc")),
      );

      yield* Effect.flip(served.write(older.id, "older"));
      yield* Effect.flip(served.update(older.id, { path: "b.calc" }));
      yield* served.delete(older.id);
      expect(
        (yield* Effect.promise(() => NodeFs.stat(NodePath.join(root, "a.calc")))).ino,
      ).toBe(ino);
    }).pipe(Effect.scoped),
  );

  it.live("know the file each one holds after it moved to the other's path", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const served = yield* serve(root);
      const at = (path: string) => NodePath.join(root, path);

      yield* served.create("b.calc");
      yield* Effect.promise(() => NodeFs.rm(at("b.calc")));
      const { id } = yield* served.create("a.calc");
      yield* Effect.promise(async () => {
        await NodeFs.copyFile(at("a.calc"), at("a.calc.new"));
        await NodeFs.rename(at("a.calc.new"), at("a.calc"));
      });

      yield* served.update(id, { path: "b.calc" });
      yield* served.write(id, "mine");
      expect(yield* served.text("b.calc")).toBe(textOf("mine"));
    }).pipe(Effect.scoped),
  );

  it.live("a save of the older one asks before it replaces the newer one's file", () =>
    Effect.gen(function* () {
      const { older, newer, text, write } = yield* sharedPath;

      const refusal = yield* Effect.flip(write(older.id, "older"));
      expect(yield* text("a.calc")).toBe(textOf("newer"));

      yield* write(older.id, "older", overwriting(refusal));
      expect(yield* text("a.calc")).toBe(textOf("older"));
      expect((yield* Effect.flip(write(newer.id, "newer again")))._tag).toBe(
        "DecisionRequiredProblem",
      );
    }).pipe(Effect.scoped),
  );

  it.live("deleting the older one leaves the newer one's file", () =>
    Effect.gen(function* () {
      const served = yield* sharedPath;

      yield* served.delete(served.older.id);
      expect(yield* served.text("a.calc")).toBe(textOf("newer"));
      yield* served.delete(served.newer.id);
      expect(yield* served.text("a.calc")).toBeNull();
    }).pipe(Effect.scoped),
  );

  it.live("moving the older one moves nothing", () =>
    Effect.gen(function* () {
      const { older, text, update } = yield* sharedPath;

      expect((yield* Effect.flip(update(older.id, { path: "b.calc" })))._tag).toBe(
        "ConflictProblem",
      );
      expect(yield* text("a.calc")).toBe(textOf("newer"));
      expect(yield* text("b.calc")).toBeNull();
    }).pipe(Effect.scoped),
  );
});

group("a document whose file another program changed", () => {
  const changes = [
    ["wrote into", (file: string) => NodeFs.writeFile(file, textOf("theirs"))],
    [
      "replaced",
      async (file: string) => {
        await NodeFs.writeFile(`${file}.new`, textOf("theirs"));
        await NodeFs.rename(`${file}.new`, file);
      },
    ],
  ] as const;

  it.live.each(changes)(
    "is not deleted with a file someone %s, until its next save settled which text stays",
    ([, change]) =>
      Effect.gen(function* () {
        const root = yield* directory;
        const served = yield* serve(root);
        const { id } = yield* served.create("a.calc");
        const notebook = yield* served.host.notebook(id);

        yield* Effect.promise(() => change(NodePath.join(root, "a.calc")));
        expect(yield* Effect.flip(served.delete(id))).toMatchObject({
          _tag: "ConflictProblem",
          detail: expect.stringContaining("a.calc changed on disk"),
        });
        expect(yield* served.text("a.calc")).toBe(textOf("theirs"));
        expect(served.host.record(id)?.path).toBe("a.calc");
        // The clients offer to save a document that its file no longer holds.
        expect((yield* notebook.document).savedEtag).toBeNull();
        expect((yield* Effect.flip(served.save(id)))._tag).toBe(
          "DecisionRequiredProblem",
        );

        yield* served.host.save({
          key: null,
          notebookId: id,
          body: { decisions: { file: "reload" } },
        });
        expect((yield* notebook.document).cells.get(cellId("a"))?.code).toBe("theirs");
        yield* served.delete(id);
        expect(yield* served.text("a.calc")).toBeNull();
        expect(served.host.record(id)).toBeUndefined();
      }).pipe(Effect.scoped),
  );

  it.live.each(changes)(
    "leaves the catalog without the file someone %s, when the host removes it",
    ([, change]) =>
      Effect.gen(function* () {
        const root = yield* directory;
        const { host, text, create, ...served } = yield* serve(root);
        const { id } = yield* create("a.calc");

        yield* Effect.promise(() => change(NodePath.join(root, "a.calc")));
        yield* host.removeNotebook(id, { store: true });
        yield* Effect.promise(() => delay(200));
        expect(host.record(id)).toBeUndefined();
        expect(yield* text("a.calc")).toBe(textOf("theirs"));

        // The document that left has no say over the next one at its path.
        yield* Effect.promise(() => NodeFs.rm(NodePath.join(root, "a.calc")));
        const next = yield* create("a.calc");
        yield* Effect.promise(() => change(NodePath.join(root, "a.calc")));
        expect((yield* Effect.flip(served.delete(next.id)))._tag).toBe(
          "ConflictProblem",
        );
      }).pipe(Effect.scoped),
  );

  it.live.each([
    ["saved", (served: Served, id: string) => served.write(id, "mine")],
    ["moved", (served: Served, id: string) => served.update(id, { path: "b.calc" })],
    ["deleted", (served: Served, id: string) => served.delete(id)],
  ] as const)(
    "is %s without a question when the other file holds the same text",
    ([, act]) =>
      Effect.gen(function* () {
        const root = yield* directory;
        const served = yield* serve(root);
        const { id } = yield* served.create("a.calc");
        const file = NodePath.join(root, "a.calc");

        yield* Effect.promise(async () => {
          await NodeFs.copyFile(file, `${file}.new`);
          await NodeFs.rename(`${file}.new`, file);
        });
        yield* act(served, id);
        // The document knows the file it goes on with.
        if (served.host.record(id) !== undefined) {
          yield* served.write(id, "again");
          yield* served.delete(id);
        }
        expect(yield* Effect.promise(() => NodeFs.readdir(root))).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.live("says that a file to move is gone, and moves it once it is saved again", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const served = yield* serve(root);
      const { id } = yield* served.create("a.calc");

      yield* Effect.promise(() => NodeFs.rm(NodePath.join(root, "a.calc")));
      const refused = yield* Effect.flip(served.update(id, { path: "b.calc" }));
      expect(refused).toMatchObject({
        _tag: "ConflictProblem",
        detail:
          "The file at a.calc was deleted since the host read it. Save the document to write it again, then move it.",
      });

      const refusal = yield* Effect.flip(served.write(id, "mine"));
      yield* served.write(id, "mine", overwriting(refusal));
      yield* served.update(id, { path: "b.calc" });
      expect(yield* served.text("b.calc")).toBe(textOf("mine"));
    }).pipe(Effect.scoped),
  );
});

group("a save that waits while its document is deleted", () => {
  it.live("does not write the file again", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const { host, save, ...served } = yield* serve(root);
      const { id } = yield* served.create("a.calc");
      const lock = lockOf(yield* host.notebook(id));

      const saving = yield* Effect.forkChild(Effect.exit(save(id)));
      const deleting = yield* Effect.forkChild(served.delete(id));
      const waiting = yield* Effect.forkChild(Effect.exit(save(id)));

      // A busy document keeps its lock while the store removes the file, so the catalog
      // still lists the document when the waiting save gets its turn.
      yield* Effect.yieldNow;
      yield* lock.withPermits(1)(
        Effect.promise(async () => {
          while ((await NodeFs.readdir(root)).includes("a.calc")) {
            await delay(1);
          }
          await delay(30);
        }),
      );
      yield* Fiber.join(saving);
      yield* Fiber.join(deleting);
      expect(Exit.isFailure(yield* Fiber.join(waiting))).toBe(true);
      expect(yield* Effect.promise(() => NodeFs.readdir(root))).toEqual([]);
    }).pipe(Effect.scoped),
  );
});

group("a document whose engine does not load", () => {
  it.live("leaves no file, so creating it again works", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      let broken = true;
      const served = yield* serve(
        root,
        (save) => (context) =>
          broken
            ? Effect.fail(
                new Backend.BackendError({ message: "The engine is missing" }),
              )
            : MockBackend.make({ save }).backend(context),
      );

      expect(yield* Effect.flip(served.create("a.calc"))).toMatchObject({
        _tag: "InternalProblem",
        detail: "The engine is missing",
      });
      expect(yield* Effect.promise(() => NodeFs.readdir(root))).toEqual([]);
      broken = false;
      expect((yield* served.create("a.calc")).path).toBe("a.calc");
    }).pipe(Effect.scoped),
  );
});

group("the name and path of a document", () => {
  it.live.each([
    ["a rename and a move", [{ name: "Budget" }, { path: "b.calc" }]],
    ["a move and a rename", [{ path: "b.calc" }, { name: "Budget" }]],
  ] as const)("take both of %s made while the store is busy", ([, changes]) =>
    Effect.gen(function* () {
      const host = yield* Host.make();
      const idle = yield* Deferred.make<void>();

      yield* host.addProject(
        { ...project, root: "/calc" },
        {
          backend: MockBackend.make().backend,
          update: (notebook, { path = notebook.path, name = notebook.name }) =>
            Effect.as(Deferred.await(idle), { path, name }),
        },
      );
      const { id } = yield* host.registerNotebook({
        projectId,
        name: "a.calc",
        path: "a.calc",
        backend: MockBackend.make().backend,
      });
      const updating = yield* Effect.forEach(changes, (body) =>
        Effect.forkChild(host.update({ key: null, notebookId: id, body }), {
          startImmediately: true,
        }),
      );

      yield* Deferred.succeed(idle, undefined);
      yield* Effect.forEach(updating, Fiber.join);
      expect(host.record(id)).toMatchObject({ name: "Budget", path: "b.calc" });
    }).pipe(Effect.scoped),
  );

  it.live("stay as they are when a move names the path the document has", () =>
    Effect.gen(function* () {
      const { create, update } = yield* serve(yield* directory);
      const { id } = yield* create("a.calc");

      expect(yield* update(id, { path: "./a.calc" })).toMatchObject({
        name: "a.calc",
        path: "a.calc",
      });
    }).pipe(Effect.scoped),
  );
});

/** The documents a new client sees in the catalog, and its project. */
const listed = Effect.fnUntraced(function* (host: Host.Interface) {
  const entries = yield* Effect.flatMap(host.events({}), (stream) =>
    Stream.runCollect(Stream.takeUntil(stream, ({ event }) => event === "ready")),
  );
  const of = (kind: string) => entries.filter(({ event }) => event === kind);

  return {
    notebooks: of("notebook").map(body<Protocol.NotebookRecord>),
    projects: of("project").map(body<Protocol.Project>),
  };
});

group("serving a directory", () => {
  it.live("lists what it can read beside a directory it may not open", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const closed = NodePath.join(root, "closed");

      yield* Effect.promise(() =>
        NodeFs.writeFile(NodePath.join(root, "a.calc"), textOf("a")),
      );
      yield* Effect.promise(() => NodeFs.mkdir(closed));
      yield* Effect.acquireRelease(
        Effect.promise(() => NodeFs.chmod(closed, 0)),
        () => Effect.promise(() => NodeFs.chmod(closed, 0o700)),
      );
      const { host } = yield* serve(root);
      const { notebooks, projects } = yield* listed(host);

      expect(notebooks.map(({ path }) => path)).toEqual(["a.calc"]);
      expect(projects).toMatchObject([
        { status: "partial", message: expect.stringContaining("closed: ") },
      ]);
    }).pipe(Effect.scoped),
  );

  it.live("keeps a file's permissions through a save", () =>
    Effect.gen(function* () {
      const root = yield* directory;
      const file = NodePath.join(root, "a.calc");

      yield* Effect.promise(() => NodeFs.writeFile(file, textOf("a")));
      yield* Effect.promise(() => NodeFs.chmod(file, 0o755));
      const { host, text } = yield* serve(root);
      const { notebooks } = yield* listed(host);
      const id = notebooks[0]?.id ?? "";
      const order = (yield* (yield* host.notebook(id)).document).cells.keys().toArray();

      yield* host.edit({
        key: null,
        notebookId: id,
        body: {
          changes: [
            {
              kind: "replace_cell",
              base_etag: "*",
              cell: { id: cellId(order[0] ?? ""), name: "a", code: "b" },
            },
          ],
        },
      });
      yield* host.save({ key: null, notebookId: id, body: {} });

      expect(yield* text("a.calc")).toBe(textOf("b"));
      const { mode } = yield* Effect.promise(() => NodeFs.stat(file));
      expect(mode & 0o777).toBe(0o755);
    }).pipe(Effect.scoped),
  );
});

const Step = Schema.Struct({
  act: Schema.Literals([
    "create",
    "save",
    "overwrite",
    "move",
    "delete",
    "they remove",
    "they replace",
    "they edit",
  ]),
  document: Schema.Literals(["older", "newer"]),
  path: Schema.Literals(["a", "b"]),
});

group("random changes to two documents and their files", () => {
  it.live.prop(
    "leave each path to whoever the model says wrote it",
    { steps: Arbitrary.array(Arbitrary.schema(Step), { maxLength: 12 }) },
    ({ steps }) =>
      Effect.gen(function* () {
        vi.resetModules();
        const model = yield* Effect.promise(() => import("../specs/FileStore.tla.ts"));
        const root = yield* directory;
        const served = yield* serve(root);
        const file = (path: string) => NodePath.join(root, `${path}.calc`);
        const ids = new Map<string, string>();
        const writers = Effect.forEach(["a", "b"] as const, (path) =>
          Effect.map(served.text(`${path}.calc`), (text) =>
            text === null
              ? null
              : (["older", "newer", "they"].find((name) => text === textOf(name)) ??
                text),
          ),
        );

        const begin = { act: "create", document: "older", path: "a" } as const;

        for (const { act, document, path: chosen } of [begin, ...steps]) {
          // Another program acts where a file is.
          const other = chosen === "a" ? "b" : "a";
          const path =
            act.startsWith("they") && model.observe()[chosen] === null ? other : chosen;
          const id = ids.get(document);

          if (act === "they remove" || act === "they replace" || act === "they edit") {
            const before = JSON.stringify(model.observe());
            (act === "they remove"
              ? model.theyRemove
              : act === "they edit"
                ? model.theyWrite
                : model.theyReplace)(path);

            // The model bounds how often another program acts.
            if (JSON.stringify(model.observe()) !== before) {
              yield* Effect.promise(async () => {
                if (act === "they remove") {
                  return NodeFs.rm(file(path));
                }
                if (act === "they edit") {
                  return NodeFs.writeFile(file(path), textOf("they"));
                }
                await NodeFs.writeFile(file("theirs"), textOf("they"));
                return NodeFs.rename(file("theirs"), file(path));
              });
            }
          } else if (act === "create" && document === "newer" && !ids.has("older")) {
            // The model names the first document the older one.
            continue;
          } else if (act === "create") {
            const created = yield* Effect.exit(
              id === undefined ? served.create("a.calc") : Effect.interrupt,
            );
            model.create(document);
            model.register(document);
            model.save(document, "none");

            if (Exit.isSuccess(created)) {
              ids.set(document, created.value.id);
              yield* served.write(created.value.id, document);
            }
          } else if (id !== undefined) {
            const changing: Effect.Effect<unknown, unknown> =
              act === "move"
                ? served.update(id, { path: `${path}.calc` })
                : act === "delete"
                  ? served.delete(id)
                  : served
                      .write(id, document)
                      .pipe(
                        Effect.catchTag("DecisionRequiredProblem", (refusal) =>
                          act === "overwrite"
                            ? served.write(id, document, overwriting(refusal))
                            : Effect.fail(refusal),
                        ),
                      );

            yield* Effect.exit(changing);

            if (act === "move") {
              model.move(document, path);
            } else if (act === "delete") {
              model.remove(document, "works");
              model.leave(document);
            } else {
              model.save(document, "none");

              // A person decides about the version they are asked about.
              if (act === "overwrite") {
                model.save(document, "overwrite");
              }
            }
          }
          const { a, b } = model.observe();

          expect(yield* writers).toEqual([a, b]);
        }

        return true;
      }).pipe(Effect.scoped),
    { timeout: 60_000, arbitrary: { runs: 60, seed: 7 } },
  );
});

const versions = ["created", "mine", "theirs", "later", "deleted"] as const;
const Change = Schema.Struct({
  // A person saves and decides more often than anything else happens.
  act: Schema.Literals([
    "save",
    "decide",
    "reload",
    "decide",
    "move",
    "delete",
    "they write",
    "they replace",
    "they copy",
    "they remove",
  ]),
  /** What another program writes. */
  text: Schema.Literals(["theirs", "later"]),
  /** Which of the decisions the person was offered they take, counted around. */
  pick: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 })),
});

group("random changes to the file of one document", () => {
  it.live.prop(
    "are asked about, overwritten and left alone as the model says",
    {
      steps: Arbitrary.array(Arbitrary.schema(Change), { minLength: 6, maxLength: 16 }),
    },
    ({ steps }) =>
      Effect.gen(function* () {
        vi.resetModules();
        const model = yield* Effect.promise(
          () => import("../specs/FileVersions.tla.ts"),
        );
        const root = yield* directory;
        const served = yield* serve(root);
        const { id } = yield* served.create("a.calc");
        const contents = {
          created: "new",
          mine: "mine",
          theirs: "theirs",
          later: "later",
        };
        const offered = new Map<(typeof versions)[number], { readonly file: string }>();
        const path = () => served.host.record(id)?.path ?? "a.calc";
        const file = () => NodePath.join(root, path());
        const version = Effect.gen(function* () {
          const text = (yield* served.text("a.calc")) ?? (yield* served.text("b.calc"));

          return text === null
            ? "deleted"
            : versions.find(
                (name) => name !== "deleted" && text === textOf(contents[name]),
              );
        });
        /** Notes the decision a refused save offered about the version it found. */
        const save = (decision?: { readonly file: string }) =>
          Effect.gen(function* () {
            const found = (yield* version) ?? "created";

            return yield* served.write(id, "mine", decision).pipe(
              Effect.as(true),
              Effect.catchTag("DecisionRequiredProblem", (refusal) =>
                Effect.sync(() => {
                  offered.set(found, overwriting(refusal));

                  return false;
                }),
              ),
            );
          });
        const replace = async (text: string) => {
          await NodeFs.writeFile(NodePath.join(root, "other"), text);
          await NodeFs.rename(NodePath.join(root, "other"), file());
        };

        for (const { act, text, pick } of steps) {
          const before = model.observe();

          if (act === "save" || act === "reload") {
            const saved = yield* save();
            model.save("none");

            if (act === "reload" && !saved && before.there !== "deleted") {
              yield* served.host.save({
                key: null,
                notebookId: id,
                body: { decisions: { file: "reload" } },
              });
              model.reload();
            }
          } else if (act === "decide") {
            const offer = [...offered][pick % Math.max(1, offered.size)];

            if (offer !== undefined) {
              yield* save(offer[1]);
              model.save(offer[0]);
            }
          } else if (act === "move") {
            yield* Effect.exit(
              served.update(id, { path: path() === "a.calc" ? "b.calc" : "a.calc" }),
            );
            model.move();
          } else if (act === "delete") {
            yield* Effect.exit(served.delete(id));
            model.remove();
          } else {
            if (act === "they copy") {
              model.theyCopy();
            } else if (act === "they remove") {
              model.theyRemove();
            } else {
              model.theyWrite(text, act === "they write" ? "the file" : "a new file");
            }
            // The model bounds how often another program acts.
            if (model.observe().changes !== before.changes) {
              const held = yield* served.text(path());

              yield* Effect.promise(() =>
                act === "they remove"
                  ? NodeFs.rm(file())
                  : act === "they write"
                    ? NodeFs.writeFile(file(), textOf(text))
                    : replace(act === "they copy" ? (held ?? "") : textOf(text)),
              );
            }
          }
          const { there: expected, stage } = model.observe();

          expect(yield* version).toBe(expected);
          expect(served.host.record(id) === undefined).toBe(stage === "gone");

          if (stage === "gone") {
            break;
          }
        }

        return true;
      }).pipe(Effect.scoped),
    { timeout: 60_000, arbitrary: { runs: 150, seed: 7 } },
  );
});
