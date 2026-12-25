/** Writes the logo's files to `assets/`. @module */
import * as NodeFs from "node:fs/promises";
import { files } from "../src/Files.ts";

const directory = new URL("../assets/", import.meta.url);
await NodeFs.rm(directory, { recursive: true, force: true });
await NodeFs.mkdir(directory);
await Promise.all(
  Object.entries(files).map(([name, text]) =>
    NodeFs.writeFile(new URL(name, directory), text),
  ),
);
