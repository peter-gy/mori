/**
 * What a host offers and what its notebooks list follow from the same functions, so a
 * client that reads either learns what it can do.
 */
import * as Served from "@mori/core/testing/Served";
import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import * as Engines from "../src/Engines.ts";
import { document, open } from "./host.ts";

/** What a host offers beside what its projects do, and what one of its notebooks lists. */
async function listed(
  served: { readonly url: string; readonly token: string },
  id: string,
) {
  const catalog = new Session.HostSession(Session.connect(served));

  try {
    const state = await catalog.waitFor(
      ({ phase, notebooks }) => phase === "live" && notebooks.has(id),
    );

    const own = new Set(
      [...state.projects.values()].flatMap(({ operations }) => operations),
    );

    return {
      host: (state.host?.operations ?? [])
        .filter((operation) => !own.has(operation))
        .toSorted(),
      notebook: (state.notebooks.get(id)?.operations ?? []).toSorted(),
    };
  } finally {
    catalog.close();
  }
}

it.each(
  Engines.engines.flatMap(({ kind, extensions, load }) =>
    load === undefined ? [] : [{ kind, extensions, load }],
  ),
)(
  "a notebook of $kind lists what its host offers",
  async ({ kind, extensions, load }) => {
    const { create, host } = await load();
    const served = await Served.open({ host }, {});

    try {
      const { id } = Served.data(
        await served.client.createNotebook(
          create?.("made") ?? {
            project_id: kind,
            path: `made.${extensions[0] ?? kind}`,
          },
        ),
      );
      const { host: offered, notebook } = await listed(served, id);

      // A SQL document made by its name alone lives in memory, with no file to save.
      expect(notebook).toEqual(
        offered.filter((operation) => kind !== "sql" || operation !== "notebook.save"),
      );
    } finally {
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
    const { id } = await compose.notebook("doc.mori");
    const { host, notebook } = await listed(
      { url: String(compose.client.url), token: "compose" },
      id,
    );
    const abilities = new Set(["mori.cell.try", "mori.result.solve"]);

    expect(notebook).toEqual(host);
    expect(notebook.filter((operation) => abilities.has(operation))).toEqual(offered);
  } finally {
    await compose.close();
  }
});
