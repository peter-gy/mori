import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import * as Spool from "../src/Spool.ts";
import { open } from "./host.ts";

const Receipt = Schema.fromJsonString(
  Schema.Struct({ file: Schema.String, sha256: Schema.String }),
);

const temporary = Effect.promise(() =>
  NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-spool-")),
);

/** A spool in a fresh directory, and the path of a receipt's temporary file. */
const setup = (options: Omit<Spool.Options, "directory"> = {}) =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    const spool = yield* Spool.make({ ...options, directory });
    const fileOf = (media: { readonly data: string }) =>
      NodePath.join(
        directory,
        "incoming",
        Schema.decodeUnknownSync(Receipt)(media.data).file,
      );

    return { directory, spool, fileOf };
  });

describe("the spool", () => {
  it.effect("adopts a capture and loads it only where it is staged", () =>
    Effect.gen(function* () {
      const { spool } = yield* setup();
      const media = yield* spool.engine.capture({
        notebookId: "n1",
        name: "x",
        json: "500",
      });
      const blob = yield* spool.adopt("n1", "x", media, "revision:x");

      expect(blob.handle).toBe(`sha256-${blob.digest}.json`);
      expect(
        (yield* Effect.flip(
          spool.engine.load({ notebookId: "n2", handle: blob.handle }),
        )).message,
      ).toContain("not staged");

      yield* spool.stage("n2", [blob.digest]);
      expect(yield* spool.engine.load({ notebookId: "n2", handle: blob.handle })).toBe(
        "500",
      );
      expect(
        (yield* Effect.flip(
          spool.engine.load({ notebookId: "n2", handle: "sha256-zz.json" }),
        )).message,
      ).toContain("not a blob handle");
    }),
  );

  it.effect(
    "refuses a receipt whose bytes were replaced by others of the same length",
    () =>
      Effect.gen(function* () {
        const { spool, fileOf } = yield* setup();
        const media = yield* spool.engine.capture({
          notebookId: "n1",
          name: "x",
          json: "500",
        });

        yield* Effect.promise(() => NodeFs.writeFile(fileOf(media), "501"));
        expect(
          (yield* Effect.flip(spool.adopt("n1", "x", media, "revision:x"))).message,
        ).toContain("differ from its receipt");
      }),
  );

  it.effect("refuses a symbolic link in place of a captured file", () =>
    Effect.gen(function* () {
      const { directory, spool, fileOf } = yield* setup();
      const media = yield* spool.engine.capture({
        notebookId: "n1",
        name: "x",
        json: "500",
      });
      const elsewhere = NodePath.join(directory, "elsewhere.json");

      yield* Effect.promise(async () => {
        await NodeFs.writeFile(elsewhere, "500");
        await NodeFs.rm(fileOf(media));
        await NodeFs.symlink(elsewhere, fileOf(media));
      });
      expect(
        (yield* Effect.flip(spool.adopt("n1", "x", media, "revision:x"))).message,
      ).toContain("unreadable");
    }),
  );

  it.effect("refuses a named pipe in place of a captured file", () =>
    Effect.gen(function* () {
      const { spool, fileOf } = yield* setup();
      const media = yield* spool.engine.capture({
        notebookId: "n1",
        name: "x",
        json: "500",
      });

      yield* Effect.promise(async () => {
        await NodeFs.rm(fileOf(media));
        NodeChildProcess.execFileSync("mkfifo", [fileOf(media)]);
      });
      expect(
        (yield* Effect.flip(spool.adopt("n1", "x", media, "revision:x"))).message,
      ).toContain("not a regular file");
    }),
  );

  it.effect("adopts each receipt once", () =>
    Effect.gen(function* () {
      const { spool } = yield* setup();
      const media = yield* spool.engine.capture({
        notebookId: "n1",
        name: "x",
        json: "500",
      });

      yield* spool.adopt("n1", "x", media, "revision:x");
      expect(
        (yield* Effect.flip(spool.adopt("n1", "x", media, "revision:x"))).message,
      ).toContain("did not write");
      expect(
        (yield* Effect.flip(spool.adopt("n2", "x", media, "revision:x"))).message,
      ).toContain("did not write");
    }),
  );

  it.effect(
    "drops a blob whose bytes no longer match, and installs a sound copy on the next capture",
    () =>
      Effect.gen(function* () {
        const { directory, spool } = yield* setup();
        const capture = () =>
          Effect.flatMap(
            spool.engine.capture({ notebookId: "n1", name: "x", json: "500" }),
            (media) => spool.adopt("n1", "x", media, "revision:x"),
          );
        const blob = yield* capture();
        const file = NodePath.join(
          directory,
          "sha256",
          blob.digest.slice(0, 2),
          blob.digest + ".json",
        );

        yield* Effect.promise(() => NodeFs.writeFile(file, "501"));
        yield* spool.stage("n2", [blob.digest]);
        expect(
          (yield* Effect.flip(
            spool.engine.load({ notebookId: "n2", handle: blob.handle }),
          )).message,
        ).toContain("do not match its digest");
        expect(spool.blob(blob.digest)).toBeUndefined();

        yield* capture();
        expect(yield* Effect.promise(() => NodeFs.readFile(file, "utf8"))).toBe("500");
        expect(
          yield* spool.engine.load({ notebookId: "n2", handle: blob.handle }),
        ).toBe("500");
      }),
  );

  it.effect(
    "replaces a damaged installed copy when the same bytes are captured again",
    () =>
      Effect.gen(function* () {
        const { directory, spool } = yield* setup();
        const capture = () =>
          Effect.flatMap(
            spool.engine.capture({ notebookId: "n1", name: "x", json: "500" }),
            (media) => spool.adopt("n1", "x", media, "revision:x"),
          );
        const blob = yield* capture();
        const file = NodePath.join(
          directory,
          "sha256",
          blob.digest.slice(0, 2),
          blob.digest + ".json",
        );

        yield* Effect.promise(() => NodeFs.writeFile(file, "501"));
        yield* capture();
        expect(yield* Effect.promise(() => NodeFs.readFile(file, "utf8"))).toBe("500");
      }),
  );

  it.effect("leaves no blob behind an export its attempt never adopted", () =>
    Effect.gen(function* () {
      const { directory, spool } = yield* setup();
      const media = yield* spool.engine.capture({
        notebookId: "n1",
        name: "x",
        json: "500",
      });

      yield* spool.settle("n1");
      expect(
        yield* Effect.promise(() =>
          NodeFs.readdir(NodePath.join(directory, "incoming")),
        ),
      ).toEqual([]);
      expect(spool.resident()).toBe(0);
      expect(
        (yield* Effect.flip(spool.adopt("n1", "x", media, "revision:x"))).message,
      ).toContain("did not write");
    }),
  );

  it.effect(
    "removes a blob with its last pin and refuses a capture its budget has no room for",
    () =>
      Effect.gen(function* () {
        const { directory, spool } = yield* setup({ budget: 10 });
        const first = yield* spool.adopt(
          "n1",
          "a",
          yield* spool.engine.capture({ notebookId: "n1", name: "a", json: "12345" }),
          "revision:a",
        );
        const installed = NodePath.join(
          directory,
          "sha256",
          first.digest.slice(0, 2),
          first.digest + ".json",
        );

        // Core forgot the execution that bound the first value, so nothing can read it.
        yield* spool.release("revision:a");
        expect(spool.blob(first.digest)).toBeUndefined();
        expect(
          yield* Effect.promise(() =>
            NodeFs.access(installed).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);

        yield* spool.adopt(
          "n1",
          "b",
          yield* spool.engine.capture({ notebookId: "n1", name: "b", json: "678901" }),
          "revision:b",
        );
        expect(spool.resident()).toBe(6);
        expect(
          (yield* Effect.flip(
            spool.engine.capture({ notebookId: "n1", name: "c", json: "1234567" }),
          )).message,
        ).toContain("10-byte budget");
      }),
  );

  it.effect("removes the directory of a child out of the process with the child", () =>
    Effect.gen(function* () {
      const { spool, directory } = yield* setup({ budget: 10, limit: 4 });
      const entries = () => NodeFs.readdir(NodePath.join(directory, "incoming"));

      yield* Effect.scoped(
        Effect.gen(function* () {
          const own = yield* spool.files.incoming("py");

          yield* spool.stage("py", [], 1);
          yield* Effect.promise(() =>
            NodeFs.writeFile(NodePath.join(own, "left.part"), "1"),
          );
          expect(yield* Effect.promise(entries)).toHaveLength(1);
        }),
      );

      expect(yield* Effect.promise(entries)).toEqual([]);
      expect(spool.resident()).toBe(0);
    }),
  );

  it.effect(
    "reserves room for the exports of a child out of the process before they write",
    () =>
      Effect.gen(function* () {
        const { spool } = yield* setup({ budget: 10, limit: 4 });
        const own = yield* spool.files.incoming("py");
        /** Writes `json` as an export of the child would, answering its receipt. */
        const written = (name: string, json: string) =>
          Effect.promise(async () => {
            const file = NodeCrypto.randomBytes(16).toString("hex") + ".part";

            await NodeFs.writeFile(NodePath.join(own, file), json);

            return {
              mimetype: "application/json" as const,
              data: JSON.stringify({
                mori: "receipt",
                version: 1,
                name,
                encoding: "json",
                file,
                bytes: Buffer.byteLength(json),
                sha256: NodeCrypto.createHash("sha256").update(json).digest("hex"),
              }),
            };
          });

        yield* spool.stage("py", [], 2);
        expect(
          JSON.parse(
            yield* Effect.promise(() =>
              NodeFs.readFile(NodePath.join(own, "room.json"), "utf8"),
            ),
          ),
        ).toEqual({ bytes: 8, budget: 10 });
        expect(spool.resident()).toBe(8);
        expect(
          (yield* Effect.flip(
            spool.engine.capture({ notebookId: "n1", name: "c", json: "123" }),
          )).message,
        ).toContain("10-byte budget");

        yield* spool.adopt("py", "a", yield* written("a", "1234"), "revision:a");
        expect(spool.resident()).toBe(8);
        expect(
          (yield* Effect.flip(
            spool.adopt("py", "b", yield* written("b", '"abc"'), "revision:b"),
          )).message,
        ).toContain("more than the 4 the spool's 10-byte budget reserved");

        yield* spool.settle("py");
        expect(spool.resident()).toBe(4);
        expect(yield* Effect.promise(() => NodeFs.readdir(own))).toEqual([]);
      }),
  );

  it.effect("refuses a value over the transfer limit before writing it", () =>
    Effect.gen(function* () {
      const { directory, spool } = yield* setup({ limit: 4 });

      expect(
        (yield* Effect.flip(
          spool.engine.capture({ notebookId: "n1", name: "x", json: "12345" }),
        )).message,
      ).toContain("over the 4-byte transfer limit");
      expect(
        yield* Effect.promise(() =>
          NodeFs.readdir(NodePath.join(directory, "incoming")),
        ),
      ).toEqual([]);
    }),
  );

  it("keeps a separate spool for each composite host process", async () => {
    const state = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-state-"));
    const first = await open({}, { state });
    const second = await open({}, { state });

    try {
      expect((await NodeFs.readdir(state)).length).toBe(2);
      await first.close();
      expect((await NodeFs.readdir(state)).length).toBe(1);
    } finally {
      await second.close();
      await NodeFs.rm(state, { recursive: true, force: true });
    }
  }, 60_000);
});
