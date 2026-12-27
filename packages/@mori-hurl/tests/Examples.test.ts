import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import * as CellFile from "@mori/core/CellFile";
import * as FileHost from "@mori/core/FileHost";
import * as Analysis from "../src/Analysis.ts";
import { implementation } from "../src/host.ts";

const format = CellFile.make("#");

/** Whether a cell is comment lines alone, which renders as Markdown. */
const prose = (code: string) =>
  code.split("\n").every((line) => line.trim() === "" || line.trim().startsWith("#"));

it("names a request cell wherever an example's prose names a cell in bold", async () => {
  const directory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-examples-"),
  );

  try {
    await FileHost.examples(directory, implementation.examples);
    for (const file of await NodeFs.readdir(directory)) {
      const { cells } = format.decode(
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

it("sends GitHub only reads, and holds every request that changes a host for a named run", async () => {
  const directory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-examples-"),
  );

  try {
    await FileHost.examples(directory, implementation.examples);
    const shapes = new Map<
      string,
      { manual: Array<string>; parameters: Array<string> }
    >();

    for (const file of (await NodeFs.readdir(directory)).toSorted()) {
      const { cells } = format.decode(
        await NodeFs.readFile(NodePath.join(directory, file), "utf8"),
      );
      const described = cells.flatMap((cell) =>
        prose(cell.code)
          ? []
          : [{ name: cell.name, code: cell.code, ...Analysis.describe(cell.code) }],
      );

      shapes.set(file, {
        manual: described.flatMap((cell) =>
          Analysis.manual(cell.code) !== null ? [cell.name ?? ""] : [],
        ),
        parameters: described.flatMap((cell) =>
          cell.parameters.map((parameter) => `${cell.name ?? ""}.${parameter.name}`),
        ),
      });
    }
    expect(Object.fromEntries(shapes)).toEqual({
      "failures.hurl": { manual: [], parameters: [] },
      "github.hurl": { manual: [], parameters: ["releases.per_page"] },
      "protocol.hurl": {
        manual: ["create", "write", "start", "run", "stop", "delete"],
        parameters: ["create.name"],
      },
    });
  } finally {
    await NodeFs.rm(directory, { recursive: true, force: true });
  }
});
