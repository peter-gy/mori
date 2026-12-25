/** Writes the logo's files to `assets/`. @module */
import * as NodeFs from "node:fs/promises";
import { Resvg } from "@resvg/resvg-js";
import { files, pictures } from "../src/Files.ts";

const directory = new URL("../assets/", import.meta.url);
await NodeFs.rm(directory, { recursive: true, force: true });
await NodeFs.mkdir(directory);
await Promise.all(
  Object.entries(files).map(([name, text]) =>
    NodeFs.writeFile(new URL(name, directory), text),
  ),
);
await Promise.all(
  Object.entries(pictures).map(([name, { of, width }]) =>
    NodeFs.writeFile(
      new URL(name, directory),
      new Resvg(files[of], { fitTo: { mode: "width", value: width } }).render().asPng(),
    ),
  ),
);
