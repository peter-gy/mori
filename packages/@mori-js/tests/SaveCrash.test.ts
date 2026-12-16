/**
 * A host stopped in the middle of a save, as when its process dies, and the next host
 * that serves the same directory. A barrier freezes the save after its first change to
 * the names in the notebook's directory. The save stays frozen while the next host
 * reads the directory, and the test fails it afterwards with the barrier's own error so
 * its open files close.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Files from "@mori/core/Files";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Schema, Stream } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type * as Names from "../../@mori-core/src/internal/names.ts";
import * as Host from "@mori/core/Host";
import { cellFile } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

/**
 * Freezes the save at its first change to the directory's names while armed. Each test
 * arms a fresh barrier, and releasing it fails the frozen save, or a save that reaches
 * the barrier later, with {@link Stopped}, as the process ending would end it.
 */
const barrier = vi.hoisted(() => {
  /** The error the barrier fails a frozen save with. */
  class Stopped extends Error {
    constructor() {
      super("The host stopped");
    }
  }
  const state = {
    armed: false,
    released: false,
    frozen: Promise.withResolvers<void>(),
    unwind: Promise.withResolvers<never>(),
  };
  const stop = async () => {
    if (!state.armed) {
      return;
    }
    state.armed = false;
    state.frozen.resolve();
    if (state.released) {
      throw new Stopped();
    }
    await state.unwind.promise;
  };
  return {
    Stopped,
    stop,
    /** Arms a barrier for the next change. */
    arm: () => {
      state.armed = true;
      state.released = false;
      state.frozen = Promise.withResolvers<void>();
      state.unwind = Promise.withResolvers<never>();
      return state.frozen.promise;
    },
    /** Disarms the barrier and fails the save it froze, now or when it arrives. */
    release: () => {
      state.armed = false;
      state.released = true;
      // A test that froze no save releases the barrier with nothing waiting on it.
      state.unwind.promise.catch(() => undefined);
      state.unwind.reject(new Stopped());
    },
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const rename = async (...args: Parameters<typeof actual.rename>) => {
    await actual.rename(...args);
    await barrier.stop();
  };

  return { ...actual, rename, default: { ...actual, rename } };
});

vi.mock("../../@mori-core/src/internal/names.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Names>();

  return {
    ...actual,
    exchange: async (a: string, b: string) => {
      await actual.exchange(a, b);
      await barrier.stop();
    },
  };
});

let root: string;

beforeEach(async () => {
  root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-js-crash-")),
  );
});

afterEach(async () => {
  barrier.release();
  await NodeFs.rm(root, { recursive: true, force: true });
});

const NotebookMessage = Schema.Struct({ notebook: Protocol.Schemas.Notebook });

/** The paths of the notebooks a fresh host lists for `root`. */
const listed = (directory: string) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* Host.build(implementation.host({ root: directory }));
        const events = yield* host.events({ kinds: "notebook" });
        const records = yield* events.pipe(
          Stream.takeWhile((event) => event.event !== "ready"),
          Stream.map(
            (event) => Schema.decodeUnknownSync(NotebookMessage)(event.data).notebook,
          ),
          Stream.runCollect,
        );

        return records
          .map((record) => record.path ?? "")
          .toSorted((a, b) => a.localeCompare(b));
      }),
    ),
  );

it("leaves the notebook at its path for the next host when a save stops after its first change", async () => {
  await NodeFs.writeFile(
    NodePath.join(root, "book.js"),
    notebookFile({ a: "const a = 1;" }),
  );
  const base = await Files.read(root, "book.js");

  if (base === null) {
    throw new Error("The notebook is missing");
  }
  const frozen = barrier.arm();
  const saving = Files.save(
    root,
    "book.js",
    notebookFile({ a: "const a = 2;" }),
    base,
    undefined,
  ).then(
    () => "saved" as const,
    (error: unknown) => error,
  );

  try {
    const reached = await Promise.race([frozen.then(() => "frozen" as const), saving]);
    expect(reached, "the save freezes at its first change").toBe("frozen");
    expect(await listed(root)).toEqual(["book.js"]);
  } finally {
    barrier.release();
  }
  // The save fails with the barrier's error and nothing else, and its files close
  // before the directory is removed.
  expect(await saving).toBeInstanceOf(barrier.Stopped);
});

it("lists none of the files a save leaves beside a notebook", async () => {
  const text = notebookFile({ a: "const a = 1;" });

  for (const name of [
    "book.js",
    "book.js.0123456789abcdef.conflict",
    ".book.js.0123456789abcdef.tmp",
  ]) {
    await NodeFs.writeFile(NodePath.join(root, name), text);
  }

  expect(await listed(root)).toEqual(["book.js"]);
});
