import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import type * as Guide from "@mori/protocol/Guide";
import { Effect, Logger } from "effect";
import * as Host from "../src/Host.ts";
import type * as Records from "../src/Records.ts";
import { project, watch } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

const declared: Guide.Guide = {
  id: "example",
  layer: "host",
  languages: null,
  source: "@example/host",
  title: "Example notebooks",
  body: "Read the catalog first.",
};

const guideOf = (entry: Records.Entry | undefined) => entry?.data["mori.guide"];

const logged: Array<string> = [];

describe("guides on the catalog stream", () => {
  it.live(
    "publishes the host's guides and the project's AGENTS.md, and follows the file",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() =>
          NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-guides-")),
        );
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => NodeFs.rm(root, { recursive: true, force: true })),
        );
        const agents = NodePath.join(root, "AGENTS.md");
        yield* Effect.promise(() => NodeFs.writeFile(agents, "Keep costs in euros.\n"));

        const host = yield* Host.make({ guides: [declared] });
        yield* host.addProject(
          { ...project, root },
          { backend: MockBackend.make().backend },
        );
        const stream = yield* watch(yield* host.events({}));
        const snapshot = yield* stream.ready;
        const guides = snapshot
          .filter((entry) => entry.event === "mori.guide")
          .map(guideOf);
        expect(guides).toEqual([
          declared,
          {
            id: "project:p1",
            layer: "project",
            project_id: "p1",
            source: "AGENTS.md",
            title: "Project Scratch",
            body: "Keep costs in euros.",
          },
        ]);

        yield* Effect.promise(() =>
          NodeFs.writeFile(agents, "Keep costs in francs, please.\n"),
        );
        const changed = yield* stream.until((entry) => entry.event === "mori.guide");
        expect(guideOf(changed.at(-1))).toMatchObject({
          id: "project:p1",
          body: "Keep costs in francs, please.",
        });

        yield* Effect.promise(() => NodeFs.rm(agents));
        const removed = yield* stream.until(
          (entry) => entry.event === "mori.guide.removed",
        );
        expect(removed.at(-1)?.data).toMatchObject({ id: "project:p1" });
      }).pipe(Effect.scoped),
  );

  it.live("keeps the last guide while the file cannot be read, and logs it once", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.promise(() =>
          NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-guides-")),
        ),
        (path) =>
          Effect.promise(() => NodeFs.rm(path, { recursive: true, force: true })),
      );
      const agents = NodePath.join(root, "AGENTS.md");
      const place = (make: (path: string) => Promise<void>) =>
        Effect.promise(async () => {
          const beside = NodePath.join(root, "next");
          await make(beside);
          await NodeFs.rename(beside, agents);
        });
      yield* place((path) => NodeFs.writeFile(path, "First."));

      const host = yield* Host.make();
      yield* host.addProject(
        { ...project, root },
        { backend: MockBackend.make().backend },
      );
      const stream = yield* watch(yield* host.events({ kinds: "mori.guide" }));
      yield* stream.ready;

      // A link to itself is there and can never be opened.
      yield* place((path) => NodeFs.symlink("AGENTS.md", path));
      yield* Effect.sleep("2500 millis");
      expect(yield* stream.drain).toEqual([]);
      expect(logged).toEqual([`The host could not read ${agents}`]);

      yield* place((path) => NodeFs.writeFile(path, "Second."));
      const [changed] = yield* stream.until(() => true);
      expect(guideOf(changed)).toMatchObject({ body: "Second." });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Logger.layer([
          Logger.make(({ message }) => {
            logged.push(String(Array.isArray(message) ? message[0] : message));
          }),
        ]),
      ),
    ),
  );
});
