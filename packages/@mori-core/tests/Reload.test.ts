/**
 * Reloading a notebook file another program changed while a client goes on editing. The
 * store takes the file's text as what the next save builds on only when the notebook
 * took it too, so their version is never overwritten without another decision.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";
import * as CellFile from "../src/CellFile.ts";
import * as Files from "../src/Files.ts";
import * as FileStore from "../src/FileStore.ts";
import * as Host from "../src/Host.ts";
import { Schemas } from "../src/Protocol.ts";
import { cell, project, projectId, setup } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const n1 = Schemas.NotebookId.make("n1");
const format = CellFile.make("#");
const textOf = (code: string) =>
  format.encode({ cells: [{ ...cell("a", code), name: "a" }], appConfig: {} });

/** A notebook file another program changed, whose next save waits once the store read it. */
const changed = Effect.gen(function* () {
  const root = yield* Effect.acquireRelease(
    Effect.promise(async () =>
      NodeFs.realpath(
        await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-reload-")),
      ),
    ),
    (directory) =>
      Effect.promise(() => NodeFs.rm(directory, { recursive: true, force: true })),
  );
  const file = NodePath.join(root, "a.py");
  const text = Effect.promise(() => NodeFs.readFile(file, "utf8"));
  const host = yield* Host.make();
  const store = yield* FileStore.make({ host, root, format, cells: [] });
  const read = yield* Deferred.make<void>();
  const answer = yield* Deferred.make<void>();
  const { backend } = MockBackend.make({
    save: (document, decisions) =>
      store
        .save(n1)(document, decisions)
        .pipe(
          Effect.tap(() => Deferred.succeed(read, undefined)),
          Effect.tap(() => Deferred.await(answer)),
        ),
  });

  yield* Effect.promise(() => NodeFs.writeFile(file, textOf("original")));
  yield* host.addProject(
    { ...project, root },
    { backend, update: store.update, delete: store.delete },
  );
  const notebook = yield* host.registerNotebook({
    projectId,
    id: n1,
    name: "a.py",
    path: "a.py",
    saved: true,
    cells: format.decode(yield* text).cells,
    backend,
  });
  const found = yield* Effect.promise(() => Files.read(root, "a.py"));
  store.own(n1, { path: "a.py", ...found! });
  yield* Effect.promise(() => NodeFs.writeFile(file, textOf("theirs")));

  return { host, notebook, file, root, text, read, answer };
});

const save = (decision?: string) => ({
  key: null,
  notebookId: n1,
  body: decision === undefined ? {} : { decisions: { file: decision } },
});

it.live("fails a reload when the document changed meanwhile, and asks again", () =>
  Effect.gen(function* () {
    const { host, notebook, text, read, answer } = yield* changed;
    const saving = yield* Effect.forkChild(Effect.flip(host.save(save("reload"))));

    yield* Deferred.await(read);
    yield* notebook.edit([{ kind: "create_cell", cell: cell("b", "ours") }], null);
    yield* Deferred.succeed(answer, undefined);

    const current = yield* notebook.document;
    expect(yield* Fiber.join(saving)).toMatchObject({
      _tag: "PreconditionFailedProblem",
      document: { etag: current.etag, order: ["a", "b"] },
    });
    expect((yield* Effect.flip(host.save(save())))._tag).toBe(
      "DecisionRequiredProblem",
    );
    expect(yield* text).toBe(textOf("theirs"));

    const reloaded = yield* host.save(save("reload"));
    expect(reloaded.document.saved_etag).toBe(reloaded.document.etag);
    expect(reloaded.document.order).toEqual(["a"]);
    expect((yield* notebook.document).cells.get(cell("a", "").id)?.code).toBe("theirs");
  }).pipe(Effect.scoped),
);

it.live("saves over what it reloaded, wherever the file moved meanwhile", () =>
  Effect.gen(function* () {
    const { host, notebook, root, read, answer } = yield* changed;
    const saving = yield* Effect.forkChild(host.save(save("reload")));

    yield* Deferred.await(read);
    yield* host.update({ key: null, notebookId: n1, body: { path: "b.py" } });
    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(saving);
    yield* notebook.edit(
      [{ kind: "replace_cell", base_etag: "*", cell: cell("a", "ours") }],
      null,
    );
    yield* host.save(save());

    const moved = NodePath.join(root, "b.py");
    const { cells } = format.decode(
      yield* Effect.promise(() => NodeFs.readFile(moved, "utf8")),
    );
    expect(cells.map(({ code }) => code)).toEqual(["ours"]);
  }).pipe(Effect.scoped),
);

it.live("records what the store holds when two saves overlap", () =>
  Effect.gen(function* () {
    const wrote = yield* Deferred.make<void>();
    const answer = yield* Deferred.make<void>();
    const stored: Array<string> = [];
    const { host, notebook } = yield* setup({
      mock: {
        // The first save answers late, after its revision reached the store.
        save: (document) =>
          Effect.suspend(() => {
            stored.push(document.etag);

            return stored.length > 1
              ? Effect.void
              : Effect.andThen(
                  Deferred.succeed(wrote, undefined),
                  Deferred.await(answer),
                );
          }),
      },
    });
    const first = yield* Effect.forkChild(host.save(save()));

    yield* Deferred.await(wrote);
    yield* notebook.edit([{ kind: "create_cell", cell: cell("c", "newer") }], null);
    const second = yield* Effect.forkChild(host.save(save()));
    yield* Effect.sleep(20);
    yield* Deferred.succeed(answer, undefined);
    yield* Fiber.join(first);
    yield* Fiber.join(second);

    expect((yield* notebook.document).savedEtag).toBe(stored.at(-1));
    expect(stored).toHaveLength(2);
  }).pipe(Effect.scoped),
);
