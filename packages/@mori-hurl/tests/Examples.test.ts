import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import { Format, writeExamples } from "../src/index.ts";

/** Whether a cell is comment lines alone, which renders as Markdown. */
const prose = (code: string) =>
  code.split("\n").every((line) => line.trim() === "" || line.trim().startsWith("#"));

it("names a request cell wherever an example's prose names a cell in bold", async () => {
  const directory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-examples-"),
  );

  try {
    await writeExamples(directory);
    for (const file of await NodeFs.readdir(directory)) {
      const { cells } = Format.parse(
        await NodeFs.readFile(NodePath.join(directory, file), "utf8"),
      );
      const requests = new Set(
        cells.flatMap((cell) => (prose(cell.code) ? [] : [cell.name ?? ""])),
      );
      const named = cells.flatMap((cell) =>
        prose(cell.code)
          ? [...cell.code.matchAll(/\*\*([A-Za-z_][A-Za-z0-9_]*)\*\*/g)].map(
              (match) => match[1] ?? "",
            )
          : [],
      );

      for (const name of named) {
        expect([file, name, requests.has(name)]).toEqual([file, name, true]);
      }
    }
  } finally {
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});
