/** How {@link FileHost.examples} fills a directory: whole, once, and never over files. */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import * as FileHost from "../src/FileHost.ts";

let root: string;

beforeEach(async () => {
  root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-examples-"));
});

afterEach(() => NodeFs.rm(root, { recursive: true, force: true }));

const file = async (directory: string, name: string, content = name) => {
  await NodeFs.writeFile(NodePath.join(directory, name), content);
};

describe("examples", () => {
  it("writes them again after a call that stopped halfway", async () => {
    const directory = NodePath.join(root, "js");
    const stopped = FileHost.examples(directory, async (into) => {
      await file(into, "a.js");
      throw new Error("The disk is full");
    });
    await expect(stopped).rejects.toThrow("The disk is full");

    await FileHost.examples(directory, async (into) => {
      await file(into, "a.js");
      await file(into, "b.js");
    });
    expect((await NodeFs.readdir(directory)).toSorted()).toEqual(["a.js", "b.js"]);
    expect(await NodeFs.readdir(root)).toEqual(["js"]);
  });

  it("shows no file before all of them are written", async () => {
    const directory = NodePath.join(root, "js");
    let during: ReadonlyArray<string> = [];
    await FileHost.examples(directory, async (into) => {
      await file(into, "a.js");
      during = await NodeFs.readdir(directory);
      await file(into, "b.js");
    });
    expect(during).toEqual([]);
  });

  it("takes the files of one call when two run at once", async () => {
    const directory = NodePath.join(root, "js");
    const both = Promise.withResolvers<void>();
    let writing = 0;
    const call = (author: string) =>
      FileHost.examples(directory, async (into) => {
        await file(into, "a.js", author);
        writing += 1;
        if (writing === 2) {
          both.resolve();
        }
        await both.promise;
        await file(into, "b.js", author);
      });
    await Promise.all([call("first"), call("second")]);
    const read = (name: string) =>
      NodeFs.readFile(NodePath.join(directory, name), "utf8");
    expect(await read("a.js")).toBe(await read("b.js"));
    expect(await NodeFs.readdir(root)).toEqual(["js"]);
  });

  it("leaves a directory that holds files as it is", async () => {
    const directory = NodePath.join(root, "js");
    await NodeFs.mkdir(directory);
    await file(directory, "mine.js");
    await FileHost.examples(directory, (into) => file(into, "a.js"));
    expect(await NodeFs.readdir(directory)).toEqual(["mine.js"]);
  });
});
