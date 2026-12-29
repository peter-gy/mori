/**
 * The names saves give the files they keep beside a notebook, on every host that keeps
 * notebooks in files. Discovery passes over them, inside directories too, and creating or
 * moving a notebook to one fails, so every notebook a host accepts is one a fresh host
 * finds again.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { ComposeHost, Engines } from "@mori/compose";
import * as Host from "@mori/core/Host";
import * as Protocol from "@mori/core/Protocol";
import { implementation as Js } from "@mori/js/host";
import { implementation as Cpp } from "@mori/cpp/host";
import { implementation as Lua } from "@mori/lua/host";
import { implementation as Malloy } from "@mori/malloy/host";
import { implementation as Mojo } from "@mori/mojo/host";
import { implementation as R } from "@mori/r/host";
import { Workspace } from "@mori/sql/host";
import { Effect, Schema, Stream } from "effect";
import type { Scope } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

let base: string;
let root: string;

beforeEach(async () => {
  base = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-reserved-")),
  );
  root = NodePath.join(base, "project");
  await NodeFs.mkdir(root);
});

afterEach(async () => {
  await NodeFs.rm(base, { recursive: true, force: true });
});

interface Case {
  readonly name: string;
  readonly project: string;
  /** A notebook path the host serves. */
  readonly file: string;
  /** A notebook path with a random-looking part that the host serves, if it serves one. */
  readonly lookalike?: string;
  readonly make: () => Effect.Effect<Host.Interface, unknown, Scope.Scope>;
}

const cases: ReadonlyArray<Case> = [
  {
    name: "JavaScript",
    project: "js",
    file: "book.js",
    lookalike: "study.0123456789abcdef.tmp",
    make: () => Host.build(Js.host({ root })),
  },
  {
    name: "C++",
    project: "cpp",
    file: "book.cpp",
    lookalike: "study.0123456789abcdef.tmp",
    make: () => Host.build(Cpp.host({ root })),
  },
  {
    name: "Mojo",
    project: "mojo",
    file: "book.mojo",
    lookalike: "study.0123456789abcdef.tmp",
    make: () => Host.build(Mojo.host({ root })),
  },
  {
    name: "Lua",
    project: "lua",
    file: "book.lua",
    lookalike: "study.0123456789abcdef.tmp",
    make: () => Host.build(Lua.host({ root })),
  },
  {
    name: "Malloy",
    project: "malloy",
    file: "book.malloynb",
    make: () => Host.build(Malloy.host({ root })),
  },
  {
    name: "R",
    project: "r",
    file: "book.R",
    lookalike: "study.0123456789abcdef.tmp",
    make: () => Host.build(R.host({ root })),
  },
  {
    name: "SQL",
    project: "sql",
    file: "book.sql",
    lookalike: "study.0123456789abcdef.tmp",
    make: () =>
      Workspace.make({ directory: root }).pipe(
        Effect.map((made) => ("host" in made ? made.host : made)),
      ),
  },
  {
    name: "composite",
    project: "compose",
    file: "book.mori",
    lookalike: "study.0123456789abcdef.tmp",
    make: () =>
      ComposeHost.make({
        root,
        engines: [Engines.js],
        state: NodePath.join(base, "state"),
      }),
  },
];

const NotebookMessage = Schema.Struct({ notebook: Protocol.Schemas.Notebook });
const reservedDirectory = "archive.0123456789abcdef.conflict";

/** Runs `work` against a host that discovers the project root afresh. */
const withHost = <A>(
  test: Case,
  work: (host: Host.Interface) => Effect.Effect<A, unknown, Scope.Scope>,
) => Effect.runPromise(Effect.scoped(Effect.flatMap(test.make(), work)));

/** The paths of the notebooks a fresh host lists in its file project. */
const listed = (test: Case) =>
  withHost(test, (host) =>
    Effect.gen(function* () {
      const events = yield* host.events({ kinds: "notebook" });
      const records = yield* events.pipe(
        Stream.takeWhile((event) => event.event !== "ready"),
        Stream.map(
          (event) => Schema.decodeUnknownSync(NotebookMessage)(event.data).notebook,
        ),
        Stream.runCollect,
      );

      return records
        .filter((record) => record.project_id === test.project)
        .map((record) => record.path ?? "")
        .toSorted((a, b) => a.localeCompare(b));
    }),
  );

const create = (host: Host.Interface, test: Case, path: string) =>
  host.create({
    key: null,
    body: { project_id: Protocol.Schemas.ProjectId.make(test.project), path },
  });

/** The tag of the problem an operation failed with, or `ok`. */
const outcome = <A, E extends { readonly _tag: string }>(effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.match({ onFailure: (error) => error._tag, onSuccess: () => "ok" }),
  );

describe.each(cases)("the $name host", (test) => {
  it("refuses to create or move a notebook at a reserved name", async () => {
    await NodeFs.mkdir(NodePath.join(root, reservedDirectory));
    const inside = NodePath.join(reservedDirectory, test.file);

    const results = await withHost(test, (host) =>
      Effect.gen(function* () {
        const created = yield* create(host, test, test.file);

        return {
          create: yield* outcome(create(host, test, inside)),
          move: yield* outcome(
            host.update({ key: null, notebookId: created.id, body: { path: inside } }),
          ),
        };
      }),
    );

    expect(results).toEqual({
      create: "InvalidRequestProblem",
      move: "InvalidRequestProblem",
    });
    expect(await NodeFs.readdir(NodePath.join(root, reservedDirectory))).toEqual([]);
    expect(await listed(test)).toEqual([test.file]);
  });

  it("lists none of the files saves keep beside a notebook, inside directories too", async () => {
    await withHost(test, (host) => create(host, test, test.file));
    const notebook = NodePath.join(root, test.file);
    await NodeFs.mkdir(NodePath.join(root, reservedDirectory));

    for (const name of [
      `${test.file}.0123456789abcdef.conflict`,
      `.${test.file}.0123456789abcdef.tmp`,
      NodePath.join(reservedDirectory, test.file),
    ]) {
      await NodeFs.copyFile(notebook, NodePath.join(root, name));
    }

    expect(await listed(test)).toEqual([test.file]);
  });

  it.runIf(test.lookalike !== undefined)(
    "finds a notebook it created whose name only resembles a reserved one",
    async () => {
      const lookalike = test.lookalike ?? "";

      await withHost(test, (host) => create(host, test, lookalike));

      expect(await listed(test)).toEqual([lookalike]);
    },
  );
});
