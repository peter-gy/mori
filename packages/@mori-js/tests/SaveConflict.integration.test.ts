/**
 * A save over HTTP that keeps another program's version as a conflict copy. A wrapper
 * around the save's first exchange writes into the notebook file just before it and
 * into the save's own file just after it, so the save gives the path back and keeps the
 * second write beside it.
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type * as Names from "../../@mori-core/src/internal/names.ts";
import { cellFile, open } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

const writer = vi.hoisted(() => ({ path: "", armed: false }));

// The fault ledger outlives a case, so every case starts and ends with it clear.
const clear = () => Object.assign(writer, { path: "", armed: false });
beforeEach(clear);
afterEach(clear);

vi.mock("../../@mori-core/src/internal/names.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Names>();

  return {
    ...actual,
    exchange: async (a: string, b: string) => {
      if (!writer.armed || b !== writer.path) {
        return actual.exchange(a, b);
      }
      writer.armed = false;
      await NodeFs.writeFile(b, "peer");
      await actual.exchange(a, b);
      await NodeFs.writeFile(b, "latest");
    },
  };
});

it("names the conflict copy it kept in the decision it asks for", async () => {
  const s = await open(implementation, {
    "model.js": notebookFile({ a: "const a = 1;" }),
  });
  const root = await NodeFs.realpath(s.root);

  try {
    const notebook = await s.notebook("model.js");

    await notebook.replace("a", "const a = 2;");
    writer.path = NodePath.join(root, "model.js");
    writer.armed = true;
    const reply = await notebook.client.save();
    const copies = (await NodeFs.readdir(root)).filter((name) =>
      name.endsWith(".conflict"),
    );

    expect(copies).toEqual([
      expect.stringMatching(/^model\.js\.[0-9a-f]{16}\.conflict$/),
    ]);
    expect(await NodeFs.readFile(NodePath.join(root, copies[0] ?? ""), "utf8")).toBe(
      "latest",
    );
    expect(await NodeFs.readFile(writer.path, "utf8")).toBe("peer");
    expect(reply).toMatchObject({
      ok: false,
      status: 409,
      problem: {
        detail: `The document's file changed on disk since it was read. Another program's version is kept in \`${copies[0]}\`.`,
      },
    });
  } finally {
    await s.close();
  }
});
