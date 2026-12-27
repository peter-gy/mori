import * as NodeChildProcess from "node:child_process";
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Spool from "../src/Spool.ts";
import { open } from "./host.ts";

const temporary = Effect.promise(() =>
  NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-spool-")),
);

/** A value as an engine answers a read, from its JSON. */
const value = (json: string): Spool.Kept => ({
  encoding: "json",
  chunks: [Buffer.from(json)],
  capturedAt: new Date().toISOString(),
});

/** A spool in a fresh directory, and where it installs a blob. */
const setup = (options: Omit<Spool.Options, "directory"> = {}) =>
  Effect.gen(function* () {
    const directory = yield* temporary;
    const spool = yield* Spool.make({ ...options, directory });
    const fileOf = ({ digest }: Spool.Blob) =>
      NodePath.join(directory, "sha256", digest.slice(0, 2), digest + ".json");
    const incoming = Effect.promise(() =>
      NodeFs.readdir(NodePath.join(directory, "incoming")),
    );

    return { directory, spool, fileOf, incoming };
  });

describe("the spool", () => {
  it.effect("keeps a value and loads it only where it is staged", () =>
    Effect.gen(function* () {
      const { spool } = yield* setup();
      const blob = yield* spool.keep("revision:x", "x", value("500"));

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
    "drops a blob whose bytes no longer match, and installs a sound copy of the same value",
    () =>
      Effect.gen(function* () {
        const { spool, fileOf } = yield* setup();
        const blob = yield* spool.keep("revision:x", "x", value("500"));

        yield* Effect.promise(() => NodeFs.writeFile(fileOf(blob), "501"));
        yield* spool.stage("n2", [blob.digest]);
        expect(
          (yield* Effect.flip(
            spool.engine.load({ notebookId: "n2", handle: blob.handle }),
          )).message,
        ).toContain("do not match its digest");
        expect(spool.blob(blob.digest)).toBeUndefined();

        yield* spool.keep("revision:x", "x", value("500"));
        expect(yield* Effect.promise(() => NodeFs.readFile(fileOf(blob), "utf8"))).toBe(
          "500",
        );
        expect(
          yield* spool.engine.load({ notebookId: "n2", handle: blob.handle }),
        ).toBe("500");
      }),
  );

  it.effect(
    "replaces a damaged installed copy when it keeps the same bytes again",
    () =>
      Effect.gen(function* () {
        const { spool, fileOf } = yield* setup();
        const blob = yield* spool.keep("revision:x", "x", value("500"));

        yield* Effect.promise(() => NodeFs.writeFile(fileOf(blob), "501"));
        yield* spool.keep("revision:y", "y", value("500"));
        expect(yield* Effect.promise(() => NodeFs.readFile(fileOf(blob), "utf8"))).toBe(
          "500",
        );
        expect(spool.resident()).toBe(3);
      }),
  );

  it.effect(
    "removes a blob with its last pin and refuses a value its budget has no room for",
    () =>
      Effect.gen(function* () {
        const { spool, fileOf } = yield* setup({ budget: 10 });
        const first = yield* spool.keep("revision:a", "a", value("12345"));

        // Core forgot the execution that bound the first value, so nothing can read it.
        yield* spool.release("revision:a");
        expect(spool.blob(first.digest)).toBeUndefined();
        expect(
          yield* Effect.promise(() =>
            NodeFs.access(fileOf(first)).then(
              () => true,
              () => false,
            ),
          ),
        ).toBe(false);

        yield* spool.keep("revision:b", "b", value("678901"));
        expect(spool.resident()).toBe(6);
        expect(
          (yield* Effect.flip(spool.keep("revision:c", "c", value("1234567")))).message,
        ).toContain("10-byte budget");
      }),
  );

  it.effect("refuses what no engine may hand over, and writes none of it", () =>
    Effect.gen(function* () {
      const { spool, incoming } = yield* setup({ limit: 4 });
      const refusal = (json: string) =>
        Effect.map(
          Effect.flip(spool.keep("revision:x", "x", value(json))),
          ({ message }) => message,
        );

      expect(yield* refusal("12345")).toContain("over the 4-byte transfer limit");
      expect(yield* refusal("NaN")).toContain("not transferable JSON");
      expect(yield* incoming).toEqual([]);
      expect(spool.resident()).toBe(0);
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

describe("a value that a program out of the process writes", () => {
  it.effect("has room reserved for it, which goes with what the program left", () =>
    Effect.gen(function* () {
      const { spool, incoming } = yield* setup({ budget: 10, limit: 4 });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* spool.files.export;

          expect(file.room).toBe(4);
          expect(file.full("x")).toBe("x is over the 4-byte transfer limit");
          expect(spool.resident()).toBe(4);
          yield* spool.keep("revision:a", "a", value("1234"));
          expect(
            (yield* Effect.flip(spool.keep("revision:b", "b", value("567")))).message,
          ).toContain("10-byte budget");

          yield* Effect.promise(() => NodeFs.writeFile(file.path, "500"));
          expect(Buffer.concat((yield* file.receive).chunks).toString()).toBe("500");
        }),
      );

      expect(yield* incoming).toEqual([]);
      expect(spool.resident()).toBe(4);
    }),
  );

  it.effect("is read only from the file it was given, up to its room", () =>
    Effect.gen(function* () {
      const { directory, spool } = yield* setup({ budget: 10, limit: 4 });
      const refusal = (change: (path: string) => Promise<void>) =>
        Effect.gen(function* () {
          const file = yield* spool.files.export;

          yield* Effect.promise(() => change(file.path));

          return (yield* Effect.flip(file.receive)).message;
        }).pipe(Effect.scoped);

      expect(yield* refusal((path) => NodeFs.writeFile(path, '"abc"'))).toContain(
        "holds 5 bytes",
      );
      expect(
        yield* refusal(async (path) => {
          const elsewhere = NodePath.join(directory, "elsewhere.json");

          await NodeFs.writeFile(elsewhere, "500");
          await NodeFs.rm(path);
          await NodeFs.symlink(elsewhere, path);
        }),
      ).toContain("unreadable");
      expect(
        yield* refusal(async (path) => {
          await NodeFs.rm(path);
          NodeChildProcess.execFileSync("mkfifo", [path]);
        }),
      ).toContain("not a regular file");
    }),
  );
});
