/**
 * A host stopped in the middle of a save, as when its process dies, and the next host
 * that serves the same directory. A barrier freezes the save after its first change to
 * the names in the notebook's directory. The save stays frozen while the next host
 * reads the directory, and the test unwinds it afterwards so its open files close.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as Files from "@mori/core/Files";
import * as Protocol from "@mori/core/Protocol";
import { Effect, Schema, Stream } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type * as Names from "../../@mori-core/src/internal/names.ts";
import { JsHost } from "../src/index.ts";
import { notebookFile, until } from "./host.ts";

const barrier = vi.hoisted(() => {
  const state = {
    armed: false,
    frozen: false,
    /** Fails the frozen save, as the process ending would end it. */
    unwind: () => {},
  };
  const stop = async () => {
    if (state.armed) {
      state.armed = false;
      state.frozen = true;
      await new Promise<never>((_, reject) => {
        state.unwind = () => reject(new Error("The host stopped"));
      });
    }
  };
  return { state, stop };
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
  barrier.state.armed = false;
  barrier.state.frozen = false;
});

afterEach(async () => {
  await NodeFs.rm(root, { recursive: true, force: true });
});

const NotebookMessage = Schema.Struct({ notebook: Protocol.Schemas.Notebook });

/** The paths of the notebooks a fresh host lists for `root`. */
const listed = (directory: string) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const host = yield* JsHost.make({ root: directory });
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
  barrier.state.armed = true;
  const saving = Files.save(
    root,
    "book.js",
    notebookFile({ a: "const a = 2;" }),
    base,
    undefined,
  ).catch(() => undefined);
  await until(async () => barrier.state.frozen);

  try {
    expect(await listed(root)).toEqual(["book.js"]);
  } finally {
    barrier.state.unwind();
    await saving;
  }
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
