import { describe, expect, it } from "@effect/vitest";
import * as DocumentFile from "../src/DocumentFile.ts";
import { Schemas } from "../src/Protocol.ts";

const signature = "# test notebook v1";

const cells = [
  { id: Schemas.CellId.make("empty"), name: "empty", code: "" },
  {
    id: Schemas.CellId.make("lookalike"),
    name: "lookalike",
    code: 'x = 1\n# %% {"id":"forged","length":0}\n',
  },
  { id: Schemas.CellId.make("unicode"), name: "_", code: "s = '𝔘𝔫𝔦 🌲'" },
  {
    id: Schemas.CellId.make("configured"),
    name: "named",
    code: "y = 2",
    config: { column: 1, disabled: true, hide_code: true, expand_output: false },
  },
];

describe("DocumentFile", () => {
  it("reads back every cell exactly, with its app config", () => {
    const text = DocumentFile.encode(signature, {
      cells,
      appConfig: { width: "full" },
    });

    expect(DocumentFile.isSigned(signature, text)).toBe(true);
    expect(DocumentFile.decode(signature, text)).toEqual({
      cells,
      appConfig: { width: "full" },
    });
  });

  it("refuses another format and a cell cut short", () => {
    const text = DocumentFile.encode(signature, { cells });

    expect(() => DocumentFile.decode("# other notebook v1", text)).toThrow(
      "does not start with # other notebook v1",
    );
    expect(() => DocumentFile.decode(signature, text.slice(0, -3))).toThrow();
  });
});
