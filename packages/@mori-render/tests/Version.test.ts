/**
 * The fingerprint of the code that draws: it follows a package's files and those of the
 * workspace packages it depends on, and nothing that never draws.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import * as Version from "../src/internal/version.ts";

let root: string;

const write = async (path: string, text: string) => {
  const file = NodePath.join(root, path);
  await NodeFs.mkdir(NodePath.dirname(file), { recursive: true });
  await NodeFs.writeFile(file, text);
};

/** A renderer that depends on a design package, as `bun install` links them. */
beforeEach(async () => {
  root = await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-version-"));
  await write(
    "render/package.json",
    '{ "dependencies": { "@x/design": "workspace:*", "vega": "6.4.0" } }',
  );
  await write("render/src/Frame.ts", "frame");
  await write("render/README.md", "about");
  await write("render/tests/Frame.test.ts", "test");
  await write("design/package.json", "{}");
  await write("design/src/style.css", "a { color: red }");
  await NodeFs.mkdir(NodePath.join(root, "render/node_modules/@x"), {
    recursive: true,
  });
  await NodeFs.symlink(
    NodePath.join(root, "design"),
    NodePath.join(root, "render/node_modules/@x/design"),
  );
});

afterEach(() => NodeFs.rm(root, { recursive: true, force: true }));

const fingerprint = () =>
  Effect.runPromise(Version.fingerprint(NodePath.join(root, "render")));

describe("the renderer's fingerprint", () => {
  it.each([
    ["a source", "render/src/Frame.ts", "frame, moved"],
    ["a new file", "render/src/relation/New.ts", "new"],
    ["a style of a package it needs", "design/src/style.css", "a { color: blue }"],
    [
      "the version of a library",
      "render/package.json",
      '{ "dependencies": { "@x/design": "workspace:*", "vega": "6.5.0" } }',
    ],
  ])("changes with %s", async (_, path, text) => {
    const before = await fingerprint();
    await write(path, text);
    expect(await fingerprint()).not.toBe(before);
  });

  it("stays the same when only docs and tests change", async () => {
    const before = await fingerprint();
    await write("render/README.md", "more about");
    await write("render/tests/Frame.test.ts", "another test");
    expect(await fingerprint()).toBe(before);
  });
});
