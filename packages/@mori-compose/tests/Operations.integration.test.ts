/**
 * What an engine can do is said once, by the operations of its implementation: its own
 * host offers those, and a composite document what they allow for its cells.
 */
import * as Served from "@mori/core/testing/Served";
import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import * as Engines from "../src/Engines.ts";
import { document, open } from "./host.ts";

const hosted = Engines.engines.flatMap(({ kind, load }) =>
  load === undefined ? [] : [{ kind, load }],
);

it.each(hosted)(
  "the $kind host offers what its implementation says",
  async ({ kind, load }) => {
    const implementation = await load();
    const served = await Served.open(implementation, {});
    const catalog = new Session.HostSession(
      Session.connect({ url: served.url, token: served.token }),
    );

    try {
      const { host } = await catalog.waitFor(({ phase }) => phase === "live");
      // A Malloy host shows a long text only for a value another engine hands over.
      const alone = implementation.operations.filter(
        (operation) => kind !== "malloy" || operation !== "mori.output.read",
      );

      expect(host?.operations.toSorted()).toEqual(alone.toSorted());
    } finally {
      catalog.close();
      await served.close();
    }
  },
);

it.each([
  { engines: [Engines.js, Engines.lua], offered: [] },
  {
    engines: [Engines.js, Engines.cpp],
    offered: ["mori.cell.try", "mori.result.solve"],
  },
])("a composite offers $offered with its engines", async ({ engines, offered }) => {
  const compose = await open(
    { "doc.mori": document({ one: "%%js\nconst one = 1;" }) },
    { engines },
  );

  try {
    const abilities = new Set(["mori.cell.try", "mori.result.solve"]);

    expect(
      compose.notebooks[0]?.operations.filter((operation) => abilities.has(operation)),
    ).toEqual(offered);
  } finally {
    await compose.close();
  }
});
