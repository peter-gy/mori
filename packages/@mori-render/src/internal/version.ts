/**
 * Fingerprints the code a picture is drawn by, so a picture kept on disk is never
 * answered after the code that draws it changed.
 *
 * {@link sources} digests every file of this package and of the workspace packages it
 * depends on, so a new source or style counts without being listed. Their manifests name
 * exact versions of what they install, so an upgraded rasterizer changes the fingerprint
 * too.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs/promises";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import { Effect, Schema } from "effect";

/** Files by their path from the directory they were read in, with `/` between names. */
export type Files = ReadonlyMap<string, Uint8Array>;

/** Folders and files of a package that never draw. */
const idle = new Set([
  "node_modules",
  "tests",
  "specs",
  "README.md",
  // The protocol's extension specs and conformance tests.
  "extensions",
  "conformance",
]);

/** The names of the files under `directory`, without the entries in `skipped`. */
const list = async (
  directory: string,
  skipped: ReadonlySet<string> = new Set(),
): Promise<ReadonlyArray<string>> => {
  const entries = await NodeFs.readdir(directory, { withFileTypes: true });
  const names = await Promise.all(
    entries
      .filter((entry) => !skipped.has(entry.name))
      .map(async (entry) => {
        if (entry.isDirectory()) {
          const inside = await list(NodePath.join(directory, entry.name));
          return inside.map((name) => `${entry.name}/${name}`);
        }
        return entry.isFile() ? [entry.name] : [];
      }),
  );
  return names.flat();
};

/** Reads every file under `directory`, leaving out its top-level entries in `skipped`. */
export const read = async (
  directory: string,
  skipped?: ReadonlySet<string>,
): Promise<Files> => {
  const names = await list(directory, skipped);
  return new Map(
    await Promise.all(
      names.map(
        async (name) =>
          [
            name,
            new Uint8Array(await NodeFs.readFile(NodePath.join(directory, name))),
          ] as const,
      ),
    ),
  );
};

/** A digest of the names and contents of `files`, whatever order they were read in. */
export const digest = (files: Files): string => {
  const hash = NodeCrypto.createHash("sha256");
  for (const [name, bytes] of [...files].toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    hash.update(`${name}\0${bytes.length}\0`).update(bytes);
  }
  return hash.digest("hex").slice(0, 32);
};

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
);
const decodeManifest = Schema.decodeUnknownSync(Manifest);

/** Where the package in `directory` finds the package `name`. */
const locate = async (directory: string, name: string): Promise<string> => {
  const require = NodeModule.createRequire(NodePath.join(directory, "package.json"));
  for (const folder of require.resolve.paths(name) ?? []) {
    try {
      return await NodeFs.realpath(NodePath.join(folder, name));
    } catch {
      // The next folder up may hold it.
    }
  }
  throw new Error(`${directory} depends on ${name}, which is not installed.`);
};

/** The files of the package in `directory` and of every workspace package it needs. */
const collect = async (directory: string, found: Map<string, Files>): Promise<void> => {
  if (found.has(directory)) {
    return;
  }
  found.set(directory, new Map());
  const files = await read(directory, idle);
  found.set(directory, files);
  const { dependencies = {} } = decodeManifest(
    new TextDecoder().decode(files.get("package.json")),
  );
  await Promise.all(
    Object.entries(dependencies)
      .filter(([, range]) => range.startsWith("workspace:"))
      .map(async ([name]) => collect(await locate(directory, name), found)),
  );
};

/** The fingerprint of the package in `directory` with the workspace packages it needs. */
export const fingerprint = (directory: string): Effect.Effect<string> =>
  Effect.promise(async () => {
    const found = new Map<string, Files>();
    await collect(await NodeFs.realpath(directory), found);
    return digest(
      new Map(
        [...found].flatMap(([folder, files]) =>
          [...files].map(
            ([name, bytes]) => [`${NodePath.basename(folder)}/${name}`, bytes] as const,
          ),
        ),
      ),
    );
  });

/** The fingerprint of the renderer's own code, styles and fonts. */
export const sources = fingerprint(NodePath.join(import.meta.dirname, "../.."));
