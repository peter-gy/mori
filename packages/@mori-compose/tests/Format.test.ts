import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as Protocol from "@mori/core/Protocol";
import { Schema } from "effect";
import { data, follow, open, until } from "./host.ts";

const cells = [
  { id: "empty", name: "empty", code: "" },
  {
    id: "lookalike",
    name: "lookalike",
    code: '%%sql\nx = 1\n# %% {"id":"forged","length":1}\ny',
  },
  { id: "unicode", name: "unicode", code: '%%js\nconst s = "𝔘𝔫𝔦𝔠𝔬𝔡𝔢 🌲";' },
  {
    id: "configured",
    name: "named",
    code: "%%md\n# Note",
    config: { column: 2, disabled: true, hide_code: true, expand_output: true },
  },
];

/** A cell's content and identity. Versions count changes since a document loaded. */
const content = (cell: unknown) => {
  const {
    version: _version,
    notebook_id: _notebook,
    ...rest
  } = Schema.decodeUnknownSync(Protocol.Schemas.Cell)(cell);

  return rest;
};

describe("composite document files", () => {
  it("survive an edit, a save, a restart, and a snapshot unchanged", async () => {
    const root = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-compose-root-"),
    );
    const path = "conformance-1f2e.py";

    try {
      const first = await open({}, { root });
      let savedCells: Array<unknown> = [];
      let savedEtag = "";

      try {
        const record = data(
          await first.client.createNotebook({ project_id: "compose", path }),
        );
        const notebook = first.client.notebook(record.id);

        data(await notebook.edit(cells.map((cell) => ({ kind: "create_cell", cell }))));
        const saved = data(await notebook.save());

        expect(saved.document.saved_etag).toBe(saved.document.etag);
        const stream = follow(notebook);

        await until(() => stream.state.ready);
        savedCells = [...stream.state.cells.values()];
        savedEtag = saved.document.etag;
        stream.close();
      } finally {
        await first.close();
      }

      const second = await open({}, { root });

      try {
        const record = second.notebooks.find((item) => item.path === path);

        expect(record).toBeDefined();
        const stream = follow(
          second.client.notebook(Protocol.Schemas.NotebookId.make(record?.id ?? "")),
        );
        let etag: string | undefined;

        for await (const event of second.client
          .notebook(Protocol.Schemas.NotebookId.make(record?.id ?? ""))
          .events({ kinds: ["document"] })) {
          if (event.event === "document") {
            etag = Schema.decodeUnknownSync(Protocol.Schemas.Document)(
              event.data.document,
            ).etag;
          }

          if (event.event === "ready") {
            break;
          }
        }

        await until(() => stream.state.ready);
        expect([...stream.state.cells.values()].map(content)).toEqual(
          savedCells.map(content),
        );
        expect(etag).toBe(savedEtag);
        stream.close();
      } finally {
        await second.close();
      }
    } finally {
      await NodeFs.rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
